"""Device information helpers for the Videoloft integration."""

from __future__ import annotations

from typing import Any

from homeassistant.helpers.device_registry import CONNECTION_NETWORK_MAC, DeviceInfo

from .const import DOMAIN

_AREA_KEYWORDS: dict[str, str] = {
    "inside": "Inside",
    "indoor": "Inside",
    "outside": "Outside",
    "outdoor": "Outside",
    "front": "Front",
    "back": "Back",
    "garden": "Garden",
    "driveway": "Driveway",
    "garage": "Garage",
    "kitchen": "Kitchen",
    "living": "Living Room",
    "bedroom": "Bedroom",
    "office": "Office",
    "hallway": "Hallway",
    "hall": "Hallway",
    "entrance": "Entrance",
}


def create_device_info(uidd: str, device_data: dict[str, Any]) -> DeviceInfo:
    """Create device info for a Videoloft camera."""
    name = (
        device_data.get("name")
        or device_data.get("phonename")
        or f"Camera {uidd}"
    )

    connections: set[tuple[str, str]] = set()
    if mac_address := device_data.get("macAddress"):
        connections.add((CONNECTION_NETWORK_MAC, str(mac_address)))

    configuration_url = None
    if logger := device_data.get("logger"):
        configuration_url = f"https://{logger}"

    serial_number = (
        device_data.get("cameraId")
        or device_data.get("macAddress")
        or uidd
    )

    return DeviceInfo(
        identifiers={(DOMAIN, uidd)},
        name=name,
        manufacturer="Videoloft",
        model=device_data.get("model", "Unknown Model"),
        sw_version=device_data.get("cloudAdapterVersion"),
        hw_version=device_data.get("recordingResolution"),
        serial_number=serial_number,
        configuration_url=configuration_url,
        connections=connections,
        suggested_area=_suggest_area_from_tags(device_data.get("tags", [])),
    )


def _suggest_area_from_tags(tags: Any) -> str | None:
    """Suggest an area based on camera tags."""
    if not isinstance(tags, list) or not tags:
        return None

    for tag in tags:
        if not isinstance(tag, str):
            continue
        tag_lower = tag.lower()
        for keyword, area in _AREA_KEYWORDS.items():
            if keyword in tag_lower:
                return area

    first_tag = tags[0]
    return first_tag if isinstance(first_tag, str) else None


def get_camera_capabilities(device_data: dict[str, Any]) -> dict[str, bool]:
    """Extract camera capabilities from raw camera data."""
    return {
        "ptz": bool(device_data.get("ptzEnabled", 0)),
        "talkback": bool(device_data.get("talkbackEnabled", 0)),
        "audio": bool(device_data.get("audioEnabled", 0)),
        "rom": bool(device_data.get("romEnabled", 0)),
        "analytics": bool(device_data.get("analyticsEnabled", 0)),
        "cloud_recording": bool(device_data.get("cloudRecordingEnabled", 0)),
        "mainstream_live": bool(device_data.get("mainstreamLive", 0)),
    }


def get_technical_specs(device_data: dict[str, Any]) -> dict[str, Any]:
    """Extract technical specifications from raw camera data."""
    return {
        "recording_resolution": device_data.get("recordingResolution", "Unknown"),
        "video_codec": device_data.get("videoCodec", "Unknown"),
        "analytics_scheme": device_data.get("analyticsScheme", "Unknown"),
        "timezone": device_data.get("timeZoneName", "Unknown"),
        "cloud_adapter_version": device_data.get("cloudAdapterVersion", "Unknown"),
        "model": device_data.get("model", "Unknown"),
    }


def get_network_info(device_data: dict[str, Any]) -> dict[str, Any]:
    """Extract network information from raw camera data."""
    return {
        "logger_server": device_data.get("logger", ""),
        "wowza_server": device_data.get("wowza", ""),
        "recorded_stream_name": device_data.get("recordedStreamName", ""),
        "local_live_id": device_data.get("localLiveId", ""),
        "local_live_hosts": device_data.get("localLiveHosts", []),
        "mac_address": device_data.get("macAddress", ""),
        "camera_id": device_data.get("cameraId", ""),
        "cloud_adapter_id": device_data.get("cloudAdapterId", ""),
    }
