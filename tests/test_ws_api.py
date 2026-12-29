"""Tests for the authenticated Videoloft WebSocket API (synthetic fixtures)."""

from __future__ import annotations

import inspect
import json
import logging
from types import SimpleNamespace
from typing import Any

from homeassistant.components import websocket_api
from homeassistant.core import HomeAssistant
from pytest_homeassistant_custom_component.common import MockConfigEntry
import pytest

from custom_components.videoloft import ws_api
from custom_components.videoloft.const import (
    DOMAIN,
    EVENT_DEFAULT_LIMIT,
    LIVE_IDLE_TIMEOUT,
    LIVE_MEDIA_TOKEN_TTL_SECONDS,
)
from custom_components.videoloft.runtime import VideoloftRuntime

UIDD_1 = "synthetic-owner.1"
UIDD_2 = "synthetic-owner.2"
UIDD_3 = "synthetic-owner.3"

CAMERA_1: dict[str, Any] = {
    "uid": "synthetic-owner",
    "id": 1,
    "name": "Test Front Camera",
    "model": "TestCam 100",
    "recordingResolution": "1080p",
    "tags": ["front", "synthetic"],
    "logger": "logger-synthetic.invalid",
    "wowza": "wowza-synthetic.invalid",
    "mainstreamLive": 1,
    "ptzEnabled": 1,
    "talkbackEnabled": 0,
    "audioEnabled": 1,
    "romEnabled": 0,
    "analyticsEnabled": 1,
    "cloudRecordingEnabled": 1,
}

CAMERA_2: dict[str, Any] = {
    "uid": "synthetic-owner",
    "id": 2,
    "phonename": "Test Back Camera",
    "model": "TestCam 200",
    "recordingResolution": "720p",
    "tags": ["back"],
    "logger": "logger-synthetic.invalid",
    "mainstreamLive": 0,
    "ptzEnabled": 0,
    "talkbackEnabled": 1,
    "audioEnabled": 0,
    "romEnabled": 1,
    "analyticsEnabled": 0,
    "cloudRecordingEnabled": 0,
}

CAMERA_3: dict[str, Any] = {
    "uid": "synthetic-owner",
    "id": 3,
    "phonename": "No Status Camera",
}


class FakeCoordinator:
    """Minimal coordinator with configurable data and refresh behaviour."""

    def __init__(self, cameras: list[dict[str, Any]]) -> None:
        self.data = [dict(camera) for camera in cameras]
        self.refresh_calls = 0
        self.next_cameras: list[dict[str, Any]] | None = None
        self.fail: Exception | None = None

    async def async_request_refresh(self) -> None:
        self.refresh_calls += 1
        if self.fail is not None:
            raise self.fail
        if self.next_cameras is not None:
            self.data = self.next_cameras
            self.next_cameras = None

    async def async_refresh(self) -> None:
        await self.async_request_refresh()


class FakeMedia:
    """Deterministic media token signer recorder."""

    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []
        self._counter = 0

    def issue(self, **kwargs: Any) -> tuple[str, int]:
        self.calls.append(kwargs)
        self._counter += 1
        return f"token-{self._counter}", 2000 + self._counter


class FakeSession:
    """Minimal live session matching LiveSessionInfo fields."""

    def __init__(
        self,
        *,
        state: str = "active",
        hls_url: str | None = None,
        whep_url: str | None = None,
        last_error: str | None = None,
        viewers: int = 1,
        protocol: str | None = None,
    ) -> None:
        self.state = state
        self.hls_url = hls_url
        self.whep_url = whep_url
        self.last_error = last_error
        self.viewers = viewers
        self.protocol = protocol


class FakeLive:
    """Minimal live manager that records calls."""

    def __init__(
        self,
        next_session: FakeSession | None = None,
        *,
        heartbeat_ok: bool | None = None,
    ) -> None:
        self.next_session = next_session
        self.heartbeat_ok = heartbeat_ok
        self.sessions: dict[str, FakeSession] = {}
        self.viewer_sessions: dict[tuple[str, str], FakeSession] = {}
        self.starts: list[dict[str, Any]] = []
        self.heartbeats: list[tuple[str, str]] = []
        self.stops: list[tuple[str, str]] = []

    def add_active(self, uidd: str, viewer_id: str, session: FakeSession) -> None:
        """Seed an active viewer lease."""
        self.sessions[uidd] = session
        self.viewer_sessions[(uidd, viewer_id)] = session

    async def async_start(
        self, uidd: str, viewer_id: str, *, prefer: str = "webrtc"
    ) -> FakeSession:
        self.starts.append(
            {"uidd": uidd, "viewer_id": viewer_id, "prefer": prefer}
        )
        session = self.next_session or FakeSession()
        self.sessions[uidd] = session
        self.viewer_sessions[(uidd, viewer_id)] = session
        return session

    async def async_heartbeat(self, uidd: str, viewer_id: str) -> bool:
        self.heartbeats.append((uidd, viewer_id))
        if self.heartbeat_ok is not None:
            return self.heartbeat_ok
        return (uidd, viewer_id) in self.viewer_sessions

    async def async_stop(self, uidd: str, viewer_id: str) -> None:
        self.stops.append((uidd, viewer_id))
        self.viewer_sessions.pop((uidd, viewer_id), None)
        if not any(key[0] == uidd for key in self.viewer_sessions):
            self.sessions.pop(uidd, None)

    def get_session(self, uidd: str) -> FakeSession | None:
        return self.sessions.get(uidd)


class FakeLPR:
    """Minimal LPR coordinator with in-memory triggers."""

    def __init__(self, triggers: list[dict[str, Any]] | None = None) -> None:
        self.triggers = [dict(trigger) for trigger in (triggers or [])]
        self.reload_calls = 0

    async def async_reload_triggers(self) -> None:
        self.reload_calls += 1


def make_runtime(
    entry_id: str = "entry-synthetic-1",
    cameras: list[dict[str, Any]] | None = None,
    *,
    coordinator: Any = None,
    media: Any = None,
    live: Any = None,
    lpr: Any = None,
) -> VideoloftRuntime:
    """Create a VideoloftRuntime with fake collaborators."""
    camera_list = [CAMERA_1, CAMERA_2] if cameras is None else cameras
    return VideoloftRuntime(
        entry_id=entry_id,
        api=SimpleNamespace(),
        coordinator=coordinator or FakeCoordinator(camera_list),
        lpr=lpr,
        live=live,
        media=media if media is not None else FakeMedia(),
    )


def install_runtime(hass: HomeAssistant, runtime: VideoloftRuntime) -> None:
    """Store a runtime in hass.data[DOMAIN]."""
    hass.data.setdefault(DOMAIN, {})[runtime.entry_id] = runtime


async def call_ws(client: Any, payload: dict[str, Any]) -> dict[str, Any]:
    """Send one command and return the response."""
    await client.send_json_auto_id(payload)
    return await client.receive_json()


def assert_error(response: dict[str, Any], code: str) -> dict[str, Any]:
    """Assert a failed WebSocket response and return its error payload."""
    assert response["type"] == "result"
    assert response["success"] is False
    assert response["error"]["code"] == code
    assert isinstance(response["error"]["message"], str)
    return response["error"]


@pytest.fixture
async def admin_client(hass: HomeAssistant, hass_ws_client: Any) -> Any:
    """Registered admin WebSocket client."""
    await ws_api.async_register_ws_api(hass)
    return await hass_ws_client(hass)


@pytest.fixture
async def readonly_client(
    hass: HomeAssistant,
    hass_ws_client: Any,
    hass_read_only_access_token: str,
    hass_read_only_user: Any,
) -> Any:
    """Registered non-admin WebSocket client."""
    await ws_api.async_register_ws_api(hass)
    return await hass_ws_client(hass, hass_read_only_access_token)


@pytest.fixture
def lpr_store(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    """Patch the W6 LPR storage helpers with an in-memory store."""
    state: dict[str, Any] = {"triggers": [], "saves": 0}

    async def load_store(hass: HomeAssistant, entry_id: str) -> list[dict[str, Any]]:
        return [dict(trigger) for trigger in state["triggers"]]

    async def save_store(
        hass: HomeAssistant, entry_id: str, triggers: list[dict[str, Any]]
    ) -> None:
        state["saves"] += 1
        state["triggers"] = [dict(trigger) for trigger in triggers]

    monkeypatch.setattr(
        ws_api.lpr_module, "async_load_triggers_store", load_store, raising=False
    )
    monkeypatch.setattr(
        ws_api.lpr_module, "async_save_triggers_store", save_store, raising=False
    )
    return state


@pytest.fixture
def fake_events(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    """Patch W6 events functions with configurable mocks."""
    calls: dict[str, Any] = {"events": [], "details": []}

    async def get_events(runtime: VideoloftRuntime, **kwargs: Any) -> dict[str, Any]:
        calls["events"].append({"runtime": runtime, **kwargs})
        return {
            "events": [{"id": "evt-synthetic-1", "camera_uidd": UIDD_1}],
            "truncated": False,
            "supported_labels": ["person", "vehicle"],
        }

    async def get_event_detail(
        runtime: VideoloftRuntime, **kwargs: Any
    ) -> dict[str, Any]:
        calls["details"].append({"runtime": runtime, **kwargs})
        return {
            "event": {"id": "evt-synthetic-1", "camera_uidd": UIDD_1},
            "vehicle_analytics": [{"make": "TestMake", "model": "TestModel"}],
        }

    monkeypatch.setattr(
        ws_api.events_module, "async_get_events", get_events, raising=False
    )
    monkeypatch.setattr(
        ws_api.events_module,
        "async_get_event_detail",
        get_event_detail,
        raising=False,
    )
    return calls


# ---------------------------------------------------------------------------
# Registration and authentication
# ---------------------------------------------------------------------------


async def test_register_ws_api_idempotent_and_unregister_only_ours(
    hass: HomeAssistant,
) -> None:
    """Registration is idempotent; unregister removes only our commands."""
    await ws_api.async_register_ws_api(hass)
    handlers = hass.data[websocket_api.DOMAIN]
    assert set(ws_api.WS_COMMANDS) <= set(handlers)
    assert hass.data[ws_api.DATA_WS_API] == {"registered": True}

    handlers["synthetic/sentinel"] = (lambda *args: None, None)
    await ws_api.async_register_ws_api(hass)
    await ws_api.async_register_ws_api(hass)
    assert set(ws_api.WS_COMMANDS) <= set(handlers)
    assert "synthetic/sentinel" in handlers

    await ws_api.async_unregister_ws_api(hass)
    assert set(handlers) == {"synthetic/sentinel"}
    await ws_api.async_unregister_ws_api(hass)
    assert set(handlers) == {"synthetic/sentinel"}
    assert ws_api.DATA_WS_API not in hass.data


@pytest.mark.parametrize("handler", ws_api._COMMAND_HANDLERS)
async def test_every_handler_rejects_missing_or_inactive_user(
    hass: HomeAssistant, handler: Any
) -> None:
    """Every command rejects a missing or inactive connection user."""
    original = inspect.unwrap(handler)
    for user in (None, SimpleNamespace(id="user-1", is_active=False, is_admin=True)):
        errors: list[tuple[Any, ...]] = []
        connection = SimpleNamespace(
            user=user,
            send_error=lambda *args: errors.append(args),
            send_result=lambda *args: errors.append(("unexpected", *args)),
        )
        await original(
            hass, connection, {"id": 11, "type": ws_api.WS_COMMANDS[0]}
        )
        assert errors == [(11, "unauthorized", "Unauthorized")]


async def test_ws_auth_and_non_admin_admin_rejection(
    hass: HomeAssistant,
    readonly_client: Any,
    hass_read_only_user: Any,
) -> None:
    """Read-only users can read state but admin commands are rejected."""
    runtime = make_runtime()
    install_runtime(hass, runtime)

    response = await call_ws(readonly_client, {"type": ws_api.WS_GET_STATE})
    assert response["success"] is True
    assert response["result"]["user"] == {"is_admin": False}
    assert response["result"]["cameras"][0]["thumbnail_url"].startswith(
        "/api/videoloft/media/"
    )
    assert runtime.media.calls[0]["user_id"] == hass_read_only_user.id

    for payload in (
        {
            "type": ws_api.WS_LPR_ADD_TRIGGER,
            "uidd": UIDD_1,
            "license_plate": "TEST-123",
        },
        {"type": ws_api.WS_LPR_DELETE_TRIGGER, "index": 0},
        {"type": ws_api.WS_LPR_SET_TRIGGER_ENABLED, "index": 0, "enabled": True},
        {"type": ws_api.WS_GET_DIAGNOSTICS},
    ):
        error = assert_error(
            await call_ws(readonly_client, payload), "unauthorized"
        )
        assert "TEST-123" not in error["message"]


# ---------------------------------------------------------------------------
# Entry resolution / missing runtime
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "payload",
    [
        {"type": ws_api.WS_GET_STATE},
        {"type": ws_api.WS_REFRESH},
        {
            "type": ws_api.WS_MEDIA_TOKEN,
            "kind": "thumbnail",
            "camera_uidd": UIDD_1,
        },
        {
            "type": ws_api.WS_LIVE_START,
            "camera_uidd": UIDD_1,
            "viewer_id": "viewer-1",
        },
        {
            "type": ws_api.WS_LIVE_HEARTBEAT,
            "camera_uidd": UIDD_1,
            "viewer_id": "viewer-1",
        },
        {
            "type": ws_api.WS_LIVE_STOP,
            "camera_uidd": UIDD_1,
            "viewer_id": "viewer-1",
        },
        {"type": ws_api.WS_GET_EVENTS},
        {
            "type": ws_api.WS_GET_EVENT_DETAIL,
            "camera_uidd": UIDD_1,
            "event_id": "evt-1",
        },
        {"type": ws_api.WS_LPR_LIST_TRIGGERS},
        {
            "type": ws_api.WS_LPR_ADD_TRIGGER,
            "uidd": UIDD_1,
            "license_plate": "TEST-123",
        },
        {"type": ws_api.WS_LPR_DELETE_TRIGGER, "index": 0},
        {
            "type": ws_api.WS_LPR_SET_TRIGGER_ENABLED,
            "index": 0,
            "enabled": True,
        },
        {"type": ws_api.WS_GET_DIAGNOSTICS},
    ],
)
async def test_commands_report_not_configured_without_runtime(
    admin_client: Any, payload: dict[str, Any]
) -> None:
    """All commands return not_configured when no runtime exists."""
    error = assert_error(await call_ws(admin_client, payload), "not_configured")
    assert "TEST-123" not in error["message"]


async def test_explicit_unknown_entry_id_rejected(
    hass: HomeAssistant, admin_client: Any
) -> None:
    """An explicit unknown entry_id does not fall back to the default."""
    install_runtime(hass, make_runtime())
    response = await call_ws(
        admin_client,
        {"type": ws_api.WS_GET_STATE, "entry_id": "missing-entry"},
    )
    assert_error(response, "not_configured")


# ---------------------------------------------------------------------------
# State and refresh
# ---------------------------------------------------------------------------


async def test_get_state_shape_titles_and_camera_view(
    hass: HomeAssistant,
    admin_client: Any,
    hass_admin_user: Any,
) -> None:
    """get_state returns the contracted shape and signed thumbnail URLs."""
    runtime = make_runtime(cameras=[CAMERA_1, CAMERA_2, CAMERA_3])
    install_runtime(hass, runtime)
    # Even if a config entry title contains the account email, never expose it.
    MockConfigEntry(
        domain=DOMAIN,
        entry_id=runtime.entry_id,
        title="synthetic@example.com",
        data={"email": "synthetic@example.com"},
    ).add_to_hass(hass)

    response = await call_ws(admin_client, {"type": ws_api.WS_GET_STATE})
    assert response["success"] is True
    result = response["result"]

    assert result["entry_id"] == runtime.entry_id
    assert result["entries"] == [
        {"entry_id": runtime.entry_id, "title": "Videoloft"}
    ]
    assert result["user"] == {"is_admin": True}
    assert result["capabilities"] == {
        "events": True,
        "playback": True,
        "lpr": True,
        "ai_search": False,
        "webrtc": True,
        "hls": True,
    }
    assert "synthetic@example.com" not in json.dumps(result)

    cameras = {camera["uidd"]: camera for camera in result["cameras"]}
    assert list(cameras) == [UIDD_1, UIDD_2, UIDD_3]
    first = cameras[UIDD_1]
    assert first == {
        "entry_id": runtime.entry_id,
        "uidd": UIDD_1,
        "name": "Test Front Camera",
        "model": "TestCam 100",
        "online": True,
        "status": "online",
        "capabilities": {
            "ptz": True,
            "talkback": False,
            "audio": True,
            "rom": False,
            "analytics": True,
            "cloud_recording": True,
            "mainstream_live": True,
        },
        "resolution": "1080p",
        "tags": ["front", "synthetic"],
        "site_id": None,
        "site_name": None,
        "thumbnail_url": "/api/videoloft/media/token-1/thumbnail",
        "thumbnail_expires_at": 2001,
    }
    second = cameras[UIDD_2]
    assert second["name"] == "Test Back Camera"
    assert second["online"] is False
    assert second["status"] == "offline"
    third = cameras[UIDD_3]
    assert third["online"] is False
    assert third["status"] == "unknown"
    assert third["model"] == "Unknown"
    assert third["resolution"] == "Unknown"
    assert third["tags"] == []

    assert runtime.media.calls[0] == {
        "user_id": hass_admin_user.id,
        "entry_id": runtime.entry_id,
        "kind": "thumbnail",
        "camera_uidd": UIDD_1,
    }


async def test_get_state_multiple_entries_and_selection(
    hass: HomeAssistant, admin_client: Any
) -> None:
    """Multiple entries get numeric titles; entry_id selects one runtime."""
    first = make_runtime("entry-a", [CAMERA_1])
    second = make_runtime("entry-b", [CAMERA_2])
    install_runtime(hass, second)
    install_runtime(hass, first)

    response = await call_ws(admin_client, {"type": ws_api.WS_GET_STATE})
    result = response["result"]
    assert result["entry_id"] == "entry-a"
    assert result["entries"] == [
        {"entry_id": "entry-a", "title": "Videoloft 1"},
        {"entry_id": "entry-b", "title": "Videoloft 2"},
    ]
    assert [camera["uidd"] for camera in result["cameras"]] == [UIDD_1]

    selected = await call_ws(
        admin_client, {"type": ws_api.WS_GET_STATE, "entry_id": "entry-b"}
    )
    assert selected["result"]["entry_id"] == "entry-b"
    assert [camera["uidd"] for camera in selected["result"]["cameras"]] == [UIDD_2]


async def test_refresh_calls_coordinator_and_returns_updated_state(
    hass: HomeAssistant, admin_client: Any
) -> None:
    """refresh awaits coordinator refresh and returns the new state."""
    coordinator = FakeCoordinator([CAMERA_1])
    coordinator.next_cameras = [CAMERA_2]
    runtime = make_runtime(coordinator=coordinator, media=FakeMedia())
    install_runtime(hass, runtime)

    response = await call_ws(admin_client, {"type": ws_api.WS_REFRESH})
    assert response["success"] is True
    assert coordinator.refresh_calls == 1
    cameras = response["result"]["cameras"]
    assert [camera["uidd"] for camera in cameras] == [UIDD_2]


async def test_refresh_falls_back_to_async_refresh(
    hass: HomeAssistant, admin_client: Any
) -> None:
    """refresh accepts coordinators exposing only async_refresh."""
    calls: list[int] = []

    async def async_refresh() -> None:
        calls.append(1)

    coordinator = SimpleNamespace(data=[CAMERA_1], async_refresh=async_refresh)
    runtime = make_runtime(coordinator=coordinator)
    install_runtime(hass, runtime)

    response = await call_ws(admin_client, {"type": ws_api.WS_REFRESH})
    assert response["success"] is True
    assert calls == [1]


# ---------------------------------------------------------------------------
# Media tokens
# ---------------------------------------------------------------------------


async def test_media_token_thumbnail_and_event_thumbnail(
    hass: HomeAssistant, admin_client: Any, hass_admin_user: Any
) -> None:
    """Thumbnail tokens are scoped to the user, entry and camera."""
    runtime = make_runtime()
    install_runtime(hass, runtime)

    response = await call_ws(
        admin_client,
        {
            "type": ws_api.WS_MEDIA_TOKEN,
            "kind": "thumbnail",
            "camera_uidd": UIDD_1,
        },
    )
    assert response["success"] is True
    assert response["result"] == {
        "url": "/api/videoloft/media/token-1/thumbnail",
        "expires_at": 2001,
        "kind": "thumbnail",
    }
    assert runtime.media.calls[-1] == {
        "user_id": hass_admin_user.id,
        "entry_id": runtime.entry_id,
        "kind": "thumbnail",
        "camera_uidd": UIDD_1,
    }

    event_response = await call_ws(
        admin_client,
        {
            "type": ws_api.WS_MEDIA_TOKEN,
            "kind": "event_thumbnail",
            "camera_uidd": UIDD_1,
            "event_id": "evt-synthetic-1",
        },
    )
    assert event_response["success"] is True
    assert event_response["result"] == {
        "url": "/api/videoloft/media/token-2/event-thumb",
        "expires_at": 2002,
        "kind": "event_thumbnail",
    }
    assert runtime.media.calls[-1] == {
        "user_id": hass_admin_user.id,
        "entry_id": runtime.entry_id,
        "kind": "event_thumbnail",
        "camera_uidd": UIDD_1,
        "event_id": "evt-synthetic-1",
    }


async def test_media_token_event_thumbnail_requires_event_id(
    hass: HomeAssistant, admin_client: Any
) -> None:
    """event_thumbnail requires a non-empty event_id without issuing tokens."""
    runtime = make_runtime()
    install_runtime(hass, runtime)
    for payload in (
        {
            "type": ws_api.WS_MEDIA_TOKEN,
            "kind": "event_thumbnail",
            "camera_uidd": UIDD_1,
        },
        {
            "type": ws_api.WS_MEDIA_TOKEN,
            "kind": "event_thumbnail",
            "camera_uidd": UIDD_1,
            "event_id": "   ",
        },
    ):
        assert_error(await call_ws(admin_client, payload), "invalid_request")
    assert runtime.media.calls == []


async def test_media_token_unknown_camera_not_found(
    hass: HomeAssistant, admin_client: Any
) -> None:
    """Unknown camera uidds return not_found."""
    runtime = make_runtime()
    install_runtime(hass, runtime)
    response = await call_ws(
        admin_client,
        {
            "type": ws_api.WS_MEDIA_TOKEN,
            "kind": "thumbnail",
            "camera_uidd": "unknown.camera",
        },
    )
    assert_error(response, "not_found")
    assert runtime.media.calls == []


async def test_media_token_live_requires_active_viewer(
    hass: HomeAssistant, admin_client: Any
) -> None:
    """Live media tokens require a live session and include viewer scope."""
    live = FakeLive()
    session = FakeSession()
    live.add_active(UIDD_1, "viewer-1", session)
    runtime = make_runtime(live=live)
    install_runtime(hass, runtime)

    for kind, path in (("live_hls", "live.m3u8"), ("live_whep", "whep")):
        response = await call_ws(
            admin_client,
            {
                "type": ws_api.WS_MEDIA_TOKEN,
                "kind": kind,
                "camera_uidd": UIDD_1,
                "viewer_id": "viewer-1",
            },
        )
        assert response["success"] is True
        result = response["result"]
        assert result["kind"] == kind
        assert result["url"].endswith(f"/{path}")
        call = runtime.media.calls[-1]
        assert call["kind"] == kind
        assert call["viewer_id"] == "viewer-1"
        assert call["ttl"] == LIVE_MEDIA_TOKEN_TTL_SECONDS
    assert live.heartbeats == [(UIDD_1, "viewer-1"), (UIDD_1, "viewer-1")]

    assert_error(
        await call_ws(
            admin_client,
            {
                "type": ws_api.WS_MEDIA_TOKEN,
                "kind": "live_hls",
                "camera_uidd": UIDD_1,
                "viewer_id": "viewer-gone",
            },
        ),
        "not_active",
    )
    assert_error(
        await call_ws(
            admin_client,
            {
                "type": ws_api.WS_MEDIA_TOKEN,
                "kind": "live_whep",
                "camera_uidd": UIDD_1,
            },
        ),
        "invalid_request",
    )


async def test_media_token_live_without_manager_not_active(
    hass: HomeAssistant, admin_client: Any
) -> None:
    """A missing live manager reports not_active for live tokens."""
    runtime = make_runtime(live=None)
    install_runtime(hass, runtime)
    response = await call_ws(
        admin_client,
        {
            "type": ws_api.WS_MEDIA_TOKEN,
            "kind": "live_hls",
            "camera_uidd": UIDD_1,
            "viewer_id": "viewer-1",
        },
    )
    assert_error(response, "not_active")


async def test_media_token_scoped_to_readonly_user(
    hass: HomeAssistant, readonly_client: Any, hass_read_only_user: Any
) -> None:
    """Media tokens use the connected user's id, not another user's."""
    runtime = make_runtime()
    install_runtime(hass, runtime)
    response = await call_ws(
        readonly_client,
        {
            "type": ws_api.WS_MEDIA_TOKEN,
            "kind": "thumbnail",
            "camera_uidd": UIDD_1,
        },
    )
    assert response["success"] is True
    assert runtime.media.calls[-1]["user_id"] == hass_read_only_user.id


# ---------------------------------------------------------------------------
# Live sessions
# ---------------------------------------------------------------------------


async def test_live_start_returns_proxied_urls_only(
    hass: HomeAssistant, admin_client: Any, hass_admin_user: Any
) -> None:
    """live/start proxies WHEP/HLS URLs and never leaks upstream URLs."""
    session = FakeSession(
        state="active",
        whep_url="https://upstream-synthetic.invalid/stream/whep",
        hls_url="https://upstream-synthetic.invalid/stream/index.m3u8",
        protocol="webrtc",
    )
    live = FakeLive(session)
    runtime = make_runtime(live=live)
    install_runtime(hass, runtime)

    response = await call_ws(
        admin_client,
        {
            "type": ws_api.WS_LIVE_START,
            "camera_uidd": UIDD_1,
            "viewer_id": "viewer-1",
        },
    )
    assert response["success"] is True
    result = response["result"]
    assert result == {
        "entry_id": runtime.entry_id,
        "uidd": UIDD_1,
        "state": "active",
        "viewer_id": "viewer-1",
        "protocol_preference": "webrtc",
        "webrtc_url": "/api/videoloft/media/token-1/whep",
        "hls_url": "/api/videoloft/media/token-2/live.m3u8",
        "quality": "hd",
        "qualities": ["hd"],
        "expires_at": 2001,
        "lease_expires_in": LIVE_IDLE_TIMEOUT,
        "error": None,
    }
    assert "upstream-synthetic.invalid" not in json.dumps(result)
    assert live.starts == [
        {"uidd": UIDD_1, "viewer_id": "viewer-1", "prefer": "webrtc"}
    ]
    assert runtime.media.calls == [
        {
            "user_id": hass_admin_user.id,
            "entry_id": runtime.entry_id,
            "kind": "live_whep",
            "camera_uidd": UIDD_1,
            "viewer_id": "viewer-1",
            "ttl": LIVE_MEDIA_TOKEN_TTL_SECONDS,
        },
        {
            "user_id": hass_admin_user.id,
            "entry_id": runtime.entry_id,
            "kind": "live_hls",
            "camera_uidd": UIDD_1,
            "viewer_id": "viewer-1",
            "ttl": LIVE_MEDIA_TOKEN_TTL_SECONDS,
        },
    ]


async def test_live_start_prefer_hls_and_unavailable_error_states(
    hass: HomeAssistant, admin_client: Any
) -> None:
    """live/start returns honest state when upstream is unavailable/error."""
    hls_only = FakeSession(
        state="active",
        hls_url="https://upstream-synthetic.invalid/stream/index.m3u8",
    )
    live = FakeLive(hls_only)
    runtime = make_runtime(live=live)
    install_runtime(hass, runtime)

    response = await call_ws(
        admin_client,
        {
            "type": ws_api.WS_LIVE_START,
            "camera_uidd": UIDD_1,
            "viewer_id": "viewer-hls",
            "prefer": "hls",
        },
    )
    result = response["result"]
    assert result["protocol_preference"] == "hls"
    assert result["webrtc_url"] is None
    assert result["hls_url"].endswith("/live.m3u8")
    assert result["expires_at"] == 2001
    assert live.starts[-1]["prefer"] == "hls"

    live.next_session = FakeSession(state="unavailable")
    unavailable = await call_ws(
        admin_client,
        {
            "type": ws_api.WS_LIVE_START,
            "camera_uidd": UIDD_2,
            "viewer_id": "viewer-2",
        },
    )
    assert unavailable["success"] is True
    assert unavailable["result"]["state"] == "unavailable"
    assert unavailable["result"]["webrtc_url"] is None
    assert unavailable["result"]["hls_url"] is None
    assert unavailable["result"]["expires_at"] is None
    assert unavailable["result"]["error"] is None

    live.next_session = FakeSession(
        state="error", last_error="Camera is offline"
    )
    errored = await call_ws(
        admin_client,
        {
            "type": ws_api.WS_LIVE_START,
            "camera_uidd": UIDD_2,
            "viewer_id": "viewer-3",
        },
    )
    assert errored["success"] is True
    assert errored["result"]["state"] == "error"
    assert errored["result"]["error"] == "Camera is offline"
    assert errored["result"]["webrtc_url"] is None


async def test_live_start_validation_errors(
    hass: HomeAssistant, admin_client: Any
) -> None:
    """live/start rejects unknown cameras and blank viewer ids."""
    live = FakeLive()
    runtime = make_runtime(live=live)
    install_runtime(hass, runtime)

    assert_error(
        await call_ws(
            admin_client,
            {
                "type": ws_api.WS_LIVE_START,
                "camera_uidd": "unknown.camera",
                "viewer_id": "viewer-1",
            },
        ),
        "not_found",
    )
    assert_error(
        await call_ws(
            admin_client,
            {
                "type": ws_api.WS_LIVE_START,
                "camera_uidd": UIDD_1,
                "viewer_id": "   ",
            },
        ),
        "invalid_request",
    )


async def test_live_heartbeat_and_stop(
    hass: HomeAssistant, admin_client: Any
) -> None:
    """Heartbeat reports lease state; stop calls async_stop."""
    live = FakeLive()
    session = FakeSession(state="active")
    live.add_active(UIDD_1, "viewer-1", session)
    runtime = make_runtime(live=live)
    install_runtime(hass, runtime)

    heartbeat = await call_ws(
        admin_client,
        {
            "type": ws_api.WS_LIVE_HEARTBEAT,
            "camera_uidd": UIDD_1,
            "viewer_id": "viewer-1",
        },
    )
    assert heartbeat["result"] == {
        "ok": True,
        "state": "active",
        "lease_expires_in": LIVE_IDLE_TIMEOUT,
    }
    assert live.heartbeats == [(UIDD_1, "viewer-1")]

    gone = await call_ws(
        admin_client,
        {
            "type": ws_api.WS_LIVE_HEARTBEAT,
            "camera_uidd": UIDD_2,
            "viewer_id": "viewer-gone",
        },
    )
    assert gone["result"] == {
        "ok": False,
        "state": None,
        "lease_expires_in": 0,
    }

    stop = await call_ws(
        admin_client,
        {
            "type": ws_api.WS_LIVE_STOP,
            "camera_uidd": UIDD_1,
            "viewer_id": "viewer-1",
        },
    )
    assert stop["result"] == {"ok": True}
    assert live.stops == [(UIDD_1, "viewer-1")]


async def test_live_heartbeat_and_stop_without_manager(
    hass: HomeAssistant, admin_client: Any
) -> None:
    """Missing live manager is reported honestly without raising."""
    runtime = make_runtime(live=None)
    install_runtime(hass, runtime)
    heartbeat = await call_ws(
        admin_client,
        {
            "type": ws_api.WS_LIVE_HEARTBEAT,
            "camera_uidd": UIDD_1,
            "viewer_id": "viewer-1",
        },
    )
    assert heartbeat["result"] == {
        "ok": False,
        "state": None,
        "lease_expires_in": 0,
    }
    stop = await call_ws(
        admin_client,
        {
            "type": ws_api.WS_LIVE_STOP,
            "camera_uidd": UIDD_1,
            "viewer_id": "viewer-1",
        },
    )
    assert stop["result"] == {"ok": True}


# ---------------------------------------------------------------------------
# Events
# ---------------------------------------------------------------------------


async def test_get_events_delegates_and_caps_params(
    hass: HomeAssistant,
    admin_client: Any,
    fake_events: dict[str, Any],
    hass_admin_user: Any,
) -> None:
    """get_events passes filters and user_id to W6 events helper."""
    runtime = make_runtime()
    install_runtime(hass, runtime)

    response = await call_ws(
        admin_client,
        {
            "type": ws_api.WS_GET_EVENTS,
            "camera_uidds": [UIDD_1],
            "start_ms": 1700000000000,
            "end_ms": 1700003600000,
            "limit": 10,
            "labels": ["person", "vehicle"],
        },
    )
    assert response["success"] is True
    assert response["result"] == {
        "events": [{"id": "evt-synthetic-1", "camera_uidd": UIDD_1}],
        "truncated": False,
        "supported_labels": ["person", "vehicle"],
    }
    assert fake_events["events"][-1] == {
        "runtime": runtime,
        "camera_uidds": [UIDD_1],
        "start_ms": 1700000000000,
        "end_ms": 1700003600000,
        "limit": 10,
        "labels": ["person", "vehicle"],
        "user_id": hass_admin_user.id,
    }

    defaults = await call_ws(admin_client, {"type": ws_api.WS_GET_EVENTS})
    assert defaults["success"] is True
    assert fake_events["events"][-1] == {
        "runtime": runtime,
        "camera_uidds": None,
        "start_ms": None,
        "end_ms": None,
        "limit": EVENT_DEFAULT_LIMIT,
        "labels": None,
        "user_id": hass_admin_user.id,
    }


async def test_get_events_rejects_unknown_camera_and_bad_range(
    hass: HomeAssistant,
    admin_client: Any,
    fake_events: dict[str, Any],
) -> None:
    """get_events validates camera subset and range before delegating."""
    install_runtime(hass, make_runtime())
    assert_error(
        await call_ws(
            admin_client,
            {
                "type": ws_api.WS_GET_EVENTS,
                "camera_uidds": [UIDD_1, "unknown.camera"],
            },
        ),
        "not_found",
    )
    assert_error(
        await call_ws(
            admin_client,
            {
                "type": ws_api.WS_GET_EVENTS,
                "start_ms": 2,
                "end_ms": 1,
            },
        ),
        "invalid_request",
    )
    assert fake_events["events"] == []


async def test_get_event_detail_delegates(
    hass: HomeAssistant,
    admin_client: Any,
    fake_events: dict[str, Any],
    hass_admin_user: Any,
) -> None:
    """get_event_detail delegates with camera, event and user id."""
    runtime = make_runtime()
    install_runtime(hass, runtime)
    response = await call_ws(
        admin_client,
        {
            "type": ws_api.WS_GET_EVENT_DETAIL,
            "camera_uidd": UIDD_1,
            "event_id": "evt-synthetic-1",
        },
    )
    assert response["success"] is True
    assert response["result"]["event"]["id"] == "evt-synthetic-1"
    assert fake_events["details"][-1] == {
        "runtime": runtime,
        "camera_uidd": UIDD_1,
        "event_id": "evt-synthetic-1",
        "user_id": hass_admin_user.id,
        "include_smart_markers": True,
    }

    assert_error(
        await call_ws(
            admin_client,
            {
                "type": ws_api.WS_GET_EVENT_DETAIL,
                "camera_uidd": UIDD_1,
                "event_id": "   ",
            },
        ),
        "invalid_request",
    )


# ---------------------------------------------------------------------------
# LPR triggers
# ---------------------------------------------------------------------------


async def test_list_triggers_store_path_and_readonly_editable_flag(
    hass: HomeAssistant,
    admin_client: Any,
    lpr_store: dict[str, Any],
) -> None:
    """list_triggers returns triggers, camera names and admin editable flag."""
    trigger = {
        "uidd": UIDD_1,
        "license_plate": "test-123",
        "make": "",
        "model": "",
        "color": "",
        "enabled": True,
    }
    lpr_store["triggers"] = [trigger]
    runtime = make_runtime(lpr=FakeLPR())
    install_runtime(hass, runtime)

    response = await call_ws(
        admin_client, {"type": ws_api.WS_LPR_LIST_TRIGGERS}
    )
    assert response["success"] is True
    assert response["result"] == {
        "triggers": [trigger],
        "cameras": [
            {"uidd": UIDD_1, "name": "Test Front Camera"},
            {"uidd": UIDD_2, "name": "Test Back Camera"},
        ],
        "editable": True,
    }


async def test_list_triggers_coordinator_fallback(
    hass: HomeAssistant,
    readonly_client: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """list_triggers falls back to runtime.lpr when store helpers are absent."""
    monkeypatch.delattr(
        ws_api.lpr_module, "async_load_triggers_store", raising=False
    )
    monkeypatch.delattr(
        ws_api.lpr_module, "async_save_triggers_store", raising=False
    )
    trigger = {"uidd": UIDD_2, "license_plate": "test-456", "enabled": False}
    runtime = make_runtime(lpr=FakeLPR([trigger]))
    install_runtime(hass, runtime)

    response = await call_ws(
        readonly_client, {"type": ws_api.WS_LPR_LIST_TRIGGERS}
    )
    assert response["success"] is True
    assert response["result"]["triggers"] == [trigger]
    assert response["result"]["editable"] is False


async def test_add_trigger_normalises_and_never_logs_plate(
    hass: HomeAssistant,
    admin_client: Any,
    lpr_store: dict[str, Any],
    caplog: pytest.LogCaptureFixture,
) -> None:
    """add_trigger trims/lowercases fields, saves and logs no plate."""
    caplog.set_level(logging.DEBUG)
    lpr = FakeLPR()
    runtime = make_runtime(lpr=lpr)
    install_runtime(hass, runtime)

    response = await call_ws(
        admin_client,
        {
            "type": ws_api.WS_LPR_ADD_TRIGGER,
            "uidd": UIDD_1,
            "license_plate": "  TEST-123 ",
            "make": " TestMake ",
            "model": "TestModel ",
            "color": " White ",
        },
    )
    assert response["success"] is True
    expected = {
        "uidd": UIDD_1,
        "license_plate": "test-123",
        "make": "testmake",
        "model": "testmodel",
        "color": "white",
        "enabled": True,
    }
    assert response["result"] == {"triggers": [expected]}
    assert lpr_store["triggers"] == [expected]
    assert lpr_store["saves"] == 1
    assert lpr.reload_calls == 1
    assert "test-123" not in caplog.text.lower()
    assert "testmake" not in caplog.text.lower()


async def test_add_trigger_validation_errors(
    hass: HomeAssistant,
    admin_client: Any,
    lpr_store: dict[str, Any],
) -> None:
    """add_trigger validates camera and non-empty fields."""
    runtime = make_runtime(lpr=FakeLPR())
    install_runtime(hass, runtime)

    assert_error(
        await call_ws(
            admin_client,
            {
                "type": ws_api.WS_LPR_ADD_TRIGGER,
                "uidd": "unknown.camera",
                "license_plate": "TEST-123",
            },
        ),
        "not_found",
    )
    assert_error(
        await call_ws(
            admin_client,
            {
                "type": ws_api.WS_LPR_ADD_TRIGGER,
                "uidd": UIDD_1,
                "license_plate": "   ",
                "make": "",
            },
        ),
        "invalid_request",
    )
    assert_error(
        await call_ws(
            admin_client,
            {"type": ws_api.WS_LPR_ADD_TRIGGER, "uidd": "  "},
        ),
        "invalid_request",
    )
    assert lpr_store["saves"] == 0


async def test_delete_and_set_enabled_triggers(
    hass: HomeAssistant,
    admin_client: Any,
    lpr_store: dict[str, Any],
) -> None:
    """delete_trigger and set_trigger_enabled validate index and persist."""
    first = {"uidd": UIDD_1, "license_plate": "test-123", "enabled": True}
    second = {"uidd": UIDD_2, "license_plate": "test-456", "enabled": True}
    lpr_store["triggers"] = [first, second]
    lpr = FakeLPR([first, second])
    runtime = make_runtime(lpr=lpr)
    install_runtime(hass, runtime)

    disabled = await call_ws(
        admin_client,
        {
            "type": ws_api.WS_LPR_SET_TRIGGER_ENABLED,
            "index": 1,
            "enabled": False,
        },
    )
    assert disabled["result"]["triggers"][1]["enabled"] is False
    assert lpr_store["triggers"][1]["enabled"] is False

    for index in (5, -1):
        assert_error(
            await call_ws(
                admin_client,
                {
                    "type": ws_api.WS_LPR_SET_TRIGGER_ENABLED,
                    "index": index,
                    "enabled": True,
                },
            ),
            "invalid_request",
        )
        assert_error(
            await call_ws(
                admin_client,
                {"type": ws_api.WS_LPR_DELETE_TRIGGER, "index": index},
            ),
            "invalid_request",
        )

    deleted = await call_ws(
        admin_client,
        {"type": ws_api.WS_LPR_DELETE_TRIGGER, "index": 0},
    )
    assert deleted["result"]["triggers"] == [
        {**second, "enabled": False}
    ]
    assert lpr_store["triggers"] == [{**second, "enabled": False}]
    assert lpr.reload_calls == 2


# ---------------------------------------------------------------------------
# Diagnostics and safe errors
# ---------------------------------------------------------------------------


async def test_get_diagnostics_is_safe_and_does_not_start_live(
    hass: HomeAssistant, admin_client: Any
) -> None:
    """Diagnostics expose no hosts/tokens and never start live sessions."""
    live = FakeLive()
    live.add_active(
        UIDD_1,
        "viewer-1",
        FakeSession(
            state="active",
            viewers=2,
            whep_url="https://upstream-synthetic.invalid/stream/whep",
        ),
    )
    live.sessions[UIDD_2] = FakeSession(
        state="error", viewers=0, last_error="Upstream unavailable"
    )
    runtime = make_runtime(cameras=[CAMERA_1, CAMERA_2, CAMERA_3], live=live)
    install_runtime(hass, runtime)

    response = await call_ws(admin_client, {"type": ws_api.WS_GET_DIAGNOSTICS})
    assert response["success"] is True
    result = response["result"]
    assert set(result) == {"entry_id", "camera_count", "cameras"}
    assert result["entry_id"] == runtime.entry_id
    assert result["camera_count"] == 3
    cameras = {camera["uidd"]: camera for camera in result["cameras"]}
    assert cameras[UIDD_1] == {
        "uidd": UIDD_1,
        "name": "Test Front Camera",
        "online": True,
        "logger_configured": True,
        "live_viewers": 2,
        "live_state": "active",
        "live_error": None,
    }
    assert cameras[UIDD_2]["online"] is False
    assert cameras[UIDD_2]["live_viewers"] == 0
    assert cameras[UIDD_2]["live_state"] == "error"
    assert cameras[UIDD_2]["live_error"] == "Upstream unavailable"
    assert cameras[UIDD_3] == {
        "uidd": UIDD_3,
        "name": "No Status Camera",
        "online": False,
        "logger_configured": False,
        "live_viewers": 0,
        "live_state": None,
        "live_error": None,
    }
    serialized = json.dumps(result)
    assert "logger-synthetic.invalid" not in serialized
    assert "upstream-synthetic.invalid" not in serialized
    assert "token" not in serialized.lower()
    assert live.starts == []
    assert live.heartbeats == []
    assert live.stops == []


async def test_get_diagnostics_without_live_manager(
    hass: HomeAssistant, admin_client: Any
) -> None:
    """Diagnostics handle a missing live manager safely."""
    runtime = make_runtime(cameras=[CAMERA_1], live=None)
    install_runtime(hass, runtime)
    response = await call_ws(admin_client, {"type": ws_api.WS_GET_DIAGNOSTICS})
    assert response["success"] is True
    camera = response["result"]["cameras"][0]
    assert camera["live_viewers"] == 0
    assert camera["live_state"] is None
    assert camera["live_error"] is None


async def test_unexpected_error_is_safe_and_not_logged_with_secrets(
    hass: HomeAssistant,
    admin_client: Any,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Unexpected errors return unknown_error and never log raw secrets."""
    caplog.set_level(logging.DEBUG)
    install_runtime(hass, make_runtime())

    async def explode(runtime: VideoloftRuntime, **kwargs: Any) -> dict[str, Any]:
        raise RuntimeError(
            "https://secret-synthetic.invalid/?token=abc TEST-123"
        )

    monkeypatch.setattr(
        ws_api.events_module, "async_get_events", explode, raising=False
    )
    response = await call_ws(admin_client, {"type": ws_api.WS_GET_EVENTS})
    error = assert_error(response, "unknown_error")
    assert error["message"] == "Unexpected error"
    combined = error["message"] + caplog.text
    assert "secret-synthetic.invalid" not in combined
    assert "token=abc" not in combined
    assert "TEST-123" not in combined
    assert "videoloft/get_events" in caplog.text


async def test_lpr_save_failure_does_not_leak_plate(
    hass: HomeAssistant,
    admin_client: Any,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """A failing LPR store returns unknown_error without logging the plate."""
    caplog.set_level(logging.DEBUG)
    runtime = make_runtime(lpr=FakeLPR())
    install_runtime(hass, runtime)

    async def load_store(hass: HomeAssistant, entry_id: str) -> list[dict[str, Any]]:
        return []

    async def save_store(
        hass: HomeAssistant, entry_id: str, triggers: list[dict[str, Any]]
    ) -> None:
        raise RuntimeError(f"failed saving {triggers!r}")

    monkeypatch.setattr(
        ws_api.lpr_module, "async_load_triggers_store", load_store, raising=False
    )
    monkeypatch.setattr(
        ws_api.lpr_module, "async_save_triggers_store", save_store, raising=False
    )
    response = await call_ws(
        admin_client,
        {
            "type": ws_api.WS_LPR_ADD_TRIGGER,
            "uidd": UIDD_1,
            "license_plate": "TEST-123",
        },
    )
    error = assert_error(response, "unknown_error")
    assert error["message"] == "Unexpected error"
    assert "TEST-123" not in (error["message"] + caplog.text)


# ---------------------------------------------------------------------------
# Schema validation
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "payload",
    [
        {"type": ws_api.WS_GET_STATE, "entry_id": 123},
        {"type": ws_api.WS_GET_EVENTS, "limit": 0},
        {"type": ws_api.WS_GET_EVENTS, "limit": 201},
        {"type": ws_api.WS_GET_EVENTS, "limit": "10"},
        {"type": ws_api.WS_GET_EVENTS, "labels": "person"},
        {"type": ws_api.WS_GET_EVENTS, "start_ms": "1700000000000"},
        {
            "type": ws_api.WS_MEDIA_TOKEN,
            "kind": "bogus",
            "camera_uidd": UIDD_1,
        },
        {
            "type": ws_api.WS_MEDIA_TOKEN,
            "kind": "thumbnail",
        },
        {
            "type": ws_api.WS_LIVE_START,
            "camera_uidd": UIDD_1,
            "viewer_id": "viewer-1",
            "prefer": "rtsp",
        },
        {
            "type": ws_api.WS_LIVE_HEARTBEAT,
            "camera_uidd": UIDD_1,
        },
        {
            "type": ws_api.WS_LPR_SET_TRIGGER_ENABLED,
            "index": 0,
            "enabled": "yes",
        },
        {"type": ws_api.WS_LPR_ADD_TRIGGER, "license_plate": "TEST-123"},
        {
            "type": ws_api.WS_GET_EVENT_DETAIL,
            "camera_uidd": UIDD_1,
        },
        {
            "type": ws_api.WS_MEDIA_TOKEN,
            "kind": "thumbnail",
            "camera_uidd": UIDD_1,
            "prefer": "rtsp",
        },
    ],
)
async def test_schema_validation_rejects_invalid_inputs(
    hass: HomeAssistant, admin_client: Any, payload: dict[str, Any]
) -> None:
    """Invalid WebSocket payloads are rejected by HA schema validation."""
    install_runtime(hass, make_runtime())
    response = await call_ws(admin_client, payload)
    assert_error(response, "invalid_format")


async def test_get_dashboard_reports_real_cached_camera_counts(
    hass: HomeAssistant, admin_client: Any
) -> None:
    """Dashboard data is derived from real cached camera fields, no fakes."""
    import time

    live = FakeLive()
    live.add_active(UIDD_1, "viewer-x", FakeSession(viewers=1, state="active"))
    camera_lpr = {**CAMERA_1, "analyticsScheme": '["lpr","smart"]'}
    runtime = make_runtime(
        cameras=[camera_lpr, CAMERA_2, CAMERA_3], live=live
    )
    runtime.extra["_started_at"] = time.monotonic() - 125
    install_runtime(hass, runtime)
    response = await call_ws(admin_client, {"type": ws_api.WS_GET_DASHBOARD})
    assert response["success"] is True
    data = response["result"]
    assert data["entry_id"] == runtime.entry_id
    assert data["camera_count"] == 3
    assert data["online_count"] == 1
    assert data["offline_count"] == 2
    assert data["live_count"] == 1
    assert data["recording_count"] == 1
    assert data["analytics_count"] == 1
    assert data["lpr_count"] == 1
    assert data["active_live_streams"] == 1
    assert data["integration_uptime_seconds"] >= 120
    cameras = {c["uidd"]: c for c in data["cameras"]}
    assert cameras[UIDD_1]["live_state"] == "active"
    assert cameras[UIDD_1]["live_viewers"] == 1
    assert cameras[UIDD_1]["cloud_recording"] is True
    assert cameras[UIDD_2]["online"] is False


async def test_dashboard_restricted_user_only_gets_readable_camera_scope(
    hass: HomeAssistant, readonly_client: Any,
) -> None:
    from homeassistant.helpers import entity_registry as er
    runtime = make_runtime(cameras=[CAMERA_1, CAMERA_2])
    install_runtime(hass, runtime)
    registry = er.async_get(hass)
    registry.async_get_or_create("camera", DOMAIN, f"videoloft_camera_{UIDD_1}")
    response = await call_ws(readonly_client, {"type": ws_api.WS_GET_DASHBOARD})
    assert response["success"] is True
    data = response["result"]
    assert data["camera_count"] == 1
    assert [camera["uidd"] for camera in data["cameras"]] == [UIDD_1]
    assert data["cameras"][0]["site_id"] is None
    assert data["cameras"][0]["site_name"] is None


async def test_verified_sites_are_visible_only_for_readable_cameras(
    hass: HomeAssistant, admin_client: Any, readonly_client: Any,
) -> None:
    from homeassistant.helpers import entity_registry as er
    runtime = make_runtime(cameras=[
        {**CAMERA_1, "_videoloft_site_id": "1", "_videoloft_site_name": "Same Name", "cloudAdapterId": "private-adapter-a"},
        {**CAMERA_2, "_videoloft_site_id": "2", "_videoloft_site_name": "Same Name", "cloudAdapterId": "private-adapter-b"},
        CAMERA_3,
    ])
    install_runtime(hass, runtime)
    registry = er.async_get(hass)
    registry.async_get_or_create("camera", DOMAIN, f"videoloft_camera_{UIDD_1}")
    admin = (await call_ws(admin_client, {"type": ws_api.WS_GET_STATE}))["result"]
    assert [(c["site_id"], c["site_name"]) for c in admin["cameras"]] == [
        ("1", "Same Name"), ("2", "Same Name"), (None, None),
    ]
    assert "private-adapter" not in json.dumps(admin)
    readonly = (await call_ws(readonly_client, {"type": ws_api.WS_GET_STATE}))["result"]
    assert [(c["site_id"], c["site_name"]) for c in readonly["cameras"]] == [
        ("1", "Same Name"), (None, None), (None, None),
    ]
    dashboard = (await call_ws(readonly_client, {"type": ws_api.WS_GET_DASHBOARD}))["result"]
    assert [(c["site_id"], c["site_name"]) for c in dashboard["cameras"]] == [("1", "Same Name")]
    assert "private-adapter" not in json.dumps(dashboard)
