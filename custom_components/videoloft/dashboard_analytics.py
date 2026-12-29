"""Bounded, account-scoped dashboard aggregates from real provider analytics."""
from __future__ import annotations

import asyncio
import json
import time
from typing import Any


_CACHE_SECONDS = 120
_ERROR_CACHE_SECONDS = 30
_WINDOW_MS = 24 * 60 * 60 * 1000
_TIMEOUT_SECONDS = 8
_MAX_GROUPS = 32
_TRACK_PAGE_SIZE = 50
_TRACK_MAX_PAGES = 8
_TRACK_TOTAL_TIMEOUT = 15
_MAX_CACHE_ENTRIES = 16


def _schemes(value: Any) -> tuple[str, ...]:
    if isinstance(value, str):
        try:
            decoded = json.loads(value)
        except ValueError:
            decoded = value
        value = decoded
    if isinstance(value, str):
        value = [value]
    if not isinstance(value, (list, tuple)):
        return ()
    return tuple(item.strip().lower() for item in value if isinstance(item, str) and item.strip())


def _enabled(value: Any) -> bool:
    return value is True or value == 1 or value == "1" or value == "true"


def smart_motion_enabled(camera: dict[str, Any]) -> bool:
    """Check the advertised Smart Motion entitlement/legacy aliases."""
    return _enabled(camera.get("analyticsEnabled")) and any(
        scheme in {"videoloft", "smart", "ai-detection", "standard"}
        for scheme in _schemes(camera.get("analyticsScheme"))
    )


def _eligible(cameras: list[tuple[str, dict[str, Any]]]) -> tuple[list, list, list]:
    """Use advertised enabled schemes, never infer optional subscriptions."""
    smart, lpr, people = [], [], []
    for uidd, camera in cameras:
        if not _enabled(camera.get("analyticsEnabled")):
            continue
        schemes = _schemes(camera.get("analyticsScheme"))
        if smart_motion_enabled(camera):
            smart.append((uidd, camera))
        if any(s == "lpr" or s.startswith("lpr-") for s in schemes):
            lpr.append((uidd, camera))
        if any(s == "people-lc" for s in schemes):
            people.append((uidd, camera))
    return smart, lpr, people


def _count(value: Any) -> int:
    if isinstance(value, bool):
        raise ValueError("Invalid aggregate count")
    if isinstance(value, int) and value >= 0:
        return value
    if isinstance(value, str) and value.isascii() and value.isdigit() and len(value) <= 15:
        return int(value)
    raise ValueError("Invalid aggregate count")


async def _smart_motion(runtime: Any, cameras: list, start_ms: int, end_ms: int) -> dict[str, Any]:
    """Count distinct actual Smart Motion recording events per provider class."""
    result = {"state": "not_enabled" if not cameras else "unavailable", "labels": [], "camera_count": len(cameras)}
    if not cameras:
        return result
    fetch = getattr(runtime.api, "get_smart_motion_tracks", None)
    if not callable(fetch) or len(cameras) > _MAX_GROUPS:
        return result
    semaphore = asyncio.Semaphore(4)

    async def get_camera(uidd: str) -> dict[str, Any]:
        found = {"person": set(), "vehicle": set()}
        cursor = end_ms
        for _ in range(_TRACK_MAX_PAGES):
            async with semaphore:
                groups = await fetch(uidd, start_ms, cursor, [])
            if not isinstance(groups, list) or len(groups) > _TRACK_PAGE_SIZE:
                raise ValueError("Invalid Smart Motion page")
            oldest = None
            for group in groups:
                if (
                    not isinstance(group, dict) or not isinstance(group.get("tracks"), list)
                    or not isinstance(group.get("group_id"), str) or not group["group_id"]
                    or not isinstance(group.get("oldest_start_ms"), int)
                ):
                    raise ValueError("Invalid Smart Motion group")
                group_id = group["group_id"]
                group_start = group["oldest_start_ms"]
                oldest = group_start if oldest is None else min(oldest, group_start)
                for track in group["tracks"]:
                    label = track.get("label")
                    if label not in found:
                        raise ValueError("Invalid Smart Motion class")
                    # Count actual result cards, not individual objects,
                    # tracks, or recording IDs shared by multiple groups.
                    found[label].add(group_id)
            if len(groups) < _TRACK_PAGE_SIZE:
                return {"complete": True, "counts": {label: len(ids) for label, ids in found.items()}}
            # Native web UI pages backward inclusively from the oldest track
            # start. The boundary group may be repeated; the sets dedupe it.
            if oldest is None or oldest >= cursor:
                return {"complete": False}
            if oldest < start_ms:
                return {"complete": True, "counts": {label: len(ids) for label, ids in found.items()}}
            if oldest == start_ms:
                # There can be other groups at that exact inclusive boundary.
                # A full page doesn't establish that all were received.
                return {"complete": False}
            cursor = oldest
        return {"complete": False}

    try:
        sources = await asyncio.wait_for(
            asyncio.gather(*(get_camera(uidd) for uidd, _ in cameras), return_exceptions=True),
            timeout=_TRACK_TOTAL_TIMEOUT,
        )
        labels = {"person": 0, "vehicle": 0}
        if any(not isinstance(source, dict) for source in sources):
            return result
        if any(not source.get("complete") for source in sources):
            return {**result, "state": "partial"}
        for source in sources:
            for label, count in source["counts"].items():
                labels[label] += count
    except Exception:
        return result
    result["state"] = "available"
    result["labels"] = [
        {"label": label.title(), "count": count}
        for label, count in sorted(labels.items(), key=lambda x: (-x[1], x[0]))
    ]
    return result


async def _people_counts(runtime: Any, cameras: list, start_ms: int, end_ms: int, timezone: str) -> dict[str, Any]:
    result = {
        "state": "not_enabled" if not cameras else "unavailable",
        "count": None, "out": None, "camera_count": len(cameras),
    }
    if not cameras:
        return result
    fetch = getattr(runtime.api, "get_people_counts", None)
    if not callable(fetch):
        return result
    uidds = {uidd for uidd, _ in cameras}
    try:
        rows = await asyncio.wait_for(fetch(sorted(uidds), start_ms, end_ms, timezone), timeout=_TIMEOUT_SECONDS)
        if not isinstance(rows, list):
            raise ValueError("Invalid people counts")
        total_in, total_out = 0, 0
        for row in rows:
            if not isinstance(row, dict):
                raise ValueError("Invalid people counts")
            uid, device = row.get("uid"), row.get("deviceid")
            if not isinstance(uid, (str, int)) or not isinstance(device, (str, int)):
                raise ValueError("Invalid count camera")
            if f"{uid}.{device}" not in uidds:
                continue
            total_in += _count(row.get("in"))
            total_out += _count(row.get("out"))
    except Exception:
        return result
    return {**result, "state": "available", "count": total_in, "out": total_out}


async def _lpr_count(runtime: Any, cameras: list, start_ms: int) -> dict[str, Any]:
    result = {
        "state": "not_enabled" if not cameras else "unavailable",
        "detections": None, "camera_count": len(cameras),
    }
    if not cameras:
        return result
    fetch = getattr(runtime.api, "get_vehicle_count", None)
    if not callable(fetch):
        return result
    try:
        count = _count(await asyncio.wait_for(
            fetch(sorted({uidd for uidd, _ in cameras}), start_ms),
            timeout=_TIMEOUT_SECONDS,
        ))
    except Exception:
        return result
    return {**result, "state": "available", "detections": count}


async def async_dashboard_analytics(runtime: Any, cameras: list[tuple[str, dict[str, Any]]], timezone: str = "UTC") -> dict[str, Any]:
    """Cache complete source aggregates only, with authorization scope in cache key."""
    smart, lpr, people = _eligible(cameras)
    key = (timezone, *(tuple(sorted(uidd for uidd, _ in group)) for group in (smart, lpr, people)))
    lock = runtime.extra.setdefault("dashboard_analytics_lock", asyncio.Lock())
    async with lock:
        cache = runtime.extra.setdefault("dashboard_analytics_cache", {})
        current = time.monotonic()
        cached = cache.get(key)
        if cached and cached[0] > current:
            return cached[1]
        end_ms = int(time.time() * 1000)
        start_ms = end_ms - _WINDOW_MS
        smart_result, lpr_result, people_result = await asyncio.gather(
            _smart_motion(runtime, smart, start_ms, end_ms),
            _lpr_count(runtime, lpr, start_ms),
            _people_counts(runtime, people, start_ms, end_ms, timezone),
        )
        result = {
            "start_ms": start_ms, "end_ms": end_ms,
            "smart_motion": smart_result, "lpr": lpr_result,
            "people_counting": people_result,
        }
        ttl = _ERROR_CACHE_SECONDS if any(r["state"] in ("unavailable", "partial") for r in (smart_result, lpr_result, people_result)) else _CACHE_SECONDS
        if len(cache) >= _MAX_CACHE_ENTRIES:
            cache.pop(next(iter(cache)))
        cache[key] = (time.monotonic() + ttl, result)
        return result
