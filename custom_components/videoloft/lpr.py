"""LPR trigger storage, polling and matching coordinator."""

from __future__ import annotations

import asyncio
import inspect
import logging
import time
from urllib.parse import quote
from datetime import timedelta
from typing import Any, Callable

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers.storage import Store
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator

from .api import build_app_recording_url
from .const import (
    ATTR_ALERTID,
    ATTR_COLOR,
    ATTR_LICENSE_PLATE,
    ATTR_MAKE,
    ATTR_MODEL,
    ATTR_RECORDING_URL,
    ATTR_TIMESTAMP,
    DOMAIN,
    LPR_POLL_INTERVAL,
    LPR_STORAGE_KEY,
    LPR_STORAGE_VERSION,
)
from .runtime import VideoloftRuntime, get_camera, get_cameras, get_runtime

_LOGGER = logging.getLogger(__name__)

_LOOKBACK_MS = 5 * 60 * 1000
_POLL_LIMIT = 10
_CLEAR_DELAY_SECONDS = 10.0
_MAX_PROCESSED_VEHICLE_IDS = 100


def triggers_store_key(entry_id: str) -> str:
    """Return the legacy-compatible LPR trigger storage key for an entry."""
    return f"{DOMAIN}_{LPR_STORAGE_KEY}_{entry_id}"


def _resolve_entry_id(entry_or_id: str | ConfigEntry) -> str:
    """Accept either a config entry or its id for storage helpers."""
    if hasattr(entry_or_id, "entry_id"):
        return str(entry_or_id.entry_id)
    return str(entry_or_id)


def _create_store(hass: HomeAssistant, entry_id: str) -> Store:
    """Create the per-entry store with the legacy-compatible key."""
    return Store(hass, LPR_STORAGE_VERSION, triggers_store_key(entry_id))


async def async_load_triggers_store(
    hass: HomeAssistant, entry_id: str | ConfigEntry
) -> list[dict[str, Any]]:
    """Load trigger dictionaries from the per-entry store."""
    resolved = _resolve_entry_id(entry_id)
    data = await _create_store(hass, resolved).async_load()
    if not isinstance(data, list):
        return []
    return [dict(item) for item in data if isinstance(item, dict)]


async def async_save_triggers_store(
    hass: HomeAssistant,
    entry_id: str | ConfigEntry,
    triggers: list[dict[str, Any]],
) -> None:
    """Persist trigger dictionaries to the per-entry store."""
    resolved = _resolve_entry_id(entry_id)
    await _create_store(hass, resolved).async_save(list(triggers))


async def async_remove_triggers_store(
    hass: HomeAssistant, entry_id: str | ConfigEntry
) -> None:
    """Remove the per-entry LPR trigger store."""
    resolved = _resolve_entry_id(entry_id)
    await _create_store(hass, resolved).async_remove()


def _clean_field(value: Any) -> str:
    """Normalise a trigger text field to trimmed lowercase."""
    if value is None:
        return ""
    if not isinstance(value, str):
        return ""
    return value.strip().lower()


def _clean_uidd(value: Any) -> str:
    """Normalise a camera uidd to trimmed text."""
    if value is None:
        return ""
    if not isinstance(value, str):
        return ""
    return value.strip()


def _lower(value: Any) -> str:
    """Return a trimmed lowercase string for matching without logging it."""
    if not isinstance(value, str):
        return ""
    return value.strip().lower()


def _parse_vehicle_detection(detection: dict[str, Any]) -> dict[str, Any] | None:
    """Parse legacy vehicle analytics fields from one detection.

    Mirrors the public v1 LPR parser: lowercased ``licencePlate``, ``make``,
    ``model`` and ``colour``, plus ``stillTimeMs``, ``alertid`` and
    ``direction``.  Returns ``None`` when no identifying field is present.
    """
    lpr_info = {
        "license_plate": _lower(
            detection.get("licencePlate")
            if detection.get("licencePlate") is not None
            else detection.get("licensePlate")
        ),
        "make": _lower(detection.get("make")),
        "model": _lower(detection.get("model")),
        "color": _lower(detection.get("colour", detection.get("color"))),
        "timestamp": detection.get("stillTimeMs", detection.get("timestamp")),
        "alertid": detection.get("alertid"),
        "direction": _lower(detection.get("direction")) or "unknown",
    }
    if any(
        lpr_info[key]
        for key in ("license_plate", "make", "model", "color")
    ):
        return lpr_info
    return None


def _detection_uidd(detection: dict[str, Any]) -> str | None:
    """Conservatively derive the camera uidd from a detection."""
    for key in ("uidd", "camera_uidd", "cameraUidd"):
        value = detection.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
        if isinstance(value, int) and not isinstance(value, bool):
            return str(value)
    uid = detection.get("uid")
    device_id = detection.get("deviceId", detection.get("device_id"))
    if uid is not None and device_id is not None:
        uid_text = str(uid).strip()
        device_text = str(device_id).strip()
        if uid_text and device_text:
            return f"{uid_text}.{device_text}"
    return None


def _trigger_matches(
    trigger: dict[str, Any],
    vehicle: dict[str, Any],
    detection_uidd: str | None,
) -> bool:
    """Apply the legacy plate-or-make/model/color matching rules."""
    trigger_uidd = _clean_uidd(trigger.get("uidd"))
    if detection_uidd is not None and trigger_uidd and detection_uidd != trigger_uidd:
        return False

    plate = _lower(trigger.get("license_plate"))
    if plate:
        if plate == _lower(vehicle.get("license_plate")):
            return True

    make = _lower(trigger.get("make"))
    model = _lower(trigger.get("model"))
    color = _lower(trigger.get("color"))
    if make and model and color:
        if (
            make == _lower(vehicle.get("make"))
            and model == _lower(vehicle.get("model"))
            and color == _lower(vehicle.get("color"))
        ):
            return True
    return False


def _camera_logger(camera: dict[str, Any] | None) -> str | None:
    """Return a logger host from a raw camera dictionary."""
    if not isinstance(camera, dict):
        return None
    for key in ("logger", "logger_server", "loggerServer"):
        value = camera.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
    return None


def _event_id_from_detection(detection: dict[str, Any]) -> str | None:
    """Return a string event id from the supported detection fields."""
    for key in ("eventId", "event_id", "alert", "id", "alertid"):
        value = detection.get(key)
        if isinstance(value, bool) or value is None:
            continue
        if isinstance(value, int):
            return str(value)
        if isinstance(value, str) and value.strip():
            return value.strip()
    return None


def _timestamp_ms(value: Any) -> int | None:
    """Return an integer millisecond timestamp when the source value is valid."""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return int(value) if value > 0 else None
    if isinstance(value, str):
        try:
            number = float(value.strip())
        except ValueError:
            return None
        return int(number) if number > 0 else None
    return None


def _build_recording_url(
    camera_uidd: str | None,
    logger: str | None,
    event_id: str | None,
    timestamp: Any,
) -> str | None:
    """Safely build the external app recording URL via the API adapter."""
    start_ms = _timestamp_ms(timestamp)
    if not (camera_uidd and logger and event_id and start_ms):
        return None
    try:
        url = build_app_recording_url(camera_uidd, logger, event_id, start_ms)
    except Exception:
        return None
    return url if isinstance(url, str) and url else None


class LPRCoordinator(DataUpdateCoordinator[dict[str, Any] | None]):
    """Poll vehicle detections and expose the last matched LPR event."""

    def __init__(
        self,
        hass: HomeAssistant,
        entry_or_runtime: VideoloftRuntime | ConfigEntry | str | None = None,
        api: Any = None,
        *,
        runtime: VideoloftRuntime | None = None,
        clear_delay: float = _CLEAR_DELAY_SECONDS,
        clock: Callable[[], float] | None = None,
        lookback_ms: int = _LOOKBACK_MS,
        poll_limit: int = _POLL_LIMIT,
    ) -> None:
        """Initialise the coordinator from a runtime or config entry."""
        if runtime is None and not isinstance(entry_or_runtime, ConfigEntry):
            candidate = entry_or_runtime
            if (
                candidate is not None
                and hasattr(candidate, "entry_id")
                and hasattr(candidate, "api")
            ):
                runtime = candidate  # type: ignore[assignment]
                entry_or_runtime = candidate.entry_id
        if runtime is not None:
            entry_id = runtime.entry_id
            api = api if api is not None else runtime.api
            entry: ConfigEntry | None = (
                entry_or_runtime
                if isinstance(entry_or_runtime, ConfigEntry)
                else None
            )
        elif isinstance(entry_or_runtime, ConfigEntry):
            entry = entry_or_runtime
            entry_id = entry.entry_id
        elif isinstance(entry_or_runtime, str):
            entry = None
            entry_id = entry_or_runtime
        else:
            raise TypeError("LPRCoordinator requires a runtime, config entry or entry id")

        self._runtime = runtime
        self.entry = entry
        self.entry_id = entry_id
        self._api = api
        self.matched_event: dict[str, Any] | None = None
        self._triggers: list[dict[str, Any]] = []
        self._clear_task: asyncio.Task[None] | None = None
        self._processed_vehicle_ids: list[str] = []
        self._clear_delay = clear_delay
        self._clock = clock or time.time
        self._lookback_ms = lookback_ms
        self._poll_limit = poll_limit

        kwargs: dict[str, Any] = {}
        if entry is not None:
            kwargs["config_entry"] = entry
        super().__init__(
            hass,
            _LOGGER,
            name="Videoloft LPR",
            update_method=self._async_update_data,
            update_interval=timedelta(seconds=LPR_POLL_INTERVAL),
            **kwargs,
        )

    # ------------------------------------------------------------------
    # Runtime / API access
    # ------------------------------------------------------------------

    def _get_runtime(self) -> VideoloftRuntime | None:
        """Return the runtime this coordinator is bound to, if loaded."""
        if self._runtime is not None:
            return self._runtime
        if self.entry is not None:
            runtime_data = getattr(self.entry, "runtime_data", None)
            if isinstance(runtime_data, VideoloftRuntime):
                self._runtime = runtime_data
                return runtime_data
        runtime = get_runtime(self.hass, self.entry_id)
        if runtime is not None:
            self._runtime = runtime
        return runtime

    def _get_api(self) -> Any:
        """Return the API adapter from the runtime or constructor."""
        runtime = self._get_runtime()
        if runtime is not None and getattr(runtime, "api", None) is not None:
            return runtime.api
        return self._api

    # ------------------------------------------------------------------
    # Trigger access and mutations
    # ------------------------------------------------------------------

    @property
    def triggers(self) -> list[dict[str, Any]]:
        """Return a shallow copy of the configured triggers."""
        return [dict(trigger) for trigger in self._triggers]

    def list_triggers(self) -> list[dict[str, Any]]:
        """Return the configured LPR triggers."""
        return self.triggers

    async def async_list_triggers(self) -> list[dict[str, Any]]:
        """Async alias returning the configured LPR triggers."""
        return self.triggers

    get_triggers = list_triggers

    def _active_triggers(self) -> list[dict[str, Any]]:
        """Return enabled triggers that reference a camera."""
        active = []
        for trigger in self._triggers:
            if not isinstance(trigger, dict):
                continue
            if not bool(trigger.get("enabled", True)):
                continue
            if not _clean_uidd(trigger.get("uidd")):
                continue
            active.append(trigger)
        return active

    async def _save_triggers(self, triggers: list[dict[str, Any]]) -> None:
        """Persist triggers and update the in-memory copy."""
        await async_save_triggers_store(self.hass, self.entry_id, triggers)
        self._triggers = [dict(trigger) for trigger in triggers]

    async def async_add_trigger(
        self,
        uidd: Any,
        license_plate: Any = "",
        make: Any = "",
        model: Any = "",
        color: Any = "",
    ) -> list[dict[str, Any]]:
        """Validate, append and persist one trigger, returning the list."""
        uidd_clean = _clean_uidd(uidd)
        if not uidd_clean:
            raise ValueError("Camera uidd is required")
        runtime = self._get_runtime()
        if runtime is not None:
            cameras = get_cameras(runtime)
            if cameras and get_camera(runtime, uidd_clean) is None:
                raise ValueError("Unknown camera")

        plate_clean = _clean_field(license_plate)
        make_clean = _clean_field(make)
        model_clean = _clean_field(model)
        color_clean = _clean_field(color)
        if not any((plate_clean, make_clean, model_clean, color_clean)):
            raise ValueError("At least one trigger attribute is required")

        trigger = {
            "uidd": uidd_clean,
            ATTR_LICENSE_PLATE: plate_clean,
            ATTR_MAKE: make_clean,
            ATTR_MODEL: model_clean,
            ATTR_COLOR: color_clean,
            "enabled": True,
        }
        triggers = [dict(item) for item in self._triggers]
        triggers.append(trigger)
        await self._save_triggers(triggers)
        return self.list_triggers()

    add_trigger = async_add_trigger

    async def async_delete_trigger(self, index: Any) -> list[dict[str, Any]]:
        """Delete one trigger by index and return the updated list."""
        if (
            isinstance(index, bool)
            or not isinstance(index, int)
            or not 0 <= index < len(self._triggers)
        ):
            raise ValueError("Invalid trigger index")
        triggers = [dict(item) for item in self._triggers]
        triggers.pop(index)
        await self._save_triggers(triggers)
        return self.list_triggers()

    delete_trigger = async_delete_trigger

    async def async_set_trigger_enabled(
        self, index: Any, enabled: Any
    ) -> list[dict[str, Any]]:
        """Enable or disable one trigger by index and return the list."""
        if not isinstance(enabled, bool):
            raise ValueError("Enabled must be a boolean")
        if (
            isinstance(index, bool)
            or not isinstance(index, int)
            or not 0 <= index < len(self._triggers)
        ):
            raise ValueError("Invalid trigger index")
        triggers = [dict(item) for item in self._triggers]
        triggers[index]["enabled"] = enabled
        await self._save_triggers(triggers)
        return self.list_triggers()

    async_set_enabled = async_set_trigger_enabled
    set_trigger_enabled = async_set_trigger_enabled
    set_enabled = async_set_trigger_enabled

    async def async_reload_triggers(self) -> list[dict[str, Any]]:
        """Reload triggers from persistent storage."""
        self._triggers = await async_load_triggers_store(
            self.hass, self.entry_id
        )
        if not self._active_triggers():
            self._cancel_clear_task()
            self._clear_task = None
            self.matched_event = None
            self.async_set_updated_data(None)
        return self.list_triggers()

    # ------------------------------------------------------------------
    # Lifecycle and polling
    # ------------------------------------------------------------------

    async def async_setup(self) -> bool:
        """Load triggers and perform the initial poll (when active)."""
        try:
            self._triggers = await async_load_triggers_store(
                self.hass, self.entry_id
            )
        except Exception:
            self._triggers = []
            _LOGGER.debug("Failed to load LPR triggers store")
        await self.async_refresh()
        return True

    async def _async_update_data(self) -> dict[str, Any] | None:
        """Poll vehicle detections and update matched_event when a trigger hits."""
        active_triggers = self._active_triggers()
        if not active_triggers:
            return self.matched_event

        api = self._get_api()
        fetch = getattr(api, "get_vehicle_detections", None)
        if not callable(fetch):
            return self.matched_event

        uidds: list[str] = []
        for trigger in active_triggers:
            uidd = _clean_uidd(trigger.get("uidd"))
            if uidd and uidd not in uidds:
                uidds.append(uidd)
        if not uidds:
            return self.matched_event

        start_time_ms = int(
            (self._clock() - (self._lookback_ms / 1000.0)) * 1000
        )
        try:
            detections = await fetch(
                uidds, start_time_ms, limit=self._poll_limit
            )
        except Exception:
            _LOGGER.debug("Failed to fetch LPR vehicle detections")
            return self.matched_event
        if not isinstance(detections, list):
            return self.matched_event

        for detection in detections:
            if not isinstance(detection, dict):
                continue
            vehicle_id = detection.get("vehicleId", detection.get("vehicle_id"))
            vehicle_id_text = (
                str(vehicle_id)
                if vehicle_id is not None and not isinstance(vehicle_id, bool)
                else None
            )
            if (
                vehicle_id_text is not None
                and vehicle_id_text in self._processed_vehicle_ids
            ):
                continue
            parsed = _parse_vehicle_detection(detection)
            if parsed is None:
                continue
            detection_uidd = _detection_uidd(detection)
            for trigger in active_triggers:
                if not _trigger_matches(trigger, parsed, detection_uidd):
                    continue
                matched = await self._build_matched_event(
                    trigger, detection, parsed, api
                )
                self.matched_event = matched
                if vehicle_id_text is not None:
                    self._remember_vehicle_id(vehicle_id_text)
                self._schedule_clear()
                break
        return self.matched_event

    def _remember_vehicle_id(self, vehicle_id: str) -> None:
        """Remember a processed vehicle id in a bounded list."""
        if vehicle_id in self._processed_vehicle_ids:
            return
        self._processed_vehicle_ids.append(vehicle_id)
        while len(self._processed_vehicle_ids) > _MAX_PROCESSED_VEHICLE_IDS:
            self._processed_vehicle_ids.pop(0)

    async def _build_matched_event(
        self,
        trigger: dict[str, Any],
        detection: dict[str, Any],
        parsed: dict[str, Any],
        api: Any,
    ) -> dict[str, Any]:
        """Build the legacy-compatible matched event dictionary."""
        uidd = _clean_uidd(trigger.get("uidd"))
        runtime = self._get_runtime()
        camera = get_camera(runtime, uidd) if runtime is not None and uidd else None
        logger = _camera_logger(camera)
        if not logger and uidd:
            resolver = getattr(api, "get_logger_server", None)
            if callable(resolver):
                try:
                    result = resolver(uidd)
                    if inspect.isawaitable(result):
                        result = await result
                    if isinstance(result, str) and result.strip():
                        logger = result.strip()
                except Exception:
                    logger = None

        event_id = _event_id_from_detection(detection)
        recording_url = _build_recording_url(
            uidd,
            logger,
            event_id,
            parsed.get("timestamp"),
        )
        camera_name = None
        if isinstance(camera, dict):
            camera_name = camera.get("name") or camera.get("phonename")
        confidence = detection.get("confidence")
        if confidence is None:
            confidence = parsed.get("confidence")
        snapshot_url = None
        if (
            runtime is not None
            and runtime.media is not None
            and uidd
            and event_id
        ):
            try:
                token, _expires = runtime.media.issue(
                    user_id="lpr-sensor",
                    entry_id=runtime.entry_id,
                    kind="event_thumbnail",
                    camera_uidd=uidd,
                    event_id=str(event_id),
                )
                if isinstance(token, str) and token:
                    snapshot_url = (
                        "/api/videoloft/media/"
                        f"{quote(token, safe='')}/event-thumb"
                    )
            except Exception:
                snapshot_url = None
        return {
            ATTR_LICENSE_PLATE: parsed.get("license_plate", ""),
            ATTR_MAKE: parsed.get("make", ""),
            ATTR_MODEL: parsed.get("model", ""),
            ATTR_COLOR: parsed.get("color", ""),
            ATTR_TIMESTAMP: parsed.get("timestamp"),
            ATTR_ALERTID: parsed.get("alertid"),
            ATTR_RECORDING_URL: recording_url,
            "direction": parsed.get("direction", "unknown"),
            "uidd": uidd,
            "camera_name": camera_name,
            "confidence": confidence,
            "snapshot_url": snapshot_url,
        }

    def _cancel_clear_task(self) -> None:
        """Cancel any pending matched-event clear task."""
        task = self._clear_task
        if task is not None and not task.done():
            task.cancel()

    def _schedule_clear(self) -> None:
        """Schedule clearing the matched event after the short display window."""
        self._cancel_clear_task()
        self._clear_task = self.hass.async_create_task(
            self._async_clear_after_delay()
        )

    async def _async_clear_after_delay(self) -> None:
        """Clear the matched event after the configured delay."""
        try:
            await asyncio.sleep(self._clear_delay)
        except asyncio.CancelledError:
            return
        self.matched_event = None
        self.async_set_updated_data(None)

    async def async_cleanup(self) -> None:
        """Cancel pending tasks and clear in-memory LPR state."""
        task = self._clear_task
        self._cancel_clear_task()
        if task is not None:
            try:
                await task
            except (asyncio.CancelledError, Exception):
                pass
        self._clear_task = None
        self.matched_event = None
        self._processed_vehicle_ids = []
        try:
            await self.async_shutdown()
        except Exception:
            pass
