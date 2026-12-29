"""Scoped media proxy views authenticated by signed media tokens."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
import logging
import re
import time
from typing import Any
from urllib.parse import quote, unquote, urlsplit, urlunsplit

import aiohttp
from aiohttp import web

from homeassistant.components.http import KEY_HASS, HomeAssistantView
from homeassistant.core import HomeAssistant
from homeassistant.helpers.aiohttp_client import async_get_clientsession

from .api import (
    MAX_IMAGE_BYTES,
    _read_bounded,
    _valid_host,
    build_event_clip_url,
    resolve_event_clip_file,
    valid_event_id,
)
from .const import SESSION_TIMEOUT
from .events import MAX_EVENT_CLIP_DURATION_MS
from .media import (
    KIND_EVENT_CLIP,
    KIND_EVENT_STILL,
    KIND_EVENT_THUMBNAIL,
    KIND_LIVE_HLS,
    KIND_LIVE_WHEP,
    KIND_THUMBNAIL,
    MEDIA_PREFIX,
    peek_token_claims,
)
from .runtime import VideoloftRuntime, get_camera, get_runtime

_MEDIA_VIEWS_DATA_KEY = "videoloft_media_views"
_URI_ATTR_RE = re.compile(r'URI\s*=\s*("[^"]*"|\'[^\']*\'|[^,]*)')
_PATH_SAFE = "/-._~!$&'()*+,;=:@"
_DEFAULT_UPSTREAM_MAX_BYTES = 16 * 1024 * 1024
_PLAYLIST_MAX_BYTES = 4 * 1024 * 1024
_SDP_MAX_BYTES = 1024 * 1024
_MAX_CLIP_STREAM_SECONDS = 120
# Streaming is bounded by time and bytes, not the smaller cap for in-memory downloads.
_MAX_CLIP_STREAM_BYTES = 512 * 1024 * 1024
_LOGGER = logging.getLogger(__name__)
_ALLOWED_SEGMENT_TYPES = frozenset(
    {
        "video/mp2t",
        "video/mp4",
        "video/iso.segment",
        "video/webm",
        "audio/mp4",
        "audio/mpeg",
        "audio/aac",
        "application/octet-stream",
    }
)


class PlaylistError(ValueError):
    """Raised when an upstream HLS URI cannot be safely proxied."""


@dataclass(frozen=True)
class _MediaContext:
    runtime: VideoloftRuntime
    claims: dict[str, Any]
    camera: dict[str, Any]


def _plain_error(status: int, text: str | None = None) -> web.Response:
    defaults = {
        401: "Unauthorized",
        403: "Forbidden",
        404: "Not Found",
        410: "Gone",
        413: "Payload Too Large",
        502: "Bad Gateway",
    }
    return web.Response(
        status=status,
        text=text or defaults.get(status, "Error"),
        content_type="text/plain",
        headers={"Cache-Control": "private, no-store"},
    )


def _image_response(data: bytes) -> web.Response:
    if data.startswith(b"\xff\xd8\xff"):
        content_type = "image/jpeg"
    elif data.startswith(b"\x89PNG\r\n\x1a\n"):
        content_type = "image/png"
    elif data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        content_type = "image/webp"
    elif data[:6] in (b"GIF87a", b"GIF89a"):
        content_type = "image/gif"
    else:
        content_type = "image/jpeg"
    return web.Response(
        body=data,
        headers={
            "Content-Type": content_type,
            "Cache-Control": "private, no-store",
        },
    )


def _request_hass(request: web.Request) -> HomeAssistant | None:
    try:
        hass = request.app.get(KEY_HASS)
    except Exception:
        hass = None
    if hass is None:
        try:
            hass = request.app.get("hass")
        except Exception:
            hass = None
    return hass


def _camera_logger(camera: dict[str, Any]) -> str | None:
    logger = camera.get("logger")
    return _valid_host(logger)


def _get_client_session(hass: HomeAssistant) -> aiohttp.ClientSession:
    """Return the shared HA client session (patched in tests)."""
    return async_get_clientsession(hass)


async def _upstream_request(
    hass: HomeAssistant,
    method: str,
    url: str,
    *,
    headers: dict[str, str],
    data: bytes | None = None,
    max_bytes: int = _DEFAULT_UPSTREAM_MAX_BYTES,
) -> tuple[int, Any, bytes] | None:
    """Fetch an upstream URL with redirects disabled and a byte cap."""
    session = _get_client_session(hass)
    timeout = aiohttp.ClientTimeout(total=SESSION_TIMEOUT)
    try:
        async with session.request(
            method,
            url,
            headers=headers,
            data=data,
            timeout=timeout,
            allow_redirects=False,
        ) as response:
            status = int(response.status)
            resp_headers = response.headers
            body = await _read_bounded(response, max_bytes)
            if body is None:
                return None
    except asyncio.CancelledError:
        raise
    except Exception:
        return None
    return status, resp_headers, body


async def _upstream_auth_headers(
    runtime: VideoloftRuntime, extra: dict[str, str] | None = None
) -> dict[str, str] | None:
    try:
        token = await runtime.api.get_token()
    except Exception:
        return None
    if not isinstance(token, str) or not token:
        return None
    headers = {"Authorization": f"ManythingToken {token}"}
    if extra:
        headers.update(extra)
    return headers


def _validate_base_stream_url(base_url: str) -> tuple[str, str, str]:
    if not isinstance(base_url, str) or not base_url:
        raise PlaylistError("Missing stream base URL")
    try:
        split = urlsplit(base_url)
    except ValueError as err:
        raise PlaylistError("Invalid stream base URL") from err
    if split.scheme not in ("http", "https") or not split.netloc:
        raise PlaylistError("Invalid stream base URL")
    if "@" in split.netloc or any(ch.isspace() for ch in split.netloc):
        raise PlaylistError("Invalid stream base URL")
    base_path = split.path
    if not base_path:
        base_dir = "/"
    elif base_path.endswith("/"):
        base_dir = base_path
    else:
        base_dir = base_path.rsplit("/", 1)[0] + "/"
    if not base_dir.startswith("/") or any(
        part in (".", "..") for part in base_dir.split("/")
    ):
        raise PlaylistError("Invalid stream base URL")
    return split.scheme, split.netloc, base_dir


def _validate_relative_path(raw_path: str) -> str:
    if not isinstance(raw_path, str) or not raw_path:
        raise PlaylistError("Missing path")
    if raw_path.startswith("/") or "\\" in raw_path:
        raise PlaylistError("Invalid path")
    if any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in raw_path):
        raise PlaylistError("Invalid path")

    candidates = [raw_path]
    decoded = raw_path
    for _ in range(2):
        decoded = unquote(decoded)
        candidates.append(decoded)
    for candidate in candidates:
        if (
            not candidate
            or candidate.startswith("/")
            or "\\" in candidate
            or any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in candidate)
        ):
            raise PlaylistError("Invalid path")
        try:
            split = urlsplit(candidate)
        except ValueError as err:
            raise PlaylistError("Invalid path") from err
        if split.scheme or split.netloc or split.fragment:
            raise PlaylistError("Invalid path")
        if any(part in ("", ".", "..") for part in candidate.split("/")):
            raise PlaylistError("Invalid path")
    return unquote(raw_path)


def _parse_relative_uri(uri: str) -> tuple[str, str]:
    if not isinstance(uri, str) or not uri.strip():
        raise PlaylistError("Missing URI")
    raw = uri.strip()
    try:
        split = urlsplit(raw)
    except ValueError as err:
        raise PlaylistError("Invalid URI") from err
    if split.scheme or split.netloc or split.fragment:
        raise PlaylistError("Absolute URI not allowed")
    if any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in split.query):
        raise PlaylistError("Invalid URI query")
    return _validate_relative_path(split.path), split.query


def _proxy_media_url(token: str, path: str, query: str = "") -> str:
    url = f"{MEDIA_PREFIX}/{token}/hls/{quote(path, safe=_PATH_SAFE)}"
    if query:
        url = f"{url}?{query}"
    return url


def build_upstream_url(
    base_url: str, relative_path: str, query: str = ""
) -> str:
    """Build a same-stream upstream URL for a validated relative path."""
    scheme, netloc, base_dir = _validate_base_stream_url(base_url)
    path = _validate_relative_path(relative_path)
    if any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in query):
        raise PlaylistError("Invalid query")
    upstream_path = f"{base_dir}{quote(path, safe=_PATH_SAFE)}"
    return urlunsplit((scheme, netloc, upstream_path, query, ""))


def rewrite_hls_playlist(playlist: str, *, token: str, base_url: str) -> str:
    """Rewrite relative HLS URIs through our scoped media proxy."""
    _validate_base_stream_url(base_url)
    if not isinstance(token, str) or not token:
        raise PlaylistError("Missing media token")

    rewritten: list[str] = []
    for line in playlist.splitlines():
        stripped = line.strip()
        if not stripped:
            rewritten.append(line)
            continue
        if stripped.startswith("#"):
            def _replace_uri(match: re.Match[str]) -> str:
                raw = match.group(1)
                if len(raw) >= 2 and raw[0] == raw[-1] and raw[0] in ('"', "'"):
                    value = raw[1:-1]
                elif raw[:1] in ('"', "'"):
                    # Unterminated quoted attribute value.
                    raise PlaylistError("Invalid URI attribute")
                else:
                    value = raw.strip()
                path, query = _parse_relative_uri(value)
                return f'URI="{_proxy_media_url(token, path, query)}"'

            if len(_URI_ATTR_RE.findall(line)) != len(
                re.findall(r"URI\s*=", line)
            ):
                raise PlaylistError("Unsupported URI attribute")
            try:
                new_line = _URI_ATTR_RE.sub(_replace_uri, line)
            except PlaylistError:
                raise
            rewritten.append(new_line)
            continue
        path, query = _parse_relative_uri(stripped)
        rewritten.append(_proxy_media_url(token, path, query))

    result = "\n".join(rewritten)
    if playlist.endswith(("\n", "\r")):
        result += "\n"
    return result


class _MediaBaseView(HomeAssistantView):
    """Base class for token-authenticated media views."""

    requires_auth = False
    cors_allowed = False

    async def _authorize(
        self, request: web.Request, token: str, expected_kind: str
    ) -> tuple[_MediaContext | None, web.Response | None]:
        if not isinstance(token, str) or not token:
            return None, _plain_error(401)
        claims = peek_token_claims(token)
        if not isinstance(claims, dict):
            return None, _plain_error(401)
        entry_id = claims.get("entry")
        if not isinstance(entry_id, str) or not entry_id:
            return None, _plain_error(401)

        hass = _request_hass(request)
        if hass is None:
            return None, _plain_error(502)
        runtime = get_runtime(hass, entry_id)
        if runtime is None or runtime.media is None:
            return None, _plain_error(404)

        try:
            verified = runtime.media.verify(token)
        except Exception:
            return None, _plain_error(401)

        if verified.get("kind") != expected_kind:
            return None, _plain_error(403)
        camera_uidd = verified.get("cam")
        if (
            not isinstance(camera_uidd, str)
            or not camera_uidd
            or not isinstance(verified.get("sub"), str)
            or not verified["sub"]
        ):
            return None, _plain_error(401)
        if expected_kind in (KIND_EVENT_THUMBNAIL, KIND_EVENT_STILL, KIND_EVENT_CLIP):
            if valid_event_id(verified.get("eid")) is None:
                return None, _plain_error(403)
        if expected_kind in (KIND_LIVE_HLS, KIND_LIVE_WHEP):
            viewer = verified.get("viewer")
            if not isinstance(viewer, str) or not viewer:
                return None, _plain_error(403)

        camera = get_camera(runtime, camera_uidd)
        if not isinstance(camera, dict):
            return None, _plain_error(404)
        return _MediaContext(runtime, verified, camera), None

    async def _authorize_live(
        self, request: web.Request, token: str, expected_kind: str
    ) -> tuple[tuple[_MediaContext, Any] | None, web.Response | None]:
        context, error = await self._authorize(request, token, expected_kind)
        if error is not None or context is None:
            return None, error
        live = context.runtime.live
        if live is None:
            return None, _plain_error(410)
        camera_uidd = context.claims["cam"]
        viewer = context.claims["viewer"]
        try:
            touched = await live.async_touch(camera_uidd, viewer)
        except asyncio.CancelledError:
            raise
        except Exception:
            return None, _plain_error(502)
        if not touched and isinstance(viewer, str) and viewer.startswith("ha_native:"):
            # Native HA camera streams only fetch this signed URL when playback
            # actually starts, so creating the on-demand session here preserves
            # zero upstream activity for idle cameras.
            try:
                prefer = "hls" if expected_kind == KIND_LIVE_HLS else "webrtc"
                session_started = await live.async_start(
                    camera_uidd, viewer, prefer=prefer
                )
            except asyncio.CancelledError:
                raise
            except Exception:
                return None, _plain_error(502)
            if getattr(session_started, "state", None) != "active":
                return None, _plain_error(410)
            touched = await live.async_touch(camera_uidd, viewer)
        if not touched:
            return None, _plain_error(410)
        session = live.get_session(camera_uidd)
        if session is None or session.state != "active":
            return None, _plain_error(410)
        return (context, session), None


class MediaThumbnailView(_MediaBaseView):
    """Proxy the latest camera thumbnail on demand."""

    url = f"{MEDIA_PREFIX}/{{token}}/thumbnail"
    name = "api:videoloft:media:thumbnail"

    async def get(self, request: web.Request, token: str) -> web.StreamResponse:
        context, error = await self._authorize(request, token, KIND_THUMBNAIL)
        if error is not None or context is None:
            return error
        hass = _request_hass(request)
        logger = _camera_logger(context.camera)
        if hass is None or logger is None:
            return _plain_error(502)
        try:
            data = await context.runtime.api.get_camera_thumbnail(
                context.claims["cam"], logger
            )
        except asyncio.CancelledError:
            raise
        except Exception:
            return _plain_error(502)
        if not isinstance(data, (bytes, bytearray)) or not data:
            return _plain_error(404)
        return _image_response(bytes(data))


class MediaEventThumbnailView(_MediaBaseView):
    """Proxy an event thumbnail on demand."""

    url = f"{MEDIA_PREFIX}/{{token}}/event-thumb"
    name = "api:videoloft:media:event_thumb"

    async def get(self, request: web.Request, token: str) -> web.StreamResponse:
        context, error = await self._authorize(request, token, KIND_EVENT_THUMBNAIL)
        if error is not None or context is None:
            return error
        logger = _camera_logger(context.camera)
        if logger is None:
            return _plain_error(502)
        try:
            data = await context.runtime.api.download_event_thumbnail(
                logger, context.claims["cam"], context.claims["eid"]
            )
        except asyncio.CancelledError:
            raise
        except Exception:
            return _plain_error(502)
        if not isinstance(data, (bytes, bytearray)) or not data:
            return _plain_error(404)
        return _image_response(bytes(data))


class MediaHlsPlaylistView(_MediaBaseView):
    """Proxy and rewrite the camera's HLS playlist."""

    url = f"{MEDIA_PREFIX}/{{token}}/live.m3u8"
    name = "api:videoloft:media:live_m3u8"

    async def get(self, request: web.Request, token: str) -> web.StreamResponse:
        authorized, error = await self._authorize_live(request, token, KIND_LIVE_HLS)
        if error is not None or authorized is None:
            return error
        context, session = authorized
        quality = context.claims.get("q") if context.claims.get("q") in ("hd", "sd") else "hd"
        hls_url = session.hls_url_sd if quality == "sd" else session.hls_url
        if quality == "sd" and not hls_url:
            return _plain_error(404)
        if not hls_url:
            return _plain_error(404)
        hass = _request_hass(request)
        if hass is None:
            return _plain_error(502)
        headers = await _upstream_auth_headers(context.runtime)
        if headers is None:
            return _plain_error(502)
        if range_header := request.headers.get("Range"):
            headers["Range"] = range_header
        try:
            upstream = await _upstream_request(
                hass,
                "GET",
                hls_url,
                headers=headers,
                max_bytes=_PLAYLIST_MAX_BYTES,
            )
        except asyncio.CancelledError:
            raise
        except Exception:
            upstream = None
        if upstream is None:
            return _plain_error(502)
        status, _resp_headers, body = upstream
        if status != 200:
            return _plain_error(502)
        try:
            playlist = body.decode("utf-8", errors="replace")
            rewritten = rewrite_hls_playlist(
                playlist, token=token, base_url=hls_url
            )
        except PlaylistError:
            return _plain_error(502)
        return web.Response(
            body=rewritten.encode("utf-8"),
            headers={
                "Content-Type": "application/vnd.apple.mpegurl",
                "Cache-Control": "private, no-store",
            },
        )


class MediaHlsSegmentView(_MediaBaseView):
    """Proxy HLS segments and nested playlists within the same stream."""

    url = f"{MEDIA_PREFIX}/{{token}}/hls/{{path:.*}}"
    name = "api:videoloft:media:hls"

    async def get(
        self, request: web.Request, token: str, path: str
    ) -> web.StreamResponse:
        authorized, error = await self._authorize_live(request, token, KIND_LIVE_HLS)
        if error is not None or authorized is None:
            return error
        context, session = authorized
        quality = context.claims.get("q") if context.claims.get("q") in ("hd", "sd") else "hd"
        hls_url = session.hls_url_sd if quality == "sd" else session.hls_url
        if quality == "sd" and not hls_url:
            return _plain_error(404)
        if not hls_url:
            return _plain_error(404)
        try:
            validated_path = _validate_relative_path(path)
        except PlaylistError:
            return _plain_error(404)
        hass = _request_hass(request)
        if hass is None:
            return _plain_error(502)

        try:
            upstream_url = build_upstream_url(
                hls_url, validated_path, request.query_string
            )
        except PlaylistError:
            return _plain_error(404)

        headers = await _upstream_auth_headers(context.runtime)
        if headers is None:
            return _plain_error(502)
        if range_header := request.headers.get("Range"):
            headers["Range"] = range_header
        try:
            upstream = await _upstream_request(
                hass, "GET", upstream_url, headers=headers
            )
        except asyncio.CancelledError:
            raise
        except Exception:
            upstream = None
        if upstream is None:
            return _plain_error(502)
        status, resp_headers, body = upstream
        if status < 200 or status >= 300:
            return _plain_error(502)

        content_type = str(
            resp_headers.get("Content-Type", "application/octet-stream")
        ).split(";", 1)[0].strip().lower()
        if content_type not in _ALLOWED_SEGMENT_TYPES:
            content_type = "application/octet-stream"
        response_headers = {
            "Content-Type": content_type,
            "Cache-Control": "private, no-store",
        }
        if content_range := resp_headers.get("Content-Range"):
            response_headers["Content-Range"] = content_range
        if accept_ranges := resp_headers.get("Accept-Ranges"):
            response_headers["Accept-Ranges"] = accept_ranges
        return web.Response(body=body, status=status, headers=response_headers)


class MediaWhepView(_MediaBaseView):
    """Proxy a WHEP SDP offer to the upstream WebRTC endpoint."""

    url = f"{MEDIA_PREFIX}/{{token}}/whep"
    name = "api:videoloft:media:whep"

    async def post(self, request: web.Request, token: str) -> web.StreamResponse:
        authorized, error = await self._authorize_live(request, token, KIND_LIVE_WHEP)
        if error is not None or authorized is None:
            return error
        context, session = authorized
        quality = context.claims.get("q") if context.claims.get("q") in ("hd", "sd") else "hd"
        whep_url = session.whep_url_sd if quality == "sd" else session.whep_url
        if quality == "sd" and not whep_url:
            return _plain_error(404)
        if not whep_url:
            return _plain_error(404)
        hass = _request_hass(request)
        if hass is None:
            return _plain_error(502)
        headers = await _upstream_auth_headers(
            context.runtime, {"Content-Type": "application/sdp"}
        )
        if headers is None:
            return _plain_error(502)
        try:
            offer = await request.read()
        except Exception:
            return _plain_error(502)
        if len(offer) > _SDP_MAX_BYTES:
            return _plain_error(413)
        try:
            upstream = await _upstream_request(
                hass,
                "POST",
                whep_url,
                headers=headers,
                data=offer,
                max_bytes=_SDP_MAX_BYTES,
            )
        except asyncio.CancelledError:
            raise
        except Exception:
            upstream = None
        if upstream is None:
            return _plain_error(502)
        status, resp_headers, body = upstream
        if status < 200 or status >= 300:
            return _plain_error(502)
        return web.Response(
            body=body,
            status=status,
            headers={
                "Content-Type": "application/sdp",
                "Cache-Control": "private, no-store",
            },
        )


class MediaEventStillView(_MediaBaseView):
    """Proxy the high-resolution event still image."""

    url = f"{MEDIA_PREFIX}/{{token}}/hd-still.jpg"
    name = "api:videoloft:media:event_still"

    async def get(self, request: web.Request, token: str) -> web.StreamResponse:
        context, error = await self._authorize(request, token, KIND_EVENT_STILL)
        if error is not None or context is None:
            return error
        hass = _request_hass(request)
        logger = _camera_logger(context.camera)
        event_id = valid_event_id(context.claims.get("eid"))
        if hass is None or logger is None or event_id is None:
            return _plain_error(404)
        cam = context.claims["cam"]
        if cam.count(".") != 1:
            return _plain_error(404)
        uid, device = cam.split(".", 1)
        safe_event = quote(event_id, safe="")
        upstream_url = (
            f"https://{logger}/simple/{quote(uid, safe='')}/"
            f"{quote(device, safe='')}/hdstill/{safe_event}.jpg"
        )
        headers = await _upstream_auth_headers(context.runtime)
        if headers is None:
            return _plain_error(502)
        try:
            upstream = await _upstream_request(
                hass,
                "GET",
                upstream_url,
                headers=headers,
                max_bytes=MAX_IMAGE_BYTES,
            )
        except asyncio.CancelledError:
            raise
        except Exception:
            upstream = None
        if upstream is None:
            return _plain_error(502)
        status, _resp_headers, body = upstream
        if status < 200 or status >= 300 or not body:
            return _plain_error(404)
        return _image_response(body)


class MediaEventClipView(_MediaBaseView):
    """Stream a recorded event MP4 through a scoped token."""

    url = f"{MEDIA_PREFIX}/{{token}}/clip.mp4"
    extra_urls = [f"{MEDIA_PREFIX}/{{token}}/clip.ts"]
    name = "api:videoloft:media:event_clip"

    async def get(self, request: web.Request, token: str) -> web.StreamResponse:
        context, error = await self._authorize(request, token, KIND_EVENT_CLIP)
        if error is not None or context is None:
            return error
        claims = context.claims
        start_ms = claims.get("start")
        end_ms = claims.get("end")
        event_id = claims.get("eid")
        if (
            valid_event_id(event_id) is None
            or not isinstance(start_ms, int)
            or isinstance(start_ms, bool)
            or not isinstance(end_ms, int)
            or isinstance(end_ms, bool)
            or end_ms <= start_ms
            or end_ms - start_ms > MAX_EVENT_CLIP_DURATION_MS
        ):
            return _plain_error(403)
        logger = _camera_logger(context.camera)
        stream_name = context.camera.get("recordedStreamName") or context.camera.get(
            "recorded_stream_name"
        )
        if not logger or not isinstance(stream_name, str) or not stream_name:
            return _plain_error(404)
        try:
            upstream_token = await context.runtime.api.get_token()
        except Exception:
            return _plain_error(502)
        if not isinstance(upstream_token, str) or not upstream_token:
            return _plain_error(502)
        upstream_url = build_event_clip_url(
            logger,
            claims["cam"],
            stream_name,
            start_ms,
            end_ms,
            upstream_token,
        )
        if upstream_url is None:
            return _plain_error(404)
        headers = {"Accept-Encoding": "identity"}
        if range_header := request.headers.get("Range"):
            headers["Range"] = range_header
        hass = _request_hass(request)
        if hass is None:
            return _plain_error(502)
        session = _get_client_session(hass)
        timeout = aiohttp.ClientTimeout(total=None, sock_connect=10, sock_read=SESSION_TIMEOUT)
        try:
            # Reuse the same generated file for byte range requests during a
            # scoped clip token's life. Store only in runtime memory.
            cache = context.runtime.extra.setdefault("recorded_files", {})
            cached = cache.get(token)
            if cached and cached[0] > time.monotonic() and cached[1] == upstream_token:
                file_url = cached[2]
            else:
                status, file_url = await resolve_event_clip_file(
                    session, upstream_url, claims["cam"], upstream_token
                )
                if status != 200 or not file_url:
                    _LOGGER.debug("Recorded metadata request failed (HTTP %s)", status)
                    return _plain_error(status if status in (404, 410) else 502)
                if len(cache) >= 64:
                    cache.pop(next(iter(cache)))
                cache[token] = (time.monotonic() + 180, upstream_token, file_url)
            upstream = await session.get(
                file_url,
                headers=headers,
                timeout=timeout,
                allow_redirects=False,
            )
        except asyncio.CancelledError:
            raise
        except Exception:
            _LOGGER.debug("Recorded clip upstream connection failed")
            return _plain_error(502)
        response = None
        try:
            if upstream.status not in (200, 206):
                _LOGGER.debug("Recorded clip upstream returned HTTP %s", upstream.status)
                if upstream.status in (404, 410, 416):
                    cache.pop(token, None)
                    return _plain_error(upstream.status)
                return _plain_error(502)
            media_type = upstream.headers.get("Content-Type", "").split(";", 1)[0].strip().lower()
            if media_type and media_type not in {"video/mp4", "application/octet-stream"}:
                return _plain_error(502)
            content_length = upstream.headers.get("Content-Length")
            if (
                content_length and str(content_length).isdigit()
                and int(content_length) > _MAX_CLIP_STREAM_BYTES
            ):
                return _plain_error(413)
            response_headers = {
                "Content-Type": "video/mp4",
                "Cache-Control": "private, no-store",
                "X-Content-Type-Options": "nosniff",
            }
            # Preserve byte counts for range-capable media clients only when
            # the upstream did not apply transport compression.
            if (
                content_length and str(content_length).isdigit()
                and upstream.headers.get("Content-Encoding", "identity").lower() == "identity"
            ):
                response_headers["Content-Length"] = str(content_length)
            if request.query.get("download") in ("1", "true", "yes"):
                safe_event = re.sub(r"[^A-Za-z0-9_.-]", "_", event_id)[:64]
                response_headers["Content-Disposition"] = (
                    f'attachment; filename="videoloft-{safe_event}.mp4"'
                )
            response = web.StreamResponse(
                status=upstream.status,
                headers=response_headers,
            )
            for name in ("Content-Range", "Accept-Ranges"):
                if value := upstream.headers.get(name):
                    response.headers[name] = value
            await response.prepare(request)
            deadline = time.monotonic() + _MAX_CLIP_STREAM_SECONDS
            written = 0
            async for chunk in upstream.content.iter_chunked(65536):
                if chunk:
                    written += len(chunk)
                    if (
                        written > _MAX_CLIP_STREAM_BYTES
                        or time.monotonic() > deadline
                    ):
                        # Never report a clean EOF on truncated footage.
                        _LOGGER.debug("Recorded clip exceeded streaming bounds")
                        response.force_close()
                        if request.transport is not None:
                            request.transport.close()
                        return response
                    await response.write(chunk)
            await response.write_eof()
            return response
        except asyncio.CancelledError:
            raise
        except Exception:
            if response is not None and response.prepared:
                # A partially written response cannot be replaced with a 502.
                response.force_close()
                if request.transport is not None:
                    request.transport.close()
                return response
            return _plain_error(502)
        finally:
            upstream.release()
            await upstream.wait_for_close()


async def async_register_media_views(hass: HomeAssistant) -> None:
    """Register the media proxy views once per Home Assistant instance."""
    if hass.data.get(_MEDIA_VIEWS_DATA_KEY):
        return
    views: list[HomeAssistantView] = [
        MediaThumbnailView(),
        MediaEventThumbnailView(),
        MediaHlsPlaylistView(),
        MediaHlsSegmentView(),
        MediaWhepView(),
        MediaEventClipView(),
        MediaEventStillView(),
    ]
    for view in views:
        hass.http.register_view(view)
    hass.data[_MEDIA_VIEWS_DATA_KEY] = views
