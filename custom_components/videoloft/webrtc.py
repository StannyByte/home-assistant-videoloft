"""Home Assistant camera WebRTC provider for Videoloft cameras."""

from __future__ import annotations

import asyncio
import logging
import re
from typing import Any
from urllib.parse import urlsplit

import aiohttp
try:
    from homeassistant.components.camera import (
        CameraWebRTCProvider,
        WebRTCAnswer,
        WebRTCError,
        async_register_webrtc_provider,
    )
    _CAMERA_AVAILABLE = True
except Exception:  # pragma: no cover - optional camera deps in minimal test envs
    _CAMERA_AVAILABLE = False

    class CameraWebRTCProvider:  # type: ignore[no-redef]
        """Fallback base when the camera component is unavailable."""

    class WebRTCAnswer:  # type: ignore[no-redef]
        def __init__(self, answer: str) -> None:
            self.answer = answer

    class WebRTCError:  # type: ignore[no-redef]
        def __init__(self, code: str, message: str) -> None:
            self.code = code
            self.message = message

    def async_register_webrtc_provider(hass, provider):  # type: ignore[no-redef]
        return lambda: None

from homeassistant.core import HomeAssistant, callback

from .api import _read_bounded
from .media import peek_token_claims
from .runtime import get_runtime
from homeassistant.helpers.aiohttp_client import async_get_clientsession

_LOGGER = logging.getLogger(__name__)

DATA_PROVIDER = "videoloft_webrtc"
_MEDIA_PATH_RE = re.compile(r"^/api/videoloft/media/([^/]+)/live\.m3u8$")


class VideoloftWebRTCProvider(CameraWebRTCProvider):
    """Proxy Home Assistant camera WebRTC offers to Videoloft WHEP."""

    def __init__(self, hass: HomeAssistant) -> None:
        """Initialise the provider."""
        self.hass = hass
        self._sessions: dict[str, tuple[Any, str, str]] = {}

    @property
    def domain(self) -> str:
        """Return the integration domain."""
        return "videoloft"

    @callback
    def async_is_supported(self, stream_source: str) -> bool:
        """Support only this integration's own signed HLS stream URLs."""
        if not isinstance(stream_source, str):
            return False
        try:
            parsed = urlsplit(stream_source)
        except ValueError:
            return False
        if (
            parsed.scheme not in ("http", "https")
            or not parsed.netloc
            or parsed.username
            or parsed.password
            or parsed.query
            or parsed.fragment
        ):
            return False
        match = _MEDIA_PATH_RE.fullmatch(parsed.path)
        if match is None:
            return False
        token = match.group(1)
        claims = peek_token_claims(token)
        if not isinstance(claims, dict) or claims.get("kind") != "live_hls":
            return False
        entry_id = claims.get("entry")
        if not isinstance(entry_id, str) or not entry_id:
            return False
        runtime = get_runtime(self.hass, entry_id)
        if runtime is None or runtime.media is None:
            return False
        try:
            verified = runtime.media.verify(token)
        except Exception:
            return False
        if verified.get("kind") != "live_hls":
            return False
        try:
            from homeassistant.helpers.network import get_url

            base_url = get_url(self.hass)
        except Exception:
            base_url = None
        if base_url:
            try:
                base = urlsplit(base_url)
            except ValueError:
                return False
            if base.scheme != parsed.scheme or base.netloc != parsed.netloc:
                return False
        return True

    async def async_handle_async_webrtc_offer(
        self,
        camera: Any,
        offer_sdp: str,
        session_id: str,
        send_message: Any,
    ) -> None:
        """Negotiate a WHEP session for a Videoloft camera."""
        runtime = getattr(camera, "_runtime", None)
        uidd = getattr(camera, "uidd", None)
        if runtime is None or not isinstance(uidd, str) or runtime.live is None:
            send_message(
                WebRTCError("webrtc_unavailable", "WebRTC is unavailable")
            )
            return
        viewer_id = f"ha_webrtc:{session_id}"
        try:
            session = await runtime.live.async_start(
                uidd, viewer_id, prefer="webrtc"
            )
        except asyncio.CancelledError:
            raise
        except Exception:
            send_message(
                WebRTCError("webrtc_unavailable", "WebRTC is unavailable")
            )
            return
        whep_url = getattr(session, "whep_url", None)
        if (
            getattr(session, "state", None) != "active"
            or not isinstance(whep_url, str)
            or not whep_url.startswith("https://")
        ):
            try:
                await runtime.live.async_stop(uidd, viewer_id)
            except Exception:
                pass
            send_message(
                WebRTCError("webrtc_unavailable", "WebRTC is unavailable")
            )
            return
        try:
            token = await runtime.api.get_token()
            headers = {
                "Authorization": f"ManythingToken {token}",
                "Content-Type": "application/sdp",
            }
            http = async_get_clientsession(self.hass)
            timeout = aiohttp.ClientTimeout(total=20)
            if len(offer_sdp.encode("utf-8")) > 1024 * 1024:
                raise RuntimeError("WebRTC offer too large")
            async with http.post(
                whep_url,
                headers=headers,
                data=offer_sdp.encode("utf-8"),
                timeout=timeout,
                allow_redirects=False,
            ) as response:
                if response.status < 200 or response.status >= 300:
                    raise RuntimeError("WHEP negotiation failed")
                body = await _read_bounded(response, 1024 * 1024)
                if body is None:
                    raise RuntimeError("WHEP answer too large")
                answer = body.decode("utf-8", errors="replace")
        except asyncio.CancelledError:
            await runtime.live.async_stop(uidd, viewer_id)
            raise
        except Exception:
            await runtime.live.async_stop(uidd, viewer_id)
            send_message(
                WebRTCError("webrtc_offer_failed", "WebRTC negotiation failed")
            )
            return
        self._sessions[session_id] = (runtime.live, uidd, viewer_id)
        send_message(WebRTCAnswer(answer=answer))

    async def async_on_webrtc_candidate(self, session_id: str, candidate: Any) -> None:
        """Single-shot WHEP negotiation ignores trickle candidates."""
        return None

    @callback
    def async_close_session(self, session_id: str) -> None:
        """Release the viewer lease when the WebRTC session closes."""
        entry = self._sessions.pop(session_id, None)
        if not entry:
            return
        live, uidd, viewer_id = entry
        self.hass.async_create_task(live.async_stop(uidd, viewer_id))

    async def async_get_image(
        self, camera: Any, width: int | None = None, height: int | None = None
    ) -> bytes | None:
        """Use the existing on-demand snapshot path."""
        getter = getattr(camera, "async_camera_image", None)
        if not callable(getter):
            return None
        return await getter(width, height)


async def async_register_webrtc(hass: HomeAssistant) -> None:
    """Register the provider once for this Home Assistant instance."""
    if not _CAMERA_AVAILABLE:
        return
    existing = hass.data.get(DATA_PROVIDER)
    if isinstance(existing, dict) and existing.get("unregister"):
        return
    provider = VideoloftWebRTCProvider(hass)
    remove = async_register_webrtc_provider(hass, provider)
    hass.data[DATA_PROVIDER] = {"provider": provider, "unregister": remove}


async def async_unregister_webrtc(hass: HomeAssistant) -> None:
    """Unregister the provider if it was registered."""
    existing = hass.data.pop(DATA_PROVIDER, None)
    if not isinstance(existing, dict):
        return
    remove = existing.get("unregister")
    if callable(remove):
        try:
            remove()
        except Exception:
            pass
