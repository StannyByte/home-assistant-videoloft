"""Tests for native Videoloft panel registration (synthetic fixtures)."""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock

from homeassistant.components import frontend, panel_custom
from homeassistant.components.http import StaticPathConfig
from homeassistant.core import HomeAssistant
import pytest

from custom_components.videoloft import panel
from custom_components.videoloft.const import (
    PANEL_ICON,
    PANEL_MODULE_URL,
    PANEL_STATIC_URL,
    PANEL_TITLE,
    PANEL_URL_PATH,
    PANEL_WEBCOMPONENT,
)


class FakeHTTP:
    """Capture static path registrations."""

    def __init__(
        self,
        *,
        entered: asyncio.Event | None = None,
        release: asyncio.Event | None = None,
    ) -> None:
        self.calls: list[list[StaticPathConfig]] = []
        self.entered = entered
        self.release = release

    async def async_register_static_paths(self, configs: Any) -> None:
        self.calls.append(list(configs))
        if self.entered is not None:
            self.entered.set()
        if self.release is not None:
            await self.release.wait()


@pytest.fixture
def fake_http(hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch) -> FakeHTTP:
    """Install a fake hass.http static path registrar."""
    http = FakeHTTP()
    monkeypatch.setattr(hass, "http", http, raising=False)
    return http


async def test_register_panel_uses_static_path_and_native_panel_custom(
    hass: HomeAssistant,
    fake_http: FakeHTTP,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Registration uses StaticPathConfig and panel_custom without an iframe."""
    register = AsyncMock()
    monkeypatch.setattr(panel_custom, "async_register_panel", register)

    await panel.async_register_panel(hass)

    assert len(fake_http.calls) == 1
    configs = fake_http.calls[0]
    assert len(configs) == 1
    config = configs[0]
    assert isinstance(config, StaticPathConfig)
    assert config.url_path == PANEL_STATIC_URL
    assert config.path == str(panel.PANEL_DIR)
    assert Path(config.path).is_dir()
    assert config.cache_headers is False

    register.assert_awaited_once_with(
        hass,
        frontend_url_path=PANEL_URL_PATH,
        webcomponent_name=PANEL_WEBCOMPONENT,
        sidebar_title=PANEL_TITLE,
        sidebar_icon=PANEL_ICON,
        module_url=panel._panel_module_url(),
        embed_iframe=False,
        require_admin=False,
        config={},
    )
    assert PANEL_MODULE_URL == f"{PANEL_STATIC_URL}/videoloft-panel.js"
    assert (panel.PANEL_DIR / "videoloft-panel.js").is_file()


async def test_register_panel_real_panel_custom_no_iframe_and_double_register(
    hass: HomeAssistant, fake_http: FakeHTTP
) -> None:
    """Real panel_custom registration is a native custom panel and idempotent."""
    await panel.async_register_panel(hass)
    await panel.async_register_panel(hass)

    assert len(fake_http.calls) == 1
    panels = hass.data[frontend.DATA_PANELS]
    assert list(panels) == [PANEL_URL_PATH]
    registered = panels[PANEL_URL_PATH]
    assert registered.component_name == "custom"
    assert registered.frontend_url_path == PANEL_URL_PATH
    assert registered.sidebar_title == PANEL_TITLE
    assert registered.sidebar_icon == PANEL_ICON
    assert registered.require_admin is False
    custom_config = registered.config["_panel_custom"]
    assert custom_config["name"] == PANEL_WEBCOMPONENT
    assert custom_config["module_url"] == panel._panel_module_url()
    assert custom_config["embed_iframe"] is False
    assert "js_url" not in custom_config
    assert "url" not in registered.config
    assert hass.data[panel.DATA_PANEL]["static_registered"] is True
    assert hass.data[panel.DATA_PANEL]["panel_registered"] is True


async def test_unregister_panel_is_safe_repeatable_and_reloadable(
    hass: HomeAssistant, fake_http: FakeHTTP
) -> None:
    """Unregister removes only the panel and is safe to repeat or re-register."""
    await panel.async_unregister_panel(hass)
    await panel.async_unregister_panel(hass)
    assert PANEL_URL_PATH not in hass.data.get(frontend.DATA_PANELS, {})

    await panel.async_register_panel(hass)
    assert PANEL_URL_PATH in hass.data[frontend.DATA_PANELS]
    assert len(fake_http.calls) == 1

    await panel.async_unregister_panel(hass)
    assert PANEL_URL_PATH not in hass.data[frontend.DATA_PANELS]
    await panel.async_unregister_panel(hass)
    assert PANEL_URL_PATH not in hass.data[frontend.DATA_PANELS]
    assert len(fake_http.calls) == 1
    assert hass.data[panel.DATA_PANEL]["static_registered"] is True
    assert hass.data[panel.DATA_PANEL]["panel_registered"] is False

    # Reload re-adds the panel but must not register the static route twice.
    await panel.async_register_panel(hass)
    assert PANEL_URL_PATH in hass.data[frontend.DATA_PANELS]
    assert len(fake_http.calls) == 1


async def test_register_panel_concurrent_calls_are_serialised(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Concurrent registration calls register static paths and panel once."""
    entered = asyncio.Event()
    release = asyncio.Event()
    http = FakeHTTP(entered=entered, release=release)
    monkeypatch.setattr(hass, "http", http, raising=False)
    register = AsyncMock()
    monkeypatch.setattr(panel_custom, "async_register_panel", register)

    first = asyncio.create_task(panel.async_register_panel(hass))
    await entered.wait()
    second = asyncio.create_task(panel.async_register_panel(hass))
    third = asyncio.create_task(panel.async_register_panel(hass))
    await asyncio.sleep(0)
    await asyncio.sleep(0)
    assert not second.done()
    assert not third.done()

    release.set()
    await asyncio.gather(first, second, third)

    assert len(http.calls) == 1
    assert register.await_count == 1


async def test_register_panel_skips_pre_existing_panel(
    hass: HomeAssistant,
    fake_http: FakeHTTP,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A pre-existing panel is not overwritten; unregister still removes it."""
    register = AsyncMock()
    monkeypatch.setattr(panel_custom, "async_register_panel", register)
    sentinel = object()
    hass.data.setdefault(frontend.DATA_PANELS, {})[PANEL_URL_PATH] = sentinel

    await panel.async_register_panel(hass)

    assert len(fake_http.calls) == 1
    register.assert_not_awaited()
    assert hass.data[frontend.DATA_PANELS][PANEL_URL_PATH] is sentinel
    assert hass.data[panel.DATA_PANEL]["panel_registered"] is True

    await panel.async_unregister_panel(hass)
    assert PANEL_URL_PATH not in hass.data[frontend.DATA_PANELS]
