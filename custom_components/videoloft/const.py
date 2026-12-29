"""Constants for the Videoloft integration."""

from __future__ import annotations

DOMAIN = "videoloft"
NAME = "Videoloft"
PLATFORMS = ["camera", "sensor", "binary_sensor", "switch", "select", "event"]

# ----------------------------------------------------------
# AUTH / API
# ----------------------------------------------------------

# auth1.manything.com is a global entry point that redirects to the regional
# authenticator. The region is discovered during login and stored on the API
# client only in memory.
AUTH_SERVER = "https://auth1.manything.com"

DEFAULT_TOKEN_EXPIRY = 1200  # seconds (legacy public integration value)
SESSION_TIMEOUT = 30  # default request timeout in seconds

# Live sessions: no upstream live request is made while there are no viewers.
LIVE_KEEPALIVE_INTERVAL = 30  # seconds between livecommand calls while watched
LIVE_IDLE_TIMEOUT = 20  # seconds after the last viewer/stream activity
LIVE_STATUS_TIMEOUT = 10  # seconds to wait for camera status/start
LIVE_STREAM_NAME_PLACEHOLDER = "wowza1"

# Media capability tokens. Tokens are signed, short-lived and scoped to one
# HA user, config entry, camera and purpose.
MEDIA_TOKEN_TTL_SECONDS = 300
LIVE_MEDIA_TOKEN_TTL_SECONDS = 900

# ----------------------------------------------------------
# PANEL / FRONTEND
# ----------------------------------------------------------

PANEL_WEBCOMPONENT = "videoloft-panel"
PANEL_URL_PATH = "videoloft"
PANEL_STATIC_URL = "/videoloft_panel"
PANEL_MODULE_URL = f"{PANEL_STATIC_URL}/videoloft-panel.js"
PANEL_TITLE = "Videoloft"
PANEL_ICON = "mdi:cctv"

# ----------------------------------------------------------
# WEBSOCKET API
# ----------------------------------------------------------

WS_GET_STATE = "videoloft/get_state"
WS_REFRESH = "videoloft/refresh"
WS_MEDIA_TOKEN = "videoloft/media_token"
WS_LIVE_START = "videoloft/live/start"
WS_LIVE_HEARTBEAT = "videoloft/live/heartbeat"
WS_LIVE_STOP = "videoloft/live/stop"
WS_GET_EVENTS = "videoloft/get_events"
WS_GET_EVENT_DETAIL = "videoloft/get_event_detail"
WS_LPR_LIST_TRIGGERS = "videoloft/lpr/list_triggers"
WS_LPR_ADD_TRIGGER = "videoloft/lpr/add_trigger"
WS_LPR_DELETE_TRIGGER = "videoloft/lpr/delete_trigger"
WS_LPR_SET_TRIGGER_ENABLED = "videoloft/lpr/set_trigger_enabled"
WS_GET_DIAGNOSTICS = "videoloft/get_diagnostics"
WS_GET_DASHBOARD = "videoloft/get_dashboard"

# ----------------------------------------------------------
# STORAGE CONSTANTS (must preserve v1 keys for user data)
# ----------------------------------------------------------

STORAGE_VERSION = 1
LPR_STORAGE_VERSION = 1
LPR_STORAGE_KEY = "videoloft_lpr_triggers"
LPR_TRIGGER_STORAGE_KEY = "lpr_triggers"

# Legacy Gemini key/description storage is left untouched on disk. It is not
# read or exposed by the milestone-1 UI.
GEMINI_KEY_STORAGE_KEY = "videoloft_gemini_key"
GEMINI_DESCRIPTIONS_STORAGE_KEY = "videoloft_descriptions"

# ----------------------------------------------------------
# EVENTS
# ----------------------------------------------------------

EVENT_BUS_EVENT = "videoloft_event"
EVENT_POLL_INTERVAL = 60  # seconds
EVENT_DEFAULT_LIMIT = 50
EVENT_MAX_LIMIT = 200
EVENT_TYPES = [
    "motion",
    "person",
    "vehicle",
    "animal",
    "lpr",
    "package",
    "unknown",
]

# ----------------------------------------------------------
# ENTITY ICONS
# ----------------------------------------------------------

ICON_CAMERA = "mdi:cctv"
ICON_LPR_SENSOR = "mdi:license"

# ----------------------------------------------------------
# SENSOR ATTRIBUTES (preserved for existing automations)
# ----------------------------------------------------------

ATTR_LICENSE_PLATE = "license_plate"
ATTR_MAKE = "make"
ATTR_MODEL = "model"
ATTR_COLOR = "color"
ATTR_TIMESTAMP = "timestamp"
ATTR_ALERTID = "alertid"
ATTR_RECORDING_URL = "recording_url"

# ----------------------------------------------------------
# DEVICE CAPABILITIES / TECHNICAL SPECS
# ----------------------------------------------------------

ATTR_PTZ_ENABLED = "ptz_enabled"
ATTR_TALKBACK_ENABLED = "talkback_enabled"
ATTR_AUDIO_ENABLED = "audio_enabled"
ATTR_ROM_ENABLED = "rom_enabled"
ATTR_ANALYTICS_ENABLED = "analytics_enabled"

ATTR_RECORDING_RESOLUTION = "recording_resolution"
ATTR_VIDEO_CODEC = "video_codec"
ATTR_ANALYTICS_SCHEME = "analytics_scheme"
ATTR_CLOUD_ADAPTER_VERSION = "cloud_adapter_version"

ATTR_LOGGER_SERVER = "logger_server"
ATTR_WOWZA_SERVER = "wowza_server"
ATTR_STREAM_NAME = "stream_name"

ATTR_CAMERA_ID = "camera_id"
ATTR_MAC_ADDRESS = "mac_address"
ATTR_CLOUD_ADAPTER_ID = "cloud_adapter_id"

ATTR_MAINSTREAM_LIVE = "mainstream_live"
ATTR_CLOUD_RECORDING_ENABLED = "cloud_recording_enabled"
ATTR_LAST_LOGGER = "last_logger"

# ----------------------------------------------------------
# DEFAULT VALUES & INTERVALS
# ----------------------------------------------------------

DEFAULT_POLL_INTERVAL = 30
LOOKBACK_PERIOD_HOURS = 3
CONNECTIVITY_UPDATE_INTERVAL = 300
FIRMWARE_UPDATE_INTERVAL = 43200
STATUS_UPDATE_INTERVAL = 300
CAMERA_REFRESH_INTERVAL = 1800  # 30 minutes
LPR_POLL_INTERVAL = 30  # only polls while LPR triggers exist
