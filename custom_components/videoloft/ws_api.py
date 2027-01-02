"""Authenticated Home Assistant WebSocket API for Videoloft.

All panel data flows through Home Assistant's authenticated WebSocket API.
Upstream URLs, credentials and tokens never leave the integration: results
only contain short-lived, scoped media URLs proxied by the signed media views.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from functools import wraps
import inspect
import logging
import time
from typing import Any

from homeassistant.components import websocket_api
from homeassistant.core import HomeAssistant
from homeassistant.auth.permissions.const import POLICY_READ
from homeassistant.helpers import entity_registry as er
import voluptuous as vol

from . import events as events_module
from . import lpr as lpr_module
from .api import valid_event_id
from .dashboard_analytics import async_dashboard_analytics
from .const import (
    DOMAIN,
    EVENT_DEFAULT_LIMIT,
    EVENT_MAX_LIMIT,
    LIVE_IDLE_TIMEOUT,
    LIVE_MEDIA_TOKEN_TTL_SECONDS,
    WS_GET_DASHBOARD,
    WS_GET_DIAGNOSTICS,
    WS_GET_EVENT_DETAIL,
    WS_GET_EVENTS,
    WS_GET_STATE,
    WS_LIVE_HEARTBEAT,
    WS_LIVE_START,
    WS_LIVE_STOP,
    WS_LPR_ADD_TRIGGER,
    WS_LPR_DELETE_TRIGGER,
    WS_LPR_LIST_TRIGGERS,
    WS_LPR_SET_TRIGGER_ENABLED,
    WS_MEDIA_TOKEN,
    WS_REFRESH,
)
from .runtime import (
    VideoloftRuntime,
    camera_uidd,
    get_camera,
    get_cameras,
    get_default_runtime,
    get_runtime,
    iter_runtimes,
)

_LOGGER = logging.getLogger(__name__)

# Registration state lives under its own hass.data key so it can never be
# mistaken for a runtime entry in hass.data[DOMAIN].
DATA_WS_API = f"{DOMAIN}_ws_api"

ERR_UNAUTHORIZED = "unauthorized"
ERR_NOT_CONFIGURED = "not_configured"
ERR_NOT_FOUND = "not_found"
ERR_NOT_ACTIVE = "not_active"
ERR_INVALID_REQUEST = "invalid_request"
ERR_UNKNOWN_ERROR = "unknown_error"

_MEDIA_PREFIX = "/api/videoloft/media"
_MEDIA_PATHS: dict[str, str] = {
    "thumbnail": "thumbnail",
    "event_thumbnail": "event-thumb",
    "live_hls": "live.m3u8",
    "live_whep": "whep",
}
_LIVE_KINDS = frozenset({"live_hls", "live_whep"})
_MEDIA_KINDS = ["thumbnail", "event_thumbnail", "live_hls", "live_whep"]
_PREFERENCES = ["webrtc", "hls"]

CAPABILITIES: dict[str, bool] = {
    "events": True,
    "playback": True,
    "lpr": True,
    "ai_search": False,
    "webrtc": True,
    "hls": True,
}

_CAPABILITY_FIELDS: dict[str, str] = {
    "ptz": "ptzEnabled",
    "talkback": "talkbackEnabled",
    "audio": "audioEnabled",
    "rom": "romEnabled",
    "analytics": "analyticsEnabled",
    "cloud_recording": "cloudRecordingEnabled",
    "mainstream_live": "mainstreamLive",
}

WS_COMMANDS: tuple[str, ...] = (
    WS_GET_STATE,
    WS_REFRESH,
    WS_MEDIA_TOKEN,
    WS_LIVE_START,
    WS_LIVE_HEARTBEAT,
    WS_LIVE_STOP,
    WS_GET_EVENTS,
    WS_GET_EVENT_DETAIL,
    WS_LPR_LIST_TRIGGERS,
    WS_LPR_ADD_TRIGGER,
    WS_LPR_DELETE_TRIGGER,
    WS_LPR_SET_TRIGGER_ENABLED,
    WS_GET_DIAGNOSTICS,
    WS_GET_DASHBOARD,
)


# ---------------------------------------------------------------------------
# Schema helpers
# ---------------------------------------------------------------------------

def _strict_int(value: Any) -> int:
    """Validate an integer without accepting bool (a subclass of int)."""
    if isinstance(value, bool) or not isinstance(value, int):
        raise vol.Invalid("Expected an integer")
    return value


_ENTRY_ID = {vol.Optional("entry_id"): vol.Any(None, str)}
_CAMERA_UIDD = {vol.Required("camera_uidd"): str}
_VIEWER_ID = {vol.Required("viewer_id"): str}

_SCHEMA_GET_STATE = {
    vol.Required("type"): WS_GET_STATE,
    **_ENTRY_ID,
}
_SCHEMA_REFRESH = {
    vol.Required("type"): WS_REFRESH,
    **_ENTRY_ID,
}
_SCHEMA_MEDIA_TOKEN = {
    vol.Required("type"): WS_MEDIA_TOKEN,
    **_ENTRY_ID,
    **_CAMERA_UIDD,
    vol.Required("kind"): vol.In(_MEDIA_KINDS),
    vol.Optional("event_id"): str,
    vol.Optional("viewer_id"): str,
    vol.Optional("prefer"): vol.In(_PREFERENCES),
    vol.Optional("quality"): vol.In(["hd", "sd"]),
}
_SCHEMA_LIVE_START = {
    vol.Required("type"): WS_LIVE_START,
    **_ENTRY_ID,
    **_CAMERA_UIDD,
    **_VIEWER_ID,
    vol.Optional("prefer"): vol.In(_PREFERENCES),
    vol.Optional("quality"): vol.In(["hd", "sd"]),
}
_SCHEMA_LIVE_HEARTBEAT = {
    vol.Required("type"): WS_LIVE_HEARTBEAT,
    **_ENTRY_ID,
    **_CAMERA_UIDD,
    **_VIEWER_ID,
}
_SCHEMA_LIVE_STOP = {
    vol.Required("type"): WS_LIVE_STOP,
    **_ENTRY_ID,
    **_CAMERA_UIDD,
    **_VIEWER_ID,
}
_SCHEMA_GET_EVENTS = {
    vol.Required("type"): WS_GET_EVENTS,
    **_ENTRY_ID,
    vol.Optional("camera_uidds"): vol.Any(None, [str]),
    vol.Optional("start_ms"): vol.All(_strict_int, vol.Range(min=0)),
    vol.Optional("end_ms"): vol.All(_strict_int, vol.Range(min=0)),
    vol.Optional("limit"): vol.All(
        _strict_int, vol.Range(min=1, max=EVENT_MAX_LIMIT)
    ),
    vol.Optional("labels"): [str],
}
_SCHEMA_GET_EVENT_DETAIL = {
    vol.Required("type"): WS_GET_EVENT_DETAIL,
    **_ENTRY_ID,
    **_CAMERA_UIDD,
    vol.Required("event_id"): str,
}
_SCHEMA_LPR_LIST_TRIGGERS = {
    vol.Required("type"): WS_LPR_LIST_TRIGGERS,
    **_ENTRY_ID,
}
_SCHEMA_LPR_ADD_TRIGGER = {
    vol.Required("type"): WS_LPR_ADD_TRIGGER,
    **_ENTRY_ID,
    vol.Required("uidd"): str,
    vol.Optional("license_plate"): str,
    vol.Optional("make"): str,
    vol.Optional("model"): str,
    vol.Optional("color"): str,
}
_SCHEMA_LPR_DELETE_TRIGGER = {
    vol.Required("type"): WS_LPR_DELETE_TRIGGER,
    **_ENTRY_ID,
    vol.Required("index"): _strict_int,
}
_SCHEMA_LPR_SET_TRIGGER_ENABLED = {
    vol.Required("type"): WS_LPR_SET_TRIGGER_ENABLED,
    **_ENTRY_ID,
    vol.Required("index"): _strict_int,
    vol.Required("enabled"): bool,
}
_SCHEMA_GET_DIAGNOSTICS = {
    vol.Required("type"): WS_GET_DIAGNOSTICS,
    **_ENTRY_ID,
}
_SCHEMA_GET_DASHBOARD = {
    vol.Required("type"): WS_GET_DASHBOARD,
    **_ENTRY_ID,
}


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _safe_errors(
    command: str,
) -> Callable[[Callable[..., Awaitable[None]]], Callable[..., Awaitable[None]]]:
    """Convert unexpected handler failures into a safe WebSocket error.

    Log only the command name and exception class: never request parameters,
    raw bodies, license plates, tokens or upstream URLs.
    """

    def decorator(
        func: Callable[..., Awaitable[None]],
    ) -> Callable[..., Awaitable[None]]:
        @wraps(func)
        async def wrapper(
            hass: HomeAssistant, connection: Any, msg: dict[str, Any]
        ) -> None:
            try:
                await func(hass, connection, msg)
            except Exception as err:  # noqa: BLE001
                _LOGGER.error(
                    "Videoloft WebSocket command %s failed (%s)",
                    command,
                    type(err).__name__,
                )
                connection.send_error(
                    msg["id"], ERR_UNKNOWN_ERROR, "Unexpected error"
                )

        return wrapper

    return decorator


def _send_error(
    connection: Any, msg: dict[str, Any], code: str, message: str
) -> None:
    """Send a safe WebSocket error response."""
    connection.send_error(msg["id"], code, message)


async def _await_if_needed(value: Any) -> Any:
    """Await a coroutine result, tolerating sync test doubles."""
    if inspect.isawaitable(value):
        return await value
    return value


def _first_async_callable(obj: Any, names: tuple[str, ...]) -> Callable[..., Any] | None:
    """Return the first async callable among candidate attribute names."""
    fallback: Callable[..., Any] | None = None
    for name in names:
        candidate = getattr(obj, name, None)
        if not callable(candidate):
            continue
        if inspect.iscoroutinefunction(candidate):
            return candidate
        if fallback is None:
            fallback = candidate
    return fallback


def _require_user(connection: Any, msg: dict[str, Any]) -> Any | None:
    """Return the active authenticated user, or reject the request."""
    user = getattr(connection, "user", None)
    if user is None or not getattr(user, "is_active", False):
        _send_error(connection, msg, ERR_UNAUTHORIZED, "Unauthorized")
        return None
    return user


def _resolve_runtime(
    hass: HomeAssistant, connection: Any, msg: dict[str, Any]
) -> VideoloftRuntime | None:
    """Resolve the selected runtime or send ``not_configured``."""
    entry_id = msg.get("entry_id")
    if isinstance(entry_id, str) and entry_id:
        runtime = get_runtime(hass, entry_id)
    else:
        runtime = get_default_runtime(hass)
    if runtime is None:
        _send_error(
            connection, msg, ERR_NOT_CONFIGURED, "Videoloft is not configured"
        )
        return None
    return runtime


def _media_url(token: str, kind: str) -> str:
    """Return the proxied media URL for a signed token."""
    return f"{_MEDIA_PREFIX}/{token}/{_MEDIA_PATHS[kind]}"


def _issue_media_token(
    runtime: VideoloftRuntime,
    *,
    user_id: str,
    kind: str,
    camera_uidd_value: str,
    viewer_id: str | None = None,
    event_id: str | None = None,
    ttl: int | None = None,
    quality: str | None = None,
) -> tuple[str, int]:
    """Issue a scoped signed media token through the runtime signer."""
    media = runtime.media
    if media is None:
        raise RuntimeError("Media signer is unavailable")
    kwargs: dict[str, Any] = {
        "user_id": user_id,
        "entry_id": runtime.entry_id,
        "kind": kind,
        "camera_uidd": camera_uidd_value,
    }
    if viewer_id is not None:
        kwargs["viewer_id"] = viewer_id
    if event_id is not None:
        kwargs["event_id"] = event_id
    if ttl is not None:
        kwargs["ttl"] = ttl
    if quality is not None:
        kwargs["quality"] = quality
    token, expires_at = media.issue(**kwargs)
    return str(token), int(expires_at)


def _iter_cameras(runtime: VideoloftRuntime) -> list[tuple[str, dict[str, Any]]]:
    """Return ``(uidd, camera_data)`` for every valid cached camera."""
    cameras: list[tuple[str, dict[str, Any]]] = []
    for camera_data in get_cameras(runtime):
        if not isinstance(camera_data, dict):
            continue
        try:
            uidd = camera_uidd(camera_data)
        except (KeyError, TypeError):
            continue
        if isinstance(uidd, str) and uidd:
            cameras.append((uidd, camera_data))
    return cameras


def _camera_name(camera_data: dict[str, Any], uidd: str) -> str:
    """Return the display name for a camera."""
    name = camera_data.get("name") or camera_data.get("phonename")
    if isinstance(name, str) and name:
        return name
    return f"Camera {uidd}"


def _camera_online_status(camera_data: dict[str, Any]) -> tuple[bool, str]:
    """Derive online/offline/unknown purely from cached camera data."""
    value: bool | None = None

    raw_status = camera_data.get("status")
    if isinstance(raw_status, str):
        normalized = raw_status.strip().lower()
        if normalized in ("online", "live", "active", "connected", "up"):
            value = True
        elif normalized in ("offline", "inactive", "disconnected", "down"):
            value = False

    if value is None:
        for key in ("online", "is_online", "isOnline"):
            raw_online = camera_data.get(key)
            if isinstance(raw_online, bool):
                value = raw_online
                break

    if value is None and "mainstreamLive" in camera_data:
        raw_live = camera_data.get("mainstreamLive")
        if isinstance(raw_live, str):
            value = raw_live.strip().lower() in ("1", "true", "yes", "online")
        else:
            value = bool(raw_live)

    if value is None:
        return False, "unknown"
    return value, "online" if value else "offline"


def _camera_capabilities(camera_data: dict[str, Any]) -> dict[str, bool]:
    """Return the panel camera capability flags from cached camera data."""
    return {
        key: bool(camera_data.get(field, 0))
        for key, field in _CAPABILITY_FIELDS.items()
    }


def _camera_site(camera_data: dict[str, Any], visible: bool = True) -> dict[str, str | None]:
    """Expose only verified site membership from the scoped camera coordinator."""
    site_id = camera_data.get("_videoloft_site_id")
    site_name = camera_data.get("_videoloft_site_name")
    if not visible or not isinstance(site_id, str) or not isinstance(site_name, str) or not site_id or not site_name:
        return {"site_id": None, "site_name": None}
    return {"site_id": site_id, "site_name": site_name}


def _camera_read_allowed(hass: HomeAssistant, user: Any, uidd: str) -> bool:
    if getattr(user, "is_admin", False):
        return True
    entity_id = er.async_get(hass).async_get_entity_id("camera", DOMAIN, f"videoloft_camera_{uidd}")
    return bool(entity_id and user.permissions.check_entity(entity_id, POLICY_READ))


def _camera_view(
    runtime: VideoloftRuntime,
    user_id: str,
    uidd: str,
    camera_data: dict[str, Any],
    *,
    site_visible: bool = False,
) -> dict[str, Any]:
    """Build a CameraView for a cached camera."""
    online, status = _camera_online_status(camera_data)
    thumbnail_url: str | None = None
    thumbnail_expires_at: int | None = None
    if runtime.media is not None:
        token, expires_at = _issue_media_token(
            runtime,
            user_id=user_id,
            kind="thumbnail",
            camera_uidd_value=uidd,
        )
        thumbnail_url = _media_url(token, "thumbnail")
        thumbnail_expires_at = expires_at

    tags_raw = camera_data.get("tags")
    tags = (
        [str(tag) for tag in tags_raw]
        if isinstance(tags_raw, (list, tuple))
        else []
    )
    resolution = (
        camera_data.get("recordingResolution")
        or camera_data.get("resolution")
        or "Unknown"
    )
    model = camera_data.get("model") or "Unknown"

    return {
        "entry_id": runtime.entry_id,
        "uidd": uidd,
        "name": _camera_name(camera_data, uidd),
        "model": model,
        "online": online,
        "status": status,
        "capabilities": _camera_capabilities(camera_data),
        "resolution": resolution,
        "tags": tags,
        **_camera_site(camera_data, site_visible),
        "thumbnail_url": thumbnail_url,
        "thumbnail_expires_at": thumbnail_expires_at,
    }


def _build_state(
    hass: HomeAssistant, runtime: VideoloftRuntime, user: Any
) -> dict[str, Any]:
    """Build the get_state/refresh result without exposing account email."""
    runtimes = iter_runtimes(hass)
    if len(runtimes) == 1:
        titles = {runtime.entry_id: "Videoloft"}
        if runtimes[0].entry_id != runtime.entry_id:
            runtimes = [runtime, *runtimes]
    else:
        titles = {
            loaded.entry_id: f"Videoloft {index}"
            for index, loaded in enumerate(runtimes, start=1)
        }
        if not any(loaded.entry_id == runtime.entry_id for loaded in runtimes):
            runtimes = [*runtimes, runtime]
            titles[runtime.entry_id] = f"Videoloft {len(runtimes)}"

    entries = [
        {
            "entry_id": loaded.entry_id,
            "title": titles.get(loaded.entry_id, "Videoloft"),
        }
        for loaded in runtimes
    ]
    user_id = str(user.id)
    cameras = [
        _camera_view(runtime, user_id, uidd, camera_data, site_visible=_camera_read_allowed(hass, user, uidd))
        for uidd, camera_data in _iter_cameras(runtime)
    ]
    return {
        "entry_id": runtime.entry_id,
        "entries": entries,
        "user": {"is_admin": bool(getattr(user, "is_admin", False))},
        "cameras": cameras,
        "capabilities": dict(CAPABILITIES),
    }


def _normalise_triggers(data: Any) -> list[dict[str, Any]]:
    """Return a copied list of stored trigger dicts."""
    if not isinstance(data, (list, tuple)):
        return []
    return [dict(item) for item in data if isinstance(item, dict)]


async def _load_triggers(
    hass: HomeAssistant, runtime: VideoloftRuntime
) -> list[dict[str, Any]]:
    """Load LPR triggers from the trigger store or runtime.lpr."""
    store_loader = getattr(lpr_module, "async_load_triggers_store", None)
    if callable(store_loader):
        return _normalise_triggers(
            await _await_if_needed(
                store_loader(hass, runtime.entry_id)
            )
        )

    coordinator = runtime.lpr
    if coordinator is not None:
        coordinator_loader = getattr(coordinator, "async_load_triggers", None)
        if inspect.iscoroutinefunction(coordinator_loader):
            return _normalise_triggers(
                await _await_if_needed(coordinator_loader())
            )
        triggers = getattr(coordinator, "triggers", None)
        if isinstance(triggers, (list, tuple)):
            return _normalise_triggers(triggers)
    return []


async def _save_triggers(
    hass: HomeAssistant,
    runtime: VideoloftRuntime,
    triggers: list[dict[str, Any]],
) -> None:
    """Persist LPR triggers and reload the runtime coordinator."""
    coordinator = runtime.lpr
    store_saver = getattr(lpr_module, "async_save_triggers_store", None)
    if callable(store_saver):
        await _await_if_needed(
            store_saver(hass, runtime.entry_id, triggers)
        )
    else:
        coordinator_saver = (
            getattr(coordinator, "async_save_triggers", None)
            if coordinator is not None
            else None
        )
        if not callable(coordinator_saver):
            raise RuntimeError("LPR trigger storage is unavailable")
        await _await_if_needed(coordinator_saver(triggers))

    if coordinator is not None:
        reloader = getattr(coordinator, "async_reload_triggers", None)
        if callable(reloader):
            await _await_if_needed(reloader())


def _clean_trigger_field(value: Any) -> str:
    """Trim and lowercase an LPR trigger field, matching legacy storage."""
    return value.strip().lower() if isinstance(value, str) else ""


def _live_diagnostics(
    live: Any, camera_uidd_value: str
) -> tuple[int, str | None, str | None]:
    """Return safe live session diagnostics without starting any stream."""
    if live is None:
        return 0, None, None
    get_session = getattr(live, "get_session", None)
    if not callable(get_session):
        return 0, None, None
    try:
        session = get_session(camera_uidd_value)
    except Exception:  # noqa: BLE001
        return 0, None, None
    if session is None:
        return 0, None, None
    try:
        viewers = int(getattr(session, "viewers", 0) or 0)
    except (TypeError, ValueError):
        viewers = 0
    return (
        viewers,
        getattr(session, "state", None),
        getattr(session, "last_error", None),
    )


# ---------------------------------------------------------------------------
# Command handlers
# ---------------------------------------------------------------------------


@websocket_api.websocket_command(_SCHEMA_GET_STATE)
@websocket_api.async_response
@_safe_errors(WS_GET_STATE)
async def ws_get_state(
    hass: HomeAssistant, connection: Any, msg: dict[str, Any]
) -> None:
    """Return account state, entries and cameras."""
    user = _require_user(connection, msg)
    if user is None:
        return
    runtime = _resolve_runtime(hass, connection, msg)
    if runtime is None:
        return
    connection.send_result(msg["id"], _build_state(hass, runtime, user))


@websocket_api.websocket_command(_SCHEMA_REFRESH)
@websocket_api.async_response
@_safe_errors(WS_REFRESH)
async def ws_refresh(
    hass: HomeAssistant, connection: Any, msg: dict[str, Any]
) -> None:
    """Refresh the coordinator and return the updated state."""
    user = _require_user(connection, msg)
    if user is None:
        return
    runtime = _resolve_runtime(hass, connection, msg)
    if runtime is None:
        return
    coordinator = runtime.coordinator
    refresher = _first_async_callable(
        coordinator, ("async_request_refresh", "async_refresh")
    )
    if refresher is None:
        raise RuntimeError("Coordinator is unavailable")
    await _await_if_needed(refresher())
    connection.send_result(msg["id"], _build_state(hass, runtime, user))


@websocket_api.websocket_command(_SCHEMA_MEDIA_TOKEN)
@websocket_api.async_response
@_safe_errors(WS_MEDIA_TOKEN)
async def ws_media_token(
    hass: HomeAssistant, connection: Any, msg: dict[str, Any]
) -> None:
    """Issue a short-lived scoped media token and proxied URL."""
    user = _require_user(connection, msg)
    if user is None:
        return
    runtime = _resolve_runtime(hass, connection, msg)
    if runtime is None:
        return

    kind: str = msg["kind"]
    uidd: str = msg["camera_uidd"]
    if get_camera(runtime, uidd) is None:
        _send_error(connection, msg, ERR_NOT_FOUND, "Camera not found")
        return

    viewer_id: str | None = None
    event_id: str | None = None

    if kind == "event_thumbnail":
        raw_event_id = msg.get("event_id")
        if not isinstance(raw_event_id, str) or not raw_event_id.strip():
            _send_error(
                connection, msg, ERR_INVALID_REQUEST, "event_id is required"
            )
            return
        event_id = valid_event_id(raw_event_id.strip())
        if event_id is None:
            _send_error(
                connection, msg, ERR_INVALID_REQUEST, "Invalid event_id"
            )
            return
    elif kind in _LIVE_KINDS:
        raw_viewer_id = msg.get("viewer_id")
        if not isinstance(raw_viewer_id, str) or not raw_viewer_id.strip():
            _send_error(
                connection, msg, ERR_INVALID_REQUEST, "viewer_id is required"
            )
            return
        viewer_id = raw_viewer_id.strip()
        live = runtime.live
        heartbeat = getattr(live, "async_heartbeat", None) if live else None
        if not callable(heartbeat):
            _send_error(
                connection, msg, ERR_NOT_ACTIVE, "Live session is not active"
            )
            return
        active = await _await_if_needed(heartbeat(uidd, viewer_id))
        if not active:
            _send_error(
                connection, msg, ERR_NOT_ACTIVE, "Live session is not active"
            )
            return

    requested_quality = msg.get("quality") if msg.get("quality") in ("hd", "sd") else "hd"
    if kind in _LIVE_KINDS and requested_quality == "hd":
        getter = getattr(live, "get_session", None) if live is not None else None
        session = None
        if callable(getter):
            try:
                session = getter(uidd)
            except Exception:
                session = None
        if session is not None:
            hd_attr = "hls_url" if kind == "live_hls" else "whep_url"
            sd_attr = f"{hd_attr}_sd"
            hd_available = bool(getattr(session, hd_attr, None))
            sd_available = bool(getattr(session, sd_attr, None))
            if not hd_available and sd_available:
                requested_quality = "sd"
    quality_arg = "sd" if kind in _LIVE_KINDS and requested_quality == "sd" else None
    token, expires_at = _issue_media_token(
        runtime,
        user_id=str(user.id),
        kind=kind,
        camera_uidd_value=uidd,
        viewer_id=viewer_id,
        event_id=event_id,
        ttl=LIVE_MEDIA_TOKEN_TTL_SECONDS if kind in _LIVE_KINDS else None,
        quality=quality_arg,
    )
    result: dict[str, Any] = {
        "url": _media_url(token, kind),
        "expires_at": expires_at,
        "kind": kind,
    }
    if kind in _LIVE_KINDS:
        result["quality"] = requested_quality
    connection.send_result(msg["id"], result)


@websocket_api.websocket_command(_SCHEMA_LIVE_START)
@websocket_api.async_response
@_safe_errors(WS_LIVE_START)
async def ws_live_start(
    hass: HomeAssistant, connection: Any, msg: dict[str, Any]
) -> None:
    """Start or join an on-demand live session and return proxied URLs."""
    user = _require_user(connection, msg)
    if user is None:
        return
    runtime = _resolve_runtime(hass, connection, msg)
    if runtime is None:
        return

    uidd: str = msg["camera_uidd"]
    viewer_id: str = msg["viewer_id"]
    prefer: str = msg.get("prefer") or (
        runtime.extra.get("default_protocol", "webrtc")
        if isinstance(runtime.extra, dict)
        else "webrtc"
    )
    requested_quality: str = msg.get("quality") or "hd"
    if not isinstance(uidd, str) or not uidd.strip():
        _send_error(connection, msg, ERR_INVALID_REQUEST, "camera_uidd is required")
        return
    if not isinstance(viewer_id, str) or not viewer_id.strip():
        _send_error(connection, msg, ERR_INVALID_REQUEST, "viewer_id is required")
        return
    if get_camera(runtime, uidd) is None:
        _send_error(connection, msg, ERR_NOT_FOUND, "Camera not found")
        return
    live = runtime.live
    if live is None or not callable(getattr(live, "async_start", None)):
        _send_error(
            connection, msg, ERR_UNKNOWN_ERROR, "Live streaming is unavailable"
        )
        return

    session = await _await_if_needed(
        live.async_start(uidd, viewer_id, prefer=prefer)
    )
    main_available = bool(
        getattr(session, "whep_url", None)
        or getattr(session, "hls_url", None)
    )
    sd_available = bool(
        getattr(session, "whep_url_sd", None)
        or getattr(session, "hls_url_sd", None)
    )
    qualities: list[str] = []
    if main_available:
        qualities.append("hd")
    if sd_available:
        qualities.append("sd")
    if requested_quality == "sd" and sd_available:
        quality = "sd"
    elif requested_quality == "hd" and main_available:
        quality = "hd"
    elif sd_available:
        quality = "sd"
    elif main_available:
        quality = "hd"
    else:
        quality = requested_quality
    quality_arg = "sd" if quality == "sd" else None
    webrtc_upstream = (
        getattr(session, "whep_url_sd", None)
        if quality == "sd"
        else getattr(session, "whep_url", None)
    )
    hls_upstream = (
        getattr(session, "hls_url_sd", None)
        if quality == "sd"
        else getattr(session, "hls_url", None)
    )
    webrtc_url: str | None = None
    hls_url: str | None = None
    expiries: list[int] = []

    if webrtc_upstream:
        token, expires_at = _issue_media_token(
            runtime,
            user_id=str(user.id),
            kind="live_whep",
            camera_uidd_value=uidd,
            viewer_id=viewer_id,
            ttl=LIVE_MEDIA_TOKEN_TTL_SECONDS,
            quality=quality_arg,
        )
        webrtc_url = _media_url(token, "live_whep")
        expiries.append(expires_at)

    if hls_upstream:
        token, expires_at = _issue_media_token(
            runtime,
            user_id=str(user.id),
            kind="live_hls",
            camera_uidd_value=uidd,
            viewer_id=viewer_id,
            ttl=LIVE_MEDIA_TOKEN_TTL_SECONDS,
            quality=quality_arg,
        )
        hls_url = _media_url(token, "live_hls")
        expiries.append(expires_at)

    connection.send_result(
        msg["id"],
        {
            "entry_id": runtime.entry_id,
            "uidd": uidd,
            "state": getattr(session, "state", None),
            "viewer_id": viewer_id,
            "protocol_preference": prefer,
            "webrtc_url": webrtc_url,
            "hls_url": hls_url,
            "quality": quality,
            "qualities": qualities,
            "expires_at": min(expiries) if expiries else None,
            "lease_expires_in": LIVE_IDLE_TIMEOUT,
            "error": getattr(session, "last_error", None),
        },
    )


@websocket_api.websocket_command(_SCHEMA_LIVE_HEARTBEAT)
@websocket_api.async_response
@_safe_errors(WS_LIVE_HEARTBEAT)
async def ws_live_heartbeat(
    hass: HomeAssistant, connection: Any, msg: dict[str, Any]
) -> None:
    """Refresh a viewer lease for an active live session."""
    user = _require_user(connection, msg)
    if user is None:
        return
    runtime = _resolve_runtime(hass, connection, msg)
    if runtime is None:
        return

    uidd: str = msg["camera_uidd"]
    viewer_id: str = msg["viewer_id"]
    if not isinstance(uidd, str) or not uidd.strip():
        _send_error(connection, msg, ERR_INVALID_REQUEST, "camera_uidd is required")
        return
    if not isinstance(viewer_id, str) or not viewer_id.strip():
        _send_error(connection, msg, ERR_INVALID_REQUEST, "viewer_id is required")
        return

    live = runtime.live
    alive = False
    state: str | None = None
    if live is not None:
        heartbeat = getattr(live, "async_heartbeat", None)
        if callable(heartbeat):
            alive = bool(
                await _await_if_needed(heartbeat(uidd, viewer_id))
            )
        get_session = getattr(live, "get_session", None)
        if callable(get_session):
            session = get_session(uidd)
            if session is not None:
                state = getattr(session, "state", None)
        if alive and state is None:
            state = "active"

    connection.send_result(
        msg["id"],
        {
            "ok": alive,
            "state": state,
            "lease_expires_in": LIVE_IDLE_TIMEOUT if alive else 0,
        },
    )


@websocket_api.websocket_command(_SCHEMA_LIVE_STOP)
@websocket_api.async_response
@_safe_errors(WS_LIVE_STOP)
async def ws_live_stop(
    hass: HomeAssistant, connection: Any, msg: dict[str, Any]
) -> None:
    """Release a viewer lease from a live session."""
    user = _require_user(connection, msg)
    if user is None:
        return
    runtime = _resolve_runtime(hass, connection, msg)
    if runtime is None:
        return

    uidd: str = msg["camera_uidd"]
    viewer_id: str = msg["viewer_id"]
    if not isinstance(uidd, str) or not uidd.strip():
        _send_error(connection, msg, ERR_INVALID_REQUEST, "camera_uidd is required")
        return
    if not isinstance(viewer_id, str) or not viewer_id.strip():
        _send_error(connection, msg, ERR_INVALID_REQUEST, "viewer_id is required")
        return

    live = runtime.live
    stop = getattr(live, "async_stop", None) if live is not None else None
    if callable(stop):
        await _await_if_needed(stop(uidd, viewer_id))
    connection.send_result(msg["id"], {"ok": True})


@websocket_api.websocket_command(_SCHEMA_GET_EVENTS)
@websocket_api.async_response
@_safe_errors(WS_GET_EVENTS)
async def ws_get_events(
    hass: HomeAssistant, connection: Any, msg: dict[str, Any]
) -> None:
    """Return events for the selected runtime."""
    user = _require_user(connection, msg)
    if user is None:
        return
    runtime = _resolve_runtime(hass, connection, msg)
    if runtime is None:
        return

    camera_uidds: list[str] | None = msg.get("camera_uidds")
    if camera_uidds is not None:
        known = {uidd for uidd, _ in _iter_cameras(runtime)}
        if any(uidd not in known for uidd in camera_uidds):
            _send_error(connection, msg, ERR_NOT_FOUND, "Camera not found")
            return

    start_ms: int | None = msg.get("start_ms")
    end_ms: int | None = msg.get("end_ms")
    if start_ms is not None and end_ms is not None and start_ms > end_ms:
        _send_error(
            connection,
            msg,
            ERR_INVALID_REQUEST,
            "start_ms must not be greater than end_ms",
        )
        return

    result = await _await_if_needed(
        events_module.async_get_events(
            runtime,
            camera_uidds=camera_uidds,
            start_ms=start_ms,
            end_ms=end_ms,
            limit=msg.get("limit", EVENT_DEFAULT_LIMIT),
            labels=msg.get("labels"),
            user_id=str(user.id),
        )
    )
    connection.send_result(msg["id"], result)


@websocket_api.websocket_command(_SCHEMA_GET_EVENT_DETAIL)
@websocket_api.async_response
@_safe_errors(WS_GET_EVENT_DETAIL)
async def ws_get_event_detail(
    hass: HomeAssistant, connection: Any, msg: dict[str, Any]
) -> None:
    """Return one event and its vehicle analytics."""
    user = _require_user(connection, msg)
    if user is None:
        return
    runtime = _resolve_runtime(hass, connection, msg)
    if runtime is None:
        return

    uidd: str = msg["camera_uidd"]
    event_id: str = msg["event_id"]
    if not isinstance(uidd, str) or not uidd.strip():
        _send_error(connection, msg, ERR_INVALID_REQUEST, "camera_uidd is required")
        return
    if not isinstance(event_id, str) or not event_id.strip():
        _send_error(connection, msg, ERR_INVALID_REQUEST, "event_id is required")
        return
    event_id = valid_event_id(event_id.strip())
    if event_id is None:
        _send_error(connection, msg, ERR_INVALID_REQUEST, "Invalid event_id")
        return

    marker_access = bool(getattr(user, "is_admin", False))
    if not marker_access:
        entity_id = er.async_get(hass).async_get_entity_id("camera", DOMAIN, f"videoloft_camera_{uidd}")
        marker_access = bool(entity_id and user.permissions.check_entity(entity_id, POLICY_READ))
    result = await _await_if_needed(
        events_module.async_get_event_detail(
            runtime,
            camera_uidd=uidd,
            event_id=event_id,
            user_id=str(user.id),
            include_smart_markers=marker_access,
        )
    )
    connection.send_result(msg["id"], result)


@websocket_api.websocket_command(_SCHEMA_LPR_LIST_TRIGGERS)
@websocket_api.async_response
@_safe_errors(WS_LPR_LIST_TRIGGERS)
async def ws_lpr_list_triggers(
    hass: HomeAssistant, connection: Any, msg: dict[str, Any]
) -> None:
    """List LPR triggers, camera choices and edit permission."""
    user = _require_user(connection, msg)
    if user is None:
        return
    runtime = _resolve_runtime(hass, connection, msg)
    if runtime is None:
        return

    triggers = await _load_triggers(hass, runtime)
    cameras = [
        {"uidd": uidd, "name": _camera_name(camera_data, uidd)}
        for uidd, camera_data in _iter_cameras(runtime)
    ]
    connection.send_result(
        msg["id"],
        {
            "triggers": triggers,
            "cameras": cameras,
            "editable": bool(getattr(user, "is_admin", False)),
        },
    )


@websocket_api.websocket_command(_SCHEMA_LPR_ADD_TRIGGER)
@websocket_api.require_admin
@websocket_api.async_response
@_safe_errors(WS_LPR_ADD_TRIGGER)
async def ws_lpr_add_trigger(
    hass: HomeAssistant, connection: Any, msg: dict[str, Any]
) -> None:
    """Add an LPR trigger (admin only)."""
    user = _require_user(connection, msg)
    if user is None:
        return
    runtime = _resolve_runtime(hass, connection, msg)
    if runtime is None:
        return

    uidd: str = msg["uidd"]
    if not isinstance(uidd, str) or not uidd.strip():
        _send_error(connection, msg, ERR_INVALID_REQUEST, "Camera uidd is required")
        return
    if get_camera(runtime, uidd) is None:
        _send_error(connection, msg, ERR_NOT_FOUND, "Camera not found")
        return

    license_plate = _clean_trigger_field(msg.get("license_plate"))
    make = _clean_trigger_field(msg.get("make"))
    model = _clean_trigger_field(msg.get("model"))
    color = _clean_trigger_field(msg.get("color"))
    if not any((license_plate, make, model, color)):
        _send_error(
            connection,
            msg,
            ERR_INVALID_REQUEST,
            "At least one trigger field is required",
        )
        return

    trigger = {
        "uidd": uidd,
        "license_plate": license_plate,
        "make": make,
        "model": model,
        "color": color,
        "enabled": True,
    }
    triggers = await _load_triggers(hass, runtime)
    triggers.append(trigger)
    await _save_triggers(hass, runtime, triggers)
    connection.send_result(msg["id"], {"triggers": triggers})


@websocket_api.websocket_command(_SCHEMA_LPR_DELETE_TRIGGER)
@websocket_api.require_admin
@websocket_api.async_response
@_safe_errors(WS_LPR_DELETE_TRIGGER)
async def ws_lpr_delete_trigger(
    hass: HomeAssistant, connection: Any, msg: dict[str, Any]
) -> None:
    """Delete an LPR trigger by index (admin only)."""
    user = _require_user(connection, msg)
    if user is None:
        return
    runtime = _resolve_runtime(hass, connection, msg)
    if runtime is None:
        return

    index: int = msg["index"]
    triggers = await _load_triggers(hass, runtime)
    if index < 0 or index >= len(triggers):
        _send_error(connection, msg, ERR_INVALID_REQUEST, "Invalid trigger index")
        return
    del triggers[index]
    await _save_triggers(hass, runtime, triggers)
    connection.send_result(msg["id"], {"triggers": triggers})


@websocket_api.websocket_command(_SCHEMA_LPR_SET_TRIGGER_ENABLED)
@websocket_api.require_admin
@websocket_api.async_response
@_safe_errors(WS_LPR_SET_TRIGGER_ENABLED)
async def ws_lpr_set_trigger_enabled(
    hass: HomeAssistant, connection: Any, msg: dict[str, Any]
) -> None:
    """Enable or disable an LPR trigger by index (admin only)."""
    user = _require_user(connection, msg)
    if user is None:
        return
    runtime = _resolve_runtime(hass, connection, msg)
    if runtime is None:
        return

    index: int = msg["index"]
    enabled: bool = msg["enabled"]
    triggers = await _load_triggers(hass, runtime)
    if index < 0 or index >= len(triggers):
        _send_error(connection, msg, ERR_INVALID_REQUEST, "Invalid trigger index")
        return
    triggers[index] = {**triggers[index], "enabled": enabled}
    await _save_triggers(hass, runtime, triggers)
    connection.send_result(msg["id"], {"triggers": triggers})


@websocket_api.websocket_command(_SCHEMA_GET_DASHBOARD)
@websocket_api.async_response
@_safe_errors(WS_GET_DASHBOARD)
async def ws_get_dashboard(
    hass: HomeAssistant, connection: Any, msg: dict[str, Any]
) -> None:
    """Return real cached Videoloft camera health and integration status."""
    user = _require_user(connection, msg)
    if user is None:
        return
    runtime = _resolve_runtime(hass, connection, msg)
    if runtime is None:
        return

    # Resolve the existing HA camera entity visibility before reading any new
    # upstream analytics. Never let a restricted user's result reuse a broader
    # account-level aggregate.
    allowed_cameras = _iter_cameras(runtime)
    if not getattr(user, "is_admin", False):
        registry = er.async_get(hass)
        allowed_cameras = [
            (uidd, camera) for uidd, camera in allowed_cameras
            if (entity_id := registry.async_get_entity_id("camera", DOMAIN, f"videoloft_camera_{uidd}"))
            and user.permissions.check_entity(entity_id, POLICY_READ)
        ]
    analytics_summary = await async_dashboard_analytics(runtime, allowed_cameras, hass.config.time_zone)
    cameras: list[dict[str, Any]] = []
    online_count = 0
    live_count = 0
    recording_count = 0
    analytics_count = 0
    lpr_count = 0
    active_live_streams = 0
    for uidd, camera_data in allowed_cameras:
        online, status = _camera_online_status(camera_data)
        if online:
            online_count += 1
        recording = bool(camera_data.get("cloudRecordingEnabled", 0))
        analytics = bool(camera_data.get("analyticsEnabled", 0))
        scheme_raw = camera_data.get("analyticsScheme", "")
        if isinstance(scheme_raw, (list, tuple)):
            scheme_text = ",".join(str(v) for v in scheme_raw)
        else:
            scheme_text = str(scheme_raw or "")
        lpr = analytics and "lpr" in scheme_text.lower()
        if recording:
            recording_count += 1
        if analytics:
            analytics_count += 1
        if lpr:
            lpr_count += 1
        if bool(camera_data.get("mainstreamLive", 0)):
            live_count += 1
        viewers, live_state, _live_error = _live_diagnostics(runtime.live, uidd)
        if viewers > 0:
            active_live_streams += 1
        tags_raw = camera_data.get("tags")
        tags = (
            [str(tag) for tag in tags_raw]
            if isinstance(tags_raw, (list, tuple))
            else []
        )
        capabilities = _camera_capabilities(camera_data)
        cameras.append(
            {
                "uidd": uidd,
                "name": _camera_name(camera_data, uidd),
                "online": online,
                "status": status,
                "model": camera_data.get("model") or "Unknown",
                "resolution": (
                    camera_data.get("recordingResolution")
                    or camera_data.get("resolution")
                    or "Unknown"
                ),
                "cloud_recording": capabilities["cloud_recording"],
                "analytics": capabilities["analytics"],
                "analytics_scheme": scheme_raw or None,
                "ptz": capabilities["ptz"],
                "talkback": capabilities["talkback"],
                "audio": capabilities["audio"],
                "firmware": (
                    camera_data.get("cloudAdapterVersion")
                    or camera_data.get("appVersion")
                    or None
                ),
                "tags": tags,
                **_camera_site(camera_data),
                "live_state": live_state,
                "live_viewers": viewers,
            }
        )

    started = runtime.extra.get("_started_at")
    uptime = 0
    if isinstance(started, (int, float)):
        uptime = max(0, int(time.monotonic() - started))
    connection.send_result(
        msg["id"],
        {
            "entry_id": runtime.entry_id,
            "integration_uptime_seconds": uptime,
            "camera_count": len(cameras),
            "online_count": online_count,
            "offline_count": max(0, len(cameras) - online_count),
            "live_count": live_count,
            "recording_count": recording_count,
            "analytics_count": analytics_count,
            "lpr_count": lpr_count,
            "active_live_streams": active_live_streams,
            "cameras": cameras,
            "analytics": analytics_summary,
        },
    )


@websocket_api.websocket_command(_SCHEMA_GET_DIAGNOSTICS)
@websocket_api.require_admin
@websocket_api.async_response
@_safe_errors(WS_GET_DIAGNOSTICS)
async def ws_get_diagnostics(
    hass: HomeAssistant, connection: Any, msg: dict[str, Any]
) -> None:
    """Return safe, admin-only diagnostics without hosts or tokens."""
    user = _require_user(connection, msg)
    if user is None:
        return
    runtime = _resolve_runtime(hass, connection, msg)
    if runtime is None:
        return

    cameras: list[dict[str, Any]] = []
    for uidd, camera_data in _iter_cameras(runtime):
        online, _ = _camera_online_status(camera_data)
        viewers, live_state, live_error = _live_diagnostics(runtime.live, uidd)
        cameras.append(
            {
                "uidd": uidd,
                "name": _camera_name(camera_data, uidd),
                "online": online,
                "logger_configured": bool(camera_data.get("logger")),
                "live_viewers": viewers,
                "live_state": live_state,
                "live_error": live_error,
            }
        )
    connection.send_result(
        msg["id"],
        {
            "entry_id": runtime.entry_id,
            "camera_count": len(cameras),
            "cameras": cameras,
        },
    )


_COMMAND_HANDLERS = (
    ws_get_state,
    ws_refresh,
    ws_media_token,
    ws_live_start,
    ws_live_heartbeat,
    ws_live_stop,
    ws_get_events,
    ws_get_event_detail,
    ws_lpr_list_triggers,
    ws_lpr_add_trigger,
    ws_lpr_delete_trigger,
    ws_lpr_set_trigger_enabled,
    ws_get_diagnostics,
    ws_get_dashboard,
)


# ---------------------------------------------------------------------------
# Registration
# ---------------------------------------------------------------------------


async def async_register_ws_api(hass: HomeAssistant) -> None:
    """Register all Videoloft WebSocket commands once (idempotent)."""
    state = hass.data.get(DATA_WS_API)
    if isinstance(state, dict) and state.get("registered"):
        return
    for handler in _COMMAND_HANDLERS:
        websocket_api.async_register_command(hass, handler)
    hass.data[DATA_WS_API] = {"registered": True}


async def async_unregister_ws_api(hass: HomeAssistant) -> None:
    """Remove only Videoloft WebSocket commands (safe to repeat)."""
    hass.data.pop(DATA_WS_API, None)
    handlers = hass.data.get(websocket_api.DOMAIN)
    if isinstance(handlers, dict):
        for command in WS_COMMANDS:
            handlers.pop(command, None)
