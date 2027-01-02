"""Home Assistant camera WebRTC provider for Videoloft cameras."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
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

# The native HA WebRTC player does not wait for ICE gathering. Give local and
# reflexive/relay candidates a bounded window to arrive, then post a complete
# offer to WHEP. Host-only candidates wait longer so a slow STUN reply is not
# cut off before the remote peer can reach the browser.
CANDIDATE_SETTLE_SECONDS = 0.15
CANDIDATE_HOST_SETTLE_SECONDS = 0.65
CANDIDATE_MAX_WAIT_SECONDS = 1.5
CANDIDATE_MAX_COUNT = 32
CANDIDATE_MAX_LENGTH = 4096
OFFER_ATTEMPTS = 2
WHEP_ATTEMPTS = 2
RETRY_DELAY_SECONDS = 0.15
WHEP_TIMEOUT_SECONDS = 20
HEARTBEAT_MAX_SECONDS = 5.0
DEFAULT_IDLE_TIMEOUT_SECONDS = 20.0
_UPSTREAM_USER_AGENT = "VideoloftHA/1.0"
_UPSTREAM_REFERER = "https://app.videoloft.com/"
_UPSTREAM_ORIGIN = "https://app.videoloft.com"


@dataclass
class _Lease:
    """One native WebRTC viewer lease and its keepalive task."""

    live: Any
    uidd: str
    viewer_id: str
    session_id: str | None = None
    send_message: Any = None
    acquired: bool = False
    closed: bool = False
    stop_scheduled: bool = False
    failures: int = 0
    heartbeat_task: asyncio.Task[Any] | None = None


@dataclass
class _PendingOffer:
    """Trickle candidates collected while one WHEP offer is negotiated."""

    uidd: str
    lease: _Lease | None = None
    candidates: list[str] = field(default_factory=list)
    candidate_event: asyncio.Event = field(default_factory=asyncio.Event)
    last_candidate_at: float = 0.0
    has_non_host: bool = False
    closed: bool = False


@dataclass
class _ActiveSession:
    """A negotiated browser WebRTC session holding a live lease."""

    uidd: str
    lease: _Lease


def _candidate_text(candidate: Any) -> str | None:
    """Return a safe single-line ICE candidate string from HA input."""
    raw: Any = None
    if isinstance(candidate, str):
        raw = candidate
    elif isinstance(candidate, dict):
        raw = candidate.get("candidate")
    else:
        raw = getattr(candidate, "candidate", None)
    if not isinstance(raw, str):
        return None
    raw = raw.strip()
    if not raw or len(raw) > CANDIDATE_MAX_LENGTH:
        return None
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in raw):
        return None
    return raw


def _base_urls(hass: HomeAssistant) -> list[tuple[str, str]]:
    """Return configured HA base URLs, preferring server-reachable ones."""
    try:
        from homeassistant.helpers.network import get_url
    except Exception:
        return []
    candidates: list[tuple[str, str]] = []
    seen: set[tuple[str, str]] = set()
    option_sets = (
        {"allow_external": False, "allow_cloud": False},
        {"allow_cloud": False},
        {},
    )
    for options in option_sets:
        try:
            url = get_url(hass, **options)
        except Exception:
            continue
        try:
            parsed = urlsplit(url)
        except ValueError:
            continue
        if parsed.scheme not in ("http", "https") or not parsed.netloc:
            continue
        key = (parsed.scheme, parsed.netloc.lower())
        if key not in seen:
            seen.add(key)
            candidates.append(key)
    return candidates


class VideoloftWebRTCProvider(CameraWebRTCProvider):
    """Proxy Home Assistant camera WebRTC offers to Videoloft WHEP."""

    def __init__(self, hass: HomeAssistant) -> None:
        """Initialise the provider."""
        self.hass = hass
        self._sessions: dict[str, _ActiveSession] = {}
        self._pending: dict[str, _PendingOffer] = {}
        self._background_tasks: set[asyncio.Task[Any]] = set()
        self._stop_tasks: set[asyncio.Task[Any]] = set()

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
        base_urls = _base_urls(self.hass)
        if base_urls:
            if (parsed.scheme, parsed.netloc.lower()) not in base_urls:
                # The configured internal and external URLs can differ; also
                # accept any address HA itself considers this instance.
                try:
                    from homeassistant.helpers.network import is_hass_url

                    if not is_hass_url(self.hass, stream_source):
                        return False
                except Exception:
                    return False
        return True

    # ------------------------------------------------------------------
    # Task and lease helpers
    # ------------------------------------------------------------------

    def _create_task(
        self, coro: Any, name: str, *, background: bool
    ) -> asyncio.Task[Any]:
        creator = getattr(self.hass, "async_create_background_task", None)
        if background and callable(creator):
            return creator(coro, name)
        creator = getattr(self.hass, "async_create_task", None)
        if callable(creator):
            return creator(coro, name)
        return asyncio.create_task(coro, name=name)

    def _track_task(self, task: asyncio.Task[Any], bucket: set[asyncio.Task[Any]]) -> None:
        bucket.add(task)
        task.add_done_callback(bucket.discard)

    async def _async_stop_lease(self, live: Any, uidd: str, viewer_id: str) -> None:
        stopper = getattr(live, "async_stop", None)
        if not callable(stopper):
            return
        try:
            await stopper(uidd, viewer_id)
        except asyncio.CancelledError:
            raise
        except Exception:
            pass

    def _schedule_stop(self, lease: _Lease) -> None:
        if lease.stop_scheduled:
            return
        lease.stop_scheduled = True
        coro = self._async_stop_lease(lease.live, lease.uidd, lease.viewer_id)
        task = self._create_task(
            coro, f"videoloft webrtc stop {lease.uidd}", background=False
        )
        self._track_task(task, self._stop_tasks)

    def _close_lease(self, lease: _Lease | None) -> None:
        if lease is None:
            return
        lease.closed = True
        heartbeat = lease.heartbeat_task
        lease.heartbeat_task = None
        if (
            heartbeat is not None
            and not heartbeat.done()
            and heartbeat is not asyncio.current_task()
        ):
            heartbeat.cancel()
        if lease.session_id:
            active = self._sessions.get(lease.session_id)
            if active is not None and active.lease is lease:
                self._sessions.pop(lease.session_id, None)
            pending = self._pending.get(lease.session_id)
            if pending is not None:
                pending.closed = True
                pending.candidate_event.set()
        if lease.acquired:
            self._schedule_stop(lease)

    def _heartbeat_interval(self, live: Any) -> float:
        timeout = getattr(live, "_idle_timeout", DEFAULT_IDLE_TIMEOUT_SECONDS)
        try:
            timeout = float(timeout)
        except (TypeError, ValueError):
            timeout = DEFAULT_IDLE_TIMEOUT_SECONDS
        if timeout <= 0:
            timeout = DEFAULT_IDLE_TIMEOUT_SECONDS
        return max(0.02, min(HEARTBEAT_MAX_SECONDS, timeout / 3.0))

    def _start_heartbeat(self, lease: _Lease) -> None:
        if lease.closed or lease.heartbeat_task is not None:
            return
        live = lease.live
        heartbeat = getattr(live, "async_heartbeat", None)
        touch = getattr(live, "async_touch", None)
        if not callable(heartbeat) and not callable(touch):
            return
        interval = self._heartbeat_interval(live)
        task = self._create_task(
            self._heartbeat_loop(lease, interval),
            f"videoloft webrtc heartbeat {lease.uidd}",
            background=True,
        )
        lease.heartbeat_task = task
        self._track_task(task, self._background_tasks)

    async def _heartbeat_loop(self, lease: _Lease, interval: float) -> None:
        try:
            while not lease.closed:
                await asyncio.sleep(interval)
                if lease.closed:
                    return
                live = lease.live
                heartbeat = getattr(live, "async_heartbeat", None)
                if not callable(heartbeat):
                    heartbeat = getattr(live, "async_touch", None)
                if not callable(heartbeat):
                    return
                try:
                    ok = await heartbeat(lease.uidd, lease.viewer_id)
                except asyncio.CancelledError:
                    raise
                except Exception:
                    ok = False
                if lease.closed:
                    return
                if ok is not False:
                    lease.failures = 0
                    continue
                # The lease expired or a transient heartbeat failed. Re-arm
                # once; if that fails too, close and let the card recover.
                recovered = await self._rearm_lease(lease)
                if recovered:
                    lease.failures = 0
                    continue
                lease.failures += 1
                if lease.failures >= 2:
                    lease.closed = True
                    self._notify_error(
                        lease,
                        "webrtc_offer_failed",
                        "WebRTC negotiation failed",
                    )
                    self._close_lease(lease)
                    return
        except asyncio.CancelledError:
            raise

    async def _rearm_lease(self, lease: _Lease) -> bool:
        starter = getattr(lease.live, "async_start", None)
        if not callable(starter):
            return False
        try:
            session = await starter(
                lease.uidd, lease.viewer_id, prefer="webrtc"
            )
        except asyncio.CancelledError:
            raise
        except Exception:
            return False
        return (
            lease.uidd == getattr(session, "uidd", lease.uidd)
            and getattr(session, "state", None) == "active"
            and bool(self._whep_candidates(session))
        )

    def _notify_error(self, lease: _Lease, code: str, message: str) -> None:
        sender = lease.send_message
        if not callable(sender):
            return
        try:
            sender(WebRTCError(code, message))
        except Exception:
            pass

    @staticmethod
    def _send_error(send_message: Any, code: str, message: str) -> None:
        if not callable(send_message):
            return
        try:
            send_message(WebRTCError(code, message))
        except Exception:
            pass

    # ------------------------------------------------------------------
    # Candidate gathering
    # ------------------------------------------------------------------

    async def _wait_for_candidates(self, pending: _PendingOffer) -> None:
        loop = asyncio.get_running_loop()
        deadline = loop.time() + CANDIDATE_MAX_WAIT_SECONDS
        event = pending.candidate_event
        while not pending.closed and not (pending.lease and pending.lease.closed):
            now = loop.time()
            remaining_max = deadline - now
            if remaining_max <= 0:
                return
            if pending.candidates:
                settle = (
                    CANDIDATE_SETTLE_SECONDS
                    if pending.has_non_host
                    else CANDIDATE_HOST_SETTLE_SECONDS
                )
                quiet_remaining = pending.last_candidate_at + settle - now
                if quiet_remaining <= 0:
                    return
                timeout = min(quiet_remaining, remaining_max)
            else:
                timeout = remaining_max
            event.clear()
            if pending.closed or (pending.lease and pending.lease.closed):
                return
            try:
                await asyncio.wait_for(event.wait(), timeout=max(0.001, timeout))
            except asyncio.TimeoutError:
                continue
            except asyncio.CancelledError:
                raise

    @staticmethod
    def _merge_candidates(offer_sdp: str, candidates: list[str]) -> str:
        sdp = offer_sdp
        if not sdp.endswith("\r\n"):
            sdp = sdp.rstrip("\r\n") + "\r\n"
        for raw in candidates:
            line = f"a={raw}"
            if line not in sdp:
                sdp += f"{line}\r\n"
        return sdp

    async def async_on_webrtc_candidate(
        self, session_id: str, candidate: Any
    ) -> None:
        """Buffer trickle candidates until the single-shot WHEP offer is sent."""
        pending = self._pending.get(session_id)
        if pending is None or pending.closed:
            return None
        raw = _candidate_text(candidate)
        if raw is None or raw in pending.candidates:
            return None
        if len(pending.candidates) >= CANDIDATE_MAX_COUNT:
            return None
        pending.candidates.append(raw)
        if any(
            f" typ {kind}" in raw
            for kind in ("srflx", "prflx", "relay")
        ):
            pending.has_non_host = True
        pending.last_candidate_at = asyncio.get_running_loop().time()
        pending.candidate_event.set()
        return None

    # ------------------------------------------------------------------
    # Negotiation
    # ------------------------------------------------------------------

    @staticmethod
    def _valid_whep_url(value: Any) -> bool:
        if not isinstance(value, str) or not value.startswith("https://"):
            return False
        try:
            parsed = urlsplit(value)
        except ValueError:
            return False
        return (
            parsed.scheme == "https"
            and bool(parsed.netloc)
            and not parsed.username
            and not parsed.password
        )

    @classmethod
    def _whep_candidates(cls, session: Any) -> list[str]:
        urls: list[str] = []
        for value in (
            getattr(session, "whep_url", None),
            getattr(session, "whep_url_sd", None),
        ):
            if cls._valid_whep_url(value) and value not in urls:
                urls.append(value)
        return urls

    async def _acquire_lease(
        self,
        pending: _PendingOffer,
        runtime: Any,
        uidd: str,
        viewer_id: str,
        session_id: str,
        send_message: Any,
    ) -> Any | None:
        live = runtime.live
        for attempt in range(OFFER_ATTEMPTS):
            if pending.closed:
                return None
            lease = _Lease(
                live=live,
                uidd=uidd,
                viewer_id=viewer_id,
                session_id=session_id,
                send_message=send_message,
            )
            pending.lease = lease
            session: Any = None
            try:
                session = await live.async_start(
                    uidd, viewer_id, prefer="webrtc"
                )
            except asyncio.CancelledError:
                lease.acquired = True
                self._close_lease(lease)
                raise
            except Exception:
                session = None
            lease.acquired = True
            if pending.closed or lease.closed:
                self._close_lease(lease)
                return None
            if (
                getattr(session, "state", None) == "active"
                and self._whep_candidates(session)
            ):
                return session
            # Release the failed/revoked lease before a bounded retry.
            lease.closed = True
            lease.stop_scheduled = True
            await self._async_stop_lease(live, uidd, viewer_id)
            pending.lease = None
            if pending.closed:
                return None
            if attempt + 1 < OFFER_ATTEMPTS:
                try:
                    await asyncio.sleep(RETRY_DELAY_SECONDS)
                except asyncio.CancelledError:
                    raise
                if pending.closed:
                    return None
        return None

    async def _post_whep(
        self,
        pending: _PendingOffer,
        lease: _Lease,
        runtime: Any,
        whep_url: str,
        offer_sdp: str,
    ) -> str | None:
        for attempt in range(WHEP_ATTEMPTS):
            if pending.closed or lease.closed:
                return None
            try:
                token = await runtime.api.get_token()
                if not isinstance(token, str) or not token:
                    raise RuntimeError("No upstream token")
                headers = {
                    "Authorization": f"ManythingToken {token}",
                    "Content-Type": "application/sdp",
                    "Accept": "application/sdp",
                    "User-Agent": _UPSTREAM_USER_AGENT,
                    "Referer": _UPSTREAM_REFERER,
                    "Origin": _UPSTREAM_ORIGIN,
                }
                http = async_get_clientsession(self.hass)
                timeout = aiohttp.ClientTimeout(total=WHEP_TIMEOUT_SECONDS)
                payload = offer_sdp.encode("utf-8")
                if len(payload) > 1024 * 1024:
                    raise RuntimeError("WebRTC offer too large")
                async with http.post(
                    whep_url,
                    headers=headers,
                    data=payload,
                    timeout=timeout,
                    allow_redirects=False,
                ) as response:
                    if response.status < 200 or response.status >= 300:
                        raise RuntimeError("WHEP negotiation failed")
                    body = await _read_bounded(response, 1024 * 1024)
                    if body is None:
                        raise RuntimeError("WHEP answer too large")
                    answer = body.decode("utf-8", errors="replace")
                    if not answer.strip():
                        raise RuntimeError("WHEP answer empty")
                    return answer
            except asyncio.CancelledError:
                raise
            except Exception:
                if pending.closed or lease.closed:
                    return None
                if attempt + 1 < WHEP_ATTEMPTS:
                    try:
                        await asyncio.sleep(RETRY_DELAY_SECONDS)
                    except asyncio.CancelledError:
                        raise
        return None

    async def async_handle_async_webrtc_offer(
        self,
        camera: Any,
        offer_sdp: str,
        session_id: str,
        send_message: Any,
    ) -> None:
        """Negotiate a WHEP session for a Videoloft camera."""
        if not isinstance(offer_sdp, str) or not offer_sdp.strip():
            self._send_error(
                send_message, "webrtc_offer_failed", "WebRTC negotiation failed"
            )
            return
        runtime = getattr(camera, "_runtime", None)
        uidd = getattr(camera, "uidd", None)
        if runtime is None or not isinstance(uidd, str) or runtime.live is None:
            self._send_error(
                send_message, "webrtc_unavailable", "WebRTC is unavailable"
            )
            return

        viewer_id = f"ha_webrtc:{session_id}"
        pending = _PendingOffer(uidd=uidd)
        self._pending[session_id] = pending
        lease: _Lease | None = None
        try:
            if "a=candidate:" not in offer_sdp:
                await self._wait_for_candidates(pending)
            if pending.closed:
                return
            session = await self._acquire_lease(
                pending, runtime, uidd, viewer_id, session_id, send_message
            )
            if session is None or pending.closed or pending.lease is None:
                return
            lease = pending.lease
            if lease.closed:
                self._close_lease(lease)
                return
            self._start_heartbeat(lease)
            whep_urls = self._whep_candidates(session)
            if not whep_urls:
                self._close_lease(lease)
                return
            # Include candidates that trickled in during live startup too.
            offer = self._merge_candidates(offer_sdp, pending.candidates)
            answer: str | None = None
            for whep_url in whep_urls:
                answer = await self._post_whep(
                    pending, lease, runtime, whep_url, offer
                )
                if answer is not None or pending.closed or lease.closed:
                    break
            if answer is None:
                cancelled = pending.closed or lease.closed
                self._close_lease(lease)
                if not cancelled:
                    self._send_error(
                        send_message,
                        "webrtc_offer_failed",
                        "WebRTC negotiation failed",
                    )
                return
            if pending.closed or lease.closed:
                self._close_lease(lease)
                return
            self._pending.pop(session_id, None)
            self._sessions[session_id] = _ActiveSession(uidd=uidd, lease=lease)
            try:
                send_message(WebRTCAnswer(answer=answer))
            except Exception:
                self._sessions.pop(session_id, None)
                self._close_lease(lease)
        except asyncio.CancelledError:
            self._pending.pop(session_id, None)
            if lease is not None:
                self._close_lease(lease)
            elif pending.lease is not None:
                self._close_lease(pending.lease)
            raise
        except Exception:
            self._pending.pop(session_id, None)
            if lease is not None:
                self._close_lease(lease)
            elif pending.lease is not None:
                self._close_lease(pending.lease)
            if not pending.closed:
                self._send_error(
                    send_message,
                    "webrtc_offer_failed",
                    "WebRTC negotiation failed",
                )
        finally:
            if self._pending.get(session_id) is pending:
                self._pending.pop(session_id, None)

    async def async_close_camera(self, uidd: str) -> None:
        """Release all native WebRTC sessions belonging to one camera."""
        if not isinstance(uidd, str) or not uidd:
            return
        for session_id, pending in list(self._pending.items()):
            if pending.uidd != uidd:
                continue
            self._pending.pop(session_id, None)
            pending.closed = True
            pending.candidate_event.set()
            self._close_lease(pending.lease)
        for session_id, active in list(self._sessions.items()):
            if active.uidd != uidd:
                continue
            self._sessions.pop(session_id, None)
            self._close_lease(active.lease)
        await self._await_stop_tasks()

    async def async_register_camera(self, camera: Any) -> None:
        """Provider registration callback (no state required)."""
        return None

    async def async_unregister_camera(self, camera: Any) -> None:
        """Close native WebRTC sessions when a camera entity is removed."""
        uidd = getattr(camera, "uidd", None)
        if isinstance(uidd, str):
            await self.async_close_camera(uidd)

    async def async_shutdown(self) -> None:
        """Close every pending and active native WebRTC session."""
        for session_id, pending in list(self._pending.items()):
            self._pending.pop(session_id, None)
            pending.closed = True
            pending.candidate_event.set()
            self._close_lease(pending.lease)
        for session_id, active in list(self._sessions.items()):
            self._sessions.pop(session_id, None)
            self._close_lease(active.lease)
        tasks = list(self._background_tasks)
        for task in tasks:
            if not task.done():
                task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        await self._await_stop_tasks()

    async def _await_stop_tasks(self) -> None:
        tasks = list(self._stop_tasks)
        if not tasks:
            return
        await asyncio.gather(*tasks, return_exceptions=True)

    @callback
    def async_close_session(self, session_id: str) -> None:
        """Release the viewer lease when the WebRTC session closes."""
        pending = self._pending.pop(session_id, None)
        if pending is not None:
            pending.closed = True
            pending.candidate_event.set()
            self._close_lease(pending.lease)
        active = self._sessions.pop(session_id, None)
        if active is not None:
            self._close_lease(active.lease)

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
    provider = existing.get("provider")
    if provider is not None:
        shutdown = getattr(provider, "async_shutdown", None)
        if callable(shutdown):
            try:
                await shutdown()
            except Exception:
                pass
    remove = existing.get("unregister")
    if callable(remove):
        try:
            remove()
        except Exception:
            pass
