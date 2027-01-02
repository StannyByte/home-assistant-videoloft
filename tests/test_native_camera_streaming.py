"""Native camera entity and HA WebRTC provider lifecycle tests.

All hosts, cameras, tokens, media and answers in this file are synthetic.
"""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
import sys
import time
import types
from types import SimpleNamespace
from typing import Any

import pytest

# The local HA test venv lacks the optional PyTurboJPEG binary dependency.
try:
    import turbojpeg as _turbojpeg  # noqa: F401
except ImportError:
    _turbojpeg = types.ModuleType("turbojpeg")

    class _TurboJPEG:
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            pass

    _turbojpeg.TurboJPEG = _TurboJPEG
    sys.modules["turbojpeg"] = _turbojpeg

from custom_components.videoloft import camera as camera_module
from custom_components.videoloft import media as media_module
from custom_components.videoloft import webrtc as webrtc_module
from custom_components.videoloft.const import DOMAIN
from custom_components.videoloft.live import LiveSessionInfo
from custom_components.videoloft.media import MediaTokenSigner
from custom_components.videoloft.runtime import VideoloftRuntime

ENTRY_ID = "entry-native"
UIDD = "owner1.cam1"
SECRET = b"synthetic-native-test-secret-32-byte!"
CAMERA: dict[str, Any] = {
    "uid": "owner1",
    "id": "cam1",
    "phonename": "Synthetic Native Camera",
    "logger": "logger-synthetic.example",
    "wowza": "edge-synthetic.example",
    "macAddress": "02:00:00:00:00:03",
}
WHEP_URL = "https://edge-synthetic.example/manything/stream-synthetic/whep"
ANSWER_SDP = "v=0\r\no=- 2 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n"
OFFER_NO_CANDIDATES = (
    "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n"
    "m=video 9 UDP/TLS/RTP/SAVPF 96\r\n"
)


class FakeAPI:
    def __init__(self, token: str | None = "synthetic-upstream-token", failures: int = 0) -> None:
        self.token = token
        self.failures = failures
        self.calls = 0

    async def get_token(self) -> str | None:
        self.calls += 1
        if self.failures > 0:
            self.failures -= 1
            raise RuntimeError("synthetic token failure")
        return self.token


class FakeLive:
    def __init__(
        self,
        *,
        whep_url: str | None = WHEP_URL,
        whep_url_sd: str | None = None,
        states: list[str] | None = None,
        start_gate: asyncio.Event | None = None,
        heartbeat_result: bool = True,
        stop_error: bool = False,
    ) -> None:
        self.whep_url = whep_url
        self.whep_url_sd = whep_url_sd
        self.states = list(states or ["active"])
        self.start_gate = start_gate
        self.heartbeat_result = heartbeat_result
        self.stop_error = stop_error
        self.start_calls: list[tuple[str, str, str]] = []
        self.stop_calls: list[tuple[str, str]] = []
        self.heartbeat_calls: list[tuple[str, str]] = []

    async def async_start(self, uidd: str, viewer_id: str, *, prefer: str = "webrtc") -> LiveSessionInfo:
        self.start_calls.append((uidd, viewer_id, prefer))
        if self.start_gate is not None:
            await self.start_gate.wait()
        state = self.states.pop(0) if len(self.states) > 1 else self.states[0]
        return LiveSessionInfo(
            uidd=uidd,
            state=state,
            whep_url=self.whep_url if state == "active" else None,
            whep_url_sd=self.whep_url_sd if state == "active" else None,
            hls_url=None,
            protocol="webrtc" if state == "active" else None,
            viewers=1,
            last_error=None if state == "active" else "Synthetic failure",
        )

    async def async_stop(self, uidd: str, viewer_id: str) -> None:
        self.stop_calls.append((uidd, viewer_id))
        if self.stop_error:
            raise RuntimeError("synthetic stop failure")

    async def async_heartbeat(self, uidd: str, viewer_id: str) -> bool:
        self.heartbeat_calls.append((uidd, viewer_id))
        return self.heartbeat_result


class FakeResponse:
    def __init__(self, status: int = 200, body: bytes = ANSWER_SDP.encode()) -> None:
        self.status = status
        self.body = body
        self.headers: dict[str, str] = {}

    async def read(self) -> bytes:
        if self.status < 200 or self.status >= 300:
            raise RuntimeError("synthetic upstream failure")
        return self.body


class FakeClientSession:
    def __init__(self, responses: list[Any] | None = None) -> None:
        self.responses = list(responses or [FakeResponse()])
        self.calls: list[dict[str, Any]] = []

    @asynccontextmanager
    async def post(
        self,
        url: str,
        *,
        headers: dict[str, str] | None = None,
        data: bytes | None = None,
        timeout: Any = None,
        allow_redirects: bool = True,
    ):
        self.calls.append(
            {
                "url": url,
                "headers": dict(headers or {}),
                "data": data or b"",
                "timeout": timeout,
                "allow_redirects": allow_redirects,
            }
        )
        response = self.responses.pop(0) if self.responses else FakeResponse()
        if isinstance(response, Exception):
            raise response
        yield response


@pytest.fixture(autouse=True)
def fast_negotiation(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(webrtc_module, "CANDIDATE_SETTLE_SECONDS", 0.02, raising=False)
    monkeypatch.setattr(webrtc_module, "CANDIDATE_HOST_SETTLE_SECONDS", 0.02, raising=False)
    monkeypatch.setattr(webrtc_module, "CANDIDATE_MAX_WAIT_SECONDS", 0.04, raising=False)
    monkeypatch.setattr(webrtc_module, "RETRY_DELAY_SECONDS", 0.005, raising=False)


def make_runtime(*, live: Any = None, api: Any = None, signer: MediaTokenSigner | None = None) -> VideoloftRuntime:
    return VideoloftRuntime(
        entry_id=ENTRY_ID,
        api=api if api is not None else FakeAPI(),
        coordinator=SimpleNamespace(data=[CAMERA]),
        live=live if live is not None else FakeLive(),
        media=signer if signer is not None else MediaTokenSigner(secret=SECRET),
    )



def setup_provider(hass: Any, live: FakeLive, api: FakeAPI | None = None):
    runtime = make_runtime(live=live, api=api)
    hass.data.setdefault(DOMAIN, {})[ENTRY_ID] = runtime
    provider = webrtc_module.VideoloftWebRTCProvider(hass)
    camera = SimpleNamespace(_runtime=runtime, uidd=UIDD)
    return provider, camera, runtime


def assert_answer_message(messages: list[Any]) -> Any:
    answers = [m for m in messages if getattr(m, "answer", None) is not None]
    assert len(answers) == 1
    return answers[0]


def assert_error_message(messages: list[Any]) -> Any:
    errors = [m for m in messages if getattr(m, "code", None) is not None]
    assert len(errors) == 1
    return errors[0]


async def test_webrtc_offer_buffers_trickle_candidates_before_whep_post(
    hass: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    live = FakeLive()
    api = FakeAPI()
    provider, camera, _runtime = setup_provider(hass, live, api)
    http = FakeClientSession([FakeResponse(200, ANSWER_SDP.encode())])
    monkeypatch.setattr(webrtc_module, "async_get_clientsession", lambda hass: http)
    sent: list[Any] = []
    monkeypatch.setattr(webrtc_module, "CANDIDATE_MAX_WAIT_SECONDS", 0.5)

    task = asyncio.create_task(
        provider.async_handle_async_webrtc_offer(
            camera, OFFER_NO_CANDIDATES, "session-1", sent.append
        )
    )
    await asyncio.sleep(0.03)
    assert http.calls == []
    candidate = SimpleNamespace(
        candidate="candidate:1 1 udp 2122260223 192.0.2.10 54400 typ host",
        sdp_mid="0",
        sdp_m_line_index=0,
    )
    await provider.async_on_webrtc_candidate("session-1", candidate)
    await provider.async_on_webrtc_candidate("session-1", candidate)
    await provider.async_on_webrtc_candidate(
        "session-1",
        SimpleNamespace(
            candidate="candidate:x\r\na=bad", sdp_mid="0", sdp_m_line_index=0
        ),
    )
    await asyncio.wait_for(task, timeout=1)

    answer = assert_answer_message(sent)
    assert answer.answer == ANSWER_SDP
    assert len(http.calls) == 1
    body = http.calls[0]["data"].decode("utf-8")
    assert "a=candidate:1 1 udp 2122260223 192.0.2.10 54400 typ host\r\n" in body
    assert body.count("candidate:1 1 udp") == 1
    assert "candidate:x" not in body
    assert http.calls[0]["headers"]["Authorization"] == (
        "ManythingToken synthetic-upstream-token"
    )
    assert http.calls[0]["allow_redirects"] is False
    assert live.start_calls == [(UIDD, "ha_webrtc:session-1", "webrtc")]
    assert "session-1" in provider._sessions

    provider.async_close_session("session-1")
    await provider.async_shutdown()
    assert live.stop_calls == [(UIDD, "ha_webrtc:session-1")]
    assert provider._sessions == {}


async def test_webrtc_candidates_during_live_start_are_included_in_whep(
    hass: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    gate = asyncio.Event()
    live = FakeLive(start_gate=gate)
    provider, camera, _runtime = setup_provider(hass, live)
    http = FakeClientSession()
    monkeypatch.setattr(webrtc_module, "async_get_clientsession", lambda hass: http)
    sent: list[Any] = []
    offer = OFFER_NO_CANDIDATES + "a=candidate:host 1 udp 1 192.0.2.1 1 typ host\r\n"
    task = asyncio.create_task(
        provider.async_handle_async_webrtc_offer(
            camera, offer, "session-late", sent.append
        )
    )
    deadline = asyncio.get_running_loop().time() + 1.0
    while not live.start_calls:
        assert asyncio.get_running_loop().time() < deadline
        await asyncio.sleep(0.005)
    await provider.async_on_webrtc_candidate(
        "session-late",
        SimpleNamespace(
            candidate="candidate:2 1 udp 1 198.51.100.2 2 typ srflx raddr 0.0.0.0 rport 0",
            sdp_mid="0",
            sdp_m_line_index=0,
        ),
    )
    gate.set()
    await asyncio.wait_for(task, timeout=1)
    assert_answer_message(sent)
    body = http.calls[0]["data"].decode("utf-8")
    assert "a=candidate:host 1 udp 1 192.0.2.1 1 typ host\r\n" in body
    assert "a=candidate:2 1 udp 1 198.51.100.2 2 typ srflx" in body
    provider.async_close_session("session-late")
    await provider.async_shutdown()


async def test_webrtc_close_during_negotiation_releases_lease_without_orphan(
    hass: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    gate = asyncio.Event()
    live = FakeLive(start_gate=gate)
    provider, camera, _runtime = setup_provider(hass, live)
    http = FakeClientSession([FakeResponse()])
    monkeypatch.setattr(webrtc_module, "async_get_clientsession", lambda hass: http)
    sent: list[Any] = []

    offer = OFFER_NO_CANDIDATES + "a=candidate:1 1 udp 1 192.0.2.1 1 typ host\r\n"
    task = asyncio.create_task(
        provider.async_handle_async_webrtc_offer(
            camera, offer, "session-close", sent.append
        )
    )
    await asyncio.sleep(0.02)
    provider.async_close_session("session-close")
    gate.set()
    await asyncio.wait_for(task, timeout=1)
    await provider.async_shutdown()

    assert sent == []
    assert http.calls == []
    assert live.stop_calls == [(UIDD, "ha_webrtc:session-close")]
    assert provider._sessions == {}
    assert provider._pending == {}


async def test_webrtc_heartbeat_keeps_lease_alive_and_stops_after_close(
    hass: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    live = FakeLive()
    live._idle_timeout = 0.09
    provider, camera, _runtime = setup_provider(hass, live)
    http = FakeClientSession()
    monkeypatch.setattr(webrtc_module, "async_get_clientsession", lambda hass: http)
    monkeypatch.setattr(webrtc_module, "CANDIDATE_MAX_WAIT_SECONDS", 0.01)
    sent: list[Any] = []

    await provider.async_handle_async_webrtc_offer(
        camera, OFFER_NO_CANDIDATES, "session-hb", sent.append
    )
    assert_answer_message(sent)
    await asyncio.sleep(0.16)
    assert len(live.heartbeat_calls) >= 2
    assert live.stop_calls == []

    provider.async_close_session("session-hb")
    await asyncio.sleep(0.06)
    stop_count = len(live.stop_calls)
    heartbeat_count = len(live.heartbeat_calls)
    await asyncio.sleep(0.08)
    assert stop_count == 1
    assert len(live.stop_calls) == 1
    assert len(live.heartbeat_calls) == heartbeat_count
    await provider.async_shutdown()


async def test_webrtc_transient_whep_failure_recovers_and_all_failures_release(
    hass: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    live = FakeLive()
    provider, camera, _runtime = setup_provider(hass, live)
    http = FakeClientSession([FakeResponse(502, b"bad gateway"), FakeResponse(200, ANSWER_SDP.encode())])
    monkeypatch.setattr(webrtc_module, "async_get_clientsession", lambda hass: http)
    offer = OFFER_NO_CANDIDATES + "a=candidate:1 1 udp 1 192.0.2.1 1 typ host\r\n"
    sent: list[Any] = []
    await provider.async_handle_async_webrtc_offer(camera, offer, "session-retry", sent.append)
    assert assert_answer_message(sent).answer == ANSWER_SDP
    assert len(http.calls) == 2
    assert live.stop_calls == []
    provider.async_close_session("session-retry")
    await provider.async_shutdown()
    assert live.stop_calls == [(UIDD, "ha_webrtc:session-retry")]

    live_fail = FakeLive()
    provider2, camera2, _runtime2 = setup_provider(hass, live_fail)
    http_fail = FakeClientSession([FakeResponse(502, b"a"), FakeResponse(502, b"b")])
    monkeypatch.setattr(webrtc_module, "async_get_clientsession", lambda hass: http_fail)
    sent2: list[Any] = []
    await provider2.async_handle_async_webrtc_offer(camera2, offer, "session-fail", sent2.append)
    assert_error_message(sent2).code == "webrtc_offer_failed"
    assert live_fail.stop_calls == [(UIDD, "ha_webrtc:session-fail")]
    await provider2.async_shutdown()
    assert live_fail.stop_calls == [(UIDD, "ha_webrtc:session-fail")]


async def test_webrtc_transient_live_start_failure_recovers(
    hass: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    live = FakeLive(states=["error", "active"])
    provider, camera, _runtime = setup_provider(hass, live)
    http = FakeClientSession()
    monkeypatch.setattr(webrtc_module, "async_get_clientsession", lambda hass: http)
    offer = OFFER_NO_CANDIDATES + "a=candidate:1 1 udp 1 192.0.2.1 1 typ host\r\n"
    sent: list[Any] = []
    await provider.async_handle_async_webrtc_offer(camera, offer, "session-live-retry", sent.append)
    assert_answer_message(sent).answer == ANSWER_SDP
    assert len(live.start_calls) == 2
    assert live.stop_calls == [(UIDD, "ha_webrtc:session-live-retry")]  # first failed lease
    provider.async_close_session("session-live-retry")
    await provider.async_shutdown()
    assert live.stop_calls.count((UIDD, "ha_webrtc:session-live-retry")) == 2


async def test_native_camera_internal_url_and_stale_stream_source_refresh(
    hass: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    runtime = make_runtime(live=FakeLive())
    hass.data.setdefault(DOMAIN, {})[ENTRY_ID] = runtime
    entity = camera_module.VideoloftCamera(runtime, CAMERA)
    entity.hass = hass

    def fake_get_url(hass_arg: Any, **kwargs: Any) -> str:
        if kwargs.get("allow_external") is False:
            return "http://internal-ha.local:8123"
        return "https://external-ha.example"

    monkeypatch.setattr(camera_module, "get_url", fake_get_url)
    url = await entity.stream_source()
    assert url is not None
    assert url.startswith("http://internal-ha.local:8123/api/videoloft/media/")
    token = url[len("http://internal-ha.local:8123/api/videoloft/media/") :].split("/", 1)[0]
    claims = runtime.media.verify(token)
    assert claims["kind"] == "live_hls"
    assert claims["viewer"] == f"ha_native:{UIDD}"

    provider = webrtc_module.VideoloftWebRTCProvider(hass)
    monkeypatch.setattr(
        webrtc_module,
        "_base_urls",
        lambda hass_arg: [("http", "internal-ha.local:8123")],
        raising=False,
    )
    assert provider.async_is_supported(url) is True
    assert provider.async_is_supported("https://foreign.invalid" + url[url.index("/api/") :]) is False

    class FakeStream:
        def __init__(self, source: str) -> None:
            self.source = source
            self.updates: list[str] = []
            self.stopped = 0

        def update_source(self, source: str) -> None:
            self.source = source
            self.updates.append(source)

        async def stop(self) -> None:
            self.stopped += 1

        def outputs(self) -> dict[str, Any]:
            return {"hls": object()}

    old_token, _old_exp = runtime.media.issue(
        user_id="ha_native",
        entry_id=ENTRY_ID,
        kind="live_hls",
        camera_uidd=UIDD,
        viewer_id=f"ha_native:{UIDD}",
        ttl=10,
    )
    old_source = (
        "http://internal-ha.local:8123"
        + media_module.media_path(old_token, "live_hls")
    )
    fake_stream = FakeStream(old_source)
    entity.stream = fake_stream  # type: ignore[assignment]
    entity._stream_source_url = old_source
    entity._stream_source_expires_at = time.time() - 1.0
    stream = await entity.async_create_stream()
    assert stream is fake_stream
    assert len(fake_stream.updates) == 1
    assert fake_stream.source != old_source
    new_token = fake_stream.source[len("http://internal-ha.local:8123/api/videoloft/media/") :].split("/", 1)[0]
    assert runtime.media.verify(new_token)["kind"] == "live_hls"

    # A current source is left untouched on another stream request.
    updates_before = len(fake_stream.updates)
    entity._stream_source_expires_at = time.time() + 500
    await entity.async_create_stream()
    assert len(fake_stream.updates) == updates_before

    hass.data[webrtc_module.DATA_PROVIDER] = {
        "provider": SimpleNamespace(
            async_close_camera=lambda uidd: asyncio.sleep(0)
        ),
        "unregister": lambda: None,
    }
    await entity.async_will_remove_from_hass()
    assert fake_stream.stopped == 1
    assert runtime.live.stop_calls == [(UIDD, f"ha_native:{UIDD}")]


async def test_webrtc_unregister_shuts_down_active_provider_sessions(
    hass: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    live = FakeLive()
    provider, camera, _runtime = setup_provider(hass, live)
    http = FakeClientSession()
    monkeypatch.setattr(webrtc_module, "async_get_clientsession", lambda hass: http)
    offer = OFFER_NO_CANDIDATES + "a=candidate:1 1 udp 1 192.0.2.1 1 typ host\r\n"
    sent: list[Any] = []
    await provider.async_handle_async_webrtc_offer(camera, offer, "session-unreg", sent.append)
    assert_answer_message(sent)
    removed = 0

    def remove() -> None:
        nonlocal removed
        removed += 1

    hass.data[webrtc_module.DATA_PROVIDER] = {
        "provider": provider,
        "unregister": remove,
    }
    await webrtc_module.async_unregister_webrtc(hass)
    assert removed == 1
    assert live.stop_calls == [(UIDD, "ha_webrtc:session-unreg")]
    assert provider._sessions == {}


class _ManagerAPI:
    """Synthetic Videoloft API for a real on-demand live manager."""

    def __init__(self) -> None:
        self.commands: list[tuple[str, str]] = []
        self.statuses = 0
        self.token = "synthetic-manager-token"

    async def send_live_command(self, uidd: str, logger: str) -> None:
        self.commands.append((uidd, logger))

    async def get_camera_status(self, uidd: str, logger: str) -> Any:
        self.statuses += 1
        return {
            "status": "live",
            "live": True,
            "wowza": "edge-synthetic.example",
            "liveStreamName": "stream-synthetic",
        }

    async def get_token(self) -> str:
        return self.token


async def test_provider_heartbeat_survives_real_live_manager_idle_timeout(
    hass: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    from custom_components.videoloft import live as live_module

    monkeypatch.setattr(
        live_module,
        "build_hls_url",
        lambda wowza, stream: (
            f"https://{wowza}/manything/{stream}/index.m3u8"
            if wowza and stream
            else None
        ),
    )
    monkeypatch.setattr(
        live_module,
        "build_whep_url",
        lambda wowza, stream: (
            f"https://{wowza}/manything/{stream}/whep"
            if wowza and stream
            else None
        ),
    )
    monkeypatch.setattr(
        live_module,
        "extract_device_status",
        lambda payload, uidd: payload if isinstance(payload, dict) else {},
    )
    api = _ManagerAPI()
    manager = live_module.LiveSessionManager(
        None,  # type: ignore[arg-type]
        api,
        ENTRY_ID,
        lambda uidd: CAMERA if uidd == UIDD else None,
        keepalive_interval=5.0,
        idle_timeout=0.12,
        status_timeout=0.5,
    )
    runtime = make_runtime(live=manager, api=api)
    hass.data.setdefault(DOMAIN, {})[ENTRY_ID] = runtime
    provider = webrtc_module.VideoloftWebRTCProvider(hass)
    camera = SimpleNamespace(_runtime=runtime, uidd=UIDD)
    http = FakeClientSession()
    monkeypatch.setattr(webrtc_module, "async_get_clientsession", lambda hass: http)
    heartbeats = 0
    original_heartbeat = manager.async_heartbeat

    async def counting_heartbeat(uidd: str, viewer_id: str) -> bool:
        nonlocal heartbeats
        heartbeats += 1
        return await original_heartbeat(uidd, viewer_id)

    monkeypatch.setattr(manager, "async_heartbeat", counting_heartbeat)
    offer = OFFER_NO_CANDIDATES + "a=candidate:1 1 udp 1 192.0.2.1 1 typ host\r\n"
    sent: list[Any] = []
    try:
        await provider.async_handle_async_webrtc_offer(
            camera, offer, "session-manager", sent.append
        )
        assert_answer_message(sent)
        assert manager.active_viewer_count(UIDD) == 1
        await asyncio.sleep(0.5)  # > 4x idle_timeout
        alive = manager.get_session(UIDD)
        assert alive is not None and alive.state == "active"
        assert manager.active_viewer_count(UIDD) == 1
        assert heartbeats >= 3
        provider.async_close_session("session-manager")
        await provider._await_stop_tasks()
        deadline = asyncio.get_running_loop().time() + 1.0
        while manager.get_session(UIDD) is not None:
            assert asyncio.get_running_loop().time() < deadline
            await asyncio.sleep(0.01)
        assert manager.active_viewer_count(UIDD) == 0
        assert manager.get_session(UIDD) is None
        count_at_close = heartbeats
        await asyncio.sleep(0.15)
        assert heartbeats == count_at_close
    finally:
        await provider.async_shutdown()
        await manager.async_shutdown()


async def test_camera_periodic_source_refresh_keeps_active_stream_valid(
    hass: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    runtime = make_runtime(live=FakeLive())
    hass.data.setdefault(DOMAIN, {})[ENTRY_ID] = runtime
    entity = camera_module.VideoloftCamera(runtime, CAMERA)
    entity.hass = hass
    monkeypatch.setattr(
        camera_module,
        "get_url",
        lambda hass_arg, **kwargs: "http://internal-ha.local:8123",
    )

    class FakeStream:
        def __init__(self, source: str) -> None:
            self.source = source
            self.updates: list[str] = []
            self.stopped = 0

        def update_source(self, source: str) -> None:
            self.source = source
            self.updates.append(source)

        async def stop(self) -> None:
            self.stopped += 1

        def outputs(self) -> dict[str, Any]:
            return {"hls": object()}

    token, _exp = runtime.media.issue(
        user_id="ha_native",
        entry_id=ENTRY_ID,
        kind="live_hls",
        camera_uidd=UIDD,
        viewer_id=f"ha_native:{UIDD}",
        ttl=62,
    )
    old_source = "http://internal-ha.local:8123" + media_module.media_path(token, "live_hls")
    fake_stream = FakeStream(old_source)
    entity.stream = fake_stream  # type: ignore[assignment]
    entity._stream_source_url = old_source
    entity._stream_source_expires_at = time.time() + 61.05
    try:
        await entity.async_create_stream()
        assert fake_stream.updates == []
        await asyncio.sleep(1.35)
        assert len(fake_stream.updates) == 1
        assert fake_stream.source != old_source
        new_token = fake_stream.source[
            len("http://internal-ha.local:8123/api/videoloft/media/") :
        ].split("/", 1)[0]
        assert runtime.media.verify(new_token)["kind"] == "live_hls"
    finally:
        await entity.async_will_remove_from_hass()


async def test_webrtc_offer_uses_sd_whep_and_media_headers_when_main_missing(
    hass: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    sd_whep = "https://edge-synthetic.example/manything/stream-sd/whep"
    live = FakeLive(whep_url=None, whep_url_sd=sd_whep)
    provider, camera, _runtime = setup_provider(hass, live)
    http = FakeClientSession([FakeResponse(200, ANSWER_SDP.encode())])
    monkeypatch.setattr(webrtc_module, "async_get_clientsession", lambda hass: http)
    offer = OFFER_NO_CANDIDATES + "a=candidate:1 1 udp 1 192.0.2.1 1 typ host\r\n"
    sent: list[Any] = []
    await provider.async_handle_async_webrtc_offer(camera, offer, "session-sd", sent.append)
    assert_answer_message(sent).answer == ANSWER_SDP
    assert len(http.calls) == 1
    assert http.calls[0]["url"] == sd_whep
    headers = http.calls[0]["headers"]
    assert headers["Authorization"] == "ManythingToken synthetic-upstream-token"
    assert headers["User-Agent"] == "VideoloftHA/1.0"
    assert headers["Referer"] == "https://app.videoloft.com/"
    assert headers["Origin"] == "https://app.videoloft.com"
    assert headers["Accept"] == "application/sdp"
    provider.async_close_session("session-sd")
    await provider.async_shutdown()


async def test_stream_source_reuses_fresh_url_until_refresh_margin(
    hass: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    runtime = make_runtime(live=FakeLive())
    hass.data.setdefault(DOMAIN, {})[ENTRY_ID] = runtime
    entity = camera_module.VideoloftCamera(runtime, CAMERA)
    entity.hass = hass
    monkeypatch.setattr(
        camera_module,
        "get_url",
        lambda hass_arg, **kwargs: "http://internal-ha.local:8123",
    )
    first = await entity.stream_source()
    assert first is not None
    second = await entity.stream_source()
    assert second == first
    first_token = first[
        len("http://internal-ha.local:8123/api/videoloft/media/") :
    ].split("/", 1)[0]
    claims = runtime.media.verify(first_token)
    assert claims["kind"] == "live_hls"

    entity._stream_source_expires_at = time.time() - 1.0
    future_now = time.time() + 2
    monkeypatch.setattr(media_module.time, "time", lambda: future_now)
    refreshed = await entity.stream_source()
    assert refreshed is not None
    assert refreshed != first
    refreshed_token = refreshed[
        len("http://internal-ha.local:8123/api/videoloft/media/") :
    ].split("/", 1)[0]
    assert refreshed_token != first_token
    assert runtime.media.verify(refreshed_token)["kind"] == "live_hls"
