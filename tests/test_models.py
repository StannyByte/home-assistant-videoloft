"""Tests for the small typed models used by the Videoloft integration."""

from __future__ import annotations

from custom_components.videoloft.models import AuthState, LprData


def test_auth_state_token_lifetime() -> None:
    state = AuthState()
    assert not state.is_token_valid(100.0)
    assert not state.can_refresh()

    state.auth_token = "TEST_TOKEN"
    state.expires_at = 200.0
    assert state.is_token_valid(100.0)
    assert state.is_token_valid(199.999)
    assert not state.is_token_valid(200.0)
    assert not state.is_token_valid(250.0)

    state.clear_token()
    assert state.auth_token is None
    assert state.expires_at == 0.0
    assert not state.is_token_valid(0.0)


def test_auth_state_refresh_requires_web_login_and_region() -> None:
    assert not AuthState().can_refresh()
    assert not AuthState(web_login={"refresh": "x"}).can_refresh()
    assert not AuthState(region="test-region").can_refresh()
    assert AuthState(web_login="refresh", region="test-region").can_refresh()
    assert AuthState(
        web_login={"refresh": "x"}, region="test-region"
    ).can_refresh()


def test_lpr_data_identifying_fields_and_dict_shape() -> None:
    empty = LprData()
    assert not empty.has_identifying_data
    assert empty.direction == "unknown"
    assert empty.as_dict() == {
        "license_plate": "",
        "make": "",
        "model": "",
        "color": "",
        "timestamp": None,
        "alertid": None,
        "direction": "unknown",
    }

    assert LprData(license_plate="test-123").has_identifying_data
    assert LprData(make="testmake").has_identifying_data
    assert LprData(model="testmodel").has_identifying_data
    assert LprData(color="testcolour").has_identifying_data

    item = LprData(
        license_plate="test-123",
        make="testmake",
        model="testmodel",
        color="blue",
        timestamp=1700000000000,
        alertid="alert-1",
        direction="inbound",
    )
    assert item.as_dict() == {
        "license_plate": "test-123",
        "make": "testmake",
        "model": "testmodel",
        "color": "blue",
        "timestamp": 1700000000000,
        "alertid": "alert-1",
        "direction": "inbound",
    }
