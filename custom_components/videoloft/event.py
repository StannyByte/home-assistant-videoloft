"""Home Assistant event platform for Videoloft account events."""

from __future__ import annotations

import logging
import time
from collections import deque
from datetime import timedelta
from typing import Any

from homeassistant.components.event import EventEntity
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.entity import DeviceInfo
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.helpers.update_coordinator import (
    CoordinatorEntity,
    DataUpdateCoordinator,
)

from .const import (
    DOMAIN,
    EVENT_BUS_EVENT,
    EVENT_POLL_INTERVAL,
    EVENT_TYPES,
)
from .events import extract_source_event, primary_event_type
from .runtime import get_camera, get_runtime, VideoloftRuntime

_LOGGER = logging.getLogger(__name__)

_POLL_LIMIT = 20
_MAX_SEEN_IDS = 500
_POLL_LOOKBACK_MS = 15 * 60 * 1000


def _camera_name(
    runtime: VideoloftRuntime, camera_uidd: str | None, source_name: str | None
) -> str:
    """Resolve a display camera name from runtime data or event fields."""
    if camera_uidd:
        camera = get_camera(runtime, camera_uidd)
        if isinstance(camera, dict):
            for key in ("phonename", "name"):
                value = camera.get(key)
                if isinstance(value, str) and value.strip():
                    return value.strip()
    if source_name:
        return source_name
    return "Unknown camera"


class VideoloftEventCoordinator(
    DataUpdateCoordinator[list[dict[str, Any]]]
):
    """Poll recent account events and identify unseen valid events once."""

    def __init__(
        self,
        hass: HomeAssistant,
        runtime: VideoloftRuntime,
        entry: ConfigEntry | None = None,
    ) -> None:
        """Initialise the account event poller."""
        kwargs: dict[str, Any] = {}
        if entry is not None:
            kwargs["config_entry"] = entry
        super().__init__(
            hass,
            _LOGGER,
            name="Videoloft Events",
            update_method=self._async_update_data,
            update_interval=timedelta(
                seconds=(
                    runtime.extra.get("event_poll_interval", EVENT_POLL_INTERVAL)
                    if isinstance(runtime.extra, dict)
                    else EVENT_POLL_INTERVAL
                )
            ),
            **kwargs,
        )
        self.runtime = runtime
        self._seeded = False
        self._seen: set[str] = set()
        self._seen_order: deque[str] = deque()
        self.last_new_events: list[dict[str, Any]] = []
        self.update_seq = 0

    def _remember_seen(self, event_id: str) -> None:
        """Remember an event id with a bounded insertion order."""
        if event_id in self._seen:
            return
        self._seen.add(event_id)
        self._seen_order.append(event_id)
        while len(self._seen_order) > _MAX_SEEN_IDS:
            old = self._seen_order.popleft()
            self._seen.discard(old)

    def pop_new_events(self) -> list[dict[str, Any]]:
        """Return and clear the new events found by the latest refresh."""
        events = self.last_new_events
        self.last_new_events = []
        return events

    async def _fetch_events(self) -> list[dict[str, Any]] | None:
        """Fetch and normalise recent events; ``None`` on fetch failure."""
        if getattr(self.runtime.api, "supports_batch_events", False):
            from .events import async_get_events

            now = int(time.time() * 1000)
            try:
                result = await async_get_events(
                    self.runtime,
                    start_ms=now - _POLL_LOOKBACK_MS,
                    end_ms=now,
                    limit=50,
                    user_id=None,
                )
            except Exception:
                _LOGGER.debug("Failed to fetch recent logger events")
                return None
            rows = result.get("events") if isinstance(result, dict) else None
            if not isinstance(rows, list):
                return None
            events: list[dict[str, Any]] = []
            for row in rows:
                if not isinstance(row, dict) or not row.get("id") or not row.get("start_ms"):
                    continue
                labels = list(row.get("labels") or [])
                events.append(
                    {
                        "id": str(row["id"]),
                        "camera_uidd": row.get("camera_uidd"),
                        "camera_name": row.get("camera_name") or "Unknown camera",
                        "start_ms": row["start_ms"],
                        "end_ms": row.get("end_ms"),
                        "duration_ms": row.get("duration_ms"),
                        "labels": labels,
                        "primary_type": primary_event_type(labels),
                    }
                )
            return events

        fetch = getattr(self.runtime.api, "get_last_events", None)
        if not callable(fetch):
            return None
        try:
            raw_events = await fetch(_POLL_LIMIT)
        except Exception:
            _LOGGER.debug("Failed to fetch latest events for event platform")
            return None
        if not isinstance(raw_events, list):
            return None

        events = []
        for raw in raw_events:
            if not isinstance(raw, dict):
                continue
            extracted = extract_source_event(raw)
            if extracted is None:
                continue
            labels = list(extracted["labels"])
            events.append(
                {
                    "id": extracted["id"],
                    "camera_uidd": extracted["camera_uidd"],
                    "camera_name": _camera_name(
                        self.runtime,
                        extracted["camera_uidd"],
                        extracted["camera_name"],
                    ),
                    "start_ms": extracted["start_ms"],
                    "end_ms": extracted["end_ms"],
                    "duration_ms": extracted["duration_ms"],
                    "labels": labels,
                    "primary_type": primary_event_type(labels),
                }
            )
        return events

    async def _async_update_data(self) -> list[dict[str, Any]]:
        """Poll the API, seed on first success, then report only new events."""
        events = await self._fetch_events()
        if events is None:
            return self.data if isinstance(self.data, list) else []

        self.update_seq += 1
        if not self._seeded:
            for event in events:
                self._remember_seen(event["id"])
            self._seeded = True
            self.last_new_events = []
            return events

        new_events: list[dict[str, Any]] = []
        for event in events:
            if event["id"] in self._seen:
                continue
            self._remember_seen(event["id"])
            new_events.append(event)
        new_events.sort(key=lambda item: (item["start_ms"], item["id"]))
        self.last_new_events = new_events
        return events


class VideoloftEventEntity(
    CoordinatorEntity[VideoloftEventCoordinator], EventEntity
):
    """Account-level HA event entity for new Videoloft cloud events."""

    _attr_name = "Videoloft Event"
    _attr_event_types = list(EVENT_TYPES)

    def __init__(
        self,
        coordinator: VideoloftEventCoordinator,
        entry: ConfigEntry,
    ) -> None:
        """Initialise the account event entity."""
        super().__init__(coordinator)
        self._entry = entry
        self._attr_unique_id = f"videoloft_event_{entry.entry_id}"
        self._attr_device_info = DeviceInfo(
            identifiers={(DOMAIN, f"account_{entry.entry_id}")},
            name="Videoloft",
            manufacturer="Videoloft",
        )

    @staticmethod
    def _event_attributes(event: dict[str, Any]) -> dict[str, Any]:
        """Build non-sensitive event attributes for triggers and bus events."""
        return {
            "event_id": event["id"],
            "camera_uidd": event["camera_uidd"],
            "camera_name": event["camera_name"],
            "start_ms": event["start_ms"],
            "end_ms": event["end_ms"],
            "duration_ms": event["duration_ms"],
            "labels": list(event["labels"]),
        }

    def _new_events_since_last_update(self) -> list[dict[str, Any]]:
        """Return new events once per coordinator update generation."""
        seq = getattr(self.coordinator, "update_seq", 0)
        if seq == getattr(self, "_last_update_seq", -1):
            return []
        self._last_update_seq = seq
        return list(getattr(self.coordinator, "last_new_events", []))

    @callback
    def _handle_coordinator_update(self) -> None:
        """Trigger the HA event entity and bus once per new valid event."""
        new_events = self._new_events_since_last_update()
        for event in new_events:
            attrs = self._event_attributes(event)
            event_type = event.get("primary_type") or primary_event_type(
                event.get("labels")
            )
            if event_type not in self.event_types:
                event_type = "unknown"
            self._trigger_event(event_type, attrs)
            self.async_write_ha_state()
            # The event entity sets event_type itself; automation bus events
            # need it explicitly, including all recognized labels.
            event_types = sorted({primary_event_type([label]) for label in attrs["labels"]} - {"unknown"})
            self.hass.bus.async_fire(EVENT_BUS_EVENT, {
                **attrs, "event_type": event_type, "event_types": event_types or [event_type],
            })
        if not new_events:
            self.async_write_ha_state()

    async def async_added_to_hass(self) -> None:
        """Track coordinator generation without firing seeded events."""
        await super().async_added_to_hass()
        self._last_update_seq = getattr(self.coordinator, "update_seq", 0)


class VideoloftCameraEventEntity(
    CoordinatorEntity[VideoloftEventCoordinator], EventEntity
):
    """Per-camera HA event entity for new Videoloft events."""

    _attr_event_types = list(EVENT_TYPES)

    def __init__(
        self,
        coordinator: VideoloftEventCoordinator,
        entry: ConfigEntry,
        uidd: str,
        camera_data: dict[str, Any],
    ) -> None:
        """Initialise one camera event entity."""
        super().__init__(coordinator)
        from .device_info import create_device_info

        self._entry = entry
        self._uidd = uidd
        camera_name = (
            camera_data.get("name")
            or camera_data.get("phonename")
            or f"Camera {uidd}"
        )
        self._attr_name = f"{camera_name} Event"
        self._attr_unique_id = f"videoloft_camera_event_{uidd}"
        self._attr_device_info = create_device_info(uidd, camera_data)
        self._last_update_seq = getattr(coordinator, "update_seq", 0)

    @callback
    def _handle_coordinator_update(self) -> None:
        """Trigger only new events belonging to this camera."""
        seq = getattr(self.coordinator, "update_seq", 0)
        if seq == self._last_update_seq:
            return
        self._last_update_seq = seq
        new_events = [
            event
            for event in getattr(self.coordinator, "last_new_events", [])
            if event.get("camera_uidd") == self._uidd
        ]
        for event in new_events:
            attrs = VideoloftEventEntity._event_attributes(event)
            event_type = event.get("primary_type") or primary_event_type(
                event.get("labels")
            )
            if event_type not in self.event_types:
                event_type = "unknown"
            self._trigger_event(event_type, attrs)
            self.async_write_ha_state()
        if not new_events:
            self.async_write_ha_state()


async def async_get_event_coordinator(
    hass: HomeAssistant,
    entry: ConfigEntry,
    runtime: VideoloftRuntime,
) -> VideoloftEventCoordinator:
    """Create/seed the shared event coordinator once per runtime."""
    existing = runtime.extra.get("event_coordinator")
    if isinstance(existing, VideoloftEventCoordinator):
        return existing
    coordinator = VideoloftEventCoordinator(hass, runtime, entry)
    await coordinator.async_refresh()
    runtime.extra["event_coordinator"] = coordinator
    cleanups = runtime.extra.setdefault("cleanups", [])
    if not isinstance(cleanups, list):
        cleanups = []
        runtime.extra["cleanups"] = cleanups

    async def _async_cleanup() -> None:
        """Stop the event poller when the config entry unloads."""
        await coordinator.async_shutdown()

    cleanups.append(_async_cleanup)
    return coordinator


async def async_setup_entry(
    hass: HomeAssistant,
    entry: ConfigEntry,
    async_add_entities: AddEntitiesCallback,
) -> None:
    """Set up the account and per-camera Videoloft event entities."""
    runtime = get_runtime(hass, entry.entry_id)
    if runtime is None:
        return

    coordinator = await async_get_event_coordinator(hass, entry, runtime)
    entities: list[EventEntity] = [VideoloftEventEntity(coordinator, entry)]
    from .runtime import camera_uidd, get_cameras

    for camera_data in get_cameras(runtime):
        if not isinstance(camera_data, dict):
            continue
        try:
            uidd = camera_uidd(camera_data)
        except (KeyError, TypeError):
            continue
        entities.append(
            VideoloftCameraEventEntity(coordinator, entry, uidd, camera_data)
        )
    async_add_entities(entities)
