"""Home Assistant services for the Videoloft integration."""

from __future__ import annotations

from datetime import datetime, timezone
import logging
import os
from pathlib import Path
import re
import tempfile
from typing import Any

import voluptuous as vol

from homeassistant.core import HomeAssistant, ServiceCall, SupportsResponse
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import config_validation as cv

from . import events as events_module
from .const import DOMAIN
from .runtime import (
    VideoloftRuntime,
    get_camera,
    get_default_runtime,
    get_runtime,
    iter_runtimes,
)

_LOGGER = logging.getLogger(__name__)

SERVICE_REFRESH = "refresh"
SERVICE_DOWNLOAD_EVENT = "download_event"
SERVICE_SNAPSHOT = "snapshot"

_SAFE_NAME_RE = re.compile(r"[^A-Za-z0-9_.-]+")


def _write_file_atomic(target: Path, data: bytes) -> None:
    """Write bytes atomically, replacing any symlink at the target itself."""
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=".videoloft-", dir=target.parent)
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(data)
        os.replace(tmp_name, target)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def _safe_name(value: str, fallback: str = "item") -> str:
    cleaned = _SAFE_NAME_RE.sub("_", str(value or "")).strip("._")
    return cleaned[:96] or fallback


def _resolve_service_runtime(hass: HomeAssistant, call: ServiceCall) -> VideoloftRuntime:
    entry_id = call.data.get("entry_id")
    if entry_id:
        runtime = get_runtime(hass, str(entry_id))
    else:
        runtime = get_default_runtime(hass)
    if runtime is None:
        raise HomeAssistantError("Videoloft is not configured")
    return runtime


async def _async_refresh(hass: HomeAssistant, call: ServiceCall) -> dict[str, Any]:
    entry_id = call.data.get("entry_id")
    if entry_id:
        runtime = get_runtime(hass, str(entry_id))
        runtimes = [runtime] if runtime else []
    else:
        runtimes = iter_runtimes(hass)
    if not runtimes:
        raise HomeAssistantError("Videoloft is not configured")
    refreshed = 0
    for runtime in runtimes:
        coordinator = runtime.coordinator
        refresh = getattr(coordinator, "async_request_refresh", None)
        if callable(refresh):
            await refresh()
            refreshed += 1
    return {"refreshed": refreshed}


async def _async_download_event(hass: HomeAssistant, call: ServiceCall) -> dict[str, Any]:
    runtime = _resolve_service_runtime(hass, call)
    uidd = str(call.data["camera_uidd"])
    event_id = str(call.data["event_id"])
    camera = get_camera(runtime, uidd)
    if not isinstance(camera, dict):
        raise HomeAssistantError("Camera not found")
    detail = await events_module.async_get_event_detail(
        runtime,
        camera_uidd=uidd,
        event_id=event_id,
        user_id="service-call",
    )
    event = detail.get("event") if isinstance(detail, dict) else None
    if not isinstance(event, dict):
        raise HomeAssistantError("Event not found")
    start_ms = event.get("start_ms")
    end_ms = event.get("end_ms")
    if not isinstance(start_ms, int) or not isinstance(end_ms, int) or end_ms <= start_ms:
        raise HomeAssistantError("Event clip is not available")
    logger = camera.get("logger")
    stream_name = camera.get("recordedStreamName")
    if not isinstance(logger, str) or not logger or not isinstance(stream_name, str) or not stream_name:
        raise HomeAssistantError("Event clip is not available for this camera")
    data = await runtime.api.download_event_clip(
        logger, uidd, stream_name, start_ms, end_ms
    )
    if not isinstance(data, (bytes, bytearray)) or not data:
        raise HomeAssistantError("Event clip download failed")
    filename = call.data.get("filename") or f"{_safe_name(uidd)}-{_safe_name(event_id)}.mp4"
    if filename.lower().endswith(".ts"):
        filename = filename[:-3] + ".mp4"
    elif not filename.lower().endswith(".mp4"):
        filename += ".mp4"
    filename = _safe_name(filename, "clip.mp4")
    media_root = Path(hass.config.path("media", "videoloft", "clips"))
    target = media_root / filename
    await hass.async_add_executor_job(_write_file_atomic, target, bytes(data))
    return {
        "path": f"/media/videoloft/clips/{filename}",
        "bytes": len(data),
    }


async def _async_snapshot(hass: HomeAssistant, call: ServiceCall) -> dict[str, Any]:
    runtime = _resolve_service_runtime(hass, call)
    uidd = str(call.data["camera_uidd"])
    camera = get_camera(runtime, uidd)
    if not isinstance(camera, dict):
        raise HomeAssistantError("Camera not found")
    logger = camera.get("logger")
    if not isinstance(logger, str) or not logger:
        raise HomeAssistantError("Camera snapshot is unavailable")
    data = await runtime.api.get_camera_thumbnail(uidd, logger)
    if not isinstance(data, (bytes, bytearray)) or not data:
        raise HomeAssistantError("Camera snapshot failed")
    filename = call.data.get("filename") or f"{_safe_name(uidd)}.jpg"
    filename = _safe_name(filename, "snapshot.jpg")
    if not filename.lower().endswith((".jpg", ".jpeg", ".png")):
        filename += ".jpg"
    media_root = Path(hass.config.path("media", "videoloft", "snapshots"))
    target = media_root / filename
    await hass.async_add_executor_job(_write_file_atomic, target, bytes(data))
    return {
        "path": f"/media/videoloft/snapshots/{filename}",
        "bytes": len(data),
    }


async def async_register_services(hass: HomeAssistant) -> None:
    """Register Videoloft services once per Home Assistant instance."""
    if hass.services.has_service(DOMAIN, SERVICE_REFRESH):
        return

    async def handle_refresh(call: ServiceCall) -> dict[str, Any]:
        return await _async_refresh(hass, call)

    async def handle_download_event(call: ServiceCall) -> dict[str, Any]:
        return await _async_download_event(hass, call)

    async def handle_snapshot(call: ServiceCall) -> dict[str, Any]:
        return await _async_snapshot(hass, call)

    entry_field = {vol.Optional("entry_id"): cv.string}
    hass.services.async_register(
        DOMAIN,
        SERVICE_REFRESH,
        handle_refresh,
        schema=vol.Schema({**entry_field}),
        supports_response=SupportsResponse.OPTIONAL,
    )
    hass.services.async_register(
        DOMAIN,
        SERVICE_DOWNLOAD_EVENT,
        handle_download_event,
        schema=vol.Schema(
            {
                **entry_field,
                vol.Required("camera_uidd"): cv.string,
                vol.Required("event_id"): cv.string,
                vol.Optional("filename"): cv.string,
            }
        ),
        supports_response=SupportsResponse.OPTIONAL,
    )
    hass.services.async_register(
        DOMAIN,
        SERVICE_SNAPSHOT,
        handle_snapshot,
        schema=vol.Schema(
            {
                **entry_field,
                vol.Required("camera_uidd"): cv.string,
                vol.Optional("filename"): cv.string,
            }
        ),
        supports_response=SupportsResponse.OPTIONAL,
    )
