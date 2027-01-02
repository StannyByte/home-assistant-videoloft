"""Native Home Assistant stream reliability tests (synthetic local fixtures).

Exercises the shared on-demand live manager and media proxy used by HA's
native camera stream component: concurrent startup, transient upstream
failure recovery, keepalive resilience, strict token expiry, bounded release
and real local HLS decoding measured with ffmpeg. No external host, account,
camera or footage is contacted.
"""

from __future__ import annotations

import asyncio
import shutil
import subprocess
import time
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import aiohttp
from aiohttp import web
import pytest

from homeassistant.components.http import KEY_HASS
from homeassistant.setup import async_setup_component

from custom_components.videoloft import live as live_module
from custom_components.videoloft import media as media_module
from custom_components.videoloft import media_views as views_module
from custom_components.videoloft.const import DOMAIN
from custom_components.videoloft.live import LiveSessionManager
from custom_components.videoloft.media import (
    KIND_LIVE_HLS,
    MEDIA_PREFIX,
    MediaTokenSigner,
    media_path,
)
from custom_components.videoloft.media_views import async_register_media_views
from custom_components.videoloft.runtime import VideoloftRuntime

ENTRY_ID = "entry-native-1"
UIDD = "owner-native.cam1"
OTHER_UIDD = "owner-native.cam2"
SECRET = b"synthetic-native-reliability-secret"
UPSTREAM_TOKEN = "synthetic-native-upstream-token"
NATIVE_VIEWER = f"ha_native:{UIDD}"
HLS_URL = "https://edge-synthetic.invalid/manything/stream-synthetic/index.m3u8"
WHEP_URL = "https://edge-synthetic.invalid/manything/stream-synthetic/whep"
PLAYLIST = b"#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:2\n#EXTINF:2.0,\nseg-1.ts\n"
CAMERA: dict[str, Any] = {
    "uid": "owner-native",
    "id": "cam1",
    "phonename": "Synthetic Native Camera",
    "logger": "logger-synthetic.invalid",
    "wowza": "edge-synthetic.invalid",
    "mainstreamLive": 1,
}

LIVE_STATUS: dict[str, Any] = {
    "status": "live",
    "live": True,
    "wowza": "edge-synthetic.invalid",
    "liveStreamName": "stream-synthetic",
}


class NativeAPI:
    """Deterministic synthetic upstream API with fault injection."""

    def __init__(
        self,
        *,
        command_failures: int = 0,
        status_failures: int = 0,
        command_delay: float = 0.0,
        status_delay: float = 0.0,
        slow_status_calls: int = 0,
        slow_status_delay: float = 0.0,
    ) -> None:
        self.command_failures = command_failures
        self.status_failures = status_failures
        self.command_delay = command_delay
        self.status_delay = status_delay
        self.slow_status_calls = slow_status_calls
        self.slow_status_delay = slow_status_delay
        self.fail_commands = False
        self.fail_status = False
        self.command_calls: list[tuple[str, str]] = []
        self.status_calls: list[tuple[str, str]] = []
        self.token_calls = 0

    async def send_live_command(self, uidd: str, logger: str) -> None:
        self.command_calls.append((uidd, logger))
        if self.command_delay:
            await asyncio.sleep(self.command_delay)
        if self.fail_commands:
            raise RuntimeError("synthetic transient live command failure")
        if self.command_failures > 0:
            self.command_failures -= 1
            raise RuntimeError("synthetic transient live command failure")

    async def get_camera_status(self, uidd: str, logger: str) -> Any:
        self.status_calls.append((uidd, logger))
        delay = self.status_delay
        if self.slow_status_calls > 0:
            self.slow_status_calls -= 1
            delay = max(delay, self.slow_status_delay)
        if delay:
            await asyncio.sleep(delay)
        if self.fail_status:
            raise RuntimeError("synthetic transient status failure")
        if self.status_failures > 0:
            self.status_failures -= 1
            raise RuntimeError("synthetic transient status failure")
        return dict(LIVE_STATUS)

    async def get_token(self) -> str:
        self.token_calls += 1
        return UPSTREAM_TOKEN


class FakeResponse:
    def __init__(
        self,
        status: int = 200,
        body: bytes = PLAYLIST,
        headers: dict[str, str] | None = None,
    ) -> None:
        self.status = status
        self.body = body
        self.headers = headers or {"Content-Type": "application/vnd.apple.mpegurl"}

    async def read(self) -> bytes:
        return self.body


class FakeRequestContext:
    def __init__(self, session: "FakeClientSession") -> None:
        self.session = session

    async def __aenter__(self) -> FakeResponse:
        self.session.requests += 1
        if self.session.failures > 0:
            self.session.failures -= 1
            raise RuntimeError("synthetic upstream transport failure")
        if self.session.response_sequence:
            return self.session.response_sequence.pop(0)
        return self.session.response

    async def __aexit__(self, *args: Any) -> bool:
        return False


class FakeClientSession:
    def __init__(
        self,
        response: FakeResponse | None = None,
        *,
        failures: int = 0,
        response_sequence: list[FakeResponse] | None = None,
    ) -> None:
        self.response = response or FakeResponse()
        self.failures = failures
        self.response_sequence = list(response_sequence or [])
        self.requests = 0

    def request(self, method: str, url: str, **kwargs: Any) -> FakeRequestContext:
        return FakeRequestContext(self)


def _install_url_helpers(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        live_module,
        "build_hls_url",
        lambda wowza, stream: HLS_URL if wowza and stream else None,
    )
    monkeypatch.setattr(
        live_module,
        "build_whep_url",
        lambda wowza, stream: WHEP_URL if wowza and stream else None,
    )
    monkeypatch.setattr(
        live_module,
        "extract_device_status",
        lambda payload, uidd: payload if isinstance(payload, dict) else {},
    )


def _make_runtime(
    api: NativeAPI,
    *,
    idle_timeout: float = 1.0,
    keepalive_interval: float = 5.0,
    status_timeout: float = 0.5,
) -> tuple[VideoloftRuntime, LiveSessionManager]:
    manager = LiveSessionManager(
        None,  # type: ignore[arg-type]
        api,
        ENTRY_ID,
        lambda uidd: CAMERA if uidd == UIDD else None,
        keepalive_interval=keepalive_interval,
        idle_timeout=idle_timeout,
        status_timeout=status_timeout,
    )
    runtime = VideoloftRuntime(
        entry_id=ENTRY_ID,
        api=api,
        coordinator=SimpleNamespace(data=[CAMERA]),
        live=manager,
        media=MediaTokenSigner(secret=SECRET),
    )
    return runtime, manager


def _issue_native_token(
    runtime: VideoloftRuntime,
    *,
    ttl: int | None = None,
    viewer_id: str = NATIVE_VIEWER,
) -> str:
    token, _ = runtime.media.issue(
        user_id="ha_native",
        entry_id=ENTRY_ID,
        kind=KIND_LIVE_HLS,
        camera_uidd=UIDD,
        viewer_id=viewer_id,
        ttl=ttl,
    )
    return token


async def _setup_proxy(
    hass: Any,
    hass_client_no_auth: Any,
    monkeypatch: pytest.MonkeyPatch,
    runtime: VideoloftRuntime,
    upstream: FakeClientSession,
) -> Any:
    hass.data.setdefault(DOMAIN, {})[ENTRY_ID] = runtime
    assert await async_setup_component(hass, "http", {})
    await async_register_media_views(hass)
    monkeypatch.setattr(views_module, "_get_client_session", lambda h: upstream)
    return await hass_client_no_auth()


async def _get(client: Any, path: str) -> tuple[int, bytes]:
    async with client.get(path) as response:
        return response.status, await response.read()


@pytest.fixture(autouse=True)
def _native_urls(monkeypatch: pytest.MonkeyPatch) -> None:
    _install_url_helpers(monkeypatch)


async def test_native_concurrent_playlist_requests_join_one_start(
    hass: Any,
    hass_client_no_auth: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Concurrent native HLS requests during startup all succeed, one command."""
    api = NativeAPI(command_delay=0.08, status_delay=0.05)
    runtime, manager = _make_runtime(api, idle_timeout=1.0, status_timeout=1.0)
    client = await _setup_proxy(
        hass, hass_client_no_auth, monkeypatch, runtime, FakeClientSession()
    )
    token = _issue_native_token(runtime)
    path = media_path(token, KIND_LIVE_HLS)
    try:
        responses = await asyncio.gather(*[_get(client, path) for _ in range(8)])
        assert [status for status, _ in responses] == [200] * 8
        assert all(b"seg-1.ts" in body for _, body in responses)
        assert len(api.command_calls) == 1
        assert len(api.status_calls) == 1
        assert manager.active_viewer_count(UIDD) == 1
        assert manager.get_session(UIDD).state == "active"
    finally:
        await manager.async_shutdown()


async def test_native_transient_command_failure_recovers_in_one_request(
    hass: Any,
    hass_client_no_auth: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A transient start failure retries within the same request, bounded."""
    api = NativeAPI(command_failures=1)
    runtime, manager = _make_runtime(api, idle_timeout=1.0)
    client = await _setup_proxy(
        hass, hass_client_no_auth, monkeypatch, runtime, FakeClientSession()
    )
    token = _issue_native_token(runtime)
    started = time.monotonic()
    try:
        status, body = await _get(client, media_path(token, KIND_LIVE_HLS))
        elapsed = time.monotonic() - started
        assert status == 200
        assert b"seg-1.ts" in body
        assert elapsed < 1.5
        assert len(api.command_calls) == 2
        assert manager.get_session(UIDD).state == "active"
    finally:
        await manager.async_shutdown()


async def test_native_transient_status_timeout_recovers_bounded(
    hass: Any,
    hass_client_no_auth: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A status timeout on start recovers without wedging the lease."""
    api = NativeAPI(slow_status_calls=1, slow_status_delay=0.3)
    runtime, manager = _make_runtime(
        api, idle_timeout=1.0, status_timeout=0.1
    )
    client = await _setup_proxy(
        hass, hass_client_no_auth, monkeypatch, runtime, FakeClientSession()
    )
    token = _issue_native_token(runtime)
    started = time.monotonic()
    try:
        status, body = await _get(client, media_path(token, KIND_LIVE_HLS))
        elapsed = time.monotonic() - started
        assert status == 200
        assert b"seg-1.ts" in body
        assert elapsed < 1.5
        assert len(api.command_calls) == 2
        assert manager.get_session(UIDD).state == "active"
    finally:
        await manager.async_shutdown()


async def test_keepalive_failure_preserves_active_stream_and_recovers(
    hass: Any,
    hass_client_no_auth: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A transient keepalive failure must not return 410 for a healthy URL."""
    api = NativeAPI()
    runtime, manager = _make_runtime(
        api, idle_timeout=0.6, keepalive_interval=0.03
    )
    upstream = FakeClientSession()
    client = await _setup_proxy(
        hass, hass_client_no_auth, monkeypatch, runtime, upstream
    )
    token = _issue_native_token(runtime)
    path = media_path(token, KIND_LIVE_HLS)
    try:
        status, _ = await _get(client, path)
        assert status == 200
        assert manager.get_session(UIDD).state == "active"

        api.fail_commands = True
        deadline = asyncio.get_running_loop().time() + 1.0
        while len(api.command_calls) < 2:
            assert asyncio.get_running_loop().time() < deadline
            await asyncio.sleep(0.01)
        failing = manager.get_session(UIDD)
        assert failing.state == "active"
        assert failing.hls_url == HLS_URL
        assert failing.last_error
        # The media proxy keeps serving while the renewal failure is retried.
        status, body = await _get(client, path)
        assert status == 200
        assert b"seg-1.ts" in body

        api.fail_commands = False
        deadline = asyncio.get_running_loop().time() + 1.0
        while True:
            recovered = manager.get_session(UIDD)
            if recovered and recovered.state == "active" and recovered.last_error is None:
                break
            assert asyncio.get_running_loop().time() < deadline
            await asyncio.sleep(0.01)
        assert len(api.command_calls) >= 3
    finally:
        await manager.async_shutdown()


async def test_media_transient_upstream_failure_retries_once(
    hass: Any,
    hass_client_no_auth: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """One transient upstream GET failure recovers without a 10s HA restart."""
    api = NativeAPI()
    runtime, manager = _make_runtime(api, idle_timeout=1.0)
    upstream = FakeClientSession(
        response_sequence=[
            FakeResponse(status=502, body=b"bad gateway"),
            FakeResponse(status=200, body=PLAYLIST),
        ]
    )
    client = await _setup_proxy(
        hass, hass_client_no_auth, monkeypatch, runtime, upstream
    )
    token = _issue_native_token(runtime)
    started = time.monotonic()
    try:
        status, body = await _get(client, media_path(token, KIND_LIVE_HLS))
        elapsed = time.monotonic() - started
        assert status == 200
        assert b"seg-1.ts" in body
        assert upstream.requests == 2
        assert elapsed < 0.8
    finally:
        await manager.async_shutdown()


async def test_media_transient_upstream_5xx_burst_retries_within_budget(
    hass: Any,
    hass_client_no_auth: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A multi-second upstream 5xx burst recovers inside one request."""
    monkeypatch.setattr(views_module, "_UPSTREAM_RETRY_DELAY_SECONDS", 0.01)
    monkeypatch.setattr(
        views_module, "_UPSTREAM_MEDIA_RETRY_MAX_DELAY_SECONDS", 0.02
    )
    api = NativeAPI()
    runtime, manager = _make_runtime(api, idle_timeout=1.0)
    upstream = FakeClientSession(
        response_sequence=[
            FakeResponse(status=502, body=b"bad gateway") for _ in range(6)
        ]
        + [FakeResponse(status=200, body=PLAYLIST)]
    )
    client = await _setup_proxy(
        hass, hass_client_no_auth, monkeypatch, runtime, upstream
    )
    token = _issue_native_token(runtime)
    try:
        status, body = await _get(client, media_path(token, KIND_LIVE_HLS))
        assert status == 200
        assert b"seg-1.ts" in body
        assert upstream.requests == 7
    finally:
        await manager.async_shutdown()


async def test_panel_and_thumbnail_expired_tokens_stay_rejected(
    hass: Any,
    hass_client_no_auth: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Strict token expiry still applies outside the native HLS credential."""
    api = NativeAPI()
    runtime, manager = _make_runtime(api, idle_timeout=1.0)
    upstream = FakeClientSession()
    client = await _setup_proxy(
        hass, hass_client_no_auth, monkeypatch, runtime, upstream
    )
    try:
        panel_token, _ = runtime.media.issue(
            user_id="ha-user-synthetic",
            entry_id=ENTRY_ID,
            kind=KIND_LIVE_HLS,
            camera_uidd=UIDD,
            viewer_id="panel-viewer",
            ttl=-5,
        )
        thumb_token, _ = runtime.media.issue(
            user_id="ha-user-synthetic",
            entry_id=ENTRY_ID,
            kind=media_module.KIND_THUMBNAIL,
            camera_uidd=UIDD,
            ttl=-5,
        )
        with pytest.raises(media_module.MediaTokenError):
            runtime.media.verify(panel_token)
        status, body = await _get(client, media_path(panel_token, KIND_LIVE_HLS))
        assert status == 401
        assert body == b"Unauthorized"
        status, _ = await _get(
            client, media_path(thumb_token, media_module.KIND_THUMBNAIL)
        )
        assert status == 401
        assert api.command_calls == []
        assert upstream.requests == 0
        assert manager.get_session(UIDD) is None
    finally:
        await manager.async_shutdown()


async def test_native_hls_expiry_stays_strict_until_source_is_refreshed(
    hass: Any,
    hass_client_no_auth: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Media expiry/auth stays strict; a refreshed camera source resumes."""
    api = NativeAPI()
    runtime, manager = _make_runtime(
        api, idle_timeout=0.06, keepalive_interval=5.0
    )
    upstream = FakeClientSession()
    client = await _setup_proxy(
        hass, hass_client_no_auth, monkeypatch, runtime, upstream
    )
    old_token = _issue_native_token(runtime, ttl=10)
    old_path = media_path(old_token, KIND_LIVE_HLS)
    try:
        status, _ = await _get(client, old_path)
        assert status == 200
        real_now = int(time.time())
        future = real_now + 5000
        monkeypatch.setattr(media_module.time, "time", lambda: future)
        with pytest.raises(media_module.MediaTokenError):
            runtime.media.verify(old_token)
        deadline = asyncio.get_running_loop().time() + 1.0
        while manager.get_session(UIDD) is not None:
            assert asyncio.get_running_loop().time() < deadline
            await asyncio.sleep(0.01)
        # The cached expired URL is refused rather than silently renewed here.
        status, _ = await _get(client, old_path)
        assert status == 401
        # The camera entity's refreshed source presents a new valid token.
        fresh_token = _issue_native_token(runtime, ttl=300)
        monkeypatch.setattr(
            media_module.time, "time", lambda: real_now + 10
        )
        status, body = await _get(client, media_path(fresh_token, KIND_LIVE_HLS))
        assert status == 200
        assert b"seg-1.ts" in body
        assert manager.get_session(UIDD).state == "active"
        assert len(api.command_calls) == 2
    finally:
        await manager.async_shutdown()


async def test_webrtc_viewer_lease_requires_heartbeat_and_releases_when_abandoned(
    hass: Any,
    hass_client_no_auth: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Shared manager still expires an unheartbeated session-managed lease."""
    api = NativeAPI()
    runtime, manager = _make_runtime(
        api, idle_timeout=0.06, keepalive_interval=0.05
    )
    await _setup_proxy(
        hass, hass_client_no_auth, monkeypatch, runtime, FakeClientSession()
    )
    viewer = "ha_webrtc:synthetic-session"
    try:
        started = await manager.async_start(UIDD, viewer, prefer="webrtc")
        assert started.state == "active"
        deadline = asyncio.get_running_loop().time() + 1.0
        while manager.get_session(UIDD) is not None:
            assert asyncio.get_running_loop().time() < deadline
            await asyncio.sleep(0.01)
        assert manager.active_viewer_count(UIDD) == 0
        assert manager._watch_tasks == {}
        assert manager._release_tasks == {}
    finally:
        await manager.async_shutdown()


async def test_native_idle_release_and_resume_leave_no_orphans(
    hass: Any,
    hass_client_no_auth: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Native HLS resumes after bounded release with no leaked tasks."""
    api = NativeAPI()
    runtime, manager = _make_runtime(
        api, idle_timeout=0.06, keepalive_interval=5.0
    )
    upstream = FakeClientSession()
    client = await _setup_proxy(
        hass, hass_client_no_auth, monkeypatch, runtime, upstream
    )
    token = _issue_native_token(runtime)
    path = media_path(token, KIND_LIVE_HLS)
    try:
        for _ in range(6):
            status, body = await _get(client, path)
            assert status == 200
            assert b"seg-1.ts" in body
            assert manager.get_session(UIDD).state == "active"
            deadline = asyncio.get_running_loop().time() + 1.0
            while manager.get_session(UIDD) is not None:
                assert asyncio.get_running_loop().time() < deadline
                await asyncio.sleep(0.01)
            assert manager.active_viewer_count(UIDD) == 0
            assert manager._watch_tasks == {}
            assert manager._release_tasks == {}
        assert len(api.command_calls) == 6
        counts = (len(api.command_calls), len(api.status_calls))
        await asyncio.sleep(0.15)
        assert (len(api.command_calls), len(api.status_calls)) == counts
        assert manager.get_session(UIDD) is None
        assert not [
            task
            for task in asyncio.all_tasks()
            if task is not asyncio.current_task()
            and not task.done()
            and task.get_name().startswith("videoloft-live-")
        ]
    finally:
        await manager.async_shutdown()


async def test_panel_and_native_viewers_share_one_upstream_start(
    hass: Any,
    hass_client_no_auth: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A panel viewer and native HLS viewer share one upstream session."""
    api = NativeAPI()
    runtime, manager = _make_runtime(api, idle_timeout=0.6)
    client = await _setup_proxy(
        hass, hass_client_no_auth, monkeypatch, runtime, FakeClientSession()
    )
    token = _issue_native_token(runtime)
    try:
        panel = await manager.async_start(UIDD, "panel-viewer", prefer="webrtc")
        assert panel.state == "active"
        assert len(api.command_calls) == 1
        status, body = await _get(client, media_path(token, KIND_LIVE_HLS))
        assert status == 200
        assert b"seg-1.ts" in body
        assert len(api.command_calls) == 1
        assert manager.active_viewer_count(UIDD) == 2
        await manager.async_stop(UIDD, "panel-viewer")
        assert manager.active_viewer_count(UIDD) == 1
        assert manager.get_session(UIDD).state == "active"
        status, _ = await _get(client, media_path(token, KIND_LIVE_HLS))
        assert status == 200
        await manager.async_stop(UIDD, NATIVE_VIEWER)
        deadline = asyncio.get_running_loop().time() + 1.0
        while manager.get_session(UIDD) is not None:
            assert asyncio.get_running_loop().time() < deadline
            await asyncio.sleep(0.01)
        assert manager._watch_tasks == {}
        assert manager._release_tasks == {}
    finally:
        await manager.async_shutdown()


# ---------------------------------------------------------------------------
# Real local HLS media decoding through the proxy (ffmpeg)
# ---------------------------------------------------------------------------


def _make_hls_fixture(directory: Path, *, duration: int = 8) -> None:
    subprocess.run(
        [
            "ffmpeg",
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=160x90:rate=10",
            "-t",
            str(duration),
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-g",
            "10",
            "-keyint_min",
            "10",
            "-sc_threshold",
            "0",
            "-pix_fmt",
            "yuv420p",
            "-f",
            "hls",
            "-hls_time",
            "1",
            "-hls_list_size",
            "0",
            "-hls_segment_filename",
            str(directory / "seg%d.ts"),
            str(directory / "index.m3u8"),
        ],
        check=True,
        timeout=30,
    )


async def _decode_frames(url: str, frame_size: int, frames: int) -> tuple[list[bytes], float]:
    started = time.monotonic()
    process = await asyncio.create_subprocess_exec(
        "ffmpeg",
        "-hide_banner",
        "-loglevel",
        "error",
        "-nostdin",
        "-i",
        url,
        "-vf",
        "fps=10",
        "-frames:v",
        str(frames),
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "-",
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    first_frame: float | None = None
    decoded: list[bytes] = []
    try:
        for _ in range(frames):
            chunk = await asyncio.wait_for(
                process.stdout.readexactly(frame_size), timeout=8
            )
            if first_frame is None:
                first_frame = time.monotonic() - started
            decoded.append(chunk)
        stderr = await process.stderr.read()
        await asyncio.wait_for(process.wait(), timeout=5)
    finally:
        if process.returncode is None:
            process.kill()
            await process.wait()
    assert process.returncode == 0, stderr.decode("utf-8", errors="replace")[:300]
    return decoded, float(first_frame if first_frame is not None else 8.0)


@pytest.mark.enable_socket
@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg not installed")
async def test_native_real_media_100_starts_and_resumes(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """100 native starts/resumes decode moving frames with p95 <= 3s."""
    _make_hls_fixture(tmp_path)
    frame_size = 160 * 90 * 3
    api = NativeAPI()
    runtime, manager = _make_runtime(
        api, idle_timeout=0.05, keepalive_interval=5.0, status_timeout=1.0
    )

    seen_headers: list[str] = []

    upstream_app = web.Application()

    async def playlist(request: web.Request) -> web.Response:
        seen_headers.append(request.headers.get("Authorization", ""))
        if request.headers.get("Authorization") != f"ManythingToken {UPSTREAM_TOKEN}":
            return web.Response(status=401)
        return web.Response(
            body=(tmp_path / "index.m3u8").read_bytes(),
            content_type="application/vnd.apple.mpegurl",
        )

    async def segment(request: web.Request) -> web.Response:
        name = request.match_info["name"]
        path = tmp_path / name
        if not path.is_file():
            return web.Response(status=404)
        return web.Response(body=path.read_bytes(), content_type="video/mp2t")

    upstream_app.router.add_get("/manything/stream-synthetic/index.m3u8", playlist)
    upstream_app.router.add_get("/manything/stream-synthetic/{name}", segment)
    upstream_runner = web.AppRunner(upstream_app, access_log=None)
    await upstream_runner.setup()
    upstream_site = web.TCPSite(upstream_runner, "127.0.0.1", 0)
    await upstream_site.start()
    upstream_port = upstream_site._server.sockets[0].getsockname()[1]
    upstream_base = f"http://127.0.0.1:{upstream_port}"
    monkeypatch.setattr(
        live_module,
        "build_hls_url",
        lambda wowza, stream: f"{upstream_base}/manything/{stream}/index.m3u8",
    )
    monkeypatch.setattr(
        live_module,
        "build_whep_url",
        lambda wowza, stream: f"{upstream_base}/manything/{stream}/whep",
    )

    client_session = aiohttp.ClientSession()
    monkeypatch.setattr(
        views_module, "_get_client_session", lambda hass: client_session
    )
    proxy_app = web.Application()
    proxy_app[KEY_HASS] = SimpleNamespace(
        data={DOMAIN: {ENTRY_ID: runtime}}
    )
    playlist_view = views_module.MediaHlsPlaylistView()
    segment_view = views_module.MediaHlsSegmentView()
    proxy_app.router.add_get(
        media_path("{token}", KIND_LIVE_HLS),
        lambda request: playlist_view.get(
            request, request.match_info["token"]
        ),
    )
    proxy_app.router.add_get(
        f"{MEDIA_PREFIX}/{{token}}/hls/{{path:.*}}",
        lambda request: segment_view.get(
            request,
            request.match_info["token"],
            request.match_info["path"],
        ),
    )
    proxy_runner = web.AppRunner(proxy_app, access_log=None)
    await proxy_runner.setup()
    proxy_site = web.TCPSite(proxy_runner, "127.0.0.1", 0)
    await proxy_site.start()
    proxy_port = proxy_site._server.sockets[0].getsockname()[1]

    token = _issue_native_token(runtime, ttl=300)
    url = f"http://127.0.0.1:{proxy_port}{media_path(token, KIND_LIVE_HLS)}"

    latencies: list[float] = []
    try:
        for cycle in range(100):
            frames, first_frame = await _decode_frames(url, frame_size, 8)
            assert len(frames) == 8
            assert len(set(frames)) >= 2, "frames must move, not repeat one still"
            assert first_frame <= 3.0, f"cycle {cycle} first frame {first_frame:.3f}s"
            latencies.append(first_frame)
            if cycle % 4 == 3:
                # Explicit release followed by a fresh native start.
                await manager.async_stop(UIDD, NATIVE_VIEWER)
                deadline = asyncio.get_running_loop().time() + 1.0
                while manager.get_session(UIDD) is not None:
                    assert asyncio.get_running_loop().time() < deadline
                    await asyncio.sleep(0.01)
        assert len(latencies) == 100
        ordered = sorted(latencies)
        p95 = ordered[94]
        assert p95 <= 3.0, f"p95 first frame {p95:.3f}s"
        print(
            "native real transitions: 100/100 decoded moving frames "
            f"p95={p95:.3f}s median={ordered[49]:.3f}s max={ordered[-1]:.3f}s"
        )
        assert all(header == f"ManythingToken {UPSTREAM_TOKEN}" for header in seen_headers)

        await manager.async_stop(UIDD, NATIVE_VIEWER)
        deadline = asyncio.get_running_loop().time() + 1.0
        while manager.get_session(UIDD) is not None:
            assert asyncio.get_running_loop().time() < deadline
            await asyncio.sleep(0.01)
        assert manager._watch_tasks == {}
        assert manager._release_tasks == {}
        counts = (len(api.command_calls), len(api.status_calls))
        await asyncio.sleep(0.1)
        assert (len(api.command_calls), len(api.status_calls)) == counts
    finally:
        await manager.async_shutdown()
        await client_session.close()
        await proxy_runner.cleanup()
        await upstream_runner.cleanup()


def _make_live_sequence_playlist(
    directory: Path, *, sequence: int, prefix: str
) -> bytes:
    lines = (directory / "index.m3u8").read_text().splitlines()
    output: list[str] = []
    for line in lines:
        if line.startswith(
            (
                "#EXT-X-ENDLIST",
                "#EXT-X-MEDIA-SEQUENCE",
                "#EXT-X-PLAYLIST-TYPE",
            )
        ):
            continue
        if line.startswith("#EXT-X-TARGETDURATION"):
            output.append(line)
            output.append(f"#EXT-X-MEDIA-SEQUENCE:{sequence}")
            continue
        if line and not line.startswith("#"):
            output.append(f"{prefix}/{line}")
            continue
        output.append(line)
    return ("\n".join(output) + "\n").encode()


@pytest.mark.enable_socket
@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg not installed")
async def test_native_real_media_survives_upstream_sequence_reset(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Native ffmpeg keeps decoding across an upstream live republish reset."""
    a_dir = tmp_path / "a"
    b_dir = tmp_path / "b"
    a_dir.mkdir()
    b_dir.mkdir()
    _make_hls_fixture(a_dir)
    _make_hls_fixture(b_dir)
    playlist_a = _make_live_sequence_playlist(a_dir, sequence=10, prefix="a")
    playlist_b = _make_live_sequence_playlist(b_dir, sequence=1, prefix="b")
    frame_size = 160 * 90 * 3
    api = NativeAPI()
    runtime, manager = _make_runtime(
        api, idle_timeout=0.05, keepalive_interval=5.0, status_timeout=1.0
    )
    switch_at = time.monotonic() + 2.5
    served_b = 0

    upstream_app = web.Application()

    async def playlist(_request: web.Request) -> web.Response:
        nonlocal served_b
        body = playlist_a if time.monotonic() < switch_at else playlist_b
        if body is playlist_b:
            served_b += 1
        return web.Response(
            body=body, content_type="application/vnd.apple.mpegurl"
        )

    async def segment(request: web.Request) -> web.Response:
        relative = request.match_info["path"]
        prefix, _, name = relative.partition("/")
        if prefix not in ("a", "b") or not name:
            return web.Response(status=404)
        path = (a_dir if prefix == "a" else b_dir) / name
        if not path.is_file():
            return web.Response(status=404)
        return web.Response(
            body=path.read_bytes(), content_type="video/mp2t"
        )

    upstream_app.router.add_get(
        "/manything/stream-synthetic/index.m3u8", playlist
    )
    upstream_app.router.add_get(
        "/manything/stream-synthetic/{path:.*}", segment
    )
    upstream_runner = web.AppRunner(upstream_app, access_log=None)
    await upstream_runner.setup()
    upstream_site = web.TCPSite(upstream_runner, "127.0.0.1", 0)
    await upstream_site.start()
    upstream_port = upstream_site._server.sockets[0].getsockname()[1]
    upstream_base = f"http://127.0.0.1:{upstream_port}"
    monkeypatch.setattr(
        live_module,
        "build_hls_url",
        lambda wowza, stream: f"{upstream_base}/manything/{stream}/index.m3u8",
    )
    client_session = aiohttp.ClientSession()
    monkeypatch.setattr(
        views_module, "_get_client_session", lambda hass: client_session
    )
    proxy_app = web.Application()
    proxy_app[KEY_HASS] = SimpleNamespace(data={DOMAIN: {ENTRY_ID: runtime}})
    playlist_view = views_module.MediaHlsPlaylistView()
    segment_view = views_module.MediaHlsSegmentView()
    proxy_app.router.add_get(
        media_path("{token}", KIND_LIVE_HLS),
        lambda request: playlist_view.get(
            request, request.match_info["token"]
        ),
    )
    proxy_app.router.add_get(
        f"{MEDIA_PREFIX}/{{token}}/hls/{{path:.*}}",
        lambda request: segment_view.get(
            request,
            request.match_info["token"],
            request.match_info["path"],
        ),
    )
    proxy_runner = web.AppRunner(proxy_app, access_log=None)
    await proxy_runner.setup()
    proxy_site = web.TCPSite(proxy_runner, "127.0.0.1", 0)
    await proxy_site.start()
    proxy_port = proxy_site._server.sockets[0].getsockname()[1]
    token = _issue_native_token(runtime, ttl=300)
    url = f"http://127.0.0.1:{proxy_port}{media_path(token, KIND_LIVE_HLS)}"

    process = await asyncio.create_subprocess_exec(
        "ffmpeg",
        "-hide_banner",
        "-loglevel",
        "warning",
        "-nostdin",
        "-i",
        url,
        "-vf",
        "fps=10",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "-",
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )

    async def drain_stdout() -> bytes:
        chunks: list[bytes] = []
        assert process.stdout is not None
        while chunk := await process.stdout.read(65536):
            chunks.append(chunk)
        return b"".join(chunks)

    drain = asyncio.create_task(drain_stdout())
    try:
        await asyncio.sleep(6.0)
        process.terminate()
        try:
            await asyncio.wait_for(process.wait(), timeout=3)
        except TimeoutError:
            process.kill()
            await process.wait()
        output = await asyncio.wait_for(drain, timeout=3)
        stderr = (
            await process.stderr.read()
            if process.stderr is not None
            else b""
        )
        frames = len(output) // frame_size
        assert frames >= 25, f"only decoded {frames} frames"
        assert served_b > 0, "upstream never republished with a reset sequence"
        assert b"Media sequence changed unexpectedly" not in stderr
    finally:
        if process.returncode is None:
            process.kill()
            await process.wait()
        await manager.async_shutdown()
        await client_session.close()
        await proxy_runner.cleanup()
        await upstream_runner.cleanup()


@pytest.mark.enable_socket
@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg not installed")
async def test_native_real_media_survives_upstream_5xx_edge_rotation(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Native ffmpeg keeps decoding across a multi-second upstream 5xx burst."""
    _make_hls_fixture(tmp_path, duration=14)
    frame_size = 160 * 90 * 3
    api = NativeAPI()
    runtime, manager = _make_runtime(
        api, idle_timeout=5.0, keepalive_interval=5.0, status_timeout=1.0
    )
    started = time.monotonic()
    outage = 2.0, 6.5

    upstream_app = web.Application()

    async def playlist(_request: web.Request) -> web.Response:
        now = time.monotonic() - started
        if outage[0] <= now < outage[1]:
            return web.Response(status=502, body=b"upstream rotating")
        ready = min(14, 2 + int(max(0.0, now)))
        first = max(0, ready - 3)
        lines = [
            "#EXTM3U",
            "#EXT-X-VERSION:3",
            "#EXT-X-TARGETDURATION:1",
            f"#EXT-X-MEDIA-SEQUENCE:{first}",
        ]
        for index in range(first, ready):
            lines.extend(["#EXTINF:1.0,", f"seg{index}.ts"])
        return web.Response(
            body=("\n".join(lines) + "\n").encode(),
            content_type="application/vnd.apple.mpegurl",
        )

    async def segment(request: web.Request) -> web.Response:
        now = time.monotonic() - started
        if outage[0] <= now < outage[1]:
            return web.Response(status=502, body=b"upstream rotating")
        path = tmp_path / request.match_info["name"]
        if not path.is_file():
            return web.Response(status=404)
        return web.Response(
            body=path.read_bytes(), content_type="video/mp2t"
        )

    upstream_app.router.add_get(
        "/manything/stream-synthetic/index.m3u8", playlist
    )
    upstream_app.router.add_get(
        "/manything/stream-synthetic/{name}", segment
    )
    upstream_runner = web.AppRunner(upstream_app, access_log=None)
    await upstream_runner.setup()
    upstream_site = web.TCPSite(upstream_runner, "127.0.0.1", 0)
    await upstream_site.start()
    upstream_port = upstream_site._server.sockets[0].getsockname()[1]
    upstream_base = f"http://127.0.0.1:{upstream_port}"
    monkeypatch.setattr(
        live_module,
        "build_hls_url",
        lambda wowza, stream: f"{upstream_base}/manything/{stream}/index.m3u8",
    )
    client_session = aiohttp.ClientSession()
    monkeypatch.setattr(
        views_module, "_get_client_session", lambda hass: client_session
    )
    proxy_app = web.Application()
    proxy_app[KEY_HASS] = SimpleNamespace(data={DOMAIN: {ENTRY_ID: runtime}})
    playlist_view = views_module.MediaHlsPlaylistView()
    segment_view = views_module.MediaHlsSegmentView()
    proxy_app.router.add_get(
        media_path("{token}", KIND_LIVE_HLS),
        lambda request: playlist_view.get(
            request, request.match_info["token"]
        ),
    )
    proxy_app.router.add_get(
        f"{MEDIA_PREFIX}/{{token}}/hls/{{path:.*}}",
        lambda request: segment_view.get(
            request,
            request.match_info["token"],
            request.match_info["path"],
        ),
    )
    proxy_runner = web.AppRunner(proxy_app, access_log=None)
    await proxy_runner.setup()
    proxy_site = web.TCPSite(proxy_runner, "127.0.0.1", 0)
    await proxy_site.start()
    proxy_port = proxy_site._server.sockets[0].getsockname()[1]
    token = _issue_native_token(runtime, ttl=300)
    url = f"http://127.0.0.1:{proxy_port}{media_path(token, KIND_LIVE_HLS)}"

    process = await asyncio.create_subprocess_exec(
        "ffmpeg",
        "-hide_banner",
        "-loglevel",
        "warning",
        "-nostdin",
        "-i",
        url,
        "-vf",
        "fps=10",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "-",
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )

    async def drain_stdout() -> bytes:
        chunks: list[bytes] = []
        assert process.stdout is not None
        while chunk := await process.stdout.read(65536):
            chunks.append(chunk)
        return b"".join(chunks)

    drain = asyncio.create_task(drain_stdout())
    try:
        await asyncio.sleep(9.0)
        still_running = process.returncode is None
        process.terminate()
        try:
            await asyncio.wait_for(process.wait(), timeout=3)
        except TimeoutError:
            process.kill()
            await process.wait()
        output = await asyncio.wait_for(drain, timeout=3)
        stderr = (
            await process.stderr.read()
            if process.stderr is not None
            else b""
        )
        frames = len(output) // frame_size
        assert still_running, (
            f"ffmpeg exited during upstream outage: {stderr.decode(errors='replace')}"
        )
        assert frames >= 60, f"only decoded {frames} frames"
        assert b"Failed to reload playlist" not in stderr
        assert b"HTTP error 502" not in stderr
    finally:
        if process.returncode is None:
            process.kill()
            await process.wait()
        await manager.async_shutdown()
        await client_session.close()
        await proxy_runner.cleanup()
        await upstream_runner.cleanup()
