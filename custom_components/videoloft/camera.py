"""Videoloft camera entity."""

from __future__ import annotations

import asyncio
from contextlib import suppress
import time
from typing import Any, Callable

from homeassistant.components.camera import Camera, CameraEntityFeature
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.helpers.network import get_url

from .const import ICON_CAMERA, LIVE_MEDIA_TOKEN_TTL_SECONDS
from .device_info import (
    create_device_info,
    get_camera_capabilities,
    get_technical_specs,
)
from .media import KIND_LIVE_HLS, MEDIA_PREFIX, media_path
from .runtime import (
    VideoloftRuntime,
    camera_uidd,
    get_camera,
    get_cameras,
    get_runtime,
)

_NATIVE_USER_ID = "ha_native"


def _monotonic() -> float:
    return time.monotonic()


def _media_base_url(hass: HomeAssistant) -> str | None:
    """Return a server-reachable HA base URL for the native stream worker.

    The native camera card asks HA's stream component to read this URL from
    the HA host itself, so an internal/local URL is preferred over an external
    URL that may not hairpin. Fall back to any URL HA can build.
    """
    options_sets = (
        {"allow_external": False, "allow_cloud": False},
        {"allow_cloud": False},
        {},
    )
    for options in options_sets:
        try:
            return get_url(hass, **options)
        except TypeError:
            # Tests and older shims may expose get_url(hass) only.
            try:
                return get_url(hass)
            except Exception:
                return None
        except Exception:
            continue
    return None


async def async_setup_entry(
    hass: HomeAssistant,
    entry: ConfigEntry,
    async_add_entities: AddEntitiesCallback,
) -> None:
    """Set up Videoloft camera entities from the config entry runtime."""
    runtime = get_runtime(hass, entry.entry_id)
    if runtime is None:
        return
    # Register the camera WebRTC provider before entities are added so the
    # camera resolves its provider (and advertises WebRTC) on first state write.
    try:
        from . import webrtc as webrtc_module

        await webrtc_module.async_register_webrtc(hass)
    except asyncio.CancelledError:
        raise
    except Exception:
        pass
    entities: list[VideoloftCamera] = []
    for camera_data in get_cameras(runtime):
        if not isinstance(camera_data, dict):
            continue
        try:
            entities.append(VideoloftCamera(runtime, camera_data))
        except (KeyError, TypeError):
            continue
    async_add_entities(entities)


class VideoloftCamera(Camera):
    """Representation of one Videoloft camera."""

    THUMBNAIL_TTL = 30.0
    STREAM_SOURCE_REFRESH_MARGIN = 60.0

    _attr_supported_features = CameraEntityFeature.STREAM
    _attr_should_poll = False

    def __init__(
        self, runtime: VideoloftRuntime, camera_data: dict[str, Any]
    ) -> None:
        super().__init__()
        self._runtime = runtime
        self._initial_camera_data = dict(camera_data)
        self.uidd = camera_uidd(camera_data)
        self.api = runtime.api
        self._attr_unique_id = f"videoloft_camera_{self.uidd}"
        self._attr_name = camera_data.get("phonename") or f"Camera {self.uidd}"
        self._attr_icon = ICON_CAMERA
        self._attr_device_info = create_device_info(self.uidd, camera_data)

        self._thumbnail_cache_time: float = 0.0
        self._thumbnail_cache_data: bytes | None = None
        self._coordinator_unsub: Callable[[], None] | None = None
        self._stream_source_url: str | None = None
        self._stream_source_expires_at: float | None = None
        self._stream_refresh_task: asyncio.Task[None] | None = None

    @property
    def native_viewer_id(self) -> str:
        """Return the viewer lease id used by the native HA stream."""
        return f"ha_native:{self.uidd}"

    @property
    def device_data(self) -> dict[str, Any]:
        """Return the current raw camera data from the coordinator."""
        return self._current_camera()

    def _current_camera(self) -> dict[str, Any]:
        camera = get_camera(self._runtime, self.uidd)
        if isinstance(camera, dict):
            return camera
        return self._initial_camera_data

    @property
    def available(self) -> bool:
        """Reflect coordinator/camera availability, not the live session."""
        coordinator = getattr(self._runtime, "coordinator", None)
        if coordinator is None:
            return True
        data = getattr(coordinator, "data", None)
        if not isinstance(data, list):
            return bool(get_cameras(self._runtime))
        camera = get_camera(self._runtime, self.uidd)
        if camera is None:
            return False
        return camera.get("online") is not False

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        """Return legacy camera attributes for existing dashboards/automations."""
        data = self._current_camera()
        capabilities = get_camera_capabilities(data)
        technical_specs = get_technical_specs(data)
        return {
            "device_id": self.uidd,
            "recording_resolution": technical_specs["recording_resolution"],
            "video_codec": technical_specs["video_codec"],
            "analytics_scheme": technical_specs["analytics_scheme"],
            "timezone": technical_specs["timezone"],
            "cloud_adapter_version": technical_specs["cloud_adapter_version"],
            "ptz_enabled": capabilities["ptz"],
            "talkback_enabled": capabilities["talkback"],
            "audio_enabled": capabilities["audio"],
            "rom_enabled": capabilities["rom"],
            "analytics_enabled": capabilities["analytics"],
            "cloud_recording_enabled": capabilities["cloud_recording"],
            "mainstream_live": capabilities["mainstream_live"],
            "mac_address": data.get("macAddress", "Unknown"),
            "logger_server": data.get("logger", ""),
            "wowza_server": data.get("wowza", ""),
            "local_live_hosts": data.get("localLiveHosts", []),
            "tags": data.get("tags", []),
        }

    async def async_added_to_hass(self) -> None:
        """Subscribe to coordinator updates without polling."""
        await super().async_added_to_hass()
        coordinator = getattr(self._runtime, "coordinator", None)
        add_listener = (
            getattr(coordinator, "async_add_listener", None)
            if coordinator is not None
            else None
        )
        if callable(add_listener):
            self._coordinator_unsub = add_listener(self._handle_coordinator_update)

    def _handle_coordinator_update(self) -> None:
        self.async_write_ha_state()

    async def async_camera_image(
        self, width: int | None = None, height: int | None = None
    ) -> bytes | None:
        """Fetch a thumbnail on demand with a short in-memory cache."""
        logger = self._current_camera().get("logger")
        if not isinstance(logger, str) or not logger:
            return None
        now = _monotonic()
        if (
            self._thumbnail_cache_data is not None
            and now - self._thumbnail_cache_time < self.THUMBNAIL_TTL
        ):
            return self._thumbnail_cache_data
        try:
            data = await self._runtime.api.get_camera_thumbnail(
                self.uidd, logger
            )
        except asyncio.CancelledError:
            raise
        except Exception:
            return None
        if not isinstance(data, (bytes, bytearray)) or not data:
            return None
        image = bytes(data)
        self._thumbnail_cache_data = image
        self._thumbnail_cache_time = _monotonic()
        return image

    async def stream_source(self) -> str | None:
        """Return a signed local HLS URL without starting upstream video.

        The signed media proxy starts the on-demand session on the first real
        HLS request and releases it again after the bounded idle timeout.
        Keeping this method side-effect free lets Home Assistant inspect WebRTC
        provider support without waking cameras. Reuse the current URL while
        it is comfortably valid so provider capability checks do not replace
        the active native stream source.
        """
        runtime = self._runtime
        live = runtime.live
        media = runtime.media
        if live is None or media is None:
            return None
        base_url = _media_base_url(self.hass)
        if not isinstance(base_url, str) or not base_url:
            return None
        now = time.time()
        expires_at = self._stream_source_expires_at
        if (
            isinstance(self._stream_source_url, str)
            and self._stream_source_url.startswith(f"{base_url}{MEDIA_PREFIX}/")
            and isinstance(expires_at, (int, float))
            and expires_at - now > self.STREAM_SOURCE_REFRESH_MARGIN
        ):
            return self._stream_source_url
        try:
            token, expires_at = media.issue(
                user_id=_NATIVE_USER_ID,
                entry_id=runtime.entry_id,
                kind=KIND_LIVE_HLS,
                camera_uidd=self.uidd,
                viewer_id=self.native_viewer_id,
                ttl=LIVE_MEDIA_TOKEN_TTL_SECONDS,
            )
        except Exception:
            return None
        url = f"{base_url}{media_path(token, KIND_LIVE_HLS)}"
        self._stream_source_url = url
        self._stream_source_expires_at = float(expires_at)
        return url

    async def async_create_stream(self):
        """Create or reuse the HA stream, refreshing an expiring signed URL."""
        stream = await super().async_create_stream()
        if stream is None:
            return None
        await self._async_refresh_stream_source(stream)
        self._ensure_stream_source_refresh(stream)
        return stream

    async def _async_refresh_stream_source(self, stream: Any) -> bool:
        """Update the stream source when its signed URL is expiring/expired."""
        now = time.time()
        expires_at = self._stream_source_expires_at
        current = getattr(stream, "source", None)
        if (
            self._stream_source_url
            and current == self._stream_source_url
            and isinstance(expires_at, (int, float))
            and expires_at - now > self.STREAM_SOURCE_REFRESH_MARGIN
        ):
            return False
        new_source = await self.stream_source()
        if not new_source:
            return False
        if new_source == current:
            return False
        updater = getattr(stream, "update_source", None)
        if callable(updater):
            updater(new_source)
        else:
            try:
                stream.source = new_source
            except Exception:
                return False
        return True

    def _stream_has_consumers(self, stream: Any) -> bool:
        outputs = getattr(stream, "outputs", None)
        if callable(outputs):
            try:
                if outputs():
                    return True
            except Exception:
                pass
        thread = getattr(stream, "_thread", None)
        if thread is not None:
            try:
                if thread.is_alive():
                    return True
            except Exception:
                pass
        return False

    def _ensure_stream_source_refresh(self, stream: Any) -> None:
        if getattr(self, "hass", None) is None:
            return
        task = self._stream_refresh_task
        if task is not None and not task.done():
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        coro = self._stream_source_refresh_loop(stream)
        creator = getattr(self.hass, "async_create_background_task", None)
        if callable(creator):
            task = creator(coro, f"videoloft stream source refresh {self.uidd}")
        else:
            task = loop.create_task(coro)
        self._stream_refresh_task = task

        def _clear(done: asyncio.Task[None]) -> None:
            if self._stream_refresh_task is done:
                self._stream_refresh_task = None

        task.add_done_callback(_clear)

    async def _stream_source_refresh_loop(self, stream: Any) -> None:
        """Refresh the signed HLS source before expiry while it is in use."""
        try:
            while True:
                expires_at = self._stream_source_expires_at
                if not isinstance(expires_at, (int, float)):
                    return
                delay = max(
                    1.0,
                    expires_at - time.time() - self.STREAM_SOURCE_REFRESH_MARGIN,
                )
                await asyncio.sleep(delay)
                if self.stream is not stream:
                    return
                if not self._stream_has_consumers(stream):
                    return
                refreshed = await self._async_refresh_stream_source(stream)
                if refreshed:
                    continue
                expires_at = self._stream_source_expires_at
                if (
                    not isinstance(expires_at, (int, float))
                    or expires_at - time.time()
                    <= self.STREAM_SOURCE_REFRESH_MARGIN
                ):
                    await asyncio.sleep(15.0)
                    if self.stream is not stream:
                        return
                    if not self._stream_has_consumers(stream):
                        return
        except asyncio.CancelledError:
            raise

    async def async_will_remove_from_hass(self) -> None:
        """Stop native streams, leases and refresh work when removed."""
        task = self._stream_refresh_task
        self._stream_refresh_task = None
        if task is not None:
            task.cancel()
            with suppress(asyncio.CancelledError, Exception):
                await task
        stream = getattr(self, "stream", None)
        if stream is not None:
            stopper = getattr(stream, "stop", None)
            if callable(stopper):
                try:
                    await stopper()
                except asyncio.CancelledError:
                    raise
                except Exception:
                    pass
        if self._coordinator_unsub is not None:
            try:
                self._coordinator_unsub()
            except Exception:
                pass
            self._coordinator_unsub = None
        try:
            from . import webrtc as webrtc_module

            record = self.hass.data.get(webrtc_module.DATA_PROVIDER)
            provider = (
                record.get("provider") if isinstance(record, dict) else None
            )
            closer = getattr(provider, "async_close_camera", None)
            if callable(closer):
                await closer(self.uidd)
        except asyncio.CancelledError:
            raise
        except Exception:
            pass
        live = getattr(self._runtime, "live", None)
        if live is not None:
            try:
                await live.async_stop(self.uidd, self.native_viewer_id)
            except asyncio.CancelledError:
                raise
            except Exception:
                pass
        await super().async_will_remove_from_hass()
