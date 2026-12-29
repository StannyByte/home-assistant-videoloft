"""Regression tests for the modern Home Assistant APIs chosen for Videoloft v2.

These tests check the public Home Assistant APIs used by the integration
against the installed test environment and its supported compatibility floor.
"""

from __future__ import annotations

import inspect
import json
from pathlib import Path
from types import SimpleNamespace

import pytest
import voluptuous as vol

import homeassistant
from homeassistant import config_entries, const as ha_const, exceptions
from homeassistant.components import frontend, panel_custom, websocket_api
from homeassistant.components.http import (
    HomeAssistantHTTP,
    HomeAssistantView,
    StaticPathConfig,
)
from homeassistant.components.stream import HLS_PROVIDER, Stream
from homeassistant.components.stream.core import StreamView
from homeassistant.components.stream.hls import HlsPlaylistView
from homeassistant.const import __version__ as ha_version
from homeassistant.helpers.entity import EntityCategory as HelperEntityCategory
from homeassistant.helpers.entity_platform import (
    AddConfigEntryEntitiesCallback,
    AddEntitiesCallback,
)
from homeassistant.helpers.http import HomeAssistantView as HelperHomeAssistantView
from homeassistant.helpers.network import get_url
from homeassistant.helpers.update_coordinator import (
    CoordinatorEntity,
    DataUpdateCoordinator,
    UpdateFailed,
)

HA_ROOT = Path(homeassistant.__file__).parent


def test_ha_version_is_at_least_contract_baseline() -> None:
    """The documented compatibility baseline is HA 2026.2."""
    major, minor = (int(part) for part in ha_version.split(".")[:2])
    assert (major, minor) >= (2026, 2)


def test_manifest_dependencies_are_valid_core_integrations() -> None:
    """Every dependency named in the contract is a real installed integration."""
    components = HA_ROOT / "components"
    manifests = {
        domain: json.loads((components / domain / "manifest.json").read_text())
        for domain in ("http", "frontend", "panel_custom", "websocket_api")
    }
    for domain, manifest in manifests.items():
        assert manifest["domain"] == domain

    assert "frontend" in manifests["panel_custom"]["dependencies"]
    assert "http" in manifests["frontend"]["dependencies"]
    assert "websocket_api" in manifests["frontend"]["dependencies"]
    assert "http" in manifests["websocket_api"]["dependencies"]


def test_panel_custom_registration_signature() -> None:
    """We call panel_custom.async_register_panel without version-only kwargs."""
    params = inspect.signature(panel_custom.async_register_panel).parameters
    expected = {
        "hass",
        "frontend_url_path",
        "webcomponent_name",
        "sidebar_title",
        "sidebar_icon",
        "module_url",
        "config",
        "embed_iframe",
        "require_admin",
    }
    assert expected <= set(params)
    assert params["module_url"].default is None
    assert params["embed_iframe"].default is False
    assert params["require_admin"].default is False
    # 2026.12 adds handle_safe_area; 2026.2 does not. Never pass it from code
    # that must load on both versions.
    if "handle_safe_area" in params:
        assert params["handle_safe_area"].default is False

    built_in = inspect.signature(frontend.async_register_built_in_panel).parameters
    assert {
        "hass",
        "component_name",
        "sidebar_title",
        "sidebar_icon",
        "frontend_url_path",
        "config",
        "require_admin",
    } <= set(built_in)

    remove = inspect.signature(frontend.async_remove_panel).parameters
    assert "hass" in remove
    assert "frontend_url_path" in remove
    assert "warn_if_unknown" in remove
    assert remove["warn_if_unknown"].kind is inspect.Parameter.KEYWORD_ONLY
    assert remove["warn_if_unknown"].default is True
    # async_register_panel is a coroutine function in both 2026.2 and 2026.12.
    assert inspect.iscoroutinefunction(panel_custom.async_register_panel)


async def test_panel_custom_register_remove_roundtrip(hass) -> None:
    """Native custom panel registration, duplicate guard and idempotent removal."""
    url_path = "videoloft_contract_test"
    kwargs = {
        "frontend_url_path": url_path,
        "webcomponent_name": "videoloft-contract-panel",
        "sidebar_title": "Videoloft Contract Test",
        "sidebar_icon": "mdi:cctv",
        "module_url": "/videoloft_panel_contract_test/videoloft-panel.js",
        "embed_iframe": False,
        "require_admin": False,
        "config": {"test": True},
    }

    await panel_custom.async_register_panel(hass, **kwargs)
    panels = hass.data[frontend.DATA_PANELS]
    panel = panels[url_path]
    assert panel.component_name == "custom"
    assert panel.config["test"] is True
    custom = panel.config["_panel_custom"]
    assert custom["name"] == "videoloft-contract-panel"
    assert custom["module_url"] == kwargs["module_url"]
    assert custom["embed_iframe"] is False
    if "handle_safe_area" in custom:
        assert custom["handle_safe_area"] is False

    # The supported frontend API rejects overwriting an existing panel.
    with pytest.raises(ValueError):
        await panel_custom.async_register_panel(hass, **kwargs)

    frontend.async_remove_panel(hass, url_path)
    assert url_path not in panels
    # Idempotent unload: warn_if_unknown=False must not raise.
    frontend.async_remove_panel(hass, url_path, warn_if_unknown=False)
    assert url_path not in panels


def test_static_path_config_contract() -> None:
    """StaticPathConfig has the expected fields and cache_headers default."""
    config = StaticPathConfig("/videoloft_contract_test", "/tmp/contract")
    assert config.url_path == "/videoloft_contract_test"
    assert config.path == "/tmp/contract"
    assert config.cache_headers is True

    no_cache = StaticPathConfig("/videoloft_contract_test", "/tmp/contract", False)
    assert no_cache.cache_headers is False

    method = HomeAssistantHTTP.async_register_static_paths
    assert inspect.iscoroutinefunction(method)
    assert "configs" in inspect.signature(method).parameters


async def test_config_entry_runtime_data_and_lifecycle_apis(hass) -> None:
    """ConfigEntry.runtime_data is writable and lifecycle APIs exist."""
    from pytest_homeassistant_custom_component.common import MockConfigEntry

    assert "runtime_data" in getattr(config_entries.ConfigEntry, "__annotations__", {})

    entry = MockConfigEntry(
        domain="videoloft_contract",
        data={"email": "synthetic@example.invalid"},
    )
    sentinel = object()
    entry.runtime_data = sentinel
    assert entry.runtime_data is sentinel

    callbacks: list[str] = []
    entry.async_on_unload(lambda: callbacks.append("sync"))
    entry.async_on_unload(lambda: callbacks.append("second"))
    assert len(entry._on_unload or []) == 2  # noqa: SLF001

    for name in ("async_forward_entry_setups", "async_unload_platforms"):
        method = getattr(config_entries.ConfigEntries, name)
        assert inspect.iscoroutinefunction(method)
        params = list(inspect.signature(method).parameters)
        assert params[:3] == ["self", "entry", "platforms"]


def test_config_entry_exceptions_live_in_homeassistant_exceptions() -> None:
    """Setup failures are imported from homeassistant.exceptions."""
    for cls in (
        exceptions.ConfigEntryNotReady,
        exceptions.ConfigEntryAuthFailed,
        exceptions.ConfigEntryError,
    ):
        assert issubclass(cls, exceptions.HomeAssistantError)
        err = cls("synthetic failure")
        assert "synthetic failure" in str(err)


def test_options_flow_config_entry_is_read_only_property() -> None:
    """OptionsFlow config_entry cannot be assigned in __init__ (2026 behaviour)."""

    class DummyOptionsFlow(config_entries.OptionsFlow):
        async def async_step_init(self, user_input=None):
            return self.async_create_entry(data=user_input or {})

    flow = DummyOptionsFlow()
    with pytest.raises(ValueError):
        _ = flow.config_entry
    with pytest.raises(AttributeError):
        flow.config_entry = object()  # type: ignore[misc]

    prop = config_entries.OptionsFlow.config_entry
    assert isinstance(prop, property)
    assert prop.fset is None
    assert issubclass(config_entries.OptionsFlowWithReload, config_entries.OptionsFlow)


async def test_websocket_command_registration_schema_and_cleanup(hass) -> None:
    """vol schemas work, commands register in the documented registry, and
    safe cleanup must not rely on a public remove API (absent in these versions)."""
    schema = {
        vol.Required("type"): "videoloft_contract/test",
        vol.Optional("entry_id"): str,
        vol.Optional("kind", default="thumbnail"): vol.In(
            ["thumbnail", "event_thumbnail", "live_hls", "live_whep"]
        ),
    }

    @websocket_api.websocket_command(schema)
    @websocket_api.async_response
    async def handler(hass, connection, msg) -> None:  # pragma: no cover
        connection.send_result(msg["id"], {"ok": True})

    assert handler._ws_command == "videoloft_contract/test"  # noqa: SLF001
    validated = handler._ws_schema(  # noqa: SLF001
        {"id": 1, "type": "videoloft_contract/test", "entry_id": "entry"}
    )
    assert validated["kind"] == "thumbnail"
    with pytest.raises(Exception):
        handler._ws_schema(  # noqa: SLF001
            {"id": 1, "type": "videoloft_contract/test", "kind": "invalid"}
        )

    assert websocket_api.DOMAIN == "websocket_api"
    websocket_api.async_register_command(hass, handler)
    handlers = hass.data[websocket_api.DOMAIN]
    assert handlers["videoloft_contract/test"][0] is handler

    # No public unregister API exists in 2026.2 or 2026.12.
    assert getattr(websocket_api, "async_remove_command", None) is None
    removed = handlers.pop("videoloft_contract/test", None)
    assert removed is not None and removed[0] is handler
    assert handlers.pop("videoloft_contract/test", None) is None


def test_websocket_decorators_error_codes_and_admin_guard() -> None:
    """Standard decorators/error codes exist and require_admin rejects non-admins."""
    for name in (
        "websocket_command",
        "async_response",
        "require_admin",
        "ws_require_user",
        "async_register_command",
    ):
        assert callable(getattr(websocket_api, name))

    assert websocket_api.ERR_UNAUTHORIZED == "unauthorized"
    assert websocket_api.ERR_INVALID_FORMAT == "invalid_format"
    assert websocket_api.ERR_NOT_FOUND == "not_found"
    assert websocket_api.ERR_HOME_ASSISTANT_ERROR == "home_assistant_error"
    assert websocket_api.ERR_UNKNOWN_COMMAND == "unknown_command"

    called: list[str] = []

    @websocket_api.require_admin
    def admin_handler(hass, connection, msg):
        called.append("allowed")

    with pytest.raises(exceptions.Unauthorized):
        admin_handler(None, SimpleNamespace(user=None), {"id": 1})
    with pytest.raises(exceptions.Unauthorized):
        admin_handler(
            None, SimpleNamespace(user=SimpleNamespace(is_admin=False)), {"id": 1}
        )
    admin_handler(
        None, SimpleNamespace(user=SimpleNamespace(is_admin=True)), {"id": 1}
    )
    assert called == ["allowed"]

    connection_cls = websocket_api.ActiveConnection
    for attr in ("user", "send_result", "send_error", "send_message", "subscriptions"):
        assert hasattr(connection_cls, attr)
    send_error = inspect.signature(connection_cls.send_error).parameters
    assert {"msg_id", "code", "message"} <= set(send_error)


def test_device_info_and_entity_model_contract() -> None:
    """DeviceInfo fields, entity categories, callbacks and errors are available."""
    from homeassistant.helpers.device_registry import (
        CONNECTION_NETWORK_MAC,
        DeviceInfo,
        format_mac,
    )

    fields = DeviceInfo.__annotations__
    for field in (
        "identifiers",
        "connections",
        "name",
        "manufacturer",
        "model",
        "sw_version",
        "hw_version",
        "serial_number",
        "configuration_url",
        "suggested_area",
    ):
        assert field in fields

    info = DeviceInfo(
        identifiers={("videoloft", "synthetic.1")},
        name="Synthetic Camera",
        manufacturer="Videoloft",
        model="Synthetic Model",
        sw_version="1.0",
        hw_version="1.0",
        serial_number="SYNTHETIC-1",
        configuration_url="https://example.invalid",
        connections={(CONNECTION_NETWORK_MAC, format_mac("aa:bb:cc:dd:ee:ff"))},
        suggested_area="Test Room",
    )
    assert info["identifiers"] == {("videoloft", "synthetic.1")}
    assert info["connections"] == {(CONNECTION_NETWORK_MAC, "aa:bb:cc:dd:ee:ff")}

    assert ha_const.EntityCategory.CONFIG.value == "config"
    assert ha_const.EntityCategory.DIAGNOSTIC.value == "diagnostic"
    assert HelperEntityCategory is ha_const.EntityCategory
    assert AddEntitiesCallback is not None
    assert AddConfigEntryEntitiesCallback is not None

    err = exceptions.HomeAssistantError(
        "This control is not supported by the verified API"
    )
    assert str(err) == "This control is not supported by the verified API"
    translated = exceptions.HomeAssistantError(
        "synthetic",
        translation_domain="videoloft",
        translation_key="synthetic_key",
        translation_placeholders={"name": "x"},
    )
    assert translated.translation_domain == "videoloft"
    assert translated.translation_key == "synthetic_key"


async def test_coordinator_entity_contract(hass) -> None:
    """DataUpdateCoordinator keyword arguments and CoordinatorEntity availability."""
    import logging

    from pytest_homeassistant_custom_component.common import MockConfigEntry

    params = inspect.signature(DataUpdateCoordinator.__init__).parameters
    assert "config_entry" in params
    assert "name" in params
    assert "update_interval" in params

    # 2026.2+ requires config_entry to be passed explicitly; omitting it outside
    # an integration frame raises RuntimeError instead of relying on ContextVar.
    entry = MockConfigEntry(domain="videoloft_contract", data={})
    with pytest.raises((RuntimeError, TypeError)):
        DataUpdateCoordinator(
            hass,
            logging.getLogger("videoloft.contract"),
            name="videoloft_contract_missing_entry",
        )

    coordinator = DataUpdateCoordinator(
        hass,
        logging.getLogger("videoloft.contract"),
        config_entry=entry,
        name="videoloft_contract",
    )
    entity = CoordinatorEntity(coordinator)
    assert entity.available == coordinator.last_update_success
    coordinator.last_update_success = False
    assert entity.available is False
    coordinator.last_update_success = True
    assert entity.available is True

    assert callable(getattr(coordinator, "async_config_entry_first_refresh", None))
    assert callable(getattr(coordinator, "async_request_refresh", None))
    assert issubclass(UpdateFailed, Exception)


def test_event_entity_trigger_validation_and_restore() -> None:
    """EventEntity validates types, exposes attributes and restores itself."""
    from homeassistant.components.event import EventDeviceClass, EventEntity
    from homeassistant.helpers.restore_state import RestoreEntity

    class SyntheticEvent(EventEntity):
        _attr_event_types = ["motion", "vehicle"]

    entity = SyntheticEvent()
    assert list(entity.event_types) == ["motion", "vehicle"]
    assert isinstance(entity, RestoreEntity)
    assert callable(entity.async_get_last_event_data)

    entity._trigger_event("motion", {"event_id": "synthetic-1"})  # noqa: SLF001
    assert entity.state is not None
    attributes = entity.state_attributes
    assert attributes["event_type"] == "motion"
    assert attributes["event_id"] == "synthetic-1"

    with pytest.raises(ValueError):
        entity._trigger_event("not-a-type")  # noqa: SLF001

    assert {"doorbell", "button", "motion"} <= {
        item.value for item in EventDeviceClass
    }


def test_camera_webrtc_and_stream_source_contract() -> None:
    """Camera/WebRTC/stream APIs exist in the installed HA source tree."""
    camera_dir = HA_ROOT / "components" / "camera"
    camera_source = "\n".join(
        path.read_text(encoding="utf-8") for path in camera_dir.glob("*.py")
    )
    for needle in (
        "class CameraEntityFeature",
        "class Camera(",
        "async def stream_source",
        "async def async_camera_image",
    ):
        assert needle in camera_source
    for needle in (
        "class CameraWebRTCProvider",
        "def async_register_webrtc_provider",
        "async_handle_async_webrtc_offer",
        "async_on_webrtc_candidate",
        "async_close_session",
    ):
        assert needle in camera_source

    assert HLS_PROVIDER == "hls"
    assert StreamView.requires_auth is False
    assert HlsPlaylistView.url == r"/api/hls/{token:[a-f0-9]+}/playlist.m3u8"
    assert inspect.iscoroutinefunction(Stream.start)
    for name in ("add_provider", "endpoint_url"):
        assert callable(getattr(Stream, name, None))

    assert callable(get_url)
    assert "require_ssl" in inspect.signature(get_url).parameters


def test_camera_runtime_api_when_optional_dependencies_exist() -> None:
    """Runtime-import camera APIs when PyTurboJPEG/av are available.

    The local 2026.2.3 venv does not install the camera integration's optional
    ``turbojpeg`` requirement, so this is skipped only for that environmental
    reason. The same runtime import was verified in the running 2026.12.3
    container via read-only ``docker exec``.
    """
    try:
        from homeassistant.components import camera
        from homeassistant.components.camera import webrtc
    except ModuleNotFoundError as err:  # pragma: no cover - environment-dependent
        pytest.skip(f"camera runtime dependencies unavailable locally: {err}")

    assert camera.CameraEntityFeature.STREAM.value == 2
    assert inspect.iscoroutinefunction(camera.Camera.stream_source)
    assert inspect.iscoroutinefunction(camera.Camera.async_camera_image)
    assert callable(camera.async_register_webrtc_provider)
    assert webrtc.CameraWebRTCProvider is not None


def test_http_view_defaults_and_helpers() -> None:
    """Custom media views must opt into requires_auth=False explicitly."""
    assert HelperHomeAssistantView is HomeAssistantView
    assert HomeAssistantView.requires_auth is True
    assert HomeAssistantView.cors_allowed is False

    class SignedMediaView(HomeAssistantView):
        url = "/api/videoloft_contract/media/{token}"
        name = "api:videoloft_contract:media"
        requires_auth = False

    assert SignedMediaView.requires_auth is False
    assert callable(HomeAssistantHTTP.register_view)
