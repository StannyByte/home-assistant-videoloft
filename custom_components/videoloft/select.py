"""Retire legacy selects now exposed as read-only status sensors."""

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .const import DOMAIN
from .runtime import get_runtime


async def async_setup_entry(
    hass: HomeAssistant, entry: ConfigEntry, async_add_entities: AddEntitiesCallback,
) -> None:
    """Remove stale writable-looking selects owned by this config entry."""
    runtime = get_runtime(hass, entry.entry_id)
    if runtime is None or runtime.coordinator is None:
        return
    registry = er.async_get(hass)
    for old in er.async_entries_for_config_entry(registry, entry.entry_id):
        if (
            old.platform == DOMAIN and old.domain == "select"
            and old.unique_id.startswith(("videoloft_analytics_scheme_", "videoloft_video_codec_"))
        ):
            registry.async_remove(old.entity_id)
