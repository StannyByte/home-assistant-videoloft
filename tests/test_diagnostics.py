"""Tests for redacted Videoloft diagnostics and service helpers."""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

from homeassistant.core import HomeAssistant
import pytest

from custom_components.videoloft import diagnostics, services
from custom_components.videoloft.media import MediaTokenSigner
from custom_components.videoloft.runtime import VideoloftRuntime


class _Coordinator:
    data = [
        {
            "uid": "owner",
            "id": 1,
            "name": "Front",
            "model": "TestCam",
            "logger": "logger.invalid",
            "mainstreamLive": 1,
            "cloudRecordingEnabled": 1,
            "analyticsEnabled": 1,
        }
    ]


class _Live:
    def get_session(self, uidd: str) -> Any:
        return SimpleNamespace(state="active", viewers=2, protocol="webrtc")


class _LPR:
    def list_triggers(self) -> list[dict[str, Any]]:
        return [{"uidd": "owner.1", "license_plate": "TEST-123"}]


class _Entry:
    entry_id = "entry-1"
    options = {"idle_timeout": 25, "protocol": "webrtc", "lpr_triggers": [{"license_plate": "TEST-123"}]}


async def test_diagnostics_are_redacted(hass: HomeAssistant) -> None:
    runtime = VideoloftRuntime(entry_id="entry-1", api=SimpleNamespace())
    runtime.coordinator = _Coordinator()
    runtime.live = _Live()
    runtime.lpr = _LPR()
    runtime.media = MediaTokenSigner(secret=b"test-secret")
    hass.data.setdefault("videoloft", {})["entry-1"] = runtime
    result = await diagnostics.async_get_config_entry_diagnostics(hass, _Entry())
    assert result["loaded"] is True
    assert result["camera_count"] == 1
    assert result["cameras"][0]["uidd"] == "owner.1"
    assert result["live_sessions"][0]["viewers"] == 2
    assert result["lpr_triggers"][0]["has_plate"] is True
    assert "TEST-123" not in str(result)
    assert "logger.invalid" not in str(result)
    assert "secret" not in str(result).lower()


def test_service_safe_name_is_path_safe() -> None:
    assert services._safe_name("../../etc/passwd") == "etc_passwd"
    assert services._safe_name("owner.1") == "owner.1"
    assert services._safe_name("") == "item"
