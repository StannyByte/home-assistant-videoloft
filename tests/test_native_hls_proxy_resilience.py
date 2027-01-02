"""Synthetic native HLS proxy, playlist rewrite and session recovery tests.

All cameras, hosts, tokens, playlists and media bytes in this file are invented.
"""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
import inspect
import logging
from types import SimpleNamespace
from typing import Any
from urllib.parse import urlsplit

import pytest

from homeassistant.setup import async_setup_component

from custom_components.videoloft import live as live_module
from custom_components.videoloft import media as media_module
from custom_components.videoloft import media_views as views_module
from custom_components.videoloft.const import DOMAIN
from custom_components.videoloft.live import LiveSessionInfo, LiveSessionManager
from custom_components.videoloft.media import (
    KIND_LIVE_HLS,
    KIND_LIVE_WHEP,
    MEDIA_PREFIX,
    MediaTokenSigner,
    media_path,
)
from custom_components.videoloft.media_views import (
    PlaylistError,
    async_register_media_views,
    rewrite_hls_playlist,
)
from custom_components.videoloft.runtime import VideoloftRuntime

ENTRY_ID = "entry-proxy"
SECRET = b"synthetic-proxy-resilience-secret-32!"
UPSTREAM_TOKEN = "synthetic-upstream-token"
OLD_TOKEN = "synthetic-old-token"
NEW_TOKEN = "synthetic-new-token"

BASE_CAMERA: dict[str, Any] = {
    "uid": "owner",
    "id": "cam-relative",
    "phonename": "Synthetic Relative Camera",
    "logger": "logger-synthetic.example",
}
OTHER_CAMERA: dict[str, Any] = {
    **BASE_CAMERA,
    "id": "cam-absolute",
    "phonename": "Synthetic Absolute Camera",
}
THIRD_CAMERA: dict[str, Any] = {
    **BASE_CAMERA,
    "id": "cam-nested",
    "phonename": "Synthetic Nested Camera",
}
CAMS = [BASE_CAMERA, OTHER_CAMERA, THIRD_CAMERA]
UIDD_REL = "owner.cam-relative"
UIDD_ABS = "owner.cam-absolute"
UIDD_NESTED = "owner.cam-nested"


@pytest.fixture(autouse=True)
def _passthrough_device_status(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        live_module,
        "extract_device_status",
        lambda payload, uidd: payload if isinstance(payload, dict) else {},
    )


class FakeResponse:
    def __init__(
        self,
        status: int = 200,
        body: bytes = b"#EXTM3U\n#EXTINF:2.0,\nseg.ts\n",
        headers: dict[str, str] | None = None,
    ) -> None:
        self.status = status
        self.body = body
        self.headers = headers or {"Content-Type": "application/vnd.apple.mpegurl"}

    async def read(self) -> bytes:
        return self.body


class FakeContext:
    def __init__(self, session: "FakeClientSession", method: str, url: str, kwargs: dict[str, Any]) -> None:
        self.session = session
        self.method = method
        self.url = url
        self.kwargs = kwargs

    async def __aenter__(self) -> Any:
        self.session.requests.append(
            {
                "method": self.method,
                "url": self.url,
                "headers": dict(self.kwargs.get("headers") or {}),
                "data": self.kwargs.get("data"),
                "timeout": self.kwargs.get("timeout"),
            }
        )
        outcome = self.session.routes.get(self.url)
        if callable(outcome):
            outcome = outcome(self.url, self.kwargs)
        if inspect.isawaitable(outcome):
            outcome = await outcome
        if isinstance(outcome, Exception):
            raise outcome
        if outcome is None:
            return FakeResponse(status=404, body=b"missing")
        return outcome

    async def __aexit__(self, *args: Any) -> bool:
        return False


class FakeClientSession:
    def __init__(self, routes: dict[str, Any] | None = None) -> None:
        self.routes = dict(routes or {})
        self.requests: list[dict[str, Any]] = []

    def request(self, method: str, url: str, **kwargs: Any) -> FakeContext:
        return FakeContext(self, method, url, kwargs)


class FakeAPI:
    def __init__(
        self,
        *,
        token: str = UPSTREAM_TOKEN,
        refresh_to: str | None = None,
        statuses: list[dict[str, Any]] | None = None,
    ) -> None:
        self.token = token
        self.refresh_to = refresh_to
        self.statuses = list(statuses or [])
        self.status_payload: dict[str, Any] = {
            "status": "live",
            "live": True,
            "wowza": "edge-synthetic.example",
            "liveStreamName": "stream-synthetic",
        }
        self.offline = False
        self.command_calls = 0
        self.status_calls = 0
        self.refresh_calls = 0
        self.rejected_tokens: list[str | None] = []

    async def get_token(self) -> str:
        return self.token

    async def _refresh_after_unauthorized(self, failed_token: str | None) -> str:
        self.refresh_calls += 1
        self.rejected_tokens.append(failed_token)
        if self.refresh_to:
            self.token = self.refresh_to
        return self.token

    async def send_live_command(self, uidd: str, logger: str) -> None:
        self.command_calls += 1

    async def get_camera_status(self, uidd: str, logger: str) -> dict[str, Any]:
        self.status_calls += 1
        if self.offline:
            return {"status": "offline", "live": 0, "sdLive": 0}
        if self.statuses:
            return self.statuses.pop(0)
        return dict(self.status_payload)


class FakeLive:
    def __init__(self, sessions: dict[str, LiveSessionInfo] | None = None, start_info: LiveSessionInfo | None = None) -> None:
        self.sessions = dict(sessions or {})
        self.start_info = start_info
        self.touch_result = True
        self.touch_calls: list[tuple[str, str]] = []
        self.start_calls: list[dict[str, Any]] = []
        self.stop_calls: list[tuple[str, str]] = []

    def get_session(self, uidd: str) -> LiveSessionInfo | None:
        return self.sessions.get(uidd)

    async def async_touch(self, uidd: str, viewer_id: str) -> bool:
        self.touch_calls.append((uidd, viewer_id))
        return bool(self.touch_result and uidd in self.sessions and viewer_id)

    async def async_start(self, uidd: str, viewer_id: str, *, prefer: str = "webrtc") -> LiveSessionInfo:
        self.start_calls.append({"uidd": uidd, "viewer_id": viewer_id, "prefer": prefer})
        if self.start_info is not None:
            self.sessions[uidd] = self.start_info
            return self.start_info
        session = self.sessions.get(uidd)
        if session is None:
            session = LiveSessionInfo(uidd=uidd, state="unavailable")
            self.sessions[uidd] = session
        return session

    async def async_stop(self, uidd: str, viewer_id: str) -> None:
        self.stop_calls.append((uidd, viewer_id))


def make_runtime(
    cameras: list[dict[str, Any]] | None = None,
    live: Any = None,
    api: Any = None,
) -> VideoloftRuntime:
    return VideoloftRuntime(
        entry_id=ENTRY_ID,
        api=api if api is not None else FakeAPI(),
        coordinator=SimpleNamespace(data=cameras if cameras is not None else CAMS),
        live=live,
        media=MediaTokenSigner(secret=SECRET),
    )


def issue(runtime: VideoloftRuntime, uidd: str, *, viewer: str | None = None, quality: str | None = None, kind: str = KIND_LIVE_HLS) -> str:
    token, _ = runtime.media.issue(
        user_id="synthetic-user",
        entry_id=ENTRY_ID,
        kind=kind,
        camera_uidd=uidd,
        viewer_id=viewer or "viewer-1",
        quality=quality,
        ttl=300,
    )
    return token


async def setup_proxy(
    hass: Any,
    hass_client_no_auth: Any,
    monkeypatch: pytest.MonkeyPatch,
    *,
    runtime: VideoloftRuntime,
    upstream: FakeClientSession,
) -> Any:
    hass.data.setdefault(DOMAIN, {})[runtime.entry_id] = runtime
    assert await async_setup_component(hass, "http", {})
    await async_register_media_views(hass)
    monkeypatch.setattr(views_module, "_get_client_session", lambda hass: upstream)
    return await hass_client_no_auth()


async def request(client: Any, method: str, path: str, **kwargs: Any) -> tuple[int, dict[str, str], bytes]:
    async with client.request(method, path, **kwargs) as response:
        return response.status, dict(response.headers), await response.read()


def session_for(uidd: str, **overrides: Any) -> LiveSessionInfo:
    values: dict[str, Any] = {
        "uidd": uidd,
        "state": "active",
        "hls_url": f"https://edge-{uidd.split('.')[1]}.synthetic.example/manything/{uidd.split('.')[1]}/index.m3u8",
        "whep_url": f"https://edge-{uidd.split('.')[1]}.synthetic.example/manything/{uidd.split('.')[1]}/whep",
        "protocol": "webrtc",
        "viewers": 1,
    }
    values.update(overrides)
    return LiveSessionInfo(**values)


async def test_three_camera_playlist_shapes_proxy_relative_absolute_and_nested(
    hass: Any, hass_client_no_auth: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    base_rel = "https://edge-cam-relative.synthetic.example/manything/cam-relative/"
    base_abs = "https://edge-cam-absolute.synthetic.example/manything/cam-absolute/"
    base_nested = "https://edge-cam-nested.synthetic.example/manything/cam-nested/"
    live = FakeLive(
        {
            UIDD_REL: session_for(UIDD_REL, hls_url=base_rel + "index.m3u8"),
            UIDD_ABS: session_for(UIDD_ABS, hls_url=base_abs + "index.m3u8"),
            UIDD_NESTED: session_for(UIDD_NESTED, hls_url=base_nested + "index.m3u8"),
        }
    )
    routes = {
        base_rel + "index.m3u8": FakeResponse(
            body=b"#EXTM3U\n#EXTINF:2.0,\nseg-rel.ts\n"
        ),
        base_rel + "seg-rel.ts": FakeResponse(
            status=200,
            body=b"REL-SEGMENT",
            headers={"Content-Type": "video/mp2t"},
        ),
        base_abs + "index.m3u8": FakeResponse(
            body=(
                "#EXTM3U\n#EXTINF:2.0,\n"
                + base_abs
                + "seg-abs.ts?token=1\n"
                + "#EXTINF:2.0,\n/manything/cam-absolute/seg-root.ts\n"
            ).encode()
        ),
        base_abs + "seg-abs.ts?token=1": FakeResponse(
            status=200, body=b"ABS-SEGMENT", headers={"Content-Type": "video/mp2t"}
        ),
        base_abs + "seg-root.ts": FakeResponse(
            status=200, body=b"ROOT-SEGMENT", headers={"Content-Type": "video/mp2t"}
        ),
        base_nested + "index.m3u8": FakeResponse(
            body=(
                "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=900000\n"
                + base_nested
                + "sub/level.m3u8?q=1\n"
            ).encode()
        ),
        base_nested + "sub/level.m3u8?q=1": FakeResponse(
            body=(
                "#EXTM3U\n#EXTINF:2.0,\n../seg-nested.ts\n"
                "#EXT-X-MAP:URI=\""
                + base_nested
                + "sub/init.mp4\"\n"
            ).encode()
        ),
        base_nested + "seg-nested.ts": FakeResponse(
            status=200, body=b"NESTED-SEGMENT", headers={"Content-Type": "video/mp2t"}
        ),
        base_nested + "sub/init.mp4": FakeResponse(
            status=200, body=b"INIT", headers={"Content-Type": "video/mp4"}
        ),
    }
    upstream = FakeClientSession(routes)
    runtime = make_runtime(live=live)
    client = await setup_proxy(
        hass, hass_client_no_auth, monkeypatch, runtime=runtime, upstream=upstream
    )

    # Relative camera.
    rel_token = issue(runtime, UIDD_REL, viewer=f"ha_native:{UIDD_REL}")
    status, _headers, body = await request(client, "GET", media_path(rel_token, KIND_LIVE_HLS))
    assert status == 200
    rel_text = body.decode()
    assert f"{MEDIA_PREFIX}/{rel_token}/hls/seg-rel.ts" in rel_text
    assert "edge-cam-relative" not in rel_text
    status, _headers, body = await request(client, "GET", f"{MEDIA_PREFIX}/{rel_token}/hls/seg-rel.ts")
    assert status == 200 and body == b"REL-SEGMENT"

    # Absolute same-origin and root-relative same-stream camera.
    abs_token = issue(runtime, UIDD_ABS, viewer=f"ha_native:{UIDD_ABS}")
    status, _headers, body = await request(client, "GET", media_path(abs_token, KIND_LIVE_HLS))
    assert status == 200
    abs_text = body.decode()
    assert f"{MEDIA_PREFIX}/{abs_token}/hls/seg-abs.ts?token=1" in abs_text
    assert f"{MEDIA_PREFIX}/{abs_token}/hls/seg-root.ts" in abs_text
    assert "edge-cam-absolute" not in abs_text
    assert "synthetic.example" not in abs_text
    status, _headers, body = await request(client, "GET", f"{MEDIA_PREFIX}/{abs_token}/hls/seg-abs.ts?token=1")
    assert status == 200 and body == b"ABS-SEGMENT"
    assert upstream.requests[-1]["url"] == base_abs + "seg-abs.ts?token=1"
    status, _headers, body = await request(client, "GET", f"{MEDIA_PREFIX}/{abs_token}/hls/seg-root.ts")
    assert status == 200 and body == b"ROOT-SEGMENT"

    # Nested camera: master playlist, variant playlist and URI attribute.
    nested_token = issue(runtime, UIDD_NESTED, viewer=f"ha_native:{UIDD_NESTED}")
    status, _headers, body = await request(client, "GET", media_path(nested_token, KIND_LIVE_HLS))
    assert status == 200
    master = body.decode()
    variant_line = f"{MEDIA_PREFIX}/{nested_token}/hls/sub/level.m3u8?q=1"
    assert variant_line in master
    assert "edge-cam-nested" not in master
    status, _headers, body = await request(client, "GET", variant_line)
    assert status == 200
    assert _headers.get("Content-Type") == "application/vnd.apple.mpegurl"
    variant = body.decode()
    assert f"{MEDIA_PREFIX}/{nested_token}/hls/seg-nested.ts" in variant
    assert f'URI="{MEDIA_PREFIX}/{nested_token}/hls/sub/init.mp4"' in variant
    assert "edge-cam-nested" not in variant
    status, _headers, body = await request(client, "GET", f"{MEDIA_PREFIX}/{nested_token}/hls/seg-nested.ts")
    assert status == 200 and body == b"NESTED-SEGMENT"
    status, _headers, body = await request(client, "GET", f"{MEDIA_PREFIX}/{nested_token}/hls/sub/init.mp4")
    assert status == 200 and body == b"INIT"

    # Cross-origin and escape shapes remain rejected.
    with pytest.raises(PlaylistError):
        rewrite_hls_playlist(
            "#EXTM3U\nhttps://foreign.example/seg.ts\n",
            token=nested_token,
            base_url=base_nested + "index.m3u8",
        )
    with pytest.raises(PlaylistError):
        rewrite_hls_playlist(
            "#EXTM3U\n../escape.ts\n",
            token=nested_token,
            base_url=base_nested + "index.m3u8",
        )


async def test_upstream_auth_refresh_headers_and_no_client_cookie_leak(
    hass: Any, hass_client_no_auth: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    url = "https://edge-auth.synthetic.example/manything/auth/index.m3u8"
    seen_headers: list[dict[str, str]] = []

    def playlist_response(_url: str, kwargs: dict[str, Any]) -> FakeResponse:
        headers = dict(kwargs.get("headers") or {})
        seen_headers.append(headers)
        if headers.get("Authorization") == f"ManythingToken {OLD_TOKEN}":
            return FakeResponse(status=401, body=b"UPSTREAM-SECRET-401")
        return FakeResponse(
            body=b"#EXTM3U\n#EXTINF:2.0,\nseg.ts\n",
            headers={
                "Content-Type": "application/vnd.apple.mpegurl",
                "Set-Cookie": "upstream-session=secret-cookie",
            },
        )

    upstream = FakeClientSession({url: playlist_response})
    api = FakeAPI(token=OLD_TOKEN, refresh_to=NEW_TOKEN)
    runtime = make_runtime(cameras=[BASE_CAMERA], live=FakeLive({UIDD_REL: session_for(UIDD_REL, hls_url=url)}), api=api)
    client = await setup_proxy(
        hass, hass_client_no_auth, monkeypatch, runtime=runtime, upstream=upstream
    )
    token = issue(runtime, UIDD_REL, viewer="viewer-1")
    status, response_headers, body = await request(
        client,
        "GET",
        media_path(token, KIND_LIVE_HLS),
        headers={
            "Cookie": "ha_session=HA-SECRET",
            "Referer": "http://internal-ha.invalid/videoloft",
            "User-Agent": "Synthetic-browser",
        },
    )
    assert status == 200
    assert api.refresh_calls == 1
    assert len(seen_headers) == 2
    assert seen_headers[0]["Authorization"] == f"ManythingToken {OLD_TOKEN}"
    assert seen_headers[1]["Authorization"] == f"ManythingToken {NEW_TOKEN}"
    for headers in seen_headers:
        assert "Cookie" not in headers
        assert "HA-SECRET" not in str(headers)
        assert headers.get("Referer") == "https://app.videoloft.com/"
        assert headers.get("User-Agent") == "VideoloftHA/1.0"
        assert headers.get("Accept")
    assert "upstream-session" not in str(response_headers).lower()
    assert "UPSTREAM-SECRET" not in body.decode()
    assert "edge-auth.synthetic.example" not in body.decode()


@pytest.mark.parametrize(
    ("status_code", "expected_requests"),
    [(401, 1), (403, 1), (404, 2), (410, 2), (500, 2), (503, 2)],
)
async def test_upstream_playlist_errors_map_to_safe_502(
    hass: Any,
    hass_client_no_auth: Any,
    monkeypatch: pytest.MonkeyPatch,
    status_code: int,
    expected_requests: int,
) -> None:
    url = "https://edge-errors.synthetic.example/manything/stream/index.m3u8"
    upstream = FakeClientSession(
        {
            url: FakeResponse(
                status=status_code,
                body=b"UPSTREAM-SECRET-BODY https://secret.example/?token=X",
            )
        }
    )
    api = FakeAPI(token=OLD_TOKEN)
    runtime = make_runtime(cameras=[BASE_CAMERA], live=FakeLive({UIDD_REL: session_for(UIDD_REL, hls_url=url)}), api=api)
    if status_code >= 500:
        monkeypatch.setattr(
            views_module, "_UPSTREAM_MEDIA_INITIAL_BUDGET_SECONDS", 0.35
        )
        monkeypatch.setattr(
            views_module, "_UPSTREAM_MEDIA_TOTAL_BUDGET_SECONDS", 0.6
        )
        monkeypatch.setattr(views_module, "_UPSTREAM_RETRY_DELAY_SECONDS", 0.05)
        monkeypatch.setattr(
            views_module, "_UPSTREAM_MEDIA_RETRY_MAX_DELAY_SECONDS", 0.1
        )
    client = await setup_proxy(
        hass, hass_client_no_auth, monkeypatch, runtime=runtime, upstream=upstream
    )
    token = issue(runtime, UIDD_REL, viewer="viewer-1")
    status, headers, body = await request(client, "GET", media_path(token, KIND_LIVE_HLS))
    assert status == 502
    assert headers.get("Content-Type", "").startswith("text/plain")
    assert b"UPSTREAM-SECRET" not in body
    assert b"secret.example" not in body
    if status_code >= 500:
        assert len(upstream.requests) >= 3
    else:
        assert len(upstream.requests) == expected_requests


async def test_live_status_hd_sd_only_payload_variants() -> None:
    def make_manager(api: FakeAPI, manager_cam: dict[str, Any] = BASE_CAMERA) -> LiveSessionManager:
        return LiveSessionManager(
            None,  # type: ignore[arg-type]
            api,
            ENTRY_ID,
            lambda uidd: manager_cam if uidd == UIDD_REL else None,
            keepalive_interval=10,
            idle_timeout=0.5,
            status_timeout=0.5,
        )

    sd_only_status = {
        "status": "online",
        "live": 0,
        "sdLive": 1,
        "wowza": "edge-main.synthetic.example",
        "liveStreamName": "main-stale",
        "sdWowza": "edge-sd.synthetic.example",
        "sdLiveStreamName": "sd-stream",
    }
    api = FakeAPI()
    api.status_payload = sd_only_status
    manager = make_manager(api)
    try:
        info = await manager.async_start(UIDD_REL, "viewer-1", prefer="hls")
        assert info.state == "active"
        assert info.hls_url is None
        assert info.whep_url is None
        assert info.hls_url_sd == (
            "https://edge-sd.synthetic.example/manything/sd-stream/index.m3u8"
        )
        assert info.whep_url_sd == (
            "https://edge-sd.synthetic.example/manything/sd-stream/whep"
        )
    finally:
        await manager.async_shutdown()

    main_only_status = {
        "status": "live",
        "live": 1,
        "sdLive": 0,
        "wowza": "edge-main.synthetic.example",
        "liveStreamName": "main-stream",
        "sdWowza": "edge-sd.synthetic.example",
        "sdLiveStreamName": "sd-stale",
    }
    api = FakeAPI()
    api.status_payload = main_only_status
    manager = make_manager(api)
    try:
        info = await manager.async_start(UIDD_REL, "viewer-1", prefer="webrtc")
        assert info.state == "active"
        assert info.hls_url == (
            "https://edge-main.synthetic.example/manything/main-stream/index.m3u8"
        )
        assert info.hls_url_sd is None
        assert info.whep_url_sd is None
    finally:
        await manager.async_shutdown()

    no_live_status = {
        "status": "online",
        "live": 0,
        "sdLive": 0,
        "wowza": "edge-main.synthetic.example",
        "liveStreamName": "main-stale",
        "sdWowza": "edge-sd.synthetic.example",
        "sdLiveStreamName": "sd-stale",
    }
    api = FakeAPI()
    api.status_payload = no_live_status
    manager = make_manager(api)
    try:
        info = await manager.async_start(UIDD_REL, "viewer-1", prefer="hls")
        assert info.state == "unavailable"
        assert info.hls_url is None and info.hls_url_sd is None
    finally:
        await manager.async_shutdown()


async def test_media_proxy_hd_claim_falls_back_to_sd_when_main_unavailable(
    hass: Any, hass_client_no_auth: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    main_url = "https://edge-main.synthetic.example/manything/main/index.m3u8"
    sd_url = "https://edge-sd.synthetic.example/manything/sd/index.m3u8"
    main_segment = "https://edge-main.synthetic.example/manything/main/seg.ts"
    sd_segment = "https://edge-sd.synthetic.example/manything/sd/seg.ts"
    routes = {
        main_url: FakeResponse(status=404, body=b"not ready"),
        sd_url: FakeResponse(body=b"#EXTM3U\n#EXTINF:2.0,\nseg.ts\n"),
        main_segment: FakeResponse(status=404, body=b"not ready"),
        sd_segment: FakeResponse(
            status=200, body=b"SD-SEGMENT", headers={"Content-Type": "video/mp2t"}
        ),
    }
    upstream = FakeClientSession(routes)
    live = FakeLive(
        {
            UIDD_REL: session_for(
                UIDD_REL, hls_url=main_url, hls_url_sd=sd_url, whep_url=None, whep_url_sd=None
            )
        }
    )
    runtime = make_runtime(cameras=[BASE_CAMERA], live=live)
    client = await setup_proxy(
        hass, hass_client_no_auth, monkeypatch, runtime=runtime, upstream=upstream
    )
    token = issue(runtime, UIDD_REL, viewer="viewer-1", quality=None)
    status, _headers, body = await request(client, "GET", media_path(token, KIND_LIVE_HLS))
    assert status == 200
    assert f"{MEDIA_PREFIX}/{token}/hls/seg.ts" in body.decode()
    status, _headers, body = await request(client, "GET", f"{MEDIA_PREFIX}/{token}/hls/seg.ts")
    assert status == 200 and body == b"SD-SEGMENT"

    # SD-only session still works for a plain HD token too.
    live.sessions[UIDD_REL] = session_for(
        UIDD_REL, hls_url=None, hls_url_sd=sd_url, whep_url=None, whep_url_sd=None
    )
    status, _headers, body = await request(client, "GET", media_path(token, KIND_LIVE_HLS))
    assert status == 200
    assert b"seg.ts" in body


async def test_native_transient_start_returns_503_then_recovers(
    hass: Any, hass_client_no_auth: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    api = FakeAPI()
    api.offline = True
    runtime = make_runtime(cameras=[BASE_CAMERA], api=api, live=None)
    manager = LiveSessionManager(
        hass,
        api,
        runtime.entry_id,
        lambda uidd: BASE_CAMERA if uidd == UIDD_REL else None,
        keepalive_interval=10,
        idle_timeout=0.06,
        status_timeout=0.5,
    )
    runtime.live = manager
    playlist_url = "https://edge-synthetic.example/manything/stream-synthetic/index.m3u8"
    upstream = FakeClientSession(
        {
            playlist_url: FakeResponse(body=b"#EXTM3U\n#EXTINF:2.0,\nseg.ts\n")
        }
    )
    client = await setup_proxy(
        hass, hass_client_no_auth, monkeypatch, runtime=runtime, upstream=upstream
    )
    viewer = f"ha_native:{UIDD_REL}"
    token = issue(runtime, UIDD_REL, viewer=viewer)
    try:
        status, _headers, body = await request(client, "GET", media_path(token, KIND_LIVE_HLS))
        assert status == 503
        assert b"UPSTREAM" not in body
        assert upstream.requests == []
        assert manager.get_session(UIDD_REL) is not None

        # The offline lease idles out with no orphan tasks or extra upstream calls.
        deadline = asyncio.get_running_loop().time() + 1.0
        while manager.get_session(UIDD_REL) is not None:
            assert asyncio.get_running_loop().time() < deadline
            await asyncio.sleep(0.01)
        assert manager._watch_tasks == {}
        assert manager._release_tasks == {}

        api.offline = False
        status, _headers, body = await request(client, "GET", media_path(token, KIND_LIVE_HLS))
        assert status == 200
        assert b"seg.ts" in body
        active = manager.get_session(UIDD_REL)
        assert active is not None and active.state == "active"
        assert active.hls_url == playlist_url
    finally:
        await manager.async_shutdown()


async def test_live_playlist_failure_refreshes_stale_active_session(
    hass: Any, hass_client_no_auth: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A stale active HLS URL recovers in-request with a fresh session URL."""
    old_status = {
        "status": "live",
        "live": True,
        "wowza": "edge-old.synthetic.example",
        "liveStreamName": "stream-old",
    }
    new_status = {
        "status": "live",
        "live": True,
        "wowza": "edge-new.synthetic.example",
        "liveStreamName": "stream-new",
    }
    api = FakeAPI(statuses=[old_status, new_status])
    manager = LiveSessionManager(
        hass,
        api,
        ENTRY_ID,
        lambda uidd: BASE_CAMERA if uidd == UIDD_REL else None,
        keepalive_interval=10,
        idle_timeout=1.0,
        status_timeout=0.5,
    )
    runtime = make_runtime(cameras=[BASE_CAMERA], api=api, live=manager)
    monkeypatch.setattr(
        views_module, "_UPSTREAM_MEDIA_INITIAL_BUDGET_SECONDS", 0.15
    )
    monkeypatch.setattr(
        views_module, "_UPSTREAM_MEDIA_TOTAL_BUDGET_SECONDS", 1.0
    )
    monkeypatch.setattr(views_module, "_UPSTREAM_RETRY_DELAY_SECONDS", 0.02)
    monkeypatch.setattr(
        views_module, "_UPSTREAM_MEDIA_RETRY_MAX_DELAY_SECONDS", 0.05
    )
    old_url = "https://edge-old.synthetic.example/manything/stream-old/index.m3u8"
    new_url = "https://edge-new.synthetic.example/manything/stream-new/index.m3u8"
    new_segment = "https://edge-new.synthetic.example/manything/stream-new/seg.ts"
    upstream = FakeClientSession(
        {
            old_url: FakeResponse(status=502, body=b"UPSTREAM-OLD"),
            new_url: FakeResponse(body=b"#EXTM3U\n#EXTINF:2.0,\nseg.ts\n"),
            new_segment: FakeResponse(
                status=200,
                body=b"NEW-SEGMENT",
                headers={"Content-Type": "video/mp2t"},
            ),
        }
    )
    client = await setup_proxy(
        hass, hass_client_no_auth, monkeypatch, runtime=runtime, upstream=upstream
    )
    viewer = f"ha_native:{UIDD_REL}"
    token = issue(runtime, UIDD_REL, viewer=viewer)
    try:
        status, _headers, body = await request(
            client, "GET", media_path(token, KIND_LIVE_HLS)
        )
        assert status == 200
        assert b"/hls/seg.ts" in body
        assert b"UPSTREAM-OLD" not in body
        assert api.command_calls == 1
        assert api.status_calls == 2
        active = manager.get_session(UIDD_REL)
        assert active is not None and active.state == "active"
        assert active.hls_url == new_url
        assert manager.active_viewer_count(UIDD_REL) == 1
        old_requests = [
            item for item in upstream.requests if item["url"] == old_url
        ]
        assert len(old_requests) >= 2
        status, _headers, body = await request(
            client, "GET", f"{MEDIA_PREFIX}/{token}/hls/seg.ts"
        )
        assert status == 200
        assert body == b"NEW-SEGMENT"
    finally:
        await manager.async_shutdown()


async def test_live_playlist_persistent_failure_is_bounded(
    hass: Any, hass_client_no_auth: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Persistent upstream failure refreshes once and returns bounded 502."""
    old_status = {
        "status": "live",
        "live": True,
        "wowza": "edge-old.synthetic.example",
        "liveStreamName": "stream-old",
    }
    api = FakeAPI(statuses=[old_status, old_status])
    manager = LiveSessionManager(
        hass,
        api,
        ENTRY_ID,
        lambda uidd: BASE_CAMERA if uidd == UIDD_REL else None,
        keepalive_interval=10,
        idle_timeout=1.0,
        status_timeout=0.5,
    )
    runtime = make_runtime(cameras=[BASE_CAMERA], api=api, live=manager)
    monkeypatch.setattr(
        views_module, "_UPSTREAM_MEDIA_INITIAL_BUDGET_SECONDS", 0.15
    )
    monkeypatch.setattr(
        views_module, "_UPSTREAM_MEDIA_TOTAL_BUDGET_SECONDS", 0.4
    )
    monkeypatch.setattr(views_module, "_UPSTREAM_RETRY_DELAY_SECONDS", 0.02)
    monkeypatch.setattr(
        views_module, "_UPSTREAM_MEDIA_RETRY_MAX_DELAY_SECONDS", 0.05
    )
    old_url = "https://edge-old.synthetic.example/manything/stream-old/index.m3u8"
    upstream = FakeClientSession(
        {old_url: FakeResponse(status=503, body=b"UPSTREAM-SECRET")}
    )
    client = await setup_proxy(
        hass, hass_client_no_auth, monkeypatch, runtime=runtime, upstream=upstream
    )
    token = issue(runtime, UIDD_REL, viewer=f"ha_native:{UIDD_REL}")
    started = asyncio.get_running_loop().time()
    try:
        status, _headers, body = await request(
            client, "GET", media_path(token, KIND_LIVE_HLS)
        )
        elapsed = asyncio.get_running_loop().time() - started
        assert status == 502
        assert b"UPSTREAM-SECRET" not in body
        assert api.command_calls == 1
        assert len(upstream.requests) >= 4
        assert elapsed < 1.0
    finally:
        await manager.async_shutdown()


async def test_live_media_requests_use_bounded_upstream_timeouts(
    hass: Any, hass_client_no_auth: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Playlist and segment requests stay well below HA's 30s gap guard."""
    base = "https://edge-timeout.synthetic.example/manything/timeout/"
    playlist_url = base + "index.m3u8"
    live = FakeLive({UIDD_REL: session_for(UIDD_REL, hls_url=playlist_url)})
    routes = {
        playlist_url: FakeResponse(body=b"#EXTM3U\n#EXTINF:2.0,\nseg.ts\n"),
        base + "seg.ts": FakeResponse(
            status=200, body=b"SEGMENT", headers={"Content-Type": "video/mp2t"}
        ),
    }
    upstream = FakeClientSession(routes)
    runtime = make_runtime(cameras=[BASE_CAMERA], live=live)
    client = await setup_proxy(
        hass, hass_client_no_auth, monkeypatch, runtime=runtime, upstream=upstream
    )
    token = issue(runtime, UIDD_REL, viewer=f"ha_native:{UIDD_REL}")
    status, _headers, _body = await request(
        client, "GET", media_path(token, KIND_LIVE_HLS)
    )
    assert status == 200
    playlist_timeout = upstream.requests[-1]["timeout"]
    assert playlist_timeout is not None
    assert playlist_timeout.total <= views_module._UPSTREAM_MEDIA_TIMEOUT_SECONDS
    assert playlist_timeout.total < 30
    assert playlist_timeout.connect <= playlist_timeout.total
    assert playlist_timeout.sock_read <= playlist_timeout.total

    status, _headers, _body = await request(
        client, "GET", f"{MEDIA_PREFIX}/{token}/hls/seg.ts"
    )
    assert status == 200
    segment_timeout = upstream.requests[-1]["timeout"]
    assert segment_timeout is not None
    assert segment_timeout.total <= views_module._UPSTREAM_MEDIA_TIMEOUT_SECONDS
    assert segment_timeout.total < 30
    assert (
        views_module._UPSTREAM_MEDIA_TOTAL_BUDGET_SECONDS < 30
    )
    assert (
        views_module._UPSTREAM_SEGMENT_BUDGET_SECONDS < 30
    )
    assert (
        views_module._UPSTREAM_MEDIA_COLD_START_BUDGET_SECONDS
        + views_module._UPSTREAM_MEDIA_RECOVERY_PROBE_SECONDS
        < 30
    )


async def test_upstream_media_get_bounds_hanging_token_fetch(
    hass: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A stalled token lookup cannot hold a media response open."""

    class HangingAPI:
        async def get_token(self) -> str:
            await asyncio.sleep(10)
            return "never-returned"

    upstream = FakeClientSession()
    runtime = make_runtime(api=HangingAPI(), live=FakeLive())
    monkeypatch.setattr(views_module, "_get_client_session", lambda hass: upstream)
    loop = asyncio.get_running_loop()
    started = loop.time()
    result = await views_module._upstream_media_get(
        hass,
        runtime,
        "https://edge-timeout.synthetic.example/manything/timeout/index.m3u8",
        deadline=started + 0.05,
    )
    assert result is None
    assert loop.time() - started < 0.5
    assert upstream.requests == []


async def test_segment_budget_bounds_hanging_upstream_request(
    hass: Any, hass_client_no_auth: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Stalled upstream segments fail within the bounded segment budget."""
    monkeypatch.setattr(views_module, "_UPSTREAM_MEDIA_TIMEOUT_SECONDS", 0.05)
    monkeypatch.setattr(views_module, "_UPSTREAM_SEGMENT_BUDGET_SECONDS", 0.15)
    base = "https://edge-hang.synthetic.example/manything/hang/"
    playlist_url = base + "index.m3u8"
    segment_url = base + "seg.ts"
    live = FakeLive({UIDD_REL: session_for(UIDD_REL, hls_url=playlist_url)})

    async def stall(_url: str, kwargs: dict[str, Any]) -> Any:
        timeout = kwargs.get("timeout")
        await asyncio.sleep(getattr(timeout, "total", 0.05))
        raise TimeoutError

    routes = {
        playlist_url: FakeResponse(body=b"#EXTM3U\n#EXTINF:2.0,\nseg.ts\n"),
        segment_url: stall,
    }
    upstream = FakeClientSession(routes)
    runtime = make_runtime(cameras=[BASE_CAMERA], live=live)
    client = await setup_proxy(
        hass, hass_client_no_auth, monkeypatch, runtime=runtime, upstream=upstream
    )
    token = issue(runtime, UIDD_REL, viewer=f"ha_native:{UIDD_REL}")
    status, _headers, _body = await request(
        client, "GET", media_path(token, KIND_LIVE_HLS)
    )
    assert status == 200
    loop = asyncio.get_running_loop()
    started = loop.time()
    status, _headers, body = await request(
        client, "GET", f"{MEDIA_PREFIX}/{token}/hls/seg.ts"
    )
    elapsed = loop.time() - started
    assert status == 502
    assert b"edge-hang" not in body
    assert elapsed < 0.5


async def test_playlist_recovery_wait_is_bounded_by_total_budget(
    hass: Any, hass_client_no_auth: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A stalled live refresh cannot push the playlist past its deadline."""
    monkeypatch.setattr(views_module, "_UPSTREAM_MEDIA_INITIAL_BUDGET_SECONDS", 0.02)
    monkeypatch.setattr(views_module, "_UPSTREAM_MEDIA_TOTAL_BUDGET_SECONDS", 0.1)
    monkeypatch.setattr(views_module, "_UPSTREAM_MEDIA_TIMEOUT_SECONDS", 0.02)

    old_status = {
        "status": "live",
        "live": True,
        "wowza": "edge-old.synthetic.example",
        "liveStreamName": "stream-old",
    }

    class HangingRecoveryAPI(FakeAPI):
        async def get_camera_status(self, uidd: str, logger: str) -> dict[str, Any]:
            self.status_calls += 1
            if self.status_calls > 1:
                await asyncio.sleep(10)
            if self.statuses:
                return self.statuses.pop(0)
            return dict(self.status_payload)

    api = HangingRecoveryAPI(statuses=[old_status])
    manager = LiveSessionManager(
        hass,
        api,
        ENTRY_ID,
        lambda uidd: BASE_CAMERA if uidd == UIDD_REL else None,
        keepalive_interval=10,
        idle_timeout=1.0,
        status_timeout=5.0,
    )
    runtime = make_runtime(cameras=[BASE_CAMERA], api=api, live=manager)
    old_url = "https://edge-old.synthetic.example/manything/stream-old/index.m3u8"
    upstream = FakeClientSession(
        {old_url: FakeResponse(status=503, body=b"UPSTREAM-OLD")}
    )
    client = await setup_proxy(
        hass, hass_client_no_auth, monkeypatch, runtime=runtime, upstream=upstream
    )
    viewer = f"ha_native:{UIDD_REL}"
    token = issue(runtime, UIDD_REL, viewer=viewer)
    loop = asyncio.get_running_loop()
    try:
        started_info = await manager.async_start(UIDD_REL, viewer, prefer="hls")
        assert started_info.state == "active"
        started = loop.time()
        status, _headers, body = await request(
            client, "GET", media_path(token, KIND_LIVE_HLS)
        )
        elapsed = loop.time() - started
        assert status == 502
        assert b"UPSTREAM-OLD" not in body
        assert api.command_calls == 1
        assert elapsed < 0.5
    finally:
        await manager.async_shutdown()


async def test_live_playlist_sequence_reset_rewritten_monotonic_with_discontinuity(
    hass: Any, hass_client_no_auth: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Upstream republish/sequence reset stays continuous for native HLS readers."""
    base = "https://edge-sequence.synthetic.example/manything/seq/"
    playlist_url = base + "stream.m3u8"
    live = FakeLive({UIDD_REL: session_for(UIDD_REL, hls_url=playlist_url)})

    def playlist(sequence: int, names: list[str]) -> FakeResponse:
        body = (
            "#EXTM3U\n"
            "#EXT-X-TARGETDURATION:4\n"
            f"#EXT-X-MEDIA-SEQUENCE:{sequence}\n"
            + "".join(
                f"#EXTINF:4.0,\n{name}\n" for name in names
            )
        )
        return FakeResponse(
            body=body.encode(),
            headers={"Content-Type": "application/vnd.apple.mpegurl"},
        )

    responses = [
        playlist(55, ["seg-55.m4s", "seg-56.m4s"]),
        playlist(56, ["seg-56.m4s", "seg-57.m4s"]),
        playlist(1, ["reset-1.m4s", "reset-2.m4s"]),
        playlist(1, ["reset-1.m4s", "reset-2.m4s"]),
        playlist(2, ["reset-2.m4s", "reset-3.m4s"]),
        playlist(1, ["reset-again-1.m4s", "reset-again-2.m4s"]),
    ]
    routes: dict[str, Any] = {
        playlist_url: lambda _url, _kwargs: responses.pop(0)
    }
    # Derive segment names from the generated playlist bodies.
    for response in responses:
        for line in response.body.decode().splitlines():
            if line and not line.startswith("#"):
                routes[base + line] = FakeResponse(
                    status=200,
                    body=line.encode(),
                    headers={"Content-Type": "video/mp4"},
                )
    upstream = FakeClientSession(routes)
    runtime = make_runtime(cameras=[BASE_CAMERA], live=live)
    client = await setup_proxy(
        hass, hass_client_no_auth, monkeypatch, runtime=runtime, upstream=upstream
    )
    viewer = f"ha_native:{UIDD_REL}"
    token = issue(runtime, UIDD_REL, viewer=viewer)
    path = f"{MEDIA_PREFIX}/{token}/hls/stream.m3u8"

    status, _headers, body = await request(client, "GET", path)
    assert status == 200
    text = body.decode()
    assert "#EXT-X-MEDIA-SEQUENCE:55" in text
    assert "#EXT-X-DISCONTINUITY-SEQUENCE" not in text
    assert f"{MEDIA_PREFIX}/{token}/hls/seg-55.m4s" in text

    status, _headers, body = await request(client, "GET", path)
    assert status == 200
    text = body.decode()
    assert "#EXT-X-MEDIA-SEQUENCE:56" in text
    assert "#EXT-X-DISCONTINUITY-SEQUENCE" not in text

    # Upstream resets to media sequence 1: continue after the last published
    # sequence without a rewind and mark the discontinuity sequence.
    status, _headers, body = await request(client, "GET", path)
    assert status == 200
    text = body.decode()
    assert "#EXT-X-MEDIA-SEQUENCE:58" in text
    assert "#EXT-X-DISCONTINUITY-SEQUENCE:1" in text
    assert f"{MEDIA_PREFIX}/{token}/hls/reset-1.m4s" in text

    # Polling the same reset playlist is idempotent.
    status, _headers, body = await request(client, "GET", path)
    assert status == 200
    text = body.decode()
    assert "#EXT-X-MEDIA-SEQUENCE:58" in text
    assert "#EXT-X-DISCONTINUITY-SEQUENCE:1" in text

    status, _headers, body = await request(client, "GET", path)
    assert status == 200
    text = body.decode()
    assert "#EXT-X-MEDIA-SEQUENCE:59" in text
    assert "#EXT-X-DISCONTINUITY-SEQUENCE:1" in text

    # A second upstream reset advances both sequence counters again.
    status, _headers, body = await request(client, "GET", path)
    assert status == 200
    text = body.decode()
    assert "#EXT-X-MEDIA-SEQUENCE:61" in text
    assert "#EXT-X-DISCONTINUITY-SEQUENCE:2" in text
    assert f"{MEDIA_PREFIX}/{token}/hls/reset-again-1.m4s" in text

    status, _headers, body = await request(
        client, "GET", f"{MEDIA_PREFIX}/{token}/hls/reset-again-1.m4s"
    )
    assert status == 200
    assert body == b"reset-again-1.m4s"


async def test_llhls_fmp4_nested_startup_recovers_without_restarting_live(
    hass: Any, hass_client_no_auth: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Nested LL-HLS/fMP4 startup recovers without a second live command."""
    base = "https://edge-llhls.synthetic.example/manything/llhls/"
    master_url = base + "index.m3u8"
    media_url = base + "stream.m3u8"
    init_name = "a1b2c3d4e5f6_init.mp4"
    part_names = [
        "a1b2c3d4e5f6_part289.mp4",
        "a1b2c3d4e5f6_part290.mp4",
        "a1b2c3d4e5f6_part291.mp4",
    ]
    durations = [
        "7.99940",
        "8.00582",
        "5.23763",
        "3.53265",
        "4.41974",
        "3.57604",
        "4.59408",
    ]

    def llhls_playlist(sequence: int) -> bytes:
        lines = [
            "#EXTM3U",
            "#EXT-X-VERSION:9",
            "#EXT-X-TARGETDURATION:8",
            "#EXT-X-SERVER-CONTROL:CAN-BLOCK-RELOAD=YES,PART-HOLD-BACK=3.71500,CAN-SKIP-UNTIL=48.00000",
            "#EXT-X-PART-INF:PART-TARGET=1.48600",
            f"#EXT-X-MEDIA-SEQUENCE:{sequence}",
            f'#EXT-X-MAP:URI="{init_name}"',
        ]
        for index, duration in enumerate(durations):
            lines.extend(
                [
                    f"#EXTINF:{duration},",
                    f"a1b2c3d4e5f6_seg{sequence + index}.mp4",
                ]
            )
        lines.extend(
            [
                "#EXT-X-PROGRAM-DATE-TIME:2027-01-02T14:33:18.605Z",
                f'#EXT-X-PART:DURATION=1.25633,URI="{part_names[0]}",INDEPENDENT=YES',
                f'#EXT-X-PART:DURATION=1.20903,URI="{part_names[1]}",INDEPENDENT=YES',
                f'#EXT-X-PRELOAD-HINT:TYPE=PART,URI="{part_names[2]}"',
            ]
        )
        return ("\n".join(lines) + "\n").encode()

    api = FakeAPI()
    api.status_payload = {
        "status": "live",
        "live": True,
        "wowza": "edge-llhls.synthetic.example",
        "liveStreamName": "llhls",
    }
    ready = [llhls_playlist(54), llhls_playlist(1)]
    upstream = FakeClientSession()

    def media_route(_url: str, _kwargs: dict[str, Any]) -> FakeResponse:
        # The upstream HLS endpoint returns 5xx while a second live command has
        # disturbed startup, and until the recovery status refresh lands.
        if api.command_calls > 1 or api.status_calls < 2:
            return FakeResponse(status=502, body=b"UPSTREAM-HALL")
        return FakeResponse(
            body=ready.pop(0) if ready else llhls_playlist(2),
            headers={"Content-Type": "application/vnd.apple.mpegurl"},
        )

    media_types = {init_name, *part_names}
    upstream.routes = {
        master_url: FakeResponse(
            body=(
                "#EXTM3U\n"
                "#EXT-X-VERSION:9\n"
                "#EXT-X-INDEPENDENT-SEGMENTS\n"
                "#EXT-X-STREAM-INF:BANDWIDTH=555976,AVERAGE-BANDWIDTH=482675,"
                'CODECS="avc1.640032,fLaC",RESOLUTION=2304x1296,FRAME-RATE=15.000\n'
                "stream.m3u8\n"
            ).encode(),
            headers={"Content-Type": "application/vnd.apple.mpegurl"},
        ),
        media_url: media_route,
    }
    for index in range(0, 70):
        name = f"a1b2c3d4e5f6_seg{index}.mp4"
        upstream.routes[base + name] = FakeResponse(
            body=f"SEG-{index}".encode(),
            headers={"Content-Type": "video/mp4"},
        )
    for name in media_types:
        upstream.routes[base + name] = FakeResponse(
            body=f"MP4-{name}".encode(),
            headers={"Content-Type": "video/mp4"},
        )
    manager = LiveSessionManager(
        hass,
        api,
        ENTRY_ID,
        lambda uidd: BASE_CAMERA if uidd == UIDD_REL else None,
        keepalive_interval=10,
        idle_timeout=1.0,
        status_timeout=0.5,
    )
    runtime = make_runtime(cameras=[BASE_CAMERA], api=api, live=manager)
    client = await setup_proxy(
        hass, hass_client_no_auth, monkeypatch, runtime=runtime, upstream=upstream
    )
    viewer = f"ha_native:{UIDD_REL}"
    token = issue(runtime, UIDD_REL, viewer=viewer)
    try:
        status, _headers, body = await request(
            client, "GET", media_path(token, KIND_LIVE_HLS)
        )
        assert status == 200
        master = body.decode()
        assert f"{MEDIA_PREFIX}/{token}/hls/stream.m3u8" in master

        # The nested LL-HLS/fMP4 playlist initially returns 5xx upstream.
        # Recovery refreshes status without issuing another live command and
        # preserves the complete LL-HLS/fMP4 playlist shape.
        status, _headers, body = await request(
            client, "GET", f"{MEDIA_PREFIX}/{token}/hls/stream.m3u8"
        )
        assert status == 200
        assert api.command_calls == 1
        assert api.status_calls == 2
        text = body.decode()
        assert "#EXT-X-MEDIA-SEQUENCE:54" in text
        assert "#EXT-X-DISCONTINUITY-SEQUENCE" not in text
        assert "#EXT-X-TARGETDURATION:8" in text
        assert "#EXT-X-SERVER-CONTROL:CAN-BLOCK-RELOAD=YES" in text
        assert "#EXT-X-PART-INF:PART-TARGET=1.48600" in text
        assert f'URI="{MEDIA_PREFIX}/{token}/hls/{init_name}"' in text
        assert f'URI="{MEDIA_PREFIX}/{token}/hls/{part_names[0]}"' in text
        assert f'URI="{MEDIA_PREFIX}/{token}/hls/{part_names[1]}"' in text
        assert f'URI="{MEDIA_PREFIX}/{token}/hls/{part_names[2]}"' in text
        assert f"{MEDIA_PREFIX}/{token}/hls/a1b2c3d4e5f6_seg54.mp4" in text
        assert "#EXT-X-PRELOAD-HINT:TYPE=PART" in text
        assert "edge-llhls" not in text

        # An upstream republish resets the media sequence; the proxy keeps
        # the synthetic sequence monotonic and marks the discontinuity.
        status, _headers, body = await request(
            client, "GET", f"{MEDIA_PREFIX}/{token}/hls/stream.m3u8"
        )
        assert status == 200
        assert api.command_calls == 1
        text = body.decode()
        assert "#EXT-X-MEDIA-SEQUENCE:61" in text
        assert "#EXT-X-DISCONTINUITY-SEQUENCE:1" in text
        assert f"{MEDIA_PREFIX}/{token}/hls/a1b2c3d4e5f6_seg1.mp4" in text
        assert f'URI="{MEDIA_PREFIX}/{token}/hls/{init_name}"' in text

        for name, expected in (
            (init_name, f"MP4-{init_name}".encode()),
            ("a1b2c3d4e5f6_seg54.mp4", b"SEG-54"),
            (part_names[0], f"MP4-{part_names[0]}".encode()),
        ):
            status, _headers, segment = await request(
                client, "GET", f"{MEDIA_PREFIX}/{token}/hls/{name}"
            )
            assert status == 200
            assert segment == expected
    finally:
        await manager.async_shutdown()


async def test_media_proxy_5xx_primary_still_falls_back_to_sd_candidate(
    hass: Any, hass_client_no_auth: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Retrying main must not consume the whole budget and starve SD fallback."""
    base_main = "https://edge-main.synthetic.example/manything/main/"
    base_sd = "https://edge-sd.synthetic.example/manything/sd/"
    main_url = base_main + "index.m3u8"
    sd_url = base_sd + "index.m3u8"
    live = FakeLive(
        {
            UIDD_REL: session_for(
                UIDD_REL,
                hls_url=main_url,
                hls_url_sd=sd_url,
            )
        }
    )
    upstream = FakeClientSession(
        {
            main_url: FakeResponse(status=502, body=b"main unavailable"),
            sd_url: FakeResponse(
                body=b"#EXTM3U\n#EXTINF:2.0,\nseg-sd.ts\n",
                headers={"Content-Type": "application/vnd.apple.mpegurl"},
            ),
            base_sd + "seg-sd.ts": FakeResponse(
                status=200,
                body=b"SD-SEGMENT",
                headers={"Content-Type": "video/mp2t"},
            ),
        }
    )
    monkeypatch.setattr(
        views_module, "_UPSTREAM_MEDIA_INITIAL_BUDGET_SECONDS", 0.3
    )
    monkeypatch.setattr(
        views_module, "_UPSTREAM_MEDIA_TOTAL_BUDGET_SECONDS", 0.8
    )
    monkeypatch.setattr(views_module, "_UPSTREAM_RETRY_DELAY_SECONDS", 0.02)
    monkeypatch.setattr(
        views_module, "_UPSTREAM_MEDIA_RETRY_MAX_DELAY_SECONDS", 0.05
    )
    runtime = make_runtime(cameras=[BASE_CAMERA], live=live)
    client = await setup_proxy(
        hass, hass_client_no_auth, monkeypatch, runtime=runtime, upstream=upstream
    )
    token = issue(runtime, UIDD_REL, viewer=f"ha_native:{UIDD_REL}")
    status, _headers, body = await request(
        client, "GET", media_path(token, KIND_LIVE_HLS)
    )
    assert status == 200
    assert f"{MEDIA_PREFIX}/{token}/hls/seg-sd.ts" in body.decode()
    assert any(item["url"] == main_url for item in upstream.requests)
    assert any(item["url"] == sd_url for item in upstream.requests)
    status, _headers, segment = await request(
        client, "GET", f"{MEDIA_PREFIX}/{token}/hls/seg-sd.ts"
    )
    assert status == 200
    assert segment == b"SD-SEGMENT"


async def test_cold_start_waits_longer_then_served_media_uses_bounded_retry(
    hass: Any, hass_client_no_auth: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Cold Hall-shaped startup gets a longer budget; live media keeps 8s."""
    base = "https://edge-cold.synthetic.example/manything/cold/"
    playlist_url = base + "index.m3u8"
    api = FakeAPI()
    api.status_payload = {
        "status": "live",
        "live": True,
        "wowza": "edge-cold.synthetic.example",
        "liveStreamName": "cold",
    }
    manager = LiveSessionManager(
        hass,
        api,
        ENTRY_ID,
        lambda uidd: BASE_CAMERA if uidd == UIDD_REL else None,
        keepalive_interval=10,
        idle_timeout=5.0,
        status_timeout=0.5,
    )
    runtime = make_runtime(cameras=[BASE_CAMERA], api=api, live=manager)
    loop = asyncio.get_running_loop()
    started = loop.time()

    def cold_route(_url: str, _kwargs: dict[str, Any]) -> FakeResponse:
        if loop.time() - started < 0.65:
            return FakeResponse(status=502, body=b"cold upstream")
        return FakeResponse(
            body=b"#EXTM3U\n#EXTINF:2.0,\nseg.ts\n",
            headers={"Content-Type": "application/vnd.apple.mpegurl"},
        )

    upstream = FakeClientSession({playlist_url: cold_route})
    monkeypatch.setattr(
        views_module, "_UPSTREAM_MEDIA_INITIAL_BUDGET_SECONDS", 0.25
    )
    monkeypatch.setattr(
        views_module, "_UPSTREAM_MEDIA_COLD_START_BUDGET_SECONDS", 0.9
    )
    monkeypatch.setattr(
        views_module, "_UPSTREAM_MEDIA_TOTAL_BUDGET_SECONDS", 1.2
    )
    monkeypatch.setattr(views_module, "_UPSTREAM_RETRY_DELAY_SECONDS", 0.02)
    monkeypatch.setattr(
        views_module, "_UPSTREAM_MEDIA_RETRY_MAX_DELAY_SECONDS", 0.05
    )
    client = await setup_proxy(
        hass, hass_client_no_auth, monkeypatch, runtime=runtime, upstream=upstream
    )
    viewer = f"ha_native:{UIDD_REL}"
    token = issue(runtime, UIDD_REL, viewer=viewer)
    started = loop.time()
    try:
        status, _headers, body = await request(
            client, "GET", media_path(token, KIND_LIVE_HLS)
        )
        assert status == 200
        assert b"seg.ts" in body
        assert loop.time() - started >= 0.65
        assert manager.media_ready(UIDD_REL) is True
        assert api.command_calls == 1
        assert api.status_calls >= 2

        # Once media has served, a later 5xx still uses the short bounded
        # retry budget instead of the cold-start wait.
        upstream.routes[playlist_url] = FakeResponse(
            status=503, body=b"persistent failure"
        )
        monkeypatch.setattr(
            views_module, "_UPSTREAM_MEDIA_INITIAL_BUDGET_SECONDS", 0.15
        )
        monkeypatch.setattr(
            views_module, "_UPSTREAM_MEDIA_TOTAL_BUDGET_SECONDS", 0.8
        )
        second_started = loop.time()
        status, _headers, body = await request(
            client, "GET", media_path(token, KIND_LIVE_HLS)
        )
        elapsed = loop.time() - second_started
        assert status == 502
        assert elapsed < 0.55
    finally:
        await manager.async_shutdown()


async def test_cold_nested_variant_gets_extended_segment_budget(
    hass: Any, hass_client_no_auth: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Cold Hall-shaped nested variants are not cut off by the warm budget."""
    base = "https://edge-cold-variant.synthetic.example/manything/cold/"
    master_url = base + "index.m3u8"
    variant_url = base + "stream.m3u8"
    api = FakeAPI()
    api.status_payload = {
        "status": "live",
        "live": True,
        "wowza": "edge-cold-variant.synthetic.example",
        "liveStreamName": "cold",
    }
    manager = LiveSessionManager(
        hass,
        api,
        ENTRY_ID,
        lambda uidd: BASE_CAMERA if uidd == UIDD_REL else None,
        keepalive_interval=10,
        idle_timeout=5.0,
        status_timeout=0.5,
    )
    runtime = make_runtime(cameras=[BASE_CAMERA], api=api, live=manager)
    loop = asyncio.get_running_loop()
    started = loop.time()

    def variant_route(_url: str, _kwargs: dict[str, Any]) -> FakeResponse:
        if loop.time() - started < 0.65:
            return FakeResponse(status=502, body=b"cold variant")
        return FakeResponse(
            body=b"#EXTM3U\n#EXTINF:2.0,\nseg.ts\n",
            headers={"Content-Type": "application/vnd.apple.mpegurl"},
        )

    upstream = FakeClientSession(
        {
            master_url: FakeResponse(
                body=(
                    "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000000\n"
                    "stream.m3u8\n"
                ).encode(),
                headers={"Content-Type": "application/vnd.apple.mpegurl"},
            ),
            variant_url: variant_route,
        }
    )
    monkeypatch.setattr(
        views_module, "_UPSTREAM_MEDIA_INITIAL_BUDGET_SECONDS", 0.25
    )
    monkeypatch.setattr(
        views_module, "_UPSTREAM_MEDIA_COLD_START_BUDGET_SECONDS", 0.9
    )
    monkeypatch.setattr(
        views_module, "_UPSTREAM_MEDIA_TOTAL_BUDGET_SECONDS", 1.2
    )
    monkeypatch.setattr(views_module, "_UPSTREAM_SEGMENT_BUDGET_SECONDS", 0.3)
    monkeypatch.setattr(views_module, "_UPSTREAM_RETRY_DELAY_SECONDS", 0.02)
    monkeypatch.setattr(
        views_module, "_UPSTREAM_MEDIA_RETRY_MAX_DELAY_SECONDS", 0.05
    )
    client = await setup_proxy(
        hass, hass_client_no_auth, monkeypatch, runtime=runtime, upstream=upstream
    )
    token = issue(runtime, UIDD_REL, viewer=f"ha_native:{UIDD_REL}")
    started = loop.time()
    try:
        status, _headers, body = await request(
            client, "GET", media_path(token, KIND_LIVE_HLS)
        )
        assert status == 200
        assert manager.media_ready(UIDD_REL) is False
        status, _headers, body = await request(
            client, "GET", f"{MEDIA_PREFIX}/{token}/hls/stream.m3u8"
        )
        assert status == 200
        assert b"seg.ts" in body
        assert loop.time() - started >= 0.65
        assert manager.media_ready(UIDD_REL) is True
        assert api.command_calls == 1
    finally:
        await manager.async_shutdown()
