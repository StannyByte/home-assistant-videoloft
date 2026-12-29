"""Genuine analytics aggregates; unavailable differs from an empty source."""
from types import SimpleNamespace

from custom_components.videoloft.dashboard_analytics import async_dashboard_analytics


class Source:
    def __init__(self, fail=False):
        self.calls = []
        self.fail = fail

    async def get_smart_motion_tracks(self, uidd, start_ms, end_ms, labels):
        assert labels == []
        self.calls.append(uidd)
        if self.fail and uidd == "owner.2":
            raise RuntimeError("Synthetic failure")
        return [
            {"group_id": "group-1", "oldest_start_ms": start_ms, "tracks": [
                {"event_id": "same", "label": "person", "start_ms": start_ms, "end_ms": end_ms},
                {"event_id": "same", "label": "person", "start_ms": start_ms, "end_ms": end_ms},
            ]},
            {"group_id": "group-2", "oldest_start_ms": start_ms, "tracks": [
                {"event_id": "same", "label": "person", "start_ms": start_ms, "end_ms": end_ms},
            ]},
        ]


def camera(uidd, logger, scheme="smart", enabled=True):
    return (uidd, {"analyticsEnabled": enabled, "analyticsScheme": scheme, "logger": logger})


async def test_aggregate_tracks_by_camera_and_cache_by_scope():
    source = Source()
    runtime = SimpleNamespace(api=source, extra={})
    cameras = [
        camera("owner.1", "logger1.example"),
        camera("owner.2", "logger1.example"),
        camera("owner.3", "logger2.example"),
        camera("owner.4", "logger2.example", "people-lc"),
        camera("owner.5", "logger2.example", "lpr-night"),
        camera("owner.6", "logger2.example", enabled=False),
    ]
    result = await async_dashboard_analytics(runtime, cameras)
    assert result["end_ms"] - result["start_ms"] == 86400000
    assert result["smart_motion"] == {
        "state": "available", "camera_count": 3,
        "labels": [{"label": "Person", "count": 6}, {"label": "Vehicle", "count": 0}],
    }
    assert result["lpr"]["camera_count"] == 1
    assert result["people_counting"]["camera_count"] == 1
    assert len(source.calls) == 3
    assert set(source.calls) == {"owner.1", "owner.2", "owner.3"}
    assert await async_dashboard_analytics(runtime, cameras) == result
    assert len(source.calls) == 3
    scoped = await async_dashboard_analytics(runtime, cameras[:1])
    assert scoped["smart_motion"]["labels"][0]["count"] == 2
    assert len(source.calls) == 4


async def test_partial_failure_is_unavailable_not_apparently_complete():
    source = Source(fail=True)
    runtime = SimpleNamespace(api=source, extra={})
    result = await async_dashboard_analytics(runtime, [
        camera("owner.1", "logger1.example"), camera("owner.2", "logger2.example"),
    ])
    assert result["smart_motion"] == {"state": "unavailable", "labels": [], "camera_count": 2}
    assert result["lpr"]["state"] == "not_enabled"
    assert result["people_counting"]["state"] == "not_enabled"


async def test_people_in_and_out_are_separate_and_scope_rows():
    class People(Source):
        async def get_people_counts(self, uidds, start, end, zone):
            assert uidds == ["owner.4"] and zone == "Europe/London"
            assert end - start == 86400000
            return [
                {"uid": "owner", "deviceid": 4, "in": 4, "out": 2},
                {"uid": "owner", "deviceid": 4, "in": 2, "out": 1},
                {"uid": "owner", "deviceid": 9, "in": 100, "out": 100},
            ]
    runtime = SimpleNamespace(api=People(), extra={})
    result = await async_dashboard_analytics(runtime, [
        camera("owner.4", "logger1.example", "people-lc"),
    ], "Europe/London")
    assert result["people_counting"] == {
        "state": "available", "camera_count": 1, "count": 6, "out": 3,
    }


async def test_people_empty_is_confirmed_zero_and_invalid_is_unavailable():
    class People(Source):
        async def get_people_counts(self, *args):
            return []
    runtime = SimpleNamespace(api=People(), extra={})
    cameras = [camera("owner.4", "logger1.example", "people-lc")]
    result = await async_dashboard_analytics(runtime, cameras)
    assert result["people_counting"]["count"] == 0
    assert result["people_counting"]["out"] == 0
    class InvalidPeople(Source):
        async def get_people_counts(self, *args):
            return [{"uid": "owner", "deviceid": 4, "in": "bad", "out": 0}]
    result = await async_dashboard_analytics(SimpleNamespace(api=InvalidPeople(), extra={}), cameras)
    assert result["people_counting"]["state"] == "unavailable"
    assert result["people_counting"]["count"] is None


async def test_lpr_only_reads_count_not_plate_data():
    class LPR(Source):
        async def get_vehicle_count(self, uidds, start):
            assert uidds == ["owner.5"]
            return 0
    runtime = SimpleNamespace(api=LPR(), extra={})
    result = await async_dashboard_analytics(runtime, [
        camera("owner.5", "logger1.example", '["lpr","smart"]'),
        camera("owner.4", "logger1.example", "people-lc"),
    ])
    assert result["lpr"] == {"state": "available", "camera_count": 1, "detections": 0}
    assert result["smart_motion"]["camera_count"] == 1
    assert result["people_counting"]["state"] == "unavailable"


async def test_smart_motion_pages_by_oldest_track_and_dedupes_result_groups():
    class Paged(Source):
        async def get_smart_motion_tracks(self, uidd, start, end, labels):
            assert labels == []
            self.calls.append((start, end))
            if len(self.calls) == 1:
                # Same recording event has many independent Smart Motion groups.
                return [
                    {"group_id": f"group-{i}", "oldest_start_ms": start + 10000 + i * 1000,
                     "tracks": [{"event_id": "same", "label": "vehicle"}]}
                    for i in range(50)
                ]
            assert end == start + 10000
            return [
                {"group_id": "group-0", "oldest_start_ms": end,
                 "tracks": [{"event_id": "same", "label": "vehicle"}]},
                {"group_id": "older", "oldest_start_ms": start + 1000,
                 "tracks": [{"event_id": "same", "label": "vehicle"},
                            {"event_id": "same", "label": "person"},
                            {"event_id": "same", "label": "vehicle"}]},
            ]
    source = Paged()
    runtime = SimpleNamespace(api=source, extra={})
    result = await async_dashboard_analytics(runtime, [camera("owner.1", "logger1.example")])
    assert len(source.calls) == 2
    assert result["smart_motion"] == {
        "state": "available", "camera_count": 1,
        "labels": [{"label": "Vehicle", "count": 51}, {"label": "Person", "count": 1}],
    }


async def test_smart_motion_stalled_full_page_and_budget_are_not_exact_counts():
    class Stalled(Source):
        async def get_smart_motion_tracks(self, uidd, start, end, labels):
            return [
                {"group_id": f"group-{i}", "oldest_start_ms": end,
                 "tracks": [{"event_id": "same", "label": "vehicle"}]}
                for i in range(50)
            ]
    runtime = SimpleNamespace(api=Stalled(), extra={})
    result = await async_dashboard_analytics(runtime, [camera("owner.1", "logger1.example")])
    assert result["smart_motion"] == {"state": "partial", "camera_count": 1, "labels": []}

    class Full(Source):
        async def get_smart_motion_tracks(self, uidd, start, end, labels):
            self.calls.append(end)
            return [
                {"group_id": f"{end}-{i}", "oldest_start_ms": end - 1000,
                 "tracks": [{"event_id": "same", "label": "person"}]}
                for i in range(50)
            ]
    source = Full()
    result = await async_dashboard_analytics(SimpleNamespace(api=source, extra={}), [
        camera("owner.1", "logger1.example"),
    ])
    assert len(source.calls) == 8
    assert result["smart_motion"]["state"] == "partial"
    assert result["smart_motion"]["labels"] == []
