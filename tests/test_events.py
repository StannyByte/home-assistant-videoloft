"""Focused synthetic tests for Videoloft event normalisation and detail."""

from __future__ import annotations

import asyncio
import inspect
import logging
from types import SimpleNamespace
from typing import Any

import pytest
from homeassistant.core import HomeAssistant, callback
from pytest_homeassistant_custom_component.common import (
    MockConfigEntry,
    MockEntityPlatform,
)

from custom_components.videoloft import event as event_mod
from custom_components.videoloft import events as events_mod
from custom_components.videoloft.const import (
    DOMAIN,
    EVENT_BUS_EVENT,
    EVENT_MAX_LIMIT,
    EVENT_TYPES,
)
from custom_components.videoloft.runtime import VideoloftRuntime

BASE = 1700000000000
ENTRY_ID = "entry-synthetic"
CAM1 = "100.1"
CAM2 = "100.2"
USER_ID = "ha-user-synthetic"


class FakeAPI:
    """Synthetic API double with no network access."""

    def __init__(
        self,
        *,
        recent_handler=None,
        last_handler=None,
        logger_handler=None,
        analytics_handler=None,
        batch_handler=None,
    ) -> None:
        self.recent_calls: list[tuple[str, str, int, int]] = []
        self.last_calls: list[int] = []
        self.batch_calls: list[tuple[str, list[str], int]] = []
        self.batch_handler = batch_handler
        if batch_handler is not None:
            self.supports_batch_events = True
        self.logger_calls: list[str] = []
        self.analytics_calls: list[tuple[str, str, str]] = []
        self.recent_handler = recent_handler or (lambda *args: [])
        self.last_handler = last_handler or (lambda limit: [])
        self.logger_handler = logger_handler or (lambda uidd: None)
        self.analytics_handler = analytics_handler or (
            lambda logger, uidd, event_id: []
        )

    @staticmethod
    async def _resolve(value):
        if inspect.isawaitable(value):
            value = await value
        if isinstance(value, Exception):
            raise value
        return value

    async def get_recent_events(
        self, logger: str, uidd: str, start_time: int, end_time: int
    ) -> list[dict[str, Any]]:
        self.recent_calls.append((logger, uidd, start_time, end_time))
        return await self._resolve(
            self.recent_handler(logger, uidd, start_time, end_time)
        )

    async def get_last_events(self, num_events: int = 20) -> list[dict[str, Any]]:
        self.last_calls.append(num_events)
        return await self._resolve(self.last_handler(num_events))

    async def get_events_for_cameras(
        self, logger: str, uidds: list[str], start_time: int
    ) -> list[dict[str, Any]]:
        if self.batch_handler is None:
            return []
        self.batch_calls.append((logger, list(uidds), start_time))
        return await self._resolve(
            self.batch_handler(logger, list(uidds), start_time)
        )

    async def get_logger_server(self, uidd: str) -> str | None:
        self.logger_calls.append(uidd)
        return await self._resolve(self.logger_handler(uidd))

    async def get_event_vehicle_analytics(
        self, logger: str, uidd: str, event_id: str
    ) -> list[dict[str, Any]] | None:
        self.analytics_calls.append((logger, uidd, event_id))
        return await self._resolve(
            self.analytics_handler(logger, uidd, event_id)
        )


class FakeMedia:
    """Synthetic media signer double."""

    def __init__(self, *, expires_at: int = 1700000999, fail: bool = False) -> None:
        self.calls: list[dict[str, Any]] = []
        self.expires_at = expires_at
        self.fail = fail

    def issue(self, **kwargs: Any) -> tuple[str, int]:
        self.calls.append(kwargs)
        if self.fail:
            raise RuntimeError("synthetic signer failure")
        return f"tok-{kwargs['event_id']}", self.expires_at


def make_runtime(
    api: FakeAPI | None = None,
    media: FakeMedia | None = None,
    cameras: list[dict[str, Any]] | None = None,
) -> VideoloftRuntime:
    """Create a runtime with synthetic cameras and fake services."""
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
                "name": "Back",
                "logger": "logger-b.example.com",
            },
        ]
    api = api or FakeAPI()
    media = media if media is not None else FakeMedia()
    return VideoloftRuntime(
        entry_id=ENTRY_ID,
        api=api,
        coordinator=SimpleNamespace(data=cameras),
        media=media,
    )


@pytest.fixture(autouse=True)
def fake_recording_url(monkeypatch):
    """Return a synthetic app URL and record the pure helper calls."""
    calls: list[tuple[str, str, str, int]] = []

    def _build(uidd, logger, event_id, start_time_ms):
        calls.append((uidd, logger, event_id, start_time_ms))
        return (
            f"https://app.videoloft.com/cameras/{uidd}"
            f"?uidd={uidd}&eventId={event_id}&logger={logger}"
            f"&startTime={start_time_ms}"
        )

    monkeypatch.setattr(events_mod, "build_app_recording_url", _build)
    yield calls


def test_extract_source_event_variants_and_skip_invalid():
    """Documented legacy field aliases are accepted conservatively."""
    first = events_mod.extract_source_event(
        {
            "alert": 123,
            "id": "ignored-later",
            "eventId": "ignored-event-id",
            "startt": BASE,
            "endt": BASE + 5000,
            "uidd": CAM1,
            "labels": ["Person"],
        }
    )
    assert first is not None
    assert first["id"] == "123"
    assert first["start_ms"] == BASE
    assert first["end_ms"] == BASE + 5000
    assert first["duration_ms"] == 5000
    assert first["camera_uidd"] == CAM1
    assert first["labels"] == ["person"]
    assert first["event_type"] == "person"

    second = events_mod.extract_source_event(
        {
            "eventId": "e2",
            "startTime": str(BASE + 10),
            "endTime": BASE + 10,
            "uid": 100,
            "deviceId": 2,
            "camera_name": "Source Name",
            "logger": "logger-e2.example.com",
        }
    )
    assert second is not None
    assert second["id"] == "e2"
    assert second["start_ms"] == BASE + 10
    assert second["end_ms"] == BASE + 10
    assert second["duration_ms"] == 0
    assert second["camera_uidd"] == CAM2
    assert second["camera_name"] == "Source Name"
    assert second["logger"] == "logger-e2.example.com"
    assert second["labels"] == []
    assert second["event_type"] is None
    assert second["has_analytics"] is False

    nested = events_mod.extract_source_event(
        {
            "id": "e3",
            "startt": BASE,
            "endt": BASE - 1,
            "camera": {"uidd": "300.3", "name": "Nested"},
        }
    )
    assert nested is not None
    assert nested["camera_uidd"] == "300.3"
    assert nested["camera_name"] == "Nested"
    assert nested["end_ms"] is None
    assert nested["duration_ms"] is None

    assert events_mod.extract_source_event({"startt": BASE}) is None
    assert events_mod.extract_source_event({"alert": "x"}) is None
    assert events_mod.extract_source_event({"alert": "x", "startt": 0}) is None
    assert events_mod.extract_source_event({"alert": "x", "startt": -5}) is None
    assert events_mod.extract_source_event({"alert": "x", "startt": True}) is None
    assert events_mod.extract_source_event({"alert": "x", "startt": "nope"}) is None
    assert events_mod.extract_source_event("not a dict") is None


def test_label_canonicalisation_and_analytics_presence():
    """Known aliases canonicalise; unknown source labels stay verbatim."""
    extracted = events_mod.extract_source_event(
        {
            "eventId": "labels-1",
            "startt": BASE,
            "labels": [
                "Car",
                "vehicle",
                "People",
                "person",
                "Pet",
                "Plate",
                "License Plate",
                "parcel",
                "Motion",
                "Custom Thing",
                "custom thing",
                123,
            ],
            "analytics": [
                {"type": "Vehicle"},
                {"label": "Person"},
                "Motion",
                {"foo": "bar"},
            ],
        }
    )
    assert extracted is not None
    assert extracted["labels"] == [
        "vehicle",
        "person",
        "animal",
        "lpr",
        "package",
        "motion",
        "Custom Thing",
    ]
    assert extracted["event_type"] == "vehicle"
    assert extracted["has_analytics"] is True

    analytics_only = events_mod.extract_source_event(
        {
            "alert": "labels-2",
            "startt": BASE,
            "analytics": [{"name": "Package"}, {"objectType": "Car"}],
        }
    )
    assert analytics_only is not None
    assert analytics_only["labels"] == ["package", "vehicle"]
    assert analytics_only["has_analytics"] is True

    empty = events_mod.extract_source_event(
        {"alert": "labels-3", "startt": BASE, "labels": [], "analytics": []}
    )
    assert empty is not None
    assert empty["labels"] == []
    assert empty["has_analytics"] is False


def test_primary_event_type():
    assert events_mod.primary_event_type(["Custom", "Car"]) == "vehicle"
    assert events_mod.primary_event_type(["Person", "vehicle"]) == "person"
    assert events_mod.primary_event_type(["License Plate"]) == "lpr"
    assert events_mod.primary_event_type(["Unknown"]) == "unknown"
    assert events_mod.primary_event_type([]) == "unknown"
    assert events_mod.primary_event_type(None) == "unknown"


async def test_get_events_per_camera_filters_sorts_truncates_and_signs(
    fake_recording_url,
):
    """Per-camera fetch uses exact range, sorts newest first and signs tokens."""

    def recent(logger, uidd, start, end):
        if uidd == CAM1:
            return [
                {
                    "alert": "e1",
                    "startt": BASE,
                    "endt": BASE + 5000,
                    "labels": ["Person"],
                },
                {
                    "eventId": "e2",
                    "startTime": BASE + 30000,
                    "analytics": [{"type": "Car"}, {"label": "Package"}],
                },
                {
                    "id": "e3",
                    "startt": BASE + 60000,
                },
                {"alert": "e6", "startt": BASE + 60001},
                {"alert": "bad-no-time"},
                {"startt": BASE + 1000},
            ]
        if uidd == CAM2:
            return [
                {"alert": "b1", "startt": BASE + 40000, "labels": ["Motion"]},
                {"alert": "b2", "startt": BASE + 20000, "labels": ["Custom"]},
            ]
        return []

    api = FakeAPI(recent_handler=recent)
    media = FakeMedia()
    runtime = make_runtime(api=api, media=media)

    result = await events_mod.async_get_events(
        runtime,
        camera_uidds=[CAM1, CAM2],
        start_ms=BASE,
        end_ms=BASE + 60000,
        limit=3,
        user_id=USER_ID,
    )

    assert [event["id"] for event in result["events"]] == ["e3", "b1", "e2"]
    assert result["truncated"] is True
    assert result["supported_labels"] == [
        "Custom",
        "motion",
        "package",
        "person",
        "vehicle",
    ]
    assert api.logger_calls == []
    assert [call[1] for call in api.recent_calls] == [CAM1, CAM2]
    assert all(call[0].startswith("logger-") for call in api.recent_calls)
    assert all(call[2] == BASE and call[3] == BASE + 60000 for call in api.recent_calls)

    e3, b1, e2 = result["events"]
    assert set(e3) == {
        "id",
        "entry_id",
        "camera_uidd",
        "camera_name",
        "start_ms",
        "end_ms",
        "duration_ms",
        "labels",
        "event_type",
        "thumbnail_url",
        "thumbnail_expires_at",
        "recording_url",
        "clip_url",
        "clip_expires_at",
        "hd_still_url",
        "hd_still_expires_at",
        "has_analytics",
    }
    assert e3["entry_id"] == ENTRY_ID
    assert e3["camera_uidd"] == CAM1
    assert e3["camera_name"] == "Front"
    assert e3["labels"] == []
    assert e3["event_type"] is None
    assert e3["end_ms"] is None and e3["duration_ms"] is None
    assert e3["has_analytics"] is False
    assert e3["thumbnail_url"] == "/api/videoloft/media/tok-e3/event-thumb"
    assert e3["thumbnail_expires_at"] == 1700000999
    assert "eventId=e3" in e3["recording_url"]

    assert b1["camera_name"] == "Back"
    assert b1["labels"] == ["motion"]
    assert b1["event_type"] == "motion"
    assert b1["recording_url"].startswith(
        f"https://app.videoloft.com/cameras/{CAM2}"
    )

    assert e2["labels"] == ["vehicle", "package"]
    assert e2["event_type"] == "vehicle"
    assert e2["has_analytics"] is True
    assert "eventId=e2" in e2["recording_url"]
    assert e2["thumbnail_url"] == "/api/videoloft/media/tok-e2/event-thumb"

    assert [
        call["event_id"]
        for call in media.calls
        if call["kind"] == "event_thumbnail"
    ] == ["e3", "b1", "e2"]
    assert {
        call["kind"] for call in media.calls
    } == {"event_thumbnail", "event_still"}
    assert all(call["user_id"] == USER_ID for call in media.calls)
    assert all(call["entry_id"] == ENTRY_ID for call in media.calls)
    assert all(call["kind"] in ("event_thumbnail", "event_still") for call in media.calls)

    assert fake_recording_url == [
        (CAM1, "logger-a.example.com", "e3", BASE + 60000),
        (CAM2, "logger-b.example.com", "b1", BASE + 40000),
        (CAM1, "logger-a.example.com", "e2", BASE + 30000),
    ]


async def test_get_events_labels_filter_and_unknown_camera():
    """Label filtering is exact/alias-aware and unknown cameras query nothing."""

    def recent(logger, uidd, start, end):
        return [
            {"alert": "p1", "startt": BASE, "labels": ["Person"]},
            {"alert": "v1", "startt": BASE + 1000, "labels": ["Car"]},
        ]

    api = FakeAPI(recent_handler=recent)
    runtime = make_runtime(api=api)

    filtered = await events_mod.async_get_events(
        runtime,
        camera_uidds=[CAM1],
        start_ms=BASE,
        end_ms=BASE + 1000,
        labels=["people"],
        user_id=USER_ID,
    )
    assert [event["id"] for event in filtered["events"]] == ["p1"]
    assert filtered["supported_labels"] == ["person", "vehicle"]
    assert filtered["truncated"] is False

    empty = await events_mod.async_get_events(
        runtime,
        camera_uidds=[CAM1],
        start_ms=BASE,
        end_ms=BASE + 1000,
        labels=["nonexistent"],
        user_id=USER_ID,
    )
    assert empty["events"] == []
    assert empty["supported_labels"] == ["person", "vehicle"]

    api.recent_calls.clear()
    unknown = await events_mod.async_get_events(
        runtime,
        camera_uidds=["999.9"],
        start_ms=BASE,
        end_ms=BASE + 1000,
        user_id=USER_ID,
    )
    assert unknown == {"events": [], "truncated": False, "supported_labels": []}
    assert api.recent_calls == []
    assert api.last_calls == []


async def test_get_events_default_window_cap_and_semaphore(monkeypatch):
    """Default range is last 24h, ranges cap to 31 days and concurrency is bounded."""
    now = BASE + 1_000_000
    monkeypatch.setattr(events_mod, "_now_ms", lambda: now)

    api = FakeAPI()
    runtime = make_runtime(api=api)

    await events_mod.async_get_events(
        runtime, camera_uidds=[CAM1], user_id=USER_ID
    )
    assert api.recent_calls[-1] == (
        "logger-a.example.com",
        CAM1,
        now - 24 * 60 * 60 * 1000,
        now,
    )

    await events_mod.async_get_events(
        runtime,
        camera_uidds=[CAM1],
        start_ms=now - 40 * 24 * 60 * 60 * 1000,
        end_ms=now,
        user_id=USER_ID,
    )
    assert api.recent_calls[-1] == (
        "logger-a.example.com",
        CAM1,
        now - 31 * 24 * 60 * 60 * 1000,
        now,
    )

    cameras = [
        {"uid": "200", "id": str(index), "phonename": f"Cam {index}", "logger": f"log-{index}.example.com"}
        for index in range(6)
    ]
    active = 0
    max_active = 0

    async def slow_recent(logger, uidd, start, end):
        nonlocal active, max_active
        active += 1
        max_active = max(max_active, active)
        await asyncio.sleep(0.01)
        active -= 1
        return []

    monkeypatch.setattr(events_mod, "_PER_CAMERA_CONCURRENCY", 2)
    concurrent_api = FakeAPI(recent_handler=slow_recent)
    concurrent_runtime = make_runtime(api=concurrent_api, cameras=cameras)
    await events_mod.async_get_events(
        concurrent_runtime,
        camera_uidds=[f"200.{index}" for index in range(6)],
        start_ms=BASE,
        end_ms=BASE + 1000,
        user_id=USER_ID,
    )
    assert len(concurrent_api.recent_calls) == 6
    assert max_active == 2


async def test_get_events_resolves_logger_via_api_when_camera_lacks_it():
    """A camera without a logger field resolves through get_logger_server."""
    cameras = [{"uid": "300", "id": "3", "phonename": "Gate"}]
    api = FakeAPI(
        recent_handler=lambda *args: [
            {"alert": "g1", "startt": BASE, "labels": ["Motion"]}
        ],
        logger_handler=lambda uidd: "resolved-logger.example.com",
    )
    runtime = make_runtime(api=api, cameras=cameras)
    result = await events_mod.async_get_events(
        runtime,
        camera_uidds=["300.3"],
        start_ms=BASE,
        end_ms=BASE,
        user_id=USER_ID,
    )
    assert api.logger_calls == ["300.3"]
    assert api.recent_calls == [("resolved-logger.example.com", "300.3", BASE, BASE)]
    assert [event["id"] for event in result["events"]] == ["g1"]

    # No logger at all means the camera is skipped, not queried with None.
    no_logger_api = FakeAPI(logger_handler=lambda uidd: None)
    no_logger_runtime = make_runtime(api=no_logger_api, cameras=cameras)
    result = await events_mod.async_get_events(
        no_logger_runtime,
        camera_uidds=["300.3"],
        start_ms=BASE,
        end_ms=BASE,
        user_id=USER_ID,
    )
    assert result["events"] == []
    assert no_logger_api.recent_calls == []


async def test_get_events_all_cameras_mapping_range_labels_and_truncation():
    """Account-wide path maps source cameras, handles Unknown camera and filters."""

    def last(limit):
        return [
            {
                "alert": "a",
                "startt": BASE + 20000,
                "endt": BASE + 25000,
                "uidd": CAM1,
                "labels": ["Car", "Person"],
            },
            {
                "id": "b",
                "startt": BASE + 10000,
                "camera": {"uidd": CAM2, "name": "Ignored Source Name"},
                "labels": ["Motion"],
            },
            {
                "eventId": "c",
                "startt": BASE + 15000,
                "camera_name": "Unlisted",
            },
            {"alert": "d", "startt": BASE + 30000},
            {"alert": "e", "startt": BASE + 5000, "labels": ["Custom"]},
            {"alert": "bad-time"},
            {"startt": BASE + 1000},
        ]

    def batch(logger, uids, startt):
        rows = []
        for row in last(None):
            cuidd = row.get("uidd")
            if not cuidd and isinstance(row.get("camera"), dict):
                cuidd = row["camera"].get("uidd")
            if cuidd in uids or (cuidd is None and logger == "logger-a.example.com"):
                rows.append(row)
        return rows

    api = FakeAPI(batch_handler=batch)
    media = FakeMedia()
    runtime = make_runtime(api=api, media=media)

    result = await events_mod.async_get_events(
        runtime,
        start_ms=BASE,
        end_ms=BASE + 40000,
        limit=3,
        user_id=USER_ID,
    )
    assert [call[1] for call in api.batch_calls] == [[CAM1], [CAM2]]
    assert api.last_calls == []
    assert [event["id"] for event in result["events"]] == ["d", "a", "c"]
    assert result["truncated"] is True
    assert result["supported_labels"] == [
        "Custom",
        "motion",
        "person",
        "vehicle",
    ]

    d, a, c = result["events"]
    assert d["camera_uidd"] is None
    assert d["camera_name"] == "Unknown camera"
    assert d["thumbnail_url"] is None
    assert d["recording_url"] is None
    assert d["has_analytics"] is False

    assert a["camera_uidd"] == CAM1
    assert a["camera_name"] == "Front"
    assert a["labels"] == ["vehicle", "person"]
    assert a["event_type"] == "vehicle"
    assert a["duration_ms"] == 5000
    assert a["thumbnail_url"] == "/api/videoloft/media/tok-a/event-thumb"
    assert a["recording_url"].startswith(
        f"https://app.videoloft.com/cameras/{CAM1}"
    )

    assert c["camera_uidd"] is None
    assert c["camera_name"] == "Unlisted"
    assert c["thumbnail_url"] is None

    ranged = await events_mod.async_get_events(
        runtime,
        start_ms=BASE + 10000,
        end_ms=BASE + 20000,
        limit=10,
        user_id=USER_ID,
    )
    assert [event["id"] for event in ranged["events"]] == ["a", "c", "b"]
    assert ranged["truncated"] is False
    assert ranged["supported_labels"] == ["motion", "person", "vehicle"]
    assert ranged["events"][-1]["camera_uidd"] == CAM2
    assert ranged["events"][-1]["camera_name"] == "Back"
    assert ranged["events"][-1]["labels"] == ["motion"]

    label_filtered = await events_mod.async_get_events(
        runtime,
        start_ms=BASE,
        end_ms=BASE + 40000,
        labels=["car"],
        limit=10,
        user_id=USER_ID,
    )
    assert [event["id"] for event in label_filtered["events"]] == ["a"]

    clamped = await events_mod.async_get_events(
        runtime,
        start_ms=BASE,
        end_ms=BASE + 40000,
        limit=999,
        user_id=USER_ID,
    )
    assert api.last_calls == []
    assert clamped["events"]


async def test_thumbnail_signing_privacy_and_failures(monkeypatch, caplog):
    """Tokens are minted per response with user scope and never logged."""
    api = FakeAPI(
        recent_handler=lambda *args: [
            {"alert": "privacy-1", "startt": BASE, "labels": ["Motion"]}
        ]
    )
    media = FakeMedia()
    runtime = make_runtime(api=api, media=media)

    with caplog.at_level(logging.DEBUG):
        result = await events_mod.async_get_events(
            runtime,
            camera_uidds=[CAM1],
            start_ms=BASE,
            end_ms=BASE,
            limit=1,
            user_id=USER_ID,
        )
    assert result["events"][0]["thumbnail_url"] == (
        "/api/videoloft/media/tok-privacy-1/event-thumb"
    )
    assert "tok-privacy-1" not in caplog.text
    assert media.calls == [
        {
            "user_id": USER_ID,
            "entry_id": ENTRY_ID,
            "kind": "event_thumbnail",
            "camera_uidd": CAM1,
            "event_id": "privacy-1",
        },
        {
            "user_id": USER_ID,
            "entry_id": ENTRY_ID,
            "kind": "event_still",
            "camera_uidd": CAM1,
            "event_id": "privacy-1",
        },
    ]

    # Without a HA user there is no user-scoped token minted.
    media.calls.clear()
    anonymous = await events_mod.async_get_events(
        runtime,
        camera_uidds=[CAM1],
        start_ms=BASE,
        end_ms=BASE,
        limit=1,
        user_id=None,
    )
    assert anonymous["events"][0]["thumbnail_url"] is None
    assert anonymous["events"][0]["thumbnail_expires_at"] is None
    assert media.calls == []

    # Signer failures degrade to no thumbnail, never a failed event response.
    failing_media = FakeMedia(fail=True)
    failing_runtime = make_runtime(api=api, media=failing_media)
    failed = await events_mod.async_get_events(
        failing_runtime,
        camera_uidds=[CAM1],
        start_ms=BASE,
        end_ms=BASE,
        limit=1,
        user_id=USER_ID,
    )
    assert failed["events"][0]["id"] == "privacy-1"
    assert failed["events"][0]["thumbnail_url"] is None
    assert failed["events"][0]["thumbnail_expires_at"] is None

    # Recording URL helper failures also stay None and do not break the event.
    monkeypatch.setattr(
        events_mod,
        "build_app_recording_url",
        lambda *args: (_ for _ in ()).throw(RuntimeError("bad url")),
    )
    bad_url = await events_mod.async_get_events(
        runtime,
        camera_uidds=[CAM1],
        start_ms=BASE,
        end_ms=BASE,
        limit=1,
        user_id=USER_ID,
    )
    assert bad_url["events"][0]["recording_url"] is None


async def test_event_detail_uses_index_and_fetches_vehicle_analytics(caplog):
    """Detail uses the short-lived event index and returns analytics safely."""
    api = FakeAPI(
        recent_handler=lambda *args: [
            {
                "alert": "detail-1",
                "startt": BASE,
                "endt": BASE + 1000,
                "labels": ["Person"],
            }
        ],
        analytics_handler=lambda logger, uidd, event_id: [
            {"make": "TEST", "model": "ONE", "licencePlate": "TEST-123"}
        ],
    )
    media = FakeMedia()
    runtime = make_runtime(api=api, media=media, cameras=[
        {"uid": "100", "id": "1", "phonename": "Front", "logger": "logger-a.example.com"}
    ])

    await events_mod.async_get_events(
        runtime,
        camera_uidds=[CAM1],
        start_ms=BASE,
        end_ms=BASE + 1000,
        user_id=USER_ID,
    )
    api.last_calls.clear()
    api.recent_calls.clear()
    media.calls.clear()

    with caplog.at_level(logging.DEBUG):
        detail = await events_mod.async_get_event_detail(
            runtime,
            camera_uidd=CAM1,
            event_id="detail-1",
            user_id=USER_ID,
        )

    assert api.last_calls == []
    assert api.recent_calls == []
    assert api.analytics_calls == [("logger-a.example.com", CAM1, "detail-1")]
    assert detail["event"]["id"] == "detail-1"
    assert detail["event"]["camera_name"] == "Front"
    assert detail["event"]["labels"] == ["person"]
    assert detail["event"]["thumbnail_url"] == (
        "/api/videoloft/media/tok-detail-1/event-thumb"
    )
    assert detail["vehicle_analytics"] == [
        {"make": "TEST", "model": "ONE", "licencePlate": "TEST-123"}
    ]
    assert "TEST-123" not in caplog.text


async def test_event_detail_cache_miss_fallbacks_and_failures(monkeypatch):
    """Detail falls back to last events/camera query; failures stay empty."""
    api = FakeAPI(
        last_handler=lambda limit: [
            {
                "alert": "last-detail",
                "startt": BASE,
                "uidd": CAM1,
                "labels": ["Vehicle"],
            }
        ],
    )
    runtime = make_runtime(api=api, cameras=[
        {"uid": "100", "id": "1", "phonename": "Front", "logger": "logger-a.example.com"}
    ])
    detail = await events_mod.async_get_event_detail(
        runtime,
        camera_uidd=CAM1,
        event_id="last-detail",
        user_id=USER_ID,
    )
    assert detail["event"]["id"] == "last-detail"
    assert detail["event"]["labels"] == ["vehicle"]
    assert api.last_calls == [EVENT_MAX_LIMIT]

    # Unknown camera returns empty without any API interaction.
    api.last_calls.clear()
    missing = await events_mod.async_get_event_detail(
        runtime,
        camera_uidd="999.9",
        event_id="x",
        user_id=USER_ID,
    )
    assert missing == {"event": None, "vehicle_analytics": []}
    assert api.last_calls == []

    # Cache miss and no account event -> per-camera 24h fallback then analytics error.
    now = BASE + 1_000_000
    monkeypatch.setattr(events_mod, "_now_ms", lambda: now)
    fallback_api = FakeAPI(
        last_handler=lambda limit: [],
        recent_handler=lambda *args: [],
        analytics_handler=lambda *args: RuntimeError("analytics unavailable"),
    )
    fallback_runtime = make_runtime(api=fallback_api, cameras=[
        {"uid": "100", "id": "1", "phonename": "Front", "logger": "logger-a.example.com"}
    ])
    fallback = await events_mod.async_get_event_detail(
        fallback_runtime,
        camera_uidd=CAM1,
        event_id="absent",
        user_id=USER_ID,
    )
    assert fallback_api.last_calls == [EVENT_MAX_LIMIT]
    assert fallback_api.recent_calls == [
        ("logger-a.example.com", CAM1, now - 24 * 60 * 60 * 1000, now)
    ]
    assert fallback == {"event": None, "vehicle_analytics": []}


async def test_event_platform_seeds_no_fire_then_fires_once_per_new_event(
    hass: HomeAssistant,
):
    """Event platform seeds without firing, then triggers and fires bus once."""
    api = FakeAPI(
        last_handler=lambda limit: [
            {
                "alert": "seed-1",
                "startt": BASE,
                "uidd": CAM1,
                "labels": ["Motion"],
            }
        ]
    )
    runtime = make_runtime(api=api)
    hass.data.setdefault(DOMAIN, {})[ENTRY_ID] = runtime
    entry = MockConfigEntry(
        domain=DOMAIN, entry_id=ENTRY_ID, title="Videoloft", data={}
    )

    captured: list[Any] = []

    def add_entities(entities):
        captured.extend(entities)

    await event_mod.async_setup_entry(hass, entry, add_entities)
    assert api.last_calls == [20]
    assert len(captured) == 3
    entity = captured[0]
    assert entity.unique_id == f"videoloft_event_{ENTRY_ID}"
    assert entity.name == "Videoloft Event"
    assert entity.event_types == list(EVENT_TYPES)
    assert entity.device_info["identifiers"] == {
        (DOMAIN, f"account_{ENTRY_ID}")
    }
    assert entity.device_info["name"] == "Videoloft"
    assert entity.device_info["manufacturer"] == "Videoloft"
    assert len(runtime.extra["cleanups"]) == 1

    platform = MockEntityPlatform(hass, domain=DOMAIN, platform_name="event")
    await platform.async_add_entities(captured)

    fired: list[Any] = []

    @callback
    def _capture_fired(event):
        fired.append(event)

    hass.bus.async_listen(EVENT_BUS_EVENT, _capture_fired)

    # First refresh seeded seed-1; adding/refreshing without new events fires nothing.
    assert fired == []
    await entity.coordinator.async_refresh()
    assert fired == []

    # New valid event: fires entity trigger + bus exactly once.
    api.last_handler = lambda limit: [
        {
            "alert": "seed-1",
            "startt": BASE,
            "uidd": CAM1,
            "labels": ["Motion"],
        },
        {
            "alert": "new-1",
            "startt": BASE + 1000,
            "endt": BASE + 2000,
            "uidd": CAM1,
            "labels": ["Car"],
        },
    ]
    await entity.coordinator.async_refresh()
    assert len(fired) == 1
    assert fired[0].data == {
        "event_id": "new-1",
        "camera_uidd": CAM1,
        "camera_name": "Front",
        "start_ms": BASE + 1000,
        "end_ms": BASE + 2000,
        "duration_ms": 1000,
        "labels": ["vehicle"],
        "event_type": "vehicle",
        "event_types": ["vehicle"],
    }
    assert "thumbnail_url" not in fired[0].data
    assert entity.state_attributes["event_type"] == "vehicle"
    assert entity.state_attributes["event_id"] == "new-1"

    # Polling the same event again does not fire a duplicate.
    await entity.coordinator.async_refresh()
    assert len(fired) == 1

    # Unknown source label maps to HA event type "unknown"; invalid skipped.
    api.last_handler = lambda limit: [
        {"alert": "invalid-no-time"},
        {"startt": BASE},
        {
            "alert": "new-2",
            "startt": BASE + 3000,
            "cameraName": "Unlisted",
            "labels": ["Mystery"],
        },
    ]
    await entity.coordinator.async_refresh()
    assert len(fired) == 2
    assert fired[1].data["event_id"] == "new-2"
    assert fired[1].data["camera_uidd"] is None
    assert fired[1].data["camera_name"] == "Unlisted"
    assert fired[1].data["labels"] == ["Mystery"]
    assert entity.state_attributes["event_type"] == "unknown"

    # Cleanup registered in runtime.extra is awaitable and stops the coordinator.
    await runtime.extra["cleanups"][0]()
    platform.async_shutdown()


async def test_event_coordinator_first_fetch_failure_does_not_fire_on_seed(
    hass: HomeAssistant,
):
    """If the initial poll fails, the first successful poll seeds without firing."""
    api = FakeAPI(
        last_handler=lambda limit: RuntimeError("synthetic network failure")
    )
    runtime = make_runtime(api=api)
    coordinator = event_mod.VideoloftEventCoordinator(hass, runtime)
    await coordinator.async_refresh()
    assert coordinator.data == []
    assert coordinator.pop_new_events() == []

    api.last_handler = lambda limit: [
        {"alert": "old-during-failure", "startt": BASE, "uidd": CAM1}
    ]
    await coordinator.async_refresh()
    assert coordinator.pop_new_events() == []
    assert [event["id"] for event in coordinator.data] == ["old-during-failure"]

    api.last_handler = lambda limit: [
        {"alert": "old-during-failure", "startt": BASE, "uidd": CAM1},
        {"alert": "after-seed", "startt": BASE + 1000, "uidd": CAM1},
    ]
    await coordinator.async_refresh()
    new_events = coordinator.pop_new_events()
    assert [event["id"] for event in new_events] == ["after-seed"]
    assert new_events[0]["primary_type"] == "unknown"
    assert coordinator.pop_new_events() == []
    await coordinator.async_shutdown()


async def test_event_smart_markers_use_exact_scoped_intervals_and_cache():
    class TracksAPI(FakeAPI):
        def __init__(self):
            super().__init__(last_handler=lambda _: [{
                "alert": "1001", "uidd": CAM1, "startt": BASE, "endt": BASE + 20000,
            }])
            self.track_calls = []
        async def get_smart_motion_tracks(self, uidd, start, end, labels):
            self.track_calls.append((uidd, start, end, labels))
            return [{"group_id": "private-group", "oldest_start_ms": BASE, "tracks": [
                {"event_id": "1001", "label": "person", "start_ms": BASE - 1000, "end_ms": BASE + 2000},
                {"event_id": "1001", "label": "person", "start_ms": BASE + 1000, "end_ms": BASE + 3000},
                {"event_id": "1001", "label": "vehicle", "start_ms": BASE + 10000, "end_ms": BASE + 15000},
                {"event_id": "1002", "label": "vehicle", "start_ms": BASE + 4000, "end_ms": BASE + 5000},
            ]}]
    api = TracksAPI()
    runtime = make_runtime(api=api, cameras=[{
        "uid": "100", "id": "1", "logger": "logger-a.example.com",
        "analyticsEnabled": 1, "analyticsScheme": '["smart"]',
    }])
    # Service/unauthorized callers use the default without extra track calls.
    detail = await events_mod.async_get_event_detail(runtime, camera_uidd=CAM1, event_id="1001", user_id=USER_ID)
    assert "smart_markers" not in detail["event"]
    assert api.track_calls == []
    for _ in range(2):
        detail = await events_mod.async_get_event_detail(
            runtime, camera_uidd=CAM1, event_id="1001", user_id=USER_ID, include_smart_markers=True,
        )
        assert detail["event"]["smart_markers"] == [
            {"label": "person", "start_ms": BASE, "end_ms": BASE + 3000},
            {"label": "vehicle", "start_ms": BASE + 10000, "end_ms": BASE + 15000},
        ]
        assert detail["event"]["smart_markers_state"] == "available"
        assert "private-group" not in str(detail)
    assert api.track_calls == [(CAM1, BASE, BASE + 20000, [])]
