"""Scoped media proxy views authenticated by signed media tokens."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, replace
import logging
import posixpath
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
_PLAYLIST_CONTENT_TYPES = frozenset(
    {
        "application/vnd.apple.mpegurl",
        "application/x-mpegurl",
        "audio/mpegurl",
        "audio/x-mpegurl",
    }
)
_UPSTREAM_RETRY_DELAY_SECONDS = 0.1
_UPSTREAM_MEDIA_RETRY_MAX_DELAY_SECONDS = 1.0
# Keep live proxy requests bounded well below HA stream's 30s timestamp gap.
_UPSTREAM_MEDIA_TIMEOUT_SECONDS = 6.0
_UPSTREAM_MEDIA_RECOVERY_PROBE_SECONDS = 0.5
_UPSTREAM_MEDIA_INITIAL_BUDGET_SECONDS = 8.0
_UPSTREAM_MEDIA_COLD_START_BUDGET_SECONDS = 15.0
_UPSTREAM_MEDIA_TOTAL_BUDGET_SECONDS = 20.0
_UPSTREAM_SEGMENT_BUDGET_SECONDS = 10.0
_UPSTREAM_REFERER = "https://app.videoloft.com/"
_UPSTREAM_ORIGIN = "https://app.videoloft.com"
_PLAYLIST_STATE_EXTRA_KEY = "live_playlist_sequence_state"
_PLAYLIST_STATE_MAX = 64
_PLAYLIST_STATE_TTL_SECONDS = 1800.0
_MEDIA_SEQUENCE_RE = re.compile(r"^#EXT-X-MEDIA-SEQUENCE\s*:\s*(\S+)\s*$")
_DISCONTINUITY_SEQUENCE_RE = re.compile(
    r"^#EXT-X-DISCONTINUITY-SEQUENCE\s*:\s*(\S+)\s*$"
)


class PlaylistError(ValueError):
    """Raised when an upstream HLS URI cannot be safely proxied."""


@dataclass(frozen=True)
class _MediaContext:
    runtime: VideoloftRuntime
    claims: dict[str, Any]
    camera: dict[str, Any]


@dataclass
class _PlaylistSequenceState:
    """Monotonic media sequence mapping for one signed live HLS token."""

    initialized: bool = False
    upstream_start: int = 0
    synthetic_start: int = 0
    offset: int = 0
    last_synthetic_end: int = -1
    discontinuity_sequence: int = 0


def _live_playlist_sequence_state(
    runtime: VideoloftRuntime, claims: dict[str, Any]
) -> _PlaylistSequenceState:
    """Return bounded per-token playlist sequence state."""
    states = runtime.extra.get(_PLAYLIST_STATE_EXTRA_KEY)
    if not isinstance(states, dict):
        states = {}
        runtime.extra[_PLAYLIST_STATE_EXTRA_KEY] = states
    now = time.monotonic()
    for key, value in list(states.items()):
        if (
            not isinstance(value, tuple)
            or len(value) != 2
            or now - float(value[0]) > _PLAYLIST_STATE_TTL_SECONDS
        ):
            states.pop(key, None)
    key = (
        claims.get("exp"),
        claims.get("cam"),
        claims.get("viewer"),
        claims.get("q"),
    )
    entry = states.get(key)
    if (
        isinstance(entry, tuple)
        and len(entry) == 2
        and isinstance(entry[1], _PlaylistSequenceState)
    ):
        states[key] = (now, entry[1])
        return entry[1]
    state = _PlaylistSequenceState()
    states[key] = (now, state)
    if len(states) > _PLAYLIST_STATE_MAX:
        oldest = min(states, key=lambda item: states[item][0])
        states.pop(oldest, None)
    return state


def _parse_sequence_tag(value: str, tag: str) -> int:
    if not value.isascii() or not value.isdigit():
        raise PlaylistError(f"Invalid {tag}")
    parsed = int(value)
    if parsed < 0:
        raise PlaylistError(f"Invalid {tag}")
    return parsed


def _plan_playlist_sequence(
    lines: list[str], state: _PlaylistSequenceState
) -> tuple[_PlaylistSequenceState, int, bool] | None:
    """Plan a monotonic media sequence for an upstream media playlist."""
    upstream_start: int | None = None
    upstream_disc: int | None = None
    segment_count = 0
    media_playlist = False
    for line in lines:
        stripped = line.strip().lstrip("\ufeff")
        if stripped.startswith("#EXTINF"):
            segment_count += 1
            media_playlist = True
            continue
        if stripped.startswith(
            (
                "#EXT-X-TARGETDURATION",
                "#EXT-X-PART:",
                "#EXT-X-PRELOAD-HINT",
                "#EXT-X-MAP",
            )
        ):
            media_playlist = True
        match = _MEDIA_SEQUENCE_RE.match(stripped)
        if match and upstream_start is None:
            upstream_start = _parse_sequence_tag(
                match.group(1), "media sequence"
            )
            continue
        match = _DISCONTINUITY_SEQUENCE_RE.match(stripped)
        if match and upstream_disc is None:
            upstream_disc = _parse_sequence_tag(
                match.group(1), "discontinuity sequence"
            )
    if not media_playlist:
        return None

    current = replace(state)
    start = 0 if upstream_start is None else upstream_start
    if not current.initialized:
        current.initialized = True
        current.upstream_start = start
        current.synthetic_start = start
        current.offset = 0
        current.last_synthetic_end = start + segment_count - 1
        if upstream_disc is not None:
            current.discontinuity_sequence = upstream_disc
    else:
        if start < current.upstream_start:
            # Upstream restart/republish: continue the client's media sequence
            # and advance the discontinuity sequence instead of rewinding.
            current.synthetic_start = max(
                current.last_synthetic_end + 1,
                current.synthetic_start + 1,
            )
            current.offset = current.synthetic_start - start
            current.discontinuity_sequence += 1
        else:
            current.synthetic_start = start + current.offset
        current.upstream_start = start
        current.last_synthetic_end = max(
            current.last_synthetic_end,
            current.synthetic_start + segment_count - 1,
        )
    write_discontinuity = (
        upstream_disc is not None or current.discontinuity_sequence > 0
    )
    return current, current.synthetic_start, write_discontinuity


def _is_media_playlist(playlist: str) -> bool:
    """Return True when an HLS playlist carries media rather than variants."""
    return not any(
        line.strip().startswith("#EXT-X-STREAM-INF")
        for line in playlist.splitlines()
    )


def _plain_error(status: int, text: str | None = None) -> web.Response:
    defaults = {
        401: "Unauthorized",
        403: "Forbidden",
        404: "Not Found",
        410: "Gone",
        413: "Payload Too Large",
        502: "Bad Gateway",
        503: "Service Unavailable",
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
    timeout: aiohttp.ClientTimeout | None = None,
) -> tuple[int, Any, bytes] | None:
    """Fetch an upstream URL with redirects disabled and a byte cap."""
    session = _get_client_session(hass)
    if timeout is None:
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


def _media_headers(
    *,
    accept: str = "*/*",
    extra: dict[str, str] | None = None,
) -> dict[str, str]:
    """Build explicit upstream media headers without forwarding client data."""
    headers = {
        "User-Agent": "VideoloftHA/1.0",
        "Accept": accept,
        "Referer": _UPSTREAM_REFERER,
    }
    if extra:
        headers.update(extra)
    return headers


async def _upstream_auth_headers(
    runtime: VideoloftRuntime,
    extra: dict[str, str] | None = None,
    *,
    accept: str = "*/*",
) -> dict[str, str] | None:
    try:
        token = await runtime.api.get_token()
    except Exception:
        return None
    if not isinstance(token, str) or not token:
        return None
    headers = _media_headers(accept=accept, extra=extra)
    headers["Authorization"] = f"ManythingToken {token}"
    return headers


async def _refresh_upstream_token(
    runtime: VideoloftRuntime, failed_token: str
) -> str | None:
    """Refresh one rejected upstream token without logging credentials."""
    api = runtime.api
    try:
        refresher = getattr(api, "_refresh_after_unauthorized", None)
        if callable(refresher):
            token = await refresher(failed_token)
        else:
            refresh = getattr(api, "refresh_token", None)
            if callable(refresh):
                await refresh()
            token = await api.get_token()
    except asyncio.CancelledError:
        raise
    except Exception:
        return None
    if isinstance(token, str) and token and token != failed_token:
        return token
    return None


async def _upstream_get_retry(
    hass: HomeAssistant,
    url: str,
    *,
    headers: dict[str, str],
    max_bytes: int = _DEFAULT_UPSTREAM_MAX_BYTES,
) -> tuple[int, Any, bytes] | None:
    """Fetch an idempotent upstream media resource with one bounded retry."""
    result: tuple[int, Any, bytes] | None = None
    for attempt in range(2):
        result = await _upstream_request(
            hass, "GET", url, headers=headers, max_bytes=max_bytes
        )
        if result is not None:
            status = int(result[0])
            if status not in (404, 408, 410, 429) and status < 500:
                return result
        if attempt == 0:
            await asyncio.sleep(_UPSTREAM_RETRY_DELAY_SECONDS)
    return result


async def _upstream_media_get(
    hass: HomeAssistant,
    runtime: VideoloftRuntime,
    url: str,
    *,
    max_bytes: int = _DEFAULT_UPSTREAM_MAX_BYTES,
    accept: str = "*/*",
    extra_headers: dict[str, str] | None = None,
    deadline: float | None = None,
) -> tuple[int, Any, bytes] | None:
    """GET upstream media with one token refresh and bounded transient retry."""
    loop = asyncio.get_running_loop()
    if deadline is None:
        deadline = loop.time() + _UPSTREAM_MEDIA_TOTAL_BUDGET_SECONDS
    remaining = deadline - loop.time()
    if remaining <= 0:
        return None
    try:
        token = await asyncio.wait_for(
            runtime.api.get_token(), timeout=remaining
        )
    except asyncio.CancelledError:
        raise
    except TimeoutError:
        return None
    except Exception:
        return None
    if not isinstance(token, str) or not token:
        return None
    headers = _media_headers(accept=accept, extra=extra_headers)
    headers["Authorization"] = f"ManythingToken {token}"
    refreshed = False
    result: tuple[int, Any, bytes] | None = None
    delay = _UPSTREAM_RETRY_DELAY_SECONDS
    attempts = 0
    while True:
        remaining = deadline - loop.time()
        if remaining <= 0:
            return result
        request_timeout = aiohttp.ClientTimeout(
            total=min(_UPSTREAM_MEDIA_TIMEOUT_SECONDS, remaining),
            connect=min(5.0, _UPSTREAM_MEDIA_TIMEOUT_SECONDS, remaining),
            sock_read=min(_UPSTREAM_MEDIA_TIMEOUT_SECONDS, remaining),
        )
        result = await _upstream_request(
            hass,
            "GET",
            url,
            headers=headers,
            max_bytes=max_bytes,
            timeout=request_timeout,
        )
        attempts += 1
        status = int(result[0]) if result is not None else None
        if status == 401 and not refreshed:
            remaining = deadline - loop.time()
            if remaining <= 0:
                return None
            try:
                new_token = await asyncio.wait_for(
                    _refresh_upstream_token(runtime, token), timeout=remaining
                )
            except asyncio.CancelledError:
                raise
            except TimeoutError:
                return None
            if new_token:
                refreshed = True
                token = new_token
                headers["Authorization"] = f"ManythingToken {token}"
                continue
            return result
        transient = status is None or status >= 500 or status in (
            404,
            408,
            410,
            429,
        )
        if not transient:
            return result
        if status in (404, 408, 410, 429) and attempts >= 2:
            return result
        remaining = deadline - loop.time()
        if remaining <= 0:
            return result
        # Upstream live edges can answer 5xx for several seconds while
        # rotating/republishing. Keep retrying within the request deadline
        # instead of surfacing a short 502 to libav's HLS demuxer.
        await asyncio.sleep(min(delay, remaining))
        delay = min(delay * 2, _UPSTREAM_MEDIA_RETRY_MAX_DELAY_SECONDS)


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


def _subpath_under_base(path: str, base_dir: str) -> str:
    if not isinstance(path, str) or not path.startswith("/") or "\\" in path:
        raise PlaylistError("Invalid URI path")
    if "//" in path or "/./" in path or path.endswith("/."):
        raise PlaylistError("Invalid URI path")
    norm = posixpath.normpath(path)
    if norm == base_dir.rstrip("/") or not norm.startswith(base_dir):
        raise PlaylistError("URI outside stream")
    return _validate_relative_path(norm[len(base_dir) :])


def _resolve_playlist_uri(
    uri: str,
    *,
    scheme: str,
    netloc: str,
    base_dir: str,
    playlist_path: str = "",
) -> tuple[str, str]:
    """Resolve one playlist URI to a safe path relative to the stream base."""
    if not isinstance(uri, str) or not uri.strip():
        raise PlaylistError("Missing URI")
    raw = uri.strip()
    if any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in raw):
        raise PlaylistError("Invalid URI")
    try:
        split = urlsplit(raw)
    except ValueError as err:
        raise PlaylistError("Invalid URI") from err
    if split.fragment:
        raise PlaylistError("Invalid URI fragment")
    if any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in split.query):
        raise PlaylistError("Invalid URI query")
    if split.scheme or split.netloc:
        if (
            split.scheme.lower() != scheme.lower()
            or split.netloc.lower() != netloc.lower()
        ):
            raise PlaylistError("Cross-origin URI not allowed")
        path = _subpath_under_base(split.path, base_dir)
    elif split.path.startswith("/"):
        path = _subpath_under_base(split.path, base_dir)
    else:
        raw_path = split.path
        if not raw_path or "\\" in raw_path or raw_path.endswith("/"):
            raise PlaylistError("Invalid path")
        parts = raw_path.split("/")
        if any(part in ("", ".") for part in parts):
            raise PlaylistError("Invalid path")
        playlist_dir = posixpath.dirname(playlist_path or "")
        joined = posixpath.join(playlist_dir, raw_path) if playlist_dir else raw_path
        norm = posixpath.normpath(joined)
        if norm in ("", ".", "..") or norm.startswith("../") or norm.startswith("/"):
            raise PlaylistError("Invalid path")
        path = _validate_relative_path(norm)
    return path, split.query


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


def rewrite_hls_playlist(
    playlist: str,
    *,
    token: str,
    base_url: str,
    playlist_path: str = "",
    sequence_state: _PlaylistSequenceState | None = None,
) -> str:
    """Rewrite HLS URIs through our scoped proxy, preserving same-stream scope."""
    scheme, netloc, base_dir = _validate_base_stream_url(base_url)
    if not isinstance(token, str) or not token:
        raise PlaylistError("Missing media token")
    playlist = playlist.lstrip("\ufeff")
    current_path = ""
    if playlist_path:
        current_path = _validate_relative_path(playlist_path)

    lines = playlist.splitlines()
    plan = (
        _plan_playlist_sequence(lines, sequence_state)
        if sequence_state is not None
        else None
    )
    media_idx: int | None = None
    disc_idx: int | None = None
    sequence_start = 0
    write_disc = False
    next_state: _PlaylistSequenceState | None = None
    if plan is not None:
        next_state, sequence_start, write_disc = plan
        lines = list(lines)
        for index, line in enumerate(lines):
            stripped = line.strip()
            if media_idx is None and _MEDIA_SEQUENCE_RE.match(stripped):
                media_idx = index
            if disc_idx is None and _DISCONTINUITY_SEQUENCE_RE.match(stripped):
                disc_idx = index
        if media_idx is None:
            insert_at = (
                1
                if lines and lines[0].strip().lstrip("\ufeff") == "#EXTM3U"
                else 0
            )
            lines.insert(insert_at, f"#EXT-X-MEDIA-SEQUENCE:{sequence_start}")
            if disc_idx is not None and disc_idx >= insert_at:
                disc_idx += 1
            media_idx = insert_at
        if write_disc and disc_idx is None:
            disc_idx = media_idx + 1
            lines.insert(
                disc_idx,
                f"#EXT-X-DISCONTINUITY-SEQUENCE:{next_state.discontinuity_sequence}",
            )

    def _resolve(value: str) -> str:
        path, query = _resolve_playlist_uri(
            value,
            scheme=scheme,
            netloc=netloc,
            base_dir=base_dir,
            playlist_path=current_path,
        )
        return _proxy_media_url(token, path, query)

    rewritten: list[str] = []
    for index, line in enumerate(lines):
        if next_state is not None:
            if index == media_idx:
                rewritten.append(f"#EXT-X-MEDIA-SEQUENCE:{sequence_start}")
                continue
            if index == disc_idx and write_disc:
                rewritten.append(
                    "#EXT-X-DISCONTINUITY-SEQUENCE:"
                    f"{next_state.discontinuity_sequence}"
                )
                continue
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
                    raise PlaylistError("Invalid URI attribute")
                else:
                    value = raw.strip()
                return f'URI="{_resolve(value)}"'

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
        rewritten.append(_resolve(stripped))

    if sequence_state is not None and next_state is not None:
        sequence_state.__dict__.update(next_state.__dict__)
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
        is_native = isinstance(viewer, str) and viewer.startswith("ha_native:")
        prefer = "hls" if expected_kind == KIND_LIVE_HLS else "webrtc"
        if is_native:
            # Native HA camera streams only fetch this signed URL when playback
            # actually starts, so creating the on-demand session here preserves
            # zero upstream activity for idle cameras. A concurrent request can
            # arrive while the first start is still in flight; joining the
            # start lock or retrying a transient failure avoids a spurious 410.
            for attempt in range(2):
                session = live.get_session(camera_uidd)
                try:
                    touched = await live.async_touch(camera_uidd, viewer)
                except asyncio.CancelledError:
                    raise
                except Exception:
                    return None, _plain_error(502)
                if (
                    touched
                    and session is not None
                    and getattr(session, "state", None) == "active"
                ):
                    break
                try:
                    session_started = await live.async_start(
                        camera_uidd, viewer, prefer=prefer
                    )
                except asyncio.CancelledError:
                    raise
                except Exception:
                    return None, _plain_error(503)
                state = getattr(session_started, "state", None)
                if state == "active":
                    try:
                        touched = await live.async_touch(camera_uidd, viewer)
                    except asyncio.CancelledError:
                        raise
                    except Exception:
                        return None, _plain_error(503)
                    break
                if attempt == 0 and state == "error":
                    await asyncio.sleep(0.15)
                elif state in ("starting", "unavailable", "error"):
                    # Stream worker retries 5xx with bounded backoff; a 410
                    # makes libav treat the playlist URL as permanently gone.
                    break
            session = live.get_session(camera_uidd)
            if session is None:
                return None, _plain_error(410)
            if getattr(session, "state", None) != "active":
                return None, _plain_error(503)
            if not touched:
                return None, _plain_error(503)
            return (context, session), None
        try:
            touched = await live.async_touch(camera_uidd, viewer)
        except asyncio.CancelledError:
            raise
        except Exception:
            return None, _plain_error(502)
        if not touched:
            return None, _plain_error(410)
        session = live.get_session(camera_uidd)
        if session is None or session.state != "active":
            return None, _plain_error(410)
        return (context, session), None


def _select_media_candidates(
    session: Any,
    quality: str,
    hd_attr: str,
    sd_attr: str,
) -> list[str]:
    """Return ordered upstream URLs for the requested quality."""
    hd_url = getattr(session, hd_attr, None)
    sd_url = getattr(session, sd_attr, None)
    hd = hd_url if isinstance(hd_url, str) and hd_url else None
    sd = sd_url if isinstance(sd_url, str) and sd_url else None
    if quality == "sd":
        return [sd] if sd else []
    candidates: list[str] = []
    if hd:
        candidates.append(hd)
    if sd and sd not in candidates:
        candidates.append(sd)
    return candidates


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
        hls_urls = _select_media_candidates(session, quality, "hls_url", "hls_url_sd")
        if not hls_urls:
            return _plain_error(404)
        hass = _request_hass(request)
        if hass is None:
            return _plain_error(502)
        loop = asyncio.get_running_loop()
        live = context.runtime.live
        recover = (
            getattr(live, "async_recover_media", None) if live is not None else None
        )
        viewer = context.claims.get("viewer")
        can_recover = callable(recover) and isinstance(viewer, str) and bool(viewer)
        media_ready = getattr(live, "media_ready", None)
        cold_start = True
        if callable(media_ready):
            try:
                cold_start = not bool(media_ready(context.claims["cam"]))
            except Exception:
                cold_start = False
        else:
            cold_start = False
        retry_budget = (
            _UPSTREAM_MEDIA_COLD_START_BUDGET_SECONDS
            if cold_start
            else _UPSTREAM_MEDIA_INITIAL_BUDGET_SECONDS
        )
        overall_deadline = loop.time() + _UPSTREAM_MEDIA_TOTAL_BUDGET_SECONDS
        initial_deadline = min(overall_deadline, loop.time() + retry_budget)
        playlist_body: bytes | None = None
        hls_url: str | None = None
        for phase in range(2):
            if phase == 0:
                if can_recover:
                    deadline = min(
                        initial_deadline,
                        loop.time() + _UPSTREAM_MEDIA_RECOVERY_PROBE_SECONDS,
                    )
                else:
                    deadline = initial_deadline
            else:
                deadline = min(
                    overall_deadline,
                    loop.time() + retry_budget,
                )
            for index, candidate in enumerate(hls_urls):
                if loop.time() >= deadline:
                    break
                candidate_deadline = deadline
                remaining_candidates = len(hls_urls) - index
                if remaining_candidates > 1:
                    remaining = deadline - loop.time()
                    if remaining > 0:
                        candidate_deadline = (
                            loop.time() + remaining / remaining_candidates
                        )
                try:
                    upstream = await _upstream_media_get(
                        hass,
                        context.runtime,
                        candidate,
                        max_bytes=_PLAYLIST_MAX_BYTES,
                        accept="application/vnd.apple.mpegurl, application/x-mpegurl, */*",
                        deadline=candidate_deadline,
                    )
                except asyncio.CancelledError:
                    raise
                except Exception:
                    upstream = None
                if upstream is not None and int(upstream[0]) == 200:
                    hls_url = candidate
                    playlist_body = upstream[2]
                    break
            if hls_url is not None and playlist_body is not None:
                break
            if phase == 1:
                break
            refreshed = None
            if can_recover:
                remaining = overall_deadline - loop.time()
                if remaining <= 0:
                    break
                try:
                    refreshed = await asyncio.wait_for(
                        recover(context.claims["cam"], viewer, prefer="hls"),
                        timeout=remaining,
                    )
                except asyncio.CancelledError:
                    raise
                except TimeoutError:
                    refreshed = None
                except Exception:
                    refreshed = None
            if refreshed is None:
                break
            session = refreshed
            hls_urls = _select_media_candidates(
                session, quality, "hls_url", "hls_url_sd"
            )
            if not hls_urls:
                break
        if hls_url is None or playlist_body is None:
            return _plain_error(502)
        try:
            playlist = playlist_body.decode("utf-8", errors="replace")
            rewritten = rewrite_hls_playlist(
                playlist,
                token=token,
                base_url=hls_url,
                sequence_state=_live_playlist_sequence_state(
                    context.runtime, context.claims
                ),
            )
        except PlaylistError:
            return _plain_error(502)
        if _is_media_playlist(playlist):
            marker = getattr(live, "mark_media_served", None)
            if callable(marker):
                marker(context.claims["cam"])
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
        hls_urls = _select_media_candidates(session, quality, "hls_url", "hls_url_sd")
        if not hls_urls:
            return _plain_error(404)
        try:
            validated_path = _validate_relative_path(path)
        except PlaylistError:
            return _plain_error(404)
        hass = _request_hass(request)
        if hass is None:
            return _plain_error(502)

        extra_headers: dict[str, str] = {}
        if range_header := request.headers.get("Range"):
            extra_headers["Range"] = range_header
        loop = asyncio.get_running_loop()
        live = context.runtime.live
        recover = (
            getattr(live, "async_recover_media", None) if live is not None else None
        )
        viewer = context.claims.get("viewer")
        can_recover = callable(recover) and isinstance(viewer, str) and bool(viewer)
        media_ready = getattr(live, "media_ready", None)
        cold_start = True
        if callable(media_ready):
            try:
                cold_start = not bool(media_ready(context.claims["cam"]))
            except Exception:
                cold_start = False
        else:
            cold_start = False
        retry_budget = (
            _UPSTREAM_MEDIA_COLD_START_BUDGET_SECONDS
            if cold_start
            else _UPSTREAM_MEDIA_INITIAL_BUDGET_SECONDS
        )
        segment_budget = _UPSTREAM_SEGMENT_BUDGET_SECONDS
        if cold_start:
            segment_budget = max(
                segment_budget,
                retry_budget + _UPSTREAM_MEDIA_RECOVERY_PROBE_SECONDS,
            )
        overall_deadline = loop.time() + segment_budget
        initial_deadline = min(overall_deadline, loop.time() + retry_budget)
        upstream: tuple[int, Any, bytes] | None = None
        hls_url: str | None = None
        for phase in range(2):
            if phase == 0:
                if can_recover:
                    deadline = min(
                        initial_deadline,
                        loop.time() + _UPSTREAM_MEDIA_RECOVERY_PROBE_SECONDS,
                    )
                else:
                    deadline = initial_deadline
            else:
                deadline = min(
                    overall_deadline,
                    loop.time() + retry_budget,
                )
            for index, candidate in enumerate(hls_urls):
                if loop.time() >= deadline:
                    break
                candidate_deadline = deadline
                remaining_candidates = len(hls_urls) - index
                if remaining_candidates > 1:
                    remaining = deadline - loop.time()
                    if remaining > 0:
                        candidate_deadline = (
                            loop.time() + remaining / remaining_candidates
                        )
                try:
                    upstream_url = build_upstream_url(
                        candidate, validated_path, request.query_string
                    )
                except PlaylistError:
                    return _plain_error(404)
                try:
                    result = await _upstream_media_get(
                        hass,
                        context.runtime,
                        upstream_url,
                        extra_headers=extra_headers,
                        deadline=candidate_deadline,
                    )
                except asyncio.CancelledError:
                    raise
                except Exception:
                    result = None
                if result is not None and 200 <= int(result[0]) < 300:
                    upstream = result
                    hls_url = candidate
                    break
            if upstream is not None and hls_url is not None:
                break
            if phase == 1:
                break
            refreshed = None
            if can_recover:
                remaining = overall_deadline - loop.time()
                if remaining <= 0:
                    break
                try:
                    refreshed = await asyncio.wait_for(
                        recover(context.claims["cam"], viewer, prefer="hls"),
                        timeout=remaining,
                    )
                except asyncio.CancelledError:
                    raise
                except TimeoutError:
                    refreshed = None
                except Exception:
                    refreshed = None
            if refreshed is None:
                break
            session = refreshed
            hls_urls = _select_media_candidates(
                session, quality, "hls_url", "hls_url_sd"
            )
            if not hls_urls:
                break
        if upstream is None or hls_url is None:
            return _plain_error(502)
        status, resp_headers, body = upstream

        content_type = str(
            resp_headers.get("Content-Type", "application/octet-stream")
        ).split(";", 1)[0].strip().lower()
        marker = getattr(live, "mark_media_served", None)
        if content_type in _PLAYLIST_CONTENT_TYPES or (
            validated_path.lower().endswith(".m3u8")
            and body.lstrip().startswith(b"#EXTM3U")
        ):
            try:
                playlist = body.decode("utf-8", errors="replace")
                if not playlist.lstrip("\ufeff \t\r\n").startswith("#EXTM3U"):
                    raise PlaylistError("Not an HLS playlist")
                rewritten = rewrite_hls_playlist(
                    playlist,
                    token=token,
                    base_url=hls_url,
                    playlist_path=validated_path,
                    sequence_state=_live_playlist_sequence_state(
                        context.runtime, context.claims
                    ),
                )
            except PlaylistError:
                return _plain_error(502)
            if _is_media_playlist(playlist) and callable(marker):
                marker(context.claims["cam"])
            return web.Response(
                body=rewritten.encode("utf-8"),
                headers={
                    "Content-Type": "application/vnd.apple.mpegurl",
                    "Cache-Control": "private, no-store",
                },
            )

        if callable(marker):
            marker(context.claims["cam"])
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
        whep_urls = _select_media_candidates(session, quality, "whep_url", "whep_url_sd")
        if not whep_urls:
            return _plain_error(404)
        hass = _request_hass(request)
        if hass is None:
            return _plain_error(502)
        headers = await _upstream_auth_headers(
            context.runtime,
            {
                "Content-Type": "application/sdp",
                "Origin": _UPSTREAM_ORIGIN,
            },
            accept="application/sdp",
        )
        if headers is None:
            return _plain_error(502)
        try:
            offer = await request.read()
        except Exception:
            return _plain_error(502)
        if len(offer) > _SDP_MAX_BYTES:
            return _plain_error(413)
        upstream: tuple[int, Any, bytes] | None = None
        for whep_url in whep_urls:
            try:
                result = await _upstream_request(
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
                result = None
            if result is not None and 200 <= int(result[0]) < 300:
                upstream = result
                break
            if result is not None and int(result[0]) == 401:
                token_header = headers.get("Authorization", "")
                failed = token_header.split(" ", 1)[-1]
                refreshed = await _refresh_upstream_token(context.runtime, failed)
                if refreshed:
                    headers = dict(headers)
                    headers["Authorization"] = f"ManythingToken {refreshed}"
                    try:
                        result = await _upstream_request(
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
                        result = None
                    if result is not None and 200 <= int(result[0]) < 300:
                        upstream = result
                        break
        if upstream is None:
            return _plain_error(502)
        status, resp_headers, body = upstream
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
