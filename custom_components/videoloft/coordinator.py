"""Account camera list coordinator for the Videoloft integration."""

from __future__ import annotations

from datetime import timedelta
import logging
from typing import Any

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator, UpdateFailed

from .api import VideoloftApiClientError
from .const import CAMERA_REFRESH_INTERVAL

_LOGGER = logging.getLogger(__name__)


class VideoloftCoordinator(DataUpdateCoordinator[list[dict[str, Any]]]):
    """Fetch the account camera list on the configured refresh interval.

    Camera data is the only account data polled in the background. Live
    streams and thumbnails are only requested on demand by their own modules.
    """

    def __init__(self, hass: HomeAssistant, entry: ConfigEntry, api: Any) -> None:
        """Initialise the camera list coordinator."""
        super().__init__(
            hass,
            _LOGGER,
            config_entry=entry,
            name="Videoloft cameras",
            update_interval=timedelta(seconds=CAMERA_REFRESH_INTERVAL),
        )
        self.api = api

    async def _async_update_data(self) -> list[dict[str, Any]]:
        """Return the latest raw camera list from the Videoloft API."""
        try:
            cameras = await self.api.get_cameras_info(force_refresh=True)
        except VideoloftApiClientError as err:
            raise UpdateFailed("Unable to refresh Videoloft cameras") from err
        cameras = [dict(camera) for camera in (cameras or []) if isinstance(camera, dict)]
        # Only the verified site endpoint can populate these internal fields.
        # Generic camera tags and owner IDs by themselves are not memberships.
        for camera in cameras:
            camera.pop("_videoloft_site_id", None)
            camera.pop("_videoloft_site_name", None)
        fetch_sites = getattr(self.api, "get_camera_site_names", None)
        if callable(fetch_sites) and any(isinstance(camera.get("cloudAdapterId"), str) and camera["cloudAdapterId"] for camera in cameras):
            try:
                sites = await fetch_sites()
            except Exception:
                sites = {}
            if isinstance(sites, dict):
                for camera in cameras:
                    uid, adapter = camera.get("uid"), camera.get("cloudAdapterId")
                    if not isinstance(uid, (str, int)) or isinstance(uid, bool) or not isinstance(adapter, str):
                        continue
                    site = sites.get((str(uid), adapter))
                    if isinstance(site, tuple) and len(site) == 2:
                        camera["_videoloft_site_id"], camera["_videoloft_site_name"] = site
        return cameras
