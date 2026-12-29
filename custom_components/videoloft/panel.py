"""Native Home Assistant custom panel registration for Videoloft."""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

from homeassistant.components import frontend, panel_custom
from homeassistant.components.http import StaticPathConfig
from homeassistant.core import HomeAssistant

from .const import (
    DOMAIN,
    PANEL_ICON,
    PANEL_MODULE_URL,
    PANEL_STATIC_URL,
    PANEL_TITLE,
    PANEL_URL_PATH,
    PANEL_WEBCOMPONENT,
)

PANEL_DIR = Path(__file__).resolve().parent / "panel"

# Keep panel registration state separate from hass.data[DOMAIN] runtimes.
DATA_PANEL = f"{DOMAIN}_panel"
_KEY_STATIC = "static_registered"
_KEY_PANEL = "panel_registered"
_KEY_LOCK = "lock"


def _state(hass: HomeAssistant) -> dict[str, Any]:
    """Return the mutable panel registration state for this hass instance."""
    state = hass.data.get(DATA_PANEL)
    if not isinstance(state, dict):
        state = {}
        hass.data[DATA_PANEL] = state
    return state


def _lock(hass: HomeAssistant, state: dict[str, Any]) -> asyncio.Lock:
    """Return the per-hass registration lock."""
    lock = state.get(_KEY_LOCK)
    if not isinstance(lock, asyncio.Lock):
        lock = asyncio.Lock()
        state[_KEY_LOCK] = lock
    return lock


def _panel_exists(hass: HomeAssistant) -> bool:
    """Return whether the Videoloft frontend panel is currently registered."""
    panels = hass.data.get(frontend.DATA_PANELS)
    return isinstance(panels, dict) and PANEL_URL_PATH in panels


def _panel_module_url() -> str:
    """Return the panel module URL with a cache-busting mtime query."""
    try:
        version = int((PANEL_DIR / "videoloft-panel.js").stat().st_mtime)
    except OSError:
        version = 0
    return f"{PANEL_MODULE_URL}?v={version}"


async def async_register_panel(hass: HomeAssistant) -> None:
    """Register the static assets and native custom panel idempotently."""
    state = _state(hass)
    async with _lock(hass, state):
        if not state.get(_KEY_STATIC):
            await hass.http.async_register_static_paths(
                [
                    StaticPathConfig(
                        PANEL_STATIC_URL,
                        str(PANEL_DIR),
                        False,
                    )
                ]
            )
            state[_KEY_STATIC] = True

        if state.get(_KEY_PANEL) or _panel_exists(hass):
            state[_KEY_PANEL] = True
            return

        await panel_custom.async_register_panel(
            hass,
            frontend_url_path=PANEL_URL_PATH,
            webcomponent_name=PANEL_WEBCOMPONENT,
            sidebar_title=PANEL_TITLE,
            sidebar_icon=PANEL_ICON,
            module_url=_panel_module_url(),
            embed_iframe=False,
            require_admin=False,
            config={},
        )
        state[_KEY_PANEL] = True


async def async_unregister_panel(hass: HomeAssistant) -> None:
    """Remove the native custom panel idempotently.

    Static paths cannot be removed from Home Assistant's router, so their
    registration flag intentionally survives unload and prevents duplicate
    registration on the next setup/reload.
    """
    state = _state(hass)
    async with _lock(hass, state):
        if state.get(_KEY_PANEL) or _panel_exists(hass):
            frontend.async_remove_panel(
                hass, PANEL_URL_PATH, warn_if_unknown=False
            )
        state[_KEY_PANEL] = False
