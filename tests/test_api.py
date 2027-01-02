"""Tests for the Videoloft API adapter and pure helpers."""

from __future__ import annotations

import asyncio
import inspect
from typing import Any
from urllib.parse import parse_qs, urlsplit

import aiohttp
import pytest

from custom_components.videoloft import api as api_module
from custom_components.videoloft.api import (
    VideoloftAPI,
    VideoloftApiAuthError,
    VideoloftApiClientError,
    build_app_recording_url,
    build_hls_url,
    build_whep_url,
    extract_device_status,
    parse_lpr_data,
)
from custom_components.videoloft.const import (
    DEFAULT_TOKEN_EXPIRY,
    LIVE_STATUS_TIMEOUT,
)

SYNTHETIC_EMAIL = "synthetic-user@example.test"
SYNTHETIC_PASSWORD = "SYNTHETIC_PASSWORD"
SYNTHETIC_TOKEN = "SYNTHETIC_TEST_TOKEN"
SYNTHETIC_REFRESH = {"refreshToken": "SYNTHETIC_REFRESH"}
SYNTHETIC_REGION = "test-region"


class FakeResponse:
    """Minimal aiohttp-like response with async context manager support."""

    def __init__(
        self,
        *,
        status: int = 200,
        json_data: Any = None,
        body: bytes = b"",
        json_error: BaseException | None = None,
        read_error: BaseException | None = None,
    ) -> None:
        self.status = status
        self._json_data = json_data
        self._body = body
        self._json_error = json_error
        self._read_error = read_error

    async def json(self) -> Any:
        if self._json_error is not None:
            raise self._json_error
        if isinstance(self._json_data, BaseException):
            raise self._json_data
        return self._json_data

    async def read(self) -> bytes:
        if self._read_error is not None:
            raise self._read_error
        return self._body


class _RequestContext:
    def __init__(self, session: "FakeSession", method: str, url: str, kwargs: dict[str, Any]) -> None:
        self._session = session
        self._method = method
        self._url = url
        self._kwargs = kwargs
        self.response: FakeResponse | None = None

    async def __aenter__(self) -> FakeResponse:
        result = self._session.handler(self._method, self._url, self._kwargs)
        if inspect.isawaitable(result):
            result = await result
        if isinstance(result, BaseException):
            raise result
        self.response = result
        return result

    async def __aexit__(self, exc_type, exc, tb) -> bool:
        return False


class FakeSession:
    """Fake aiohttp session recording calls and delegating to a handler."""

    def __init__(self, handler=None) -> None:
        self.handler = handler or (lambda method, url, kwargs: FakeResponse(json_data={}))
        self.calls: list[dict[str, Any]] = []
        self.closed = False

    def _request(self, method: str, url: str, kwargs: dict[str, Any]) -> _RequestContext:
        call = {
            "method": method,
            "url": url,
            "kwargs": dict(kwargs),
        }
        self.calls.append(call)
        return _RequestContext(self, method, url, kwargs)

    def get(self, url: str, **kwargs: Any) -> _RequestContext:
        return self._request("GET", url, kwargs)

    def post(self, url: str, **kwargs: Any) -> _RequestContext:
        return self._request("POST", url, kwargs)

    async def close(self) -> None:
        self.closed = True


class FakeLoop:
    def __init__(self, now: float = 1000.0) -> None:
        self.now = now

    def time(self) -> float:
        return self.now


class FakeHass:
    def __init__(self, now: float = 1000.0) -> None:
        self.loop = FakeLoop(now)


def _login_payload(
    token: str = SYNTHETIC_TOKEN,
    web_login: Any = None,
    region: str | None = SYNTHETIC_REGION,
) -> dict[str, Any]:
    result: dict[str, Any] = {
        "authToken": token,
        "webLogin": SYNTHETIC_REFRESH if web_login is None else web_login,
    }
    if region is not None:
        result["region"] = region
    return {"result": result}


def _make_api(
    session: FakeSession | None = None,
    *,
    hass: Any = None,
    handler=None,
) -> tuple[VideoloftAPI, FakeSession]:
    if session is None:
        session = FakeSession(handler)
    if hass is None:
        hass = FakeHass()
    api = VideoloftAPI(
        SYNTHETIC_EMAIL, SYNTHETIC_PASSWORD, hass, session=session
    )
    api._retry_delay = 0
    return api, session


def _preauth(
    api: VideoloftAPI,
    *,
    token: str = SYNTHETIC_TOKEN,
    region: str = SYNTHETIC_REGION,
    web_login: Any = None,
    expiry: float | None = None,
) -> None:
    api.auth_token = token
    api.region = region
    api.web_login = web_login
    api.token_expiry = (api._now() + 1000) if expiry is None else expiry


def _headers(call: dict[str, Any]) -> dict[str, str]:
    return call["kwargs"]["headers"]


def _params(call: dict[str, Any]) -> dict[str, Any]:
    return call["kwargs"]["params"]


# ---------------------------------------------------------------------------
# Pure helpers: stream/recording URLs
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("builder", "suffix"),
    [
        (build_hls_url, "index.m3u8"),
        (build_whep_url, "whep"),
    ],
)
@pytest.mark.parametrize(
    ("wowza", "stream_name"),
    [
        (None, "stream"),
        ("edge.example.com", None),
        ("", "stream"),
        ("edge.example.com", ""),
        ("   ", "stream"),
        ("edge.example.com", "   "),
        ("wowza1", "stream"),
        ("WOWZA1", "stream"),
        ("wowza1.example.com", "stream"),
        ("https://edge.example.com", "stream"),
        ("edge.example.com/path", "stream"),
        ("edge.example.com?x=1", "stream"),
        ("user@edge.example.com", "stream"),
        ("edge example.com", "stream"),
        ("edge.example.com", "stream/child"),
        ("edge.example.com", "stream?x=1"),
        ("edge.example.com", "stream#frag"),
        ("edge.example.com", "stream name"),
        ("edge.example.com", ".."),
        ("edge.example.com", "."),
        (123, "stream"),
        ("edge.example.com", 123),
        ("edge.example.com:99999", "stream"),
    ],
)
def test_stream_url_builders_reject_invalid_values(builder, suffix, wowza, stream_name) -> None:
    assert builder(wowza, stream_name) is None


def test_stream_url_builders_valid_shape() -> None:
    assert (
        build_hls_url("edge.example.com", "stream-1")
        == "https://edge.example.com/manything/stream-1/index.m3u8"
    )
    assert (
        build_whep_url("edge.example.com:8443", "cam_stream.2")
        == "https://edge.example.com:8443/manything/cam_stream.2/whep"
    )


def test_build_app_recording_url_valid_and_encoding() -> None:
    assert (
        build_app_recording_url(
            "owner.device", "logger.example.com", "event-1", 1700000000000
        )
        == "https://app.videoloft.com/cameras/owner.device"
        "?uidd=owner.device&eventId=event-1&logger=logger.example.com"
        "&startTime=1700000000000"
    )

    encoded = build_app_recording_url(
        "owner/device", "logger.example.com", "event/1&x=2", 1700000000000
    )
    assert encoded is not None
    parsed = urlsplit(encoded)
    assert parsed.scheme == "https"
    assert parsed.netloc == "app.videoloft.com"
    assert parsed.path == "/cameras/owner%2Fdevice"
    query = parse_qs(parsed.query)
    assert query == {
        "uidd": ["owner/device"],
        "eventId": ["event/1&x=2"],
        "logger": ["logger.example.com"],
        "startTime": ["1700000000000"],
    }


@pytest.mark.parametrize(
    ("uidd", "logger", "event_id", "start_time_ms"),
    [
        (None, "logger.example.com", "e1", 1700000000000),
        ("", "logger.example.com", "e1", 1700000000000),
        ("   ", "logger.example.com", "e1", 1700000000000),
        ("owner.device", None, "e1", 1700000000000),
        ("owner.device", "logger.example.com", "", 1700000000000),
        ("owner.device", "logger.example.com", None, 1700000000000),
        ("owner.device", "https://logger.example.com", "e1", 1700000000000),
        ("owner.device", "logger.example.com", "e1", None),
        ("owner.device", "logger.example.com", "e1", 0),
        ("owner.device", "logger.example.com", "e1", -1),
        ("owner.device", "logger.example.com", "e1", "1700000000000"),
        ("owner.device", "logger.example.com", "e1", True),
        ("owner.device", "logger.example.com", "e1", 1700000000000.5),
        ("owner\x00.device", "logger.example.com", "e1", 1700000000000),
        (123, "logger.example.com", "e1", 1700000000000),
    ],
)
def test_build_app_recording_url_rejects_invalid_values(
    uidd, logger, event_id, start_time_ms
) -> None:
    assert (
        build_app_recording_url(uidd, logger, event_id, start_time_ms) is None
    )


# ---------------------------------------------------------------------------
# Pure helpers: status extraction / LPR parsing
# ---------------------------------------------------------------------------


def test_extract_device_status_valid_and_copy() -> None:
    device = {"wowza": "edge.example.com", "liveStreamName": "stream-1"}
    payload = {"result": {"owner": {"devices": {"device": device}}}}
    result = extract_device_status(payload, "owner.device")
    assert result == device
    result["wowza"] = "mutated"
    assert device["wowza"] == "edge.example.com"


@pytest.mark.parametrize(
    ("payload", "uidd"),
    [
        (None, "owner.device"),
        ({}, "owner.device"),
        ({"result": None}, "owner.device"),
        ({"result": []}, "owner.device"),
        ({"result": {"owner": None}}, "owner.device"),
        ({"result": {"owner": {"devices": None}}}, "owner.device"),
        ({"result": {"owner": {"devices": {"device": None}}}}, "owner.device"),
        ({"result": {"owner": {"devices": {"device": []}}}}, "owner.device"),
        ({"result": {"owner": {"devices": {"device": {}}}}}, "owner"),
        ({"result": {"owner": {"devices": {"device": {}}}}}, "owner.device.extra"),
        ({"result": {"owner": {"devices": {"device": {}}}}}, ".."),
        ({"result": {"owner": {"devices": {"device": {}}}}}, ""),
        ({"result": {"owner": {"devices": {"device": {}}}}}, None),
    ],
)
def test_extract_device_status_malformed(payload, uidd) -> None:
    assert extract_device_status(payload, uidd) == {}


def test_parse_lpr_data_returns_first_identifying_entry() -> None:
    assert parse_lpr_data([]) is None
    assert parse_lpr_data(None) is None
    assert parse_lpr_data("bad") is None
    assert parse_lpr_data([{"make": ""}, "skip"]) is None

    items = [
        {"licencePlate": "", "make": "", "model": "", "colour": ""},
        {
            "licencePlate": "TEST-123",
            "make": "TestMake",
            "model": "TestModel",
            "colour": "Blue",
            "stillTimeMs": 1700000000000,
            "alertid": "alert-1",
            "direction": "Inbound",
        },
    ]
    assert parse_lpr_data(items) == {
        "license_plate": "test-123",
        "make": "testmake",
        "model": "testmodel",
        "color": "blue",
        "timestamp": 1700000000000,
        "alertid": "alert-1",
        "direction": "inbound",
    }


def test_parse_lpr_data_single_dict_defaults_direction(monkeypatch, caplog) -> None:
    caplog.set_level("DEBUG")
    result = parse_lpr_data({"licencePlate": " TEST-999 ", "colour": "Red"})
    assert result is not None
    assert result["license_plate"] == "test-999"
    assert result["color"] == "red"
    assert result["direction"] == "unknown"
    assert result["timestamp"] is None
    assert result["alertid"] is None
    assert caplog.text == ""


def test_parse_lpr_data_after_field_fallback() -> None:
    result = parse_lpr_data({"licensePlate": "TEST-777", "color": "Green"})
    assert result is not None
    assert result["license_plate"] == "test-777"
    assert result["color"] == "green"


# ---------------------------------------------------------------------------
# Authentication and token handling
# ---------------------------------------------------------------------------


async def test_authenticate_success_and_safe_logs(caplog) -> None:
    caplog.set_level("DEBUG")
    session = FakeSession(
        lambda method, url, kwargs: FakeResponse(json_data=_login_payload())
    )
    api, _ = _make_api(session)
    token = await api.authenticate()

    assert token == SYNTHETIC_TOKEN
    assert api.auth_token == SYNTHETIC_TOKEN
    assert api.web_login == SYNTHETIC_REFRESH
    assert api.region == SYNTHETIC_REGION
    assert api.token_expiry == 1000.0 + DEFAULT_TOKEN_EXPIRY
    call = session.calls[0]
    assert call["method"] == "POST"
    assert call["url"] == "https://auth1.manything.com/login"
    assert call["kwargs"]["json"] == {
        "email": SYNTHETIC_EMAIL,
        "password": SYNTHETIC_PASSWORD,
    }
    assert isinstance(call["kwargs"]["timeout"], aiohttp.ClientTimeout)
    assert "Authorization" not in call["kwargs"].get("headers", {})
    for secret in (SYNTHETIC_PASSWORD, SYNTHETIC_TOKEN, SYNTHETIC_EMAIL):
        assert secret not in caplog.text


async def test_authenticate_uses_authenticator_fallback() -> None:
    session = FakeSession(
        lambda method, url, kwargs: FakeResponse(
            json_data={
                "result": {
                    "authToken": SYNTHETIC_TOKEN,
                    "webLogin": SYNTHETIC_REFRESH,
                    "authenticator": "eu",
                }
            }
        )
    )
    api, _ = _make_api(session)
    assert await api.authenticate() == SYNTHETIC_TOKEN
    assert api.region == "eu"


async def test_authenticate_follows_regional_redirect() -> None:
    calls: list[str] = []

    def handler(method, url, kwargs):
        calls.append(url)
        if url == "https://auth1.manything.com/login":
            return FakeResponse(
                json_data={"location": "https://eu-auth-1.manything.com/"}
            )
        if url == "https://eu-auth-1.manything.com/login":
            return FakeResponse(json_data=_login_payload(region="eu"))
        return FakeResponse(status=404)

    session = FakeSession(handler)
    api, _ = _make_api(session)
    token = await api.authenticate()
    assert token == SYNTHETIC_TOKEN
    assert api.region == "eu"
    assert calls == [
        "https://auth1.manything.com/login",
        "https://eu-auth-1.manything.com/login",
    ]
    assert all(call["kwargs"]["json"]["password"] == SYNTHETIC_PASSWORD for call in session.calls)


async def test_authenticate_rejects_invalid_redirect_and_bounds_redirects() -> None:
    session = FakeSession(
        lambda method, url, kwargs: FakeResponse(
            json_data={"location": "javascript:alert(1)"}
        )
    )
    api, _ = _make_api(session)
    with pytest.raises(VideoloftApiAuthError):
        await api.authenticate()
    assert len(session.calls) == 1

    session = FakeSession(
        lambda method, url, kwargs: FakeResponse(
            json_data={"location": "https://eu-auth-1.manything.com"}
        )
    )
    api, _ = _make_api(session)
    with pytest.raises(VideoloftApiAuthError):
        await api.authenticate()
    assert len(session.calls) == api_module._MAX_AUTH_REDIRECTS + 1


async def test_authenticate_error_payload_is_safe(caplog) -> None:
    caplog.set_level("DEBUG")
    secret_body = f"password={SYNTHETIC_PASSWORD} token={SYNTHETIC_TOKEN}"
    session = FakeSession(
        lambda method, url, kwargs: FakeResponse(
            json_data={"error": secret_body}
        )
    )
    api, _ = _make_api(session)
    with pytest.raises(VideoloftApiAuthError) as exc_info:
        await api.authenticate()
    assert secret_body not in str(exc_info.value)
    assert SYNTHETIC_PASSWORD not in str(exc_info.value)
    assert SYNTHETIC_TOKEN not in str(exc_info.value)
    assert SYNTHETIC_PASSWORD not in caplog.text
    assert SYNTHETIC_TOKEN not in caplog.text
    assert len(session.calls) == 1


@pytest.mark.parametrize(
    "payload",
    [
        {"result": {}},
        {"result": {"authToken": SYNTHETIC_TOKEN, "region": SYNTHETIC_REGION}},
        {
            "result": {
                "authToken": SYNTHETIC_TOKEN,
                "webLogin": SYNTHETIC_REFRESH,
            }
        },
        {"result": {"webLogin": SYNTHETIC_REFRESH, "region": SYNTHETIC_REGION}},
        {"not_a_result": True},
    ],
)
async def test_authenticate_missing_fields_raises(payload) -> None:
    session = FakeSession(lambda method, url, kwargs: FakeResponse(json_data=payload))
    api, _ = _make_api(session)
    with pytest.raises(VideoloftApiAuthError):
        await api.authenticate()
    assert len(session.calls) == 1


async def test_authenticate_retries_transient_failures_then_succeeds() -> None:
    attempts = 0

    def handler(method, url, kwargs):
        nonlocal attempts
        attempts += 1
        if attempts < 3:
            raise aiohttp.ClientConnectionError("synthetic secret connection")
        return FakeResponse(json_data=_login_payload())

    session = FakeSession(handler)
    api, _ = _make_api(session)
    assert await api.authenticate() == SYNTHETIC_TOKEN
    assert attempts == 3


async def test_authenticate_bounded_retries_on_network_500_timeout_and_bad_json() -> None:
    for error in (
        aiohttp.ClientError("synthetic"),
        asyncio.TimeoutError(),
        FakeResponse(status=500),
        FakeResponse(status=429),
        FakeResponse(json_error=ValueError("not json")),
    ):

        def handler(method, url, kwargs, error=error):
            if isinstance(error, BaseException):
                raise error
            return error

        session = FakeSession(handler)
        api, _ = _make_api(session)
        with pytest.raises(VideoloftApiAuthError) as exc_info:
            await api.authenticate()
        assert len(session.calls) == 3
        assert SYNTHETIC_PASSWORD not in str(exc_info.value)
        assert SYNTHETIC_TOKEN not in str(exc_info.value)


async def test_authenticate_401_does_not_retry() -> None:
    session = FakeSession(lambda method, url, kwargs: FakeResponse(status=401))
    api, _ = _make_api(session)
    with pytest.raises(VideoloftApiAuthError):
        await api.authenticate()
    assert len(session.calls) == 1


async def test_refresh_token_flow_via_get_token() -> None:
    def handler(method, url, kwargs):
        if url == "https://auth1.manything.com/login":
            return FakeResponse(
                json_data=_login_payload(
                    token="OLD_TOKEN",
                    web_login={"refreshToken": "OLD_REFRESH"},
                )
            )
        if url == "https://test-region-auth-1.manything.com/login/refresh":
            assert kwargs["json"] == {"refreshToken": "OLD_REFRESH"}
            assert "Authorization" not in kwargs.get("headers", {})
            return FakeResponse(
                json_data={
                    "result": {
                        "authToken": "NEW_TOKEN",
                        "webLogin": {"refreshToken": "NEW_REFRESH"},
                    }
                }
            )
        return FakeResponse(status=404)

    session = FakeSession(handler)
    api, _ = _make_api(session)
    await api.authenticate()
    api.hass.loop.now = 1000.0 + DEFAULT_TOKEN_EXPIRY + 1

    token = await api.get_token()
    assert token == "NEW_TOKEN"
    assert api.auth_token == "NEW_TOKEN"
    assert api.web_login == {"refreshToken": "NEW_REFRESH"}
    assert api.token_expiry == api.hass.loop.now + DEFAULT_TOKEN_EXPIRY
    assert len(session.calls) == 2
    assert session.calls[1]["method"] == "POST"
    assert (
        session.calls[1]["url"]
        == "https://test-region-auth-1.manything.com/login/refresh"
    )


async def test_refresh_token_without_refresh_data_authenticates() -> None:
    session = FakeSession(
        lambda method, url, kwargs: FakeResponse(json_data=_login_payload())
    )
    api, _ = _make_api(session)
    await api.refresh_token()
    assert api.auth_token == SYNTHETIC_TOKEN
    assert session.calls[0]["url"] == "https://auth1.manything.com/login"


async def test_refresh_token_errors_are_safe_and_bounded(caplog) -> None:
    caplog.set_level("DEBUG")

    session = FakeSession(lambda method, url, kwargs: FakeResponse(status=401))
    api, _ = _make_api(session)
    _preauth(api, web_login={"refreshToken": "SECRET_REFRESH"})
    with pytest.raises(VideoloftApiAuthError) as exc_info:
        await api.refresh_token()
    assert "Token refresh failed" in str(exc_info.value)
    assert "SECRET_REFRESH" not in str(exc_info.value)
    assert SYNTHETIC_TOKEN not in str(exc_info.value)
    assert len(session.calls) == 1

    session = FakeSession(lambda method, url, kwargs: FakeResponse(status=500))
    api, _ = _make_api(session)
    _preauth(api, web_login={"refreshToken": "SECRET_REFRESH"})
    with pytest.raises(VideoloftApiAuthError):
        await api.refresh_token()
    assert len(session.calls) == 3

    session = FakeSession(
        lambda method, url, kwargs: FakeResponse(
            json_data={"result": {"authToken": "ONLY_TOKEN"}}
        )
    )
    api, _ = _make_api(session)
    _preauth(api, web_login={"refreshToken": "SECRET_REFRESH"})
    with pytest.raises(VideoloftApiAuthError):
        await api.refresh_token()
    assert "SECRET_REFRESH" not in caplog.text
    assert "ONLY_TOKEN" not in caplog.text


async def test_get_token_lock_serialises_concurrent_authentication() -> None:
    login_calls = 0

    async def handler(method, url, kwargs):
        nonlocal login_calls
        login_calls += 1
        await asyncio.sleep(0.01)
        return FakeResponse(json_data=_login_payload())

    session = FakeSession(handler)
    api, _ = _make_api(session)
    results = await asyncio.gather(*(api.get_token() for _ in range(10)))
    assert results == [SYNTHETIC_TOKEN] * 10
    assert login_calls == 1
    assert len(session.calls) == 1


async def test_get_token_refreshes_when_expired_only() -> None:
    refresh_calls = 0

    def handler(method, url, kwargs):
        nonlocal refresh_calls
        if "login/refresh" in url:
            refresh_calls += 1
            return FakeResponse(
                json_data={
                    "result": {
                        "authToken": f"NEW_{refresh_calls}",
                        "webLogin": SYNTHETIC_REFRESH,
                    }
                }
            )
        raise AssertionError("unexpected call")

    session = FakeSession(handler)
    api, _ = _make_api(session)
    _preauth(api, token="OLD", web_login=SYNTHETIC_REFRESH, expiry=999.0)
    assert api._now() == 1000.0
    assert await api.get_token() == "NEW_1"
    assert await api.get_token() == "NEW_1"
    assert refresh_calls == 1


async def test_request_retries_once_on_401_via_refresh() -> None:
    def handler(method, url, kwargs):
        headers = kwargs.get("headers", {})
        if url == "https://test-region-auth-1.manything.com/cameras":
            if headers.get("Authorization") == "ManythingToken OLD_TOKEN":
                return FakeResponse(status=401)
            if headers.get("Authorization") == "ManythingToken NEW_TOKEN":
                return FakeResponse(
                    json_data=[{"uid": "owner", "id": "device"}]
                )
        if url == "https://test-region-auth-1.manything.com/login/refresh":
            return FakeResponse(
                json_data={
                    "result": {
                        "authToken": "NEW_TOKEN",
                        "webLogin": {"refreshToken": "NEW_REFRESH"},
                    }
                }
            )
        raise AssertionError("unexpected request")

    session = FakeSession(handler)
    api, _ = _make_api(session)
    _preauth(api, token="OLD_TOKEN", web_login={"refreshToken": "OLD_REFRESH"})

    cameras = await api.get_cameras_info()
    assert cameras == [{"uid": "owner", "id": "device"}]
    assert [call["method"] for call in session.calls] == ["GET", "POST", "GET"]
    assert session.calls[1]["url"].endswith("/login/refresh")
    assert session.calls[1]["kwargs"]["json"] == {"refreshToken": "OLD_REFRESH"}
    assert _headers(session.calls[2])["Authorization"] == "ManythingToken NEW_TOKEN"


async def test_request_401_without_refresh_reauths_once() -> None:
    def handler(method, url, kwargs):
        headers = kwargs.get("headers", {})
        if url == "https://test-region-auth-1.manything.com/cameras":
            if headers.get("Authorization") == "ManythingToken OLD_TOKEN":
                return FakeResponse(status=401)
            if headers.get("Authorization") == f"ManythingToken {SYNTHETIC_TOKEN}":
                return FakeResponse(json_data=[])
        if url == "https://auth1.manything.com/login":
            return FakeResponse(json_data=_login_payload())
        raise AssertionError("unexpected request")

    session = FakeSession(handler)
    api, _ = _make_api(session)
    _preauth(api, token="OLD_TOKEN")

    assert await api.get_cameras_info() == []
    assert [call["method"] for call in session.calls] == ["GET", "POST", "GET"]
    assert session.calls[1]["url"] == "https://auth1.manything.com/login"


async def test_request_second_401_raises_auth_error_after_one_retry() -> None:
    def handler(method, url, kwargs):
        if url == "https://test-region-auth-1.manything.com/cameras":
            return FakeResponse(status=401)
        if url.endswith("/login/refresh"):
            return FakeResponse(
                json_data={
                    "result": {
                        "authToken": "NEW_TOKEN",
                        "webLogin": SYNTHETIC_REFRESH,
                    }
                }
            )
        raise AssertionError("unexpected request")

    session = FakeSession(handler)
    api, _ = _make_api(session)
    _preauth(api, token="OLD_TOKEN", web_login=SYNTHETIC_REFRESH)

    with pytest.raises(VideoloftApiAuthError):
        await api.get_cameras_info()
    get_calls = [
        call
        for call in session.calls
        if call["url"].endswith("/cameras")
    ]
    assert len(get_calls) == 2
    assert len(session.calls) == 3


async def test_concurrent_401_refreshes_once() -> None:
    refresh_calls = 0

    async def handler(method, url, kwargs):
        nonlocal refresh_calls
        headers = kwargs.get("headers", {})
        if url.endswith("/cameras/status"):
            if headers.get("Authorization") == "ManythingToken OLD_TOKEN":
                return FakeResponse(status=401)
            if headers.get("Authorization") == "ManythingToken NEW_TOKEN":
                await asyncio.sleep(0.005)
                return FakeResponse(json_data={"result": {}})
        if url.endswith("/login/refresh"):
            refresh_calls += 1
            await asyncio.sleep(0.01)
            return FakeResponse(
                json_data={
                    "result": {
                        "authToken": "NEW_TOKEN",
                        "webLogin": SYNTHETIC_REFRESH,
                    }
                }
            )
        raise AssertionError("unexpected request")

    session = FakeSession(handler)
    api, _ = _make_api(session)
    _preauth(api, token="OLD_TOKEN", web_login=SYNTHETIC_REFRESH)
    results = await asyncio.gather(
        api.get_camera_status("owner.device", "logger.example.com"),
        api.get_camera_status("owner.device", "logger.example.com"),
    )
    assert results == [{"result": {}}, {"result": {}}]
    assert refresh_calls == 1


# ---------------------------------------------------------------------------
# Request error/timeout behaviour
# ---------------------------------------------------------------------------


async def test_request_retries_transient_500_then_succeeds() -> None:
    attempts = 0

    def handler(method, url, kwargs):
        nonlocal attempts
        attempts += 1
        if attempts < 3:
            return FakeResponse(status=503)
        return FakeResponse(json_data={"ok": True})

    session = FakeSession(handler)
    api, _ = _make_api(session)
    _preauth(api)
    assert await api._request_json("get", "https://api.example.test/x") == {"ok": True}
    assert attempts == 3


async def test_request_errors_are_safe_and_include_status(caplog) -> None:
    caplog.set_level("DEBUG")
    for status in (400, 403, 404, 500):
        session = FakeSession(
            lambda method, url, kwargs, status=status: FakeResponse(status=status)
        )
        api, _ = _make_api(session)
        _preauth(api)
        with pytest.raises(VideoloftApiClientError) as exc_info:
            await api._request_json(
                "get",
                "https://logger.example.com/getthumb/1.2/0/SECRET_PATH_TOKEN",
            )
        assert "SECRET_PATH_TOKEN" not in str(exc_info.value)
        assert SYNTHETIC_TOKEN not in str(exc_info.value)
        assert "getthumb" not in str(exc_info.value)
        expected_calls = 3 if status == 500 else 1
        assert len(session.calls) == expected_calls
        if status == 500:
            assert f"HTTP {status}" in str(exc_info.value)
        assert "SECRET_PATH_TOKEN" not in caplog.text
        assert SYNTHETIC_TOKEN not in caplog.text


async def test_request_network_timeout_and_invalid_json_errors() -> None:
    for error in (
        aiohttp.ClientError("synthetic"),
        asyncio.TimeoutError(),
        OSError("synthetic"),
    ):
        calls = 0

        def handler(method, url, kwargs, error=error):
            nonlocal calls
            calls += 1
            raise error

        session = FakeSession(handler)
        api, _ = _make_api(session)
        _preauth(api)
        with pytest.raises(VideoloftApiClientError):
            await api._request_json("get", "https://api.example.test/x")
        assert calls == 3

    session = FakeSession(
        lambda method, url, kwargs: FakeResponse(
            json_error=ValueError("not json")
        )
    )
    api, _ = _make_api(session)
    _preauth(api)
    with pytest.raises(VideoloftApiClientError):
        await api._request_json("get", "https://api.example.test/x")
    assert len(session.calls) == 1


async def test_request_sets_explicit_timeout_and_auth_header() -> None:
    session = FakeSession(lambda method, url, kwargs: FakeResponse(json_data={}))
    api, _ = _make_api(session)
    _preauth(api)
    await api._request_json("get", "https://api.example.test/x")
    call = session.calls[0]
    timeout = call["kwargs"]["timeout"]
    assert isinstance(timeout, aiohttp.ClientTimeout)
    assert timeout.total is not None and timeout.total > 0
    assert call["kwargs"]["headers"] == {
        "Authorization": f"ManythingToken {SYNTHETIC_TOKEN}"
    }


async def test_retry_delay_uses_backoff(monkeypatch) -> None:
    delays: list[float] = []

    async def fake_sleep(delay: float) -> None:
        delays.append(delay)

    monkeypatch.setattr(api_module.asyncio, "sleep", fake_sleep)
    session = FakeSession(lambda method, url, kwargs: FakeResponse(status=502))
    api, _ = _make_api(session)
    api._retry_delay = 0.5
    _preauth(api)
    with pytest.raises(VideoloftApiClientError):
        await api._request_json("get", "https://api.example.test/x")
    assert delays == [0.5, 1.0]


# ---------------------------------------------------------------------------
# Device/camera methods
# ---------------------------------------------------------------------------


async def test_get_device_info_success_and_no_region() -> None:
    payload = {
        "result": {
            "owner": {
                "devices": {
                    "device": {"logger": "logger.example.com"}
                }
            }
        }
    }
    session = FakeSession(lambda method, url, kwargs: FakeResponse(json_data=payload))
    api, _ = _make_api(session)
    _preauth(api)

    assert await api.get_device_info() == payload
    assert api.device_info == payload
    call = session.calls[0]
    assert call["method"] == "GET"
    assert (
        call["url"]
        == "https://test-region-auth-1.manything.com/devices/viewerInfo"
    )
    assert isinstance(call["kwargs"]["timeout"], aiohttp.ClientTimeout)

    api2, session2 = _make_api(session=FakeSession())
    assert await api2.get_device_info() is None
    assert session2.calls == []


async def test_get_cameras_info_caches_and_force_refreshes() -> None:
    response_number = 0

    def handler(method, url, kwargs):
        nonlocal response_number
        response_number += 1
        if response_number == 1:
            return FakeResponse(
                json_data=[
                    {
                        "uid": "owner",
                        "id": "cam1",
                        "phonename": "Synthetic Camera 1",
                        "logger": "logger1.example.com",
                    },
                    {"uid": "owner", "id": "cam2", "phonename": "Synthetic Camera 2"},
                ]
            )
        return FakeResponse(
            json_data=[{"uid": "owner", "id": "cam3", "phonename": "Synthetic Camera 3"}]
        )

    session = FakeSession(handler)
    api, _ = _make_api(session)
    _preauth(api)

    cameras = await api.get_cameras_info()
    assert len(cameras) == 2
    assert cameras[0]["id"] == "cam1"
    assert api.cameras_by_uidd["owner.cam1"]["phonename"] == "Synthetic Camera 1"
    assert api.cameras_by_uidd["owner.cam2"]["phonename"] == "Synthetic Camera 2"
    assert len(session.calls) == 1
    assert (
        session.calls[0]["url"]
        == "https://test-region-auth-1.manything.com/cameras"
    )

    cameras.append({"uid": "owner", "id": "extra"})
    cached = await api.get_cameras_info()
    assert len(cached) == 2
    assert [cam["id"] for cam in cached] == ["cam1", "cam2"]
    assert len(session.calls) == 1

    refreshed = await api.get_cameras_info(force_refresh=True)
    assert [cam["id"] for cam in refreshed] == ["cam3"]
    assert api.cameras_by_uidd == {
        "owner.cam3": {
            "uid": "owner",
            "id": "cam3",
            "phonename": "Synthetic Camera 3",
        }
    }
    assert len(session.calls) == 2


async def test_get_cameras_info_no_region_and_invalid_payload() -> None:
    api, session = _make_api(session=FakeSession())
    assert await api.get_cameras_info() == []
    assert session.calls == []

    session = FakeSession(lambda method, url, kwargs: FakeResponse(json_data={"bad": True}))
    api, _ = _make_api(session)
    _preauth(api)
    with pytest.raises(VideoloftApiClientError):
        await api.get_cameras_info()


async def test_get_logger_server_from_cached_cameras_without_extra_calls(caplog) -> None:
    caplog.set_level("DEBUG")
    session = FakeSession(
        lambda method, url, kwargs: FakeResponse(
            json_data=[
                {
                    "uid": "owner",
                    "id": "cam1",
                    "logger": "logger1.example.com",
                }
            ]
        )
    )
    api, _ = _make_api(session)
    _preauth(api)
    await api.get_cameras_info()
    assert len(session.calls) == 1

    assert await api.get_logger_server("owner.cam1") == "logger1.example.com"
    assert len(session.calls) == 1
    assert "logger1.example.com" not in caplog.text


async def test_get_logger_server_from_device_info_and_missing() -> None:
    payload = {
        "result": {
            "owner": {
                "devices": {
                    "cam2": {"logger": "logger2.example.com"},
                    "cam3": {},
                }
            }
        }
    }
    session = FakeSession(lambda method, url, kwargs: FakeResponse(json_data=payload))
    api, _ = _make_api(session)
    _preauth(api)

    assert await api.get_logger_server("owner.cam2") == "logger2.example.com"
    assert len(session.calls) == 1
    assert session.calls[0]["url"].endswith("/devices/viewerInfo")
    assert await api.get_logger_server("owner.cam2") == "logger2.example.com"
    assert len(session.calls) == 1
    assert await api.get_logger_server("owner.cam3") is None
    assert await api.get_logger_server("owner.missing") is None
    assert await api.get_logger_server("malformed") is None
    assert await api.get_logger_server(None) is None
    assert len(session.calls) == 1


async def test_get_logger_server_uses_prepopulated_cache_and_swallows_errors() -> None:
    session = FakeSession()
    api, _ = _make_api(session)
    _preauth(api)
    api._cameras_cache["owner.cam1"] = {"logger": "cached.example.com"}
    assert await api.get_logger_server("owner.cam1") == "cached.example.com"
    assert session.calls == []

    def failing(method, url, kwargs):
        raise aiohttp.ClientError("synthetic")

    session = FakeSession(failing)
    api, _ = _make_api(session)
    _preauth(api)
    assert await api.get_logger_server("owner.cam1") is None
    assert len(session.calls) == 3


async def test_get_camera_status_and_send_live_command() -> None:
    status_payload = {"result": {"owner": {"devices": {"cam1": {"lastthumb": 1}}}}}
    session = FakeSession(
        lambda method, url, kwargs: FakeResponse(json_data=status_payload)
    )
    api, _ = _make_api(session)
    _preauth(api)

    assert (
        await api.get_camera_status("owner.cam1", "logger.example.com")
        == status_payload
    )
    status_call = session.calls[0]
    assert status_call["method"] == "GET"
    assert status_call["url"] == "https://logger.example.com/cameras/status"
    assert _params(status_call) == {"uidd": "owner.cam1"}
    assert status_call["kwargs"]["timeout"].total == LIVE_STATUS_TIMEOUT

    session = FakeSession(lambda method, url, kwargs: FakeResponse(status=204))
    api, _ = _make_api(session)
    _preauth(api)
    assert await api.send_live_command("owner.cam1", "logger.example.com") is None
    live_call = session.calls[0]
    assert live_call["method"] == "GET"
    assert live_call["url"] == "https://logger.example.com/sendcameratask"
    assert _params(live_call) == {"uid": "owner.cam1", "action": "livecommand"}
    assert isinstance(live_call["kwargs"]["timeout"], aiohttp.ClientTimeout)


# ---------------------------------------------------------------------------
# Binary downloads
# ---------------------------------------------------------------------------


async def test_get_camera_thumbnail_success_and_no_secret_logs(caplog) -> None:
    caplog.set_level("DEBUG")
    last_thumb = 1700000000000

    def handler(method, url, kwargs):
        if url == "https://logger.example.com/cameras/status":
            return FakeResponse(
                json_data={
                    "result": {
                        "owner": {
                            "devices": {"cam1": {"lastthumb": last_thumb}}
                        }
                    }
                }
            )
        if url == (
            f"https://logger.example.com/getthumb/owner.cam1/"
            f"{last_thumb}/{SYNTHETIC_TOKEN}"
        ):
            return FakeResponse(body=b"\x89PNG\r\nSYNTHETIC")
        raise AssertionError("unexpected request")

    session = FakeSession(handler)
    api, _ = _make_api(session)
    _preauth(api)

    result = await api.get_camera_thumbnail("owner.cam1", "logger.example.com")
    assert result == b"\x89PNG\r\nSYNTHETIC"
    assert len(session.calls) == 2
    thumb_call = session.calls[1]
    assert _headers(thumb_call)["Authorization"] == (
        f"ManythingToken {SYNTHETIC_TOKEN}"
    )
    assert isinstance(thumb_call["kwargs"]["timeout"], aiohttp.ClientTimeout)
    assert caplog.text == ""
    assert SYNTHETIC_TOKEN not in caplog.text
    assert "getthumb" not in caplog.text


async def test_get_camera_thumbnail_missing_lastthumb_uses_zero() -> None:
    urls: list[str] = []

    def handler(method, url, kwargs):
        urls.append(url)
        if url.endswith("/cameras/status"):
            return FakeResponse(json_data={"result": {}})
        if url == (
            f"https://logger.example.com/getthumb/owner.cam1/0/{SYNTHETIC_TOKEN}"
        ):
            return FakeResponse(body=b"IMG")
        return FakeResponse(status=404)

    session = FakeSession(handler)
    api, _ = _make_api(session)
    _preauth(api)
    assert (
        await api.get_camera_thumbnail("owner.cam1", "logger.example.com") == b"IMG"
    )


async def test_thumbnail_401_refreshes_token_and_rebuilds_url(caplog) -> None:
    caplog.set_level("DEBUG")
    last_thumb = 1700000000000

    def handler(method, url, kwargs):
        headers = kwargs.get("headers", {})
        if url.endswith("/cameras/status"):
            return FakeResponse(
                json_data={
                    "result": {
                        "owner": {"devices": {"cam1": {"lastthumb": last_thumb}}}
                    }
                }
            )
        if url.endswith("/login/refresh"):
            return FakeResponse(
                json_data={
                    "result": {
                        "authToken": "NEW_TOKEN",
                        "webLogin": {"refreshToken": "NEW_REFRESH"},
                    }
                }
            )
        if url.endswith(f"/{last_thumb}/OLD_TOKEN"):
            assert headers["Authorization"] == "ManythingToken OLD_TOKEN"
            return FakeResponse(status=401)
        if url.endswith(f"/{last_thumb}/NEW_TOKEN"):
            assert headers["Authorization"] == "ManythingToken NEW_TOKEN"
            return FakeResponse(body=b"NEWIMG")
        raise AssertionError("unexpected request")

    session = FakeSession(handler)
    api, _ = _make_api(session)
    _preauth(api, token="OLD_TOKEN", web_login={"refreshToken": "OLD_REFRESH"})

    result = await api.get_camera_thumbnail("owner.cam1", "logger.example.com")
    assert result == b"NEWIMG"
    assert [call["method"] for call in session.calls] == ["GET", "GET", "POST", "GET"]
    assert session.calls[2]["url"].endswith("/login/refresh")
    assert SYNTHETIC_PASSWORD not in caplog.text
    assert "OLD_TOKEN" not in caplog.text
    assert "NEW_TOKEN" not in caplog.text
    assert "getthumb" not in caplog.text


async def test_binary_download_failures_return_none() -> None:
    failures = [
        lambda method, url, kwargs: FakeResponse(status=404),
        lambda method, url, kwargs: FakeResponse(status=500),
        lambda method, url, kwargs: (_ for _ in ()).throw(
            aiohttp.ClientError("synthetic")
        ),
        lambda method, url, kwargs: (_ for _ in ()).throw(asyncio.TimeoutError()),
        lambda method, url, kwargs: FakeResponse(
            body=b"", read_error=aiohttp.ClientPayloadError("synthetic")
        ),
    ]
    for failing in failures:
        session = FakeSession(failing)
        api, _ = _make_api(session)
        _preauth(api)
        assert (
            await api.download_event_thumbnail(
                "logger.example.com", "owner.cam1", "event-1"
            )
            is None
        )
        expected_calls = 3 if failing in (failures[1], failures[2], failures[3], failures[4]) else 1
        assert len(session.calls) == expected_calls


async def test_get_camera_thumbnail_status_errors_return_none() -> None:
    session = FakeSession(lambda method, url, kwargs: FakeResponse(status=404))
    api, _ = _make_api(session)
    _preauth(api)
    assert (
        await api.get_camera_thumbnail("owner.cam1", "logger.example.com") is None
    )
    assert len(session.calls) == 1

    def failing(method, url, kwargs):
        raise aiohttp.ClientError("synthetic")

    session = FakeSession(failing)
    api, _ = _make_api(session)
    _preauth(api)
    assert (
        await api.get_camera_thumbnail("owner.cam1", "logger.example.com") is None
    )
    assert len(session.calls) == 3


async def test_thumbnail_auth_failure_never_raises() -> None:
    def handler(method, url, kwargs):
        if url.endswith("/cameras/status"):
            return FakeResponse(json_data={"result": {}})
        if url.endswith("/getthumb/owner.cam1/0/OLD_TOKEN"):
            return FakeResponse(status=401)
        if url.endswith("/login/refresh"):
            return FakeResponse(status=401)
        if url == "https://auth1.manything.com/login":
            return FakeResponse(json_data={"error": "bad"})
        raise AssertionError("unexpected")

    session = FakeSession(handler)
    api, _ = _make_api(session)
    _preauth(api, token="OLD_TOKEN", web_login=SYNTHETIC_REFRESH)
    assert (
        await api.get_camera_thumbnail("owner.cam1", "logger.example.com") is None
    )


async def test_download_event_thumbnail_success_and_auth_header() -> None:
    session = FakeSession(
        lambda method, url, kwargs: FakeResponse(body=b"EVENTIMG")
    )
    api, _ = _make_api(session)
    _preauth(api)
    result = await api.download_event_thumbnail(
        "logger.example.com", "owner.cam1", "event-1"
    )
    assert result == b"EVENTIMG"
    call = session.calls[0]
    assert call["url"] == (
        f"https://logger.example.com/alertthumb/owner.cam1/event-1/"
        f"{SYNTHETIC_TOKEN}"
    )
    assert _headers(call)["Authorization"] == (
        f"ManythingToken {SYNTHETIC_TOKEN}"
    )
    assert isinstance(call["kwargs"]["timeout"], aiohttp.ClientTimeout)


async def test_get_lpr_event_thumbnail_success_and_failure() -> None:
    def handler(method, url, kwargs):
        if url == (
            "https://test-region-video.manything.com/images/lpr/"
            "owner/cam1/1700000000000/vehicle-1"
        ):
            return FakeResponse(body=b"LPRIMG")
        raise AssertionError("unexpected")

    session = FakeSession(handler)
    api, _ = _make_api(session)
    _preauth(api)
    result = await api.get_lpr_event_thumbnail(
        "owner", "cam1", "1700000000000", "vehicle-1"
    )
    assert result == b"LPRIMG"
    call = session.calls[0]
    assert _headers(call)["Authorization"] == (
        f"ManythingToken {SYNTHETIC_TOKEN}"
    )
    assert isinstance(call["kwargs"]["timeout"], aiohttp.ClientTimeout)

    api2, session2 = _make_api(session=FakeSession())
    assert (
        await api2.get_lpr_event_thumbnail(
            "owner", "cam1", "1700000000000", "vehicle-1"
        )
        is None
    )
    assert session2.calls == []

    session3 = FakeSession(lambda method, url, kwargs: FakeResponse(status=404))
    api3, _ = _make_api(session3)
    _preauth(api3)
    assert (
        await api3.get_lpr_event_thumbnail(
            "owner", "cam1", "1700000000000", "vehicle-1"
        )
        is None
    )
    assert len(session3.calls) == 1


# ---------------------------------------------------------------------------
# Event/analytics methods
# ---------------------------------------------------------------------------


async def test_get_last_events_parses_legacy_shapes() -> None:
    events = [{"alert": "a"}, {"id": "b"}]
    session = FakeSession(
        lambda method, url, kwargs: FakeResponse(
            json_data={"result": {"owner": {"events": events}}}
        )
    )
    api, _ = _make_api(session)
    _preauth(api)
    assert await api.get_last_events(num_events=5) == events
    call = session.calls[0]
    assert call["method"] == "GET"
    assert call["url"] == "https://test-region-auth-1.manything.com/events/latest"
    assert _params(call) == {"limit": 5}
    assert isinstance(call["kwargs"]["timeout"], aiohttp.ClientTimeout)

    direct = FakeSession(
        lambda method, url, kwargs: FakeResponse(
            json_data={"result": {"events": [{"alert": "direct"}, "skip"]}}
        )
    )
    api, _ = _make_api(direct)
    _preauth(api)
    assert await api.get_last_events() == [{"alert": "direct"}]

    malformed = FakeSession(
        lambda method, url, kwargs: FakeResponse(json_data={"result": "bad"})
    )
    api, _ = _make_api(malformed)
    _preauth(api)
    assert await api.get_last_events() == []

    api2, session2 = _make_api(session=FakeSession())
    assert await api2.get_last_events() == []
    assert session2.calls == []


async def test_get_last_events_errors_raise_safely(caplog) -> None:
    caplog.set_level("DEBUG")
    session = FakeSession(lambda method, url, kwargs: FakeResponse(status=404))
    api, _ = _make_api(session)
    _preauth(api)
    with pytest.raises(VideoloftApiClientError) as exc_info:
        await api.get_last_events()
    assert SYNTHETIC_TOKEN not in str(exc_info.value)
    assert "events/latest" not in str(exc_info.value)
    assert len(session.calls) == 1


async def test_get_recent_events_and_paginated() -> None:
    events_by_start = {
        0: [{"id": "e1"}],
        1800000: [{"id": "e2"}, "skip"],
        3600000: [{"id": "e3"}],
    }

    def handler(method, url, kwargs):
        params = kwargs["params"]
        if url == "https://logger.example.com/events":
            return FakeResponse(json_data=events_by_start[params["startt"]])
        raise AssertionError("unexpected")

    session = FakeSession(handler)
    api, _ = _make_api(session)
    _preauth(api)
    events = await api.get_recent_events_paginated(
        "logger.example.com", "owner.cam1", 0, 90 * 60 * 1000
    )
    assert events == [{"id": "e1"}, {"id": "e2"}, {"id": "e3"}]
    assert len(session.calls) == 3
    assert [_params(call) for call in session.calls] == [
        {"uidd": "owner.cam1", "startt": 0, "endt": 1800000},
        {"uidd": "owner.cam1", "startt": 1800000, "endt": 3600000},
        {"uidd": "owner.cam1", "startt": 3600000, "endt": 5400000},
    ]
    assert all(
        call["kwargs"]["headers"]["Authorization"]
        == f"ManythingToken {SYNTHETIC_TOKEN}"
        for call in session.calls
    )


async def test_get_recent_events_single_and_empty_range() -> None:
    session = FakeSession(
        lambda method, url, kwargs: FakeResponse(
            json_data=[{"id": "e1"}, "skip"]
        )
    )
    api, _ = _make_api(session)
    _preauth(api)
    assert (
        await api.get_recent_events(
            "logger.example.com", "owner.cam1", 10, 20
        )
        == [{"id": "e1"}]
    )
    call = session.calls[0]
    assert call["url"] == "https://logger.example.com/events"
    assert _params(call) == {"uidd": "owner.cam1", "startt": 10, "endt": 20}
    assert isinstance(call["kwargs"]["timeout"], aiohttp.ClientTimeout)

    session2 = FakeSession()
    api2, _ = _make_api(session2)
    _preauth(api2)
    assert (
        await api2.get_recent_events_paginated(
            "logger.example.com", "owner.cam1", 100, 100
        )
        == []
    )
    assert (
        await api2.get_recent_events_paginated(
            "logger.example.com", "owner.cam1", 200, 100
        )
        == []
    )
    assert session2.calls == []


async def test_get_recent_events_malformed_or_error() -> None:
    session = FakeSession(
        lambda method, url, kwargs: FakeResponse(json_data={"not": "a list"})
    )
    api, _ = _make_api(session)
    _preauth(api)
    assert (
        await api.get_recent_events(
            "logger.example.com", "owner.cam1", 10, 20
        )
        == []
    )

    session = FakeSession(lambda method, url, kwargs: FakeResponse(status=404))
    api, _ = _make_api(session)
    _preauth(api)
    with pytest.raises(VideoloftApiClientError):
        await api.get_recent_events_paginated(
            "logger.example.com", "owner.cam1", 0, 1800000 * 2
        )
    assert len(session.calls) == 1


async def test_get_event_vehicle_analytics() -> None:
    analytics = [{"licencePlate": "SYNTHETIC-PLATE", "make": "Test"}]
    session = FakeSession(
        lambda method, url, kwargs: FakeResponse(
            json_data={"result": {"analytics": analytics}}
        )
    )
    api, _ = _make_api(session)
    _preauth(api)
    result = await api.get_event_vehicle_analytics(
        "logger.example.com", "owner.cam1", "event-1"
    )
    assert result == analytics
    call = session.calls[0]
    parsed = urlsplit(call["url"])
    assert parsed.scheme == "https"
    assert parsed.netloc == "logger.example.com"
    assert parsed.path == "/events/owner/cam1/event-1/analytics/vehicles"
    assert "t" in parse_qs(parsed.query)
    assert isinstance(call["kwargs"]["timeout"], aiohttp.ClientTimeout)

    for bad_uidd in ("malformed", "a.b.c", ""):
        session = FakeSession()
        api, _ = _make_api(session)
        _preauth(api)
        assert (
            await api.get_event_vehicle_analytics(
                "logger.example.com", bad_uidd, "event-1"
            )
            is None
        )
        assert session.calls == []


async def test_get_event_vehicle_analytics_failure_and_shapes() -> None:
    session = FakeSession(lambda method, url, kwargs: FakeResponse(status=404))
    api, _ = _make_api(session)
    _preauth(api)
    assert (
        await api.get_event_vehicle_analytics(
            "logger.example.com", "owner.cam1", "event-1"
        )
        is None
    )
    assert len(session.calls) == 1

    for payload, expected in (
        ({}, []),
        ({"result": {}}, []),
        ({"result": {"analytics": []}}, []),
        ({"result": {"analytics": [{"make": "Test"}, "skip"]}}, [{"make": "Test"}]),
        ({"result": {"analytics": "bad"}}, None),
        ({"result": "bad"}, None),
        ([], None),
    ):
        session = FakeSession(
            lambda method, url, kwargs, payload=payload: FakeResponse(
                json_data=payload
            )
        )
        api, _ = _make_api(session)
        _preauth(api)
        assert (
            await api.get_event_vehicle_analytics(
                "logger.example.com", "owner.cam1", "event-1"
            )
            == expected
        )


async def test_get_vehicle_detections() -> None:
    detections = [{"vehicleId": "v1", "licencePlate": "SYNTHETIC-PLATE"}]

    def handler(method, url, kwargs):
        return FakeResponse(json_data=detections)

    session = FakeSession(handler)
    api, _ = _make_api(session)
    _preauth(api)
    result = await api.get_vehicle_detections(
        ["owner.cam1", "owner.cam2"], 1700000000000, limit=7
    )
    assert result == detections
    call = session.calls[0]
    assert call["method"] == "POST"
    assert call["url"] == "https://test-region-analytics.manything.com/vehicles"
    assert call["kwargs"]["json"] == {
        "uidds": ["owner.cam1", "owner.cam2"],
        "startTime": 1700000000000,
        "ascendingOrder": False,
        "searchWithCount": False,
        "limit": 7,
    }
    assert _headers(call)["Authorization"] == (
        f"ManythingToken {SYNTHETIC_TOKEN}"
    )
    assert isinstance(call["kwargs"]["timeout"], aiohttp.ClientTimeout)

    session2 = FakeSession()
    api2, _ = _make_api(session2)
    assert (
        await api2.get_vehicle_detections(["owner.cam1"], 1700000000000) == []
    )
    assert session2.calls == []


async def test_get_vehicle_detections_errors_and_malformed() -> None:
    session = FakeSession(
        lambda method, url, kwargs: FakeResponse(json_data=[{"id": "v1"}, "skip"])
    )
    api, _ = _make_api(session)
    _preauth(api)
    assert await api.get_vehicle_detections(["owner.cam1"], 1) == [{"id": "v1"}]

    session = FakeSession(
        lambda method, url, kwargs: FakeResponse(json_data={"unexpected": True})
    )
    api, _ = _make_api(session)
    _preauth(api)
    assert await api.get_vehicle_detections(["owner.cam1"], 1) == []

    session = FakeSession(lambda method, url, kwargs: FakeResponse(status=404))
    api, _ = _make_api(session)
    _preauth(api)
    with pytest.raises(VideoloftApiClientError):
        await api.get_vehicle_detections(["owner.cam1"], 1)


# ---------------------------------------------------------------------------
# Session lifecycle / shared Home Assistant session
# ---------------------------------------------------------------------------


async def test_close_clears_state_without_closing_injected_session() -> None:
    session = FakeSession(lambda method, url, kwargs: FakeResponse(json_data={}))
    api, _ = _make_api(session)
    _preauth(api)
    api.device_info = {"result": {}}
    api._cameras_cache["owner.cam1"] = {"uid": "owner", "id": "cam1"}
    api._cameras_list = [{"uid": "owner", "id": "cam1"}]

    await api.close()
    assert session.closed is False
    assert api.auth_token is None
    assert api.device_info is None
    assert api.cameras_by_uidd == {}
    assert api._cameras_list is None


async def test_uses_shared_home_assistant_session(hass) -> None:
    from homeassistant.helpers.aiohttp_client import async_get_clientsession

    api = VideoloftAPI(SYNTHETIC_EMAIL, SYNTHETIC_PASSWORD, hass)
    session = api._get_session()
    assert session is async_get_clientsession(hass)
    await api.close()
    assert session.closed is False


def test_exception_hierarchy() -> None:
    assert issubclass(VideoloftApiAuthError, VideoloftApiClientError)
    assert issubclass(VideoloftApiClientError, Exception)


def test_build_event_clip_url_contract_and_validation():
    from custom_components.videoloft.api import build_event_clip_url

    url = build_event_clip_url(
        "useast1-logger-1.manything.com",
        "1306457.80",
        "1306457.80_9354-nr",
        1798494872000,
        1798494887000,
        "tok",
    )
    assert url == (
        "https://useast1-video.manything.com/video/mp4/1306457/80/"
        "1798494871/1798494887/1306457.80_9354-nr"
        "?frag=true"
    )
    assert build_event_clip_url(None, "1.2", "s", 1000, 2000, "t") is None
    assert build_event_clip_url("h", "bad", "s", 1000, 2000, "t") is None
    assert build_event_clip_url("h", "1.2", "", 1000, 2000, "t") is None
    assert build_event_clip_url("h", "1.2", "s", 2000, 2000, "t") is None
    assert build_event_clip_url("h", "1.2", "s", 1000, 2000, None) is None

def test_event_clip_metadata_file_path_is_camera_scoped():
    from custom_components.videoloft.api import event_clip_file_url
    url = "https://useast1-video.manything.com/video/mp4/1/2/1700000000/1700000010/stream?frag=true"
    path = "/videos/1/2/01234567-89ab-cdef-0123-456789abcdef/1700000000/1700000010/abcdef.mp4"
    assert event_clip_file_url(url, path, "1.2", "token") == (
        "https://useast1-video.manything.com" + path + "/token.mp4"
    )
    for invalid in (
        path.replace("/1/2/", "/1/3/"), path.replace("/1/2/", "/1/../"),
        "https://evil.invalid" + path, "//evil.invalid" + path,
        path + "?secret=1", path.replace("abcdef.mp4", "%2e%2e.mp4"),
        path.replace("1700000010", "1699999999"),
    ):
        assert event_clip_file_url(url, invalid, "1.2", "token") is None


async def test_dashboard_people_and_vehicle_count_contracts():
    responses = [
        FakeResponse(json_data=[{"uid": 1, "deviceid": 2, "in": 3, "out": 2}]),
        FakeResponse(json_data={"count": 0}),
        FakeResponse(json_data={"count": None}),
    ]
    session = FakeSession(lambda method, url, kwargs: responses.pop(0))
    api, _ = _make_api(session)
    _preauth(api)
    assert await api.get_people_counts(["1.2"], 1700000000000, 1700086400000, "Europe/London") == [
        {"uid": 1, "deviceid": 2, "in": 3, "out": 2},
    ]
    people = session.calls[0]
    assert people["method"] == "POST"
    assert people["url"] == "https://test-region-analytics.manything.com/people"
    assert people["kwargs"]["json"] == {
        "uidds": ["1.2"], "startTime": 1700000000000, "endTime": 1700086400000,
        "interval": "date", "timeZone": "Europe/London",
    }
    assert _headers(people)["Authorization"] == f"ManythingToken {SYNTHETIC_TOKEN}"
    assert await api.get_vehicle_count(["1.2"], 1700000000000) == 0
    vehicles = session.calls[1]
    assert vehicles["method"] == "POST"
    assert vehicles["url"] == "https://test-region-analytics.manything.com/vehicles/count"
    assert vehicles["kwargs"]["json"] == {"uidds": ["1.2"], "startTime": 1700000000000}
    with pytest.raises(VideoloftApiClientError):
        await api.get_vehicle_count(["1.2"], 1700000000000)


async def test_dashboard_strict_label_counts_distinguish_empty_and_failure():
    responses = [
        FakeResponse(json_data={"result": []}),
        FakeResponse(json_data={"result": None}),
        FakeResponse(status=404),
    ]
    session = FakeSession(lambda method, url, kwargs: responses.pop(0))
    api, _ = _make_api(session)
    _preauth(api)
    assert await api.get_event_label_counts("logger.example.com", ["1.2"], 1700000000000, strict=True) == []
    with pytest.raises(VideoloftApiClientError):
        await api.get_event_label_counts("logger.example.com", ["1.2"], 1700000000000, strict=True)
    with pytest.raises(VideoloftApiClientError):
        await api.get_event_label_counts("logger.example.com", ["1.2"], 1700000000000, strict=True)


async def test_smart_motion_track_source_is_scoped_and_minimised():
    response = [{
        "groupId": "synthetic-group", "tracks": [{
            "userId": 1, "deviceId": 2, "eventId": 3, "label": "vehicle",
            "startTime": 1700000000, "endTime": 1700000004,
            "allCoords": {"private": "do not expose"}, "heroThumbId": "private-id",
        }],
    }]
    session = FakeSession(lambda *_: FakeResponse(json_data=response))
    api, _ = _make_api(session)
    _preauth(api)
    result = await api.get_smart_motion_tracks("1.2", 1700000000000, 1700086400000, ["vehicle"])
    assert result == [{
        "group_id": "synthetic-group", "oldest_start_ms": 1700000000000, "tracks": [{
            "event_id": "3", "label": "vehicle",
            "start_ms": 1700000000000, "end_ms": 1700000004000,
        }],
    }]
    call = session.calls[0]
    assert call["method"] == "POST"
    assert call["url"] == "https://test-region-analytics.manything.com/analytics/standard/1/2/tracks"
    assert call["kwargs"]["json"] == {
        "startTime": 1700000000000, "endTime": 1700086400000, "labels": ["vehicle"],
    }
    assert _headers(call)["Authorization"] == f"ManythingToken {SYNTHETIC_TOKEN}"
    response[0]["tracks"][0]["deviceId"] = 9
    with pytest.raises(VideoloftApiClientError):
        await api.get_smart_motion_tracks("1.2", 1700000000000, 1700086400000, [])
    assert "private-id" not in str(result)


async def test_camera_site_names_verified_contract_and_cache():
    data = [
        {"uid": 1, "siteName": "Same Name", "cloudIds": ["adapter-a", "adapter-b"]},
        {"uid": 2, "siteName": "Same Name", "cloudIds": ["adapter-c"]},
        {"uid": 3, "siteName": "Conflicting Name A", "cloudIds": ["adapter-d"]},
        {"uid": 3, "siteName": "Conflicting Name B", "cloudIds": ["adapter-e"]},
    ]
    session = FakeSession(lambda *_: FakeResponse(json_data=data))
    api, _ = _make_api(session)
    _preauth(api)
    expected = {
        ("1", "adapter-a"): ("1", "Same Name"),
        ("1", "adapter-b"): ("1", "Same Name"),
        ("2", "adapter-c"): ("2", "Same Name"),
    }
    assert await api.get_camera_site_names() == expected
    assert await api.get_camera_site_names() == expected
    assert len(session.calls) == 1
    call = session.calls[0]
    assert call["method"] == "GET"
    assert call["url"] == "https://test-region-auth-1.manything.com/adapters/sitenames"
    assert "params" not in call["kwargs"]
    assert _headers(call)["Authorization"] == f"ManythingToken {SYNTHETIC_TOKEN}"
    api._site_names_cache_until = 0
    session.handler = lambda *_: FakeResponse(status=403)
    assert await api.get_camera_site_names() == {}
    assert await api.get_camera_site_names() == {}
    assert len(session.calls) == 2
