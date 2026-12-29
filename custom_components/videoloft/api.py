"""Async Videoloft API adapter and pure URL/payload helpers.

The endpoint shapes follow the public legacy integration contracts.  The HTTP
session is Home Assistant's
shared client session (or an injected test session); this module never closes a
shared session and never logs credentials, tokens, media URLs, response bodies
or license plates.
"""

from __future__ import annotations

import asyncio
import ipaddress
import json
import logging
import re
import time
from typing import Any, Callable
from urllib.parse import quote, urlencode, urlsplit

import aiohttp
from homeassistant.helpers.aiohttp_client import async_get_clientsession

from .const import (
    AUTH_SERVER,
    DEFAULT_TOKEN_EXPIRY,
    LIVE_STATUS_TIMEOUT,
    LIVE_STREAM_NAME_PLACEHOLDER,
    SESSION_TIMEOUT,
)
from .models import AuthState, LprData

_LOGGER = logging.getLogger(__name__)

# Retry/backoff bounds for transient network and auth-server failures.
_MAX_ATTEMPTS = 3
_MAX_AUTH_REDIRECTS = 5
_RETRY_BASE_DELAY = 0.5

_AUTH_TIMEOUT = aiohttp.ClientTimeout(total=10)
_DEFAULT_TIMEOUT = aiohttp.ClientTimeout(total=SESSION_TIMEOUT)
_CAMERA_TIMEOUT = aiohttp.ClientTimeout(total=15)
_STATUS_TIMEOUT = aiohttp.ClientTimeout(total=LIVE_STATUS_TIMEOUT)
_EVENT_TIMEOUT = aiohttp.ClientTimeout(total=15)
_BINARY_TIMEOUT = aiohttp.ClientTimeout(total=10)
MAX_DOWNLOAD_BYTES = 32 * 1024 * 1024
MAX_IMAGE_BYTES = 4 * 1024 * 1024

_HOST_RE = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?(?::[0-9]{1,5})?$")
_SEGMENT_RE = re.compile(r"^[A-Za-z0-9._~-]+$")
_EVENT_ID_RE = re.compile(r"^[A-Za-z0-9_.:-]{1,128}$")

_AUTH_HEADER_PREFIX = "ManythingToken"


class VideoloftApiClientError(Exception):
    """Base API client error."""


class VideoloftApiAuthError(VideoloftApiClientError):
    """Authentication error."""


class _TransientError(Exception):
    """Internal marker for a retryable transient failure."""


# ---------------------------------------------------------------------------
# Pure helpers
# ---------------------------------------------------------------------------


def _valid_host(value: Any) -> str | None:
    """Return a safe public hostname[:port] string or None.

    Rejects userinfo/control characters, single-label hosts (including
    ``localhost``), trailing dots and private/loopback/link-local/reserved IP
    literals so upstream payloads cannot redirect authenticated requests at the
    Home Assistant host or its LAN.
    """
    if not isinstance(value, str) or not value or value != value.strip():
        return None
    if not _HOST_RE.fullmatch(value) or ".." in value:
        return None
    host_name, _, port = value.partition(":")
    if port and not 1 <= int(port) <= 65535:
        return None
    host_name = host_name.lower()
    if (
        not host_name
        or host_name.startswith(".")
        or host_name.endswith(".")
        or "." not in host_name
        or LIVE_STREAM_NAME_PLACEHOLDER in host_name
    ):
        return None
    if host_name in {"localhost", "localhost.localdomain"} or host_name.endswith(
        ".localhost"
    ):
        return None
    try:
        address = ipaddress.ip_address(host_name)
    except ValueError:
        address = None
    if address is not None and (
        address.is_private
        or address.is_loopback
        or address.is_link_local
        or address.is_multicast
        or address.is_reserved
        or address.is_unspecified
    ):
        return None
    return value


def valid_event_id(value: Any) -> str | None:
    """Validate a Videoloft event id used in an upstream URL path/query."""
    if not isinstance(value, str) or not _EVENT_ID_RE.fullmatch(value):
        return None
    return value


def _path_segment(value: Any) -> str | None:
    """Percent-encode a single upstream path segment."""
    if not isinstance(value, str) or not value or len(value) > 512:
        return None
    if any(ord(char) < 32 or ord(char) == 127 for char in value):
        return None
    return quote(value, safe="")


async def _read_bounded(response: Any, max_bytes: int) -> bytes | None:
    """Read an upstream response body with a hard byte cap."""
    content = getattr(response, "content", None)
    iter_chunked = getattr(content, "iter_chunked", None)
    if callable(iter_chunked):
        chunks: list[bytes] = []
        total = 0
        async for chunk in iter_chunked(65536):
            if not chunk:
                continue
            total += len(chunk)
            if total > max_bytes:
                return None
            chunks.append(bytes(chunk))
        return b"".join(chunks)
    data = await response.read()
    if not isinstance(data, (bytes, bytearray)) or len(data) > max_bytes:
        return None
    return bytes(data)


def _valid_stream_name(value: Any) -> str | None:
    """Return a safe stream path segment or None."""
    if not isinstance(value, str) or not value or value != value.strip():
        return None
    if value in {".", ".."} or not _SEGMENT_RE.fullmatch(value):
        return None
    return value


def _build_stream_url(wowza: Any, stream_name: Any, suffix: str) -> str | None:
    host = _valid_host(wowza)
    stream = _valid_stream_name(stream_name)
    if host is None or stream is None:
        return None
    return f"https://{host}/manything/{quote(stream, safe='')}/{suffix}"


def build_hls_url(wowza: str | None, stream_name: str | None) -> str | None:
    """Build the legacy public HLS playback URL.

    Rejects missing values, the legacy ``wowza1`` placeholder and values that
    are unsafe to place in a URL host/path segment.
    """
    return _build_stream_url(wowza, stream_name, "index.m3u8")


def build_whep_url(wowza: str | None, stream_name: str | None) -> str | None:
    """Build the demo-observed WebRTC WHEP endpoint URL."""
    return _build_stream_url(wowza, stream_name, "whep")


def _valid_text_value(value: Any) -> str | None:
    """Validate a non-empty string without control characters."""
    if not isinstance(value, str) or not value or not value.strip():
        return None
    if any(ord(char) < 32 or ord(char) == 127 for char in value):
        return None
    return value


def build_app_recording_url(
    uidd: str | None,
    logger: str | None,
    event_id: str | None,
    start_time_ms: int | None,
) -> str | None:
    """Build the observed Videoloft app event-recording deep-link URL."""
    clean_uidd = _valid_text_value(uidd)
    clean_event = _valid_text_value(event_id)
    clean_logger = _valid_host(logger)
    if clean_uidd is None or clean_event is None or clean_logger is None:
        return None
    if (
        not isinstance(start_time_ms, int)
        or isinstance(start_time_ms, bool)
        or start_time_ms <= 0
    ):
        return None

    path_uidd = quote(clean_uidd, safe="")
    query = urlencode(
        {
            "uidd": clean_uidd,
            "eventId": clean_event,
            "logger": clean_logger,
            "startTime": str(start_time_ms),
        }
    )
    return f"https://app.videoloft.com/cameras/{path_uidd}?{query}"


def build_event_clip_url(
    logger_server: str | None,
    uidd: str | None,
    stream_name: str | None,
    start_time_ms: int | None,
    end_time_ms: int | None,
    token: str | None,
) -> str | None:
    """Build the observed regional MP4 metadata request, not a media URL."""
    logger = _valid_host(logger_server)
    match = re.fullmatch(r"([a-z][a-z0-9]{1,30})-logger-[a-z0-9-]+\.manything\.com", logger or "")
    if match is None or not isinstance(uidd, str) or uidd.count(".") != 1:
        return None
    uid, device = uidd.split(".")
    if not _valid_stream_name(uid) or not _valid_stream_name(device):
        return None
    stream = _valid_stream_name(stream_name)
    if stream is None or not isinstance(token, str) or not token:
        return None
    for value in (start_time_ms, end_time_ms):
        if not isinstance(value, int) or isinstance(value, bool) or value <= 0:
            return None
    if end_time_ms <= start_time_ms:
        return None
    start_sec = max(0, start_time_ms // 1000 - 1)
    end_sec = max(start_sec + 1, (end_time_ms + 999) // 1000)
    return (
        f"https://{match.group(1)}-video.manything.com/video/mp4/"
        f"{quote(uid, safe='')}/{quote(device, safe='')}/{start_sec}/{end_sec}/"
        f"{quote(stream, safe='')}?frag=true"
    )


def event_clip_file_url(metadata_url: str, file: Any, uidd: str, token: str) -> str | None:
    """Validate the provider-returned camera-scoped relative MP4 file path."""
    if not isinstance(file, str) or len(file) > 1024:
        return None
    parts = file.split("/")
    if len(parts) != 8 or parts[:2] != ["", "videos"]:
        return None
    uid, device, ticket, start, end, filename = parts[2:]
    if f"{uid}.{device}" != uidd or not _valid_stream_name(uid) or not _valid_stream_name(device):
        return None
    if not re.fullmatch(r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}", ticket):
        return None
    if not re.fullmatch(r"[0-9]{10}", start) or not re.fullmatch(r"[0-9]{10}", end) or int(end) <= int(start):
        return None
    if not filename.endswith(".mp4") or not _valid_stream_name(filename[:-4]):
        return None
    host = urlsplit(metadata_url).netloc
    if not re.fullmatch(r"[a-z][a-z0-9]{1,30}-video\.manything\.com", host):
        return None
    if not isinstance(token, str) or not token:
        return None
    return f"https://{host}{file}/{quote(token, safe='')}.mp4"


async def resolve_event_clip_file(session: Any, metadata_url: str, uidd: str, token: str) -> tuple[int, str | None]:
    """Resolve MP4 metadata with the provider token, never forwarding raw JSON."""
    async with session.request(
        "GET", metadata_url, headers={"Authorization": f"ManythingToken {token}"},
        timeout=aiohttp.ClientTimeout(total=30), allow_redirects=False,
    ) as response:
        status = int(response.status)
        if status != 200:
            return status, None
        raw = await _read_bounded(response, 65536)
        if raw is None:
            return 502, None
        try:
            payload = json.loads(raw)
        except (ValueError, UnicodeDecodeError):
            return 502, None
        if not isinstance(payload, dict):
            return 502, None
        url = event_clip_file_url(metadata_url, payload.get("file"), uidd, token)
        return (200, url) if url else (502, None)


def extract_device_status(payload: Any, uidd: str) -> dict[str, Any]:
    """Safely extract ``result.<uid>.devices.<id>`` for a camera uidd."""
    if not isinstance(payload, dict) or not isinstance(uidd, str):
        return {}
    parts = uidd.split(".")
    if len(parts) != 2 or not parts[0] or not parts[1]:
        return {}
    owner_uid, device_uid = parts

    result = payload.get("result")
    if not isinstance(result, dict):
        return {}
    owner = result.get(owner_uid)
    if not isinstance(owner, dict):
        return {}
    devices = owner.get("devices")
    if not isinstance(devices, dict):
        return {}
    device = devices.get(device_uid)
    if not isinstance(device, dict):
        return {}
    return dict(device)


def _lower_text(value: Any) -> str:
    if not isinstance(value, str):
        return ""
    return value.strip().lower()


def parse_lpr_data(event_data: Any) -> dict[str, Any] | None:
    """Extract legacy LPR fields from a vehicle analytics response.

    Accepts a list of detection dicts (legacy shape) or a single dict.  Returns
    None when no vehicle-identifying field (plate/make/model/color) exists.
    Never logs plate data.
    """
    if isinstance(event_data, dict):
        items: list[Any] = [event_data]
    elif isinstance(event_data, list):
        items = event_data
    else:
        return None

    for vehicle in items:
        if not isinstance(vehicle, dict):
            continue
        plate = _lower_text(vehicle.get("licencePlate")) or _lower_text(
            vehicle.get("licensePlate")
        )
        make = _lower_text(vehicle.get("make"))
        model = _lower_text(vehicle.get("model"))
        color = _lower_text(vehicle.get("colour")) or _lower_text(
            vehicle.get("color")
        )
        direction = _lower_text(vehicle.get("direction")) or "unknown"
        data = LprData(
            license_plate=plate,
            make=make,
            model=model,
            color=color,
            timestamp=vehicle.get("stillTimeMs"),
            alertid=vehicle.get("alertid"),
            direction=direction,
        )
        if data.has_identifying_data:
            return data.as_dict()
    return None


# ---------------------------------------------------------------------------
# API client
# ---------------------------------------------------------------------------


class VideoloftAPI:
    """Async client for the Videoloft cloud API."""

    supports_batch_events = True

    def __init__(self, email: str, password: str, hass, *, session=None) -> None:
        self.email = email
        self.password = password
        self.hass = hass
        self.session = session
        self._closed = False

        self._auth = AuthState()
        self.device_info: dict[str, Any] | None = None
        self._cameras_cache: dict[str, dict[str, Any]] = {}
        self._cameras_list: list[dict[str, Any]] | None = None
        self._site_names_cache: dict[tuple[str, str], tuple[str, str]] = {}
        self._site_names_cache_until = 0.0
        self._token_lock = asyncio.Lock()

        # Bounded retry knobs (tests may set _retry_delay to 0).
        self._max_attempts = _MAX_ATTEMPTS
        self._retry_delay = _RETRY_BASE_DELAY

    # -- legacy attribute compatibility ------------------------------------

    @property
    def auth_token(self) -> str | None:
        return self._auth.auth_token

    @auth_token.setter
    def auth_token(self, value: str | None) -> None:
        self._auth.auth_token = value

    @property
    def web_login(self) -> Any:
        return self._auth.web_login

    @web_login.setter
    def web_login(self, value: Any) -> None:
        self._auth.web_login = value

    @property
    def region(self) -> str | None:
        return self._auth.region

    @region.setter
    def region(self, value: str | None) -> None:
        self._auth.region = value

    @property
    def token_expiry(self) -> float:
        return self._auth.expires_at

    @token_expiry.setter
    def token_expiry(self, value: float) -> None:
        self._auth.expires_at = value

    @property
    def cameras_by_uidd(self) -> dict[str, dict[str, Any]]:
        """Cached raw camera dicts keyed by camera uidd."""
        return self._cameras_cache

    # -- session/clock/retry utilities -------------------------------------

    def _get_session(self) -> aiohttp.ClientSession:
        if self.session is not None:
            return self.session
        if self.hass is None:
            raise VideoloftApiClientError("HTTP session unavailable")
        try:
            self.session = async_get_clientsession(self.hass)
        except Exception:
            raise VideoloftApiClientError("HTTP session unavailable") from None
        return self.session

    def _now(self) -> float:
        loop = getattr(self.hass, "loop", None)
        if loop is not None:
            try:
                return float(loop.time())
            except (AttributeError, TypeError, ValueError):
                pass
        return time.monotonic()

    async def _sleep_before_retry(self, attempt: int) -> None:
        delay = self._retry_delay * (2**attempt)
        if delay > 0:
            await asyncio.sleep(delay)

    def _token_valid(self) -> bool:
        return self._auth.is_token_valid(self._now())

    def _clear_token(self) -> None:
        self._auth.clear_token()

    def _apply_login(
        self,
        *,
        auth_token: str,
        web_login: Any,
        region: str,
        expires_at: float,
    ) -> None:
        self._auth.auth_token = auth_token
        self._auth.web_login = web_login
        self._auth.region = region
        self._auth.expires_at = expires_at

    # -- authentication ----------------------------------------------------

    @staticmethod
    def _extract_login_result(data: Any) -> tuple[str, Any, str]:
        if not isinstance(data, dict):
            raise VideoloftApiAuthError("Authentication failed")
        result = data.get("result")
        if not isinstance(result, dict):
            raise VideoloftApiAuthError("Authentication failed")
        token = result.get("authToken")
        web_login = result.get("webLogin")
        region = result.get("region") or result.get("authenticator")
        if (
            not isinstance(token, str)
            or not token
            or not web_login
            or not isinstance(region, str)
            or not region
        ):
            raise VideoloftApiAuthError(
                "Authentication failed: missing required credentials"
            )
        return token, web_login, region

    @staticmethod
    def _login_redirect_url(location: Any) -> str:
        if not isinstance(location, str) or not location:
            raise VideoloftApiAuthError("Authentication failed: invalid redirect")
        if any(ord(char) < 32 or ord(char) == 127 for char in location):
            raise VideoloftApiAuthError("Authentication failed: invalid redirect")
        parsed = urlsplit(location)
        if parsed.scheme != "https" or not parsed.netloc or "@" in parsed.netloc:
            raise VideoloftApiAuthError("Authentication failed: invalid redirect")
        host = _valid_host(parsed.netloc)
        if host is None:
            raise VideoloftApiAuthError("Authentication failed: invalid redirect")
        hostname = host.partition(":")[0].lower()
        if not (
            hostname.endswith(".manything.com")
            or hostname == "manything.com"
            or hostname.endswith(".videoloft.com")
            or hostname == "videoloft.com"
        ):
            raise VideoloftApiAuthError("Authentication failed: invalid redirect")
        if parsed.path not in ("", "/"):
            raise VideoloftApiAuthError("Authentication failed: invalid redirect")
        return location.rstrip("/") + "/login"

    async def _post_public_json(
        self, url: str, payload: Any, timeout: aiohttp.ClientTimeout
    ) -> tuple[int, Any]:
        """POST JSON without an Authorization header.

        Returns ``(status, decoded_json)`` for non-transient responses and
        raises ``_TransientError`` for network/timeout/5xx/429/JSON failures.
        """
        try:
            session = self._get_session()
            async with session.post(
                url,
                json=payload,
                timeout=timeout,
                allow_redirects=False,
            ) as response:
                status = int(getattr(response, "status", 200))
                if status == 429 or status >= 500:
                    raise _TransientError()
                if not 200 <= status < 300:
                    return status, None
                try:
                    data = await response.json()
                except (ValueError, aiohttp.ContentTypeError):
                    raise _TransientError() from None
                except (aiohttp.ClientError, TimeoutError, OSError):
                    raise _TransientError() from None
                return status, data
        except _TransientError:
            raise
        except (aiohttp.ClientError, TimeoutError, OSError):
            raise _TransientError() from None

    async def _login_request_chain(self) -> tuple[str, Any, str]:
        url = f"{AUTH_SERVER}/login"
        payload = {"email": self.email, "password": self.password}
        for redirect_count in range(_MAX_AUTH_REDIRECTS + 1):
            status, data = await self._post_public_json(url, payload, _AUTH_TIMEOUT)
            if not 200 <= status < 300 or status in (401, 403):
                raise VideoloftApiAuthError("Authentication failed")
            if not isinstance(data, dict):
                raise VideoloftApiAuthError("Authentication failed")
            if "location" in data:
                if redirect_count >= _MAX_AUTH_REDIRECTS:
                    raise VideoloftApiAuthError(
                        "Authentication failed: too many redirects"
                    )
                url = self._login_redirect_url(data.get("location"))
                continue
            if "error" in data or "message" in data:
                raise VideoloftApiAuthError("Authentication failed")
            return self._extract_login_result(data)
        raise VideoloftApiAuthError("Authentication failed")

    async def authenticate(self) -> str:
        """Authenticate with email/password and store the access token."""
        for attempt in range(self._max_attempts):
            try:
                token, web_login, region = await self._login_request_chain()
            except _TransientError:
                if attempt + 1 < self._max_attempts:
                    await self._sleep_before_retry(attempt)
                    continue
                raise VideoloftApiAuthError("Authentication failed") from None
            self._apply_login(
                auth_token=token,
                web_login=web_login,
                region=region,
                expires_at=self._now() + DEFAULT_TOKEN_EXPIRY,
            )
            return token
        raise VideoloftApiAuthError("Authentication failed")

    async def refresh_token(self) -> None:
        """Refresh the access token using the stored web login payload."""
        if not self._auth.can_refresh():
            await self.authenticate()
            return

        auth_host = _valid_host(f"{self._auth.region}-auth-1.manything.com")
        if auth_host is None:
            raise VideoloftApiAuthError("Token refresh failed")
        url = f"https://{auth_host}/login/refresh"
        payload = self._auth.web_login
        for attempt in range(self._max_attempts):
            try:
                status, data = await self._post_public_json(
                    url, payload, _AUTH_TIMEOUT
                )
            except _TransientError:
                if attempt + 1 < self._max_attempts:
                    await self._sleep_before_retry(attempt)
                    continue
                raise VideoloftApiAuthError("Token refresh failed") from None

            if not 200 <= status < 300:
                raise VideoloftApiAuthError("Token refresh failed")
            if not isinstance(data, dict):
                raise VideoloftApiAuthError("Token refresh failed")
            if "error" in data or "message" in data:
                raise VideoloftApiAuthError("Token refresh failed")
            result = data.get("result")
            if not isinstance(result, dict):
                raise VideoloftApiAuthError("Token refresh failed")
            token = result.get("authToken")
            web_login = result.get("webLogin")
            if not isinstance(token, str) or not token or not web_login:
                raise VideoloftApiAuthError("Token refresh failed")
            region = (
                result.get("region")
                or result.get("authenticator")
                or self._auth.region
            )
            if not isinstance(region, str) or not region:
                raise VideoloftApiAuthError("Token refresh failed")
            self._apply_login(
                auth_token=token,
                web_login=web_login,
                region=region,
                expires_at=self._now() + DEFAULT_TOKEN_EXPIRY,
            )
            return
        raise VideoloftApiAuthError("Token refresh failed")

    async def get_token(self) -> str:
        """Return a valid access token, refreshing or authenticating as needed."""
        async with self._token_lock:
            if not self._token_valid():
                if self._auth.can_refresh():
                    await self.refresh_token()
                else:
                    await self.authenticate()
            if not self._auth.auth_token:
                raise VideoloftApiAuthError("Authentication failed")
            return self._auth.auth_token

    async def _refresh_after_unauthorized(self, failed_token: str | None) -> str:
        """Refresh/re-authenticate once after a 401, serialised by token lock."""
        async with self._token_lock:
            if (
                self._auth.auth_token
                and self._auth.auth_token != failed_token
                and self._token_valid()
            ):
                return self._auth.auth_token
            self._clear_token()
            # refresh_token falls back to authenticate when no refresh data
            # is available (legacy behaviour).
            await self.refresh_token()
            if not self._auth.auth_token:
                raise VideoloftApiAuthError("Authentication failed")
            return self._auth.auth_token

    @staticmethod
    def _auth_headers(token: str) -> dict[str, str]:
        return {"Authorization": f"{_AUTH_HEADER_PREFIX} {token}"}

    async def _request_json(
        self,
        method: str,
        url: str,
        *,
        params: dict[str, Any] | None = None,
        json_body: Any = None,
        timeout: aiohttp.ClientTimeout = _DEFAULT_TIMEOUT,
        allow_empty: bool = False,
    ) -> Any:
        """Perform an authenticated JSON request with bounded retries."""
        method_lower = method.lower()
        token: str | None = None
        auth_retried = False
        attempt = 0
        last_status: int | None = None

        while attempt < self._max_attempts:
            if token is None:
                token = await self.get_token()
            session = self._get_session()
            kwargs: dict[str, Any] = {
                "headers": self._auth_headers(token),
                "timeout": timeout,
                "allow_redirects": False,
            }
            if params is not None:
                kwargs["params"] = params
            if json_body is not None:
                kwargs["json"] = json_body

            try:
                async with getattr(session, method_lower)(url, **kwargs) as response:
                    status = int(getattr(response, "status", 200))
                    if status == 401:
                        if not auth_retried:
                            auth_retried = True
                            token = await self._refresh_after_unauthorized(token)
                            continue
                        raise VideoloftApiAuthError("Request not authorized")
                    if status == 429 or status >= 500:
                        last_status = status
                        raise _TransientError()
                    if 300 <= status < 400:
                        raise VideoloftApiClientError("Unexpected upstream redirect")
                    if status >= 400:
                        raise VideoloftApiClientError(
                            f"Request failed (HTTP {status})"
                        )
                    if allow_empty and status in (204, 205):
                        return None
                    try:
                        return await response.json()
                    except (ValueError, aiohttp.ContentTypeError):
                        if allow_empty:
                            return None
                        raise VideoloftApiClientError(
                            "Invalid JSON response from Videoloft API"
                        ) from None
                    except (aiohttp.ClientError, TimeoutError, OSError):
                        raise _TransientError() from None
            except _TransientError:
                attempt += 1
                if attempt >= self._max_attempts:
                    if last_status is not None:
                        raise VideoloftApiClientError(
                            f"Request failed (HTTP {last_status})"
                        ) from None
                    raise VideoloftApiClientError("Request failed") from None
                await self._sleep_before_retry(attempt - 1)
                continue
            except (VideoloftApiClientError, asyncio.CancelledError):
                raise
            except (aiohttp.ClientError, TimeoutError, OSError):
                attempt += 1
                if attempt >= self._max_attempts:
                    raise VideoloftApiClientError("Request failed") from None
                await self._sleep_before_retry(attempt - 1)
                continue

        raise VideoloftApiClientError("Request failed")

    async def _download(
        self,
        url_builder: Callable[[str], str],
        *,
        timeout: aiohttp.ClientTimeout = _BINARY_TIMEOUT,
        max_bytes: int = MAX_DOWNLOAD_BYTES,
    ) -> bytes | None:
        """Download binary content; return None and never raise on failure."""
        token: str | None = None
        auth_retried = False
        attempt = 0
        while attempt < self._max_attempts:
            try:
                if token is None:
                    token = await self.get_token()
                session = self._get_session()
                url = url_builder(token)
                if not isinstance(url, str) or not url.startswith("https://"):
                    _LOGGER.debug("Binary request skipped: invalid upstream URL")
                    return None
                async with session.get(
                    url,
                    headers=self._auth_headers(token),
                    timeout=timeout,
                    allow_redirects=False,
                ) as response:
                    status = int(getattr(response, "status", 200))
                    if status == 401 and not auth_retried:
                        auth_retried = True
                        try:
                            token = await self._refresh_after_unauthorized(token)
                        except VideoloftApiClientError:
                            _LOGGER.debug("Binary request authentication failed")
                            return None
                        continue
                    if status == 401:
                        _LOGGER.debug("Binary request was not authorized")
                        return None
                    if status == 429 or status >= 500:
                        raise _TransientError()
                    if 300 <= status < 400:
                        _LOGGER.debug("Binary request received an unexpected redirect")
                        return None
                    if status >= 400:
                        _LOGGER.debug("Binary request failed with HTTP %s", status)
                        return None
                    try:
                        data = await _read_bounded(response, max_bytes)
                    except (aiohttp.ClientError, TimeoutError, OSError):
                        raise _TransientError() from None
                    if data is None:
                        _LOGGER.debug("Binary response exceeded size limit")
                        return None
                    return data
            except VideoloftApiAuthError:
                _LOGGER.debug("Binary request authentication failed")
                return None
            except _TransientError:
                attempt += 1
                if attempt >= self._max_attempts:
                    _LOGGER.debug("Binary request failed after retries")
                    return None
                await self._sleep_before_retry(attempt - 1)
                continue
            except (VideoloftApiClientError, aiohttp.ClientError, TimeoutError, OSError):
                attempt += 1
                if attempt >= self._max_attempts:
                    _LOGGER.debug("Binary request failed after retries")
                    return None
                await self._sleep_before_retry(attempt - 1)
                continue
            except Exception:  # noqa: BLE001 - binary helpers must never raise
                _LOGGER.debug("Binary request failed")
                return None
        return None

    # -- device/camera methods --------------------------------------------

    async def get_device_info(self) -> dict[str, Any] | None:
        """Fetch account device info from the regional auth host."""
        if not self._auth.region:
            return None
        auth_host = _valid_host(f"{self._auth.region}-auth-1.manything.com")
        if auth_host is None:
            return None
        url = f"https://{auth_host}/devices/viewerInfo"
        data = await self._request_json("get", url, timeout=_CAMERA_TIMEOUT)
        if isinstance(data, dict):
            self.device_info = data
            return data
        return None

    async def get_camera_site_names(self) -> dict[tuple[str, str], tuple[str, str]]:
        """Fetch verified site membership for authenticated camera adapters.

        The Dashboard's Sites inventory is keyed by owner UID and adapter ID.
        Site lookup failure must never prevent camera discovery or preserve a
        stale membership after an unsuccessful refresh.
        """
        if time.monotonic() < self._site_names_cache_until:
            return dict(self._site_names_cache)
        sites: dict[tuple[str, str], tuple[str, str]] = {}
        self._site_names_cache = {}
        self._site_names_cache_until = time.monotonic() + 300
        if not self._auth.region:
            return sites
        host = _valid_host(f"{self._auth.region}-auth-1.manything.com")
        if host is None:
            return sites
        try:
            data = await asyncio.wait_for(
                self._request_json("get", f"https://{host}/adapters/sitenames", timeout=aiohttp.ClientTimeout(total=5)),
                timeout=5,
            )
        except Exception:
            return sites
        if not isinstance(data, list) or len(data) > 10000:
            return sites
        names_by_uid: dict[str, str] = {}
        ambiguous: set[str] = set()
        adapter_count = 0
        for site in data:
            if not isinstance(site, dict):
                continue
            uid, name, adapters = site.get("uid"), site.get("siteName"), site.get("cloudIds")
            if not isinstance(uid, int) or isinstance(uid, bool) or uid < 0:
                continue
            if (
                not isinstance(name, str) or not name.strip() or len(name) > 255
                or any(ord(ch) < 32 or ord(ch) == 127 for ch in name)
                or not isinstance(adapters, list) or len(adapters) > 10000
            ):
                continue
            adapter_count += len(adapters)
            if adapter_count > 100000:
                return {}
            uid_text = str(uid)
            name = name.strip()
            if uid_text in names_by_uid and names_by_uid[uid_text] != name:
                ambiguous.add(uid_text)
            names_by_uid[uid_text] = name
            for adapter in adapters:
                if isinstance(adapter, str) and adapter and len(adapter) <= 255:
                    sites[(uid_text, adapter)] = (uid_text, name)
        self._site_names_cache = {
            key: site for key, site in sites.items() if key[0] not in ambiguous
        }
        return dict(self._site_names_cache)

    async def get_cameras_info(self, force_refresh: bool = False) -> list[dict[str, Any]]:
        """Return the account camera list, using an in-memory cache."""
        if not force_refresh:
            if self._cameras_list is not None:
                return list(self._cameras_list)
            if self._cameras_cache:
                return list(self._cameras_cache.values())
        if not self._auth.region:
            return []

        auth_host = _valid_host(f"{self._auth.region}-auth-1.manything.com")
        if auth_host is None:
            return []
        url = f"https://{auth_host}/cameras"
        data = await self._request_json("get", url, timeout=_CAMERA_TIMEOUT)
        if isinstance(data, list):
            cameras = data
        elif isinstance(data, dict) and isinstance(data.get("result"), list):
            cameras = data["result"]
        else:
            raise VideoloftApiClientError("Unexpected cameras response")

        clean_cameras = [cam for cam in cameras if isinstance(cam, dict)]
        cache: dict[str, dict[str, Any]] = {}
        for camera in clean_cameras:
            uid = camera.get("uid")
            dev_id = camera.get("id")
            if uid is None or dev_id is None:
                continue
            cache[f"{uid}.{dev_id}"] = camera
        self._cameras_cache = cache
        self._cameras_list = clean_cameras
        return list(clean_cameras)

    async def get_logger_server(self, uidd: str) -> str | None:
        """Resolve a camera's logger host from cached cameras or device info."""
        if not isinstance(uidd, str) or not uidd:
            return None

        cached = self._cameras_cache.get(uidd)
        if isinstance(cached, dict):
            logger = _valid_host(cached.get("logger"))
            if logger is not None:
                return logger
        if self._cameras_list is not None:
            for camera in self._cameras_list:
                uid = camera.get("uid")
                dev_id = camera.get("id")
                if uid is None or dev_id is None:
                    continue
                if f"{uid}.{dev_id}" == uidd:
                    logger = _valid_host(camera.get("logger"))
                    if logger is not None:
                        return logger
                    break

        if self.device_info is None and self._auth.region:
            try:
                await self.get_device_info()
            except VideoloftApiClientError:
                return None
        device_status = extract_device_status(self.device_info, uidd)
        if not device_status and isinstance(self.device_info, dict) and "result" not in self.device_info:
            device_status = extract_device_status({"result": self.device_info}, uidd)
        logger = _valid_host(device_status.get("logger"))
        if logger is not None:
            return logger
        return None

    async def get_camera_status(self, uidd: str, logger_server: str) -> dict[str, Any]:
        """Fetch the logger status payload for a camera."""
        host = _valid_host(logger_server)
        if host is None or not isinstance(uidd, str) or not uidd:
            return {}
        url = f"https://{host}/cameras/status"
        data = await self._request_json(
            "get",
            url,
            params={"uidd": uidd},
            timeout=_STATUS_TIMEOUT,
        )
        return data if isinstance(data, dict) else {}

    async def send_live_command(self, uidd: str, logger_server: str) -> None:
        """Ask the logger to start/keep the camera live stream."""
        host = _valid_host(logger_server)
        if host is None or not isinstance(uidd, str) or not uidd:
            raise VideoloftApiClientError("Invalid logger host")
        url = f"https://{host}/sendcameratask"
        await self._request_json(
            "get",
            url,
            params={"uid": uidd, "action": "livecommand"},
            timeout=_STATUS_TIMEOUT,
            allow_empty=True,
        )

    async def get_camera_thumbnail(self, uidd: str, logger_server: str) -> bytes | None:
        """Download the latest camera thumbnail; never raises."""
        try:
            host = _valid_host(logger_server)
            path_uidd = _path_segment(uidd)
            if host is None or path_uidd is None:
                return None
            status_data = await self.get_camera_status(uidd, host)
            last_thumb = extract_device_status(status_data, uidd).get("lastthumb")
            if not last_thumb:
                last_thumb = 0
            path_thumb = _path_segment(str(last_thumb))
            if path_thumb is None:
                return None
            return await self._download(
                lambda token: (
                    f"https://{host}/getthumb/{path_uidd}/{path_thumb}/{quote(token, safe='')}"
                ),
                max_bytes=MAX_IMAGE_BYTES,
            )
        except Exception:  # noqa: BLE001 - thumbnail helper must never raise
            _LOGGER.debug("Camera thumbnail download failed")
            return None

    # -- event methods -----------------------------------------------------

    async def get_last_events(self, num_events: int = 20) -> list[dict[str, Any]]:
        """Fetch the latest account events."""
        if not self._auth.region:
            return []
        url = f"https://{self._auth.region}-auth-1.manything.com/events/latest"
        data = await self._request_json(
            "get",
            url,
            params={"limit": num_events},
            timeout=_EVENT_TIMEOUT,
        )
        if not isinstance(data, dict):
            return []
        result = data.get("result")
        if not isinstance(result, dict):
            return []
        if isinstance(result.get("events"), list):
            events = result["events"]
        elif result:
            first = next(iter(result.values()))
            events = first.get("events") if isinstance(first, dict) else None
        else:
            events = None
        if not isinstance(events, list):
            return []
        return [event for event in events if isinstance(event, dict)]

    async def get_events_for_cameras(
        self,
        logger_server: str,
        uidds: list[str],
        start_time: int,
    ) -> list[dict[str, Any]]:
        """Fetch events for one or more cameras from one logger.

        Matches the public web client contract observed on the demo:
        repeated ``uidd`` query parameters plus ``startt`` (milliseconds).
        The server returns at most its page size (50 observed) newest-first.
        """
        host = _valid_host(logger_server)
        if host is None or not uidds:
            return []
        clean_uidds = [u for u in uidds if isinstance(u, str) and u]
        if not clean_uidds:
            return []
        params: list[tuple[str, str]] = [
            ("uidd", uidd) for uidd in clean_uidds
        ]
        params.append(("startt", str(int(start_time))))
        url = f"https://{host}/events"
        data = await self._request_json(
            "get",
            url,
            params=params,
            timeout=_EVENT_TIMEOUT,
        )
        if not isinstance(data, list):
            return []
        return [event for event in data if isinstance(event, dict)]

    async def get_recent_events(
        self,
        logger_server: str,
        uidd: str,
        start_time: int,
        end_time: int,
    ) -> list[dict[str, Any]]:
        """Fetch logger events for one camera and one time window."""
        params = {
            "uidd": uidd,
            "startt": start_time if start_time is not None else 0,
            "endt": (
                end_time
                if end_time is not None
                else int(time.time() * 1000)
            ),
        }
        host = _valid_host(logger_server)
        if host is None or not isinstance(uidd, str) or not uidd:
            return []
        url = f"https://{host}/events"
        data = await self._request_json(
            "get",
            url,
            params=params,
            timeout=_EVENT_TIMEOUT,
        )
        if not isinstance(data, list):
            return []
        return [event for event in data if isinstance(event, dict)]

    async def get_recent_events_paginated(
        self,
        logger_server: str,
        uidd: str,
        start_time: int,
        end_time: int,
    ) -> list[dict[str, Any]]:
        """Fetch logger events in bounded 30-minute slices."""
        if (
            start_time is None
            or end_time is None
            or end_time <= start_time
        ):
            return []
        all_events: list[dict[str, Any]] = []
        current_start = start_time
        time_increment = 30 * 60 * 1000
        while current_start < end_time:
            next_end = min(current_start + time_increment, end_time)
            events = await self.get_recent_events(
                logger_server, uidd, current_start, next_end
            )
            all_events.extend(events)
            current_start = next_end
        return all_events

    async def download_event_thumbnail(
        self, logger_server: str, uidd: str, event_id: str
    ) -> bytes | None:
        """Download an event thumbnail; never raises."""
        try:
            host = _valid_host(logger_server)
            path_uidd = _path_segment(uidd)
            clean_event = valid_event_id(event_id)
            if host is None or path_uidd is None or clean_event is None:
                return None
            return await self._download(
                lambda token: (
                    f"https://{host}/alertthumb/{path_uidd}/{quote(clean_event, safe='')}/{quote(token, safe='')}"
                ),
                max_bytes=MAX_IMAGE_BYTES,
            )
        except Exception:  # noqa: BLE001 - thumbnail helper must never raise
            _LOGGER.debug("Event thumbnail download failed")
            return None

    async def get_smart_motion_tracks(
        self, uidd: str, start_ms: int, end_ms: int, labels: list[str]
    ) -> list[dict[str, Any]]:
        """Fetch one verified Smart Motion track page; omit all tracking geometry."""
        if not self._auth.region or not isinstance(uidd, str) or uidd.count(".") != 1:
            raise VideoloftApiClientError("Smart Motion unavailable")
        uid, device = uidd.split(".")
        if not _valid_stream_name(uid) or not _valid_stream_name(device):
            raise VideoloftApiClientError("Invalid Smart Motion camera")
        if (
            not isinstance(start_ms, int) or isinstance(start_ms, bool)
            or not isinstance(end_ms, int) or isinstance(end_ms, bool)
            or end_ms <= start_ms
            or not isinstance(labels, list)
            or any(label not in ("person", "vehicle") for label in labels)
        ):
            raise VideoloftApiClientError("Invalid Smart Motion scope")
        host = _valid_host(f"{self._auth.region}-analytics.manything.com")
        if host is None:
            raise VideoloftApiClientError("Smart Motion unavailable")
        data = await self._request_json(
            "post", f"https://{host}/analytics/standard/{quote(uid, safe='')}/{quote(device, safe='')}/tracks",
            json_body={"startTime": start_ms, "endTime": end_ms, "labels": labels},
            timeout=_EVENT_TIMEOUT,
        )
        if not isinstance(data, list) or len(data) > 50:
            raise VideoloftApiClientError("Invalid Smart Motion track page")
        clean = []
        for group in data:
            if (
                not isinstance(group, dict) or not isinstance(group.get("groupId"), str)
                or not group["groupId"] or len(group["groupId"]) > 256
            ):
                raise VideoloftApiClientError("Invalid Smart Motion track group")
            tracks = group.get("tracks")
            if not isinstance(tracks, list) or len(tracks) > 1000:
                raise VideoloftApiClientError("Invalid Smart Motion tracks")
            filtered = []
            oldest = None
            for track in tracks:
                if not isinstance(track, dict):
                    raise VideoloftApiClientError("Invalid Smart Motion track")
                if str(track.get("userId")) != uid or str(track.get("deviceId")) != device:
                    raise VideoloftApiClientError("Unexpected Smart Motion camera")
                label = track.get("label")
                event_id = track.get("eventId")
                start = track.get("startTime")
                end = track.get("endTime")
                if (
                    not isinstance(label, str)
                    or not isinstance(event_id, (int, str)) or isinstance(event_id, bool)
                    or valid_event_id(str(event_id)) is None
                    or not isinstance(start, int) or isinstance(start, bool)
                    or not isinstance(end, int) or isinstance(end, bool) or end < start
                    or start <= 0
                ):
                    raise VideoloftApiClientError("Invalid Smart Motion track")
                oldest = start * 1000 if oldest is None else min(oldest, start * 1000)
                if label.lower() in ("person", "vehicle"):
                    filtered.append({
                        "event_id": str(event_id), "label": label.lower(),
                        "start_ms": start * 1000, "end_ms": end * 1000,
                    })
            if oldest is None:
                raise VideoloftApiClientError("Empty Smart Motion group")
            clean.append({"group_id": group["groupId"], "tracks": filtered, "oldest_start_ms": oldest})
        return clean

    async def get_event_label_counts(
        self,
        logger_server: str,
        uidds: list[str],
        start_time: int,
        *,
        strict: bool = False,
    ) -> list[dict[str, Any]]:
        """Fetch account/camera label counts from the logger."""
        host = _valid_host(logger_server)
        if host is None or not uidds:
            if strict:
                raise VideoloftApiClientError("Invalid label count scope")
            return []
        params: list[tuple[str, str]] = [("uidd", u) for u in uidds if u]
        params.append(("startt", str(int(start_time))))
        try:
            data = await self._request_json(
                "get",
                f"https://{host}/rekog/labels/count",
                params=params,
                timeout=_EVENT_TIMEOUT,
            )
        except Exception:
            if strict:
                raise
            return []
        if not isinstance(data, dict):
            if strict:
                raise VideoloftApiClientError("Invalid label counts")
            return []
        result = data.get("result")
        if not isinstance(result, list):
            if strict:
                raise VideoloftApiClientError("Invalid label counts")
            return []
        if strict and any(not isinstance(item, dict) for item in result):
            raise VideoloftApiClientError("Invalid label counts")
        return [item for item in result if isinstance(item, dict)]

    async def get_event_tags(
        self,
        logger_server: str,
        uidds: list[str],
        start_time: int,
    ) -> list[Any]:
        """Fetch event tags for the given cameras/start time."""
        host = _valid_host(logger_server)
        if host is None or not uidds:
            return []
        params: list[tuple[str, str]] = [("uidd", u) for u in uidds if u]
        params.append(("startt", str(int(start_time))))
        try:
            data = await self._request_json(
                "get",
                f"https://{host}/events/tags",
                params=params,
                timeout=_EVENT_TIMEOUT,
            )
        except Exception:
            return []
        return data if isinstance(data, list) else []

    async def get_event_labels(
        self,
        logger_server: str,
        uidd: str,
        event_id: str,
    ) -> list[dict[str, Any]]:
        """Fetch per-event recognition labels (alert/rekog)."""
        host = _valid_host(logger_server)
        clean_event = valid_event_id(event_id)
        if host is None or not isinstance(uidd, str) or not uidd or clean_event is None:
            return []
        url = f"https://{host}/alert/rekog"
        token = await self.get_token()
        try:
            data = await self._request_json(
                "get",
                url,
                params={"uid": uidd, "alertid": clean_event, "token": token},
                timeout=_EVENT_TIMEOUT,
            )
        except Exception:
            return []
        if not isinstance(data, dict):
            return []
        result = data.get("result")
        if not isinstance(result, list):
            return []
        return [item for item in result if isinstance(item, dict)]

    async def download_event_clip(
        self,
        logger_server: str,
        uidd: str,
        stream_name: str,
        start_time_ms: int,
        end_time_ms: int,
    ) -> bytes | None:
        """Download a recorded event MP4 clip; never raises."""
        try:
            token = await self.get_token()
            metadata_url = build_event_clip_url(
                logger_server, uidd, stream_name, start_time_ms, end_time_ms, token
            )
            if metadata_url is None:
                return None
            session = self._get_session()
            status, file_url = await resolve_event_clip_file(session, metadata_url, uidd, token)
            if status != 200 or not file_url:
                return None
            async with session.get(
                file_url, timeout=aiohttp.ClientTimeout(total=120), allow_redirects=False
            ) as response:
                if response.status not in (200, 206):
                    return None
                return await _read_bounded(response, MAX_DOWNLOAD_BYTES)
        except Exception:
            _LOGGER.debug("Event clip download failed")
            return None

    async def get_event_vehicle_analytics(
        self, logger_server: str, uidd: str, event_id: str
    ) -> list[dict[str, Any]] | None:
        """Fetch vehicle analytics for one event; None on failure."""
        parts = uidd.split(".") if isinstance(uidd, str) else []
        if len(parts) != 2 or not parts[0] or not parts[1]:
            return None
        host = _valid_host(logger_server)
        clean_event = valid_event_id(event_id)
        if host is None or clean_event is None:
            return None
        uid, device_id = parts
        url = (
            f"https://{host}/events/{quote(uid, safe='')}/{quote(device_id, safe='')}/"
            f"{quote(clean_event, safe='')}"
            f"/analytics/vehicles?t={int(time.time())}"
        )
        try:
            data = await self._request_json("get", url, timeout=_EVENT_TIMEOUT)
        except VideoloftApiClientError:
            _LOGGER.debug("Vehicle analytics request failed")
            return None
        if not isinstance(data, dict):
            return None
        if "result" not in data:
            return []
        result = data.get("result")
        if not isinstance(result, dict):
            return None
        if "analytics" not in result:
            return []
        analytics = result.get("analytics")
        if not isinstance(analytics, list):
            return None
        return [item for item in analytics if isinstance(item, dict)]

    async def get_people_counts(
        self, uidds: list[str], start_ms: int, end_ms: int, timezone: str
    ) -> list[dict[str, Any]]:
        """Fetch observed provider line-count aggregates for selected cameras."""
        if not self._auth.region or not uidds:
            raise VideoloftApiClientError("People counting unavailable")
        host = _valid_host(f"{self._auth.region}-analytics.manything.com")
        if host is None:
            raise VideoloftApiClientError("People counting unavailable")
        data = await self._request_json(
            "post", f"https://{host}/people",
            json_body={
                "uidds": uidds, "startTime": start_ms, "endTime": end_ms,
                "interval": "date", "timeZone": timezone,
            },
            timeout=_EVENT_TIMEOUT,
        )
        if not isinstance(data, list) or any(not isinstance(row, dict) for row in data):
            raise VideoloftApiClientError("Invalid people counts")
        return data

    async def get_vehicle_count(self, uidds: list[str], start_ms: int) -> int:
        """Fetch aggregate vehicle/LPR sightings without requesting plate data."""
        if not self._auth.region or not uidds:
            raise VideoloftApiClientError("Vehicle counts unavailable")
        host = _valid_host(f"{self._auth.region}-analytics.manything.com")
        if host is None:
            raise VideoloftApiClientError("Vehicle counts unavailable")
        data = await self._request_json(
            "post", f"https://{host}/vehicles/count",
            json_body={"uidds": uidds, "startTime": start_ms},
            timeout=_EVENT_TIMEOUT,
        )
        count = data.get("count") if isinstance(data, dict) else None
        if not isinstance(count, int) or isinstance(count, bool) or count < 0:
            raise VideoloftApiClientError("Invalid vehicle count")
        return count

    async def get_vehicle_detections(
        self, uidds: list[str], start_time: int, limit: int = 10
    ) -> list[dict[str, Any]]:
        """Fetch recent vehicle/LPR detections from the analytics host."""
        if not self._auth.region:
            return []
        analytics_host = _valid_host(
            f"{self._auth.region}-analytics.manything.com"
        )
        if analytics_host is None:
            return []
        url = f"https://{analytics_host}/vehicles"
        payload = {
            "uidds": uidds,
            "startTime": start_time,
            "ascendingOrder": False,
            "searchWithCount": False,
            "limit": limit,
        }
        data = await self._request_json(
            "post",
            url,
            json_body=payload,
            timeout=_EVENT_TIMEOUT,
        )
        if isinstance(data, list):
            return [item for item in data if isinstance(item, dict)]
        if isinstance(data, dict) and isinstance(data.get("result"), list):
            return [item for item in data["result"] if isinstance(item, dict)]
        return []

    async def get_lpr_event_thumbnail(
        self,
        owner_uid: str,
        device_id: str,
        event_ts: str,
        unique_id: str,
    ) -> bytes | None:
        """Download an LPR still image; never raises."""
        if not self._auth.region:
            return None
        video_host = _valid_host(f"{self._auth.region}-video.manything.com")
        parts = [owner_uid, device_id, event_ts, unique_id]
        if video_host is None:
            return None
        encoded: list[str] = []
        for part in parts:
            segment = _path_segment(str(part) if part is not None else None)
            if segment is None:
                return None
            encoded.append(segment)
        url = (
            f"https://{video_host}/images/lpr/"
            f"{'/'.join(encoded)}"
        )
        try:
            return await self._download(
                lambda _token: url, max_bytes=MAX_IMAGE_BYTES
            )
        except Exception:  # noqa: BLE001 - thumbnail helper must never raise
            _LOGGER.debug("LPR thumbnail download failed")
            return None

    # -- lifecycle ---------------------------------------------------------

    async def close(self) -> None:
        """Clear in-memory state without closing a shared/injected session."""
        self._closed = True
        self._auth = AuthState()
        self.device_info = None
        self._cameras_cache = {}
        self._cameras_list = None
        self._site_names_cache = {}
        self._site_names_cache_until = 0.0
