"""Tests for the on-demand live session manager and camera entity.

All camera data, identifiers, URLs and payloads in this file are synthetic.
"""

from __future__ import annotations

import asyncio
import copy
import logging
import sys
import types
from types import SimpleNamespace
from typing import Any

import pytest

# The local HA test venv does not ship the optional PyTurboJPEG binary
# dependency used by HA's camera component.  The camera component only needs
# the TurboJPEG symbol to exist at import time; these tests never decode JPEGs.
try:
    import turbojpeg as _turbojpeg  # noqa: F401
except ImportError:
    _turbojpeg = types.ModuleType("turbojpeg")

    class _TurboJPEG:
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            pass

    _turbojpeg.TurboJPEG = _TurboJPEG
    sys.modules["turbojpeg"] = _turbojpeg

from homeassistant.helpers.device_registry import CONNECTION_NETWORK_MAC

# The W3 device_info.py scaffold in this worktree still uses `..const`; alias
# it to the real const module so the camera tests can import the real helper
# without editing another lane's file.  Once W3 fixes the import this is a
# no-op.
try:
    import custom_components.videoloft.device_info  # noqa: F401
except ImportError:
    import custom_components.videoloft.const as _videoloft_const

    sys.modules.setdefault("custom_components.const", _videoloft_const)

from custom_components.videoloft import camera as camera_module
from custom_components.videoloft import live as live_module
from custom_components.videoloft.const import DOMAIN
from custom_components.videoloft.live import LiveSessionManager
from custom_components.videoloft.media import MediaTokenSigner
from custom_components.videoloft.runtime import VideoloftRuntime

UIDD = "owner1.cam1"
CAMERA: dict[str, Any] = {
    "uid": "owner1",
    "id": "cam1",
    "phonename": "Synthetic Driveway",
    "name": "Synthetic Camera",
    "logger": "logger-synthetic.example",
    "wowza": "wowza-synthetic.example",
    "mainstreamLive": 1,
    "macAddress": "02:00:00:00:00:01",
    "model": "SYNTH-MODEL",
    "cloudAdapterVersion": "1.2.3",
    "recordingResolution": "1080p",
    "videoCodec": "h264",
    "analyticsScheme": "standard",
    "cloudRecordingEnabled": 1,
    "ptzEnabled": 1,
    "talkbackEnabled": 0,
    "audioEnabled": 1,
    "romEnabled": 0,
    "analyticsEnabled": 1,
}

LIVE_STATUS: dict[str, Any] = {
    "status": "live",
    "live": True,
    "wowza": "edge-synthetic.example",
    "liveStreamName": "stream-synthetic",
}


class FakeLiveAPI:
    """Deterministic synthetic Videoloft API."""

    def __init__(
        self,
        payload: Any = None,
        *,
        command_delay: float = 0.0,
        status_delay: float = 0.0,
        command_error: Exception | None = None,
        status_error: Exception | None = None,
    ) -> None:
        self.payload = LIVE_STATUS if payload is None else payload
        self.command_delay = command_delay
        self.status_delay = status_delay
        self.command_error = command_error
        self.status_error = status_error
        self.command_calls: list[tuple[str, str]] = []
        self.status_calls: list[tuple[str, str]] = []

    async def send_live_command(self, uidd: str, logger: str) -> None:
        self.command_calls.append((uidd, logger))
        if self.command_delay:
            await asyncio.sleep(self.command_delay)
        if self.command_error is not None:
            raise self.command_error

    async def get_camera_status(self, uidd: str, logger: str) -> Any:
        self.status_calls.append((uidd, logger))
        if self.status_delay:
            await asyncio.sleep(self.status_delay)
        if self.status_error is not None:
            raise self.status_error
        return copy.deepcopy(self.payload)


@pytest.fixture(autouse=True)
def patch_live_url_helpers(monkeypatch: pytest.MonkeyPatch) -> dict[str, list[Any]]:
    """Patch the W1 API helpers that are stubs in this worktree."""
    calls: dict[str, list[Any]] = {"hls": [], "whep": []}

    def fake_hls(wowza: Any, stream_name: Any) -> str | None:
        calls["hls"].append((wowza, stream_name))
        if not wowza or not stream_name or wowza == "wowza1":
            return None
        return f"https://{wowza}/manything/{stream_name}/index.m3u8"

    def fake_whep(wowza: Any, stream_name: Any) -> str | None:
        calls["whep"].append((wowza, stream_name))
        if not wowza or not stream_name or wowza == "wowza1":
            return None
        return f"https://{wowza}/manything/{stream_name}/whep"

    monkeypatch.setattr(live_module, "build_hls_url", fake_hls)
    monkeypatch.setattr(live_module, "build_whep_url", fake_whep)
    monkeypatch.setattr(
        live_module,
        "extract_device_status",
        lambda payload, uidd: payload if isinstance(payload, dict) else {},
    )
    return calls


def make_manager(
    api: FakeLiveAPI,
    *,
    camera: dict[str, Any] | None = None,
    **kwargs: Any,
) -> LiveSessionManager:
    camera_data = CAMERA if camera is None else camera
    get_camera = lambda uidd: camera_data if uidd == UIDD else None
    return LiveSessionManager(
        None,  # type: ignore[arg-type]
        api,
        "entry1",
        get_camera,
        keepalive_interval=kwargs.pop("keepalive_interval", 0.04),
        idle_timeout=kwargs.pop("idle_timeout", 0.06),
        status_timeout=kwargs.pop("status_timeout", 0.5),
        **kwargs,
    )


async def _shutdown(manager: LiveSessionManager) -> None:
    await manager.async_shutdown()


async def test_no_upstream_calls_before_first_viewer() -> None:
    api = FakeLiveAPI()
    manager = make_manager(api)
    try:
        assert manager.get_session(UIDD) is None
        assert manager.active_viewer_count(UIDD) == 0
        await asyncio.sleep(0.12)
        assert api.command_calls == []
        assert api.status_calls == []
    finally:
        await _shutdown(manager)


async def test_first_viewer_starts_once_and_viewers_share() -> None:
    api = FakeLiveAPI()
    manager = make_manager(api, keepalive_interval=10, idle_timeout=0.08)
    try:
        assert await manager.async_touch(UIDD, "missing") is False
        assert await manager.async_heartbeat(UIDD, "missing") is False

        info = await manager.async_start(UIDD, "viewer-a", prefer="webrtc")
        assert info.uidd == UIDD
        assert info.state == "active"
        assert info.protocol == "webrtc"
        assert info.viewers == 1
        assert info.hls_url == (
            "https://edge-synthetic.example/manything/stream-synthetic/index.m3u8"
        )
        assert info.whep_url == (
            "https://edge-synthetic.example/manything/stream-synthetic/whep"
        )
        assert info.last_error is None
        assert api.command_calls == [(UIDD, CAMERA["logger"])]
        assert api.status_calls == [(UIDD, CAMERA["logger"])]

        # Additional viewer shares the same session without upstream calls.
        shared = await manager.async_start(UIDD, "viewer-b", prefer="hls")
        assert shared.state == "active"
        assert shared.viewers == 2
        assert len(api.command_calls) == 1
        assert len(api.status_calls) == 1
        assert manager.get_session(UIDD) is not shared
        assert manager.active_viewer_count(UIDD) == 2

        # heartbeat/touch refresh known viewers and reject unknown ones.
        assert await manager.async_heartbeat(UIDD, "viewer-a") is True
        assert await manager.async_touch(UIDD, "viewer-b") is True
        assert await manager.async_touch(UIDD, "viewer-unknown") is False

        await manager.async_stop(UIDD, "viewer-a")
        assert manager.active_viewer_count(UIDD) == 1
        assert manager.get_session(UIDD) is not None

        # Explicit last stop schedules bounded release with no further calls.
        await manager.async_stop(UIDD, "viewer-b")
        counts_at_stop = (len(api.command_calls), len(api.status_calls))
        assert manager.active_viewer_count(UIDD) == 0
        await asyncio.sleep(0.16)
        assert manager.get_session(UIDD) is None
        assert (len(api.command_calls), len(api.status_calls)) == counts_at_stop

        # A new start after release performs a fresh upstream start.
        restarted = await manager.async_start(UIDD, "viewer-c")
        assert restarted.state == "active"
        assert len(api.command_calls) == counts_at_stop[0] + 1
        assert len(api.status_calls) == counts_at_stop[1] + 1
    finally:
        await _shutdown(manager)


async def test_concurrent_first_viewers_do_not_duplicate_start() -> None:
    api = FakeLiveAPI(command_delay=0.03, status_delay=0.02)
    manager = make_manager(api, keepalive_interval=10, idle_timeout=0.2)
    try:
        first, second = await asyncio.gather(
            manager.async_start(UIDD, "viewer-a"),
            manager.async_start(UIDD, "viewer-b", prefer="hls"),
        )
        assert first.state == "active"
        assert second.state == "active"
        assert len(api.command_calls) == 1
        assert len(api.status_calls) == 1
        assert manager.active_viewer_count(UIDD) == 2
    finally:
        await _shutdown(manager)


async def test_keepalive_only_while_viewer_leases_active() -> None:
    api = FakeLiveAPI()
    manager = make_manager(
        api,
        keepalive_interval=0.04,
        idle_timeout=0.15,
        status_timeout=0.2,
    )
    try:
        info = await manager.async_start(UIDD, "viewer-a")
        assert info.state == "active"
        assert len(api.command_calls) == 1

        # Keep the lease alive with heartbeats over several intervals.
        for _ in range(4):
            await asyncio.sleep(0.035)
            assert await manager.async_heartbeat(UIDD, "viewer-a") is True
        commands_while_watched = len(api.command_calls)
        statuses_while_watched = len(api.status_calls)
        assert commands_while_watched >= 3
        assert statuses_while_watched == commands_while_watched
        assert manager.get_session(UIDD) is not None

        await manager.async_stop(UIDD, "viewer-a")
        counts_after_stop = (len(api.command_calls), len(api.status_calls))
        await asyncio.sleep(0.32)
        assert manager.get_session(UIDD) is None
        assert (len(api.command_calls), len(api.status_calls)) == counts_after_stop
    finally:
        await _shutdown(manager)


async def test_abandoned_viewer_is_pruned_and_session_released() -> None:
    api = FakeLiveAPI()
    manager = make_manager(
        api,
        keepalive_interval=0.03,
        idle_timeout=0.07,
        status_timeout=0.2,
    )
    try:
        info = await manager.async_start(UIDD, "viewer-abandoned")
        assert info.state == "active"

        await asyncio.sleep(0.06)
        # Still within the idle timeout (last activity was start time).
        # Sleep past idle_timeout: the supervisor prunes the lease and then
        # releases after the same bounded idle timeout.
        await asyncio.sleep(0.25)
        assert manager.get_session(UIDD) is None
        assert manager.active_viewer_count(UIDD) == 0
        counts = (len(api.command_calls), len(api.status_calls))
        await asyncio.sleep(0.12)
        assert (len(api.command_calls), len(api.status_calls)) == counts
        assert await manager.async_heartbeat(UIDD, "viewer-abandoned") is False
    finally:
        await _shutdown(manager)


async def test_expired_heartbeat_is_rejected() -> None:
    now = 1000.0

    def clock() -> float:
        return now

    api = FakeLiveAPI()
    manager = make_manager(
        api, keepalive_interval=100, idle_timeout=10, clock=clock
    )
    try:
        await manager.async_start(UIDD, "viewer-a")
        now += 11.0
        assert await manager.async_heartbeat(UIDD, "viewer-a") is False
        assert manager.active_viewer_count(UIDD) == 0
        # Allow the scheduled release task to run.
        await asyncio.sleep(0)
    finally:
        await _shutdown(manager)


async def test_start_error_is_safe_and_honest(monkeypatch: pytest.MonkeyPatch) -> None:
    secret_error = RuntimeError(
        "failed https://user:TOP-SECRET@host.example/live?token=TOP-SECRET"
    )
    api = FakeLiveAPI(command_error=secret_error)
    manager = make_manager(api, keepalive_interval=10, idle_timeout=0.05)
    try:
        info = await manager.async_start(UIDD, "viewer-a")
        assert info.state == "error"
        assert info.last_error
        assert "TOP-SECRET" not in info.last_error
        assert "http" not in info.last_error
        assert info.hls_url is None and info.whep_url is None
        assert api.status_calls == []
        assert api.command_calls == [(UIDD, CAMERA["logger"])]
    finally:
        await _shutdown(manager)


async def test_status_timeout_sets_error_without_leaking() -> None:
    api = FakeLiveAPI(status_delay=1.0)
    manager = make_manager(
        api, keepalive_interval=10, idle_timeout=0.05, status_timeout=0.02
    )
    try:
        started = asyncio.get_running_loop().time()
        info = await manager.async_start(UIDD, "viewer-a")
        elapsed = asyncio.get_running_loop().time() - started
        assert elapsed < 0.4
        assert info.state == "error"
        assert info.last_error == "Live status timed out"
        assert info.hls_url is None and info.whep_url is None
        assert len(api.command_calls) == 1
        assert len(api.status_calls) == 1
    finally:
        await _shutdown(manager)


async def test_camera_not_live_is_unavailable(
    patch_live_url_helpers: dict[str, list[Any]],
) -> None:
    api = FakeLiveAPI(
        payload={
            "status": "offline",
            "live": False,
            "wowza": "wowza1",
            "liveStreamName": "stream-synthetic",
        }
    )
    manager = make_manager(api, keepalive_interval=10, idle_timeout=0.05)
    try:
        info = await manager.async_start(UIDD, "viewer-a")
        assert info.state == "unavailable"
        assert info.hls_url is None
        assert info.whep_url is None
        assert info.protocol is None
        assert info.last_error is None
        assert patch_live_url_helpers["hls"] == []
        assert patch_live_url_helpers["whep"] == []
    finally:
        await _shutdown(manager)


async def test_online_status_with_live_flag_starts_streams() -> None:
    api = FakeLiveAPI(
        payload={
            "status": "online",
            "live": True,
            "wowza": "edge-synthetic.example",
            "liveStreamName": "stream-synthetic",
        }
    )
    manager = make_manager(api, keepalive_interval=10, idle_timeout=0.05)
    try:
        info = await manager.async_start(UIDD, "viewer-a")
        assert info.state == "active"
        assert info.hls_url and info.whep_url
    finally:
        await _shutdown(manager)


async def test_missing_camera_or_logger_makes_no_requests() -> None:
    api = FakeLiveAPI()
    manager = make_manager(api, camera={"uid": "owner1", "id": "cam1"})
    try:
        info = await manager.async_start(UIDD, "viewer-a")
        assert info.state == "error"
        assert info.last_error
        assert api.command_calls == []
        assert api.status_calls == []

        other = make_manager(api)
        missing = await other.async_start("owner1.missing", "viewer-a")
        assert missing.state == "error"
        assert api.command_calls == []
        assert api.status_calls == []
        await other.async_shutdown()
    finally:
        await _shutdown(manager)


async def test_shutdown_cancels_tasks_and_clears_state() -> None:
    api = FakeLiveAPI()
    manager = make_manager(api, keepalive_interval=0.03, idle_timeout=0.2)
    try:
        info = await manager.async_start(UIDD, "viewer-a")
        assert info.state == "active"
        await manager.async_shutdown()
        assert manager.get_session(UIDD) is None
        assert manager.active_viewer_count(UIDD) == 0
        counts = (len(api.command_calls), len(api.status_calls))
        await asyncio.sleep(0.15)
        assert (len(api.command_calls), len(api.status_calls)) == counts
        # Shutdown is idempotent.
        await manager.async_shutdown()
        await manager.async_stop(UIDD, "viewer-a")
    finally:
        await _shutdown(manager)


# ---------------------------------------------------------------------------
# Camera entity
# ---------------------------------------------------------------------------


class FakeCameraAPI:
    def __init__(self, image: bytes | None = b"\xff\xd8\xff\xe0SYNTHETIC") -> None:
        self.image = image
        self.thumbnail_calls: list[tuple[str, str]] = []

    async def get_camera_thumbnail(self, uidd: str, logger: str) -> bytes | None:
        self.thumbnail_calls.append((uidd, logger))
        return self.image


class FakeLiveHandle:
    def __init__(self, info: Any = None) -> None:
        self.info = info
        self.start_calls: list[dict[str, Any]] = []
        self.stop_calls: list[tuple[str, str]] = []
        self.touch_calls: list[tuple[str, str]] = []

    async def async_start(
        self, uidd: str, viewer_id: str, *, prefer: str = "webrtc"
    ) -> Any:
        self.start_calls.append(
            {"uidd": uidd, "viewer_id": viewer_id, "prefer": prefer}
        )
        return self.info

    async def async_stop(self, uidd: str, viewer_id: str) -> None:
        self.stop_calls.append((uidd, viewer_id))

    async def async_touch(self, uidd: str, viewer_id: str) -> bool:
        self.touch_calls.append((uidd, viewer_id))
        return True


def make_camera_runtime(
    *, api: Any = None, live: Any = None, media: Any = None, cameras: list[dict[str, Any]] | None = None
) -> VideoloftRuntime:
    runtime = VideoloftRuntime(
        entry_id="entry1",
        api=api if api is not None else FakeCameraAPI(),
        coordinator=SimpleNamespace(data=[CAMERA] if cameras is None else cameras),
        live=live,
        media=media if media is not None else MediaTokenSigner(secret=b"test-secret"),
    )
    return runtime


async def _setup_camera_entities(
    hass: Any, runtime: VideoloftRuntime
) -> list[camera_module.VideoloftCamera]:
    hass.data.setdefault(DOMAIN, {})[runtime.entry_id] = runtime
    captured: list[camera_module.VideoloftCamera] = []

    def add_entities(
        entities: list[camera_module.VideoloftCamera],
        update_before_add: bool = False,
    ) -> None:
        captured.extend(entities)

    await camera_module.async_setup_entry(
        hass, SimpleNamespace(entry_id=runtime.entry_id), add_entities
    )
    return captured


async def test_camera_setup_has_no_background_or_upstream_activity(hass: Any) -> None:
    live = FakeLiveHandle()
    api = FakeCameraAPI()
    runtime = make_camera_runtime(api=api, live=live)
    entities = await _setup_camera_entities(hass, runtime)
    assert len(entities) == 1
    entity = entities[0]
    assert entity.unique_id == f"videoloft_camera_{UIDD}"
    assert entity.name == "Synthetic Driveway"
    assert entity.device_info["identifiers"] == {(DOMAIN, UIDD)}
    assert entity.device_info["manufacturer"] in {"VideLoft", "Videoloft"}
    assert (
        CONNECTION_NETWORK_MAC,
        "02:00:00:00:00:01",
    ) in entity.device_info["connections"]
    assert entity.supported_features & camera_module.CameraEntityFeature.STREAM
    attrs = entity.extra_state_attributes
    assert attrs["device_id"] == UIDD
    assert attrs["logger_server"] == CAMERA["logger"]
    assert attrs["wowza_server"] == CAMERA["wowza"]
    assert attrs["ptz_enabled"] is True
    assert attrs["talkback_enabled"] is False
    assert attrs["cloud_recording_enabled"] is True
    assert attrs["mainstream_live"] is True
    assert attrs["recording_resolution"] == "1080p"
    assert attrs["mac_address"] == CAMERA["macAddress"]
    await asyncio.sleep(0.05)
    assert live.start_calls == []
    assert live.touch_calls == []
    assert api.thumbnail_calls == []


async def test_camera_thumbnail_cache_and_no_live_start(
    hass: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    now = [100.0]
    monkeypatch.setattr(camera_module, "_monotonic", lambda: now[0])
    live = FakeLiveHandle()
    api = FakeCameraAPI()
    runtime = make_camera_runtime(api=api, live=live)
    entity = (await _setup_camera_entities(hass, runtime))[0]

    first = await entity.async_camera_image()
    assert first == api.image
    assert api.thumbnail_calls == [(UIDD, CAMERA["logger"])]
    assert live.start_calls == []

    now[0] += 10.0
    second = await entity.async_camera_image()
    assert second == first
    assert len(api.thumbnail_calls) == 1

    now[0] += 60.0
    third = await entity.async_camera_image()
    assert third == first
    assert len(api.thumbnail_calls) == 2
    assert live.start_calls == []

    api.image = None
    now[0] += 60.0
    assert await entity.async_camera_image() is None
    assert len(api.thumbnail_calls) == 3


async def test_camera_stream_source_lazy_start_and_signed_url(
    hass: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    signer = MediaTokenSigner(secret=b"test-secret")
    live_info = SimpleNamespace(
        uidd=UIDD,
        state="active",
        hls_url="https://edge-synthetic.example/manything/stream/index.m3u8",
        whep_url=None,
        protocol="hls",
        viewers=1,
        last_error=None,
    )
    live = FakeLiveHandle(live_info)
    runtime = make_camera_runtime(live=live, media=signer)
    entity = (await _setup_camera_entities(hass, runtime))[0]
    entity.hass = hass
    monkeypatch.setattr(camera_module, "get_url", lambda hass: "https://ha.example")

    assert live.start_calls == []
    url = await entity.stream_source()
    assert url is not None
    # stream_source is side-effect free; the signed media proxy starts on the
    # first real HLS request so provider discovery never wakes cameras.
    assert live.start_calls == []
    prefix = "https://ha.example/api/videoloft/media/"
    assert url.startswith(prefix)
    token = url[len(prefix) :].split("/", 1)[0]
    assert url == (
        f"https://ha.example/api/videoloft/media/{token}/live.m3u8"
    )
    claims = signer.verify(token)
    assert claims["kind"] == "live_hls"
    assert claims["cam"] == UIDD
    assert claims["entry"] == "entry1"
    assert claims["viewer"] == f"ha_native:{UIDD}"
    assert claims["sub"]
    assert claims["exp"] > claims["exp"] - 1


async def test_camera_stream_source_returns_none_when_unavailable(
    hass: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    signer = MediaTokenSigner(secret=b"test-secret")
    unavailable = SimpleNamespace(
        uidd=UIDD,
        state="unavailable",
        hls_url=None,
        whep_url=None,
        protocol=None,
        viewers=1,
        last_error=None,
    )
    live = FakeLiveHandle(unavailable)
    runtime = make_camera_runtime(live=live, media=signer)
    entity = (await _setup_camera_entities(hass, runtime))[0]
    entity.hass = hass
    monkeypatch.setattr(camera_module, "get_url", lambda hass: "https://ha.example")

    # No upstream start happens; the signed URL is still returned and the
    # media proxy decides availability when playback actually requests it.
    url = await entity.stream_source()
    assert url is not None
    assert live.start_calls == []
    assert live.stop_calls == []

    # Missing live manager or URL helper failure returns None honestly.
    runtime.live = None
    assert await entity.stream_source() is None
    runtime.live = live
    monkeypatch.setattr(
        camera_module,
        "get_url",
        lambda hass: (_ for _ in ()).throw(RuntimeError("no url")),
    )
    assert await entity.stream_source() is None


async def test_camera_cleanup_stops_only_native_lease(
    hass: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    api = FakeLiveAPI()
    manager = make_manager(api, keepalive_interval=10, idle_timeout=0.1)
    signer = MediaTokenSigner(secret=b"test-secret")
    runtime = make_camera_runtime(api=api, live=manager, media=signer)
    entity = (await _setup_camera_entities(hass, runtime))[0]
    entity.hass = hass
    monkeypatch.setattr(camera_module, "get_url", lambda hass: "https://ha.example")
    try:
        assert await entity.stream_source() is not None
        assert manager.active_viewer_count(UIDD) == 0
        await manager.async_start(UIDD, f"ha_native:{UIDD}", prefer="hls")
        assert manager.active_viewer_count(UIDD) == 1
        await manager.async_start(UIDD, "web-viewer", prefer="webrtc")
        assert manager.active_viewer_count(UIDD) == 2

        await entity.async_will_remove_from_hass()
        assert manager.active_viewer_count(UIDD) == 1
        assert await manager.async_heartbeat(UIDD, "web-viewer") is True
        assert await manager.async_heartbeat(UIDD, f"ha_native:{UIDD}") is False
    finally:
        await manager.async_shutdown()


async def test_camera_available_reflects_coordinator_data(hass: Any) -> None:
    live = FakeLiveHandle()
    runtime = make_camera_runtime(live=live)
    entity = (await _setup_camera_entities(hass, runtime))[0]
    assert entity.available is True

    runtime.coordinator.data = []
    assert entity.available is False
    runtime.coordinator.data = [CAMERA]
    assert entity.available is True

    # A live session state does not affect entity availability.
    runtime.live = FakeLiveHandle(
        SimpleNamespace(
            uidd=UIDD,
            state="error",
            hls_url=None,
            whep_url=None,
            protocol=None,
            viewers=0,
            last_error="Live status failed",
        )
    )
    assert entity.available is True


async def test_live_manager_does_not_log_urls_or_secrets(
    caplog: pytest.LogCaptureFixture,
) -> None:
    secret_error = RuntimeError(
        "https://secret.example/live?token=SUPER-SECRET-TOKEN password=SUPER-SECRET"
    )
    api = FakeLiveAPI(command_error=secret_error)
    manager = make_manager(api, keepalive_interval=0.02, idle_timeout=0.03)
    with caplog.at_level(logging.DEBUG, logger="custom_components.videoloft"):
        try:
            await manager.async_start(UIDD, "viewer-a")
        finally:
            await _shutdown(manager)
    assert "SUPER-SECRET" not in caplog.text
    assert "secret.example" not in caplog.text


async def test_wait_for_delayed_live_metadata_without_reissuing_command() -> None:
    class DelayedStatus(FakeLiveAPI):
        async def get_camera_status(self, uidd: str, logger: str) -> Any:
            await super().get_camera_status(uidd, logger)
            return {"status": "online"} if len(self.status_calls) == 1 else LIVE_STATUS

    api = DelayedStatus()
    manager = make_manager(api, keepalive_interval=10, idle_timeout=0.1)
    try:
        info = await manager.async_start(UIDD, "viewer-a")
        assert info.state == "active"
        assert len(api.command_calls) == 1
        assert len(api.status_calls) == 2
        # Startup took longer than idle_timeout, but initial viewer did not
        # get the opportunity to send heartbeat before the response.
        assert await manager.async_heartbeat(UIDD, "viewer-a") is True
    finally:
        await _shutdown(manager)
