"""Typed per-config-entry runtime container and lookup helpers."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from homeassistant.core import HomeAssistant

from .const import DOMAIN


@dataclass
class VideoloftRuntime:
    """Objects shared by one Videoloft config entry.

    ``coordinator.data`` is the source of truth for the account camera list.
    ``extra["cleanups"]`` may hold zero-argument callables (sync or async) that
    must run when the config entry unloads.
    """

    entry_id: str
    api: Any
    coordinator: Any = None
    lpr: Any = None
    live: Any = None
    media: Any = None
    views: list[Any] = field(default_factory=list)
    extra: dict[str, Any] = field(default_factory=dict)


def camera_uidd(camera_data: dict[str, Any]) -> str:
    """Return the legacy camera uidd from a raw Videoloft camera dict."""
    return f"{camera_data['uid']}.{camera_data['id']}"


def get_runtime(hass: HomeAssistant, entry_id: str) -> VideoloftRuntime | None:
    """Return runtime data for an entry id, if the entry is loaded."""
    domain_data = hass.data.get(DOMAIN)
    if not isinstance(domain_data, dict):
        return None
    runtime = domain_data.get(entry_id)
    return runtime if isinstance(runtime, VideoloftRuntime) else None


def iter_runtimes(hass: HomeAssistant) -> list[VideoloftRuntime]:
    """Return all loaded runtimes in stable entry-id order."""
    domain_data = hass.data.get(DOMAIN)
    if not isinstance(domain_data, dict):
        return []
    return [
        domain_data[key]
        for key in sorted(domain_data)
        if isinstance(domain_data[key], VideoloftRuntime)
    ]


def get_default_runtime(hass: HomeAssistant) -> VideoloftRuntime | None:
    """Return the first loaded runtime (used when entry_id is omitted)."""
    runtimes = iter_runtimes(hass)
    return runtimes[0] if runtimes else None


def get_cameras(runtime: VideoloftRuntime) -> list[dict[str, Any]]:
    """Return the current raw camera list for a runtime."""
    data = getattr(runtime.coordinator, "data", None)
    if isinstance(data, list):
        return data
    return []


def get_camera(runtime: VideoloftRuntime, uidd: str) -> dict[str, Any] | None:
    """Find one raw camera dict by uidd."""
    for cam in get_cameras(runtime):
        try:
            if camera_uidd(cam) == uidd:
                return cam
        except (KeyError, TypeError):
            continue
    return None
