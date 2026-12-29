"""Retire legacy writable-looking switches now exposed as diagnostics."""

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .const import DOMAIN
from .runtime import get_runtime

_RETIRED_PREFIXES = (
    "videoloft_cloud_recording_", "videoloft_analytics_", "videoloft_ptz_control_",
    "videoloft_talkback_", "videoloft_rom_",
)


async def async_setup_entry(
    hass: HomeAssistant, entry: ConfigEntry, async_add_entities: AddEntitiesCallback,
) -> None:
    """Remove only the retired switch entries belonging to this integration."""
    runtime = get_runtime(hass, entry.entry_id)
    if runtime is None or runtime.coordinator is None:
        return
    registry = er.async_get(hass)
    for old in er.async_entries_for_config_entry(registry, entry.entry_id):
        if (
            old.platform == DOMAIN and old.domain == "switch"
            and old.unique_id.startswith(_RETIRED_PREFIXES)
        ):
            registry.async_remove(old.entity_id)
