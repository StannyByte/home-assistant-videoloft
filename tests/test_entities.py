"""Focused tests for Videoloft device info helpers and entity platforms."""

from __future__ import annotations

from datetime import datetime, timezone
import logging
import types
from typing import Any

from homeassistant.components.binary_sensor import BinarySensorDeviceClass
from homeassistant.components.sensor import SensorDeviceClass
from homeassistant.const import EntityCategory
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.device_registry import CONNECTION_NETWORK_MAC, DeviceInfo
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator
import pytest
from pytest_homeassistant_custom_component.common import MockConfigEntry, MockEntityPlatform

from custom_components.videoloft import binary_sensor, select, sensor, switch
from custom_components.videoloft.const import (
    ATTR_ALERTID,
    ATTR_COLOR,
    ATTR_LICENSE_PLATE,
    ATTR_MAKE,
    ATTR_MODEL,
    ATTR_RECORDING_URL,
    ATTR_TIMESTAMP,
    DOMAIN,
)
from custom_components.videoloft.device_info import (
    create_device_info,
    get_camera_capabilities,
    get_network_info,
    get_technical_specs,
)
from custom_components.videoloft.runtime import VideoloftRuntime

_LOGGER = logging.getLogger(__name__)
ENTRY_ID = "entry-synthetic"
UIDD = "acct.cam1"
UNSUPPORTED_CONTROL = "This control is not supported by the verified API"


def _synthetic_camera(**overrides: Any) -> dict[str, Any]:
    """Return an invented camera dict with no real account data."""
    data: dict[str, Any] = {
        "uid": "acct",
        "id": "cam1",
        "name": "Test Camera",
        "phonename": "Test Phone",
        "model": "SYNTH-MODEL",
        "recordingResolution": "1080p",
        "macAddress": "02:00:00:00:00:01",
        "cloudRecordingEnabled": 1,
        "ptzEnabled": 1,
        "talkbackEnabled": 1,
        "audioEnabled": 1,
        "romEnabled": 1,
        "analyticsEnabled": 1,
        "analyticsScheme": "lpr-night",
        "videoCodec": "h265",
        "mainstreamLive": 1,
        "cloudAdapterVersion": "9.9.9-synthetic",
        "cameraId": "SYNTH-CAMERA-1",
        "logger": "logger.example.invalid",
        "wowza": "wowza.example.invalid",
        "recordedStreamName": "stream-synthetic",
        "localLiveId": "local-synthetic",
        "localLiveHosts": ["192.0.2.10"],
        "cloudAdapterId": "adapter-synthetic",
        "lastLogger": "logger.example.invalid",
        "timeZoneName": "UTC",
        "tags": ["Front Door"],
    }
    data.update(overrides)
    return data


def _entry_for_coordinator() -> MockConfigEntry:
    """Return a synthetic entry to bind test coordinators to."""
    return MockConfigEntry(domain=DOMAIN, entry_id=ENTRY_ID)


class _FakeCameraCoordinator(DataUpdateCoordinator[list[dict[str, Any]]]):
    """Minimal camera-list coordinator for entity tests."""

    def __init__(self, hass: HomeAssistant, cameras: list[dict[str, Any]]) -> None:
        super().__init__(
            hass,
            _LOGGER,
            config_entry=_entry_for_coordinator(),
            name="test_videoloft_cameras",
            update_interval=None,
        )
        self.data = cameras


class _FakeLPRCoordinator(DataUpdateCoordinator[Any]):
    """Minimal LPR coordinator matching the runtime.lpr contract."""

    def __init__(self, hass: HomeAssistant) -> None:
        super().__init__(
            hass,
            _LOGGER,
            config_entry=_entry_for_coordinator(),
            name="test_videoloft_lpr",
            update_interval=None,
        )
        self.data = None
        self.matched_event: dict[str, Any] | None = None

    def publish_matched_event(self, matched_event: dict[str, Any] | None) -> None:
        """Set matched_event and notify listeners like the real coordinator."""
        self.matched_event = matched_event
        self.async_set_updated_data(matched_event)


@pytest.fixture
def synthetic_entry() -> MockConfigEntry:
    """Return a synthetic config entry."""
    return MockConfigEntry(
        domain=DOMAIN,
        entry_id=ENTRY_ID,
        unique_id="test@example.invalid",
        data={},
        options={},
    )


def _install_runtime(
    hass: HomeAssistant,
    cameras: list[dict[str, Any]],
) -> tuple[VideoloftRuntime, _FakeCameraCoordinator, _FakeLPRCoordinator]:
    """Install a fake Videoloft runtime into hass.data."""
    coordinator = _FakeCameraCoordinator(hass, cameras)
    lpr = _FakeLPRCoordinator(hass)
    runtime = VideoloftRuntime(
        entry_id=ENTRY_ID,
        api=types.SimpleNamespace(),
        coordinator=coordinator,
        lpr=lpr,
    )
    hass.data.setdefault(DOMAIN, {})[ENTRY_ID] = runtime
    return runtime, coordinator, lpr


async def _set_up_platform(
    module: Any,
    hass: HomeAssistant,
    entry: MockConfigEntry,
) -> list[Any]:
    """Run a platform's async_setup_entry and capture added entities."""
    added: list[Any] = []

    def _add_entities(new_entities: list[Any]) -> None:
        added.extend(new_entities)

    await module.async_setup_entry(hass, entry, _add_entities)
    return added


def test_device_info_helpers() -> None:
    """Device info preserves legacy identifiers and attributes."""
    camera = _synthetic_camera(tags=["Front Door", "Outdoor"])
    info = create_device_info(UIDD, camera)

    assert isinstance(info, dict)
    assert info["identifiers"] == {(DOMAIN, UIDD)}
    assert info["name"] == "Test Camera"
    assert info["manufacturer"] == "Videoloft"
    assert info["model"] == "SYNTH-MODEL"
    assert info["sw_version"] == "9.9.9-synthetic"
    assert info["hw_version"] == "1080p"
    assert info["serial_number"] == "SYNTH-CAMERA-1"
    assert info["configuration_url"] == "https://logger.example.invalid"
    assert info["connections"] == {(CONNECTION_NETWORK_MAC, "02:00:00:00:00:01")}
    assert info["suggested_area"] == "Front"

    # Missing optional fields fall back to the legacy values.
    minimal = {"uid": "acct", "id": "cam2"}
    minimal_info = create_device_info("acct.cam2", minimal)
    assert minimal_info["name"] == "Camera acct.cam2"
    assert minimal_info["model"] == "Unknown Model"
    assert minimal_info["serial_number"] == "acct.cam2"
    assert minimal_info["configuration_url"] is None
    assert minimal_info["connections"] == set()
    assert minimal_info["suggested_area"] is None
    assert minimal_info["sw_version"] is None
    assert minimal_info["hw_version"] is None

    # Phonename fallback and unknown tag behaviour.
    phonename_only = create_device_info(
        "acct.cam3",
        {"phonename": "Phone Only", "tags": ["Side Yard"]},
    )
    assert phonename_only["name"] == "Phone Only"
    assert phonename_only["suggested_area"] == "Side Yard"

    assert get_camera_capabilities(camera) == {
        "ptz": True,
        "talkback": True,
        "audio": True,
        "rom": True,
        "analytics": True,
        "cloud_recording": True,
        "mainstream_live": True,
    }
    assert get_camera_capabilities({}) == {
        "ptz": False,
        "talkback": False,
        "audio": False,
        "rom": False,
        "analytics": False,
        "cloud_recording": False,
        "mainstream_live": False,
    }
    assert get_technical_specs(camera) == {
        "recording_resolution": "1080p",
        "video_codec": "h265",
        "analytics_scheme": "lpr-night",
        "timezone": "UTC",
        "cloud_adapter_version": "9.9.9-synthetic",
        "model": "SYNTH-MODEL",
    }
    assert get_technical_specs({}) == {
        "recording_resolution": "Unknown",
        "video_codec": "Unknown",
        "analytics_scheme": "Unknown",
        "timezone": "Unknown",
        "cloud_adapter_version": "Unknown",
        "model": "Unknown",
    }
    assert get_network_info(camera) == {
        "logger_server": "logger.example.invalid",
        "wowza_server": "wowza.example.invalid",
        "recorded_stream_name": "stream-synthetic",
        "local_live_id": "local-synthetic",
        "local_live_hosts": ["192.0.2.10"],
        "mac_address": "02:00:00:00:00:01",
        "camera_id": "SYNTH-CAMERA-1",
        "cloud_adapter_id": "adapter-synthetic",
    }
    assert get_network_info({}) == {
        "logger_server": "",
        "wowza_server": "",
        "recorded_stream_name": "",
        "local_live_id": "",
        "local_live_hosts": [],
        "mac_address": "",
        "camera_id": "",
        "cloud_adapter_id": "",
    }


async def test_status_sensor_contract_and_coordinator_updates(
    hass: HomeAssistant,
    synthetic_entry: MockConfigEntry,
) -> None:
    """Status sensor preserves unique_id, name, attributes and tracks updates."""
    camera = _synthetic_camera()
    _, coordinator, _ = _install_runtime(hass, [camera])

    entities = await _set_up_platform(sensor, hass, synthetic_entry)
    status_sensors = [e for e in entities if e.unique_id.startswith("videoloft_status_")]
    assert len(status_sensors) == 1
    entity = status_sensors[0]

    assert entity.unique_id == f"videoloft_status_{UIDD}"
    assert entity.name == "Test Phone Status"
    assert entity.icon == "mdi:cctv"
    assert entity.device_class is None
    assert entity.entity_category is None
    assert entity.should_poll is False
    assert entity.device_info["identifiers"] == {(DOMAIN, UIDD)}
    assert entity.device_info["manufacturer"] == "Videoloft"
    assert entity.available is True
    assert entity.native_value == "online"
    assert entity.extra_state_attributes == {
        "model": "SYNTH-MODEL",
        "resolution": "1080p",
        "mac_address": "02:00:00:00:00:01",
        "cloud_recording": 1,
        "ptz_capabilities": 1,
        "audio_enabled": 1,
        "analytics_enabled": 1,
    }

    # Coordinator refresh updates attributes without recreating the entity.
    coordinator.data[0] = _synthetic_camera(
        recordingResolution="4K",
        analyticsEnabled=0,
        model="SYNTH-MODEL-2",
    )
    coordinator.async_update_listeners()
    assert entity.native_value == "online"
    assert entity.extra_state_attributes["resolution"] == "4K"
    assert entity.extra_state_attributes["analytics_enabled"] == 0
    assert entity.extra_state_attributes["model"] == "SYNTH-MODEL-2"

    # A camera removed from the coordinator becomes unavailable.
    coordinator.data = []
    coordinator.async_update_listeners()
    assert entity.available is False
    assert entity.native_value is None
    assert entity.extra_state_attributes == {}


async def test_status_sensor_phonename_fallback(
    hass: HomeAssistant,
    synthetic_entry: MockConfigEntry,
) -> None:
    """Status sensor name falls back to 'Camera Status' without phonename."""
    camera = _synthetic_camera()
    camera.pop("phonename")
    _install_runtime(hass, [camera])

    entities = await _set_up_platform(sensor, hass, synthetic_entry)
    entity = next(e for e in entities if e.unique_id.startswith("videoloft_status_"))
    assert entity.name == "Camera Status"


async def test_lpr_sensor_timestamp_attributes_and_cleanup(
    hass: HomeAssistant,
    synthetic_entry: MockConfigEntry,
) -> None:
    """LPR sensor converts matched-event timestamps and clears cleanly."""
    _install_runtime(hass, [_synthetic_camera()])
    entities = await _set_up_platform(sensor, hass, synthetic_entry)
    lpr_entities = [e for e in entities if e.unique_id.startswith("videoloft_lpr_")]
    assert len(lpr_entities) == 1
    entity = lpr_entities[0]

    assert entity.unique_id == f"videoloft_lpr_matched_event_{ENTRY_ID}"
    assert entity.name == "Videoloft LPR Matched Event"
    assert entity.icon == "mdi:license"
    assert entity.device_class == SensorDeviceClass.TIMESTAMP
    assert entity.entity_category is None
    assert entity.should_poll is False
    assert entity.native_value is None
    assert entity.extra_state_attributes == {}

    matched_event = {
        ATTR_LICENSE_PLATE: "test-123",
        ATTR_MAKE: "Synthetic Make",
        ATTR_MODEL: "Synthetic Model",
        ATTR_COLOR: "Synthetic Colour",
        ATTR_TIMESTAMP: 1700000000000,
        ATTR_ALERTID: "alert-synthetic",
        "direction": "in",
        ATTR_RECORDING_URL: "https://example.invalid/recording",
    }
    lpr = entity.coordinator
    lpr.publish_matched_event(matched_event)

    assert entity.native_value == datetime(2023, 11, 14, 22, 13, 20, tzinfo=timezone.utc)
    assert entity.extra_state_attributes == {
        ATTR_LICENSE_PLATE: "test-123",
        ATTR_MAKE: "Synthetic Make",
        ATTR_MODEL: "Synthetic Model",
        ATTR_COLOR: "Synthetic Colour",
        ATTR_ALERTID: "alert-synthetic",
        ATTR_RECORDING_URL: "https://example.invalid/recording",
        "direction": "in",
    }

    # Invalid timestamps do not raise and produce no timestamp state.
    lpr.publish_matched_event({**matched_event, ATTR_TIMESTAMP: "not-a-timestamp"})
    assert entity.native_value is None
    assert entity.extra_state_attributes[ATTR_LICENSE_PLATE] == "test-123"

    # Clearing the matched event clears both state and attributes.
    lpr.publish_matched_event(None)
    assert entity.native_value is None
    assert entity.extra_state_attributes == {}

    # Entity removal unsubscribes its coordinator listener.
    platform = MockEntityPlatform(
        hass,
        domain="sensor",
        platform_name=DOMAIN,
    )
    await platform.async_add_entities([entity])
    assert len(lpr._listeners) == 1
    await platform.async_remove_entity(entity.entity_id)
    assert len(lpr._listeners) == 0
    removed_state = hass.states.get(entity.entity_id)
    assert removed_state is None or removed_state.state == "unavailable"


async def test_binary_sensor_contract(
    hass: HomeAssistant,
    synthetic_entry: MockConfigEntry,
) -> None:
    """Binary sensors preserve legacy unique_ids, names, classes and attributes."""
    camera = _synthetic_camera()
    _, coordinator, _ = _install_runtime(hass, [camera])
    entities = await _set_up_platform(binary_sensor, hass, synthetic_entry)

    by_id = {entity.unique_id: entity for entity in entities}
    assert set(by_id) == {
        f"videoloft_connectivity_{UIDD}",
        f"videoloft_cloud_recording_{UIDD}",
        f"videoloft_analytics_{UIDD}",
        f"videoloft_stream_status_{UIDD}",
        f"videoloft_ptz_control_{UIDD}",
        f"videoloft_talkback_{UIDD}",
        f"videoloft_rom_{UIDD}",
    }
    expected = {
        f"videoloft_connectivity_{UIDD}": (
            "Test Camera Connectivity",
            BinarySensorDeviceClass.CONNECTIVITY,
            "mdi:wifi",
        ),
        f"videoloft_cloud_recording_{UIDD}": (
            "Test Camera Cloud Recording",
            BinarySensorDeviceClass.RUNNING,
            "mdi:cloud-upload",
        ),
        f"videoloft_analytics_{UIDD}": (
            "Test Camera Analytics",
            BinarySensorDeviceClass.RUNNING,
            "mdi:brain",
        ),
        f"videoloft_stream_status_{UIDD}": (
            "Test Camera Live Stream",
            BinarySensorDeviceClass.RUNNING,
            "mdi:video",
        ),
    }
    for unique_id, (name, device_class, icon) in expected.items():
        entity = by_id[unique_id]
        assert entity.name == name
        assert entity.device_class == device_class
        assert entity.icon == icon
        assert entity.entity_category == EntityCategory.DIAGNOSTIC
        assert entity.should_poll is False
        assert entity.is_on is True
        assert entity.available is True
        assert entity.device_info["identifiers"] == {(DOMAIN, UIDD)}

    assert by_id[f"videoloft_connectivity_{UIDD}"].extra_state_attributes == {
        "device_id": UIDD,
        "logger_server": "logger.example.invalid",
        "last_logger_time": "logger.example.invalid",
        "local_live_hosts": ["192.0.2.10"],
    }
    assert by_id[f"videoloft_cloud_recording_{UIDD}"].extra_state_attributes == {
        "device_id": UIDD,
        "recorded_stream_name": "stream-synthetic",
        "recording_resolution": "1080p",
    }
    assert by_id[f"videoloft_analytics_{UIDD}"].extra_state_attributes == {
        "device_id": UIDD,
        "analytics_scheme": "lpr-night",
    }
    assert by_id[f"videoloft_stream_status_{UIDD}"].extra_state_attributes == {
        "device_id": UIDD,
        "video_codec": "h265",
        "wowza_server": "wowza.example.invalid",
    }

    # States follow coordinator updates.
    coordinator.data[0] = _synthetic_camera(
        mainstreamLive=0,
        cloudRecordingEnabled=0,
        analyticsEnabled=0,
    )
    coordinator.async_update_listeners()
    assert by_id[f"videoloft_connectivity_{UIDD}"].is_on is False
    assert by_id[f"videoloft_cloud_recording_{UIDD}"].is_on is False
    assert by_id[f"videoloft_analytics_{UIDD}"].is_on is False
    assert by_id[f"videoloft_stream_status_{UIDD}"].is_on is False

    # Removing the camera makes entities unavailable.
    coordinator.data = []
    coordinator.async_update_listeners()
    assert all(entity.available is False for entity in by_id.values())


async def test_binary_sensors_only_created_for_enabled_capabilities(
    hass: HomeAssistant,
    synthetic_entry: MockConfigEntry,
) -> None:
    """Legacy capability gating is preserved for binary sensors."""
    camera = _synthetic_camera(
        id="cam2",
        name="",
        cloudRecordingEnabled=0,
        analyticsEnabled=0,
        mainstreamLive=0,
    )
    camera.pop("name")
    _install_runtime(hass, [camera])

    entities = await _set_up_platform(binary_sensor, hass, synthetic_entry)
    assert [entity.unique_id for entity in entities] == [
        "videoloft_connectivity_acct.cam2",
        "videoloft_cloud_recording_acct.cam2",
        "videoloft_analytics_acct.cam2",
        "videoloft_ptz_control_acct.cam2",
        "videoloft_talkback_acct.cam2",
        "videoloft_rom_acct.cam2",
    ]
    assert entities[1].is_on is False and entities[2].is_on is False
    entity = entities[0]
    assert entity.name == "Camera acct.cam2 Connectivity"
    assert entity.is_on is False
    assert entity.extra_state_attributes["device_id"] == "acct.cam2"
    assert entity.device_info["identifiers"] == {(DOMAIN, "acct.cam2")}


async def test_capabilities_are_read_only_diagnostic_sensors(
    hass: HomeAssistant, synthetic_entry: MockConfigEntry,
) -> None:
    _, coordinator, _ = _install_runtime(hass, [_synthetic_camera()])
    assert await _set_up_platform(switch, hass, synthetic_entry) == []
    entities = await _set_up_platform(binary_sensor, hass, synthetic_entry)
    by_id = {entity.unique_id: entity for entity in entities}
    expected = {
        f"videoloft_ptz_control_{UIDD}": ("Test Camera PTZ Capability", "mdi:pan"),
        f"videoloft_talkback_{UIDD}": ("Test Camera Talkback Capability", "mdi:microphone"),
        f"videoloft_rom_{UIDD}": ("Test Camera ROM Feature", "mdi:memory"),
    }
    for unique_id, (name, icon) in expected.items():
        entity = by_id[unique_id]
        assert entity.name == name
        assert entity.icon == icon
        assert entity.entity_category == EntityCategory.DIAGNOSTIC
        assert entity.should_poll is False
        assert entity.is_on is True
        assert entity.available is True
        assert entity.device_info["identifiers"] == {(DOMAIN, UIDD)}
        assert not hasattr(entity, "async_turn_on")
        assert not hasattr(entity, "async_turn_off")
    ptz = by_id[f"videoloft_ptz_control_{UIDD}"]
    coordinator.data[0] = _synthetic_camera(ptzEnabled="0")
    coordinator.async_update_listeners()
    assert ptz.is_on is False
    coordinator.data[0].pop("ptzEnabled")
    coordinator.async_update_listeners()
    assert ptz.is_on is None


async def test_switch_capability_gating(
    hass: HomeAssistant,
    synthetic_entry: MockConfigEntry,
) -> None:
    """A camera without capabilities gets no switches."""
    camera = _synthetic_camera(
        ptzEnabled=0,
        talkbackEnabled=0,
        romEnabled=0,
        cloudRecordingEnabled=0,
        analyticsEnabled=0,
    )
    _install_runtime(hass, [camera])
    entities = await _set_up_platform(switch, hass, synthetic_entry)
    assert entities == []


async def test_camera_settings_are_read_only_status_sensors(
    hass: HomeAssistant, synthetic_entry: MockConfigEntry,
) -> None:
    _, coordinator, _ = _install_runtime(hass, [_synthetic_camera()])
    assert await _set_up_platform(select, hass, synthetic_entry) == []
    entities = await _set_up_platform(sensor, hass, synthetic_entry)
    by_id = {entity.unique_id: entity for entity in entities}
    analytics = by_id[f"videoloft_analytics_scheme_{UIDD}"]
    codec = by_id[f"videoloft_video_codec_{UIDD}"]
    assert analytics.native_value == "lpr-night"
    assert codec.native_value == "h265"
    assert analytics.entity_category == codec.entity_category == EntityCategory.DIAGNOSTIC
    assert not hasattr(analytics, "async_select_option")
    assert analytics.device_info["identifiers"] == {(DOMAIN, UIDD)}
    coordinator.data[0] = _synthetic_camera(analyticsScheme='["smart","lpr"]', videoCodec="av1")
    coordinator.async_update_listeners()
    assert analytics.native_value == "smart, lpr"
    assert codec.native_value == "av1"
    coordinator.data[0].pop("videoCodec")
    coordinator.data[0].pop("analyticsScheme")
    coordinator.async_update_listeners()
    assert analytics.native_value is None and codec.native_value is None


async def test_legacy_registry_controls_removed_only_for_current_entry(
    hass: HomeAssistant, synthetic_entry: MockConfigEntry,
) -> None:
    synthetic_entry.add_to_hass(hass)
    other = MockConfigEntry(domain=DOMAIN)
    other.add_to_hass(hass)
    _install_runtime(hass, [_synthetic_camera()])
    registry = er.async_get(hass)
    obsolete = [
        registry.async_get_or_create(domain, DOMAIN, f"videoloft_{kind}_{UIDD}", config_entry=synthetic_entry)
        for domain, kind in [("switch", "analytics"), ("switch", "cloud_recording"),
                             ("switch", "ptz_control"), ("switch", "talkback"), ("switch", "rom"),
                             ("select", "analytics_scheme"), ("select", "video_codec")]
    ]
    preserve = [
        registry.async_get_or_create("switch", DOMAIN, f"videoloft_future_verified_control_{UIDD}", config_entry=synthetic_entry),
        registry.async_get_or_create("binary_sensor", DOMAIN, f"videoloft_analytics_{UIDD}", config_entry=synthetic_entry),
        registry.async_get_or_create("select", DOMAIN, "videoloft_video_codec_other.1", config_entry=other),
    ]
    await _set_up_platform(switch, hass, synthetic_entry)
    await _set_up_platform(select, hass, synthetic_entry)
    assert all(registry.async_get(row.entity_id) is None for row in obsolete)
    assert all(registry.async_get(row.entity_id) is not None for row in preserve)


async def test_platform_setup_requires_runtime_and_coordinator(
    hass: HomeAssistant,
    synthetic_entry: MockConfigEntry,
) -> None:
    """Platforms do nothing when the runtime or coordinator is missing."""
    added: list[Any] = []
    synthetic_entry_for_missing = MockConfigEntry(domain=DOMAIN, entry_id="missing")
    for module in (sensor, binary_sensor, switch, select):
        await module.async_setup_entry(
            hass, synthetic_entry_for_missing, lambda entities: added.extend(entities)
        )
    assert added == []

    runtime = VideoloftRuntime(entry_id=ENTRY_ID, api=types.SimpleNamespace())
    hass.data.setdefault(DOMAIN, {})[ENTRY_ID] = runtime
    for module in (sensor, binary_sensor, switch, select):
        await module.async_setup_entry(
            hass, synthetic_entry, lambda entities: added.extend(entities)
        )
    assert added == []


async def test_status_and_lpr_sensor_states_in_hass(
    hass: HomeAssistant,
    synthetic_entry: MockConfigEntry,
) -> None:
    """Entities write expected states/attributes through a HA entity platform."""
    _install_runtime(hass, [_synthetic_camera()])
    entities = await _set_up_platform(sensor, hass, synthetic_entry)
    platform = MockEntityPlatform(hass, domain="sensor", platform_name=DOMAIN)
    await platform.async_add_entities(entities)

    status_entity = next(
        e for e in entities if e.unique_id.startswith("videoloft_status_")
    )
    lpr_entity = next(e for e in entities if e.unique_id.startswith("videoloft_lpr_"))
    status_state = hass.states.get(status_entity.entity_id)
    assert status_state is not None
    assert status_state.state == "online"
    assert status_state.attributes["model"] == "SYNTH-MODEL"
    assert status_state.attributes["cloud_recording"] == 1

    lpr_entity.coordinator.publish_matched_event(
        {
            ATTR_LICENSE_PLATE: "test-123",
            ATTR_MAKE: "Synthetic Make",
            ATTR_MODEL: "Synthetic Model",
            ATTR_COLOR: "Synthetic Colour",
            ATTR_TIMESTAMP: 1700000000000,
            ATTR_ALERTID: "alert-synthetic",
            "direction": "out",
        }
    )
    lpr_state = hass.states.get(lpr_entity.entity_id)
    assert lpr_state is not None
    assert lpr_state.state == "2023-11-14T22:13:20+00:00"
    assert lpr_state.attributes[ATTR_LICENSE_PLATE] == "test-123"
    assert lpr_state.attributes[ATTR_ALERTID] == "alert-synthetic"
    assert lpr_state.attributes["direction"] == "out"
