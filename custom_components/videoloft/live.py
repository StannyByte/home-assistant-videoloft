"""On-demand live session manager.

A live upstream session is only started when the first viewer asks for a
camera.  Concurrent viewers share the session and the upstream keepalive is
only active while at least one viewer lease is alive.
"""

from __future__ import annotations

import asyncio
from contextlib import suppress
from dataclasses import dataclass, field, replace
import time
from typing import Any, Callable

from homeassistant.core import HomeAssistant

from . import api as _api
from .const import (
    LIVE_IDLE_TIMEOUT,
    LIVE_KEEPALIVE_INTERVAL,
    LIVE_STATUS_TIMEOUT,
)


def build_hls_url(wowza: Any, stream_name: Any) -> str | None:
    """Resolve the HLS URL via the API adapter (overridable in tests)."""
    return _api.build_hls_url(wowza, stream_name)


def build_whep_url(wowza: Any, stream_name: Any) -> str | None:
    """Resolve the WHEP URL via the API adapter (overridable in tests)."""
    return _api.build_whep_url(wowza, stream_name)


def extract_device_status(payload: Any, uidd: str) -> dict[str, Any]:
    """Extract device status via the API adapter (overridable in tests)."""
    return _api.extract_device_status(payload, uidd)


@dataclass
class LiveSessionInfo:
    """Public snapshot of one camera's live session."""

    uidd: str
    state: str  # "starting" | "active" | "unavailable" | "error"
    hls_url: str | None = None  # upstream URL (never sent to browser)
    whep_url: str | None = None  # upstream URL (never sent to browser)
    hls_url_sd: str | None = None  # SD/substream upstream URL
    whep_url_sd: str | None = None
    protocol: str | None = None  # "webrtc" | "hls" | None
    viewers: int = 0
    last_error: str | None = None


@dataclass
class _ViewerLease:
    """One viewer's activity timestamp and protocol preference."""

    last_seen: float
    prefer: str


@dataclass
class _Session:
    """Internal live session state."""

    info: LiveSessionInfo
    logger: str
    leases: dict[str, _ViewerLease] = field(default_factory=dict)
    waiting_for_stream: bool = False


class LiveSessionManager:
    """Manage on-demand live sessions for a Videoloft config entry."""

    def __init__(
        self,
        hass: HomeAssistant,
        api: Any,
        entry_id: str,
        get_camera: Callable[[str], dict[str, Any] | None],
        *,
        keepalive_interval: float = LIVE_KEEPALIVE_INTERVAL,
        idle_timeout: float = LIVE_IDLE_TIMEOUT,
        status_timeout: float = LIVE_STATUS_TIMEOUT,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._hass = hass
        self._api = api
        self._entry_id = entry_id
        self._get_camera = get_camera
        self._keepalive_interval = keepalive_interval
        self._idle_timeout = idle_timeout
        self._status_timeout = status_timeout
        self._clock = clock
        self._sessions: dict[str, _Session] = {}
        self._watch_tasks: dict[str, asyncio.Task[None]] = {}
        self._release_tasks: dict[str, asyncio.Task[None]] = {}
        self._start_locks: dict[str, asyncio.Lock] = {}

    async def async_start(
        self, uidd: str, viewer_id: str, *, prefer: str = "webrtc"
    ) -> LiveSessionInfo:
        """Acquire a viewer lease, starting upstream only for the first viewer."""
        prefer = "hls" if prefer == "hls" else "webrtc"
        if not isinstance(uidd, str) or not uidd:
            return LiveSessionInfo(
                uidd=str(uidd) if uidd is not None else "",
                state="error",
                last_error="Invalid camera",
            )
        if not isinstance(viewer_id, str) or not viewer_id:
            return LiveSessionInfo(
                uidd=uidd, state="error", last_error="Invalid viewer"
            )

        lock = self._start_locks.setdefault(uidd, asyncio.Lock())
        async with lock:
            now = self._clock()
            existing = self._sessions.get(uidd)
            if existing is not None:
                self._prune_session(existing, now)
                if existing.leases:
                    await self._async_cancel_release_task(uidd)
                    existing.leases[viewer_id] = _ViewerLease(
                        last_seen=now, prefer=prefer
                    )
                    existing.info.viewers = len(existing.leases)
                    self._update_protocol(existing)
                    self._ensure_watch_task(uidd, existing)
                    return replace(existing.info)
                # A viewer arrived during the post-stop grace period.  Discard
                # the old grace session and start upstream again.
                await self._async_discard_session(uidd, existing)

            logger = self._resolve_logger(uidd)
            if logger is None:
                return LiveSessionInfo(
                    uidd=uidd,
                    state="error",
                    last_error="Camera not available",
                )

            info = LiveSessionInfo(uidd=uidd, state="starting", viewers=1)
            session = _Session(info=info, logger=logger)
            session.leases[viewer_id] = _ViewerLease(last_seen=now, prefer=prefer)
            self._sessions[uidd] = session
            await self._async_cancel_release_task(uidd)

            await self._async_start_upstream(session)

            # The viewer may have stopped again while the upstream start was
            # in flight, or shutdown may have cleared the state.
            if self._sessions.get(uidd) is not session:
                return replace(info)

            # The initial viewer cannot heartbeat until this response arrives.
            # Refresh only the still-present lease, never revive a stopped one.
            initial = session.leases.get(viewer_id)
            if initial is not None:
                initial.last_seen = self._clock()
            self._prune_session(session)
            if not session.leases:
                self._schedule_release(uidd, session)
                return replace(info)

            self._update_protocol(session)
            self._ensure_watch_task(uidd, session)
            return replace(session.info)

    async def async_heartbeat(self, uidd: str, viewer_id: str) -> bool:
        """Refresh a viewer lease; False when the viewer is unknown/expired."""
        return await self._async_touch(uidd, viewer_id)

    async def async_touch(self, uidd: str, viewer_id: str) -> bool:
        """Refresh a viewer lease; False when the viewer is unknown/expired."""
        return await self._async_touch(uidd, viewer_id)

    async def async_stop(self, uidd: str, viewer_id: str) -> None:
        """Release one viewer lease; the last stop schedules bounded release."""
        session = self._sessions.get(uidd)
        if session is None:
            return
        session.leases.pop(viewer_id, None)
        self._prune_session(session)
        if session.leases:
            self._update_protocol(session)
            return
        await self._stop_watch_and_schedule_release(uidd, session)

    def get_session(self, uidd: str) -> LiveSessionInfo | None:
        """Return a copy of the current session info, if any."""
        session = self._sessions.get(uidd)
        if session is None:
            return None
        self._prune_session(session)
        return replace(session.info)

    def active_viewer_count(self, uidd: str) -> int:
        """Return the number of active viewer leases for a camera."""
        session = self._sessions.get(uidd)
        if session is None:
            return 0
        self._prune_session(session)
        return len(session.leases)

    async def async_shutdown(self) -> None:
        """Cancel all background tasks and clear all session state."""
        tasks = list(self._watch_tasks.values()) + list(self._release_tasks.values())
        self._watch_tasks.clear()
        self._release_tasks.clear()
        self._sessions.clear()
        current = asyncio.current_task()
        for task in tasks:
            if task is not current and not task.done():
                task.cancel()
        for task in tasks:
            if task is not current:
                with suppress(asyncio.CancelledError, Exception):
                    await task

    # ------------------------------------------------------------------
    # Internal helpers
    # ------------------------------------------------------------------

    async def _async_touch(self, uidd: str, viewer_id: str) -> bool:
        session = self._sessions.get(uidd)
        if session is None:
            return False
        now = self._clock()
        self._prune_session(session, now)
        lease = session.leases.get(viewer_id)
        if lease is None:
            if not session.leases:
                await self._stop_watch_and_schedule_release(uidd, session)
            return False
        lease.last_seen = now
        session.info.viewers = len(session.leases)
        return True

    def _resolve_logger(self, uidd: str) -> str | None:
        try:
            camera = self._get_camera(uidd)
        except Exception:
            return None
        if not isinstance(camera, dict):
            return None
        logger = camera.get("logger")
        if not isinstance(logger, str) or not logger.strip():
            return None
        return logger

    def _prune_session(self, session: _Session, now: float | None = None) -> None:
        if now is None:
            now = self._clock()
        expired = [
            viewer_id
            for viewer_id, lease in session.leases.items()
            if now - lease.last_seen >= self._idle_timeout
        ]
        for viewer_id in expired:
            session.leases.pop(viewer_id, None)
        session.info.viewers = len(session.leases)

    def _update_protocol(self, session: _Session) -> None:
        info = session.info
        has_whep = bool(info.whep_url or info.whep_url_sd)
        has_hls = bool(info.hls_url or info.hls_url_sd)
        if not has_whep and not has_hls:
            info.protocol = None
            return
        prefs = [lease.prefer for lease in session.leases.values()]
        if "webrtc" in prefs and has_whep:
            info.protocol = "webrtc"
        elif "hls" in prefs and has_hls:
            info.protocol = "hls"
        elif has_whep:
            info.protocol = "webrtc"
        elif has_hls:
            info.protocol = "hls"
        else:
            info.protocol = None

    async def _async_start_upstream(self, session: _Session) -> None:
        info = session.info
        try:
            await asyncio.wait_for(
                self._api.send_live_command(info.uidd, session.logger),
                timeout=self._status_timeout,
            )
        except asyncio.CancelledError:
            raise
        except asyncio.TimeoutError:
            info.state = "error"
            info.last_error = "Live start timed out"
            return
        except Exception:
            info.state = "error"
            info.last_error = "Live start failed"
            return
        # A livecommand is asynchronous: a healthy camera may not have stream
        # metadata immediately. Poll briefly, without sending another command,
        # while this viewer still owns a lease. Explicit offline and failures
        # return immediately; frontend retries with bounded backoff.
        await self._async_refresh_status(session)
        for delay in (0.5, 1.0, 1.5):
            if not session.waiting_for_stream or not session.leases:
                break
            await asyncio.sleep(delay)
            if self._sessions.get(info.uidd) is not session or not session.leases:
                break
            await self._async_refresh_status(session)

    async def _async_refresh_status(self, session: _Session) -> bool:
        info = session.info
        session.waiting_for_stream = False
        try:
            payload = await asyncio.wait_for(
                self._api.get_camera_status(info.uidd, session.logger),
                timeout=self._status_timeout,
            )
        except asyncio.CancelledError:
            raise
        except asyncio.TimeoutError:
            info.state = "error"
            info.last_error = "Live status timed out"
            return False
        except Exception:
            info.state = "error"
            info.last_error = "Live status failed"
            return False

        try:
            status = extract_device_status(payload, info.uidd)
        except asyncio.CancelledError:
            raise
        except Exception:
            info.state = "error"
            info.last_error = "Live status failed"
            return False
        if not isinstance(status, dict):
            status = {}

        hls_url: str | None = None
        whep_url: str | None = None
        hls_url_sd: str | None = None
        whep_url_sd: str | None = None

        # Status payloads vary by firmware/account: some use status="live",
        # others report status="online" with live=1 and the stream metadata.
        # Treat any non-offline camera with live/sdLive or complete stream
        # metadata as playable; the on-demand live command was already sent.
        def _truthy(value: object) -> bool:
            if isinstance(value, bool):
                return value
            if isinstance(value, (int, float)):
                return value != 0
            if isinstance(value, str):
                return value.strip().lower() not in {
                    "",
                    "0",
                    "false",
                    "off",
                    "offline",
                    "no",
                    "none",
                }
            return False

        status_text = str(status.get("status") or "").strip().lower()
        offline = status_text == "offline" or status.get("status") is False
        wowza = status.get("wowza")
        stream_name = status.get("liveStreamName")
        sd_wowza = status.get("sdWowza")
        sd_stream = status.get("sdLiveStreamName")
        has_stream_meta = bool(
            (isinstance(wowza, str) and wowza and isinstance(stream_name, str) and stream_name)
            or (
                isinstance(sd_wowza, str)
                and sd_wowza
                and isinstance(sd_stream, str)
                and sd_stream
            )
        )
        is_live = not offline and (
            _truthy(status.get("live"))
            or _truthy(status.get("sdLive"))
            or has_stream_meta
            or status_text in {"live", "streaming"}
        )
        # Legacy payloads without any marker field remain playable when not
        # explicitly offline.
        if (
            "status" not in status
            and "live" not in status
            and "sdLive" not in status
            and not has_stream_meta
        ):
            is_live = True
        if is_live:
            try:
                built_hls = build_hls_url(wowza, stream_name)
            except Exception:
                built_hls = None
            try:
                built_whep = build_whep_url(wowza, stream_name)
            except Exception:
                built_whep = None
            if isinstance(built_hls, str) and built_hls:
                hls_url = built_hls
            if isinstance(built_whep, str) and built_whep:
                whep_url = built_whep
            if sd_wowza and sd_stream:
                try:
                    built_sd_hls = build_hls_url(sd_wowza, sd_stream)
                except Exception:
                    built_sd_hls = None
                try:
                    built_sd_whep = build_whep_url(sd_wowza, sd_stream)
                except Exception:
                    built_sd_whep = None
                if isinstance(built_sd_hls, str) and built_sd_hls:
                    hls_url_sd = built_sd_hls
                if isinstance(built_sd_whep, str) and built_sd_whep:
                    whep_url_sd = built_sd_whep

        info.hls_url = hls_url
        info.whep_url = whep_url
        info.hls_url_sd = hls_url_sd
        info.whep_url_sd = whep_url_sd
        if hls_url or whep_url or hls_url_sd or whep_url_sd:
            info.state = "active"
            info.last_error = None
        else:
            info.state = "unavailable"
            info.last_error = None
            session.waiting_for_stream = not offline
        self._update_protocol(session)
        return True

    async def _async_keepalive(self, uidd: str, session: _Session) -> None:
        if self._sessions.get(uidd) is not session:
            return
        info = session.info
        try:
            await asyncio.wait_for(
                self._api.send_live_command(uidd, session.logger),
                timeout=self._status_timeout,
            )
        except asyncio.CancelledError:
            raise
        except asyncio.TimeoutError:
            if self._sessions.get(uidd) is session:
                info.state = "error"
                info.last_error = "Live keepalive timed out"
            return
        except Exception:
            if self._sessions.get(uidd) is session:
                info.state = "error"
                info.last_error = "Live keepalive failed"
            return
        if self._sessions.get(uidd) is session:
            await self._async_refresh_status(session)

    def _ensure_watch_task(self, uidd: str, session: _Session) -> None:
        task = self._watch_tasks.get(uidd)
        if task is not None and not task.done():
            return
        self._watch_tasks[uidd] = asyncio.create_task(
            self._watch_loop(uidd, session)
        )

    async def _watch_loop(self, uidd: str, session: _Session) -> None:
        """Wake at keepalive or lease-expiry deadlines while viewers exist."""
        current = asyncio.current_task()
        try:
            next_keepalive = self._clock() + self._keepalive_interval
            while True:
                if self._sessions.get(uidd) is not session:
                    return

                now = self._clock()
                self._prune_session(session, now)
                if not session.leases:
                    self._schedule_release(uidd, session)
                    return

                if now >= next_keepalive:
                    await self._async_keepalive(uidd, session)
                    if self._sessions.get(uidd) is not session:
                        return
                    now = self._clock()
                    self._prune_session(session, now)
                    if not session.leases:
                        self._schedule_release(uidd, session)
                        return
                    next_keepalive = now + self._keepalive_interval
                    continue

                next_expiry = min(
                    lease.last_seen + self._idle_timeout
                    for lease in session.leases.values()
                )
                delay = min(next_keepalive, next_expiry) - now
                await asyncio.sleep(max(0.0, delay))
        except asyncio.CancelledError:
            raise
        finally:
            if self._watch_tasks.get(uidd) is current:
                self._watch_tasks.pop(uidd, None)

    def _schedule_release(self, uidd: str, session: _Session) -> None:
        if self._sessions.get(uidd) is not session:
            return
        existing = self._release_tasks.get(uidd)
        if existing is not None and not existing.done():
            return
        self._release_tasks[uidd] = asyncio.create_task(
            self._release_after_timeout(uidd, session)
        )

    async def _release_after_timeout(self, uidd: str, session: _Session) -> None:
        current = asyncio.current_task()
        try:
            await asyncio.sleep(self._idle_timeout)
            if self._sessions.get(uidd) is not session:
                return
            if session.leases:
                return
            await self._async_discard_session(uidd, session)
        except asyncio.CancelledError:
            raise
        finally:
            if self._release_tasks.get(uidd) is current:
                self._release_tasks.pop(uidd, None)

    async def _stop_watch_and_schedule_release(
        self, uidd: str, session: _Session
    ) -> None:
        watch = self._watch_tasks.pop(uidd, None)
        current = asyncio.current_task()
        if watch is not None and watch is not current and not watch.done():
            watch.cancel()
            with suppress(asyncio.CancelledError):
                await watch
        self._schedule_release(uidd, session)

    def _cancel_release_task(self, uidd: str) -> None:
        task = self._release_tasks.pop(uidd, None)
        if task is not None and not task.done():
            task.cancel()

    async def _async_cancel_release_task(self, uidd: str) -> None:
        task = self._release_tasks.pop(uidd, None)
        if task is not None and not task.done():
            task.cancel()
            with suppress(asyncio.CancelledError):
                await task

    async def _async_discard_session(
        self, uidd: str, session: _Session
    ) -> None:
        if self._sessions.get(uidd) is session:
            self._sessions.pop(uidd, None)
        watch = self._watch_tasks.pop(uidd, None)
        release = self._release_tasks.pop(uidd, None)
        current = asyncio.current_task()
        for task in (watch, release):
            if task is not None and task is not current and not task.done():
                task.cancel()
                with suppress(asyncio.CancelledError):
                    await task
