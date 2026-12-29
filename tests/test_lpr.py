"""Focused synthetic tests for LPR storage, matching coordinator and privacy."""

from __future__ import annotations

import asyncio
import logging
from types import SimpleNamespace
from typing import Any

import pytest
from homeassistant.core import HomeAssistant

from custom_components.videoloft import lpr as lpr_mod
from custom_components.videoloft.const import (
    ATTR_ALERTID,
    ATTR_COLOR,
    ATTR_LICENSE_PLATE,
    ATTR_MAKE,
    ATTR_MODEL,
    ATTR_RECORDING_URL,
    ATTR_TIMESTAMP,
    LPR_STORAGE_KEY,
)
from custom_components.videoloft.lpr import (
    LPRCoordinator,
    async_load_triggers_store,
    async_remove_triggers_store,
    async_save_triggers_store,
    triggers_store_key,
)
from custom_components.videoloft.runtime import VideoloftRuntime

BASE = 1700000000000
ENTRY_ID = "entry-lpr-synthetic"
CAM1 = "100.1"
CAM2 = "100.2"


class FakeLPRAPI:
    """Synthetic vehicle analytics API double."""

    def __init__(
        self,
        *,
        detections_handler=None,
        logger_handler=None,
    ) -> None:
        self.detection_calls: list[tuple[list[str], int, int]] = []
        self.logger_calls: list[str] = []
        self.detections_handler = detections_handler or (lambda *args: [])
        self.logger_handler = logger_handler or (lambda uidd: None)

    async def get_vehicle_detections(
        self, uidds: list[str], start_time: int, limit: int = 10
    ) -> list[dict[str, Any]]:
        self.detection_calls.append((list(uidds), start_time, limit))
        result = self.detections_handler(uidds, start_time, limit)
        if isinstance(result, Exception):
            raise result
        return result

    async def get_logger_server(self, uidd: str) -> str | None:
        self.logger_calls.append(uidd)
        result = self.logger_handler(uidd)
        if isinstance(result, Exception):
            raise result
        return result


def make_runtime(api: FakeLPRAPI | None = None, cameras=None) -> VideoloftRuntime:
    """Create a synthetic runtime with two cameras."""
    if cameras is None:
        cameras = [
            {
                "uid": "100",
                "id": "1",
                "phonename": "Front",
                "logger": "logger-a.example.com",
            },
            {
                "uid": "100",
                "id": "2",
                "phonename": "Back",
                "logger": "logger-b.example.com",
            },
        ]
    return VideoloftRuntime(
        entry_id=ENTRY_ID,
        api=api or FakeLPRAPI(),
        coordinator=SimpleNamespace(data=cameras),
    )


@pytest.fixture
def recording_url_calls(monkeypatch):
    """Patch the API recording URL helper and return its call log."""
    calls: list[tuple[str, str, str, int]] = []

    def _build(uidd, logger, event_id, start_time_ms):
        calls.append((uidd, logger, event_id, start_time_ms))
        return (
            f"https://app.videoloft.com/cameras/{uidd}"
            f"?uidd={uidd}&eventId={event_id}&logger={logger}"
            f"&startTime={start_time_ms}"
        )

    monkeypatch.setattr(lpr_mod, "build_app_recording_url", _build)
    return calls


async def test_triggers_store_key_and_roundtrip_remove(hass: HomeAssistant):
    """Storage key is legacy-compatible and save/load/remove round-trips."""
    assert LPR_STORAGE_KEY == "videoloft_lpr_triggers"
    assert triggers_store_key("abc123") == "videoloft_videoloft_lpr_triggers_abc123"

    await async_remove_triggers_store(hass, ENTRY_ID)
    assert await async_load_triggers_store(hass, ENTRY_ID) == []

    triggers = [
        {
            "uidd": CAM1,
            "license_plate": "test-123",
            "make": "",
            "model": "",
            "color": "",
            "enabled": True,
        },
        {
            "uidd": CAM2,
            "license_plate": "",
            "make": "toyota",
            "model": "corolla",
            "color": "blue",
            "enabled": False,
        },
    ]
    assert lpr_mod._create_store(hass, ENTRY_ID).key == (
        f"videoloft_videoloft_lpr_triggers_{ENTRY_ID}"
    )
    await async_save_triggers_store(hass, ENTRY_ID, triggers)
    assert await async_load_triggers_store(hass, ENTRY_ID) == triggers

    await async_remove_triggers_store(hass, ENTRY_ID)
    assert await async_load_triggers_store(hass, ENTRY_ID) == []


async def test_lpr_setup_no_poll_without_triggers_and_disabled(
    hass: HomeAssistant,
):
    """No API call happens until an enabled trigger exists."""
    api = FakeLPRAPI()
    runtime = make_runtime(api)
    coordinator = LPRCoordinator(
        hass, runtime, clear_delay=0.05, clock=lambda: BASE / 1000
    )
    try:
        await coordinator.async_setup()
        assert api.detection_calls == []
        assert coordinator.list_triggers() == []
        assert await coordinator.async_list_triggers() == []
        assert coordinator.matched_event is None

        await coordinator.async_add_trigger(CAM1, license_plate=" TEST-123 ")
        await coordinator.async_set_enabled(0, False)
        await coordinator.async_refresh()
        assert api.detection_calls == []

        await coordinator.async_set_enabled(0, True)
        await coordinator.async_refresh()
        assert len(api.detection_calls) == 1
        assert api.detection_calls[0][0] == [CAM1]
        assert api.detection_calls[0][2] == 10
    finally:
        await coordinator.async_cleanup()


async def test_lpr_add_delete_set_enabled_validation_and_aliases(
    hass: HomeAssistant,
):
    """Mutations trim/lowercase fields, validate input and persist defaults."""
    api = FakeLPRAPI()
    runtime = make_runtime(api)
    coordinator = LPRCoordinator(hass, runtime, clear_delay=0.05)
    try:
        await coordinator.async_setup()

        updated = await coordinator.async_add_trigger(
            CAM1,
            license_plate="  TEST-123 ",
            make=" Toyota ",
        )
        assert updated == [
            {
                "uidd": CAM1,
                "license_plate": "test-123",
                "make": "toyota",
                "model": "",
                "color": "",
                "enabled": True,
            }
        ]

        updated = await coordinator.add_trigger(
            CAM2, make=" HONDA", model="CIVIC ", color=" SILVER "
        )
        assert len(updated) == 2
        assert updated[1] == {
            "uidd": CAM2,
            "license_plate": "",
            "make": "honda",
            "model": "civic",
            "color": "silver",
            "enabled": True,
        }
        assert await async_load_triggers_store(hass, ENTRY_ID) == updated

        disabled = await coordinator.set_enabled(0, False)
        assert disabled[0]["enabled"] is False
        assert disabled[1]["enabled"] is True
        assert await async_load_triggers_store(hass, ENTRY_ID) == disabled

        deleted = await coordinator.delete_trigger(0)
        assert len(deleted) == 1
        assert deleted[0]["uidd"] == CAM2
        assert await async_load_triggers_store(hass, ENTRY_ID) == deleted

        with pytest.raises(ValueError):
            await coordinator.async_add_trigger(CAM1)
        with pytest.raises(ValueError):
            await coordinator.async_add_trigger(CAM1, license_plate="   ")
        with pytest.raises(ValueError):
            await coordinator.async_add_trigger("999.9", license_plate="TEST-1")
        with pytest.raises(ValueError):
            await coordinator.async_add_trigger("", license_plate="TEST-1")
        with pytest.raises(ValueError):
            await coordinator.async_delete_trigger(99)
        with pytest.raises(ValueError):
            await coordinator.async_set_enabled(0, "yes")
        with pytest.raises(ValueError):
            await coordinator.async_set_enabled(99, True)
    finally:
        await coordinator.async_cleanup()


async def test_lpr_matches_plate_and_clears_after_delay(
    hass: HomeAssistant, recording_url_calls
):
    """Plate matching sets legacy attributes, URL, and clears soon after."""
    detections = [
        {
            "vehicleId": "vehicle-1",
            "uidd": CAM1,
            "licencePlate": "test-123",
            "make": "Toyota",
            "model": "Corolla",
            "colour": "Blue",
            "stillTimeMs": BASE,
            "alertid": "alert-1",
            "direction": "In",
            "eventId": "event-1",
        }
    ]
    api = FakeLPRAPI(detections_handler=lambda *args: detections)
    runtime = make_runtime(api)
    coordinator = LPRCoordinator(
        hass,
        runtime,
        clear_delay=0.05,
        clock=lambda: (BASE + 10_000) / 1000,
    )
    try:
        await coordinator.async_setup()
        await coordinator.async_add_trigger(
            CAM1, license_plate="TEST-123"
        )
        api.detection_calls.clear()

        await coordinator.async_refresh()
        assert api.detection_calls == [
            ([CAM1], BASE + 10_000 - 300_000, 10)
        ]
        matched = coordinator.matched_event
        assert matched == {
            ATTR_LICENSE_PLATE: "test-123",
            ATTR_MAKE: "toyota",
            ATTR_MODEL: "corolla",
            ATTR_COLOR: "blue",
            ATTR_TIMESTAMP: BASE,
            ATTR_ALERTID: "alert-1",
            ATTR_RECORDING_URL: (
                f"https://app.videoloft.com/cameras/{CAM1}"
                f"?uidd={CAM1}&eventId=event-1&logger=logger-a.example.com"
                f"&startTime={BASE}"
            ),
            "direction": "in",
            "uidd": CAM1,
            "camera_name": "Front",
            "confidence": None,
            "snapshot_url": None,
        }
        assert recording_url_calls == [
            (CAM1, "logger-a.example.com", "event-1", BASE)
        ]

        await asyncio.sleep(0.12)
        assert coordinator.matched_event is None
    finally:
        await coordinator.async_cleanup()


async def test_lpr_matches_make_model_color_and_ignores_wrong_camera(
    hass: HomeAssistant, recording_url_calls
):
    """Make+model+color needs all three and triggers only for their camera."""
    detections = [
        # Same camera, all three attributes match trigger 1.
        {
            "vehicleId": "vehicle-mm",
            "uidd": CAM1,
            "licencePlate": "",
            "make": " toyota ",
            "model": "COROLLA",
            "colour": "Blue",
            "stillTimeMs": BASE + 100,
            "alertid": "alert-mm",
            "direction": "",
            "eventId": "event-mm",
        },
    ]
    api = FakeLPRAPI(detections_handler=lambda *args: detections)
    runtime = make_runtime(api)
    coordinator = LPRCoordinator(
        hass,
        runtime,
        clear_delay=10,
        clock=lambda: BASE / 1000,
    )
    try:
        await coordinator.async_setup()
        await coordinator.async_add_trigger(
            CAM1, make="Toyota", model="Corolla", color="Blue"
        )
        await coordinator.async_refresh()
        assert coordinator.matched_event is not None
        assert coordinator.matched_event[ATTR_MAKE] == "toyota"
        assert coordinator.matched_event[ATTR_MODEL] == "corolla"
        assert coordinator.matched_event[ATTR_COLOR] == "blue"
        assert coordinator.matched_event["direction"] == "unknown"
        assert recording_url_calls[-1] == (
            CAM1,
            "logger-a.example.com",
            "event-mm",
            BASE + 100,
        )

        # A detection attributed to another camera must not hit CAM1's trigger.
        await coordinator.async_cleanup()
        wrong_camera = [
            {
                "vehicleId": "vehicle-wrong",
                "uidd": CAM2,
                "licencePlate": "",
                "make": "toyota",
                "model": "corolla",
                "colour": "blue",
                "stillTimeMs": BASE,
            }
        ]
        api.detections_handler = lambda *args: wrong_camera
        coordinator = LPRCoordinator(
            hass, runtime, clear_delay=10, clock=lambda: BASE / 1000
        )
        await coordinator.async_setup()
        assert coordinator.matched_event is None

        # A partial make-only trigger cannot match make+model+color.
        await async_save_triggers_store(
            hass,
            ENTRY_ID,
            [
                {
                    "uidd": CAM1,
                    "license_plate": "",
                    "make": "toyota",
                    "model": "",
                    "color": "",
                    "enabled": True,
                }
            ],
        )
        await coordinator.async_reload_triggers()
        api.detections_handler = lambda *args: [
            {
                "vehicleId": "vehicle-partial",
                "uidd": CAM1,
                "licencePlate": "",
                "make": "toyota",
                "model": "corolla",
                "colour": "blue",
                "stillTimeMs": BASE,
            }
        ]
        await coordinator.async_refresh()
        assert coordinator.matched_event is None
    finally:
        await coordinator.async_cleanup()


async def test_lpr_processed_ids_are_skipped_and_bounded(
    hass: HomeAssistant, recording_url_calls
):
    """Processed vehicle IDs prevent duplicate matches and stay bounded."""
    detections = [
        {
            "vehicleId": "vehicle-dup",
            "uidd": CAM1,
            "licencePlate": "TEST-123",
            "stillTimeMs": BASE,
            "eventId": "event-dup",
        }
    ]
    api = FakeLPRAPI(detections_handler=lambda *args: detections)
    runtime = make_runtime(api)
    coordinator = LPRCoordinator(
        hass, runtime, clear_delay=0.02, clock=lambda: BASE / 1000
    )
    try:
        await coordinator.async_setup()
        await coordinator.async_add_trigger(CAM1, license_plate="TEST-123")
        await coordinator.async_refresh()
        assert coordinator.matched_event is not None
        await asyncio.sleep(0.08)
        assert coordinator.matched_event is None

        # Re-polling the same vehicle id does not re-trigger.
        await coordinator.async_refresh()
        assert coordinator.matched_event is None
        assert coordinator._processed_vehicle_ids == ["vehicle-dup"]

        for index in range(120):
            coordinator._remember_vehicle_id(f"vehicle-{index}")
        assert len(coordinator._processed_vehicle_ids) == 100
        assert "vehicle-dup" not in coordinator._processed_vehicle_ids
        assert coordinator._processed_vehicle_ids[-1] == "vehicle-119"
    finally:
        await coordinator.async_cleanup()


async def test_lpr_skips_invalid_detections_api_failure_and_no_plaintext_logs(
    hass: HomeAssistant, caplog
):
    """Invalid/failed data is safe and plates never appear in logs."""
    api = FakeLPRAPI(
        detections_handler=lambda *args: [
            {"vehicleId": "empty", "uidd": CAM1, "stillTimeMs": BASE},
            "not-a-dict",
        ]
    )
    runtime = make_runtime(api)
    coordinator = LPRCoordinator(
        hass, runtime, clear_delay=10, clock=lambda: BASE / 1000
    )
    try:
        with caplog.at_level(logging.DEBUG, logger="custom_components.videoloft.lpr"):
            await coordinator.async_setup()
            await coordinator.async_add_trigger(
                CAM1, license_plate=" TEST-123 ", make=" Toyota "
            )
            await coordinator.async_refresh()
            assert coordinator.matched_event is None

            api.detections_handler = lambda *args: RuntimeError(
                "synthetic detection failure"
            )
            await coordinator.async_refresh()
            assert coordinator.matched_event is None
            integration_logs = "\n".join(
                record.getMessage()
                for record in caplog.records
                if record.name.startswith("custom_components.videoloft")
            )
            assert "TEST-123" not in integration_logs
            assert "test-123" not in integration_logs
            assert "Toyota" not in integration_logs
            assert "toyota" not in integration_logs
    finally:
        await coordinator.async_cleanup()


async def test_lpr_reload_triggers_and_cleanup_cancels_task(
    hass: HomeAssistant, recording_url_calls
):
    """Reload reads store changes; cleanup cancels pending clear and clears state."""
    detections = [
        {
            "vehicleId": "vehicle-cleanup",
            "uidd": CAM1,
            "licencePlate": "TEST-123",
            "stillTimeMs": BASE,
            "eventId": "event-cleanup",
        }
    ]
    api = FakeLPRAPI(detections_handler=lambda *args: detections)
    runtime = make_runtime(api)
    coordinator = LPRCoordinator(
        hass, runtime, clear_delay=10, clock=lambda: BASE / 1000
    )
    await coordinator.async_setup()
    await async_save_triggers_store(
        hass,
        ENTRY_ID,
        [
            {
                "uidd": CAM1,
                "license_plate": "TEST-123",
                "make": "",
                "model": "",
                "color": "",
                "enabled": True,
            }
        ],
    )
    reloaded = await coordinator.async_reload_triggers()
    assert len(reloaded) == 1
    assert reloaded[0]["license_plate"] == "TEST-123"

    await coordinator.async_refresh()
    assert coordinator.matched_event is not None
    assert coordinator._clear_task is not None
    await coordinator.async_cleanup()
    assert coordinator.matched_event is None
    assert coordinator._clear_task is None
    assert coordinator._processed_vehicle_ids == []

    # Emptying the store clears any stale matched event on reload.
    await async_save_triggers_store(hass, ENTRY_ID, [])
    await coordinator.async_reload_triggers()
    assert coordinator.list_triggers() == []
    assert coordinator.matched_event is None


async def test_lpr_recording_url_optional_when_metadata_missing(
    hass: HomeAssistant, recording_url_calls
):
    """Missing event id/logger yields matched event with None recording URL."""
    detections = [
        {
            "vehicleId": "vehicle-no-url",
            "uidd": CAM1,
            "licencePlate": "TEST-123",
            "stillTimeMs": BASE,
        }
    ]
    api = FakeLPRAPI(detections_handler=lambda *args: detections)
    cameras = [{"uid": "100", "id": "1", "phonename": "Front"}]
    runtime = make_runtime(api, cameras=cameras)
    coordinator = LPRCoordinator(
        hass, runtime, clear_delay=10, clock=lambda: BASE / 1000
    )
    try:
        await coordinator.async_setup()
        await coordinator.async_add_trigger(CAM1, license_plate="TEST-123")
        await coordinator.async_refresh()
        assert coordinator.matched_event is not None
        assert coordinator.matched_event[ATTR_RECORDING_URL] is None
        assert recording_url_calls == []
    finally:
        await coordinator.async_cleanup()
