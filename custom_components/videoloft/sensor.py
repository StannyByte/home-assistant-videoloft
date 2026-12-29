"""Sensor platform for the Videoloft integration."""

from __future__ import annotations

from datetime import datetime, timezone
import logging
import json
from typing import Any

from homeassistant.components.sensor import (
    SensorDeviceClass,
    SensorEntity,
)
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.const import EntityCategory
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from .const import (
    ATTR_ALERTID,
    ATTR_COLOR,
    ATTR_LICENSE_PLATE,
    ATTR_MAKE,
    ATTR_MODEL,
    ATTR_RECORDING_URL,
    ATTR_TIMESTAMP,
    ICON_CAMERA,
    ICON_LPR_SENSOR,
)
from .device_info import create_device_info
from .runtime import (
    VideoloftRuntime,
    camera_uidd,
    get_camera,
    get_cameras,
    get_runtime,
)

_LOGGER = logging.getLogger(__name__)


async def async_setup_entry(
    hass: HomeAssistant,
    entry: ConfigEntry,
    async_add_entities: AddEntitiesCallback,
) -> None:
    """Set up Videoloft status and LPR sensors for a config entry."""
    runtime = get_runtime(hass, entry.entry_id)
    if runtime is None or runtime.coordinator is None:
        return

    entities: list[SensorEntity] = []
    for device_data in get_cameras(runtime):
        try:
            uidd = camera_uidd(device_data)
        except (KeyError, TypeError):
            continue
        entities.append(VideoloftStatusSensor(runtime, uidd, device_data))
        # Former selects were never backed by a writable API. Preserve their
        # source values as actual read-only diagnostic sensors instead.
        entities.append(VideoloftCameraSettingSensor(runtime, uidd, device_data, "video_codec", "videoCodec", "Video Codec", "mdi:file-video"))
        if "analyticsScheme" in device_data or "analyticsEnabled" in device_data:
            entities.append(VideoloftCameraSettingSensor(runtime, uidd, device_data, "analytics_scheme", "analyticsScheme", "Analytics Scheme", "mdi:brain"))
        event_coordinator = runtime.extra.get("event_coordinator")
        if event_coordinator is not None:
            entities.append(
                VideoloftLastEventSensor(runtime, uidd, device_data, event_coordinator)
            )

    if runtime.lpr is not None:
        entities.append(VideoloftLPRSensor(runtime, entry))

    if entities:
        async_add_entities(entities)


class VideoloftStatusSensor(CoordinatorEntity, SensorEntity):
    """Representation of a Videoloft camera status sensor."""

    _attr_icon = ICON_CAMERA

    def __init__(
        self,
        runtime: VideoloftRuntime,
        uidd: str,
        device_data: dict[str, Any],
    ) -> None:
        """Initialize the camera status sensor."""
        super().__init__(runtime.coordinator)
        self._runtime = runtime
        self._uidd = uidd
        self._attr_unique_id = f"videoloft_status_{uidd}"
        self._attr_name = f"{device_data.get('phonename', 'Camera')} Status"
        self._attr_device_info = create_device_info(uidd, device_data)

    @property
    def _device_data(self) -> dict[str, Any] | None:
        """Return the latest raw camera data from the coordinator."""
        return get_camera(self._runtime, self._uidd)

    @property
    def available(self) -> bool:
        """Return whether the camera is still present and the coordinator healthy."""
        return super().available and self._device_data is not None

    @property
    def native_value(self) -> str | None:
        """Return the camera status when the camera is listed."""
        return "online" if self._device_data is not None else None

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        """Return legacy status attributes for existing automations."""
        data = self._device_data
        if data is None:
            return {}
        return {
            "model": data.get("model"),
            "resolution": data.get("recordingResolution"),
            "mac_address": data.get("macAddress"),
            "cloud_recording": data.get("cloudRecordingEnabled"),
            "ptz_capabilities": data.get("ptzEnabled"),
            "audio_enabled": data.get("audioEnabled"),
            "analytics_enabled": data.get("analyticsEnabled"),
        }


class VideoloftCameraSettingSensor(CoordinatorEntity, SensorEntity):
    """Report a camera setting without implying it can be changed."""

    _attr_entity_category = EntityCategory.DIAGNOSTIC

    def __init__(self, runtime: VideoloftRuntime, uidd: str, device_data: dict[str, Any], sensor_type: str, field: str, suffix: str, icon: str) -> None:
        super().__init__(runtime.coordinator)
        self._runtime = runtime
        self._uidd = uidd
        self._field = field
        self._attr_unique_id = f"videoloft_{sensor_type}_{uidd}"
        self._attr_name = f"{device_data.get('name') or device_data.get('phonename') or f'Camera {uidd}'} {suffix}"
        self._attr_icon = icon
        self._attr_device_info = create_device_info(uidd, device_data)

    @property
    def available(self) -> bool:
        return super().available and get_camera(self._runtime, self._uidd) is not None

    @property
    def native_value(self) -> str | None:
        data = get_camera(self._runtime, self._uidd) or {}
        value = data.get(self._field)
        if self._field == "analyticsScheme" and isinstance(value, str):
            try:
                decoded = json.loads(value)
            except ValueError:
                decoded = value
            value = decoded
        if isinstance(value, (list, tuple)):
            value = ", ".join(item.strip() for item in value if isinstance(item, str) and item.strip())
        if not isinstance(value, str) or not value.strip():
            return None
        return value.strip()[:255]

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        return {"device_id": self._uidd}


class VideoloftLastEventSensor(CoordinatorEntity, SensorEntity):
    """Timestamp sensor for the latest known event on one camera."""

    _attr_icon = "mdi:history"
    _attr_device_class = SensorDeviceClass.TIMESTAMP

    def __init__(
        self,
        runtime: VideoloftRuntime,
        uidd: str,
        device_data: dict[str, Any],
        event_coordinator: Any,
    ) -> None:
        """Initialise the per-camera last event sensor."""
        super().__init__(event_coordinator)
        self._runtime = runtime
        self._uidd = uidd
        self._attr_unique_id = f"videoloft_last_event_{uidd}"
        self._attr_name = (
            f"{device_data.get('name') or device_data.get('phonename') or 'Camera'} "
            "Last Event"
        )
        self._attr_device_info = create_device_info(uidd, device_data)

    def _latest_event(self) -> dict[str, Any] | None:
        """Return the newest event for this camera from coordinator data."""
        data = getattr(self.coordinator, "data", None)
        if not isinstance(data, list):
            return None
        latest: dict[str, Any] | None = None
        for event in data:
            if not isinstance(event, dict):
                continue
            if event.get("camera_uidd") != self._uidd:
                continue
            if not isinstance(event.get("start_ms"), (int, float)):
                continue
            if latest is None or event["start_ms"] > latest["start_ms"]:
                latest = event
        return latest

    @property
    def native_value(self) -> datetime | None:
        """Return the exact latest event timestamp."""
        event = self._latest_event()
        if not event:
            return None
        try:
            return datetime.fromtimestamp(
                event["start_ms"] / 1000, tz=timezone.utc
            )
        except (ValueError, TypeError, OverflowError):
            return None

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        """Return source-faithful details of the latest event."""
        event = self._latest_event()
        if not event:
            return {}
        return {
            "event_id": event.get("id"),
            "event_type": event.get("primary_type") or event.get("event_type"),
            "labels": list(event.get("labels") or []),
            "end_ms": event.get("end_ms"),
            "duration_ms": event.get("duration_ms"),
        }


class VideoloftLPRSensor(CoordinatorEntity, SensorEntity):
    """Sensor representing the most recent matched LPR event."""

    _attr_icon = ICON_LPR_SENSOR
    _attr_device_class = SensorDeviceClass.TIMESTAMP
    # Short-lived tokens/links should not be persisted into recorder history.
    _unrecorded_attributes = frozenset({ATTR_RECORDING_URL, "snapshot_url"})

    def __init__(self, runtime: VideoloftRuntime, entry: ConfigEntry) -> None:
        """Initialize the LPR matched event sensor."""
        super().__init__(runtime.lpr)
        self._runtime = runtime
        self._attr_unique_id = f"videoloft_lpr_matched_event_{entry.entry_id}"
        self._attr_name = "Videoloft LPR Matched Event"

    @property
    def _matched_event(self) -> dict[str, Any] | None:
        """Return the current matched event from the LPR coordinator."""
        matched_event = getattr(self.coordinator, "matched_event", None)
        return matched_event if isinstance(matched_event, dict) else None

    @property
    def native_value(self) -> datetime | None:
        """Return the matched event timestamp as a timezone-aware UTC datetime."""
        matched_event = self._matched_event
        if not matched_event or not (timestamp_ms := matched_event.get(ATTR_TIMESTAMP)):
            return None
        try:
            return datetime.fromtimestamp(timestamp_ms / 1000, tz=timezone.utc)
        except (ValueError, TypeError, OverflowError):
            _LOGGER.debug("Ignoring invalid LPR event timestamp")
            return None

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        """Return legacy LPR attributes for existing automations."""
        matched_event = self._matched_event
        if not matched_event:
            return {}
        attrs = {
            ATTR_LICENSE_PLATE: matched_event.get(ATTR_LICENSE_PLATE),
            ATTR_MAKE: matched_event.get(ATTR_MAKE),
            ATTR_MODEL: matched_event.get(ATTR_MODEL),
            ATTR_COLOR: matched_event.get(ATTR_COLOR),
            ATTR_ALERTID: matched_event.get(ATTR_ALERTID),
            ATTR_RECORDING_URL: matched_event.get(ATTR_RECORDING_URL),
            "direction": matched_event.get("direction"),
            "uidd": matched_event.get("uidd"),
            "camera_name": matched_event.get("camera_name"),
            "confidence": matched_event.get("confidence"),
            "snapshot_url": matched_event.get("snapshot_url"),
        }
        return {key: value for key, value in attrs.items() if value is not None}
