"""Setup, unload, reload and coordinator tests for the Videoloft integration (W2)."""

from __future__ import annotations

from datetime import timedelta
import importlib.util
import json
import logging
from pathlib import Path
from unittest.mock import AsyncMock

import pytest

from homeassistant.config_entries import ConfigEntryState
from homeassistant.const import CONF_EMAIL, CONF_PASSWORD
from homeassistant.helpers.update_coordinator import UpdateFailed
from pytest_homeassistant_custom_component.common import MockConfigEntry

import custom_components.videoloft as videoloft
from custom_components.videoloft import live as live_module
from custom_components.videoloft import lpr as lpr_module
from custom_components.videoloft import media as media_module
from custom_components.videoloft import media_views as media_views_module
from custom_components.videoloft import panel as panel_module
from custom_components.videoloft import ws_api as ws_api_module
from custom_components.videoloft.api import VideoloftApiAuthError, VideoloftApiClientError
from custom_components.videoloft.const import CAMERA_REFRESH_INTERVAL, DOMAIN, PLATFORMS
from custom_components.videoloft.coordinator import VideoloftCoordinator
from custom_components.videoloft.runtime import get_runtime

SAMPLE_CAMERA = {
    "uid": "synthetic-owner",
    "id": "1",
    "name": "Synthetic Camera",
    "phonename": "Synthetic Camera",
}
SAMPLE_UIDD = "synthetic-owner.1"
PASSWORD = "synthetic-password"


def _enable_dependencies(hass) -> None:
    """Mark core manifest dependencies as loaded for config entry setup."""
    hass.config.components.update({"http", "frontend", "panel_custom", "websocket_api"})


class Harness:
    """Install fake collaborators around the lifecycle modules under test."""

    def __init__(self, hass, monkeypatch) -> None:
        self.hass = hass
        self.monkeypatch = monkeypatch
        _enable_dependencies(hass)
        self.events: list[tuple[str, object]] = []
        self.api_instances: list = []
        self.media_instances: list = []
        self.live_instances: list = []
        self.lpr_instances: list = []
        self.cameras = [dict(SAMPLE_CAMERA)]
        self.auth_error: Exception | None = None
        self.fetch_error: Exception | None = None
        self.lpr_setup_error: Exception | None = None
        self.forward_error: Exception | None = None
        self.unload_ok = True
        self.forward_calls: list[tuple[str, tuple[str, ...]]] = []
        self.unload_calls: list[tuple[str, tuple[str, ...]]] = []

        harness = self

        class FakeAPI:
            def __init__(self, email, password, hass_arg):
                self.email = email
                self.password = password
                self.hass = hass_arg
                self.authenticated = False
                self.closed = False
                self.fetch_count = 0
                harness.api_instances.append(self)
                harness.events.append(("api_init", self))

            async def authenticate(self):
                if harness.auth_error is not None:
                    raise harness.auth_error
                self.authenticated = True
                harness.events.append(("authenticate", self))
                return "synthetic-token"

            async def get_cameras_info(self, force_refresh=False):
                self.fetch_count += 1
                if harness.fetch_error is not None:
                    raise harness.fetch_error
                assert force_refresh is True
                harness.events.append(("fetch", self))
                return list(harness.cameras)

            async def close(self):
                self.closed = True
                harness.events.append(("api_close", self))

        class FakeMedia:
            def __init__(self, *args, **kwargs):
                self.args = args
                self.kwargs = kwargs
                harness.media_instances.append(self)
                harness.events.append(("media_init", self))

        class FakeLive:
            def __init__(self, hass_arg, api, entry_id, get_camera, **kwargs):
                self.hass = hass_arg
                self.api = api
                self.entry_id = entry_id
                self.get_camera = get_camera
                self.kwargs = kwargs
                self.shutdown = False
                harness.live_instances.append(self)
                harness.events.append(("live_init", self))

            async def async_shutdown(self):
                self.shutdown = True
                harness.events.append(("live_shutdown", self))

        class FakeLPR:
            def __init__(self, hass_arg, entry, api):
                self.hass = hass_arg
                self.entry = entry
                self.api = api
                self.setup_done = False
                self.cleaned = False
                self.reload_count = 0
                harness.lpr_instances.append(self)
                harness.events.append(("lpr_init", self))

            async def async_setup(self):
                if harness.lpr_setup_error is not None:
                    raise harness.lpr_setup_error
                self.setup_done = True
                harness.events.append(("lpr_setup", self))

            async def async_cleanup(self):
                self.cleaned = True
                harness.events.append(("lpr_cleanup", self))

            async def async_reload_triggers(self):
                self.reload_count += 1
                harness.events.append(("lpr_reload", self))

        monkeypatch.setattr(videoloft, "VideoloftAPI", FakeAPI)
        monkeypatch.setattr(media_module, "MediaTokenSigner", FakeMedia, raising=False)
        monkeypatch.setattr(live_module, "LiveSessionManager", FakeLive, raising=False)
        monkeypatch.setattr(lpr_module, "LPRCoordinator", FakeLPR, raising=False)

        self.panel_register = AsyncMock(
            side_effect=lambda h: harness.events.append(("panel_register", h))
        )
        self.panel_unregister = AsyncMock()
        self.media_views_register = AsyncMock(
            side_effect=lambda h: harness.events.append(("media_views_register", h))
        )
        self.ws_register = AsyncMock(
            side_effect=lambda h: harness.events.append(("ws_register", h))
        )
        self.ws_unregister = AsyncMock()
        monkeypatch.setattr(
            panel_module, "async_register_panel", self.panel_register, raising=False
        )
        monkeypatch.setattr(
            panel_module,
            "async_unregister_panel",
            self.panel_unregister,
            raising=False,
        )
        monkeypatch.setattr(
            media_views_module,
            "async_register_media_views",
            self.media_views_register,
            raising=False,
        )
        monkeypatch.setattr(
            ws_api_module, "async_register_ws_api", self.ws_register, raising=False
        )
        monkeypatch.setattr(
            ws_api_module,
            "async_unregister_ws_api",
            self.ws_unregister,
            raising=False,
        )
        self.remove_triggers_store = AsyncMock()
        monkeypatch.setattr(
            lpr_module,
            "async_remove_triggers_store",
            self.remove_triggers_store,
            raising=False,
        )

        def _forward(entry_arg, platforms):
            self.forward_calls.append((entry_arg.entry_id, tuple(platforms)))
            if self.forward_error is not None:
                raise self.forward_error
            self.events.append(("forward", entry_arg.entry_id))

        def _unload_platforms(entry_arg, platforms):
            self.unload_calls.append((entry_arg.entry_id, tuple(platforms)))
            return self.unload_ok

        self.forward = AsyncMock(side_effect=_forward)
        self.unload_platforms = AsyncMock(side_effect=_unload_platforms)
        monkeypatch.setattr(
            hass.config_entries, "async_forward_entry_setups", self.forward
        )
        monkeypatch.setattr(
            hass.config_entries, "async_unload_platforms", self.unload_platforms
        )

    def add_entry(
        self,
        *,
        entry_id: str = "entry-1",
        email: str = "synthetic@example.com",
    ) -> MockConfigEntry:
        entry = MockConfigEntry(
            domain=DOMAIN,
            entry_id=entry_id,
            title=email,
            unique_id=email,
            data={CONF_EMAIL: email, CONF_PASSWORD: PASSWORD},
            version=1,
        )
        entry.add_to_hass(self.hass)
        return entry


@pytest.fixture
def harness(hass, monkeypatch):
    """Provide the lifecycle test harness."""
    return Harness(hass, monkeypatch)


async def test_setup_entry_order_and_runtime_wiring(hass, harness):
    """Setup follows the contracted order and wires runtime collaborators."""
    entry = harness.add_entry()

    assert await hass.config_entries.async_setup(entry.entry_id) is True
    assert entry.state is ConfigEntryState.LOADED

    runtime = get_runtime(hass, entry.entry_id)
    assert runtime is not None
    assert entry.runtime_data is runtime
    assert runtime.entry_id == entry.entry_id
    assert runtime.coordinator.data == [SAMPLE_CAMERA]
    assert len(harness.api_instances) == 1
    api = harness.api_instances[0]
    assert api.authenticated is True
    assert api.closed is False
    assert api.fetch_count == 1
    assert len(harness.media_instances) == 1
    assert len(harness.live_instances) == 1
    assert len(harness.lpr_instances) == 1
    assert harness.lpr_instances[0].setup_done is True

    live = harness.live_instances[0]
    assert live.hass is hass
    assert live.api is api
    assert live.entry_id == entry.entry_id
    assert live.get_camera(SAMPLE_UIDD) == SAMPLE_CAMERA
    assert live.get_camera("missing.camera") is None

    harness.forward.assert_awaited_once_with(entry, PLATFORMS)
    harness.panel_register.assert_awaited_once_with(hass)
    harness.media_views_register.assert_awaited_once_with(hass)
    harness.ws_register.assert_awaited_once_with(hass)

    kinds = [kind for kind, _ in harness.events]
    order = [
        "authenticate",
        "fetch",
        "media_init",
        "live_init",
        "lpr_setup",
        "panel_register",
        "media_views_register",
        "ws_register",
        "forward",
    ]
    positions = [kinds.index(kind) for kind in order]
    assert positions == sorted(positions)


async def test_unload_runs_cleanups_and_releases_runtime(hass, harness):
    """Unload runs extra cleanups, stops live/LPR and closes the API."""
    entry = harness.add_entry()
    assert await hass.config_entries.async_setup(entry.entry_id) is True
    runtime = get_runtime(hass, entry.entry_id)
    assert runtime is not None

    cleanup_calls: list[str] = []

    def sync_cleanup():
        cleanup_calls.append("sync")

    async def async_cleanup():
        cleanup_calls.append("async")

    runtime.extra["cleanups"] = [sync_cleanup, async_cleanup]

    assert await hass.config_entries.async_unload(entry.entry_id) is True

    assert cleanup_calls == ["sync", "async"]
    assert "cleanups" not in runtime.extra
    assert harness.live_instances[0].shutdown is True
    assert harness.lpr_instances[0].cleaned is True
    assert runtime.api.closed is True
    assert get_runtime(hass, entry.entry_id) is None
    assert entry.state is ConfigEntryState.NOT_LOADED
    assert harness.unload_calls == [(entry.entry_id, tuple(PLATFORMS))]
    harness.panel_unregister.assert_awaited_once_with(hass)
    harness.ws_unregister.assert_awaited_once_with(hass)


async def test_panel_and_ws_unregistered_only_on_last_entry(hass, harness):
    """Shared panel/WS registration is removed only when no entries remain."""
    first = harness.add_entry(entry_id="entry-1", email="one@example.com")
    assert await hass.config_entries.async_setup(first.entry_id) is True

    second = harness.add_entry(entry_id="entry-2", email="two@example.com")
    assert await hass.config_entries.async_setup(second.entry_id) is True

    assert len(harness.api_instances) == 2
    assert len(harness.live_instances) == 2
    assert len(harness.lpr_instances) == 2
    assert harness.panel_register.await_count == 2
    assert harness.media_views_register.await_count == 2
    assert harness.ws_register.await_count == 2

    assert await hass.config_entries.async_unload(first.entry_id) is True
    assert get_runtime(hass, first.entry_id) is None
    assert get_runtime(hass, second.entry_id) is not None
    harness.panel_unregister.assert_not_awaited()
    harness.ws_unregister.assert_not_awaited()

    assert await hass.config_entries.async_unload(second.entry_id) is True
    assert get_runtime(hass, second.entry_id) is None
    harness.panel_unregister.assert_awaited_once_with(hass)
    harness.ws_unregister.assert_awaited_once_with(hass)


async def test_reload_entry_cleans_up_and_reinitialises(hass, harness):
    """Reload unloads and reloads one coordinated entry idempotently."""
    entry = harness.add_entry()
    assert await hass.config_entries.async_setup(entry.entry_id) is True
    first_runtime = get_runtime(hass, entry.entry_id)
    assert first_runtime is not None

    assert await hass.config_entries.async_reload(entry.entry_id) is True

    second_runtime = get_runtime(hass, entry.entry_id)
    assert second_runtime is not None
    assert second_runtime is not first_runtime
    assert entry.runtime_data is second_runtime
    assert entry.state is ConfigEntryState.LOADED
    assert first_runtime.api.closed is True
    assert second_runtime.api.closed is False
    assert harness.live_instances[0].shutdown is True
    assert harness.live_instances[1].shutdown is False
    assert harness.lpr_instances[0].cleaned is True
    assert harness.lpr_instances[1].cleaned is False
    assert len(harness.api_instances) == 2
    assert harness.panel_register.await_count == 2
    assert harness.media_views_register.await_count == 2
    assert harness.ws_register.await_count == 2
    assert harness.panel_unregister.await_count == 1
    assert harness.ws_unregister.await_count == 1
    assert harness.forward.await_count == 2


async def test_no_cameras_loads_entry_with_warning(hass, harness, caplog):
    """An account with no cameras still loads and logs a warning."""
    harness.cameras = []
    entry = harness.add_entry()

    with caplog.at_level(
        logging.WARNING, logger="custom_components.videoloft"
    ):
        assert await hass.config_entries.async_setup(entry.entry_id) is True

    assert entry.state is ConfigEntryState.LOADED
    runtime = get_runtime(hass, entry.entry_id)
    assert runtime is not None
    assert runtime.coordinator.data == []
    assert any("no cameras" in record.getMessage() for record in caplog.records)
    assert harness.panel_register.await_count == 1
    assert harness.forward.await_count == 1


async def test_setup_auth_failure_cleans_up_and_raises_not_ready(hass, harness):
    """Authentication failures close the API and leave the entry in retry."""
    harness.auth_error = VideoloftApiAuthError("synthetic authentication failure")
    entry = harness.add_entry()

    assert await hass.config_entries.async_setup(entry.entry_id) is False
    assert entry.state is ConfigEntryState.SETUP_RETRY
    assert len(harness.api_instances) == 1
    assert harness.api_instances[0].closed is True
    assert get_runtime(hass, entry.entry_id) is None
    assert DOMAIN not in hass.data
    assert harness.media_instances == []
    assert harness.live_instances == []
    assert harness.lpr_instances == []
    assert harness.panel_register.await_count == 0
    assert harness.media_views_register.await_count == 0
    assert harness.ws_register.await_count == 0
    assert harness.forward.await_count == 0


async def test_setup_connection_failure_from_coordinator_cleans_up(hass, harness):
    """Camera refresh client errors become ConfigEntryNotReady after cleanup."""
    harness.fetch_error = VideoloftApiClientError("synthetic connection failure")
    entry = harness.add_entry()

    assert await hass.config_entries.async_setup(entry.entry_id) is False
    assert entry.state is ConfigEntryState.SETUP_RETRY
    assert len(harness.api_instances) == 1
    assert harness.api_instances[0].closed is True
    assert harness.api_instances[0].fetch_count == 1
    assert get_runtime(hass, entry.entry_id) is None
    assert harness.media_instances == []
    assert harness.live_instances == []
    assert harness.lpr_instances == []
    assert harness.panel_register.await_count == 0
    assert harness.forward.await_count == 0


async def test_setup_lpr_failure_cleans_up_live_and_api(hass, harness):
    """A failing LPR setup shuts down live sessions and closes the API."""
    harness.lpr_setup_error = RuntimeError("synthetic LPR setup failure")
    entry = harness.add_entry()

    assert await hass.config_entries.async_setup(entry.entry_id) is False
    assert entry.state is ConfigEntryState.SETUP_RETRY
    assert len(harness.live_instances) == 1
    assert harness.live_instances[0].shutdown is True
    assert len(harness.lpr_instances) == 1
    assert harness.lpr_instances[0].cleaned is True
    assert harness.api_instances[0].closed is True
    assert get_runtime(hass, entry.entry_id) is None
    assert harness.panel_register.await_count == 0
    assert harness.ws_register.await_count == 0
    assert harness.forward.await_count == 0


async def test_setup_platform_forward_failure_unregisters_shared_views(hass, harness):
    """A failure after registration removes the runtime and shared panel/WS."""
    harness.forward_error = RuntimeError("synthetic platform failure")
    entry = harness.add_entry()

    assert await hass.config_entries.async_setup(entry.entry_id) is False
    assert entry.state is ConfigEntryState.SETUP_RETRY
    assert harness.api_instances[0].closed is True
    assert harness.live_instances[0].shutdown is True
    assert harness.lpr_instances[0].cleaned is True
    assert get_runtime(hass, entry.entry_id) is None
    assert DOMAIN not in hass.data
    assert getattr(entry, "runtime_data", None) is None
    harness.panel_unregister.assert_awaited_once_with(hass)
    harness.ws_unregister.assert_awaited_once_with(hass)


async def test_setup_missing_credentials_raises_not_ready(hass, harness):
    """An incomplete config entry does not construct an API client."""
    entry = MockConfigEntry(
        domain=DOMAIN,
        entry_id="entry-missing",
        title="Synthetic",
        unique_id="missing@example.com",
        data={},
        version=1,
    )
    entry.add_to_hass(hass)

    assert await hass.config_entries.async_setup(entry.entry_id) is False
    assert entry.state is ConfigEntryState.SETUP_RETRY
    assert harness.api_instances == []
    assert harness.panel_register.await_count == 0


async def test_remove_entry_removes_only_the_entry_lpr_store(hass, harness):
    """Removing an entry deletes its LPR trigger store by entry id."""
    entry = harness.add_entry()

    await videoloft.async_remove_entry(hass, entry)

    harness.remove_triggers_store.assert_awaited_once_with(hass, entry.entry_id)


async def test_coordinator_refresh_and_interval(hass, harness):
    """Coordinator polls with force_refresh and the contracted interval."""
    entry = harness.add_entry()
    calls: list[bool] = []

    class StubAPI:
        async def get_cameras_info(self, force_refresh=False):
            calls.append(force_refresh)
            return [SAMPLE_CAMERA]

    coordinator = VideoloftCoordinator(hass, entry, StubAPI())

    assert coordinator.update_interval == timedelta(
        seconds=CAMERA_REFRESH_INTERVAL
    )
    await coordinator.async_refresh()

    assert calls == [True]
    assert coordinator.data == [SAMPLE_CAMERA]
    assert coordinator.last_update_success is True
    await coordinator.async_shutdown()


async def test_coordinator_client_error_sets_update_failed(hass, harness):
    """Client errors are surfaced as UpdateFailed for retry handling."""
    entry = harness.add_entry()

    class StubAPI:
        async def get_cameras_info(self, force_refresh=False):
            raise VideoloftApiClientError("synthetic camera failure")

    coordinator = VideoloftCoordinator(hass, entry, StubAPI())
    await coordinator.async_refresh()

    assert coordinator.last_update_success is False
    assert isinstance(coordinator.last_exception, UpdateFailed)
    await coordinator.async_shutdown()


def test_manifest_contract_and_dependencies_are_valid():
    """Manifest matches the contract and names real HA components."""
    component_dir = Path(videoloft.__file__).parent
    manifest = json.loads((component_dir / "manifest.json").read_text())

    assert manifest["domain"] == DOMAIN
    assert manifest["name"] == "Videoloft"
    assert manifest["version"] == "2.0.0"
    assert manifest["config_flow"] is True
    assert manifest["integration_type"] == "hub"
    assert manifest["iot_class"] == "cloud_polling"
    assert "requirements" not in manifest
    assert manifest["dependencies"] == [
        "http",
        "frontend",
        "panel_custom",
        "websocket_api",
    ]
    assert (
        manifest["documentation"]
        == "https://github.com/StannyByte/HomeAssistant-Videoloft"
    )
    assert (
        manifest["issue_tracker"]
        == "https://github.com/StannyByte/HomeAssistant-Videoloft/issues"
    )
    assert manifest["codeowners"] == ["@StannyByte"]

    for dependency in manifest["dependencies"]:
        spec = importlib.util.find_spec(f"homeassistant.components.{dependency}")
        assert spec is not None and spec.origin is not None
        dependency_manifest = Path(spec.origin).parent / "manifest.json"
        assert dependency_manifest.is_file()


def test_strings_and_english_translation_are_complete_and_identical():
    """Strings and en.json cover config/options steps, data, errors and aborts."""
    component_dir = Path(videoloft.__file__).parent
    strings = json.loads((component_dir / "strings.json").read_text())
    english = json.loads((component_dir / "translations" / "en.json").read_text())

    assert strings == english

    config = strings["config"]
    user_step = config["step"]["user"]
    assert user_step["title"]
    assert user_step["description"]
    assert user_step["data"]["email"]
    assert user_step["data"]["password"]
    for error in ("invalid_auth", "cannot_connect", "unknown", "already_configured"):
        assert config["error"][error]
    assert config["abort"]["already_configured"]
    assert config["abort"]["already_in_progress"]

    options = strings["options"]
    init_step = options["step"]["init"]
    assert init_step["title"]
    assert init_step["description"]
    assert init_step["data"]["lpr_triggers"]
    assert init_step["data_description"]["lpr_triggers"]
    assert options["error"]["unknown"]
    assert options["abort"]["already_configured"]


async def test_coordinator_verified_site_membership_requires_uid_and_adapter(hass, harness):
    entry = harness.add_entry()
    class SiteAPI:
        fail = False
        async def get_cameras_info(self, force_refresh=False):
            return [
                {"uid": 1, "id": 1, "cloudAdapterId": "adapter-a"},
                {"uid": 2, "id": 2, "cloudAdapterId": "adapter-a"},
                {"uid": 2, "id": 3, "cloudAdapterId": "adapter-b"},
                {"uid": 1, "id": 4, "tags": ["Same Name"], "_videoloft_site_id": "untrusted"},
            ]
        async def get_camera_site_names(self):
            if self.fail:
                raise RuntimeError("Unavailable")
            return {("1", "adapter-a"): ("1", "Same Name"), ("2", "adapter-b"): ("2", "Same Name")}
    api = SiteAPI()
    coordinator = VideoloftCoordinator(hass, entry, api)
    await coordinator.async_refresh()
    assert [c.get("_videoloft_site_id") for c in coordinator.data] == ["1", None, "2", None]
    assert [c.get("_videoloft_site_name") for c in coordinator.data] == ["Same Name", None, "Same Name", None]
    api.fail = True
    await coordinator.async_refresh()
    assert coordinator.last_update_success
    assert all("_videoloft_site_id" not in c for c in coordinator.data)
    await coordinator.async_shutdown()
