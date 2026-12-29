"""Security and contract tests for signed media tokens and proxy views.

Every camera, token, host and payload here is synthetic.
"""

from __future__ import annotations

import logging
from types import SimpleNamespace
from typing import Any

import pytest

from homeassistant.setup import async_setup_component

from custom_components.videoloft import media as media_module
from custom_components.videoloft import media_views as views_module
from custom_components.videoloft.const import DOMAIN
from custom_components.videoloft.live import LiveSessionInfo
from custom_components.videoloft.media import (
    KIND_EVENT_THUMBNAIL,
    KIND_LIVE_HLS,
    KIND_LIVE_WHEP,
    KIND_THUMBNAIL,
    MEDIA_PREFIX,
    MediaTokenError,
    MediaTokenSigner,
    media_path,
)
from custom_components.videoloft.media_views import (
    PlaylistError,
    async_register_media_views,
    build_upstream_url,
    rewrite_hls_playlist,
)
from custom_components.videoloft.runtime import VideoloftRuntime

ENTRY_ID = "entry1"
OTHER_ENTRY_ID = "entry2"
UIDD = "owner1.cam1"
OTHER_UIDD = "owner1.cam2"
SECRET = b"synthetic-test-secret-32-bytes!!!!"
UPSTREAM_TOKEN = "synthetic-upstream-secret-token"
CAMERA: dict[str, Any] = {
    "uid": "owner1",
    "id": "cam1",
    "phonename": "Synthetic Camera",
    "logger": "logger-synthetic.example",
    "macAddress": "02:00:00:00:00:02",
}
STREAM_BASE = "https://edge-synthetic.example/manything/stream-synthetic/index.m3u8"
WHEP_URL = "https://edge-synthetic.example/manything/stream-synthetic/whep"


class FakeMediaAPI:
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

    async def get_camera_thumbnail(
        self, uidd: str, logger: str
    ) -> bytes | None:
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
    def __init__(self) -> None:
        self.sessions: dict[str, LiveSessionInfo] = {}
        self.touch_result = True
        self.touch_calls: list[tuple[str, str]] = []

    def set_session(self, uidd: str = UIDD, **overrides: Any) -> LiveSessionInfo:
        values: dict[str, Any] = {
            "uidd": uidd,
            "state": "active",
            "hls_url": STREAM_BASE,
            "whep_url": WHEP_URL,
            "protocol": "webrtc",
            "viewers": 1,
            "last_error": None,
        }
        values.update(overrides)
        info = LiveSessionInfo(**values)
        self.sessions[uidd] = info
        return info

    def get_session(self, uidd: str) -> LiveSessionInfo | None:
        return self.sessions.get(uidd)

    async def async_touch(self, uidd: str, viewer_id: str) -> bool:
        self.touch_calls.append((uidd, viewer_id))
        return bool(
            self.touch_result
            and uidd in self.sessions
            and viewer_id
        )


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
        assert self.session.response is not None
        return self.session.response

    async def __aexit__(self, *args: Any) -> bool:
        return False


class FakeClientSession:
    def __init__(
        self,
        response: FakeResponse | None = None,
        error: Exception | None = None,
    ) -> None:
        self.response = response
        self.error = error
        self.requests: list[dict[str, Any]] = []
        self.closed = False

    def request(
        self,
        method: str,
        url: str,
        *,
        headers: dict[str, str] | None = None,
        data: bytes | None = None,
        timeout: Any = None,
        allow_redirects: bool = True,
        **kwargs: Any,
    ) -> FakeResponseContext:
        self.requests.append(
            {
                "method": method,
                "url": url,
                "headers": dict(headers or {}),
                "data": data,
                "timeout": timeout,
                "allow_redirects": allow_redirects,
            }
        )
        return FakeResponseContext(self)


def make_runtime(
    *,
    entry_id: str = ENTRY_ID,
    api: FakeMediaAPI | None = None,
    live: FakeLive | None = None,
    signer: MediaTokenSigner | None = None,
    cameras: list[dict[str, Any]] | None = None,
) -> VideoloftRuntime:
    return VideoloftRuntime(
        entry_id=entry_id,
        api=api if api is not None else FakeMediaAPI(),
        coordinator=SimpleNamespace(
            data=[CAMERA] if cameras is None else cameras
        ),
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
        views_module, "_get_client_session", lambda hass: client_session
    )
    client = await hass_client_no_auth()
    return client, runtime, client_session


def issue_thumbnail_token(
    signer: MediaTokenSigner,
    *,
    kind: str = KIND_THUMBNAIL,
    camera_uidd: str = UIDD,
    entry_id: str = ENTRY_ID,
    user_id: str = "ha-user-1",
    viewer_id: str | None = None,
    event_id: str | None = None,
) -> str:
    token, _exp = signer.issue(
        user_id=user_id,
        entry_id=entry_id,
        kind=kind,
        camera_uidd=camera_uidd,
        viewer_id=viewer_id,
        event_id=event_id,
    )
    return token


def assert_no_public_cache(headers: Any) -> None:
    cache_control = headers.get("Cache-Control", "")
    lowered = cache_control.lower()
    assert "private" in lowered
    assert "no-store" in lowered
    assert "public" not in lowered


async def http_request(
    client: Any, method: str, path: str, **kwargs: Any
) -> tuple[int, Any, bytes]:
    async with client.request(method, path, **kwargs) as response:
        body = await response.read()
        return response.status, response.headers, body


def assert_plain_error(status: int, headers: Any, body: bytes, expected: int) -> None:
    assert status == expected
    assert headers.get("Content-Type", "").startswith("text/plain")
    assert_no_public_cache(headers)
    assert len(body) < 200


# ---------------------------------------------------------------------------
# Token signer
# ---------------------------------------------------------------------------


def test_media_token_issue_and_verify_claims() -> None:
    signer = MediaTokenSigner(secret=SECRET, ttl=120)
    token, expires_at = signer.issue(
        user_id="ha-user-1",
        entry_id=ENTRY_ID,
        kind=KIND_EVENT_THUMBNAIL,
        camera_uidd=UIDD,
        viewer_id="viewer-1",
        event_id="event-synthetic-1",
    )
    assert isinstance(token, str)
    assert token.count(".") == 1
    assert expires_at > 0
    claims = signer.verify(token)
    assert claims == {
        "sub": "ha-user-1",
        "entry": ENTRY_ID,
        "kind": KIND_EVENT_THUMBNAIL,
        "cam": UIDD,
        "viewer": "viewer-1",
        "eid": "event-synthetic-1",
        "exp": expires_at,
    }


def test_media_token_rejects_tamper_expiry_and_malformed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(media_module.time, "time", lambda: 5000.0)
    signer = MediaTokenSigner(secret=SECRET, ttl=10)
    token, expires_at = signer.issue(
        user_id="user-1",
        entry_id=ENTRY_ID,
        kind=KIND_THUMBNAIL,
        camera_uidd=UIDD,
    )
    assert expires_at == 5010

    payload_part, sig_part = token.split(".", 1)
    tampered_sig = sig_part[:-1] + ("A" if sig_part[-1] != "A" else "B")
    with pytest.raises(MediaTokenError):
        signer.verify(f"{payload_part}.{tampered_sig}")

    # Tampering the payload invalidates the signature.
    tampered_payload = payload_part[:-1] + (
        "A" if payload_part[-1] != "A" else "B"
    )
    with pytest.raises(MediaTokenError):
        signer.verify(f"{tampered_payload}.{sig_part}")

    for bad in (
        "",
        "not-a-token",
        "a.b.c",
        "!!!.!!!",
        ".",
        token + "x",
        payload_part,
        "é.é",
        f"{payload_part}.é",
    ):
        with pytest.raises(MediaTokenError):
            signer.verify(bad)

    with pytest.raises(MediaTokenError):
        MediaTokenSigner(secret=b"other-secret").verify(token)

    # At expiry boundary the token is rejected.
    monkeypatch.setattr(media_module.time, "time", lambda: 5010.0)
    with pytest.raises(MediaTokenError):
        signer.verify(token)
    monkeypatch.setattr(media_module.time, "time", lambda: 5009.0)
    assert signer.verify(token)["kind"] == KIND_THUMBNAIL


def test_media_token_issue_validates_arguments() -> None:
    signer = MediaTokenSigner(secret=SECRET)
    with pytest.raises(ValueError):
        signer.issue(
            user_id="u",
            entry_id="e",
            kind="unknown",
            camera_uidd=UIDD,
        )
    with pytest.raises(ValueError):
        signer.issue(
            user_id="",
            entry_id="e",
            kind=KIND_THUMBNAIL,
            camera_uidd=UIDD,
        )
    with pytest.raises(ValueError):
        signer.issue(
            user_id="u",
            entry_id="e",
            kind=KIND_THUMBNAIL,
            camera_uidd="",
        )


def test_media_paths_match_contract() -> None:
    token = "abc.def"
    assert media_path(token, KIND_THUMBNAIL) == (
        f"{MEDIA_PREFIX}/{token}/thumbnail"
    )
    assert media_path(token, KIND_EVENT_THUMBNAIL) == (
        f"{MEDIA_PREFIX}/{token}/event-thumb"
    )
    assert media_path(token, KIND_LIVE_HLS) == (
        f"{MEDIA_PREFIX}/{token}/live.m3u8"
    )
    assert media_path(token, KIND_LIVE_WHEP) == (
        f"{MEDIA_PREFIX}/{token}/whep"
    )
    with pytest.raises(ValueError):
        media_path(token, "other")


# ---------------------------------------------------------------------------
# Thumbnail and event thumbnail views
# ---------------------------------------------------------------------------


async def test_thumbnail_view_serves_on_demand_with_private_headers(
    hass: Any, hass_client_no_auth: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    api = FakeMediaAPI()
    runtime = make_runtime(api=api)
    client, runtime, _ = await setup_views(
        hass, hass_client_no_auth, monkeypatch, runtime=runtime
    )
    token = issue_thumbnail_token(runtime.media)

    # Unauthenticated HA client can use the scoped token; upstream is on demand.
    assert api.thumb_calls == []
    status, headers, body = await http_request(
        client, "GET", media_path(token, KIND_THUMBNAIL)
    )
    assert status == 200
    assert body == api.thumbnail
    assert headers.get("Content-Type") == "image/jpeg"
    assert_no_public_cache(headers)
    assert api.thumb_calls == [(UIDD, CAMERA["logger"])]

    # A second request is another on-demand fetch (no background preloading).
    status, headers, body = await http_request(
        client, "GET", media_path(token, KIND_THUMBNAIL)
    )
    assert status == 200
    assert len(api.thumb_calls) == 2


async def test_event_thumbnail_view_and_missing_eid_rejected(
    hass: Any, hass_client_no_auth: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    api = FakeMediaAPI()
    runtime = make_runtime(api=api)
    client, runtime, _ = await setup_views(
        hass, hass_client_no_auth, monkeypatch, runtime=runtime
    )
    token = issue_thumbnail_token(
        runtime.media,
        kind=KIND_EVENT_THUMBNAIL,
        event_id="event-synthetic-42",
    )
    status, headers, body = await http_request(
        client, "GET", media_path(token, KIND_EVENT_THUMBNAIL)
    )
    assert status == 200
    assert body == api.event_thumbnail
    assert headers.get("Content-Type") == "image/png"
    assert_no_public_cache(headers)
    assert api.event_calls == [
        (CAMERA["logger"], UIDD, "event-synthetic-42")
    ]

    no_eid = issue_thumbnail_token(
        runtime.media, kind=KIND_EVENT_THUMBNAIL, event_id=None
    )
    status, headers, body = await http_request(
        client, "GET", media_path(no_eid, KIND_EVENT_THUMBNAIL)
    )
    assert_plain_error(status, headers, body, 403)
    assert api.event_calls == [
        (CAMERA["logger"], UIDD, "event-synthetic-42")
    ]


async def test_thumbnail_upstream_failures_are_safe(
    hass: Any, hass_client_no_auth: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    api = FakeMediaAPI()
    runtime = make_runtime(api=api)
    client, runtime, _ = await setup_views(
        hass, hass_client_no_auth, monkeypatch, runtime=runtime
    )
    token = issue_thumbnail_token(runtime.media)

    api.thumbnail = None
    status, headers, body = await http_request(
        client, "GET", media_path(token, KIND_THUMBNAIL)
    )
    assert_plain_error(status, headers, body, 404)

    api.thumbnail_error = RuntimeError(
        "https://private.example/thumb?token=UPSTREAM-SECRET"
    )
    status, headers, body = await http_request(
        client, "GET", media_path(token, KIND_THUMBNAIL)
    )
    assert_plain_error(status, headers, body, 502)
    assert b"UPSTREAM-SECRET" not in body
    assert b"private.example" not in body


# ---------------------------------------------------------------------------
# Authorization / scoping rejection
# ---------------------------------------------------------------------------


async def test_media_token_rejections_are_scoped_and_plain(
    hass: Any, hass_client_no_auth: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    api = FakeMediaAPI()
    runtime = make_runtime(api=api)
    client, runtime, _ = await setup_views(
        hass, hass_client_no_auth, monkeypatch, runtime=runtime
    )
    signer = runtime.media
    valid = issue_thumbnail_token(signer)

    # Malformed and tampered tokens -> 401.
    for bad_token in (
        "garbage",
        "a.b",
        "!!!.!!!",
        valid[:-1] + ("A" if valid[-1] != "A" else "B"),
    ):
        status, headers, body = await http_request(
            client, "GET", f"{MEDIA_PREFIX}/{bad_token}/thumbnail"
        )
        assert_plain_error(status, headers, body, 401)

    # Expired token -> 401.
    expired = str
    old_time = media_module.time.time
    try:
        monkeypatch.setattr(media_module.time, "time", lambda: 100.0)
        expired = issue_thumbnail_token(signer)
        monkeypatch.setattr(media_module.time, "time", lambda: 100000.0)
        status, headers, body = await http_request(
            client, "GET", media_path(expired, KIND_THUMBNAIL)
        )
        assert_plain_error(status, headers, body, 401)
    finally:
        monkeypatch.setattr(media_module.time, "time", old_time)

    # Wrong kind -> 403.
    status, headers, body = await http_request(
        client, "GET", media_path(valid, KIND_EVENT_THUMBNAIL)
    )
    assert_plain_error(status, headers, body, 403)

    # Wrong camera -> 404.
    wrong_camera = issue_thumbnail_token(signer, camera_uidd=OTHER_UIDD)
    status, headers, body = await http_request(
        client, "GET", media_path(wrong_camera, KIND_THUMBNAIL)
    )
    assert_plain_error(status, headers, body, 404)

    # Unknown runtime entry -> 404.
    unknown_entry = issue_thumbnail_token(signer, entry_id="no-such-entry")
    status, headers, body = await http_request(
        client, "GET", media_path(unknown_entry, KIND_THUMBNAIL)
    )
    assert_plain_error(status, headers, body, 404)

    # Token signed by a different secret for an existing entry -> 401.
    foreign = MediaTokenSigner(secret=b"different-secret")
    foreign_token = issue_thumbnail_token(foreign)
    status, headers, body = await http_request(
        client, "GET", media_path(foreign_token, KIND_THUMBNAIL)
    )
    assert_plain_error(status, headers, body, 401)

    # A second entry's signer is isolated from entry1's runtime.
    other_signer = MediaTokenSigner(secret=b"entry2-secret")
    other_runtime = make_runtime(
        entry_id=OTHER_ENTRY_ID, signer=other_signer
    )
    hass.data[DOMAIN][OTHER_ENTRY_ID] = other_runtime
    entry2_token = issue_thumbnail_token(other_signer, entry_id=ENTRY_ID)
    status, headers, body = await http_request(
        client, "GET", media_path(entry2_token, KIND_THUMBNAIL)
    )
    assert_plain_error(status, headers, body, 401)

    # None of the rejected requests reached upstream.
    assert api.thumb_calls == []
    assert api.token_calls == 0


async def test_media_token_cannot_access_other_camera_data(
    hass: Any, hass_client_no_auth: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    api = FakeMediaAPI()
    runtime = make_runtime(api=api, cameras=[CAMERA])
    client, runtime, _ = await setup_views(
        hass, hass_client_no_auth, monkeypatch, runtime=runtime
    )
    token = issue_thumbnail_token(runtime.media, camera_uidd=UIDD)
    status, headers, body = await http_request(
        client, "GET", media_path(token, KIND_THUMBNAIL)
    )
    assert status == 200
    assert api.thumb_calls == [(UIDD, CAMERA["logger"])]

    other = issue_thumbnail_token(runtime.media, camera_uidd=OTHER_UIDD)
    status, headers, body = await http_request(
        client, "GET", media_path(other, KIND_THUMBNAIL)
    )
    assert_plain_error(status, headers, body, 404)
    assert api.thumb_calls == [(UIDD, CAMERA["logger"])]


# ---------------------------------------------------------------------------
# HLS playlist and segment proxy
# ---------------------------------------------------------------------------


async def test_hls_playlist_proxy_rewrites_and_authenticates(
    hass: Any, hass_client_no_auth: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    playlist = (
        "#EXTM3U\n"
        "#EXT-X-VERSION:3\n"
        "#EXT-X-TARGETDURATION:2\n"
        '#EXT-X-MAP:URI="init.mp4"\n'
        "#EXTINF:2.0,\n"
        "segment-1.ts\n"
        "#EXTINF:2.0,\n"
        "sub/segment-2.ts\n"
    )
    upstream = FakeClientSession(
        FakeResponse(
            status=200,
            body=playlist.encode(),
            headers={"Content-Type": "application/vnd.apple.mpegurl"},
        )
    )
    live = FakeLive()
    live.set_session()
    runtime = make_runtime(live=live)
    client, runtime, upstream = await setup_views(
        hass,
        hass_client_no_auth,
        monkeypatch,
        runtime=runtime,
        upstream=upstream,
    )
    token = issue_thumbnail_token(
        runtime.media,
        kind=KIND_LIVE_HLS,
        viewer_id="viewer-1",
    )
    status, headers, body = await http_request(
        client, "GET", media_path(token, KIND_LIVE_HLS)
    )
    assert status == 200
    assert headers.get("Content-Type") == "application/vnd.apple.mpegurl"
    assert_no_public_cache(headers)
    text = body.decode()
    assert f"{MEDIA_PREFIX}/{token}/hls/segment-1.ts" in text
    assert f"{MEDIA_PREFIX}/{token}/hls/sub/segment-2.ts" in text
    assert f'URI="{MEDIA_PREFIX}/{token}/hls/init.mp4"' in text
    assert "edge-synthetic.example" not in text
    assert STREAM_BASE not in text

    assert live.touch_calls == [(UIDD, "viewer-1")]
    assert len(upstream.requests) == 1
    request = upstream.requests[0]
    assert request["method"] == "GET"
    assert request["url"] == STREAM_BASE
    assert request["headers"]["Authorization"] == (
        f"ManythingToken {UPSTREAM_TOKEN}"
    )
    assert upstream.closed is True


@pytest.mark.parametrize(
    "unsafe_uri",
    [
        "../secret.ts",
        "sub/../../secret.ts",
        "/absolute.ts",
        "https://evil.example/segment.ts",
        "//evil.example/segment.ts",
        "http://edge-synthetic.example/manything/stream-synthetic/segment.ts",
    ],
)
async def test_hls_playlist_rejects_unsafe_uris_with_502(
    hass: Any,
    hass_client_no_auth: Any,
    monkeypatch: pytest.MonkeyPatch,
    unsafe_uri: str,
) -> None:
    playlist = f"#EXTM3U\n#EXTINF:2.0,\n{unsafe_uri}\n"
    upstream = FakeClientSession(
        FakeResponse(status=200, body=playlist.encode())
    )
    live = FakeLive()
    live.set_session()
    runtime = make_runtime(live=live)
    client, runtime, upstream = await setup_views(
        hass,
        hass_client_no_auth,
        monkeypatch,
        runtime=runtime,
        upstream=upstream,
    )
    token = issue_thumbnail_token(
        runtime.media, kind=KIND_LIVE_HLS, viewer_id="viewer-1"
    )
    status, headers, body = await http_request(
        client, "GET", media_path(token, KIND_LIVE_HLS)
    )
    assert_plain_error(status, headers, body, 502)
    assert b"evil.example" not in body
    assert b"secret" not in body


async def test_hls_segment_proxy_forwards_range_and_query(
    hass: Any, hass_client_no_auth: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    upstream = FakeClientSession(
        FakeResponse(
            status=206,
            body=b"SEG",
            headers={
                "Content-Type": "video/mp2t",
                "Content-Range": "bytes 0-2/900",
                "Accept-Ranges": "bytes",
            },
        )
    )
    live = FakeLive()
    live.set_session()
    runtime = make_runtime(live=live)
    client, runtime, upstream = await setup_views(
        hass,
        hass_client_no_auth,
        monkeypatch,
        runtime=runtime,
        upstream=upstream,
    )
    token = issue_thumbnail_token(
        runtime.media, kind=KIND_LIVE_HLS, viewer_id="viewer-1"
    )
    status, headers, body = await http_request(
        client,
        "GET",
        f"{media_path(token, KIND_LIVE_HLS)[:-len('live.m3u8')]}hls/sub/seg-1.ts?part=2",
        headers={"Range": "bytes=0-2"},
    )
    assert status == 206
    assert body == b"SEG"
    assert headers.get("Content-Type") == "video/mp2t"
    assert headers.get("Content-Range") == "bytes 0-2/900"
    assert headers.get("Accept-Ranges") == "bytes"
    assert_no_public_cache(headers)
    assert live.touch_calls == [(UIDD, "viewer-1")]

    assert len(upstream.requests) == 1
    request = upstream.requests[0]
    assert request["method"] == "GET"
    assert request["url"] == (
        "https://edge-synthetic.example/manything/stream-synthetic/sub/seg-1.ts?part=2"
    )
    assert request["headers"]["Range"] == "bytes=0-2"
    assert request["headers"]["Authorization"] == (
        f"ManythingToken {UPSTREAM_TOKEN}"
    )


async def test_hls_segment_without_range_does_not_send_range(
    hass: Any, hass_client_no_auth: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    upstream = FakeClientSession(
        FakeResponse(status=200, body=b"SEG")
    )
    live = FakeLive()
    live.set_session()
    runtime = make_runtime(live=live)
    client, runtime, upstream = await setup_views(
        hass,
        hass_client_no_auth,
        monkeypatch,
        runtime=runtime,
        upstream=upstream,
    )
    token = issue_thumbnail_token(
        runtime.media, kind=KIND_LIVE_HLS, viewer_id="viewer-1"
    )
    status, _, body = await http_request(
        client, "GET", f"{MEDIA_PREFIX}/{token}/hls/seg.ts"
    )
    assert status == 200
    assert body == b"SEG"
    assert "Range" not in upstream.requests[0]["headers"]
    assert upstream.requests[0]["url"] == (
        "https://edge-synthetic.example/manything/stream-synthetic/seg.ts"
    )


async def test_hls_segment_rejections_and_upstream_errors(
    hass: Any, hass_client_no_auth: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    live = FakeLive()
    live.set_session()
    runtime = make_runtime(live=live)
    upstream = FakeClientSession(FakeResponse(status=500, body=b"secret body"))
    client, runtime, upstream = await setup_views(
        hass,
        hass_client_no_auth,
        monkeypatch,
        runtime=runtime,
        upstream=upstream,
    )
    token = issue_thumbnail_token(
        runtime.media, kind=KIND_LIVE_HLS, viewer_id="viewer-1"
    )
    segment_path = f"{MEDIA_PREFIX}/{token}/hls/x"

    # Upstream error and exception -> plain 502 without body leakage.
    status, headers, body = await http_request(client, "GET", segment_path)
    assert_plain_error(status, headers, body, 502)
    assert b"secret body" not in body
    upstream.error = RuntimeError(
        "upstream failed https://secret.example/?token=UPSTREAM-SECRET"
    )
    status, headers, body = await http_request(client, "GET", segment_path)
    assert_plain_error(status, headers, body, 502)
    assert b"UPSTREAM-SECRET" not in body

    # No active session -> 410 before upstream.
    live.sessions.clear()
    upstream.requests.clear()
    status, headers, body = await http_request(client, "GET", segment_path)
    assert_plain_error(status, headers, body, 410)
    assert upstream.requests == []

    # Session active, but touch false (viewer lease expired) -> 410.
    live.set_session()
    live.touch_result = False
    status, headers, body = await http_request(client, "GET", segment_path)
    assert_plain_error(status, headers, body, 410)
    assert upstream.requests == []

    # Error/unavailable session -> 410 even if URLs are still present.
    live.touch_result = True
    live.set_session(state="error", last_error="Live status failed")
    status, headers, body = await http_request(client, "GET", segment_path)
    assert_plain_error(status, headers, body, 410)
    assert upstream.requests == []

    # Missing upstream URL -> 404 after valid active lease.
    live.set_session(hls_url=None)
    status, headers, body = await http_request(client, "GET", segment_path)
    assert_plain_error(status, headers, body, 404)
    assert upstream.requests == []


@pytest.mark.parametrize(
    "bad_path",
    [
        "../secret.ts",
        "sub/../../secret.ts",
        "/absolute.ts",
        "https://evil.example/segment.ts",
        "//evil.example/segment.ts",
        "sub\\segment.ts",
        "a//b.ts",
        "a/./b.ts",
        "a/%2e%2e/b.ts",
    ],
)
def test_build_upstream_url_rejects_unsafe_paths(bad_path: str) -> None:
    with pytest.raises(PlaylistError):
        build_upstream_url(STREAM_BASE, bad_path)


def test_build_upstream_url_stays_within_stream_base() -> None:
    assert build_upstream_url(STREAM_BASE, "segment.ts", "x=1") == (
        "https://edge-synthetic.example/manything/stream-synthetic/segment.ts?x=1"
    )
    assert build_upstream_url(STREAM_BASE, "sub/nested.m3u8") == (
        "https://edge-synthetic.example/manything/stream-synthetic/sub/nested.m3u8"
    )


def test_rewrite_hls_playlist_unit_safety() -> None:
    token = "abc.def"
    playlist = (
        "#EXTM3U\n"
        '#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\n'
        "seg.ts\n"
        "nested/list.m3u8?x=1\n"
    )
    rewritten = rewrite_hls_playlist(
        playlist, token=token, base_url=STREAM_BASE
    )
    assert f"{MEDIA_PREFIX}/{token}/hls/seg.ts" in rewritten
    assert f"{MEDIA_PREFIX}/{token}/hls/nested/list.m3u8?x=1" in rewritten
    assert f'URI="{MEDIA_PREFIX}/{token}/hls/key.bin"' in rewritten
    assert "edge-synthetic.example" not in rewritten

    for bad_uri in (
        "../escape.ts",
        "https://evil.example/x.ts",
        "//evil.example/x.ts",
        "/absolute.ts",
        "sub/../../x.ts",
    ):
        with pytest.raises(PlaylistError):
            rewrite_hls_playlist(
                f"#EXTM3U\n{bad_uri}\n", token=token, base_url=STREAM_BASE
            )
        with pytest.raises(PlaylistError):
            rewrite_hls_playlist(
                f'#EXTM3U\n#EXT-X-MAP:URI="{bad_uri}"\n',
                token=token,
                base_url=STREAM_BASE,
            )


@pytest.mark.parametrize(
    "malicious_path",
    [
        "%2e%2e/%2e%2e/secret.ts",
        "sub/%2e%2e/%2e%2e/secret.ts",
        "%2Fetc%2Fpasswd",
        "https%3A%2F%2Fevil.example%2Fx.ts",
        "http%3Aevil",
        "sub%5C..%5Csecret.ts",
        "sub//secret.ts",
    ],
)
async def test_hls_segment_route_rejects_traversal_and_absolute_urls(
    hass: Any,
    hass_client_no_auth: Any,
    monkeypatch: pytest.MonkeyPatch,
    malicious_path: str,
) -> None:
    upstream = FakeClientSession(FakeResponse(status=200, body=b"SHOULD-NOT-FETCH"))
    live = FakeLive()
    live.set_session()
    runtime = make_runtime(live=live)
    client, runtime, upstream = await setup_views(
        hass,
        hass_client_no_auth,
        monkeypatch,
        runtime=runtime,
        upstream=upstream,
    )
    token = issue_thumbnail_token(
        runtime.media, kind=KIND_LIVE_HLS, viewer_id="viewer-1"
    )
    status, _headers, body = await http_request(
        client,
        "GET",
        f"{MEDIA_PREFIX}/{token}/hls/{malicious_path}",
    )
    assert status in (401, 403, 404, 410)
    assert b"SHOULD-NOT-FETCH" not in body
    assert upstream.requests == []


# ---------------------------------------------------------------------------
# WHEP proxy
# ---------------------------------------------------------------------------


async def test_whep_proxy_forwards_sdp_with_auth_and_closes_upstream(
    hass: Any, hass_client_no_auth: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    upstream = FakeClientSession(
        FakeResponse(
            status=201,
            body=b"v=0\r\nsynthetic-answer",
            headers={
                "Content-Type": "application/sdp",
                "Location": "https://edge-synthetic.example/secret-location",
            },
        )
    )
    live = FakeLive()
    live.set_session()
    runtime = make_runtime(live=live)
    client, runtime, upstream = await setup_views(
        hass,
        hass_client_no_auth,
        monkeypatch,
        runtime=runtime,
        upstream=upstream,
    )
    token = issue_thumbnail_token(
        runtime.media, kind=KIND_LIVE_WHEP, viewer_id="viewer-1"
    )
    offer = b"v=0\r\nsynthetic-offer"
    status, headers, body = await http_request(
        client,
        "POST",
        media_path(token, KIND_LIVE_WHEP),
        data=offer,
        headers={"Content-Type": "application/sdp"},
    )
    assert status == 201
    assert body == b"v=0\r\nsynthetic-answer"
    assert headers.get("Content-Type") == "application/sdp"
    assert_no_public_cache(headers)
    assert "Location" not in headers
    assert "secret-location" not in str(headers)
    assert live.touch_calls == [(UIDD, "viewer-1")]
    assert upstream.closed is True
    assert len(upstream.requests) == 1
    request = upstream.requests[0]
    assert request["method"] == "POST"
    assert request["url"] == WHEP_URL
    assert request["headers"]["Authorization"] == (
        f"ManythingToken {UPSTREAM_TOKEN}"
    )
    assert request["headers"]["Content-Type"] == "application/sdp"
    assert request["data"] == offer


async def test_whep_upstream_failure_is_502(
    hass: Any, hass_client_no_auth: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    upstream = FakeClientSession(FakeResponse(status=503, body=b"secret"))
    live = FakeLive()
    live.set_session()
    runtime = make_runtime(live=live)
    client, runtime, upstream = await setup_views(
        hass,
        hass_client_no_auth,
        monkeypatch,
        runtime=runtime,
        upstream=upstream,
    )
    token = issue_thumbnail_token(
        runtime.media, kind=KIND_LIVE_WHEP, viewer_id="viewer-1"
    )
    status, headers, body = await http_request(
        client,
        "POST",
        media_path(token, KIND_LIVE_WHEP),
        data=b"v=0\r\n",
        headers={"Content-Type": "application/sdp"},
    )
    assert_plain_error(status, headers, body, 502)
    assert b"secret" not in body

    live.set_session(whep_url=None)
    status, headers, body = await http_request(
        client,
        "POST",
        media_path(token, KIND_LIVE_WHEP),
        data=b"v=0\r\n",
    )
    assert_plain_error(status, headers, body, 404)

    live.set_session()
    live.touch_result = False
    status, headers, body = await http_request(
        client,
        "POST",
        media_path(token, KIND_LIVE_WHEP),
        data=b"v=0\r\n",
    )
    assert_plain_error(status, headers, body, 410)


# ---------------------------------------------------------------------------
# Live token claim checks, idempotent registration and logging
# ---------------------------------------------------------------------------


async def test_live_tokens_require_viewer_and_matching_kind(
    hass: Any, hass_client_no_auth: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    live = FakeLive()
    live.set_session()
    runtime = make_runtime(live=live)
    client, runtime, _ = await setup_views(
        hass, hass_client_no_auth, monkeypatch, runtime=runtime
    )

    no_viewer = issue_thumbnail_token(runtime.media, kind=KIND_LIVE_HLS)
    status, headers, body = await http_request(
        client, "GET", media_path(no_viewer, KIND_LIVE_HLS)
    )
    assert_plain_error(status, headers, body, 403)

    hls_token = issue_thumbnail_token(
        runtime.media, kind=KIND_LIVE_HLS, viewer_id="viewer-1"
    )
    status, headers, body = await http_request(
        client, "POST", media_path(hls_token, KIND_LIVE_WHEP), data=b"v=0\r\n"
    )
    assert_plain_error(status, headers, body, 403)

    whep_token = issue_thumbnail_token(
        runtime.media, kind=KIND_LIVE_WHEP, viewer_id="viewer-1"
    )
    status, headers, body = await http_request(
        client, "GET", media_path(whep_token, KIND_LIVE_HLS)
    )
    assert_plain_error(status, headers, body, 403)

    # A thumbnail token cannot be used on a live route either.
    thumb_token = issue_thumbnail_token(runtime.media)
    status, headers, body = await http_request(
        client, "GET", media_path(thumb_token, KIND_LIVE_HLS)
    )
    assert_plain_error(status, headers, body, 403)


async def test_register_media_views_is_idempotent(
    hass: Any, hass_client_no_auth: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert await async_setup_component(hass, "http", {})
    before = len(list(hass.http.app.router.routes()))
    await async_register_media_views(hass)
    after_first = len(list(hass.http.app.router.routes()))
    await async_register_media_views(hass)
    after_second = len(list(hass.http.app.router.routes()))
    assert after_first > before
    assert after_second == after_first
    assert len(hass.data["videoloft_media_views"]) == 7


async def test_media_views_never_log_tokens_or_secrets(
    hass: Any,
    hass_client_no_auth: Any,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    api = FakeMediaAPI()
    live = FakeLive()
    live.set_session()
    runtime = make_runtime(api=api, live=live)
    upstream = FakeClientSession(FakeResponse(status=500, body=b"secret"))
    client, runtime, upstream = await setup_views(
        hass,
        hass_client_no_auth,
        monkeypatch,
        runtime=runtime,
        upstream=upstream,
    )
    token = issue_thumbnail_token(
        runtime.media, kind=KIND_LIVE_HLS, viewer_id="viewer-1"
    )
    thumb = issue_thumbnail_token(runtime.media)

    async def make_requests() -> None:
        await http_request(client, "GET", media_path(thumb, KIND_THUMBNAIL))
        await http_request(client, "GET", media_path(token, KIND_LIVE_HLS))
        await http_request(
            client, "GET", f"{MEDIA_PREFIX}/{token}/hls/bad/../path"
        )
        await http_request(
            client, "GET", f"{MEDIA_PREFIX}/tampered.token/thumbnail"
        )

    # Our integration must never emit any log records for media requests.
    # Capture globally at DEBUG to catch accidental debug logs from our code.
    with caplog.at_level(logging.DEBUG):
        await make_requests()
    assert not [
        record
        for record in caplog.records
        if record.name.startswith("custom_components.videoloft")
    ]
    # Secrets that only our code could know never appear even at DEBUG.
    assert UPSTREAM_TOKEN not in caplog.text
    assert "synthetic-test-secret" not in caplog.text
    assert "password" not in caplog.text.lower()

    # At normal warning level, even the media tokens must not appear in logs.
    caplog.clear()
    caplog.set_level(logging.WARNING)
    await make_requests()
    logged = caplog.text
    assert token not in logged
    assert thumb not in logged
    assert UPSTREAM_TOKEN not in logged
    assert "synthetic-test-secret" not in logged
    assert "password" not in logged.lower()
