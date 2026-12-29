"""Config flow for the Videoloft integration."""

from __future__ import annotations

import logging
from typing import Any

import voluptuous as vol

from homeassistant.config_entries import (
    ConfigEntry,
    ConfigFlow,
    ConfigFlowResult,
    OptionsFlow,
)
from homeassistant.const import CONF_EMAIL, CONF_PASSWORD
from homeassistant.core import callback

from .api import VideoloftAPI, VideoloftApiAuthError, VideoloftApiClientError
from .const import (
    DOMAIN,
    EVENT_POLL_INTERVAL,
    LIVE_IDLE_TIMEOUT,
    LPR_TRIGGER_STORAGE_KEY,
)
from .runtime import get_runtime

_LOGGER = logging.getLogger(__name__)

_USER_SCHEMA = vol.Schema(
    {
        vol.Required(CONF_EMAIL): str,
        vol.Required(CONF_PASSWORD): str,
    }
)


class VideoloftConfigFlow(ConfigFlow, domain=DOMAIN):
    """Handle the Videoloft account config flow."""

    VERSION = 1

    @staticmethod
    @callback
    def async_get_options_flow(config_entry: ConfigEntry) -> OptionsFlow:
        """Return the options flow handler."""
        return VideoloftOptionsFlow()

    async def async_step_user(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Handle the initial user step."""
        errors: dict[str, str] = {}

        if user_input is not None:
            email = str(user_input[CONF_EMAIL]).strip()
            password = str(user_input[CONF_PASSWORD])

            await self.async_set_unique_id(email)
            self._abort_if_unique_id_configured()

            api: VideoloftAPI | None = None
            try:
                api = VideoloftAPI(email, password, self.hass)
                await api.authenticate()
            except VideoloftApiAuthError:
                errors["base"] = "invalid_auth"
            except VideoloftApiClientError:
                errors["base"] = "cannot_connect"
            except Exception as err:  # noqa: BLE001
                _LOGGER.error(
                    "Unexpected error during Videoloft authentication (%s)",
                    type(err).__name__,
                )
                errors["base"] = "unknown"
            finally:
                if api is not None:
                    try:
                        await api.close()
                    except Exception as err:  # noqa: BLE001
                        _LOGGER.debug(
                            "Error closing Videoloft API session (%s)",
                            type(err).__name__,
                        )

            if not errors:
                return self.async_create_entry(
                    title=email,
                    data={CONF_EMAIL: email, CONF_PASSWORD: password},
                )

        return self.async_show_form(
            step_id="user",
            data_schema=_USER_SCHEMA,
            errors=errors,
        )


    async def async_step_reauth(
        self, entry_data: dict[str, Any]
    ) -> ConfigFlowResult:
        """Handle reauthentication when stored credentials stop working."""
        return await self.async_step_reauth_confirm()

    async def async_step_reauth_confirm(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Validate new credentials and update the existing entry."""
        entry = self._get_reauth_entry()
        errors: dict[str, str] = {}
        if user_input is not None:
            email = str(
                user_input.get(CONF_EMAIL, entry.data.get(CONF_EMAIL, ""))
            ).strip()
            password = str(user_input[CONF_PASSWORD])
            api: VideoloftAPI | None = None
            try:
                api = VideoloftAPI(email, password, self.hass)
                await api.authenticate()
            except VideoloftApiAuthError:
                errors["base"] = "invalid_auth"
            except VideoloftApiClientError:
                errors["base"] = "cannot_connect"
            except Exception as err:  # noqa: BLE001
                _LOGGER.error(
                    "Unexpected error during Videoloft reauthentication (%s)",
                    type(err).__name__,
                )
                errors["base"] = "unknown"
            finally:
                if api is not None:
                    try:
                        await api.close()
                    except Exception:  # noqa: BLE001
                        pass
            if not errors and email != entry.unique_id:
                duplicate = any(
                    other.entry_id != entry.entry_id
                    and other.unique_id == email
                    for other in self.hass.config_entries.async_entries(DOMAIN)
                )
                if duplicate:
                    errors["base"] = "already_configured"
            if not errors:
                return self.async_update_reload_and_abort(
                    entry,
                    unique_id=email,
                    title=email,
                    data={
                        **entry.data,
                        CONF_EMAIL: email,
                        CONF_PASSWORD: password,
                    },
                    reason="reauth_successful",
                )
        return self.async_show_form(
            step_id="reauth_confirm",
            data_schema=vol.Schema(
                {
                    vol.Required(
                        CONF_EMAIL,
                        default=entry.data.get(CONF_EMAIL, ""),
                    ): str,
                    vol.Required(CONF_PASSWORD): str,
                }
            ),
            errors=errors,
        )


class VideoloftOptionsFlow(OptionsFlow):
    """Manage Videoloft account options while preserving LPR triggers."""

    @staticmethod
    def _options_schema(
        triggers: list[Any], options: dict[str, Any] | None = None
    ) -> vol.Schema:
        """Build the options schema preserving LPR triggers and live options."""
        options = options or {}
        return vol.Schema(
            {
                vol.Optional(LPR_TRIGGER_STORAGE_KEY, default=triggers): list,
                vol.Optional(
                    "idle_timeout",
                    default=options.get("idle_timeout", LIVE_IDLE_TIMEOUT),
                ): vol.All(vol.Coerce(int), vol.Range(min=5, max=300)),
                vol.Optional(
                    "protocol",
                    default=options.get("protocol", "webrtc"),
                ): vol.In(["webrtc", "hls"]),
                vol.Optional(
                    "event_poll_interval",
                    default=options.get(
                        "event_poll_interval", EVENT_POLL_INTERVAL
                    ),
                ): vol.All(vol.Coerce(int), vol.Range(min=30, max=600)),
            }
        )

    async def async_step_init(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Manage Videoloft options."""
        entry = self.config_entry

        if user_input is not None:
            raw_triggers = user_input.get(LPR_TRIGGER_STORAGE_KEY, [])
            triggers = (
                list(raw_triggers)
                if isinstance(raw_triggers, (list, tuple))
                else []
            )

            try:
                from .lpr import async_save_triggers_store

                await async_save_triggers_store(self.hass, entry.entry_id, triggers)
            except Exception as err:  # noqa: BLE001
                _LOGGER.error(
                    "Unable to save Videoloft LPR triggers (%s)", type(err).__name__
                )
                return self.async_show_form(
                    step_id="init",
                    data_schema=self._options_schema(triggers, entry.options),
                    errors={"base": "unknown"},
                )

            runtime = get_runtime(self.hass, entry.entry_id)
            lpr_coordinator = getattr(runtime, "lpr", None) if runtime else None
            if lpr_coordinator is not None:
                try:
                    await lpr_coordinator.async_reload_triggers()
                except Exception as err:  # noqa: BLE001
                    _LOGGER.warning(
                        "Unable to reload Videoloft LPR triggers (%s)",
                        type(err).__name__,
                    )

            saved: dict[str, Any] = {
                LPR_TRIGGER_STORAGE_KEY: triggers,
                "idle_timeout": int(
                    user_input.get("idle_timeout", LIVE_IDLE_TIMEOUT)
                ),
                "protocol": user_input.get("protocol", "webrtc"),
                "event_poll_interval": int(
                    user_input.get(
                        "event_poll_interval", EVENT_POLL_INTERVAL
                    )
                ),
            }
            return self.async_create_entry(title="", data=saved)

        triggers: Any = None
        try:
            from .lpr import async_load_triggers_store

            triggers = await async_load_triggers_store(self.hass, entry.entry_id)
        except Exception as err:  # noqa: BLE001
            _LOGGER.error(
                "Unable to load Videoloft LPR triggers (%s)", type(err).__name__
            )

        if not isinstance(triggers, list):
            stored = entry.options.get(LPR_TRIGGER_STORAGE_KEY, [])
            triggers = list(stored) if isinstance(stored, (list, tuple)) else []

        return self.async_show_form(
            step_id="init",
            data_schema=self._options_schema(triggers, entry.options),
        )
