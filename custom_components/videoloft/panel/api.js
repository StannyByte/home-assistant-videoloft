/**
 * Authenticated Home Assistant WebSocket client for the Videoloft panel.
 *
 * All account and media-token data travels over Home Assistant's own
 * authenticated WebSocket API (`hass.callWS`). No credentials or signed media
 * URLs are logged or persisted by this module.
 */

const COMMANDS = Object.freeze({
  getState: "videoloft/get_state",
  refresh: "videoloft/refresh",
  mediaToken: "videoloft/media_token",
  liveStart: "videoloft/live/start",
  liveHeartbeat: "videoloft/live/heartbeat",
  liveStop: "videoloft/live/stop",
  getEvents: "videoloft/get_events",
  getEventDetail: "videoloft/get_event_detail",
  getDashboard: "videoloft/get_dashboard",
  listTriggers: "videoloft/lpr/list_triggers",
  addTrigger: "videoloft/lpr/add_trigger",
  deleteTrigger: "videoloft/lpr/delete_trigger",
  setTriggerEnabled: "videoloft/lpr/set_trigger_enabled",
});

const CODE_MESSAGES = Object.freeze({
  unauthorized: "Not authorised. Sign in to Home Assistant and try again.",
  not_configured: "Videoloft is not set up in Home Assistant yet.",
  not_active: "The live stream session is no longer active.",
  not_found: "That item could not be found.",
  invalid_format: "The request was not understood by Home Assistant.",
  unknown_command: "This Home Assistant version does not support that request.",
});

const MAX_ERROR_LENGTH = 240;

/**
 * Remove URLs and signed media paths from a message before it reaches the UI.
 * @param {string} message
 * @returns {string}
 */
function sanitizeMessage(message) {
  return String(message)
    .replace(/(?:https?:\/\/|\/api\/videoloft\/media\/)[^\s"'<>]+/gi, "[link]")
    .replace(/[\r\n\t]+/g, " ")
    .trim()
    .slice(0, MAX_ERROR_LENGTH);
}

/**
 * Turn a Home Assistant WebSocket rejection into a readable Error.
 *
 * The returned Error keeps the server error code in `.code` so the panel can
 * distinguish `not_configured` from transient failures. The original rejection
 * is not attached or logged because it may contain request details.
 *
 * @param {unknown} error
 * @param {string} [fallback]
 * @returns {Error & {code?: string}}
 */
export function describeVideoloftError(error, fallback = "The Videoloft request failed.") {
  const code =
    error && typeof error === "object" && typeof error.code === "string"
      ? error.code
      : undefined;
  const rawMessage =
    error && typeof error === "object" && typeof error.message === "string"
      ? error.message
      : typeof error === "string"
        ? error
        : "";
  const mapped = code && CODE_MESSAGES[code];
  const message = sanitizeMessage(mapped || rawMessage || fallback) || fallback;
  const result = new Error(message);
  if (code) result.code = code;
  return result;
}

export class VideoloftClient {
  /**
   * @param {object} hass Home Assistant frontend `hass` object.
   */
  constructor(hass) {
    this.hass = hass || null;
    this.activeEntryId = null;
  }

  /**
   * Select the config entry used for subsequent commands. `null` lets the
   * backend pick the default loaded entry.
   * @param {string | null | undefined} entryId
   */
  setActiveEntry(entryId) {
    this.activeEntryId = entryId ? String(entryId) : null;
  }

  /**
   * @param {string} command
   * @param {Record<string, unknown>} [params]
   * @returns {Promise<any>}
   */
  async _call(command, params = {}) {
    const hass = this.hass;
    if (!hass || typeof hass.callWS !== "function") {
      throw describeVideoloftError(
        { message: "Home Assistant is not connected." },
        "Home Assistant is not connected.",
      );
    }
    const payload = { type: command, ...params };
    if (this.activeEntryId) payload.entry_id = this.activeEntryId;
    try {
      return await hass.callWS(payload);
    } catch (error) {
      throw describeVideoloftError(error, "The Videoloft request failed.");
    }
  }

  /** @returns {Promise<object>} */
  async getState() {
    return this._call(COMMANDS.getState);
  }

  /** @returns {Promise<object>} */
  async refresh() {
    return this._call(COMMANDS.refresh);
  }

  /**
   * @param {object} params
   * @returns {Promise<{url: string, expires_at: number, kind: string}>}
   */
  async mediaToken(params = {}) {
    return this._call(COMMANDS.mediaToken, { ...params });
  }

  /**
   * @param {string} cameraUidd
   * @param {string} viewerId
   * @param {"webrtc" | "hls"} [prefer]
   * @returns {Promise<object>}
   */
  async liveStart(cameraUidd, viewerId, prefer, quality) {
    const params = { camera_uidd: cameraUidd, viewer_id: viewerId };
    if (prefer === "webrtc" || prefer === "hls") params.prefer = prefer;
    if (quality === "hd" || quality === "sd") params.quality = quality;
    return this._call(COMMANDS.liveStart, params);
  }

  /**
   * @param {string} cameraUidd
   * @param {string} viewerId
   * @returns {Promise<{ok: boolean, state?: string, lease_expires_in?: number}>}
   */
  async liveHeartbeat(cameraUidd, viewerId) {
    return this._call(COMMANDS.liveHeartbeat, {
      camera_uidd: cameraUidd,
      viewer_id: viewerId,
    });
  }

  /**
   * @param {string} cameraUidd
   * @param {string} viewerId
   * @returns {Promise<{ok: boolean}>}
   */
  async liveStop(cameraUidd, viewerId) {
    return this._call(COMMANDS.liveStop, {
      camera_uidd: cameraUidd,
      viewer_id: viewerId,
    });
  }

  /**
   * @param {object} params
   * @returns {Promise<object>}
   */
  async getEvents(params = {}) {
    return this._call(COMMANDS.getEvents, { ...params });
  }

  /**
   * @param {object} params
   * @returns {Promise<object>}
   */
  async getEventDetail(params = {}) {
    return this._call(COMMANDS.getEventDetail, { ...params });
  }

  /** @returns {Promise<object>} */
  async getDashboard() {
    return this._call(COMMANDS.getDashboard);
  }

  /** @returns {Promise<object>} */
  async listTriggers() {
    return this._call(COMMANDS.listTriggers);
  }

  /**
   * @param {object} trigger
   * @returns {Promise<object>}
   */
  async addTrigger(trigger = {}) {
    return this._call(COMMANDS.addTrigger, { ...trigger });
  }

  /**
   * @param {number} index
   * @returns {Promise<object>}
   */
  async deleteTrigger(index) {
    return this._call(COMMANDS.deleteTrigger, { index });
  }

  /**
   * @param {number} index
   * @param {boolean} enabled
   * @returns {Promise<object>}
   */
  async setTriggerEnabled(index, enabled) {
    return this._call(COMMANDS.setTriggerEnabled, { index, enabled: Boolean(enabled) });
  }
}

export { COMMANDS as VIDEOLOFT_COMMANDS };
