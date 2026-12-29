"""Config and options flow tests for the Videoloft integration (W2)."""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from homeassistant.config_entries import SOURCE_USER
from homeassistant.const import CONF_EMAIL, CONF_PASSWORD
from homeassistant.data_entry_flow import FlowResultType
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.videoloft import config_flow as config_flow_module
from custom_components.videoloft import lpr as lpr_module
from custom_components.videoloft.api import VideoloftApiAuthError, VideoloftApiClientError
from custom_components.videoloft.const import DOMAIN, LPR_TRIGGER_STORAGE_KEY
from custom_components.videoloft.runtime import VideoloftRuntime

EMAIL = "synthetic@example.com"
PASSWORD = "synthetic-password"
TRIGGERS = [
    {
        "uidd": "uid.1",
        "license_plate": "TEST-123",
        "make": "Synthetic",
        "model": "Model",
        "color": "blue",
    }
]


def _enable_dependencies(hass) -> None:
    """Mark core manifest dependencies as loaded for config entry setup."""
    hass.config.components.update({"http", "frontend", "panel_custom", "websocket_api"})


def _install_fake_api(monkeypatch, *, auth_error: Exception | None = None):
    instances: list = []

    class FakeAPI:
        def __init__(self, email, password, hass_arg):
            self.email = email
            self.password = password
            self.hass = hass_arg
            self.authenticated = False
            self.closed = False
            instances.append(self)

        async def authenticate(self):
            if auth_error is not None:
                raise auth_error
            self.authenticated = True
            return "synthetic-token"

        async def close(self):
            self.closed = True

    monkeypatch.setattr(config_flow_module, "VideoloftAPI", FakeAPI)
    return FakeAPI, instances


async def _start_user_flow(hass):
    return await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": SOURCE_USER}
    )


async def test_user_flow_creates_entry_and_closes_api(hass, monkeypatch):
    """A valid account creates a version 1 entry keyed by email."""
    _enable_dependencies(hass)
    fake_api, instances = _install_fake_api(monkeypatch)

    result = await _start_user_flow(hass)
    assert result["type"] is FlowResultType.FORM
    assert result["step_id"] == "user"

    result = await hass.config_entries.flow.async_configure(
        result["flow_id"],
        {CONF_EMAIL: EMAIL, CONF_PASSWORD: PASSWORD},
    )

    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["title"] == EMAIL
    assert result["data"] == {CONF_EMAIL: EMAIL, CONF_PASSWORD: PASSWORD}
    assert result["version"] == 1
    entry = result["result"]
    assert entry.unique_id == EMAIL
    assert entry.version == 1
    assert entry.domain == DOMAIN

    assert len(instances) == 1
    assert instances[0].email == EMAIL
    assert instances[0].password == PASSWORD
    assert instances[0].authenticated is True
    assert instances[0].closed is True
    assert fake_api is not None


@pytest.mark.parametrize(
    ("error", "expected_error"),
    [
        (VideoloftApiAuthError("synthetic auth failure"), "invalid_auth"),
        (VideoloftApiClientError("synthetic connection failure"), "cannot_connect"),
        (RuntimeError("synthetic unexpected failure"), "unknown"),
    ],
)
async def test_user_flow_errors_show_safe_message_and_close_api(
    hass, monkeypatch, error, expected_error
):
    """Authentication, connection and unexpected failures map to form errors."""
    _enable_dependencies(hass)
    _, instances = _install_fake_api(monkeypatch, auth_error=error)

    result = await _start_user_flow(hass)
    assert result["type"] is FlowResultType.FORM

    result = await hass.config_entries.flow.async_configure(
        result["flow_id"],
        {CONF_EMAIL: EMAIL, CONF_PASSWORD: PASSWORD},
    )

    assert result["type"] is FlowResultType.FORM
    assert result["step_id"] == "user"
    assert result["errors"] == {"base": expected_error}
    assert len(instances) == 1
    assert instances[0].closed is True


async def test_user_flow_unknown_error_does_not_log_exception_text(
    hass, monkeypatch, caplog
):
    """Unexpected errors are logged by type only, never with credential text."""
    _enable_dependencies(hass)
    _install_fake_api(
        monkeypatch,
        auth_error=RuntimeError("synthetic-secret-token-value"),
    )

    result = await _start_user_flow(hass)
    result = await hass.config_entries.flow.async_configure(
        result["flow_id"],
        {CONF_EMAIL: EMAIL, CONF_PASSWORD: PASSWORD},
    )

    assert result["errors"] == {"base": "unknown"}
    assert "synthetic-secret-token-value" not in caplog.text
    assert PASSWORD not in caplog.text


async def test_user_flow_already_configured(hass, monkeypatch):
    """An existing account email aborts without calling the API."""
    _enable_dependencies(hass)
    _, instances = _install_fake_api(monkeypatch)
    existing = MockConfigEntry(
        domain=DOMAIN,
        data={CONF_EMAIL: EMAIL, CONF_PASSWORD: PASSWORD},
        unique_id=EMAIL,
        version=1,
    )
    existing.add_to_hass(hass)

    result = await _start_user_flow(hass)
    result = await hass.config_entries.flow.async_configure(
        result["flow_id"],
        {CONF_EMAIL: EMAIL, CONF_PASSWORD: PASSWORD},
    )

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "already_configured"
    assert instances == []


async def test_user_flow_strips_email_for_unique_id(hass, monkeypatch):
    """Whitespace around the email address is not part of the account identity."""
    _enable_dependencies(hass)
    _install_fake_api(monkeypatch)

    result = await _start_user_flow(hass)
    result = await hass.config_entries.flow.async_configure(
        result["flow_id"],
        {CONF_EMAIL: f"  {EMAIL}  ", CONF_PASSWORD: PASSWORD},
    )

    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["result"].unique_id == EMAIL
    assert result["data"][CONF_EMAIL] == EMAIL


async def test_options_flow_round_trip_preserves_lpr_triggers(hass, monkeypatch):
    """Options flow loads and saves lpr_triggers and reloads a live runtime."""
    _enable_dependencies(hass)
    entry = MockConfigEntry(
        domain=DOMAIN,
        data={CONF_EMAIL: EMAIL, CONF_PASSWORD: PASSWORD},
        options={LPR_TRIGGER_STORAGE_KEY: TRIGGERS},
        unique_id=EMAIL,
        version=1,
    )
    entry.add_to_hass(hass)

    load_store = AsyncMock(return_value=list(TRIGGERS))
    save_store = AsyncMock()
    monkeypatch.setattr(lpr_module, "async_load_triggers_store", load_store, raising=False)
    monkeypatch.setattr(lpr_module, "async_save_triggers_store", save_store, raising=False)

    runtime = VideoloftRuntime(entry_id=entry.entry_id, api=SimpleNamespace())
    runtime.lpr = SimpleNamespace(async_reload_triggers=AsyncMock())
    hass.data.setdefault(DOMAIN, {})[entry.entry_id] = runtime

    try:
        result = await hass.config_entries.options.async_init(entry.entry_id)
        assert result["type"] is FlowResultType.FORM
        assert result["step_id"] == "init"
        assert result["data_schema"]({}) == {
        LPR_TRIGGER_STORAGE_KEY: TRIGGERS,
        "idle_timeout": 20,
        "protocol": "webrtc",
        "event_poll_interval": 60,
    }
        load_store.assert_awaited_once_with(hass, entry.entry_id)

        updated = [{"uidd": "uid.2", "license_plate": "TEST-456", "enabled": True}]
        result = await hass.config_entries.options.async_configure(
            result["flow_id"],
            {LPR_TRIGGER_STORAGE_KEY: updated},
        )

        assert result["type"] is FlowResultType.CREATE_ENTRY
        assert result["data"] == {
            LPR_TRIGGER_STORAGE_KEY: updated,
            "idle_timeout": 20,
            "protocol": "webrtc",
            "event_poll_interval": 60,
        }
        assert entry.options[LPR_TRIGGER_STORAGE_KEY] == updated
        save_store.assert_awaited_once_with(hass, entry.entry_id, updated)
        runtime.lpr.async_reload_triggers.assert_awaited_once_with()
    finally:
        hass.data.pop(DOMAIN, None)


async def test_options_flow_works_without_loaded_runtime(hass, monkeypatch):
    """Options remain editable when the config entry is not loaded."""
    _enable_dependencies(hass)
    entry = MockConfigEntry(
        domain=DOMAIN,
        data={CONF_EMAIL: EMAIL, CONF_PASSWORD: PASSWORD},
        options={},
        unique_id=EMAIL,
        version=1,
    )
    entry.add_to_hass(hass)

    load_store = AsyncMock(return_value=[])
    save_store = AsyncMock()
    monkeypatch.setattr(lpr_module, "async_load_triggers_store", load_store, raising=False)
    monkeypatch.setattr(lpr_module, "async_save_triggers_store", save_store, raising=False)

    result = await hass.config_entries.options.async_init(entry.entry_id)
    assert result["type"] is FlowResultType.FORM

    result = await hass.config_entries.options.async_configure(
        result["flow_id"],
        {LPR_TRIGGER_STORAGE_KEY: TRIGGERS},
    )

    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert entry.options[LPR_TRIGGER_STORAGE_KEY] == TRIGGERS
    save_store.assert_awaited_once_with(hass, entry.entry_id, TRIGGERS)


async def test_options_flow_falls_back_to_entry_options_when_store_fails(
    hass, monkeypatch
):
    """If the trigger store cannot be read, existing options are preserved."""
    _enable_dependencies(hass)
    entry = MockConfigEntry(
        domain=DOMAIN,
        data={CONF_EMAIL: EMAIL, CONF_PASSWORD: PASSWORD},
        options={LPR_TRIGGER_STORAGE_KEY: TRIGGERS},
        unique_id=EMAIL,
        version=1,
    )
    entry.add_to_hass(hass)

    monkeypatch.setattr(
        lpr_module,
        "async_load_triggers_store",
        AsyncMock(side_effect=RuntimeError("synthetic storage failure")),
        raising=False,
    )
    monkeypatch.setattr(
        lpr_module,
        "async_save_triggers_store",
        AsyncMock(),
        raising=False,
    )

    result = await hass.config_entries.options.async_init(entry.entry_id)

    assert result["type"] is FlowResultType.FORM
    assert result["data_schema"]({}) == {
        LPR_TRIGGER_STORAGE_KEY: TRIGGERS,
        "idle_timeout": 20,
        "protocol": "webrtc",
        "event_poll_interval": 60,
    }


async def test_options_flow_save_failure_shows_unknown_error(hass, monkeypatch, caplog):
    """A failed save returns a safe error and does not reload triggers."""
    _enable_dependencies(hass)
    entry = MockConfigEntry(
        domain=DOMAIN,
        data={CONF_EMAIL: EMAIL, CONF_PASSWORD: PASSWORD},
        options={LPR_TRIGGER_STORAGE_KEY: []},
        unique_id=EMAIL,
        version=1,
    )
    entry.add_to_hass(hass)

    monkeypatch.setattr(
        lpr_module,
        "async_load_triggers_store",
        AsyncMock(return_value=[]),
        raising=False,
    )
    monkeypatch.setattr(
        lpr_module,
        "async_save_triggers_store",
        AsyncMock(side_effect=RuntimeError("synthetic-secret-trigger-error")),
        raising=False,
    )

    runtime = VideoloftRuntime(entry_id=entry.entry_id, api=SimpleNamespace())
    runtime.lpr = SimpleNamespace(async_reload_triggers=AsyncMock())
    hass.data.setdefault(DOMAIN, {})[entry.entry_id] = runtime

    try:
        result = await hass.config_entries.options.async_init(entry.entry_id)
        result = await hass.config_entries.options.async_configure(
            result["flow_id"],
            {LPR_TRIGGER_STORAGE_KEY: TRIGGERS},
        )

        assert result["type"] is FlowResultType.FORM
        assert result["errors"] == {"base": "unknown"}
        assert entry.options[LPR_TRIGGER_STORAGE_KEY] == []
        runtime.lpr.async_reload_triggers.assert_not_awaited()
        assert "synthetic-secret-trigger-error" not in caplog.text
    finally:
        hass.data.pop(DOMAIN, None)


async def test_options_flow_handles_unexpected_shape_from_store(hass, monkeypatch):
    """Non-list store results do not leak into the options schema."""
    _enable_dependencies(hass)
    entry = MockConfigEntry(
        domain=DOMAIN,
        data={CONF_EMAIL: EMAIL, CONF_PASSWORD: PASSWORD},
        options={},
        unique_id=EMAIL,
        version=1,
    )
    entry.add_to_hass(hass)

    monkeypatch.setattr(
        lpr_module,
        "async_load_triggers_store",
        AsyncMock(return_value="unexpected"),
        raising=False,
    )
    monkeypatch.setattr(
        lpr_module,
        "async_save_triggers_store",
        AsyncMock(),
        raising=False,
    )

    result = await hass.config_entries.options.async_init(entry.entry_id)

    assert result["type"] is FlowResultType.FORM
    assert result["data_schema"]({}) == {
        LPR_TRIGGER_STORAGE_KEY: [],
        "idle_timeout": 20,
        "protocol": "webrtc",
        "event_poll_interval": 60,
    }


async def test_reauth_confirm_updates_credentials_and_aborts(hass, monkeypatch):
    """Reauth validates credentials and updates the existing entry."""
    from custom_components.videoloft import config_flow as cf

    _enable_dependencies(hass)

    entry = MockConfigEntry(
        domain=DOMAIN,
        data={CONF_EMAIL: EMAIL, CONF_PASSWORD: PASSWORD},
        unique_id=EMAIL,
        version=1,
    )
    entry.add_to_hass(hass)

    class FakeAPI:
        def __init__(self, email, password, hass):
            self.email = email
            self.password = password
            self.closed = False

        async def authenticate(self):
            return "token"

        async def close(self):
            self.closed = True

    monkeypatch.setattr(cf, "VideoloftAPI", FakeAPI)
    result = await hass.config_entries.flow.async_init(
        DOMAIN,
        context={"source": "reauth", "entry_id": entry.entry_id},
        data=entry.data,
    )
    assert result["type"] is FlowResultType.FORM
    assert result["step_id"] == "reauth_confirm"
    result = await hass.config_entries.flow.async_configure(
        result["flow_id"],
        {CONF_EMAIL: EMAIL, CONF_PASSWORD: "new-synthetic-password"},
    )
    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "reauth_successful"
    assert entry.data[CONF_PASSWORD] == "new-synthetic-password"
