"""Videoloft integration lifecycle."""

from __future__ import annotations

from collections.abc import Callable
import inspect
import logging
import time
from typing import Any

from homeassistant.config_entries import ConfigEntry
from homeassistant.const import CONF_EMAIL, CONF_PASSWORD
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ConfigEntryNotReady

from . import event as event_module
from . import live as live_module
from . import lpr as lpr_module
from . import media as media_module
from . import media_views as media_views_module
from . import panel as panel_module
from . import webrtc as webrtc_module
from . import ws_api as ws_api_module
from .api import VideoloftAPI, VideoloftApiAuthError, VideoloftApiClientError
from .const import (
    DOMAIN,
    EVENT_POLL_INTERVAL,
    LIVE_IDLE_TIMEOUT,
    PLATFORMS,
)
from .coordinator import VideoloftCoordinator
from .runtime import VideoloftRuntime, get_camera, get_runtime, iter_runtimes
from .services import async_register_services

_LOGGER = logging.getLogger(__name__)


async def _async_run_safely(
    func: Callable[..., Any],
    description: str,
    *args: Any,
    **kwargs: Any,
) -> None:
    """Run a sync or async cleanup callable without masking earlier errors."""
    try:
        result = func(*args, **kwargs)
        if inspect.isawaitable(result):
            await result
    except Exception as err:  # noqa: BLE001
        _LOGGER.warning(
            "Error during Videoloft %s (%s)", description, type(err).__name__
        )


async def _async_cleanup_runtime(
    hass: HomeAssistant,
    entry: ConfigEntry,
    runtime: VideoloftRuntime,
    *,
    unregister_shared: bool,
    remove_runtime_data: bool,
) -> None:
    """Release everything owned by one config entry runtime."""
    cleanups = runtime.extra.pop("cleanups", [])
    if isinstance(cleanups, list):
        for cleanup in list(cleanups):
            if callable(cleanup):
                await _async_run_safely(cleanup, "runtime cleanup")

    if runtime.live is not None:
        await _async_run_safely(runtime.live.async_shutdown, "live shutdown")

    if runtime.lpr is not None:
        await _async_run_safely(runtime.lpr.async_cleanup, "LPR cleanup")

    domain_data = hass.data.get(DOMAIN)
    if isinstance(domain_data, dict) and domain_data.get(entry.entry_id) is runtime:
        domain_data.pop(entry.entry_id, None)
        if not domain_data and hass.data.get(DOMAIN) is domain_data:
            hass.data.pop(DOMAIN, None)

    if remove_runtime_data and getattr(entry, "runtime_data", None) is runtime:
        try:
            object.__delattr__(entry, "runtime_data")
        except AttributeError:
            pass

    if unregister_shared and not iter_runtimes(hass):
        await _async_run_safely(
            panel_module.async_unregister_panel, "panel unregister", hass
        )
        await _async_run_safely(
            ws_api_module.async_unregister_ws_api, "WS API unregister", hass
        )
        await _async_run_safely(
            webrtc_module.async_unregister_webrtc,
            "WebRTC provider unregister",
            hass,
        )

    if runtime.api is not None:
        await _async_run_safely(runtime.api.close, "API client close")


async def _async_update_listener(
    hass: HomeAssistant, entry: ConfigEntry
) -> None:
    """Reload the entry when options change."""
    await hass.config_entries.async_reload(entry.entry_id)


def _create_auth_repair(hass: HomeAssistant, entry: ConfigEntry) -> None:
    try:
        from homeassistant.helpers import issue_registry as ir

        ir.async_create_issue(
            hass,
            DOMAIN,
            f"auth_failed_{entry.entry_id}",
            is_fixable=False,
            severity=ir.IssueSeverity.ERROR,
            translation_key="auth_failed",
        )
    except Exception as err:  # noqa: BLE001
        _LOGGER.debug("Unable to create Videoloft repair issue (%s)", type(err).__name__)


def _clear_auth_repair(hass: HomeAssistant, entry: ConfigEntry) -> None:
    try:
        from homeassistant.helpers import issue_registry as ir

        ir.async_delete_issue(hass, DOMAIN, f"auth_failed_{entry.entry_id}")
    except Exception:  # noqa: BLE001
        pass


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Set up one Videoloft account from a config entry."""
    email = entry.data.get(CONF_EMAIL)
    password = entry.data.get(CONF_PASSWORD)
    if (
        not isinstance(email, str)
        or not email
        or not isinstance(password, str)
        or not password
    ):
        raise ConfigEntryNotReady("Videoloft account credentials are missing")

    try:
        api = VideoloftAPI(email, password, hass)
    except Exception as err:  # noqa: BLE001
        _LOGGER.error(
            "Unable to initialise Videoloft API for entry %s (%s)",
            entry.entry_id,
            type(err).__name__,
        )
        raise ConfigEntryNotReady("Unable to initialise Videoloft API") from err

    runtime = VideoloftRuntime(entry_id=entry.entry_id, api=api)
    runtime.extra["_started_at"] = time.monotonic()
    coordinator: VideoloftCoordinator | None = None
    registration_attempted = False

    try:
        try:
            await api.authenticate()
        except VideoloftApiAuthError as err:
            _create_auth_repair(hass, entry)
            raise ConfigEntryNotReady("Unable to authenticate with Videoloft") from err
        except VideoloftApiClientError as err:
            raise ConfigEntryNotReady("Unable to connect to Videoloft") from err

        coordinator = VideoloftCoordinator(hass, entry, api)
        runtime.coordinator = coordinator
        await coordinator.async_config_entry_first_refresh()

        if not coordinator.data:
            _LOGGER.warning(
                "Videoloft entry %s has no cameras available", entry.entry_id
            )

        options = entry.options or {}
        try:
            idle_timeout = float(
                options.get("idle_timeout", LIVE_IDLE_TIMEOUT)
            )
        except (TypeError, ValueError):
            idle_timeout = float(LIVE_IDLE_TIMEOUT)
        idle_timeout = max(5.0, min(300.0, idle_timeout))
        protocol = options.get("protocol")
        if protocol not in ("webrtc", "hls"):
            protocol = "webrtc"
        try:
            event_poll = int(
                options.get("event_poll_interval", EVENT_POLL_INTERVAL)
            )
        except (TypeError, ValueError):
            event_poll = EVENT_POLL_INTERVAL
        runtime.extra["default_protocol"] = protocol
        runtime.extra["event_poll_interval"] = max(30, min(600, event_poll))
        runtime.media = media_module.MediaTokenSigner()
        runtime.live = live_module.LiveSessionManager(
            hass,
            api,
            entry.entry_id,
            lambda uidd: get_camera(runtime, uidd),
            idle_timeout=idle_timeout,
        )
        runtime.lpr = lpr_module.LPRCoordinator(hass, entry, api)
        await runtime.lpr.async_setup()
        await event_module.async_get_event_coordinator(hass, entry, runtime)
        await async_register_services(hass)

        domain_data = hass.data.setdefault(DOMAIN, {})
        if not isinstance(domain_data, dict):
            raise ConfigEntryNotReady("Invalid Videoloft runtime storage")
        domain_data[entry.entry_id] = runtime
        entry.runtime_data = runtime

        registration_attempted = True
        await panel_module.async_register_panel(hass)
        await media_views_module.async_register_media_views(hass)
        await ws_api_module.async_register_ws_api(hass)
        await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
        await webrtc_module.async_register_webrtc(hass)
        _clear_auth_repair(hass, entry)
        entry.async_on_unload(entry.add_update_listener(_async_update_listener))

    except ConfigEntryNotReady:
        await _async_cleanup_runtime(
            hass,
            entry,
            runtime,
            unregister_shared=registration_attempted,
            remove_runtime_data=True,
        )
        if coordinator is not None:
            await _async_run_safely(coordinator.async_shutdown, "coordinator shutdown")
        raise

    except Exception as err:  # noqa: BLE001
        _LOGGER.error(
            "Unable to set up Videoloft entry %s (%s)",
            entry.entry_id,
            type(err).__name__,
        )
        await _async_cleanup_runtime(
            hass,
            entry,
            runtime,
            unregister_shared=registration_attempted,
            remove_runtime_data=True,
        )
        if coordinator is not None:
            await _async_run_safely(coordinator.async_shutdown, "coordinator shutdown")
        raise ConfigEntryNotReady("Unable to set up Videoloft integration") from err

    return True


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Unload a Videoloft config entry."""
    unload_ok = await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
    if not unload_ok:
        return False

    runtime = get_runtime(hass, entry.entry_id)
    if runtime is None:
        candidate = getattr(entry, "runtime_data", None)
        if isinstance(candidate, VideoloftRuntime):
            runtime = candidate

    if runtime is not None:
        await _async_cleanup_runtime(
            hass,
            entry,
            runtime,
            unregister_shared=True,
            remove_runtime_data=False,
        )
    elif not iter_runtimes(hass):
        await _async_run_safely(
            panel_module.async_unregister_panel, "panel unregister", hass
        )
        await _async_run_safely(
            ws_api_module.async_unregister_ws_api, "WS API unregister", hass
        )
        await _async_run_safely(
            webrtc_module.async_unregister_webrtc,
            "WebRTC provider unregister",
            hass,
        )

    return True


async def async_remove_entry(hass: HomeAssistant, entry: ConfigEntry) -> None:
    """Remove persisted per-entry data when an entry is deleted."""
    try:
        from .lpr import async_remove_triggers_store
    except Exception as err:  # noqa: BLE001
        _LOGGER.warning(
            "Unable to load Videoloft LPR storage helper (%s)", type(err).__name__
        )
        return

    try:
        await async_remove_triggers_store(hass, entry.entry_id)
    except Exception as err:  # noqa: BLE001
        _LOGGER.warning(
            "Unable to remove Videoloft LPR triggers for entry %s (%s)",
            entry.entry_id,
            type(err).__name__,
        )
