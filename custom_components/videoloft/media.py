"""Signed, short-lived, scoped media tokens."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import secrets
import time
from typing import Any

from .const import MEDIA_TOKEN_TTL_SECONDS

MEDIA_PREFIX = "/api/videoloft/media"

KIND_THUMBNAIL = "thumbnail"
KIND_EVENT_THUMBNAIL = "event_thumbnail"
KIND_LIVE_HLS = "live_hls"
KIND_LIVE_WHEP = "live_whep"
KIND_EVENT_CLIP = "event_clip"
KIND_EVENT_STILL = "event_still"

VALID_KINDS = frozenset(
    {
        KIND_THUMBNAIL,
        KIND_EVENT_THUMBNAIL,
        KIND_LIVE_HLS,
        KIND_LIVE_WHEP,
        KIND_EVENT_CLIP,
        KIND_EVENT_STILL,
    }
)

_KIND_PATHS = {
    KIND_THUMBNAIL: "thumbnail",
    KIND_EVENT_THUMBNAIL: "event-thumb",
    KIND_LIVE_HLS: "live.m3u8",
    KIND_LIVE_WHEP: "whep",
    KIND_EVENT_CLIP: "clip.mp4",
    KIND_EVENT_STILL: "hd-still.jpg",
}


class MediaTokenError(Exception):
    """Raised when a media token is malformed, tampered with or expired."""


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(encoded: str) -> bytes:
    if not encoded or any(
        ch not in "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
        for ch in encoded
    ):
        raise MediaTokenError("Invalid media token encoding")
    padding = "=" * (-len(encoded) % 4)
    try:
        return base64.urlsafe_b64decode(encoded + padding)
    except Exception as err:  # noqa: BLE001 - always surface a token error
        raise MediaTokenError("Invalid media token encoding") from err


def media_path(token: str, kind: str) -> str:
    """Return the local HA media URL path for a signed token."""
    suffix = _KIND_PATHS.get(kind)
    if suffix is None:
        raise ValueError(f"Unsupported media token kind: {kind}")
    return f"{MEDIA_PREFIX}/{token}/{suffix}"


def peek_token_claims(token: str) -> dict[str, Any] | None:
    """Decode the payload without verifying it, for runtime lookup only.

    Callers MUST verify the token with the resolved runtime's signer before
    trusting any claim.  This helper never logs or exposes the token.
    """
    if not isinstance(token, str) or token.count(".") != 1:
        return None
    payload_part, _sig_part = token.split(".", 1)
    try:
        payload = json.loads(_b64url_decode(payload_part).decode("utf-8"))
    except (MediaTokenError, UnicodeDecodeError, json.JSONDecodeError):
        return None
    return payload if isinstance(payload, dict) else None


class MediaTokenSigner:
    """Issue and verify HMAC-SHA256 signed media capability tokens."""

    def __init__(
        self, secret: bytes | None = None, ttl: int = MEDIA_TOKEN_TTL_SECONDS
    ) -> None:
        if secret is None:
            secret = secrets.token_bytes(32)
        if not isinstance(secret, (bytes, bytearray)) or not secret:
            raise ValueError("Media token secret must be non-empty bytes")
        self._secret = bytes(secret)
        self._ttl = int(ttl)

    def issue(
        self,
        *,
        user_id: str,
        entry_id: str,
        kind: str,
        camera_uidd: str,
        viewer_id: str | None = None,
        event_id: str | None = None,
        ttl: int | None = None,
        start_ms: int | None = None,
        end_ms: int | None = None,
        quality: str | None = None,
    ) -> tuple[str, int]:
        """Create a signed token and return ``(token, expires_at)``."""
        if not isinstance(kind, str) or kind not in VALID_KINDS:
            raise ValueError("Unsupported media token kind")
        for name, value in (
            ("user_id", user_id),
            ("entry_id", entry_id),
            ("camera_uidd", camera_uidd),
        ):
            if not isinstance(value, str) or not value:
                raise ValueError(f"Invalid {name}")
        if viewer_id is not None and (
            not isinstance(viewer_id, str) or not viewer_id
        ):
            raise ValueError("Invalid viewer_id")
        if event_id is not None and (
            not isinstance(event_id, str) or not event_id
        ):
            raise ValueError("Invalid event_id")
        for name, value in (("start_ms", start_ms), ("end_ms", end_ms)):
            if value is not None and (
                not isinstance(value, int)
                or isinstance(value, bool)
                or value <= 0
            ):
                raise ValueError(f"Invalid {name}")
        if (start_ms is not None) != (end_ms is not None):
            raise ValueError("start_ms and end_ms must be supplied together")
        if start_ms is not None and end_ms is not None and end_ms <= start_ms:
            raise ValueError("Invalid clip range")
        if quality is not None and quality not in ("hd", "sd"):
            raise ValueError("Invalid quality")

        expires_at = int(time.time()) + int(self._ttl if ttl is None else ttl)
        claims: dict[str, Any] = {
            "sub": user_id,
            "entry": entry_id,
            "kind": kind,
            "cam": camera_uidd,
            "exp": expires_at,
        }
        if viewer_id is not None:
            claims["viewer"] = viewer_id
        if event_id is not None:
            claims["eid"] = event_id
        if start_ms is not None and end_ms is not None:
            claims["start"] = start_ms
            claims["end"] = end_ms
        if quality is not None:
            claims["q"] = quality

        payload = json.dumps(
            claims, separators=(",", ":"), sort_keys=True
        ).encode("utf-8")
        payload_part = _b64url_encode(payload)
        signature = hmac.new(
            self._secret, payload_part.encode("ascii"), hashlib.sha256
        ).digest()
        token = f"{payload_part}.{_b64url_encode(signature)}"
        return token, expires_at

    def verify(self, token: str) -> dict[str, Any]:
        """Verify a token and return its claims, or raise MediaTokenError."""
        if not isinstance(token, str) or token.count(".") != 1:
            raise MediaTokenError("Malformed media token")
        payload_part, sig_part = token.split(".", 1)
        if not payload_part or not sig_part:
            raise MediaTokenError("Malformed media token")

        try:
            payload_bytes = payload_part.encode("ascii")
            sig_part.encode("ascii")
        except UnicodeEncodeError as err:
            raise MediaTokenError("Malformed media token") from err

        expected_sig = _b64url_encode(
            hmac.new(
                self._secret, payload_bytes, hashlib.sha256
            ).digest()
        )
        if not hmac.compare_digest(expected_sig, sig_part):
            raise MediaTokenError("Invalid media token signature")

        try:
            claims = json.loads(
                _b64url_decode(payload_part).decode("utf-8")
            )
        except (MediaTokenError, UnicodeDecodeError, json.JSONDecodeError) as err:
            raise MediaTokenError("Malformed media token payload") from err
        if not isinstance(claims, dict):
            raise MediaTokenError("Malformed media token payload")

        for name in ("sub", "entry", "cam"):
            value = claims.get(name)
            if not isinstance(value, str) or not value:
                raise MediaTokenError("Invalid media token claims")
        kind = claims.get("kind")
        if not isinstance(kind, str) or kind not in VALID_KINDS:
            raise MediaTokenError("Invalid media token kind")
        expires_at = claims.get("exp")
        if (
            not isinstance(expires_at, int)
            or isinstance(expires_at, bool)
        ):
            raise MediaTokenError("Invalid media token expiry")
        if expires_at <= int(time.time()):
            raise MediaTokenError("Media token expired")
        for name in ("viewer", "eid"):
            if name in claims and (
                not isinstance(claims[name], str) or not claims[name]
            ):
                raise MediaTokenError("Invalid media token claims")
        for name in ("start", "end"):
            if name in claims and (
                not isinstance(claims[name], int)
                or isinstance(claims[name], bool)
                or claims[name] <= 0
            ):
                raise MediaTokenError("Invalid media token claims")
        if "start" in claims and "end" in claims and claims["end"] <= claims["start"]:
            raise MediaTokenError("Invalid media token claims")
        if "q" in claims and claims["q"] not in ("hd", "sd"):
            raise MediaTokenError("Invalid media token claims")
        return dict(claims)
