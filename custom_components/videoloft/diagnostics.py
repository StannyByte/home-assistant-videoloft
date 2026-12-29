"""Redacted diagnostics for the Videoloft integration."""

from __future__ import annotations

from typing import Any

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant

from .const import DOMAIN
from .runtime import get_camera, get_cameras, get_runtime


def _bool(value: Any) -> bool:
    return bool(value)


async def async_get_config_entry_diagnostics(
    hass: HomeAssistant, entry: ConfigEntry
) -> dict[str, Any]:
    """Return support diagnostics without credentials, tokens, plates or URLs."""
    runtime = get_runtime(hass, entry.entry_id)
    options = dict(entry.options or {})
    safe_options = {
        "idle_timeout": options.get("idle_timeout"),
        "protocol": options.get("protocol"),
        "event_poll_interval": options.get("event_poll_interval"),
        "lpr_trigger_count": len(options.get("lpr_triggers", []))
        if isinstance(options.get("lpr_triggers"), list)
        else 0,
    }
    result: dict[str, Any] = {
        "entry_id": entry.entry_id,
        "version": 1,
        "loaded": runtime is not None,
        "options": safe_options,
    }
    if runtime is None:
        return result

    cameras = []
    for camera_data in get_cameras(runtime):
        if not isinstance(camera_data, dict):
            continue
        try:
            uidd = f"{camera_data['uid']}.{camera_data['id']}"
        except (KeyError, TypeError):
            continue
        cameras.append(
            {
                "uidd": uidd,
                "model": camera_data.get("model"),
                "resolution": camera_data.get("recordingResolution"),
                "online": _bool(camera_data.get("mainstreamLive")),
                "cloud_recording": _bool(
                    camera_data.get("cloudRecordingEnabled")
                ),
                "analytics": _bool(camera_data.get("analyticsEnabled")),
                "logger_configured": bool(camera_data.get("logger")),
                "live": _bool(camera_data.get("mainstreamLive")),
            }
        )
    live = runtime.live
    sessions = []
    if live is not None and hasattr(live, "get_session"):
        for camera in cameras:
            try:
                session = live.get_session(camera["uidd"])
            except Exception:
                session = None
            if session is not None:
                sessions.append(
                    {
                        "uidd": camera["uidd"],
                        "state": getattr(session, "state", None),
                        "viewers": getattr(session, "viewers", 0),
                        "protocol": getattr(session, "protocol", None),
                        "has_sd": bool(
                            getattr(session, "hls_url_sd", None)
                            or getattr(session, "whep_url_sd", None)
                        ),
                    }
                )
    lpr = runtime.lpr
    triggers = []
    if lpr is not None and hasattr(lpr, "list_triggers"):
        try:
            for trigger in lpr.list_triggers():
                triggers.append(
                    {
                        "uidd": trigger.get("uidd"),
                        "enabled": trigger.get("enabled", True),
                        "has_plate": bool(trigger.get("license_plate")),
                        "has_vehicle": any(
                            bool(trigger.get(key))
                            for key in ("make", "model", "color")
                        ),
                    }
                )
        except Exception:
            triggers = []
    result.update(
        {
            "camera_count": len(cameras),
            "cameras": cameras,
            "lpr_triggers": triggers,
            "live_sessions": sessions,
        }
    )
    return result
