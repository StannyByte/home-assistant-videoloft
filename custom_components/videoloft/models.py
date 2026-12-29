"""Small typed models shared by the Videoloft integration.

Kept free of Home Assistant and aiohttp imports so they can be tested and reused
by the API adapter, live/media and event lanes without circular imports.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any


@dataclass(slots=True)
class AuthState:
    """In-memory authentication state for one Videoloft account.

    The region is discovered during login and the web login payload is used to
    refresh the short-lived auth token.  Nothing here is persisted or logged.
    """

    auth_token: str | None = None
    web_login: Any = None
    region: str | None = None
    expires_at: float = 0.0

    def is_token_valid(self, now: float) -> bool:
        """Return True when a non-empty token exists and has not expired."""
        return bool(self.auth_token) and now < self.expires_at

    def can_refresh(self) -> bool:
        """Return True when refresh credentials and region are available."""
        return bool(self.web_login) and bool(self.region)

    def clear_token(self) -> None:
        """Invalidate the current access token while keeping refresh data."""
        self.auth_token = None
        self.expires_at = 0.0


@dataclass(frozen=True, slots=True)
class LprData:
    """Normalised legacy LPR/vehicle detection fields from the public API."""

    license_plate: str = ""
    make: str = ""
    model: str = ""
    color: str = ""
    timestamp: Any = None
    alertid: Any = None
    direction: str = "unknown"

    @property
    def has_identifying_data(self) -> bool:
        """Return True if any vehicle-identifying field is present."""
        return bool(self.license_plate or self.make or self.model or self.color)

    def as_dict(self) -> dict[str, Any]:
        """Return the legacy dictionary shape expected by sensors/tests."""
        return {
            "license_plate": self.license_plate,
            "make": self.make,
            "model": self.model,
            "color": self.color,
            "timestamp": self.timestamp,
            "alertid": self.alertid,
            "direction": self.direction,
        }
