"""Binary sensor platform for the Videoloft integration."""

from __future__ import annotations

from typing import Any

from homeassistant.components.binary_sensor import (
    BinarySensorDeviceClass,
    BinarySensorEntity,
)
from homeassistant.config_entries import ConfigEntry
from homeassistant.const import EntityCategory
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from .device_info import create_device_info, get_camera_capabilities
from .runtime import (
    VideoloftRuntime,
    camera_uidd,
    get_camera,
    get_cameras,
    get_runtime,
)

_ATTR_DEVICE_ID = "device_id"


def _status_flag(value: Any) -> bool | None:
    if value is True or value == 1 or value == "1":
        return True
    if value is False or value == 0 or value == "0":
        return False
    return None


async def async_setup_entry(
    hass: HomeAssistant,
    entry: ConfigEntry,
    async_add_entities: AddEntitiesCallback,
) -> None:
    """Set up Videoloft binary sensors for a config entry."""
    runtime = get_runtime(hass, entry.entry_id)
    if runtime is None or runtime.coordinator is None:
        return

    entities: list[BinarySensorEntity] = []
    for device_data in get_cameras(runtime):
        try:
            uidd = camera_uidd(device_data)
        except (KeyError, TypeError):
            continue

        capabilities = get_camera_capabilities(device_data)
        camera_name = device_data.get("name", f"Camera {uidd}")

        entities.append(
            VideoloftConnectivitySensor(runtime, uidd, device_data, camera_name)
        )
        if "cloudRecordingEnabled" in device_data:
            entities.append(
                VideoloftCloudRecordingSensor(runtime, uidd, device_data, camera_name)
            )
        if "analyticsEnabled" in device_data:
            entities.append(
                VideoloftAnalyticsSensor(runtime, uidd, device_data, camera_name)
            )
        for sensor_type, field, suffix, icon in (
            ("ptz_control", "ptzEnabled", "PTZ Capability", "mdi:pan"),
            ("talkback", "talkbackEnabled", "Talkback Capability", "mdi:microphone"),
            ("rom", "romEnabled", "ROM Feature", "mdi:memory"),
        ):
            if field in device_data:
                entities.append(
                    VideoloftCapabilitySensor(
                        runtime, uidd, device_data, camera_name, sensor_type, field, suffix, icon
                    )
                )
        if capabilities["mainstream_live"]:
            entities.append(
                VideoloftStreamStatusSensor(runtime, uidd, device_data, camera_name)
            )

    if entities:
        async_add_entities(entities)


class VideoloftBinarySensorBase(CoordinatorEntity, BinarySensorEntity):
    """Base class for Videoloft camera diagnostic binary sensors."""

    _attr_entity_category = EntityCategory.DIAGNOSTIC

    def __init__(
        self,
        runtime: VideoloftRuntime,
        uidd: str,
        device_data: dict[str, Any],
        sensor_type: str,
        name: str,
        icon: str,
        device_class: BinarySensorDeviceClass | None,
    ) -> None:
        """Initialize the binary sensor."""
        super().__init__(runtime.coordinator)
        self._runtime = runtime
        self._uidd = uidd
        self._sensor_type = sensor_type
        self._attr_unique_id = f"videoloft_{sensor_type}_{uidd}"
        self._attr_name = name
        self._attr_icon = icon
        self._attr_device_class = device_class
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
    def extra_state_attributes(self) -> dict[str, Any]:
        """Return legacy base attributes."""
        return {_ATTR_DEVICE_ID: self._uidd}


class VideoloftCapabilitySensor(VideoloftBinarySensorBase):
    """Read-only report of a capability; no unsupported device control."""

    def __init__(
        self, runtime: VideoloftRuntime, uidd: str, device_data: dict[str, Any],
        camera_name: str, sensor_type: str, field: str, suffix: str, icon: str,
    ) -> None:
        super().__init__(
            runtime, uidd, device_data, sensor_type, f"{camera_name} {suffix}", icon, None
        )
        self._field = field

    @property
    def is_on(self) -> bool | None:
        return _status_flag((self._device_data or {}).get(self._field))


class VideoloftConnectivitySensor(VideoloftBinarySensorBase):
    """Binary sensor for camera connectivity status."""

    def __init__(
        self,
        runtime: VideoloftRuntime,
        uidd: str,
        device_data: dict[str, Any],
        camera_name: str,
    ) -> None:
        """Initialize the connectivity sensor."""
        super().__init__(
            runtime,
            uidd,
            device_data,
            "connectivity",
            f"{camera_name} Connectivity",
            "mdi:wifi",
            BinarySensorDeviceClass.CONNECTIVITY,
        )

    @property
    def is_on(self) -> bool:
        """Return True if the camera reports a mainstream live connection."""
        return bool((self._device_data or {}).get("mainstreamLive", 0))

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        """Return legacy connectivity attributes."""
        data = self._device_data or {}
        attrs = super().extra_state_attributes
        attrs.update(
            {
                "logger_server": data.get("logger", ""),
                "last_logger_time": data.get("lastLogger", ""),
                "local_live_hosts": data.get("localLiveHosts", []),
            }
        )
        return attrs


class VideoloftCloudRecordingSensor(VideoloftBinarySensorBase):
    """Binary sensor for cloud recording status."""

    def __init__(
        self,
        runtime: VideoloftRuntime,
        uidd: str,
        device_data: dict[str, Any],
        camera_name: str,
    ) -> None:
        """Initialize the cloud recording sensor."""
        super().__init__(
            runtime,
            uidd,
            device_data,
            "cloud_recording",
            f"{camera_name} Cloud Recording",
            "mdi:cloud-upload",
            BinarySensorDeviceClass.RUNNING,
        )

    @property
    def is_on(self) -> bool | None:
        """Report the actual flag; missing data is not a confirmed disabled state."""
        return _status_flag((self._device_data or {}).get("cloudRecordingEnabled"))

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        """Return legacy cloud recording attributes."""
        data = self._device_data or {}
        attrs = super().extra_state_attributes
        attrs.update(
            {
                "recorded_stream_name": data.get("recordedStreamName", ""),
                "recording_resolution": data.get("recordingResolution", ""),
            }
        )
        return attrs


class VideoloftAnalyticsSensor(VideoloftBinarySensorBase):
    """Binary sensor for analytics status."""

    def __init__(
        self,
        runtime: VideoloftRuntime,
        uidd: str,
        device_data: dict[str, Any],
        camera_name: str,
    ) -> None:
        """Initialize the analytics sensor."""
        super().__init__(
            runtime,
            uidd,
            device_data,
            "analytics",
            f"{camera_name} Analytics",
            "mdi:brain",
            BinarySensorDeviceClass.RUNNING,
        )

    @property
    def is_on(self) -> bool | None:
        """Report the actual flag; missing data is not a confirmed disabled state."""
        return _status_flag((self._device_data or {}).get("analyticsEnabled"))

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        """Return legacy analytics attributes."""
        data = self._device_data or {}
        attrs = super().extra_state_attributes
        attrs.update({"analytics_scheme": data.get("analyticsScheme", "")})
        return attrs


class VideoloftStreamStatusSensor(VideoloftBinarySensorBase):
    """Binary sensor for live stream status."""

    def __init__(
        self,
        runtime: VideoloftRuntime,
        uidd: str,
        device_data: dict[str, Any],
        camera_name: str,
    ) -> None:
        """Initialize the live stream status sensor."""
        super().__init__(
            runtime,
            uidd,
            device_data,
            "stream_status",
            f"{camera_name} Live Stream",
            "mdi:video",
            BinarySensorDeviceClass.RUNNING,
        )

    @property
    def is_on(self) -> bool:
        """Return True if the camera reports a live stream."""
        return bool((self._device_data or {}).get("mainstreamLive", 0))

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        """Return legacy live stream attributes."""
        data = self._device_data or {}
        attrs = super().extra_state_attributes
        attrs.update(
            {
                "video_codec": data.get("videoCodec", ""),
                "wowza_server": data.get("wowza", ""),
            }
        )
        return attrs
