"""Adversarial security regression tests for the Videoloft integration.

All cameras, users, tokens, hosts, plates and payloads in this file are
synthetic.  No real network, account, camera or Home Assistant configuration is
touched.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import json
import logging
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import types
from types import SimpleNamespace
from typing import Any
from urllib.parse import quote

import pytest

# The local HA test venv does not ship the optional PyTurboJPEG binary
# dependency imported by HA's camera component.  Only the symbol needs to
# exist at import time; these tests never decode JPEGs.
try:
    import turbojpeg as _turbojpeg  # noqa: F401
except ImportError:
    _turbojpeg = types.ModuleType("turbojpeg")

    class _TurboJPEG:
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            pass

    _turbojpeg.TurboJPEG = _TurboJPEG
    sys.modules["turbojpeg"] = _turbojpeg

from homeassistant.components import websocket_api
from homeassistant.config_entries import SOURCE_USER
from homeassistant.const import CONF_EMAIL, CONF_PASSWORD
from homeassistant.core import HomeAssistant, callback
from homeassistant.data_entry_flow import FlowResultType, InvalidData
from homeassistant.exceptions import HomeAssistantError
from homeassistant.setup import async_setup_component
from pytest_homeassistant_custom_component.common import (
    MockConfigEntry,
    MockEntityPlatform,
)

from custom_components.videoloft import camera as camera_module
from custom_components.videoloft import config_flow as config_flow_module
from custom_components.videoloft import diagnostics as diagnostics_module
from custom_components.videoloft import event as event_module
from custom_components.videoloft import events as events_module
from custom_components.videoloft import live as live_module
from custom_components.videoloft import lpr as lpr_module
from custom_components.videoloft import media as media_module
from custom_components.videoloft import media_views as media_views_module
from custom_components.videoloft import services as services_module
from custom_components.videoloft import webrtc as webrtc_module
from custom_components.videoloft import ws_api as ws_api_module
from custom_components.videoloft.api import VideoloftAPI
from custom_components.videoloft.const import (
    ATTR_ALERTID,
    ATTR_COLOR,
    ATTR_LICENSE_PLATE,
    ATTR_MAKE,
    ATTR_MODEL,
    ATTR_RECORDING_URL,
    ATTR_TIMESTAMP,
    DOMAIN,
    EVENT_BUS_EVENT,
    EVENT_MAX_LIMIT,
    LIVE_MEDIA_TOKEN_TTL_SECONDS,
    LPR_TRIGGER_STORAGE_KEY,
)
from custom_components.videoloft.live import LiveSessionInfo, LiveSessionManager
from custom_components.videoloft.media import (
    KIND_EVENT_CLIP,
    KIND_EVENT_STILL,
    KIND_EVENT_THUMBNAIL,
    KIND_LIVE_HLS,
    KIND_LIVE_WHEP,
    KIND_THUMBNAIL,
    MEDIA_PREFIX,
    MediaTokenError,
    MediaTokenSigner,
    media_path,
    peek_token_claims,
)
from custom_components.videoloft.media_views import (
    PlaylistError,
    async_register_media_views,
    build_upstream_url,
    rewrite_hls_playlist,
)
from custom_components.videoloft.runtime import VideoloftRuntime

# ---------------------------------------------------------------------------
# Synthetic fixtures
# ---------------------------------------------------------------------------

ENTRY_ID = "entry-sec-1"
OTHER_ENTRY_ID = "entry-sec-2"
UIDD = "owner-sec.cam1"
OTHER_UIDD = "owner-sec.cam2"
SECRET = b"synthetic-regression-secret-key"
OTHER_SECRET = b"synthetic-regression-other-key"
UPSTREAM_TOKEN = "synthetic-upstream-token-do-not-leak"
SECRET_EMAIL = "synthetic-secret@example.invalid"
SECRET_PASSWORD = "synthetic-password-do-not-log"
SECRET_PLATE = "TEST-123"
SECRET_URL = "https://private-synthetic.invalid/path?token=SECRET-QUERY"

CAMERA: dict[str, Any] = {
    "uid": "owner-sec",
    "id": "cam1",
    "phonename": "Synthetic Security Camera",
    "logger": "logger-synthetic.invalid",
    "wowza": "wowza-synthetic.invalid",
    "recordedStreamName": "recorded-synthetic",
    "macAddress": "02:00:00:00:00:01",
    "mainstreamLive": 1,
    "cloudRecordingEnabled": 1,
    "analyticsEnabled": 1,
    "analyticsScheme": "lpr",
    "recordingResolution": "1080p",
    "model": "SYNTH-SEC",
}
HLS_URL = "https://edge-synthetic.invalid/manything/stream-synthetic/index.m3u8"
HLS_URL_SD = "https://edge-synthetic.invalid/manything/stream-synthetic-sd/index.m3u8"
WHEP_URL = "https://edge-synthetic.invalid/manything/stream-synthetic/whep"
WHEP_URL_SD = "https://edge-synthetic.invalid/manything/stream-synthetic-sd/whep"


def _now() -> int:
    import time

    return int(time.time())


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def sign_claims(secret: bytes, claims: dict[str, Any]) -> str:
    """Sign arbitrary claims with a known test secret (for claim tests only)."""
    payload = _b64url(json.dumps(claims, separators=(",", ":")).encode("utf-8"))
    signature = hmac.new(secret, payload.encode("ascii"), hashlib.sha256).digest()
    return f"{payload}.{_b64url(signature)}"


def sign_payload_bytes(secret: bytes, payload_bytes: bytes) -> str:
    payload = _b64url(payload_bytes)
    signature = hmac.new(secret, payload.encode("ascii"), hashlib.sha256).digest()
    return f"{payload}.{_b64url(signature)}"


def valid_claims(**overrides: Any) -> dict[str, Any]:
    claims: dict[str, Any] = {
        "sub": "ha-user-synthetic",
        "entry": ENTRY_ID,
        "kind": KIND_THUMBNAIL,
        "cam": UIDD,
        "exp": _now() + 300,
    }
    claims.update(overrides)
    return claims


class FakeMediaAPI:
    """Synthetic API double for media views (no network)."""

    def __init__(self) -> None:
        self.thumbnail: bytes | None = b"\xff\xd8\xff\xe0SYNTHETIC-JPEG"
        self.event_thumbnail: bytes | None = b"\x89PNG\r\n\x1a\nSYNTHETIC-PNG"
        self.thumbnail_error: Exception | None = None
        self.event_error: Exception | None = None
        self.thumb_calls: list[tuple[str, str]] = []
        self.event_calls: list[tuple[str, str, str]] = []
        self.token_error: Exception | None = None
        self.token: str | None = UPSTREAM_TOKEN
        self.token_calls = 0

    async def get_token(self) -> str | None:
        self.token_calls += 1
        if self.token_error is not None:
            raise self.token_error
        return self.token

    async def get_camera_thumbnail(self, uidd: str, logger: str) -> bytes | None:
        self.thumb_calls.append((uidd, logger))
        if self.thumbnail_error is not None:
            raise self.thumbnail_error
        return self.thumbnail

    async def download_event_thumbnail(
        self, logger: str, uidd: str, event_id: str
    ) -> bytes | None:
        self.event_calls.append((logger, uidd, event_id))
        if self.event_error is not None:
            raise self.event_error
        return self.event_thumbnail


class FakeLive:
    """Synthetic live manager double recording all interactions."""

    def __init__(self) -> None:
        self.sessions: dict[str, LiveSessionInfo] = {}
        self.active_viewers: set[tuple[str, str]] = set()
        self.touch_result = True
        self.touch_calls: list[tuple[str, str]] = []
        self.start_calls: list[dict[str, Any]] = []
        self.next_start_info: LiveSessionInfo | None = None

    def set_session(self, uidd: str = UIDD, **overrides: Any) -> LiveSessionInfo:
        values: dict[str, Any] = {
            "uidd": uidd,
            "state": "active",
            "hls_url": HLS_URL,
            "whep_url": WHEP_URL,
            "protocol": "webrtc",
            "viewers": 1,
            "last_error": None,
        }
        values.update(overrides)
        info = LiveSessionInfo(**values)
        self.sessions[uidd] = info
        self.active_viewers.add((uidd, "viewer-1"))
        return info

    def get_session(self, uidd: str) -> LiveSessionInfo | None:
        return self.sessions.get(uidd)

    async def async_touch(self, uidd: str, viewer_id: str) -> bool:
        self.touch_calls.append((uidd, viewer_id))
        return bool(
            self.touch_result
            and uidd in self.sessions
            and (uidd, viewer_id) in self.active_viewers
        )

    async def async_start(
        self, uidd: str, viewer_id: str, *, prefer: str = "webrtc"
    ) -> LiveSessionInfo:
        self.start_calls.append(
            {"uidd": uidd, "viewer_id": viewer_id, "prefer": prefer}
        )
        info = self.next_start_info or LiveSessionInfo(
            uidd=uidd,
            state="active",
            hls_url=HLS_URL,
            whep_url=WHEP_URL,
            protocol="prefer",
            viewers=1,
        )
        self.sessions[uidd] = info
        self.active_viewers.add((uidd, viewer_id))
        return info

    async def async_stop(self, uidd: str, viewer_id: str) -> None:
        return None


class FakeResponse:
    def __init__(
        self,
        status: int = 200,
        body: bytes = b"",
        headers: dict[str, str] | None = None,
    ) -> None:
        self.status = status
        self.body = body
        self.headers = headers or {}

    async def read(self) -> bytes:
        return self.body


class FakeResponseContext:
    def __init__(self, session: "FakeClientSession") -> None:
        self.session = session

    async def __aenter__(self) -> FakeResponse:
        self.session.closed = True
        if self.session.error is not None:
            raise self.session.error
        return self.session.response

    async def __aexit__(self, *args: Any) -> bool:
        return False


class FakeStreamContent:
    def __init__(self, chunks: list[bytes]) -> None:
        self.chunks = chunks

    async def iter_chunked(self, size: int):
        for chunk in self.chunks:
            yield chunk


class FakeStreamResponse:
    def __init__(
        self,
        status: int = 200,
        headers: dict[str, str] | None = None,
        chunks: list[bytes] | None = None,
    ) -> None:
        self.status = status
        self.headers = headers or {}
        self.content = FakeStreamContent(chunks or [b"SYNTHETIC-CLIP"])
        self.released = 0
        self.closed = 0

    def release(self) -> None:
        self.released += 1

    async def wait_for_close(self) -> None:
        self.closed += 1


class FakeClientSession:
    """Capture aiohttp-like requests without opening sockets."""

    def __init__(
        self,
        response: FakeResponse | None = None,
        error: Exception | None = None,
        stream_response: FakeStreamResponse | None = None,
    ) -> None:
        self.response = response or FakeResponse(body=b"")
        self.error = error
        self.stream_response = stream_response or FakeStreamResponse()
        self.requests: list[dict[str, Any]] = []
        self.get_requests: list[dict[str, Any]] = []
        self.closed = False

    def request(
        self,
        method: str,
        url: str,
        *,
        headers: dict[str, str] | None = None,
        data: bytes | None = None,
        timeout: Any = None,
        **kwargs: Any,
    ) -> FakeResponseContext:
        self.requests.append(
            {
                "method": method,
                "url": url,
                "headers": dict(headers or {}),
                "data": data,
                "timeout": timeout,
                "kwargs": dict(kwargs),
            }
        )
        return FakeResponseContext(self)

    def get(
        self,
        url: str,
        *,
        headers: dict[str, str] | None = None,
        timeout: Any = None,
        **kwargs: Any,
    ) -> "FakeGetHandle":
        self.get_requests.append(
            {
                "method": "GET",
                "url": url,
                "headers": dict(headers or {}),
                "timeout": timeout,
                "kwargs": dict(kwargs),
            }
        )
        return FakeGetHandle(self)


class FakeGetHandle:
    """aiohttp-like GET result usable with both await and async with."""

    def __init__(self, session: FakeClientSession) -> None:
        self.session = session

    async def __aenter__(self) -> FakeResponse:
        if self.session.error is not None:
            raise self.session.error
        return self.session.response

    async def __aexit__(self, *args: Any) -> bool:
        return False

    def __await__(self):
        async def _resolve() -> FakeStreamResponse:
            if self.session.error is not None:
                raise self.session.error
            return self.session.stream_response

        return _resolve().__await__()


def make_runtime(
    *,
    entry_id: str = ENTRY_ID,
    api: Any = None,
    live: Any = None,
    signer: MediaTokenSigner | None = None,
    cameras: list[dict[str, Any]] | None = None,
) -> VideoloftRuntime:
    return VideoloftRuntime(
        entry_id=entry_id,
        api=api if api is not None else FakeMediaAPI(),
        coordinator=SimpleNamespace(data=[CAMERA] if cameras is None else cameras),
        live=live,
        media=signer if signer is not None else MediaTokenSigner(secret=SECRET),
    )


async def setup_views(
    hass: Any,
    hass_client_no_auth: Any,
    monkeypatch: pytest.MonkeyPatch,
    *,
    runtime: VideoloftRuntime | None = None,
    upstream: FakeClientSession | None = None,
) -> tuple[Any, VideoloftRuntime, FakeClientSession]:
    runtime = runtime or make_runtime()
    hass.data.setdefault(DOMAIN, {})[runtime.entry_id] = runtime
    assert await async_setup_component(hass, "http", {})
    await async_register_media_views(hass)
    client_session = upstream or FakeClientSession(FakeResponse(body=b""))
    monkeypatch.setattr(
        media_views_module, "_get_client_session", lambda hass: client_session
    )
    client = await hass_client_no_auth()
    return client, runtime, client_session


def issue(
    signer: MediaTokenSigner,
    *,
    kind: str = KIND_THUMBNAIL,
    camera_uidd: str = UIDD,
    entry_id: str = ENTRY_ID,
    user_id: str = "ha-user-synthetic",
    viewer_id: str | None = None,
    event_id: str | None = None,
    ttl: int | None = None,
    quality: str | None = None,
    start_ms: int | None = None,
    end_ms: int | None = None,
) -> str:
    token, _ = signer.issue(
        user_id=user_id,
        entry_id=entry_id,
        kind=kind,
        camera_uidd=camera_uidd,
        viewer_id=viewer_id,
        event_id=event_id,
        ttl=ttl,
        quality=quality,
        start_ms=start_ms,
        end_ms=end_ms,
    )
    return token


async def http_request(
    client: Any, method: str, path: str, **kwargs: Any
) -> tuple[int, Any, bytes]:
    async with client.request(method, path, **kwargs) as response:
        body = await response.read()
        return response.status, response.headers, body


def assert_plain_error(
    status: int, headers: Any, body: bytes, expected: int
) -> None:
    assert status == expected
    assert headers.get("Content-Type", "").startswith("text/plain")
    cache = headers.get("Cache-Control", "").lower()
    assert "private" in cache and "no-store" in cache and "public" not in cache
    assert len(body) < 200


# ---------------------------------------------------------------------------
# Media tokens and proxy views
# ---------------------------------------------------------------------------


def test_media_token_signer_attack_matrix() -> None:
    """Signer rejects malformed input/claims and accepts only valid scoped claims."""
    signer = MediaTokenSigner(secret=SECRET, ttl=60)
    with pytest.raises(ValueError):
        MediaTokenSigner(secret=b"")
    with pytest.raises(ValueError):
        MediaTokenSigner(secret="not-bytes")  # type: ignore[arg-type]

    base = {
        "user_id": "ha-user-synthetic",
        "entry_id": ENTRY_ID,
        "camera_uidd": UIDD,
    }
    bad_issues = [
        {**base, "kind": "bogus"},
        {**base, "kind": KIND_THUMBNAIL, "user_id": ""},
        {**base, "kind": KIND_THUMBNAIL, "entry_id": ""},
        {**base, "kind": KIND_THUMBNAIL, "camera_uidd": ""},
        {**base, "kind": KIND_THUMBNAIL, "camera_uidd": 123},
        {**base, "kind": KIND_THUMBNAIL, "viewer_id": ""},
        {**base, "kind": KIND_THUMBNAIL, "event_id": ""},
        {**base, "kind": KIND_EVENT_CLIP, "start_ms": 100, "end_ms": 100},
        {**base, "kind": KIND_EVENT_CLIP, "start_ms": 200, "end_ms": 100},
        {**base, "kind": KIND_EVENT_CLIP, "start_ms": 100},
        {**base, "kind": KIND_EVENT_CLIP, "end_ms": 200},
        {**base, "kind": KIND_EVENT_CLIP, "start_ms": -1, "end_ms": 200},
        {**base, "kind": KIND_EVENT_CLIP, "start_ms": True, "end_ms": 200},
        {**base, "kind": KIND_THUMBNAIL, "quality": "4k"},
        {**base, "kind": KIND_THUMBNAIL, "quality": ""},
        {**base, "kind": KIND_THUMBNAIL, "quality": 1},
    ]
    for kwargs in bad_issues:
        with pytest.raises(ValueError):
            signer.issue(**kwargs)

    # Valid optional claims for each kind.
    for kind, extra in (
        (KIND_THUMBNAIL, {}),
        (KIND_EVENT_THUMBNAIL, {"event_id": "evt-1"}),
        (KIND_EVENT_STILL, {"event_id": "evt-1"}),
        (KIND_EVENT_CLIP, {"event_id": "evt-1", "start_ms": 1, "end_ms": 2}),
        (KIND_LIVE_HLS, {"viewer_id": "viewer-1", "quality": "sd"}),
        (KIND_LIVE_WHEP, {"viewer_id": "viewer-1", "quality": "hd"}),
    ):
        token, exp = signer.issue(**base, kind=kind, **extra)
        claims = signer.verify(token)
        assert claims["kind"] == kind
        assert claims["sub"] == "ha-user-synthetic"
        assert claims["entry"] == ENTRY_ID
        assert claims["cam"] == UIDD
        assert claims["exp"] == exp

    # Malformed token formats.
    valid_token, _ = signer.issue(**base, kind=KIND_THUMBNAIL)
    payload_part, sig_part = valid_token.split(".", 1)
    malformed = [
        "",
        "not-a-token",
        "a.b.c",
        ".",
        "e30.",
        ".e30",
        "!!!.!!!",
        "é.é",
        f"{payload_part}.é",
        payload_part,
        valid_token + "x",
        f"{payload_part[:-1]}{'A' if payload_part[-1] != 'A' else 'B'}.{sig_part}",
        f"{payload_part}.{sig_part[:-1]}{'A' if sig_part[-1] != 'A' else 'B'}",
        signer.issue(**base, kind=KIND_THUMBNAIL, ttl=-10)[0],
    ]
    for bad in malformed:
        with pytest.raises(MediaTokenError):
            signer.verify(bad)
        assert peek_token_claims(bad) is None or isinstance(
            peek_token_claims(bad), dict
        )

    # Wrong secret / tampered claims with valid HMAC format are rejected.
    with pytest.raises(MediaTokenError):
        MediaTokenSigner(secret=OTHER_SECRET).verify(valid_token)
    with pytest.raises(MediaTokenError):
        signer.verify(sign_payload_bytes(SECRET, b"[]"))
    with pytest.raises(MediaTokenError):
        signer.verify(sign_payload_bytes(SECRET, b"not json"))
    with pytest.raises(MediaTokenError):
        signer.verify("!!!." + sign_payload_bytes(SECRET, b"{}").split(".")[1])

    # Claim validation on correctly-signed tokens.
    bad_claim_sets = [
        {"kind": KIND_THUMBNAIL, "sub": ""},
        {"kind": KIND_THUMBNAIL, "entry": ""},
        {"kind": KIND_THUMBNAIL, "cam": ""},
        {"kind": KIND_THUMBNAIL, "sub": 123},
        {"kind": "bogus"},
        {"kind": KIND_THUMBNAIL, "exp": "9999999999"},
        {"kind": KIND_THUMBNAIL, "exp": True},
        {"kind": KIND_THUMBNAIL, "viewer": ""},
        {"kind": KIND_THUMBNAIL, "eid": ""},
        {"kind": KIND_THUMBNAIL, "q": "4k"},
        {"kind": KIND_THUMBNAIL, "q": 1},
        {"kind": KIND_EVENT_CLIP, "start": 0, "end": 10},
        {"kind": KIND_EVENT_CLIP, "start": 10, "end": 10},
        {"kind": KIND_EVENT_CLIP, "start": 20, "end": 10},
        {"kind": KIND_EVENT_CLIP, "start": True, "end": 10},
    ]
    for override in bad_claim_sets:
        claims = valid_claims(**override)
        with pytest.raises(MediaTokenError):
            signer.verify(sign_claims(SECRET, claims))

    for missing in ("sub", "entry", "cam", "kind", "exp"):
        claims = valid_claims()
        claims.pop(missing)
        with pytest.raises(MediaTokenError):
            signer.verify(sign_claims(SECRET, claims))

    # Expiry boundary.
    expired_claims = valid_claims(exp=_now() - 1)
    with pytest.raises(MediaTokenError):
        signer.verify(sign_claims(SECRET, expired_claims))


async def test_media_proxy_token_attack_matrix_no_upstream_and_plain_errors(
    hass: Any,
    hass_client_no_auth: Any,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Malformed/tampered/expired/wrong-scope tokens fail plainly before upstream."""
    api = FakeMediaAPI()
    live = FakeLive()
    live.set_session()
    runtime = make_runtime(api=api, live=live)
    client, runtime, upstream = await setup_views(
        hass,
        hass_client_no_auth,
        monkeypatch,
        runtime=runtime,
        upstream=FakeClientSession(FakeResponse(status=200, body=b"SHOULD-NOT-FETCH")),
    )
    signer = runtime.media
    valid = issue(signer)

    issued_tokens = [valid]
    caplog.set_level(logging.DEBUG)

    async def check(bad_path: str, expected: int, method: str = "GET", **kwargs: Any) -> None:
        status, headers, body = await http_request(
            client, method, bad_path, **kwargs
        )
        assert_plain_error(status, headers, body, expected)

    # Malformed tokens on every route.
    for bad in ("garbage", "a.b", "!!!.!!!", "not-a-token", "e30.e30"):
        await check(f"{MEDIA_PREFIX}/{bad}/thumbnail", 401)
        await check(f"{MEDIA_PREFIX}/{bad}/event-thumb", 401)
        await check(f"{MEDIA_PREFIX}/{bad}/live.m3u8", 401)
        await check(f"{MEDIA_PREFIX}/{bad}/hls/seg.ts", 401)
        await check(f"{MEDIA_PREFIX}/{bad}/hd-still.jpg", 401)
        await check(f"{MEDIA_PREFIX}/{bad}/clip.ts", 401)

    # Tampered signature / payload for an otherwise valid token.
    payload_part, sig_part = valid.split(".", 1)
    tampered_sig = f"{payload_part}.{sig_part[:-1]}{'A' if sig_part[-1] != 'A' else 'B'}"
    tampered_payload = (
        f"{payload_part[:-1]}{'A' if payload_part[-1] != 'A' else 'B'}.{sig_part}"
    )
    for bad in (tampered_sig, tampered_payload):
        await check(media_path(bad, KIND_THUMBNAIL), 401)

    # Expired token -> 401.
    expired = issue(signer, ttl=-5)
    issued_tokens.append(expired)
    await check(media_path(expired, KIND_THUMBNAIL), 401)

    # Token signed by a different runtime secret -> 401.
    foreign = issue(MediaTokenSigner(secret=OTHER_SECRET))
    issued_tokens.append(foreign)
    await check(media_path(foreign, KIND_THUMBNAIL), 401)

    # Unknown entry claim -> 404.
    unknown_entry = sign_claims(SECRET, valid_claims(entry="missing-entry"))
    issued_tokens.append(unknown_entry)
    await check(media_path(unknown_entry, KIND_THUMBNAIL), 404)

    # Second runtime is isolated: token signed by runtime1 for runtime2 fails,
    # and runtime2 token for runtime1 fails.
    other_runtime = make_runtime(
        entry_id=OTHER_ENTRY_ID,
        signer=MediaTokenSigner(secret=OTHER_SECRET),
        api=FakeMediaAPI(),
    )
    hass.data[DOMAIN][OTHER_ENTRY_ID] = other_runtime
    cross1 = sign_claims(SECRET, valid_claims(entry=OTHER_ENTRY_ID))
    cross2 = sign_claims(OTHER_SECRET, valid_claims(entry=ENTRY_ID))
    issued_tokens.extend([cross1, cross2])
    await check(media_path(cross1, KIND_THUMBNAIL), 401)
    await check(media_path(cross2, KIND_THUMBNAIL), 401)

    # Wrong camera -> 404.
    wrong_cam = issue(signer, camera_uidd=OTHER_UIDD)
    issued_tokens.append(wrong_cam)
    await check(media_path(wrong_cam, KIND_THUMBNAIL), 404)

    # Wrong kind matrix -> 403 for every view.
    await check(media_path(valid, KIND_EVENT_THUMBNAIL), 403)
    await check(media_path(valid, KIND_LIVE_HLS), 403)
    await check(media_path(valid, KIND_LIVE_WHEP), 403, "POST")
    await check(media_path(valid, KIND_EVENT_STILL), 403)
    await check(media_path(valid, KIND_EVENT_CLIP), 403)
    event_token = issue(signer, kind=KIND_EVENT_THUMBNAIL, event_id="evt-1")
    await check(media_path(event_token, KIND_THUMBNAIL), 403)
    live_token = issue(signer, kind=KIND_LIVE_HLS, viewer_id="viewer-1")
    await check(media_path(live_token, KIND_LIVE_WHEP), 403, "POST")
    issued_tokens.extend([event_token, live_token])

    # Missing scope claims on their own routes -> 403.
    no_eid = issue(signer, kind=KIND_EVENT_THUMBNAIL)
    no_eid_still = issue(signer, kind=KIND_EVENT_STILL)
    no_viewer = issue(signer, kind=KIND_LIVE_HLS)
    no_viewer_whep = issue(signer, kind=KIND_LIVE_WHEP)
    no_range = issue(signer, kind=KIND_EVENT_CLIP, event_id="evt-1")
    start_only = sign_claims(
        SECRET,
        valid_claims(kind=KIND_EVENT_CLIP, eid="evt-1", start=100),
    )
    issued_tokens.extend(
        [no_eid, no_eid_still, no_viewer, no_viewer_whep, no_range, start_only]
    )
    await check(media_path(no_eid, KIND_EVENT_THUMBNAIL), 403)
    await check(media_path(no_eid_still, KIND_EVENT_STILL), 403)
    await check(media_path(no_viewer, KIND_LIVE_HLS), 403)
    await check(media_path(no_viewer_whep, KIND_LIVE_WHEP), 403, "POST")
    await check(media_path(no_range, KIND_EVENT_CLIP), 403)
    await check(media_path(start_only, KIND_EVENT_CLIP), 403)

    # Signed claims with missing fields or invalid quality are rejected (401).
    for claims in (
        {k: v for k, v in valid_claims().items() if k != "sub"},
        {k: v for k, v in valid_claims().items() if k != "cam"},
        valid_claims(q="4k"),
        valid_claims(q=4),
    ):
        token = sign_claims(SECRET, claims)
        issued_tokens.append(token)
        await check(media_path(token, KIND_THUMBNAIL), 401)

    # Live token for a non-active viewer never auto-starts upstream -> 410.
    panel_viewer = issue(signer, kind=KIND_LIVE_HLS, viewer_id="panel-viewer")
    issued_tokens.append(panel_viewer)
    await check(media_path(panel_viewer, KIND_LIVE_HLS), 410)
    assert live.start_calls == []
    panel_viewer_whep = issue(signer, kind=KIND_LIVE_WHEP, viewer_id="panel-viewer")
    issued_tokens.append(panel_viewer_whep)
    status, headers, body = await http_request(
        client,
        "POST",
        media_path(panel_viewer_whep, KIND_LIVE_WHEP),
        data=b"v=0\r\n",
    )
    assert_plain_error(status, headers, body, 410)
    assert live.start_calls == []

    # Nothing above reached upstream or issued media tokens.
    assert api.thumb_calls == []
    assert api.event_calls == []
    assert api.token_calls == 0
    assert upstream.requests == []
    assert upstream.get_requests == []

    # No secrets/tokens in integration logs, even at DEBUG.
    integration_records = [
        record
        for record in caplog.records
        if record.name.startswith("custom_components.videoloft")
    ]
    assert integration_records == []
    # HA/aiohttp access logging is outside the integration; even at warning
    # level no token or secret may be logged by anything.
    warning_text = "\n".join(
        record.getMessage()
        for record in caplog.records
        if record.levelno >= logging.WARNING
    )
    for token in issued_tokens:
        assert token not in warning_text
        assert token.split(".", 1)[0] not in warning_text
    assert UPSTREAM_TOKEN not in warning_text
    assert SECRET.decode() not in warning_text


async def test_media_proxy_quality_claims_and_live_scope(
    hass: Any,
    hass_client_no_auth: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """HD/SD claims choose the right upstream URL and ha_native auto-start is narrow."""
    api = FakeMediaAPI()
    live = FakeLive()
    live.set_session(hls_url=HLS_URL, hls_url_sd=HLS_URL_SD, whep_url=WHEP_URL, whep_url_sd=WHEP_URL_SD)
    runtime = make_runtime(api=api, live=live)
    playlist = b"#EXTM3U\n#EXTINF:2,\nseg.ts\n"
    upstream = FakeClientSession(FakeResponse(status=200, body=playlist))
    client, runtime, upstream = await setup_views(
        hass,
        hass_client_no_auth,
        monkeypatch,
        runtime=runtime,
        upstream=upstream,
    )

    hd_hls = issue(runtime.media, kind=KIND_LIVE_HLS, viewer_id="viewer-1")
    sd_hls = issue(
        runtime.media, kind=KIND_LIVE_HLS, viewer_id="viewer-1", quality="sd"
    )
    status, _, body = await http_request(
        client, "GET", media_path(hd_hls, KIND_LIVE_HLS)
    )
    assert status == 200
    assert upstream.requests[-1]["url"] == HLS_URL
    assert b"seg.ts" in body

    status, _, _ = await http_request(
        client, "GET", media_path(sd_hls, KIND_LIVE_HLS)
    )
    assert status == 200
    assert upstream.requests[-1]["url"] == HLS_URL_SD

    status, _, _ = await http_request(
        client, "GET", f"{MEDIA_PREFIX}/{sd_hls}/hls/seg.ts"
    )
    assert status == 200
    assert upstream.requests[-1]["url"] == (
        "https://edge-synthetic.invalid/manything/stream-synthetic-sd/seg.ts"
    )

    status, _, _ = await http_request(
        client,
        "POST",
        media_path(
            issue(
                runtime.media,
                kind=KIND_LIVE_WHEP,
                viewer_id="viewer-1",
                quality="sd",
            ),
            KIND_LIVE_WHEP,
        ),
        data=b"v=0\r\n",
    )
    assert status == 200
    assert upstream.requests[-1]["url"] == WHEP_URL_SD

    # SD claimed against a session without SD URLs -> 404, no upstream call.
    live.set_session(
        hls_url=HLS_URL, hls_url_sd=None, whep_url=WHEP_URL, whep_url_sd=None
    )
    upstream.requests.clear()
    sd_missing_token = issue(
        runtime.media, kind=KIND_LIVE_HLS, viewer_id="viewer-1", quality="sd"
    )
    status, headers, body = await http_request(
        client, "GET", media_path(sd_missing_token, KIND_LIVE_HLS)
    )
    assert_plain_error(status, headers, body, 404)
    assert upstream.requests == []

    # ha_native auto-start: an active-only-on-request native lease starts the
    # session; a regular panel viewer token does not.
    auto_live = FakeLive()
    auto_live.next_start_info = LiveSessionInfo(
        uidd=UIDD,
        state="active",
        hls_url=HLS_URL,
        whep_url=WHEP_URL,
        protocol="hls",
        viewers=1,
    )
    auto_runtime = make_runtime(entry_id="entry-auto", live=auto_live)
    hass.data[DOMAIN]["entry-auto"] = auto_runtime
    auto_client, auto_runtime, auto_upstream = await setup_views(
        hass, hass_client_no_auth, monkeypatch, runtime=auto_runtime
    )

    panel_token = issue(
        auto_runtime.media,
        entry_id="entry-auto",
        kind=KIND_LIVE_HLS,
        viewer_id="panel-viewer",
    )
    status, headers, body = await http_request(
        auto_client, "GET", media_path(panel_token, KIND_LIVE_HLS)
    )
    assert_plain_error(status, headers, body, 410)
    assert auto_live.start_calls == []

    native_token = issue(
        auto_runtime.media,
        entry_id="entry-auto",
        kind=KIND_LIVE_HLS,
        viewer_id=f"ha_native:{UIDD}",
    )
    status, _, _ = await http_request(
        auto_client, "GET", media_path(native_token, KIND_LIVE_HLS)
    )
    assert status == 200
    assert auto_live.start_calls == [
        {"uidd": UIDD, "viewer_id": f"ha_native:{UIDD}", "prefer": "hls"}
    ]
    assert auto_upstream.requests[-1]["url"] == HLS_URL


async def test_ha_native_auto_start_releases_idle_session_without_more_upstream(
    hass: Any,
    hass_client_no_auth: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The signed HA native stream auto-starts once and idles out cleanly."""

    class LiveBackend(FakeMediaAPI):
        def __init__(self) -> None:
            super().__init__()
            self.command_calls: list[tuple[str, str]] = []
            self.status_calls: list[tuple[str, str]] = []

        async def send_live_command(self, uidd: str, logger: str) -> None:
            self.command_calls.append((uidd, logger))

        async def get_camera_status(self, uidd: str, logger: str) -> dict[str, Any]:
            self.status_calls.append((uidd, logger))
            return {
                "result": {
                    "owner-sec": {
                        "devices": {
                            "cam1": {
                                "status": "live",
                                "live": True,
                                "wowza": "edge-synthetic.invalid",
                                "liveStreamName": "stream-synthetic",
                            }
                        }
                    }
                }
            }

    api = LiveBackend()
    runtime = make_runtime(api=api, live=None)
    manager = LiveSessionManager(
        hass,
        api,
        runtime.entry_id,
        lambda uidd: CAMERA if uidd == UIDD else None,
        keepalive_interval=10,
        idle_timeout=0.06,
        status_timeout=0.5,
    )
    runtime.live = manager
    playlist = FakeClientSession(
        FakeResponse(status=200, body=b"#EXTM3U\n#EXTINF:2,\nseg.ts\n")
    )
    client, runtime, _ = await setup_views(
        hass, hass_client_no_auth, monkeypatch, runtime=runtime, upstream=playlist
    )
    native_token = issue(
        runtime.media,
        kind=KIND_LIVE_HLS,
        viewer_id=f"ha_native:{UIDD}",
    )
    try:
        assert manager.get_session(UIDD) is None
        assert api.command_calls == []
        status, _, _ = await http_request(
            client, "GET", media_path(native_token, KIND_LIVE_HLS)
        )
        assert status == 200
        assert api.command_calls == [(UIDD, CAMERA["logger"])]
        assert api.status_calls == [(UIDD, CAMERA["logger"])]
        assert manager.get_session(UIDD) is not None
        await asyncio.sleep(0.4)
        assert manager.get_session(UIDD) is None
        assert manager.active_viewer_count(UIDD) == 0
        counts = (len(api.command_calls), len(api.status_calls))
        await asyncio.sleep(0.12)
        assert (len(api.command_calls), len(api.status_calls)) == counts
    finally:
        await manager.async_shutdown()


@pytest.mark.parametrize(
    "unsafe_uri",
    [
        "../escape.ts",
        "sub/../../escape.ts",
        "/absolute.ts",
        "https://evil.example/segment.ts",
        "http://evil.example/segment.ts",
        "//evil.example/segment.ts",
        "https://edge-synthetic.invalid/manything/other/segment.ts",
        "sub\\segment.ts",
        "sub%5Csegment.ts",
        "%2e%2e/%2e%2e/escape.ts",
        "%252e%252e/%252e%252e/escape.ts",
        "segment.ts#fragment",
        "segment.ts?x=1#fragment",
        "seg\x00ment.ts",
        "seg\x1fment.ts",
        "seg\x7fment.ts",
    ],
)
def test_hls_playlist_rewrite_rejects_unsafe_uris(unsafe_uri: str) -> None:
    """Every unsafe URI form in a playlist line or URI attribute is rejected."""
    token = "synthetic-token.sig"
    for playlist in (
        f"#EXTM3U\n{unsafe_uri}\n",
        f'#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="{unsafe_uri}"\n',
        f'#EXTM3U\n#EXT-X-MAP:URI="{unsafe_uri}"\n',
    ):
        with pytest.raises(PlaylistError):
            rewrite_hls_playlist(playlist, token=token, base_url=HLS_URL)

    # Direct segment route helper rejects the same traversal/backslash forms.
    if "\\" in unsafe_uri or ".." in unsafe_uri or unsafe_uri.startswith("/") or "#" in unsafe_uri:
        with pytest.raises(PlaylistError):
            build_upstream_url(HLS_URL, unsafe_uri)


def test_hls_playlist_rewrite_safe_relative_uris_never_leak_upstream_host() -> None:
    token = "synthetic-token.sig"
    playlist = (
        "#EXTM3U\n"
        '#EXT-X-KEY:METHOD=AES-128,URI="key.bin?x=1"\n'
        "#EXTINF:2.0,\n"
        "sub/segment-1.ts?part=2\n"
    )
    rewritten = rewrite_hls_playlist(playlist, token=token, base_url=HLS_URL)
    assert f'URI="{MEDIA_PREFIX}/{token}/hls/key.bin?x=1"' in rewritten
    assert f"{MEDIA_PREFIX}/{token}/hls/sub/segment-1.ts?part=2" in rewritten
    assert "edge-synthetic.invalid" not in rewritten
    assert "https://" not in rewritten


@pytest.mark.parametrize(
    "line",
    [
        "#EXT-X-KEY:METHOD=AES-128,URI='https://evil.example/key.bin'",
        "#EXT-X-KEY:METHOD=AES-128,URI=https://evil.example/key.bin",
        "#EXT-X-KEY:METHOD=AES-128,URI='../escape.bin'",
        "#EXT-X-KEY:METHOD=AES-128,URI=../escape.bin",
        "#EXT-X-MAP:URI='//evil.example/map.ts'",
    ],
)
def test_hls_playlist_rejects_single_quoted_and_unquoted_uri_attributes(
    line: str,
) -> None:
    with pytest.raises(PlaylistError):
        rewrite_hls_playlist(
            f"#EXTM3U\n{line}\n",
            token="synthetic-token.sig",
            base_url=HLS_URL,
        )


async def test_hls_playlist_view_rejects_unsafe_upstream_playlist_with_502(
    hass: Any,
    hass_client_no_auth: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    live = FakeLive()
    live.set_session()
    runtime = make_runtime(live=live)
    upstream = FakeClientSession(
        FakeResponse(
            status=200,
            body=b'#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="https://evil.example/key.bin"\n',
        )
    )
    client, runtime, upstream = await setup_views(
        hass,
        hass_client_no_auth,
        monkeypatch,
        runtime=runtime,
        upstream=upstream,
    )
    token = issue(runtime.media, kind=KIND_LIVE_HLS, viewer_id="viewer-1")
    status, headers, body = await http_request(
        client, "GET", media_path(token, KIND_LIVE_HLS)
    )
    assert_plain_error(status, headers, body, 502)
    assert b"evil.example" not in body


@pytest.mark.parametrize(
    "dot_path",
    [
        "a/./b.ts",
        "a/%2e/b.ts",
        "a/%2e%2e/b.ts",
        "%252e%252e/secret.ts",
        "sub//secret.ts",
    ],
)
def test_build_upstream_url_rejects_dot_and_encoded_segments(
    dot_path: str,
) -> None:
    """Dot segments and encoded traversal are rejected by the URL builder."""
    with pytest.raises(PlaylistError):
        build_upstream_url(HLS_URL, dot_path)


@pytest.mark.parametrize(
    "malicious_path",
    [
        "../secret.ts",
        "sub/../../secret.ts",
        "%2e%2e/%2e%2e/secret.ts",
        "%252e%252e/secret.ts",
        "%2Fetc%2Fpasswd",
        "%5c..%5csecret.ts",
        "sub%5C..%5Csecret.ts",
        "https%3A%2F%2Fevil.example%2Fx.ts",
        "http%3Aevil",
        "sub//secret.ts",
    ],
)
async def test_hls_segment_view_rejects_path_escapes_without_upstream(
    hass: Any,
    hass_client_no_auth: Any,
    monkeypatch: pytest.MonkeyPatch,
    malicious_path: str,
) -> None:
    live = FakeLive()
    live.set_session()
    runtime = make_runtime(live=live)
    upstream = FakeClientSession(FakeResponse(status=200, body=b"SHOULD-NOT-FETCH"))
    client, runtime, upstream = await setup_views(
        hass,
        hass_client_no_auth,
        monkeypatch,
        runtime=runtime,
        upstream=upstream,
    )
    token = issue(runtime.media, kind=KIND_LIVE_HLS, viewer_id="viewer-1")
    status, _, body = await http_request(
        client, "GET", f"{MEDIA_PREFIX}/{token}/hls/{malicious_path}"
    )
    # 400 is Home Assistant's own HTTP security filter rejecting encoded
    # traversal before the view; in every case the upstream must not be hit.
    assert status in (400, 401, 403, 404, 410)
    assert b"SHOULD-NOT-FETCH" not in body
    assert upstream.requests == []


async def test_thumbnail_still_and_clip_proxies_scoping_and_safe_failures(
    hass: Any,
    hass_client_no_auth: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    api = FakeMediaAPI()
    runtime = make_runtime(api=api)
    clip_upstream = FakeClientSession(stream_response=FakeStreamResponse())
    client, runtime, upstream = await setup_views(
        hass,
        hass_client_no_auth,
        monkeypatch,
        runtime=runtime,
        upstream=clip_upstream,
    )

    # Clip and still require a valid signed claim and never fetch an attacker URL.
    no_eid = issue(runtime.media, kind=KIND_EVENT_STILL)
    for bad_path, expected in (
        (media_path(no_eid, KIND_EVENT_STILL), 403),
        (media_path(issue(runtime.media), KIND_EVENT_STILL), 403),
        (media_path(issue(runtime.media, kind=KIND_EVENT_CLIP, event_id="e"), KIND_EVENT_CLIP), 403),
    ):
        status, headers, body = await http_request(client, "GET", bad_path)
        assert_plain_error(status, headers, body, expected)
    assert upstream.requests == []
    assert upstream.get_requests == []

    # Still: malicious event ids are rejected before any upstream request.
    for invalid_event_id in ("../evil?x=1#frag", "evt/../../escape", "evt\r\n"):
        bad_token = issue(
            runtime.media, kind=KIND_EVENT_STILL, event_id=invalid_event_id
        )
        status, headers, body = await http_request(
            client, "GET", media_path(bad_token, KIND_EVENT_STILL)
        )
        assert_plain_error(status, headers, body, 403)
    assert upstream.requests == []

    # Still: a valid signed event id maps to the exact scoped upstream URL.
    event_id = "evt-1"
    still_token = issue(
        runtime.media, kind=KIND_EVENT_STILL, event_id=event_id
    )
    upstream.response = FakeResponse(
        status=200, body=b"\xff\xd8\xff\xe0SYNTHETIC-STILL"
    )
    status, headers, body = await http_request(
        client, "GET", media_path(still_token, KIND_EVENT_STILL)
    )
    assert status == 200
    assert body == b"\xff\xd8\xff\xe0SYNTHETIC-STILL"
    assert headers.get("Content-Type") == "image/jpeg"
    assert "private" in headers.get("Cache-Control", "")
    still_request = upstream.requests[-1]
    assert still_request["url"] == (
        "https://logger-synthetic.invalid/simple/owner-sec/cam1/hdstill/"
        "evt-1.jpg"
    )
    assert still_request["headers"]["Authorization"] == (
        f"ManythingToken {UPSTREAM_TOKEN}"
    )

    # Upstream still failure is a plain safe 502/404 without secret leakage.
    upstream.error = RuntimeError(SECRET_URL)
    status, headers, body = await http_request(
        client, "GET", media_path(still_token, KIND_EVENT_STILL)
    )
    assert_plain_error(status, headers, body, 502)
    assert b"SECRET-QUERY" not in body
    upstream.error = None

    # Clip: invalid event ids are rejected with no upstream fetch.
    for invalid_event_id in (
        "evt\r\nX-Injected: 1/../../escape",
        "../escape",
        "evt?x=1",
    ):
        bad_clip = issue(
            runtime.media,
            kind=KIND_EVENT_CLIP,
            event_id=invalid_event_id,
            start_ms=1_700_000_000_000,
            end_ms=1_700_000_005_000,
        )
        status, headers, body = await http_request(
            client, "GET", media_path(bad_clip, KIND_EVENT_CLIP)
        )
        assert_plain_error(status, headers, body, 403)
    assert upstream.get_requests == []
    assert upstream.stream_response.released == 0

    # Clip: valid token builds the expected URL, streams and sets a safe
    # attachment filename.
    good_event_id = "evt-clip-1"
    clip_token = issue(
        runtime.media,
        kind=KIND_EVENT_CLIP,
        event_id=good_event_id,
        start_ms=1_700_000_000_000,
        end_ms=1_700_000_005_000,
    )
    # Clip acquisition uses the regional video service, not the logger.
    runtime.coordinator.data = [{**CAMERA, "logger": "useast1-logger-1.manything.com"}]
    file_path = "/videos/owner-sec/cam1/01234567-89ab-cdef-0123-456789abcdef/1700000000/1700000005/abcdef.mp4"
    upstream.response = FakeResponse(body=json.dumps({"file": file_path}).encode())
    upstream.stream_response = FakeStreamResponse(
        status=206,
        headers={
            "Content-Type": "video/mp4",
            "Content-Range": "bytes 0-6/7",
            "Accept-Ranges": "bytes",
        },
        chunks=[b"CLIP", b"TS"],
    )
    status, headers, body = await http_request(
        client,
        "GET",
        media_path(clip_token, KIND_EVENT_CLIP) + "?download=yes",
        headers={"Range": "bytes=0-6"},
    )
    assert status == 206
    assert body == b"CLIPTS"
    assert headers.get("Content-Type") == "video/mp4"
    assert headers.get("Content-Range") == "bytes 0-6/7"
    disposition = headers.get("Content-Disposition", "")
    assert disposition.startswith('attachment; filename="videoloft-')
    assert disposition.endswith('.mp4"')
    assert "\r" not in disposition and "\n" not in disposition
    filename = disposition[len('attachment; filename="') : -1]
    assert filename == "videoloft-evt-clip-1.mp4"
    assert "/" not in filename and "\\" not in filename
    clip_request = upstream.get_requests[-1]
    assert clip_request["url"] == "https://useast1-video.manything.com" + file_path + "/" + UPSTREAM_TOKEN + ".mp4"
    assert "Authorization" not in clip_request["headers"]
    assert clip_request["headers"]["Range"] == "bytes=0-6"
    ticket_request = upstream.requests[-1]
    assert ticket_request["url"] == (
        "https://useast1-video.manything.com/video/mp4/owner-sec/cam1/"
        "1699999999/1700000005/recorded-synthetic?frag=true"
    )
    assert ticket_request["headers"]["Authorization"] == f"ManythingToken {UPSTREAM_TOKEN}"
    assert UPSTREAM_TOKEN in clip_request["url"]
    assert UPSTREAM_TOKEN not in json.dumps(dict(headers))
    assert UPSTREAM_TOKEN.encode() not in body
    assert upstream.stream_response.released == 1
    assert upstream.stream_response.closed == 1

    # Known lengths are preserved for media clients. The proxy is not an
    # in-memory download; large 4K clips must not inherit the 32 MiB cap.
    upstream.stream_response = FakeStreamResponse(
        headers={"Content-Length": "6"}, chunks=[b"CLIP", b"TS"]
    )
    status, headers, body = await http_request(
        client, "GET", media_path(clip_token, KIND_EVENT_CLIP)
    )
    assert status == 200 and body == b"CLIPTS"
    assert headers["Content-Length"] == "6"
    assert headers["X-Content-Type-Options"] == "nosniff"
    assert upstream.get_requests[-1]["headers"]["Accept-Encoding"] == "identity"

    # Reject an oversized advertised body before opening the client stream.
    upstream.stream_response = FakeStreamResponse(
        headers={"Content-Length": str(513 * 1024 * 1024)},
        chunks=[b"SECRET-BODY"],
    )
    status, headers, body = await http_request(
        client, "GET", media_path(clip_token, KIND_EVENT_CLIP)
    )
    assert_plain_error(status, headers, body, 413)
    assert b"SECRET-BODY" not in body

    # Clip upstream failure returns plain 502 without upstream body/secrets.
    upstream.stream_response = FakeStreamResponse(status=500, chunks=[b"SECRET-BODY"])
    status, headers, body = await http_request(
        client, "GET", media_path(clip_token, KIND_EVENT_CLIP)
    )
    assert_plain_error(status, headers, body, 502)
    assert b"SECRET-BODY" not in body

    # Thumbnail API failures are safe and never leak exception text.
    thumb_token = issue(runtime.media)
    api.thumbnail_error = RuntimeError(SECRET_URL)
    status, headers, body = await http_request(
        client, "GET", media_path(thumb_token, KIND_THUMBNAIL)
    )
    assert_plain_error(status, headers, body, 502)
    assert b"private-synthetic" not in body
    assert b"SECRET-QUERY" not in body
    api.thumbnail_error = None
    api.thumbnail = None
    status, headers, body = await http_request(
        client, "GET", media_path(thumb_token, KIND_THUMBNAIL)
    )
    assert_plain_error(status, headers, body, 404)

    # Event thumbnail failures and missing images are safe.
    ev_token = issue(
        runtime.media, kind=KIND_EVENT_THUMBNAIL, event_id="evt-1"
    )
    api.event_error = RuntimeError(SECRET_URL)
    status, headers, body = await http_request(
        client, "GET", media_path(ev_token, KIND_EVENT_THUMBNAIL)
    )
    assert_plain_error(status, headers, body, 502)
    assert b"SECRET-QUERY" not in body
    api.event_error = None
    api.event_thumbnail = None
    status, headers, body = await http_request(
        client, "GET", media_path(ev_token, KIND_EVENT_THUMBNAIL)
    )
    assert_plain_error(status, headers, body, 404)


async def test_api_event_thumbnail_url_encodes_event_id_claim() -> None:
    """Unsafe event ids are rejected before any upstream request is made."""

    class TokenAPI(VideoloftAPI):
        async def get_token(self) -> str:
            return "synthetic-token"

    session = FakeClientSession(FakeResponse(status=200, body=b"img"))
    api = TokenAPI(SECRET_EMAIL, SECRET_PASSWORD, None, session=session)
    for invalid_event_id in (
        "../other-camera?x=1#frag",
        "evt/../../escape",
        "evt?x=1",
        "evt\r\n",
    ):
        assert (
            await api.download_event_thumbnail(
                CAMERA["logger"], UIDD, invalid_event_id
            )
            is None
        )
    assert session.get_requests == []

    result = await api.download_event_thumbnail(CAMERA["logger"], UIDD, "evt-1")
    assert result == b"img"
    assert session.get_requests
    url = session.get_requests[-1]["url"]
    assert url.startswith(f"https://{CAMERA['logger']}/alertthumb/{UIDD}/evt-1/")


async def test_media_proxy_upstream_requests_disable_redirects(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    session = FakeClientSession(FakeResponse(status=200, body=b"ok"))
    monkeypatch.setattr(
        media_views_module, "_get_client_session", lambda hass: session
    )
    await media_views_module._upstream_request(
        SimpleNamespace(),
        "GET",
        HLS_URL,
        headers={"Authorization": "ManythingToken synthetic"},
    )
    assert session.requests
    assert session.requests[-1]["kwargs"].get("allow_redirects") is False


# ---------------------------------------------------------------------------
# WebSocket API security
# ---------------------------------------------------------------------------

FP_ENTRY = "entry-ws-sec"
FP_UIDD_1 = "synthetic-owner.1"
FP_UIDD_2 = "synthetic-owner.2"
FP_CAM_1: dict[str, Any] = {
    "uid": "synthetic-owner",
    "id": 1,
    "name": "Synthetic Front",
    "model": "TestCam 100",
    "recordingResolution": "1080p",
    "tags": ["front"],
    "logger": "logger-synthetic.invalid",
    "wowza": "wowza-synthetic.invalid",
    "mainstreamLive": 1,
    "ptzEnabled": 1,
    "cloudRecordingEnabled": 1,
    "analyticsEnabled": 1,
    "analyticsScheme": "lpr",
    "macAddress": "02:00:00:00:00:09",
}
FP_CAM_2: dict[str, Any] = {
    "uid": "synthetic-owner",
    "id": 2,
    "phonename": "Synthetic Back",
    "model": "TestCam 200",
    "logger": "logger-synthetic.invalid",
    "mainstreamLive": 0,
}


class WsCoordinator:
    def __init__(self, cameras: list[dict[str, Any]]) -> None:
        self.data = [dict(camera) for camera in cameras]
        self.refresh_calls = 0

    async def async_request_refresh(self) -> None:
        self.refresh_calls += 1

    async def async_refresh(self) -> None:
        await self.async_request_refresh()


class WsMedia:
    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []
        self._counter = 0

    def issue(self, **kwargs: Any) -> tuple[str, int]:
        self.calls.append(kwargs)
        self._counter += 1
        return f"ws-token-{self._counter}", 2_000_000_000 + self._counter


class WsSession:
    def __init__(
        self,
        *,
        state: str = "active",
        hls_url: str | None = None,
        whep_url: str | None = None,
        hls_url_sd: str | None = None,
        whep_url_sd: str | None = None,
        last_error: str | None = None,
        viewers: int = 1,
        protocol: str | None = None,
    ) -> None:
        self.state = state
        self.hls_url = hls_url
        self.whep_url = whep_url
        self.hls_url_sd = hls_url_sd
        self.whep_url_sd = whep_url_sd
        self.last_error = last_error
        self.viewers = viewers
        self.protocol = protocol


class WsLive:
    def __init__(self) -> None:
        self.next_session: WsSession | None = None
        self.heartbeat_ok: bool | None = None
        self.sessions: dict[str, WsSession] = {}
        self.viewer_sessions: dict[tuple[str, str], WsSession] = {}
        self.starts: list[dict[str, Any]] = []
        self.heartbeats: list[tuple[str, str]] = []
        self.stops: list[tuple[str, str]] = []

    def add_active(self, uidd: str, viewer_id: str, session: WsSession) -> None:
        self.sessions[uidd] = session
        self.viewer_sessions[(uidd, viewer_id)] = session

    async def async_start(
        self, uidd: str, viewer_id: str, *, prefer: str = "webrtc"
    ) -> WsSession:
        self.starts.append(
            {"uidd": uidd, "viewer_id": viewer_id, "prefer": prefer}
        )
        session = self.next_session or WsSession()
        self.sessions[uidd] = session
        self.viewer_sessions[(uidd, viewer_id)] = session
        return session

    async def async_heartbeat(self, uidd: str, viewer_id: str) -> bool:
        self.heartbeats.append((uidd, viewer_id))
        if self.heartbeat_ok is not None:
            return self.heartbeat_ok
        return (uidd, viewer_id) in self.viewer_sessions

    async def async_stop(self, uidd: str, viewer_id: str) -> None:
        self.stops.append((uidd, viewer_id))
        self.viewer_sessions.pop((uidd, viewer_id), None)
        if not any(key[0] == uidd for key in self.viewer_sessions):
            self.sessions.pop(uidd, None)

    def get_session(self, uidd: str) -> WsSession | None:
        return self.sessions.get(uidd)


class WsLPR:
    def __init__(self, triggers: list[dict[str, Any]] | None = None) -> None:
        self.triggers = [dict(trigger) for trigger in (triggers or [])]
        self.reload_calls = 0

    async def async_reload_triggers(self) -> None:
        self.reload_calls += 1

    def list_triggers(self) -> list[dict[str, Any]]:
        return [dict(trigger) for trigger in self.triggers]


class EventsAPI:
    """Synthetic events API that records every upstream-style query."""

    def __init__(self, events: list[dict[str, Any]] | None = None) -> None:
        self.events = events or []
        self.recent_calls: list[tuple[str, str, int, int]] = []
        self.last_calls: list[int] = []
        self.analytics_calls: list[tuple[str, str, str]] = []

    async def get_recent_events(
        self, logger: str, uidd: str, start_time: int, end_time: int
    ) -> list[dict[str, Any]]:
        self.recent_calls.append((logger, uidd, start_time, end_time))
        return list(self.events)

    async def get_last_events(self, num_events: int = 20) -> list[dict[str, Any]]:
        self.last_calls.append(num_events)
        return list(self.events)

    async def get_event_vehicle_analytics(
        self, logger: str, uidd: str, event_id: str
    ) -> list[dict[str, Any]]:
        self.analytics_calls.append((logger, uidd, event_id))
        return []


def make_ws_runtime(
    *,
    entry_id: str = FP_ENTRY,
    cameras: list[dict[str, Any]] | None = None,
    api: Any = None,
    live: Any = None,
    lpr: Any = None,
    media: Any = None,
) -> VideoloftRuntime:
    camera_list = [FP_CAM_1, FP_CAM_2] if cameras is None else cameras
    return VideoloftRuntime(
        entry_id=entry_id,
        api=api if api is not None else EventsAPI(),
        coordinator=WsCoordinator(camera_list),
        lpr=lpr,
        live=live,
        media=media if media is not None else WsMedia(),
    )


def install_runtime(hass: HomeAssistant, runtime: VideoloftRuntime) -> None:
    hass.data.setdefault(DOMAIN, {})[runtime.entry_id] = runtime


async def call_ws(client: Any, payload: dict[str, Any]) -> dict[str, Any]:
    await client.send_json_auto_id(payload)
    return await client.receive_json()


def assert_ws_error(response: dict[str, Any], code: str) -> dict[str, Any]:
    assert response["type"] == "result"
    assert response["success"] is False
    assert response["error"]["code"] == code
    assert isinstance(response["error"]["message"], str)
    return response["error"]


@pytest.fixture
async def ws_admin_client(hass: HomeAssistant, hass_ws_client: Any) -> Any:
    await ws_api_module.async_register_ws_api(hass)
    return await hass_ws_client(hass)


@pytest.fixture
async def ws_readonly_client(
    hass: HomeAssistant,
    hass_ws_client: Any,
    hass_read_only_access_token: str,
) -> Any:
    await ws_api_module.async_register_ws_api(hass)
    return await hass_ws_client(hass, hass_read_only_access_token)


@pytest.fixture
def ws_lpr_store(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    state: dict[str, Any] = {"triggers": [], "saves": 0}

    async def load_store(
        hass: HomeAssistant, entry_id: str
    ) -> list[dict[str, Any]]:
        return [dict(trigger) for trigger in state["triggers"]]

    async def save_store(
        hass: HomeAssistant, entry_id: str, triggers: list[dict[str, Any]]
    ) -> None:
        state["saves"] += 1
        state["triggers"] = [dict(trigger) for trigger in triggers]

    monkeypatch.setattr(
        ws_api_module.lpr_module,
        "async_load_triggers_store",
        load_store,
        raising=False,
    )
    monkeypatch.setattr(
        ws_api_module.lpr_module,
        "async_save_triggers_store",
        save_store,
        raising=False,
    )
    return state


async def test_ws_admin_readonly_and_unauthenticated_rejections_do_not_log_secrets(
    hass: HomeAssistant,
    ws_readonly_client: Any,
    ws_lpr_store: dict[str, Any],
    caplog: pytest.LogCaptureFixture,
) -> None:
    runtime = make_ws_runtime(lpr=WsLPR())
    install_runtime(hass, runtime)
    caplog.set_level(logging.DEBUG)

    admin_payloads = [
        {
            "type": ws_api_module.WS_LPR_ADD_TRIGGER,
            "uidd": FP_UIDD_1,
            "license_plate": SECRET_PLATE,
        },
        {"type": ws_api_module.WS_LPR_DELETE_TRIGGER, "index": 0},
        {
            "type": ws_api_module.WS_LPR_SET_TRIGGER_ENABLED,
            "index": 0,
            "enabled": True,
        },
        {"type": ws_api_module.WS_GET_DIAGNOSTICS},
    ]
    for payload in admin_payloads:
        error = assert_ws_error(
            await call_ws(ws_readonly_client, payload), "unauthorized"
        )
        assert SECRET_PLATE not in error["message"]
    assert ws_lpr_store["saves"] == 0
    assert runtime.live is None

    # Every handler must reject a missing or inactive connection user.
    import inspect

    for handler in ws_api_module._COMMAND_HANDLERS:
        original = inspect.unwrap(handler)
        for user in (
            None,
            SimpleNamespace(id="user-1", is_active=False, is_admin=True),
        ):
            errors: list[tuple[Any, ...]] = []
            connection = SimpleNamespace(
                user=user,
                send_error=lambda *args: errors.append(args),
                send_result=lambda *args: errors.append(("unexpected", *args)),
            )
            await original(
                hass, connection, {"id": 7, "type": ws_api_module.WS_GET_STATE}
            )
            assert errors == [(7, "unauthorized", "Unauthorized")]

    assert SECRET_PLATE not in caplog.text
    assert not [
        record
        for record in caplog.records
        if record.name.startswith("custom_components.videoloft")
        and SECRET_PLATE in record.getMessage()
    ]


async def test_ws_unknown_entry_id_rejected_for_every_command_without_side_effects(
    hass: HomeAssistant,
    ws_admin_client: Any,
    ws_lpr_store: dict[str, Any],
) -> None:
    api = EventsAPI()
    media = WsMedia()
    live = WsLive()
    coordinator = WsCoordinator([FP_CAM_1, FP_CAM_2])
    runtime = make_ws_runtime(api=api, media=media, live=live, lpr=WsLPR())
    runtime.coordinator = coordinator
    install_runtime(hass, runtime)

    payloads: list[dict[str, Any]] = [
        {"type": ws_api_module.WS_GET_STATE},
        {"type": ws_api_module.WS_REFRESH},
        {
            "type": ws_api_module.WS_MEDIA_TOKEN,
            "kind": "thumbnail",
            "camera_uidd": FP_UIDD_1,
        },
        {
            "type": ws_api_module.WS_LIVE_START,
            "camera_uidd": FP_UIDD_1,
            "viewer_id": "viewer-1",
        },
        {
            "type": ws_api_module.WS_LIVE_HEARTBEAT,
            "camera_uidd": FP_UIDD_1,
            "viewer_id": "viewer-1",
        },
        {
            "type": ws_api_module.WS_LIVE_STOP,
            "camera_uidd": FP_UIDD_1,
            "viewer_id": "viewer-1",
        },
        {"type": ws_api_module.WS_GET_EVENTS},
        {
            "type": ws_api_module.WS_GET_EVENT_DETAIL,
            "camera_uidd": FP_UIDD_1,
            "event_id": "evt-1",
        },
        {"type": ws_api_module.WS_LPR_LIST_TRIGGERS},
        {
            "type": ws_api_module.WS_LPR_ADD_TRIGGER,
            "uidd": FP_UIDD_1,
            "license_plate": SECRET_PLATE,
        },
        {"type": ws_api_module.WS_LPR_DELETE_TRIGGER, "index": 0},
        {
            "type": ws_api_module.WS_LPR_SET_TRIGGER_ENABLED,
            "index": 0,
            "enabled": True,
        },
        {"type": ws_api_module.WS_GET_DIAGNOSTICS},
        {"type": ws_api_module.WS_GET_DASHBOARD},
    ]
    for payload in payloads:
        response = await call_ws(
            ws_admin_client, {**payload, "entry_id": "missing-entry"}
        )
        error = assert_ws_error(response, "not_configured")
        assert SECRET_PLATE not in error["message"]

    assert coordinator.refresh_calls == 0
    assert media.calls == []
    assert live.starts == []
    assert live.heartbeats == []
    assert live.stops == []
    assert api.recent_calls == []
    assert api.last_calls == []
    assert ws_lpr_store["saves"] == 0


async def test_ws_schema_and_business_validation_redacts_secrets(
    hass: HomeAssistant,
    ws_admin_client: Any,
    ws_lpr_store: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    runtime = make_ws_runtime(lpr=WsLPR())
    install_runtime(hass, runtime)
    caplog.set_level(logging.DEBUG)

    invalid_schema = [
        {"type": ws_api_module.WS_GET_STATE, "entry_id": 123},
        {"type": ws_api_module.WS_GET_EVENTS, "limit": 0},
        {"type": ws_api_module.WS_GET_EVENTS, "limit": 201},
        {"type": ws_api_module.WS_GET_EVENTS, "limit": "10"},
        {"type": ws_api_module.WS_GET_EVENTS, "start_ms": -1},
        {"type": ws_api_module.WS_GET_EVENTS, "end_ms": -1},
        {"type": ws_api_module.WS_GET_EVENTS, "start_ms": "1"},
        {"type": ws_api_module.WS_GET_EVENTS, "labels": "person"},
        {
            "type": ws_api_module.WS_MEDIA_TOKEN,
            "kind": "bogus",
            "camera_uidd": FP_UIDD_1,
        },
        {"type": ws_api_module.WS_MEDIA_TOKEN, "kind": "thumbnail"},
        {
            "type": ws_api_module.WS_LIVE_START,
            "camera_uidd": FP_UIDD_1,
            "viewer_id": "viewer-1",
            "prefer": "rtsp",
        },
        {"type": ws_api_module.WS_LIVE_HEARTBEAT, "camera_uidd": FP_UIDD_1},
        {"type": ws_api_module.WS_LPR_ADD_TRIGGER, "license_plate": SECRET_PLATE},
        {"type": ws_api_module.WS_LPR_DELETE_TRIGGER, "index": "0"},
        {
            "type": ws_api_module.WS_LPR_SET_TRIGGER_ENABLED,
            "index": 0,
            "enabled": "yes",
        },
        {"type": ws_api_module.WS_GET_EVENT_DETAIL, "camera_uidd": FP_UIDD_1},
    ]
    for payload in invalid_schema:
        response = await call_ws(ws_admin_client, payload)
        error = assert_ws_error(response, "invalid_format")
        assert SECRET_PLATE not in error["message"]

    # Business validation errors.
    assert_ws_error(
        await call_ws(
            ws_admin_client,
            {
                "type": ws_api_module.WS_MEDIA_TOKEN,
                "kind": "thumbnail",
                "camera_uidd": "unknown.camera",
            },
        ),
        "not_found",
    )
    assert_ws_error(
        await call_ws(
            ws_admin_client,
            {
                "type": ws_api_module.WS_MEDIA_TOKEN,
                "kind": "event_thumbnail",
                "camera_uidd": FP_UIDD_1,
                "event_id": "   ",
            },
        ),
        "invalid_request",
    )
    assert_ws_error(
        await call_ws(
            ws_admin_client,
            {
                "type": ws_api_module.WS_LPR_ADD_TRIGGER,
                "uidd": FP_UIDD_1,
                "license_plate": "   ",
            },
        ),
        "invalid_request",
    )
    assert_ws_error(
        await call_ws(
            ws_admin_client,
            {
                "type": ws_api_module.WS_GET_EVENTS,
                "start_ms": 2,
                "end_ms": 1,
            },
        ),
        "invalid_request",
    )
    assert_ws_error(
        await call_ws(
            ws_admin_client,
            {
                "type": ws_api_module.WS_GET_EVENTS,
                "camera_uidds": [FP_UIDD_1, "unknown.camera"],
            },
        ),
        "not_found",
    )

    # Unexpected handler exceptions never leak input or exception text.
    async def explode(runtime: VideoloftRuntime, **kwargs: Any) -> dict[str, Any]:
        raise RuntimeError(
            f"{SECRET_URL} {SECRET_PLATE} {SECRET_PASSWORD} {SECRET_EMAIL}"
        )

    monkeypatch.setattr(
        ws_api_module.events_module, "async_get_events", explode, raising=False
    )
    error = assert_ws_error(
        await call_ws(ws_admin_client, {"type": ws_api_module.WS_GET_EVENTS}),
        "unknown_error",
    )
    assert error["message"] == "Unexpected error"
    combined = error["message"] + "\n" + caplog.text
    for secret in (
        "SECRET-QUERY",
        "private-synthetic.invalid",
        SECRET_PLATE,
        SECRET_PASSWORD,
        SECRET_EMAIL,
        UPSTREAM_TOKEN,
    ):
        assert secret not in combined
    assert "videoloft/get_events" in caplog.text


@pytest.mark.parametrize(
    "payload",
    [
        {"type": ws_api_module.WS_LPR_DELETE_TRIGGER, "index": True},
        {
            "type": ws_api_module.WS_LPR_SET_TRIGGER_ENABLED,
            "index": True,
            "enabled": False,
        },
        {"type": ws_api_module.WS_GET_EVENTS, "start_ms": True, "end_ms": 2},
        {"type": ws_api_module.WS_GET_EVENTS, "end_ms": False},
        {"type": ws_api_module.WS_GET_EVENTS, "limit": True},
    ],
)
async def test_ws_rejects_boolean_values_for_integer_fields(
    hass: HomeAssistant,
    ws_admin_client: Any,
    ws_lpr_store: dict[str, Any],
    payload: dict[str, Any],
) -> None:
    triggers = [
        {"uidd": FP_UIDD_1, "license_plate": "test-123", "enabled": True},
        {"uidd": FP_UIDD_2, "license_plate": "test-456", "enabled": True},
    ]
    ws_lpr_store["triggers"] = [dict(trigger) for trigger in triggers]
    runtime = make_ws_runtime(lpr=WsLPR(triggers))
    install_runtime(hass, runtime)
    response = await call_ws(ws_admin_client, payload)
    assert_ws_error(response, "invalid_format")
    assert ws_lpr_store["saves"] == 0
    assert ws_lpr_store["triggers"] == triggers


async def test_ws_state_dashboard_and_diagnostics_redaction(
    hass: HomeAssistant,
    ws_admin_client: Any,
    ws_readonly_client: Any,
    hass_admin_user: Any,
    hass_read_only_user: Any,
    ws_lpr_store: dict[str, Any],
) -> None:
    live = WsLive()
    live.add_active(
        FP_UIDD_1,
        "viewer-1",
        WsSession(
            state="active",
            viewers=2,
            protocol="webrtc",
            whep_url=WHEP_URL,
        ),
    )
    runtime = make_ws_runtime(
        live=live,
        lpr=WsLPR(
            [
                {
                    "uidd": FP_UIDD_1,
                    "license_plate": SECRET_PLATE,
                    "enabled": True,
                }
            ]
        ),
    )
    install_runtime(hass, runtime)
    MockConfigEntry(
        domain=DOMAIN,
        entry_id=runtime.entry_id,
        title=SECRET_EMAIL,
        data={CONF_EMAIL: SECRET_EMAIL, CONF_PASSWORD: SECRET_PASSWORD},
        options={"lpr_triggers": [{"license_plate": SECRET_PLATE}]},
    ).add_to_hass(hass)

    admin_state = await call_ws(ws_admin_client, {"type": ws_api_module.WS_GET_STATE})
    assert admin_state["success"] is True
    admin_calls = list(runtime.media.calls)
    assert admin_calls
    assert all(call["user_id"] == hass_admin_user.id for call in admin_calls)
    readonly_state = await call_ws(
        ws_readonly_client, {"type": ws_api_module.WS_GET_STATE}
    )
    assert readonly_state["success"] is True
    readonly_calls = runtime.media.calls[len(admin_calls) :]
    assert readonly_calls
    assert all(call["user_id"] == hass_read_only_user.id for call in readonly_calls)
    for response, is_admin in (
        (admin_state, True),
        (readonly_state, False),
    ):
        result = response["result"]
        serialized = json.dumps(result)
        assert SECRET_EMAIL not in serialized
        assert SECRET_PASSWORD not in serialized
        assert SECRET_PLATE not in serialized
        assert result["entries"] == [
            {"entry_id": runtime.entry_id, "title": "Videoloft"}
        ]
        assert result["user"] == {"is_admin": is_admin}
        assert all(
            call["kind"] == "thumbnail"
            and call["camera_uidd"] in (FP_UIDD_1, FP_UIDD_2)
            for call in (admin_calls if is_admin else readonly_calls)
        )

    dashboard = await call_ws(
        ws_admin_client, {"type": ws_api_module.WS_GET_DASHBOARD}
    )
    assert dashboard["success"] is True
    dash_serialized = json.dumps(dashboard["result"])
    for secret in (
        SECRET_EMAIL,
        SECRET_PASSWORD,
        SECRET_PLATE,
        "logger-synthetic.invalid",
        "wowza-synthetic.invalid",
        "edge-synthetic.invalid",
        UPSTREAM_TOKEN,
    ):
        assert secret not in dash_serialized
    assert dashboard["result"]["active_live_streams"] == 1
    assert live.starts == []

    assert_ws_error(
        await call_ws(
            ws_readonly_client, {"type": ws_api_module.WS_GET_DIAGNOSTICS}
        ),
        "unauthorized",
    )
    diag = await call_ws(
        ws_admin_client, {"type": ws_api_module.WS_GET_DIAGNOSTICS}
    )
    assert diag["success"] is True
    diag_serialized = json.dumps(diag["result"])
    for secret in (
        SECRET_EMAIL,
        SECRET_PASSWORD,
        SECRET_PLATE,
        "logger-synthetic.invalid",
        "wowza-synthetic.invalid",
        "edge-synthetic.invalid",
        UPSTREAM_TOKEN,
    ):
        assert secret not in diag_serialized
    assert live.starts == []
    assert live.heartbeats == []
    assert live.stops == []

    # HA config entry diagnostics helper redacts credentials, plates and hosts.
    entry = hass.config_entries.async_entries(DOMAIN)[0]
    result = await diagnostics_module.async_get_config_entry_diagnostics(hass, entry)
    serialized = json.dumps(result)
    for secret in (
        SECRET_EMAIL,
        SECRET_PASSWORD,
        SECRET_PLATE,
        "logger-synthetic.invalid",
        "wowza-synthetic.invalid",
        "edge-synthetic.invalid",
        UPSTREAM_TOKEN,
    ):
        assert secret not in serialized
    assert result["loaded"] is True
    assert result["options"]["lpr_trigger_count"] == 1


async def test_ws_live_start_media_token_and_event_scoping(
    hass: HomeAssistant,
    ws_admin_client: Any,
    hass_admin_user: Any,
    ws_lpr_store: dict[str, Any],
) -> None:
    live = WsLive()
    live.next_session = WsSession(
        state="active",
        whep_url=WHEP_URL,
        hls_url=HLS_URL,
        whep_url_sd=WHEP_URL_SD,
        hls_url_sd=HLS_URL_SD,
        protocol="webrtc",
    )
    api = EventsAPI()
    runtime = make_ws_runtime(api=api, live=live)
    install_runtime(hass, runtime)

    started = await call_ws(
        ws_admin_client,
        {
            "type": ws_api_module.WS_LIVE_START,
            "camera_uidd": FP_UIDD_1,
            "viewer_id": "viewer-1",
            "prefer": "hls",
            "quality": "sd",
        },
    )
    assert started["success"] is True
    result = started["result"]
    assert result["state"] == "active"
    assert result["protocol_preference"] == "hls"
    assert result["quality"] == "sd"
    assert result["qualities"] == ["hd", "sd"]
    assert result["webrtc_url"].startswith(f"{MEDIA_PREFIX}/")
    assert result["hls_url"].startswith(f"{MEDIA_PREFIX}/")
    assert "edge-synthetic.invalid" not in json.dumps(result)
    token_calls = runtime.media.calls
    assert token_calls and all(
        call["user_id"] == hass_admin_user.id
        and call["entry_id"] == runtime.entry_id
        and call["camera_uidd"] == FP_UIDD_1
        and call["viewer_id"] == "viewer-1"
        and call["ttl"] == LIVE_MEDIA_TOKEN_TTL_SECONDS
        and call["kind"] in ("live_whep", "live_hls")
        and call["quality"] == "sd"
        for call in token_calls
    )

    # media_token live requires an active viewer lease and a non-empty viewer.
    live.add_active(FP_UIDD_1, "viewer-active", WsSession(state="active"))
    ok = await call_ws(
        ws_admin_client,
        {
            "type": ws_api_module.WS_MEDIA_TOKEN,
            "kind": "live_hls",
            "camera_uidd": FP_UIDD_1,
            "viewer_id": "viewer-active",
        },
    )
    assert ok["success"] is True
    assert ok["result"]["url"].endswith("/live.m3u8")
    assert runtime.media.calls[-1]["viewer_id"] == "viewer-active"
    assert_ws_error(
        await call_ws(
            ws_admin_client,
            {
                "type": ws_api_module.WS_MEDIA_TOKEN,
                "kind": "live_hls",
                "camera_uidd": FP_UIDD_1,
                "viewer_id": "viewer-gone",
            },
        ),
        "not_active",
    )
    assert_ws_error(
        await call_ws(
            ws_admin_client,
            {
                "type": ws_api_module.WS_MEDIA_TOKEN,
                "kind": "live_whep",
                "camera_uidd": FP_UIDD_1,
            },
        ),
        "invalid_request",
    )
    assert_ws_error(
        await call_ws(
            ws_admin_client,
            {
                "type": ws_api_module.WS_MEDIA_TOKEN,
                "kind": "thumbnail",
                "camera_uidd": "unknown.camera",
            },
        ),
        "not_found",
    )
    event_response = await call_ws(
        ws_admin_client,
        {
            "type": ws_api_module.WS_MEDIA_TOKEN,
            "kind": "event_thumbnail",
            "camera_uidd": FP_UIDD_1,
            "event_id": "  evt-synthetic-1  ",
        },
    )
    assert event_response["success"] is True
    assert runtime.media.calls[-1]["event_id"] == "evt-synthetic-1"
    assert runtime.media.calls[-1]["user_id"] == hass_admin_user.id

    # Heartbeat/stop are scoped to the requested camera/viewer and honest.
    heartbeat = await call_ws(
        ws_admin_client,
        {
            "type": ws_api_module.WS_LIVE_HEARTBEAT,
            "camera_uidd": FP_UIDD_1,
            "viewer_id": "viewer-active",
        },
    )
    assert heartbeat["result"]["ok"] is True
    stop = await call_ws(
        ws_admin_client,
        {
            "type": ws_api_module.WS_LIVE_STOP,
            "camera_uidd": FP_UIDD_1,
            "viewer_id": "viewer-active",
        },
    )
    assert stop["result"] == {"ok": True}
    assert live.stops == [(FP_UIDD_1, "viewer-active")]

    # Events: unknown camera, malformed ranges, capped absurd ranges, limits.
    assert_ws_error(
        await call_ws(
            ws_admin_client,
            {
                "type": ws_api_module.WS_GET_EVENTS,
                "camera_uidds": ["unknown.camera"],
            },
        ),
        "not_found",
    )
    empty = await call_ws(
        ws_admin_client, {"type": ws_api_module.WS_GET_EVENTS, "camera_uidds": []}
    )
    assert empty["success"] is True
    assert empty["result"]["events"] == []
    assert api.recent_calls == []

    end_ms = 2_000_000_000_000
    capped = await call_ws(
        ws_admin_client,
        {
            "type": ws_api_module.WS_GET_EVENTS,
            "camera_uidds": [FP_UIDD_1],
            "start_ms": 1,
            "end_ms": end_ms,
            "limit": 10,
        },
    )
    assert capped["success"] is True
    assert len(api.recent_calls) == 1
    logger, uidd, start, end = api.recent_calls[-1]
    assert logger == FP_CAM_1["logger"]
    assert uidd == FP_UIDD_1
    assert end == end_ms
    assert start == end_ms - 31 * 24 * 60 * 60 * 1000
    assert end - start <= 31 * 24 * 60 * 60 * 1000

    # Direct events helper clamps huge limits and returns empty for limit <= 0.
    api.recent_calls.clear()
    api.events = [
        {
            "alert": f"evt-{index}",
            "startt": 1_700_000_000_000 + index,
            "uidd": FP_UIDD_1,
            "labels": ["Motion"],
        }
        for index in range(201)
    ]
    clamped = await events_module.async_get_events(
        runtime,
        camera_uidds=[FP_UIDD_1],
        start_ms=1_700_000_000_000,
        end_ms=1_700_000_010_000,
        limit=10**9,
        user_id=hass_admin_user.id,
    )
    assert len(clamped["events"]) == EVENT_MAX_LIMIT
    assert clamped["truncated"] is True
    for limit_value in (0, -5):
        api.recent_calls.clear()
        empty_result = await events_module.async_get_events(
            runtime,
            camera_uidds=[FP_UIDD_1],
            start_ms=1_700_000_000_000,
            end_ms=1_700_000_010_000,
            limit=limit_value,
            user_id=hass_admin_user.id,
        )
        assert empty_result["events"] == []
        assert api.recent_calls == []


async def test_events_non_positive_timestamps_never_query_epoch_or_negative(
    hass: HomeAssistant,
    ws_admin_client: Any,
    ws_lpr_store: dict[str, Any],
) -> None:
    api = EventsAPI()
    runtime = make_ws_runtime(api=api)
    install_runtime(hass, runtime)
    response = await call_ws(
        ws_admin_client,
        {
            "type": ws_api_module.WS_GET_EVENTS,
            "camera_uidds": [FP_UIDD_1],
            "start_ms": 0,
            "end_ms": 0,
        },
    )
    assert response["success"] is True
    await events_module.async_get_events(
        runtime,
        camera_uidds=[FP_UIDD_1],
        start_ms=1_700_000_000_000,
        end_ms=-5,
        user_id="user-1",
    )
    assert api.recent_calls
    for _logger, _uidd, start, end in api.recent_calls:
        assert start > 0
        assert end > 0
        assert end >= start
        assert end - start <= 31 * 24 * 60 * 60 * 1000


# ---------------------------------------------------------------------------
# Services security
# ---------------------------------------------------------------------------


class ServiceAPI(FakeMediaAPI):
    def __init__(self) -> None:
        super().__init__()
        self.clip = b"SYNTHETIC-MP4-BYTES"
        self.clip_calls: list[tuple[str, str, str, int, int]] = []
        self.last_events: list[dict[str, Any]] = []

    async def download_event_clip(
        self,
        logger: str,
        uidd: str,
        stream_name: str,
        start_ms: int,
        end_ms: int,
    ) -> bytes | None:
        self.clip_calls.append((logger, uidd, stream_name, start_ms, end_ms))
        return self.clip

    async def get_last_events(self, num_events: int = 20) -> list[dict[str, Any]]:
        return list(self.last_events)

    async def get_event_vehicle_analytics(
        self, logger: str, uidd: str, event_id: str
    ) -> list[dict[str, Any]]:
        return []


async def test_services_snapshot_and_download_event_sanitise_paths_and_fail_safely(
    hass: HomeAssistant,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    monkeypatch.setattr(hass.config, "config_dir", str(tmp_path))
    caplog.set_level(logging.DEBUG)
    api = ServiceAPI()
    api.last_events = [
        {
            "alert": "evt-service-1",
            "startt": 1_700_000_000_000,
            "endt": 1_700_000_005_000,
            "uidd": UIDD,
            "labels": ["Person"],
        }
    ]
    runtime = make_runtime(api=api)
    install_runtime(hass, runtime)
    await services_module.async_register_services(hass)

    snap = await hass.services.async_call(
        DOMAIN,
        services_module.SERVICE_SNAPSHOT,
        {
            "camera_uidd": UIDD,
            "filename": "../../escape/../../snapshot.jpg",
        },
        blocking=True,
        return_response=True,
    )
    assert snap["path"].startswith("/media/videoloft/snapshots/")
    assert "/../" not in snap["path"]
    snap_name = snap["path"].rsplit("/", 1)[-1]
    assert "/" not in snap_name and "\\" not in snap_name
    snap_dir = (tmp_path / "media" / "videoloft" / "snapshots").resolve()
    snap_file = (snap_dir / snap_name).resolve()
    assert snap_file.parent == snap_dir
    assert snap_file.is_file()
    assert snap_file.read_bytes() == api.thumbnail
    assert list(tmp_path.rglob("*.jpg")) == [snap_file]

    clip = await hass.services.async_call(
        DOMAIN,
        services_module.SERVICE_DOWNLOAD_EVENT,
        {
            "camera_uidd": UIDD,
            "event_id": "evt-service-1",
            "filename": "../../escape/../../clip",
        },
        blocking=True,
        return_response=True,
    )
    assert clip["path"].startswith("/media/videoloft/clips/")
    assert "/../" not in clip["path"]
    clip_name = clip["path"].rsplit("/", 1)[-1]
    assert clip_name.endswith(".mp4")
    assert "/" not in clip_name and "\\" not in clip_name
    clip_dir = (tmp_path / "media" / "videoloft" / "clips").resolve()
    clip_file = (clip_dir / clip_name).resolve()
    assert clip_file.parent == clip_dir
    assert clip_file.is_file()
    assert clip_file.read_bytes() == api.clip
    assert api.clip_calls == [
        (
            CAMERA["logger"],
            UIDD,
            CAMERA["recordedStreamName"],
            1_700_000_000_000,
            1_700_000_005_000,
        )
    ]
    # Filename input is never passed to the API or treated as a URL.
    assert all("escape" not in str(call) for call in api.clip_calls)

    # Missing camera / missing event / missing clip range raise safe errors.
    with pytest.raises(HomeAssistantError, match="Camera not found"):
        await hass.services.async_call(
            DOMAIN,
            services_module.SERVICE_SNAPSHOT,
            {"camera_uidd": "unknown.camera"},
            blocking=True,
            return_response=True,
        )
    assert len(api.thumb_calls) == 1

    api.last_events = []
    with pytest.raises(HomeAssistantError, match="Event not found"):
        await hass.services.async_call(
            DOMAIN,
            services_module.SERVICE_DOWNLOAD_EVENT,
            {"camera_uidd": UIDD, "event_id": "missing-event"},
            blocking=True,
            return_response=True,
        )
    assert api.clip_calls == [
        (
            CAMERA["logger"],
            UIDD,
            CAMERA["recordedStreamName"],
            1_700_000_000_000,
            1_700_000_005_000,
        )
    ]

    # Missing runtime raises cleanly and writes nothing.
    hass.data.pop(DOMAIN, None)
    with pytest.raises(HomeAssistantError, match="not configured"):
        await hass.services.async_call(
            DOMAIN,
            services_module.SERVICE_SNAPSHOT,
            {"camera_uidd": UIDD},
            blocking=True,
            return_response=True,
        )
    assert SECRET_URL not in caplog.text
    assert UPSTREAM_TOKEN not in caplog.text
    assert SECRET_PASSWORD not in caplog.text


# ---------------------------------------------------------------------------
# Config flow / reauth / options
# ---------------------------------------------------------------------------


def _enable_dependencies(hass: HomeAssistant) -> None:
    hass.config.components.update(
        {"http", "frontend", "panel_custom", "websocket_api"}
    )


async def test_config_flow_and_reauth_no_credential_logging_and_data_preserved(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    _enable_dependencies(hass)
    caplog.set_level(logging.DEBUG)
    instances: list[Any] = []

    class FakeAPI:
        def __init__(self, email: str, password: str, hass: Any) -> None:
            self.email = email
            self.password = password
            self.hass = hass
            self.closed = False
            instances.append(self)

        async def authenticate(self) -> str:
            return "synthetic-flow-token"

        async def close(self) -> None:
            self.closed = True

    monkeypatch.setattr(config_flow_module, "VideoloftAPI", FakeAPI)
    result = await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": SOURCE_USER}
    )
    result = await hass.config_entries.flow.async_configure(
        result["flow_id"],
        {CONF_EMAIL: f" {SECRET_EMAIL} ", CONF_PASSWORD: SECRET_PASSWORD},
    )
    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["data"] == {
        CONF_EMAIL: SECRET_EMAIL,
        CONF_PASSWORD: SECRET_PASSWORD,
    }
    assert instances[-1].closed is True
    assert SECRET_PASSWORD not in caplog.text
    integration_text = "\n".join(
        record.getMessage()
        for record in caplog.records
        if record.name.startswith("custom_components.videoloft")
    )
    assert SECRET_EMAIL not in integration_text
    assert SECRET_PASSWORD not in integration_text

    # Unexpected errors log only the exception type, never credential text.
    failure_instances: list[Any] = []

    class FailingAPI(FakeAPI):
        async def authenticate(self) -> str:
            raise RuntimeError(
                f"{SECRET_PASSWORD} {SECRET_URL} {SECRET_PLATE}"
            )

    monkeypatch.setattr(config_flow_module, "VideoloftAPI", FailingAPI)
    # Use a distinct email so already_configured does not abort first.
    fail = await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": SOURCE_USER}
    )
    fail = await hass.config_entries.flow.async_configure(
        fail["flow_id"],
        {CONF_EMAIL: "other-synthetic@example.invalid", CONF_PASSWORD: SECRET_PASSWORD},
    )
    assert fail["type"] is FlowResultType.FORM
    assert fail["errors"] == {"base": "unknown"}
    combined = caplog.text
    for secret in (SECRET_PASSWORD, "SECRET-QUERY", SECRET_PLATE):
        assert secret not in combined

    # Reauth updates credentials for the existing entry, preserves other data
    # and options, and never logs the password.
    entry = MockConfigEntry(
        domain=DOMAIN,
        data={
            CONF_EMAIL: SECRET_EMAIL,
            CONF_PASSWORD: "old-synthetic-password",
            "extra": "keep-me",
        },
        options={
            LPR_TRIGGER_STORAGE_KEY: [
                {"uidd": UIDD, "license_plate": "TEST-999", "enabled": True}
            ],
            "idle_timeout": 25,
        },
        unique_id=SECRET_EMAIL,
        version=1,
    )
    entry.add_to_hass(hass)
    monkeypatch.setattr(config_flow_module, "VideoloftAPI", FakeAPI)
    reauth = await hass.config_entries.flow.async_init(
        DOMAIN,
        context={"source": "reauth", "entry_id": entry.entry_id},
        data=entry.data,
    )
    reauth = await hass.config_entries.flow.async_configure(
        reauth["flow_id"],
        {CONF_EMAIL: SECRET_EMAIL, CONF_PASSWORD: "new-synthetic-password"},
    )
    assert reauth["type"] is FlowResultType.ABORT
    assert reauth["reason"] == "reauth_successful"
    assert entry.data == {
        CONF_EMAIL: SECRET_EMAIL,
        CONF_PASSWORD: "new-synthetic-password",
        "extra": "keep-me",
    }
    assert entry.options == {
        LPR_TRIGGER_STORAGE_KEY: [
            {"uidd": UIDD, "license_plate": "TEST-999", "enabled": True}
        ],
        "idle_timeout": 25,
    }
    assert "new-synthetic-password" not in caplog.text
    assert "old-synthetic-password" not in caplog.text

    # Failed reauth leaves stored credentials untouched.
    class FailingReauthAPI(FakeAPI):
        async def authenticate(self) -> str:
            raise config_flow_module.VideoloftApiAuthError("bad")

    monkeypatch.setattr(config_flow_module, "VideoloftAPI", FailingReauthAPI)
    failed = await hass.config_entries.flow.async_init(
        DOMAIN,
        context={"source": "reauth", "entry_id": entry.entry_id},
        data=entry.data,
    )
    failed = await hass.config_entries.flow.async_configure(
        failed["flow_id"],
        {CONF_EMAIL: SECRET_EMAIL, CONF_PASSWORD: "wrong-password"},
    )
    assert failed["type"] is FlowResultType.FORM
    assert failed["errors"] == {"base": "invalid_auth"}
    assert entry.data[CONF_PASSWORD] == "new-synthetic-password"


async def test_reauth_email_change_updates_unique_id(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _enable_dependencies(hass)
    instances: list[Any] = []

    class FakeAPI:
        def __init__(self, email: str, password: str, hass: Any) -> None:
            instances.append((email, password))
            self.closed = False

        async def authenticate(self) -> str:
            return "synthetic-flow-token"

        async def close(self) -> None:
            self.closed = True

    monkeypatch.setattr(config_flow_module, "VideoloftAPI", FakeAPI)
    entry = MockConfigEntry(
        domain=DOMAIN,
        data={CONF_EMAIL: "old-synthetic@example.invalid", CONF_PASSWORD: "old"},
        unique_id="old-synthetic@example.invalid",
        version=1,
    )
    entry.add_to_hass(hass)
    result = await hass.config_entries.flow.async_init(
        DOMAIN,
        context={"source": "reauth", "entry_id": entry.entry_id},
        data=entry.data,
    )
    result = await hass.config_entries.flow.async_configure(
        result["flow_id"],
        {
            CONF_EMAIL: "new-synthetic@example.invalid",
            CONF_PASSWORD: "new-password",
        },
    )
    assert result["type"] is FlowResultType.ABORT
    assert entry.data[CONF_EMAIL] == "new-synthetic@example.invalid"
    assert entry.unique_id == "new-synthetic@example.invalid"


async def test_options_flow_enforces_bounds_and_rejects_invalid_values(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _enable_dependencies(hass)
    entry = MockConfigEntry(
        domain=DOMAIN,
        data={CONF_EMAIL: SECRET_EMAIL, CONF_PASSWORD: SECRET_PASSWORD},
        options={
            LPR_TRIGGER_STORAGE_KEY: [],
            "idle_timeout": 20,
            "protocol": "webrtc",
            "event_poll_interval": 60,
        },
        unique_id=SECRET_EMAIL,
        version=1,
    )
    entry.add_to_hass(hass)
    saves: list[Any] = []

    async def load_store(hass: HomeAssistant, entry_id: str) -> list[Any]:
        return []

    async def save_store(
        hass: HomeAssistant, entry_id: str, triggers: list[Any]
    ) -> None:
        saves.append((entry_id, list(triggers)))

    monkeypatch.setattr(
        lpr_module, "async_load_triggers_store", load_store, raising=False
    )
    monkeypatch.setattr(
        lpr_module, "async_save_triggers_store", save_store, raising=False
    )

    for bad_input in (
        {"idle_timeout": 4},
        {"idle_timeout": 301},
        {"event_poll_interval": 29},
        {"event_poll_interval": 601},
        {"protocol": "rtsp"},
    ):
        flow = await hass.config_entries.options.async_init(entry.entry_id)
        with pytest.raises(InvalidData):
            await hass.config_entries.options.async_configure(
                flow["flow_id"], bad_input
            )
        assert saves == []
        assert entry.options["idle_timeout"] == 20

    flow = await hass.config_entries.options.async_init(entry.entry_id)
    good = await hass.config_entries.options.async_configure(
        flow["flow_id"],
        {"idle_timeout": 5, "protocol": "hls", "event_poll_interval": 30},
    )
    assert good["type"] is FlowResultType.CREATE_ENTRY
    assert good["data"]["idle_timeout"] == 5
    assert good["data"]["protocol"] == "hls"
    assert good["data"]["event_poll_interval"] == 30
    assert saves == [(entry.entry_id, [])]


# ---------------------------------------------------------------------------
# LPR / event privacy
# ---------------------------------------------------------------------------


class LprAPI:
    def __init__(self, detections: list[dict[str, Any]]) -> None:
        self.detections = detections
        self.detect_calls: list[tuple[list[str], int, int]] = []

    async def get_vehicle_detections(
        self, uidds: list[str], start_time: int, limit: int = 10
    ) -> list[dict[str, Any]]:
        self.detect_calls.append((list(uidds), start_time, limit))
        return list(self.detections)


async def test_lpr_snapshot_url_is_signed_scoped_and_plate_never_logged(
    hass: HomeAssistant,
    caplog: pytest.LogCaptureFixture,
) -> None:
    base = 1_700_000_000_000
    api = LprAPI(
        [
            {
                "vehicleId": "vehicle-sec-1",
                "uidd": UIDD,
                "licencePlate": SECRET_PLATE,
                "stillTimeMs": base,
                "eventId": "evt-lpr-1",
                "alertid": "alert-lpr-1",
            }
        ]
    )
    runtime = make_runtime(api=api, cameras=[CAMERA])
    coordinator = lpr_module.LPRCoordinator(
        hass,
        runtime,
        clear_delay=10,
        clock=lambda: base / 1000.0,
    )
    try:
        caplog.set_level(logging.DEBUG)
        await coordinator.async_setup()
        await coordinator.async_add_trigger(UIDD, license_plate=SECRET_PLATE)
        await coordinator.async_refresh()
        matched = coordinator.matched_event
        assert matched is not None
        assert matched[ATTR_LICENSE_PLATE] == SECRET_PLATE.lower()
        snapshot_url = matched["snapshot_url"]
        assert isinstance(snapshot_url, str)
        assert snapshot_url.startswith(f"{MEDIA_PREFIX}/")
        assert snapshot_url.endswith("/event-thumb")
        assert "logger-synthetic.invalid" not in snapshot_url
        assert UPSTREAM_TOKEN not in snapshot_url
        token = snapshot_url[len(MEDIA_PREFIX) + 1 :].split("/", 1)[0]
        claims = runtime.media.verify(token)
        assert claims["kind"] == KIND_EVENT_THUMBNAIL
        assert claims["sub"] == "lpr-sensor"
        assert claims["entry"] == ENTRY_ID
        assert claims["cam"] == UIDD
        assert claims["eid"] == "evt-lpr-1"
        integration_logs = "\n".join(
            record.getMessage()
            for record in caplog.records
            if record.name.startswith("custom_components.videoloft")
        )
        assert SECRET_PLATE not in integration_logs
        assert SECRET_PLATE.lower() not in integration_logs
        assert token not in integration_logs
    finally:
        await coordinator.async_cleanup()


async def test_event_bus_payload_never_includes_media_tokens_or_private_urls(
    hass: HomeAssistant,
) -> None:
    base = 1_700_000_000_000

    class EventAPI:
        def __init__(self) -> None:
            self.rows: list[dict[str, Any]] = [
                {
                    "alert": "evt-seed",
                    "startt": base,
                    "uidd": UIDD,
                    "labels": ["Motion"],
                }
            ]

        async def get_last_events(self, num_events: int = 20) -> list[dict[str, Any]]:
            return list(self.rows)

    api = EventAPI()
    runtime = make_runtime(api=api, cameras=[CAMERA])
    hass.data.setdefault(DOMAIN, {})[ENTRY_ID] = runtime
    entry = MockConfigEntry(
        domain=DOMAIN, entry_id=ENTRY_ID, title="Videoloft", data={}
    )
    captured: list[Any] = []
    await event_module.async_setup_entry(hass, entry, captured.extend)
    platform = MockEntityPlatform(hass, domain=DOMAIN, platform_name="event")
    await platform.async_add_entities(captured)
    fired: list[Any] = []

    @callback
    def _capture(event: Any) -> None:
        fired.append(event)

    hass.bus.async_listen(EVENT_BUS_EVENT, _capture)
    api.rows = [
        {
            "alert": "evt-seed",
            "startt": base,
            "uidd": UIDD,
            "labels": ["Motion"],
        },
        {
            "alert": "evt-new",
            "startt": base + 1000,
            "endt": base + 2000,
            "uidd": UIDD,
            "labels": ["Vehicle"],
        },
    ]
    await captured[0].coordinator.async_refresh()
    assert len(fired) == 1
    data = fired[0].data
    assert data == {
        "event_id": "evt-new",
        "camera_uidd": UIDD,
        "camera_name": CAMERA["phonename"],
        "start_ms": base + 1000,
        "end_ms": base + 2000,
        "duration_ms": 1000,
        "labels": ["vehicle"],
        "event_type": "vehicle",
        "event_types": ["vehicle"],
    }
    serialized = json.dumps(data)
    for forbidden in (
        "thumbnail",
        "token",
        MEDIA_PREFIX,
        "clip",
        "recording_url",
        "snapshot",
        "logger",
        "logger-synthetic.invalid",
        UPSTREAM_TOKEN,
    ):
        assert forbidden not in serialized
    await runtime.extra["cleanups"][0]()
    platform.async_shutdown()


# ---------------------------------------------------------------------------
# Camera / WebRTC provider on-demand guarantees
# ---------------------------------------------------------------------------


async def test_camera_stream_source_and_webrtc_support_inspection_never_start_live(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Minimal optional camera dependency shim used by local test venv.
    try:
        import turbojpeg  # noqa: F401
    except ImportError:
        import types

        module = types.ModuleType("turbojpeg")

        class TurboJPEG:
            def __init__(self, *args: Any, **kwargs: Any) -> None:
                pass

        module.TurboJPEG = TurboJPEG
        sys.modules["turbojpeg"] = module

    live = FakeLive()
    signer = MediaTokenSigner(secret=SECRET)
    runtime = make_runtime(live=live, signer=signer, cameras=[CAMERA])
    hass.data.setdefault(DOMAIN, {})[ENTRY_ID] = runtime
    captured: list[Any] = []
    await camera_module.async_setup_entry(
        hass, SimpleNamespace(entry_id=ENTRY_ID), captured.extend
    )
    entity = captured[0]
    entity.hass = hass
    monkeypatch.setattr(camera_module, "get_url", lambda hass: "https://ha.example")

    url = await entity.stream_source()
    assert url is not None
    assert live.start_calls == []
    token = url[len("https://ha.example/api/videoloft/media/") :].split("/", 1)[0]
    claims = signer.verify(token)
    assert claims["kind"] == KIND_LIVE_HLS
    assert claims["viewer"] == f"ha_native:{UIDD}"
    assert claims["cam"] == UIDD
    assert claims["entry"] == ENTRY_ID

    provider = webrtc_module.VideoloftWebRTCProvider(hass)
    assert provider.async_is_supported(url) is True
    assert live.start_calls == []
    assert provider.async_is_supported("https://ha.example/api/other/live.m3u8") is False


async def test_webrtc_provider_rejects_foreign_host_stream_sources(
    hass: HomeAssistant,
) -> None:
    provider = webrtc_module.VideoloftWebRTCProvider(hass)
    assert (
        provider.async_is_supported(
            "https://evil.invalid/stream?next=/api/videoloft/media/token/live.m3u8"
        )
        is False
    )
    assert (
        provider.async_is_supported(
            "https://evil.invalid/api/videoloft/media/token/live.m3u8"
        )
        is False
    )


# ---------------------------------------------------------------------------
# Panel frontend static and headless escaping checks
# ---------------------------------------------------------------------------

PANEL_DIR = (
    Path(__file__).resolve().parents[1]
    / "custom_components"
    / "videoloft"
    / "panel"
)


def test_panel_js_has_no_unsafe_dom_sinks_or_external_cdn() -> None:
    """Panel JS avoids script sinks, untrusted innerHTML and external CDNs."""
    js_files = [
        path
        for path in sorted(PANEL_DIR.rglob("*.js"))
        if "vendor" not in path.parts
    ]
    css_files = [
        path
        for path in sorted(PANEL_DIR.rglob("*.css"))
        if "vendor" not in path.parts
    ]
    assert js_files and css_files

    forbidden_sinks = [
        r"insertAdjacentHTML\s*\(",
        r"outerHTML\s*=",
        r"document\.write\s*\(",
        r"\beval\s*\(",
        r"new\s+Function\s*\(",
        r"srcdoc\s*=",
        r"setHTMLUnsafe\s*\(",
        r"javascript\s*:",
    ]
    allowed_hosts = (
        "http://localhost",
        "https://localhost",
        "https://app.videoloft.com",
        "http://www.w3.org/2000/svg",
    )
    cdn_markers = (
        "cdn.",
        "unpkg.",
        "cdnjs.",
        "jsdelivr",
        "googleapis",
        "gstatic",
        "cloudflare",
        "esm.sh",
        "skypack",
    )
    for path in js_files:
        text = path.read_text(encoding="utf-8")
        for pattern in forbidden_sinks:
            assert not re.search(pattern, text), f"{path.name} matched {pattern}"

        for line in text.splitlines():
            if "innerHTML" not in line:
                continue
            # Only constant/local icon SVG markup may ever be assigned to
            # innerHTML; never a value derived from camera/event/trigger data.
            rhs = line.split("innerHTML", 1)[1]
            assert any(
                marker in rhs for marker in ("ICONS", "markup", "defaultIcon", "<svg")
            ), f"Unexpected innerHTML sink in {path.name}: {line.strip()}"

        for match in re.finditer(r"https?://[^\s\"'`)]+", text):
            url = match.group(0)
            assert any(url.startswith(host) for host in allowed_hosts), (
                f"Unexpected external URL in {path.name}: {url}"
            )
        lower = text.lower()
        for marker in cdn_markers:
            assert marker not in lower, f"CDN reference {marker} in {path.name}"

    for path in css_files:
        text = path.read_text(encoding="utf-8")
        assert "@import" not in text
        assert not re.search(r"url\(\s*['\"]?https?://", text, re.IGNORECASE)
        for match in re.finditer(r"https?://[^\s\"'`)]+", text):
            url = match.group(0)
            assert any(url.startswith(host) for host in allowed_hosts), (
                f"Unexpected external URL in {path.name}: {url}"
            )


def _playwright_paths() -> tuple[str | None, Path | None, Path | None]:
    node = shutil.which("node")
    default_module = (
        Path.home()
        / ".npm/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs"
    )
    module_env = os.environ.get("PLAYWRIGHT_MODULE")
    if module_env:
        playwright_module = Path(module_env.removeprefix("file://"))
    else:
        playwright_module = default_module
    chromium = Path(
        os.environ.get(
            "CHROMIUM_PATH",
            str(
                Path.home()
                / ".cache/ms-playwright/chromium-1255/chrome-linux64/chrome"
            ),
        )
    )
    if not node or not playwright_module.is_file() or not chromium.is_file():
        return None, None, None
    return node, playwright_module, chromium


def test_panel_renders_untrusted_camera_event_trigger_text_as_literal(
    tmp_path: Path,
) -> None:
    """Headless Playwright: HTML payloads in names render as text, never execute."""
    node, playwright_module, chromium = _playwright_paths()
    if node is None or playwright_module is None or chromium is None:
        pytest.skip("Playwright/Chromium not available in this environment")

    repo_root = Path(__file__).resolve().parents[1]
    mock_hass = repo_root / "tools" / "panel-harness" / "mock-hass.mjs"
    fixtures = repo_root / "tools" / "panel-harness" / "fixtures.mjs"
    if not mock_hass.is_file() or not fixtures.is_file():
        pytest.skip("Panel harness modules are unavailable")

    script = tmp_path / "panel_xss_check.mjs"
    script.write_text(
        f"""
import fs from "node:fs";
import path from "node:path";
import {{ pathToFileURL }} from "node:url";

const PANEL_DIR = {json.dumps(str(PANEL_DIR))};
const CHROMIUM = {json.dumps(str(chromium))};
const mockHassUrl = pathToFileURL({json.dumps(str(mock_hass))}).href;
const fixturesUrl = pathToFileURL({json.dumps(str(fixtures))}).href;
const playwrightUrl = pathToFileURL({json.dumps(str(playwright_module))}).href;

let chromium;
try {{
  const mod = await import(playwrightUrl);
  chromium = mod.chromium;
}} catch (error) {{
  console.log("PLAYWRIGHT_UNAVAILABLE:" + String(error));
  process.exit(3);
}}
const {{ buildPageHtml }} = await import(mockHassUrl);
const {{ baseConfig, makeCameras, makeEvents }} = await import(fixturesUrl);

const payload = '<img src=x onerror="window.__xss=(window.__xss||0)+1">"><script>window.__xss=3</script>';
const cameras = makeCameras(2, "entry-1").map((camera) => ({{
  ...camera,
  online: false,
  status: "offline",
  capabilities: {{ ...camera.capabilities, mainstream_live: false }},
}}));
cameras[0] = {{
  ...cameras[0],
  name: payload,
  model: payload,
  tags: [payload],
}};
const events = makeEvents(cameras, {{ count: 2 }}).map((event) => ({{
  ...event,
  camera_name: payload,
  labels: [payload],
}}));
const triggers = [{{
  uidd: cameras[0].uidd,
  license_plate: payload,
  make: payload,
  model: payload,
  color: payload,
  enabled: true,
}}];
const config = baseConfig({{
  cameras,
  events,
  triggers,
  supported_labels: [payload],
  isAdmin: true,
}});

let browser;
try {{
  browser = await chromium.launch({{
    headless: true,
    executablePath: CHROMIUM,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  }});
}} catch (error) {{
  console.log("PLAYWRIGHT_UNAVAILABLE:" + String(error));
  process.exit(3);
}}

const MIME = {{
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
}};

try {{
  const context = await browser.newContext({{ viewport: {{ width: 1280, height: 900 }} }});
  const page = await context.newPage();
  const errors = [];
  const external = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("console", (message) => {{
    if (message.type() === "error") errors.push(message.text());
  }});
  page.on("request", (request) => {{
    const url = request.url();
    if (/^https?:/i.test(url) && !url.startsWith("http://vl.test/")) external.push(url);
  }});
  await page.route("http://vl.test/**", async (route) => {{
    const request = route.request();
    const url = new URL(request.url());
    const pathname = url.pathname;
    if (pathname === "/") {{
      return route.fulfill({{
        status: 200,
        contentType: "text/html; charset=utf-8",
        body: buildPageHtml({{ config, theme: "dark", appearance: null }}),
      }});
    }}
    if (pathname === "/favicon.ico") return route.fulfill({{ status: 204, body: "" }});
    if (pathname.startsWith("/videoloft_panel/")) {{
      let relative;
      try {{
        relative = decodeURIComponent(pathname.slice("/videoloft_panel/".length));
      }} catch {{
        return route.fulfill({{ status: 400, body: "bad path" }});
      }}
      const file = path.resolve(PANEL_DIR, relative);
      if (!file.startsWith(PANEL_DIR + path.sep) && file !== PANEL_DIR) {{
        return route.fulfill({{ status: 404, body: "not found" }});
      }}
      if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {{
        return route.fulfill({{ status: 404, body: "not found" }});
      }}
      return route.fulfill({{
        status: 200,
        contentType: MIME[path.extname(file)] || "application/octet-stream",
        body: fs.readFileSync(file),
      }});
    }}
    if (pathname.startsWith("/api/videoloft/media/")) {{
      return route.fulfill({{
        status: 200,
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="36"></svg>',
      }});
    }}
    return route.fulfill({{ status: 404, body: "not found" }});
  }});
  await page.goto("http://vl.test/", {{ waitUntil: "domcontentloaded" }});
  await page.waitForFunction(() => Boolean(window.__harness && window.__harness.panel && window.__harness.panel.hass), null, {{ timeout: 9000 }});
  await page.waitForTimeout(350);

  const inspect = async (stage) => page.evaluate((stageName) => {{
    const shadow = (window.__harness && window.__harness.shadow) || document;
    const bad = Array.from(
      shadow.querySelectorAll("img[src='x'], script, iframe, object, embed, [onerror]"),
    );
    return {{
      stage: stageName,
      text: shadow.textContent || "",
      badCount: bad.length,
      badTags: bad.map((node) => node.tagName),
      xss: window.__xss || 0,
    }};
  }}, stage);

  const stages = [];
  stages.push(await inspect("live"));

  await page.locator('[data-testid="tab-events"]').click({{ timeout: 6000 }});
  await page.waitForSelector('[data-testid="events-view"]:not([hidden])', {{ timeout: 7000 }});
  await page.waitForTimeout(450);
  stages.push(await inspect("events"));

  // Automations view is a standalone ES module; mount it with a synthetic
  // client carrying the same HTML payload in trigger fields and camera names.
  const automationsStage = await page.evaluate(async (payloadText) => {{
    const mod = await import("/videoloft_panel/automations.js");
    const host = document.createElement("div");
    host.id = "automations-security-host";
    document.body.appendChild(host);
    const client = {{
      async listTriggers() {{
        return {{
          triggers: [{{
            uidd: "100.1",
            license_plate: payloadText,
            make: payloadText,
            model: payloadText,
            color: payloadText,
            enabled: true,
          }}],
          cameras: [{{ uidd: "100.1", name: payloadText }}],
          editable: true,
        }};
      }},
      async addTrigger() {{ return {{ triggers: [] }}; }},
      async deleteTrigger() {{ return {{ triggers: [] }}; }},
      async setTriggerEnabled() {{ return {{ triggers: [] }}; }},
    }};
    const ctx = {{
      isAdmin: () => true,
      openUrl: () => false,
      showToast: () => undefined,
    }};
    const view = mod.createAutomationsView(client, ctx);
    host.appendChild(view.element);
    await view.activate();
    await new Promise((resolve) => setTimeout(resolve, 400));
    const bad = Array.from(
      host.querySelectorAll("img[src='x'], script, iframe, object, embed, [onerror]"),
    );
    return {{
      stage: "automations",
      text: host.textContent || "",
      badCount: bad.length,
      badTags: bad.map((node) => node.tagName),
      xss: window.__xss || 0,
    }};
  }}, payload);
  stages.push(automationsStage);

  console.log(JSON.stringify({{ stages, errors, external }}));
  await browser.close();
}} catch (error) {{
  try {{ await browser.close(); }} catch {{}}
  console.error(String((error && error.stack) || error));
  process.exit(1);
}}
""",
        encoding="utf-8",
    )
    completed = subprocess.run(
        [node, str(script)],
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    if completed.returncode == 3 or "PLAYWRIGHT_UNAVAILABLE" in completed.stdout:
        pytest.skip(f"Playwright unavailable: {completed.stdout.strip()[:300]}")
    assert completed.returncode == 0, completed.stderr or completed.stdout
    payload_lines = [
        line for line in completed.stdout.strip().splitlines() if line.startswith("{")
    ]
    assert payload_lines, completed.stdout
    result = json.loads(payload_lines[-1])
    assert result["errors"] == []
    assert result["external"] == []
    for stage in result["stages"]:
        assert stage["xss"] == 0, stage
        assert stage["badCount"] == 0, f"{stage['stage']} injected: {stage['badTags']}"
        assert "<img src=x onerror=" in stage["text"], stage["stage"]
        assert "<script>window.__xss=3</script>" in stage["text"], stage["stage"]
