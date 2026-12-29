"""Normalised event history and event detail services for Videoloft.

This module turns the conservative set of event fields we know how to read
from Videoloft's event payloads into stable ``EventView`` dictionaries.  It
never invents an id, timestamp, camera or label: malformed events are skipped
and missing optional values stay ``None``.
"""

from __future__ import annotations

import asyncio
import inspect
import logging
import math
import time
from typing import Any
from urllib.parse import quote

from .api import _valid_host, build_app_recording_url, valid_event_id
from .const import EVENT_DEFAULT_LIMIT, EVENT_MAX_LIMIT
from .dashboard_analytics import smart_motion_enabled
from .runtime import VideoloftRuntime, camera_uidd as runtime_camera_uidd, get_cameras

_LOGGER = logging.getLogger(__name__)

_DEFAULT_WINDOW_MS = 24 * 60 * 60 * 1000
_MAX_WINDOW_MS = 31 * 24 * 60 * 60 * 1000
_PER_CAMERA_CONCURRENCY = 5
MAX_EVENT_CLIP_DURATION_MS = 10 * 60 * 1000
_MEDIA_PREFIX = "/api/videoloft/media"
_EVENT_INDEX_TTL_SECONDS = 30.0
_EVENT_INDEX_MAX_ITEMS = 500

# Only these aliases are canonicalised.  Anything else is preserved as source
# text (trimmed) so the UI never presents a label that was not in the payload.
_LABEL_ALIASES = {
    "motion": "motion",
    "person": "person",
    "people": "person",
    "vehicle": "vehicle",
    "car": "vehicle",
    "animal": "animal",
    "pet": "animal",
    "lpr": "lpr",
    "plate": "lpr",
    "license_plate": "lpr",
    "licence_plate": "lpr",
    "package": "package",
    "parcel": "package",
}

_ANALYTICS_LABEL_KEYS = (
    "type",
    "label",
    "name",
    "class",
    "category",
    "object",
    "objectType",
    "value",
)


def _now_ms() -> int:
    """Return the current wall-clock time in milliseconds."""
    return int(time.time() * 1000)


def _as_ms(value: Any) -> int | None:
    """Parse a positive millisecond timestamp without inventing one."""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        number = float(value)
    elif isinstance(value, str):
        text = value.strip()
        if not text:
            return None
        try:
            number = float(text)
        except ValueError:
            return None
    else:
        return None
    if not math.isfinite(number) or number <= 0:
        return None
    milliseconds = int(number)
    return milliseconds if milliseconds > 0 else None


def _as_id(value: Any) -> str | None:
    """Return a non-empty string event id from a source value."""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, int):
        return str(value)
    if isinstance(value, str):
        text = value.strip()
        return text or None
    return None


def _clean_string(value: Any) -> str | None:
    """Return trimmed non-empty text from a source field."""
    if not isinstance(value, str):
        return None
    text = value.strip()
    return text or None


def canonical_label(value: Any) -> str | None:
    """Canonicalise a known label alias, otherwise preserve source text.

    Known aliases are matched case-insensitively (and across spaces/hyphens,
    e.g. ``"License Plate"``); unknown labels are trimmed and returned as
    written in the source payload.
    """
    if not isinstance(value, str):
        return None
    original = value.strip()
    if not original:
        return None
    key = " ".join(original.split()).lower().replace("-", "_").replace(" ", "_")
    while "__" in key:
        key = key.replace("__", "_")
    return _LABEL_ALIASES.get(key, original)


def _label_key(value: str) -> str:
    """Return a stable comparison key for label filtering."""
    canonical = canonical_label(value)
    return canonical.casefold() if canonical is not None else ""


def _label_from_item(item: Any) -> str | None:
    """Extract one label from a string or an analytics entry dict."""
    if isinstance(item, str):
        return canonical_label(item)
    if isinstance(item, dict):
        for key in _ANALYTICS_LABEL_KEYS:
            label = canonical_label(item.get(key))
            if label is not None:
                return label
    return None


def _extract_labels(value: Any) -> list[str]:
    """Extract labels from a source string, list or tuple."""
    if isinstance(value, str):
        label = canonical_label(value)
        return [label] if label is not None else []
    if not isinstance(value, (list, tuple)):
        return []
    labels: list[str] = []
    seen: set[str] = set()
    for item in value:
        label = _label_from_item(item)
        if label is None:
            continue
        key = label.casefold()
        if key not in seen:
            seen.add(key)
            labels.append(label)
    return labels


def _has_analytics_payload(value: Any) -> bool:
    """Return True when the source carries non-empty analytics content."""
    if isinstance(value, str):
        return bool(value.strip())
    if isinstance(value, dict):
        return bool(value)
    if isinstance(value, (list, tuple, set)):
        return any(
            bool(item.strip()) if isinstance(item, str) else bool(item)
            for item in value
        )
    return False


def _extract_camera_uidd(raw: dict[str, Any]) -> str | None:
    """Conservatively extract a camera uidd from event fields."""
    for key in ("uidd", "camera_uidd", "cameraUidd"):
        value = raw.get(key)
        if isinstance(value, int) and not isinstance(value, bool):
            return str(value)
        text = _clean_string(value)
        if text:
            return text
    camera = raw.get("camera")
    if isinstance(camera, dict):
        for key in ("uidd", "camera_uidd", "cameraUidd"):
            text = _clean_string(camera.get(key))
            if text:
                return text
    uid = raw.get("uid")
    device_id = raw.get("deviceid", raw.get("deviceId", raw.get("device_id")))
    if uid is not None and device_id is not None:
        if isinstance(uid, bool) or isinstance(device_id, bool):
            return None
        uid_text = _clean_string(uid) or (
            str(uid) if isinstance(uid, int) else None
        )
        device_text = _clean_string(device_id) or (
            str(device_id) if isinstance(device_id, int) else None
        )
        if uid_text and device_text:
            return f"{uid_text}.{device_text}"
    return None


def _extract_camera_name(raw: dict[str, Any]) -> str | None:
    """Conservatively extract a display camera name from event fields."""
    for key in ("camera_name", "cameraName", "phonename"):
        text = _clean_string(raw.get(key))
        if text:
            return text
    camera = raw.get("camera")
    if isinstance(camera, str):
        return _clean_string(camera)
    if isinstance(camera, dict):
        for key in ("name", "phonename"):
            text = _clean_string(camera.get(key))
            if text:
                return text
    return None


def extract_source_event(raw: Any) -> dict[str, Any] | None:
    """Extract a validated, source-faithful event from a raw payload.

    Legacy shapes accepted: id from ``alert``/``id``/``eventId``; start from
    ``startt``/``startTime``; end from ``endt``/``endTime``; camera from
    ``uidd``/camera fields (or ``uid`` + ``deviceId``); labels from
    ``labels`` and ``analytics`` lists.  Returns ``None`` when a valid id or
    positive numeric start timestamp is missing.  No optional field is
    fabricated.
    """
    if not isinstance(raw, dict):
        return None

    event_id = None
    for key in ("alert", "id", "eventId"):
        event_id = _as_id(raw.get(key))
        if event_id is not None:
            break
    if event_id is None:
        return None

    start_ms = None
    for key in ("startt", "startTime"):
        start_ms = _as_ms(raw.get(key))
        if start_ms is not None:
            break
    if start_ms is None:
        return None

    end_ms = None
    for key in ("endt", "endTime"):
        end_ms = _as_ms(raw.get(key))
        if end_ms is not None:
            break
    if end_ms is not None and end_ms < start_ms:
        end_ms = None
    duration_ms = end_ms - start_ms if end_ms is not None else None

    labels_raw = raw.get("labels")
    analytics_raw = raw.get("analytics")
    labels: list[str] = []
    seen: set[str] = set()
    for label in (*_extract_labels(labels_raw), *_extract_labels(analytics_raw)):
        key = label.casefold()
        if key not in seen:
            seen.add(key)
            labels.append(label)

    event_type = labels[0] if labels else None
    has_analytics = bool(labels) or _has_analytics_payload(analytics_raw)

    return {
        "id": event_id,
        "camera_uidd": _extract_camera_uidd(raw),
        "camera_name": _extract_camera_name(raw),
        "start_ms": start_ms,
        "end_ms": end_ms,
        "duration_ms": duration_ms,
        "labels": labels,
        "event_type": event_type,
        "logger": _extract_logger(raw),
        "has_analytics": has_analytics,
    }


def primary_event_type(labels: Any) -> str:
    """Return the first recognised HA event type from labels, else unknown."""
    from .const import EVENT_TYPES

    if isinstance(labels, str):
        labels = [labels]
    if isinstance(labels, (list, tuple)):
        for label in labels:
            canonical = canonical_label(label)
            if canonical is None:
                continue
            if canonical in EVENT_TYPES and canonical != "unknown":
                return canonical
    return "unknown"


def _extract_logger(raw: dict[str, Any]) -> str | None:
    """Extract an optional logger host from an event record."""
    for key in ("logger", "logger_server", "loggerServer"):
        text = _clean_string(raw.get(key))
        if text:
            return text
    return None


def _camera_logger(camera: dict[str, Any] | None) -> str | None:
    """Return the logger host from a raw camera dict."""
    if not isinstance(camera, dict):
        return None
    for key in ("logger", "logger_server", "loggerServer"):
        text = _clean_string(camera.get(key))
        if text:
            return text
    return None


def _camera_name(camera: dict[str, Any] | None, uidd: str) -> str:
    """Return the display name for a known runtime camera."""
    if isinstance(camera, dict):
        for key in ("phonename", "name"):
            text = _clean_string(camera.get(key))
            if text:
                return text
    return f"Camera {uidd}"


def _build_recording_url(
    camera_uidd: str | None,
    logger: str | None,
    event_id: str | None,
    start_ms: int | None,
) -> str | None:
    """Call the API adapter's pure recording URL builder safely."""
    if not (camera_uidd and logger and event_id and start_ms):
        return None
    try:
        url = build_app_recording_url(camera_uidd, logger, event_id, start_ms)
    except Exception:  # pragma: no cover - defensive around adapter errors
        return None
    return url if isinstance(url, str) and url else None


async def _issue_thumbnail(
    runtime: VideoloftRuntime,
    *,
    camera_uidd: str | None,
    event_id: str,
    user_id: str | None,
) -> tuple[str | None, int | None]:
    """Mint a fresh scoped event thumbnail token for one response."""
    if not (camera_uidd and user_id and runtime.media is not None):
        return None, None
    issue = getattr(runtime.media, "issue", None)
    if not callable(issue):
        return None, None
    try:
        result = issue(
            user_id=user_id,
            entry_id=runtime.entry_id,
            kind="event_thumbnail",
            camera_uidd=camera_uidd,
            event_id=event_id,
        )
        if inspect.isawaitable(result):
            result = await result
        token, expires_at = result
        if not isinstance(token, str) or not token:
            return None, None
        expires = int(expires_at) if expires_at is not None else None
    except Exception:
        return None, None
    url = f"{_MEDIA_PREFIX}/{quote(token, safe='')}/event-thumb"
    return url, expires


async def _issue_still(
    runtime: VideoloftRuntime,
    *,
    camera_uidd: str | None,
    event_id: str,
    user_id: str | None,
) -> tuple[str | None, int | None]:
    """Mint a scoped high-resolution event still URL."""
    if not (camera_uidd and event_id and user_id and runtime.media is not None):
        return None, None
    issue = getattr(runtime.media, "issue", None)
    if not callable(issue):
        return None, None
    try:
        result = issue(
            user_id=user_id,
            entry_id=runtime.entry_id,
            kind="event_still",
            camera_uidd=camera_uidd,
            event_id=event_id,
        )
        if inspect.isawaitable(result):
            result = await result
        token, expires_at = result
        if not isinstance(token, str) or not token:
            return None, None
        expires = int(expires_at) if expires_at is not None else None
    except Exception:
        return None, None
    url = f"{_MEDIA_PREFIX}/{quote(token, safe='')}/hd-still.jpg"
    return url, expires


async def _issue_clip(
    runtime: VideoloftRuntime,
    *,
    camera_uidd: str | None,
    event_id: str,
    start_ms: int | None,
    end_ms: int | None,
    stream_name: str | None,
    user_id: str | None,
) -> tuple[str | None, int | None]:
    """Mint a scoped event clip token when the clip URL is constructible."""
    if not (
        camera_uidd
        and event_id
        and user_id
        and runtime.media is not None
        and isinstance(start_ms, int)
        and isinstance(end_ms, int)
        and end_ms > start_ms
        and end_ms - start_ms <= MAX_EVENT_CLIP_DURATION_MS
        and isinstance(stream_name, str)
        and stream_name
    ):
        return None, None
    issue = getattr(runtime.media, "issue", None)
    if not callable(issue):
        return None, None
    try:
        result = issue(
            user_id=user_id,
            entry_id=runtime.entry_id,
            kind="event_clip",
            camera_uidd=camera_uidd,
            event_id=event_id,
            start_ms=start_ms,
            end_ms=end_ms,
        )
        if inspect.isawaitable(result):
            result = await result
        token, expires_at = result
        if not isinstance(token, str) or not token:
            return None, None
        expires = int(expires_at) if expires_at is not None else None
    except Exception:
        return None, None
    url = f"{_MEDIA_PREFIX}/{quote(token, safe='')}/clip.mp4"
    return url, expires


async def _resolve_logger(
    runtime: VideoloftRuntime,
    uidd: str | None,
    camera: dict[str, Any] | None,
    cache: dict[str, str | None],
    event_logger: str | None = None,
) -> str | None:
    """Resolve a validated logger host, preferring authoritative camera data.

    Event payloads (and camera payloads) can carry a logger field, so every
    candidate is validated as a public HTTPS hostname and the authoritative
    camera/API logger always wins over an event-supplied value.
    """
    logger = _valid_host(_camera_logger(camera))
    if logger:
        return logger
    if uidd and uidd in cache:
        cached = _valid_host(cache[uidd])
        if cached:
            return cached
        if cache[uidd] is not None:
            cache[uidd] = None
    resolved: str | None = None
    if uidd:
        resolver = getattr(runtime.api, "get_logger_server", None)
        if callable(resolver):
            try:
                result = resolver(uidd)
                if inspect.isawaitable(result):
                    result = await result
                resolved = _valid_host(_clean_string(result))
            except Exception:
                resolved = None
        cache[uidd] = resolved
    if resolved:
        return resolved
    # Only fall back to an event-supplied logger when no authoritative logger
    # exists, and only after the same host validation.
    return _valid_host(event_logger)


async def _build_event_view(
    runtime: VideoloftRuntime,
    extracted: dict[str, Any],
    *,
    camera_uidd: str | None,
    camera: dict[str, Any] | None,
    logger: str | None,
    user_id: str | None,
) -> dict[str, Any]:
    """Build the public EventView dictionary for one extracted event."""
    camera_name = (
        _camera_name(camera, camera_uidd)
        if camera is not None and camera_uidd is not None
        else (extracted["camera_name"] or "Unknown camera")
    )
    thumbnail_url, thumbnail_expires_at = await _issue_thumbnail(
        runtime,
        camera_uidd=camera_uidd,
        event_id=extracted["id"],
        user_id=user_id,
    )
    recording_url = _build_recording_url(
        camera_uidd,
        logger,
        extracted["id"],
        extracted["start_ms"],
    )
    stream_name = None
    if isinstance(camera, dict):
        candidate = camera.get("recordedStreamName") or camera.get(
            "recorded_stream_name"
        )
        if isinstance(candidate, str) and candidate:
            stream_name = candidate
    clip_url, clip_expires_at = await _issue_clip(
        runtime,
        camera_uidd=camera_uidd,
        event_id=extracted["id"],
        start_ms=extracted["start_ms"],
        end_ms=extracted["end_ms"],
        stream_name=stream_name,
        user_id=user_id,
    )
    hd_still_url, hd_still_expires_at = await _issue_still(
        runtime,
        camera_uidd=camera_uidd,
        event_id=extracted["id"],
        user_id=user_id,
    )
    return {
        "id": extracted["id"],
        "entry_id": runtime.entry_id,
        "camera_uidd": camera_uidd,
        "camera_name": camera_name,
        "start_ms": extracted["start_ms"],
        "end_ms": extracted["end_ms"],
        "duration_ms": extracted["duration_ms"],
        "labels": list(extracted["labels"]),
        "event_type": extracted["event_type"],
        "thumbnail_url": thumbnail_url,
        "thumbnail_expires_at": thumbnail_expires_at,
        "recording_url": recording_url,
        "clip_url": clip_url,
        "clip_expires_at": clip_expires_at,
        "hd_still_url": hd_still_url,
        "hd_still_expires_at": hd_still_expires_at,
        "has_analytics": extracted["has_analytics"],
    }


def _coerce_limit(limit: Any) -> int:
    """Clamp a requested limit into the contract range."""
    try:
        value = int(limit)
    except (TypeError, ValueError):
        value = EVENT_DEFAULT_LIMIT
    return max(0, min(value, EVENT_MAX_LIMIT))


def _coerce_bound(value: Any) -> int | None:
    """Coerce an optional positive time bound; non-positive means unset."""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, int):
        number = value
    elif isinstance(value, float) and math.isfinite(value):
        number = int(value)
    elif isinstance(value, str):
        try:
            number = int(float(value.strip()))
        except ValueError:
            return None
    else:
        return None
    return number if number > 0 else None


def _camera_lookup(runtime: VideoloftRuntime) -> dict[str, dict[str, Any]]:
    """Map runtime camera uidds to raw camera dictionaries."""
    lookup: dict[str, dict[str, Any]] = {}
    for camera in get_cameras(runtime):
        if not isinstance(camera, dict):
            continue
        try:
            lookup[runtime_camera_uidd(camera)] = camera
        except (KeyError, TypeError):
            continue
    return lookup


async def _fetch_camera_events(
    runtime: VideoloftRuntime,
    camera_lookup: dict[str, dict[str, Any]],
    camera_uidds: list[str],
    start_ms: int,
    end_ms: int,
) -> list[tuple[dict[str, Any], str, dict[str, Any] | None, str | None]]:
    """Fetch raw events grouped by logger, matching the public web contract.

    The Videoloft web client fetches events with one request per logger:
    repeated ``uidd`` query params and ``startt``.  The event rows carry
    ``uid``/``deviceid`` so each row maps back to its camera.  Unusual or
    older loggers can still fall back to per-camera ``get_recent_events``.
    """
    logger_cache: dict[str, str | None] = {}
    groups: dict[str, list[str]] = {}
    for uidd in camera_uidds:
        camera = camera_lookup.get(uidd)
        logger = await _resolve_logger(runtime, uidd, camera, logger_cache)
        if logger:
            groups.setdefault(logger, []).append(uidd)

    batch_fetch = getattr(runtime.api, "get_events_for_cameras", None)
    use_batch = callable(batch_fetch) and bool(
        getattr(runtime.api, "supports_batch_events", False)
    )
    semaphore = asyncio.Semaphore(_PER_CAMERA_CONCURRENCY)

    async def fetch_group(
        logger: str, uids: list[str]
    ) -> list[tuple[dict[str, Any], str, dict[str, Any] | None, str | None]]:
        out: list[tuple[dict[str, Any], str, dict[str, Any] | None, str | None]] = []
        if use_batch:
            try:
                rows = await batch_fetch(logger, uids, start_ms)
            except Exception:
                _LOGGER.debug("Failed to fetch logger events for camera group")
                rows = []
            if isinstance(rows, list):
                for row in rows:
                    if not isinstance(row, dict):
                        continue
                    extracted = extract_source_event(row)
                    if extracted is None:
                        continue
                    uidd = extracted["camera_uidd"]
                    if uidd is None:
                        out.append((row, None, None, logger))
                        continue
                    if uidd not in uids:
                        continue
                    camera = camera_lookup.get(uidd)
                    out.append((row, uidd, camera, logger))
            return out

        async with semaphore:
            for uidd in uids:
                camera = camera_lookup.get(uidd)
                try:
                    rows = await runtime.api.get_recent_events(
                        logger, uidd, start_ms, end_ms
                    )
                except Exception:
                    _LOGGER.debug("Failed to fetch recent events for one camera")
                    continue
                if not isinstance(rows, list):
                    continue
                for row in rows:
                    if isinstance(row, dict):
                        out.append((row, uidd, camera, logger))
        return out

    tasks = [
        fetch_group(logger, uids) for logger, uids in groups.items()
    ]
    results = await asyncio.gather(*tasks, return_exceptions=True)
    records: list[tuple[dict[str, Any], str, dict[str, Any] | None, str | None]] = []
    for result in results:
        if isinstance(result, list):
            records.extend(result)
    return records


async def _fetch_event_metadata(
    runtime: VideoloftRuntime,
    camera_lookup: dict[str, dict[str, Any]],
    camera_uidds: list[str],
    start_ms: int,
) -> tuple[dict[str, int], list[Any]]:
    """Fetch real label counts and tags grouped by logger when supported."""
    label_counts: dict[str, int] = {}
    tags: list[Any] = []
    seen_tags: set[str] = set()
    counts_fetch = getattr(runtime.api, "get_event_label_counts", None)
    tags_fetch = getattr(runtime.api, "get_event_tags", None)
    if not callable(counts_fetch) and not callable(tags_fetch):
        return label_counts, tags
    logger_cache: dict[str, str | None] = {}
    groups: dict[str, list[str]] = {}
    for uidd in camera_uidds:
        logger = await _resolve_logger(
            runtime, uidd, camera_lookup.get(uidd), logger_cache
        )
        if logger:
            groups.setdefault(logger, []).append(uidd)
    for logger, uids in groups.items():
        if callable(counts_fetch):
            try:
                rows = counts_fetch(logger, uids, start_ms)
                if inspect.isawaitable(rows):
                    rows = await rows
            except Exception:
                rows = []
            if isinstance(rows, list):
                for item in rows:
                    if not isinstance(item, dict):
                        continue
                    label = canonical_label(item.get("label"))
                    if not label:
                        continue
                    raw_count = item.get("count(*)")
                    if raw_count is None:
                        raw_count = item.get("count")
                    try:
                        count = int(raw_count)
                    except (TypeError, ValueError):
                        count = 0
                    key = label.casefold()
                    label_counts[label] = label_counts.get(label, 0) + max(0, count)
        if callable(tags_fetch):
            try:
                rows = tags_fetch(logger, uids, start_ms)
                if inspect.isawaitable(rows):
                    rows = await rows
            except Exception:
                rows = []
            if isinstance(rows, list):
                for tag in rows:
                    marker = str(tag)
                    if marker not in seen_tags:
                        seen_tags.add(marker)
                        tags.append(tag)
    return label_counts, tags


def _remember_event_index(
    runtime: VideoloftRuntime,
    records: list[
        tuple[dict[str, Any], str | None, dict[str, Any] | None, str | None]
    ],
) -> None:
    """Keep a short-lived raw event index to serve detail lookups cheaply."""
    extra = getattr(runtime, "extra", None)
    if not isinstance(extra, dict):
        return
    index: dict[tuple[str | None, str], dict[str, Any]] = {}
    for raw, uidd, camera, logger in records:
        extracted = extract_source_event(raw)
        if extracted is None:
            continue
        key = (uidd, extracted["id"])
        if len(index) >= _EVENT_INDEX_MAX_ITEMS:
            break
        index[key] = {"raw": raw, "camera": camera, "logger": logger}
    extra["_videoloft_event_index"] = {
        "created": time.monotonic(),
        "events": index,
    }


def _lookup_event_index(
    runtime: VideoloftRuntime, camera_uidd: str, event_id: str
) -> dict[str, Any] | None:
    """Return a cached raw event record if it has not expired."""
    extra = getattr(runtime, "extra", None)
    payload = extra.get("_videoloft_event_index") if isinstance(extra, dict) else None
    if not isinstance(payload, dict):
        return None
    created = payload.get("created")
    events = payload.get("events")
    if (
        not isinstance(created, (int, float))
        or not isinstance(events, dict)
        or time.monotonic() - created > _EVENT_INDEX_TTL_SECONDS
    ):
        return None
    record = events.get((camera_uidd, event_id))
    return record if isinstance(record, dict) else None


async def async_get_events(
    runtime: VideoloftRuntime,
    *,
    camera_uidds: list[str] | None = None,
    start_ms: int | None = None,
    end_ms: int | None = None,
    limit: int = EVENT_DEFAULT_LIMIT,
    labels: list[str] | None = None,
    user_id: str | None = None,
) -> dict[str, Any]:
    """Return normalised events, truncation state and labels present in source."""
    limit = _coerce_limit(limit)
    camera_lookup = _camera_lookup(runtime)
    start_bound = _coerce_bound(start_ms)
    end_bound = _coerce_bound(end_ms)

    label_filter_active = labels is not None and len(labels) > 0
    if label_filter_active:
        filter_keys = {
            _label_key(label)
            for label in labels
            if isinstance(label, str) and _label_key(label)
        }
    else:
        filter_keys = set()

    records: list[
        tuple[dict[str, Any], str | None, dict[str, Any] | None, str | None]
    ]
    filter_start = start_bound
    filter_end = end_bound

    if label_filter_active and not filter_keys:
        return {"events": [], "truncated": False, "supported_labels": []}

    if camera_uidds is not None:
        requested = []
        for uidd in camera_uidds:
            if isinstance(uidd, str) and uidd in camera_lookup and uidd not in requested:
                requested.append(uidd)
    else:
        requested = list(camera_lookup)
    if not requested:
        return {"events": [], "truncated": False, "supported_labels": []}
    if limit == 0:
        return {"events": [], "truncated": False, "supported_labels": []}

    effective_end = end_bound if end_bound is not None else _now_ms()
    effective_start = (
        start_bound
        if start_bound is not None
        else effective_end - _DEFAULT_WINDOW_MS
    )
    if effective_end - effective_start > _MAX_WINDOW_MS:
        effective_start = effective_end - _MAX_WINDOW_MS
    if effective_start > effective_end:
        return {"events": [], "truncated": False, "supported_labels": []}
    filter_start = effective_start
    filter_end = effective_end
    records = list(
        await _fetch_camera_events(
            runtime,
            camera_lookup,
            requested,
            effective_start,
            effective_end,
        )
    )
    _remember_event_index(runtime, records)

    logger_cache: dict[str, str | None] = {}
    candidates: list[
        tuple[
            dict[str, Any],
            str | None,
            dict[str, Any] | None,
            str | None,
        ]
    ] = []
    label_pool: set[str] = set()

    # When a label filter is active, real Videoloft events do not carry labels
    # in the /events list response. Fetch the per-event rekog labels on demand
    # (bounded concurrency) so filtering uses actual label data, never invented.
    enriched_labels: dict[tuple[str | None, str], list[str]] = {}
    if filter_keys:
        label_fetch = getattr(runtime.api, "get_event_labels", None)
        if callable(label_fetch):
            pending: list[tuple[str | None, str, str]] = []
            for raw, default_uidd, camera, default_logger in records:
                extracted = extract_source_event(raw)
                if extracted is None or extracted["labels"]:
                    continue
                uidd = default_uidd or extracted["camera_uidd"]
                logger = default_logger or _camera_logger(camera)
                if not logger or not uidd:
                    continue
                pending.append((uidd, extracted["id"], logger))
            semaphore = asyncio.Semaphore(_PER_CAMERA_CONCURRENCY)

            async def fetch_labels(
                uidd: str, event_id: str, logger: str
            ) -> None:
                async with semaphore:
                    try:
                        rows = label_fetch(logger, uidd, event_id)
                        if inspect.isawaitable(rows):
                            rows = await rows
                    except Exception:
                        rows = []
                labels: list[str] = []
                if isinstance(rows, list):
                    for item in rows:
                        if not isinstance(item, dict):
                            continue
                        label = canonical_label(item.get("label"))
                        if label and label.casefold() not in {
                            existing.casefold() for existing in labels
                        }:
                            labels.append(label)
                if labels:
                    enriched_labels[(uidd, event_id)] = labels

            await asyncio.gather(
                *(fetch_labels(uidd, event_id, logger) for uidd, event_id, logger in pending),
                return_exceptions=True,
            )

    for raw, default_uidd, camera, default_logger in records:
        extracted = extract_source_event(raw)
        if extracted is None:
            continue
        if default_uidd is not None:
            uidd = default_uidd
            camera = camera_lookup.get(uidd, camera)
        else:
            uidd = extracted["camera_uidd"]
            camera = camera_lookup.get(uidd) if uidd else None
        if filter_start is not None and extracted["start_ms"] < filter_start:
            continue
        if filter_end is not None and extracted["start_ms"] > filter_end:
            continue
        if not extracted["labels"]:
            extra_labels = enriched_labels.get((uidd, extracted["id"]))
            if extra_labels:
                extracted["labels"] = list(extra_labels)
                extracted["event_type"] = extra_labels[0]
                extracted["has_analytics"] = True

        label_pool.update(extracted["labels"])

        if filter_keys and not any(
            _label_key(label) in filter_keys for label in extracted["labels"]
        ):
            continue
        candidates.append((extracted, uidd, camera, default_logger))

    candidates.sort(
        key=lambda item: (item[0]["start_ms"], item[0]["id"]), reverse=True
    )
    truncated = len(candidates) > limit
    returned_candidates = candidates[:limit]

    views: list[dict[str, Any]] = []
    for extracted, uidd, camera, default_logger in returned_candidates:
        if default_logger is not None:
            logger = default_logger
        else:
            logger = await _resolve_logger(
                runtime,
                uidd,
                camera,
                logger_cache,
                extracted["logger"],
            )
        view = await _build_event_view(
            runtime,
            extracted,
            camera_uidd=uidd,
            camera=camera,
            logger=logger,
            user_id=user_id,
        )
        views.append(view)

    label_counts: dict[str, int] = {}
    tags: list[Any] = []
    if filter_start is not None:
        try:
            label_counts, tags = await _fetch_event_metadata(
                runtime, camera_lookup, requested, filter_start
            )
        except Exception:
            label_counts, tags = {}, []
    label_pool.update(label_counts.keys())
    supported_labels = sorted(label_pool, key=lambda value: value.casefold())
    return {
        "events": views,
        "truncated": truncated,
        "supported_labels": supported_labels,
        "label_counts": label_counts,
        "tags": tags,
    }


async def _smart_event_markers(
    runtime: VideoloftRuntime, camera_uidd: str, camera: dict[str, Any], event: dict[str, Any]
) -> tuple[list[dict[str, Any]], str]:
    """Fetch actual person/vehicle track times for this recording only."""
    if not smart_motion_enabled(camera):
        return [], "not_enabled"
    fetch = getattr(runtime.api, "get_smart_motion_tracks", None)
    start, end = event.get("start_ms"), event.get("end_ms")
    if (
        not callable(fetch) or not isinstance(start, int) or not isinstance(end, int)
        or end <= start or end - start > MAX_EVENT_CLIP_DURATION_MS
    ):
        return [], "unavailable"
    key = (camera_uidd, event["id"], start, end)
    cache = runtime.extra.setdefault("smart_event_marker_cache", {})
    cached = cache.get(key)
    if cached and cached[0] > time.monotonic():
        return cached[1], cached[2]
    try:
        groups = await asyncio.wait_for(fetch(camera_uidd, start, end, []), timeout=4)
        if not isinstance(groups, list) or len(groups) > 50:
            return [], "unavailable"
        intervals: dict[str, list[tuple[int, int]]] = {"person": [], "vehicle": []}
        for group in groups:
            for track in group["tracks"]:
                if track.get("event_id") != event["id"]:
                    continue
                label = track.get("label")
                first, last = track.get("start_ms"), track.get("end_ms")
                if (
                    label not in intervals or not isinstance(first, int) or not isinstance(last, int)
                    or last < start or first > end or last < first
                ):
                    continue
                intervals[label].append((max(start, first), min(end, last)))
        markers = []
        # Merge overlapping intervals of the same class, never fill a genuine
        # gap or invent the missing seconds around a detected track.
        for label, segments in intervals.items():
            merged: list[tuple[int, int]] = []
            for first, last in sorted(segments):
                if merged and first <= merged[-1][1]:
                    merged[-1] = (merged[-1][0], max(last, merged[-1][1]))
                else:
                    merged.append((first, last))
            markers.extend({"label": label, "start_ms": first, "end_ms": last} for first, last in merged)
        markers.sort(key=lambda row: (row["start_ms"], row["label"]))
        state = "partial" if len(groups) >= 50 else "available"
    except Exception:
        return [], "unavailable"
    if len(cache) >= 64:
        cache.pop(next(iter(cache)))
    cache[key] = (time.monotonic() + 120, markers, state)
    return markers, state


async def async_get_event_detail(
    runtime: VideoloftRuntime,
    *,
    camera_uidd: str,
    event_id: str,
    user_id: str | None = None,
    include_smart_markers: bool = False,
) -> dict[str, Any]:
    """Return one event view plus supported vehicle analytics and track marks."""
    empty = {"event": None, "vehicle_analytics": []}
    if not isinstance(camera_uidd, str) or not camera_uidd:
        return empty
    if not isinstance(event_id, str) or not event_id.strip():
        return empty
    event_id = event_id.strip()
    clean_event_id = valid_event_id(event_id)
    if clean_event_id is None:
        return empty
    event_id = clean_event_id
    camera_lookup = _camera_lookup(runtime)
    camera = camera_lookup.get(camera_uidd)
    if camera is None:
        return empty

    logger_cache: dict[str, str | None] = {}
    raw_record = _lookup_event_index(runtime, camera_uidd, event_id)
    raw: dict[str, Any] | None = None
    logger: str | None = None
    if raw_record is not None:
        candidate = raw_record.get("raw")
        if isinstance(candidate, dict):
            extracted = extract_source_event(candidate)
            if extracted is not None and extracted["id"] == event_id:
                raw = candidate
                cached_logger = raw_record.get("logger")
                if isinstance(cached_logger, str) and cached_logger:
                    logger = cached_logger

    if raw is None:
        # Try the account-wide endpoint first; if absent, check the camera's
        # default 24h window.  These calls are read-only and guarded.
        try:
            rows = await runtime.api.get_last_events(EVENT_MAX_LIMIT)
        except Exception:
            rows = []
        if isinstance(rows, list):
            for candidate in rows:
                if not isinstance(candidate, dict):
                    continue
                extracted = extract_source_event(candidate)
                if extracted is None or extracted["id"] != event_id:
                    continue
                candidate_uidd = extracted["camera_uidd"]
                if candidate_uidd not in (None, camera_uidd):
                    continue
                raw = candidate
                break

    if logger is None:
        event_logger: str | None = None
        if raw is not None:
            extracted_raw = extract_source_event(raw)
            if extracted_raw is not None:
                event_logger = extracted_raw["logger"]
        logger = await _resolve_logger(
            runtime,
            camera_uidd,
            camera,
            logger_cache,
            event_logger,
        )

    if raw is None and logger:
        end = _now_ms()
        start = end - _DEFAULT_WINDOW_MS
        try:
            rows = await runtime.api.get_recent_events(
                logger, camera_uidd, start, end
            )
        except Exception:
            rows = []
        if isinstance(rows, list):
            for candidate in rows:
                if not isinstance(candidate, dict):
                    continue
                extracted = extract_source_event(candidate)
                if extracted is not None and extracted["id"] == event_id:
                    raw = candidate
                    break

    event_view: dict[str, Any] | None = None
    if raw is not None:
        extracted = extract_source_event(raw)
        if extracted is not None:
            event_view = await _build_event_view(
                runtime,
                extracted,
                camera_uidd=camera_uidd,
                camera=camera,
                logger=logger,
                user_id=user_id,
            )

    if event_view is not None and logger:
        labels_fetch = getattr(runtime.api, "get_event_labels", None)
        if callable(labels_fetch):
            try:
                rekog = labels_fetch(logger, camera_uidd, event_id)
                if inspect.isawaitable(rekog):
                    rekog = await rekog
            except Exception:
                rekog = []
            if isinstance(rekog, list):
                merged = list(event_view.get("labels") or [])
                seen = {str(label).casefold() for label in merged}
                for item in rekog:
                    if not isinstance(item, dict):
                        continue
                    raw_label = item.get("label")
                    label = canonical_label(raw_label)
                    if label and label.casefold() not in seen:
                        seen.add(label.casefold())
                        merged.append(label)
                if merged:
                    event_view["labels"] = merged
                    if not event_view.get("event_type"):
                        event_view["event_type"] = merged[0]
                    event_view["has_analytics"] = True

    vehicle_analytics: list[dict[str, Any]] = []
    analytics_fetch = getattr(runtime.api, "get_event_vehicle_analytics", None)
    if logger and callable(analytics_fetch):
        try:
            result = analytics_fetch(logger, camera_uidd, event_id)
            if inspect.isawaitable(result):
                result = await result
            if isinstance(result, list):
                vehicle_analytics = [
                    item for item in result if isinstance(item, dict)
                ]
        except Exception:
            vehicle_analytics = []

    if event_view is not None and include_smart_markers:
        markers, marker_state = await _smart_event_markers(runtime, camera_uidd, camera, event_view)
        event_view["smart_markers"] = markers
        event_view["smart_markers_state"] = marker_state
    return {"event": event_view, "vehicle_analytics": vehicle_analytics}
