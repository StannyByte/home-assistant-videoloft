/**
 * Videoloft Settings view for the Home Assistant custom panel.
 *
 * Self-contained ES module exporting `createSettingsView(client, ctx)`.
 * View interface:
 *   {element, activate(), deactivate(), setSelection(uidds|null), refresh(), destroy()}
 *
 * Surfaces only real integration data:
 *  - Integration status and uptime from `get_state` + `get_dashboard`
 *  - Read-only camera details from cached state and dashboard data
 *  - LPR trigger management (legacy compatibility) via the authenticated client
 *  - Event entity / event bus reference and copyable automation examples
 *
 * There are no unverified edit controls: camera changes stay in the Videoloft
 * app. Trigger form data and licence plates are never logged.
 */

const STYLE_ID = "vl-settings-styles";
const SETTINGS_URL = "/config/integrations/integration/videoloft";
const VIDEOLOFT_APP_URL = "https://app.videoloft.com/";
const SUCCESS_MESSAGE_MS = 6000;
const COPY_FEEDBACK_MS = 3500;

const ICONS = {
  sidebar: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="2"/><path d="M9 4v16"/></svg>',
  refresh:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 0 0-14.6-4.4L4 8"/><path d="M4 4v4h4"/><path d="M4 13a8 8 0 0 0 14.6 4.4L20 16"/><path d="M20 20v-4h-4"/></svg>',
  settings:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3.2"/><path d="M19.4 13.5a7.6 7.6 0 0 0 0-3l1.8-1.3-2-3.4-2.1.9a7.8 7.8 0 0 0-2.6-1.5L14.2 3h-4l-.3 2.2a7.8 7.8 0 0 0-2.6 1.5L5.2 5.8 3.2 9.2l1.8 1.3a7.6 7.6 0 0 0 0 3l-1.8 1.3 2 3.4 2.1-.9a7.8 7.8 0 0 0 2.6 1.5l.3 2.2h4l.3-2.2a7.8 7.8 0 0 0 2.6-1.5l2.1.9 2-3.4-1.8-1.3Z"/></svg>',
  camera:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="6" width="13" height="12" rx="2"/><path d="m16 10 5-3v10l-5-3"/></svg>',
  lpr:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="7" width="17" height="10" rx="2"/><path d="M7 11h4M7 14h10"/></svg>',
  events:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8.5 7h11M8.5 12h11M8.5 17h11"/><circle cx="4.5" cy="7" r="1" fill="currentColor" stroke="none"/><circle cx="4.5" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="4.5" cy="17" r="1" fill="currentColor" stroke="none"/></svg>',
  info:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 11v5"/><circle cx="12" cy="8" r="0.8" fill="currentColor" stroke="none"/></svg>',
  help:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M9.6 9.2a2.5 2.5 0 1 1 3.7 2.1c-.8.5-1.3 1-1.3 1.9"/><circle cx="12" cy="16.6" r="0.8" fill="currentColor" stroke="none"/></svg>',
  alert:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4 3 20h18L12 4Z"/><path d="M12 10v4.5"/><circle cx="12" cy="17" r="0.7" fill="currentColor" stroke="none"/></svg>',
  trash:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 7h15"/><path d="M9.5 7V4.5h5V7"/><path d="M6.5 7l1 12.5h9L17.5 7"/><path d="M10 11v5M14 11v5"/></svg>',
  plus:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
  copy:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 8.5V6.5a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2"/></svg>',
  check:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>',
  close:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  search:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.2 4.2"/></svg>',
  chevron:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9.5 6 6 6-6 6"/></svg>',
  back:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12H5"/><path d="m11 6-6 6 6 6"/></svg>',
  open:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 5h5v5"/><path d="M19 5 10 14"/><path d="M12 7H7a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2v-5"/></svg>',
  palette:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a9 9 0 1 0 0 18c1.2 0 2-.8 2-1.8 0-.6-.2-1-.5-1.4-.3-.4-.5-.8-.5-1.3 0-1 .8-1.8 1.8-1.8H17a4 4 0 0 0 4-4c0-4.4-4-7.7-9-7.7Z"/><circle cx="7.5" cy="10.5" r="1" fill="currentColor" stroke="none"/><circle cx="10" cy="7" r="1" fill="currentColor" stroke="none"/><circle cx="14" cy="7" r="1" fill="currentColor" stroke="none"/><circle cx="16.5" cy="10.5" r="1" fill="currentColor" stroke="none"/></svg>',
};

const LPR_SENSOR_YAML = `alias: Videoloft LPR matched vehicle
trigger:
  - platform: state
    entity_id: sensor.videoloft_lpr_matched_event
condition:
  - condition: template
    value_template: >-
      {{ (trigger.to_state.attributes.license_plate | default('')) == 'test-123' }}
action:
  - service: notify.notify
    data:
      message: >-
        {{ trigger.to_state.attributes.make | default('') }}
        {{ trigger.to_state.attributes.model | default('') }}
        ({{ trigger.to_state.attributes.color | default('') }})
        matched {{ trigger.to_state.attributes.license_plate | default('unknown plate') }}`;

const EVENT_BUS_YAML = `alias: Videoloft event - person at front door
trigger:
  - platform: event
    event_type: videoloft_event
condition:
  - condition: template
    value_template: >-
      {{ 'person' in (trigger.event.data.labels | default([]))
         and trigger.event.data.camera_name == 'Front door' }}
action:
  - service: notify.notify
    data:
      message: >-
        {{ trigger.event.data.camera_name }} detected
        {{ (trigger.event.data.labels | default([])) | join(', ') }}`;

const EVENT_TYPES = ["motion", "person", "vehicle", "animal", "lpr", "package", "unknown"];

const NAV_GROUPS = [
  {
    id: "videoloft",
    label: "Account & cameras",
    items: [
      {
        id: "integration",
        label: "Integration",
        icon: "settings",
        keywords:
          "integration status connected entry uptime home assistant settings account websocket capabilities",
      },
      {
        id: "cameras",
        label: "Cameras",
        icon: "camera",
        keywords:
          "cameras camera list details model resolution firmware capabilities tags device read-only",
      },
    ],
  },
  {
    id: "home-assistant",
    label: "Triggers & automations",
    items: [
      {
        id: "lpr",
        label: "LPR triggers",
        icon: "lpr",
        keywords:
          "lpr licence license plate trigger triggers vehicle notifications webhooks legacy automation",
      },
      {
        id: "events",
        label: "Automations",
        icon: "events",
        keywords:
          "events event entity bus videoloft_event automation trigger sensor attributes yaml",
      },
    ],
  },
];

const SECTION_TITLES = {
  integration: "Integration",
  cameras: "Cameras",
  lpr: "LPR triggers",
  events: "Automations",
};

const SETTINGS_CSS = `
.vl-settings {
  --s-bg: var(--vl-bg, var(--primary-background-color, #f4f4f4));
  --s-surface: var(--vl-surface, var(--card-background-color, var(--ha-card-background, #ffffff)));
  --s-text: var(--vl-text, var(--primary-text-color, #212121));
  --s-text-2: var(--vl-text-2, var(--secondary-text-color, #5c5c5c));
  --s-text-3: var(--vl-text-3, var(--disabled-text-color, #8a8a8a));
  --s-line: var(--vl-line, var(--divider-color, color-mix(in oklab, var(--s-text) 10%, transparent)));
  --s-line-soft: var(--vl-line-soft, color-mix(in oklab, var(--s-text) 5%, transparent));
  --s-line-strong: var(--vl-line-strong, var(--ha-card-border-color, color-mix(in oklab, var(--s-text) 18%, transparent)));
  --s-surface-2: var(--vl-surface-2, color-mix(in oklab, var(--s-surface) 96.5%, var(--s-text)));
  --s-surface-3: var(--vl-surface-3, color-mix(in oklab, var(--s-surface) 91%, var(--s-text)));
  --s-input: var(--vl-input, color-mix(in oklab, var(--s-bg) 97.5%, var(--s-text)));
  --s-accent: var(--vl-accent, var(--primary-color, var(--accent-color, #03a9f4)));
  --s-on-accent: var(--vl-on-accent, var(--text-primary-color, #ffffff));
  --s-success: var(--vl-success, var(--success-color, #2e7d32));
  --s-warning: var(--vl-warning, var(--warning-color, #ea8600));
  --s-error: var(--vl-error, var(--error-color, #c62828));
  --s-success-surface: color-mix(in oklab, var(--s-success) 14%, transparent);
  --s-warning-surface: color-mix(in oklab, var(--s-warning) 14%, transparent);
  --s-error-surface: color-mix(in oklab, var(--s-error) 14%, transparent);
  --s-hover: var(--vl-hover, color-mix(in oklab, var(--s-text) 5%, transparent));
  --s-press: var(--vl-press, color-mix(in oklab, var(--s-text) 9%, transparent));
  --s-select: var(--vl-select, color-mix(in oklab, var(--s-text) 8%, transparent));
  --s-float: var(--ha-dialog-surface-background-color, color-mix(in oklab, var(--s-bg) 94%, var(--s-text)));
  --s-scrim: var(--dialog-backdrop-color, rgb(0 0 0 / 62%));
  --s-shadow-float: var(--vl-shadow-float, 0 14px 32px -18px rgb(0 0 0 / 75%), 0 2px 10px -4px rgb(0 0 0 / 35%), 0 0 0 1px var(--s-line));
  --s-font: var(--vl-font, var(--ha-font-family-body, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif));
  --s-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  --s-ease: cubic-bezier(0.32, 0.72, 0, 1);
  --s-dur-fast: 120ms;
  --s-dur: 170ms;
  --s-r-control: var(--vl-radius-s, 8px);
  --s-r-card: var(--vl-radius-l, 12px);
  --s-r-sheet: var(--vl-radius-sheet, 18px);
  --s-r-pill: var(--vl-radius-pill, 999px);
  --s-gutter: 12px;

  display: block;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  box-sizing: border-box;
  color: var(--s-text);
  font-family: var(--s-font);
  font-size: 13px;
  font-weight: 450;
  line-height: 1.45;
  -webkit-font-smoothing: antialiased;
}
.vl-settings *,
.vl-settings *::before,
.vl-settings *::after { box-sizing: border-box; }
.vl-settings [hidden] { display: none !important; }
.vl-settings :is(h1, h2, h3, h4, p, dl, dd, dt, ul) { margin: 0; padding: 0; }
.vl-settings .vl-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  width: 18px;
  height: 18px;
}
.vl-settings .vl-icon svg {
  display: block;
  width: 100%;
  height: 100%;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.7;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.vl-settings button,
.vl-settings input,
.vl-settings select,
.vl-settings a { font: inherit; color: inherit; }
.vl-settings button { -webkit-tap-highlight-color: transparent; }
.vl-settings button:focus-visible,
.vl-settings a:focus-visible,
.vl-settings input:focus-visible,
.vl-settings select:focus-visible,
.vl-settings pre:focus-visible {
  outline: 2px solid var(--s-accent);
  outline-offset: 2px;
}
.vl-settings .vl-set-entry-select {
  min-height: 36px;
  padding: 0 10px;
  border: 1px solid var(--s-line-strong, var(--s-line));
  border-radius: var(--s-r-control, 8px);
  background: var(--s-input, var(--s-surface-2));
  color: var(--s-text);
  font: inherit;
  font-size: 13px;
}
.vl-settings .vl-visually-hidden {
  position: absolute !important;
  width: 1px; height: 1px;
  margin: -1px; padding: 0;
  overflow: hidden; clip-path: inset(50%);
  white-space: nowrap; border: 0;
}

/* Shell ------------------------------------------------------------------- */
.vl-settings .vl-set-shell {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-content: start;
  width: 100%;
  max-width: 720px;
  margin: 0 auto;
  padding: 12px var(--s-gutter) 24px;
  min-width: 0;
}
.vl-settings[data-mode="error"] .vl-set-shell {
  display: block;
  max-width: 720px;
  padding-top: 24px;
}

/* Navigation -------------------------------------------------------------- */
.vl-settings .vl-set-nav {
  display: grid;
  align-content: start;
  gap: 12px;
  min-width: 0;
  margin-bottom: 16px;
}
.vl-settings .vl-set-nav-head { display: flex; align-items: center; justify-content: space-between; min-width: 0; }
.vl-settings .vl-set-nav-title {
  margin: 0 2px;
  color: var(--s-text);
  font-size: 17px;
  font-weight: 620;
  letter-spacing: -0.01em;
  line-height: 1.3;
}
.vl-settings .vl-set-search {
  position: relative;
  display: flex;
  align-items: center;
  min-width: 0;
  height: 44px;
  border-radius: var(--s-r-control);
  background: var(--s-input);
  box-shadow: inset 0 0 0 1px var(--s-line);
  color: var(--s-text-2);
  transition: box-shadow var(--s-dur-fast) var(--s-ease);
}
.vl-settings .vl-set-search:focus-within {
  box-shadow: inset 0 0 0 1px var(--s-accent);
}
.vl-settings .vl-set-search > .vl-icon {
  position: absolute;
  left: 11px;
  width: 16px;
  height: 16px;
  pointer-events: none;
  color: var(--s-text-3);
}
.vl-settings .vl-set-search input {
  width: 100%;
  min-width: 0;
  height: 100%;
  padding: 0 40px 0 34px;
  border: 0;
  border-radius: inherit;
  background: transparent;
  color: var(--s-text);
  font-size: 16px;
  outline: none;
}
.vl-settings .vl-set-search input::placeholder { color: var(--s-text-3); opacity: 1; }
.vl-settings .vl-set-search input::-webkit-search-cancel-button { display: none; }
.vl-settings .vl-set-search-clear {
  position: absolute;
  right: 2px;
  display: inline-grid;
  place-items: center;
  width: 44px;
  height: 44px;
  padding: 0;
  border: 0;
  border-radius: var(--s-r-control);
  background: transparent;
  color: var(--s-text-2);
  cursor: pointer;
}
.vl-settings .vl-set-search-clear .vl-icon { width: 14px; height: 14px; }
.vl-settings .vl-set-search-clear:hover { background: var(--s-hover); color: var(--s-text); }
.vl-settings .vl-set-search-count {
  margin: -4px 2px 0;
  color: var(--s-text-2);
  font-size: 12px;
}
.vl-settings .vl-set-nav-group {
  display: grid;
  gap: 2px;
  min-width: 0;
}
.vl-settings .vl-set-nav-heading {
  margin: 0 0 4px 10px;
  color: var(--s-text-3);
  font-size: 12px;
  font-weight: 550;
  line-height: 1.3;
}
.vl-settings .vl-set-nav-item {
  position: relative;
  display: grid;
  grid-template-columns: 20px minmax(0, 1fr) auto 14px;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 44px;
  padding: 6px 10px;
  border: 0;
  border-radius: var(--s-r-control);
  background: var(--s-surface);
  color: var(--s-text);
  text-align: left;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
  transition: background-color var(--s-dur-fast) var(--s-ease), color var(--s-dur-fast) var(--s-ease);
}
.vl-settings .vl-set-nav-item:hover { background: color-mix(in oklab, var(--s-surface) 94%, var(--s-text)); }
.vl-settings .vl-set-nav-item:active { background: color-mix(in oklab, var(--s-surface) 90%, var(--s-text)); }
.vl-settings .vl-set-nav-icon { width: 20px; height: 20px; color: var(--s-text-2); }
.vl-settings .vl-set-nav-copy {
  display: grid;
  gap: 2px;
  min-width: 0;
}
.vl-settings .vl-set-nav-copy strong {
  overflow: hidden;
  color: inherit;
  font-size: 13px;
  font-weight: 550;
  line-height: 1.3;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.vl-settings .vl-set-nav-copy small {
  overflow: hidden;
  color: var(--s-text-2);
  font-size: 12px;
  line-height: 1.35;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.vl-settings .vl-set-nav-value {
  max-width: 88px;
  overflow: hidden;
  color: var(--s-text-2);
  font-size: 12px;
  text-align: right;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.vl-settings .vl-set-nav-chevron {
  display: inline-flex;
  width: 14px;
  height: 14px;
  color: var(--s-text-3);
}
.vl-settings .vl-set-nav-chevron .vl-icon { width: 14px; height: 14px; }
.vl-settings .vl-set-nav-item[aria-current="page"] {
  background: var(--s-select);
  color: var(--s-text);
}
.vl-settings .vl-set-nav-item[aria-current="page"] .vl-set-nav-icon { color: currentColor; }
.vl-settings .vl-set-nav-item[aria-current="page"] .vl-set-nav-chevron { visibility: hidden; }
.vl-settings .vl-set-nav-item[aria-current="page"]::after {
  content: "";
  position: absolute;
  top: 50%;
  right: 12px;
  width: 14px;
  height: 14px;
  background: currentColor;
  mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath d='M3.2 8.6l3.1 3.1 6.5-7.4' fill='none' stroke='%23000' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E") center / contain no-repeat;
  transform: translateY(-50%);
  pointer-events: none;
}
.vl-settings .vl-set-nav-empty {
  display: grid;
  gap: 10px;
  justify-items: start;
  padding: 12px 2px;
  color: var(--s-text-2);
  font-size: 13px;
}
.vl-settings .vl-set-nav-empty p { margin: 0; }

/* Pane -------------------------------------------------------------------- */
.vl-settings .vl-set-pane {
  display: grid;
  align-content: start;
  gap: 12px;
  min-width: 0;
}
.vl-settings .vl-set-pane-head {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  min-height: 36px;
}
.vl-settings .vl-set-back {
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 44px;
  height: 44px;
  min-height: 44px;
  margin: 0 -6px 0 -8px;
  padding: 0;
  border: 0;
  border-radius: var(--s-r-control);
  background: transparent;
  color: var(--s-text);
  cursor: pointer;
}
.vl-settings .vl-set-back:hover { background: var(--s-hover); }
.vl-settings .vl-set-back .vl-icon { width: 18px; height: 18px; }
.vl-settings .vl-set-pane-title {
  flex: 1 1 auto;
  min-width: 0;
  color: var(--s-text);
  font-size: 20px;
  font-weight: 620;
  letter-spacing: -0.02em;
  line-height: 1.25;
  overflow-wrap: anywhere;
}
.vl-settings .vl-set-pane-title:focus,
.vl-settings .vl-set-pane-title:focus-visible { outline: none; }
.vl-settings .vl-set-pane-value {
  flex: none;
  max-width: 45%;
  overflow: hidden;
  color: var(--s-text-3);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.vl-settings .vl-set-pane-body {
  display: grid;
  align-content: start;
  gap: 14px;
  min-width: 0;
}

/* Buttons ----------------------------------------------------------------- */
.vl-settings .vl-set-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 36px;
  padding: 0 14px;
  border: 0;
  border-radius: var(--s-r-control);
  background: var(--s-surface-2);
  box-shadow: 0 0 0 1px var(--s-line-strong), inset 0 1px rgb(255 255 255 / 6%);
  color: var(--s-text);
  font-size: 13px;
  font-weight: 550;
  line-height: 1.2;
  text-decoration: none;
  white-space: nowrap;
  cursor: pointer;
  transition:
    background-color var(--s-dur-fast) var(--s-ease),
    color var(--s-dur-fast) var(--s-ease),
    scale var(--s-dur-fast) var(--s-ease);
}
.vl-settings .vl-set-btn .vl-icon { width: 14px; height: 14px; }
@media (hover: hover) and (pointer: fine) {
  .vl-settings .vl-set-btn:hover:not(:disabled) { background: var(--s-surface-3); }
}
.vl-settings .vl-set-btn:active:not(:disabled) { scale: 0.97; }
.vl-settings .vl-set-btn:disabled { opacity: 0.5; cursor: default; }
.vl-settings .vl-set-btn--primary {
  background: var(--s-accent);
  box-shadow: none;
  color: var(--s-on-accent);
}
@media (hover: hover) and (pointer: fine) {
  .vl-settings .vl-set-btn--primary:hover:not(:disabled) {
    background: color-mix(in oklab, var(--s-accent) 88%, var(--s-text));
  }
}
.vl-settings .vl-set-btn--ghost {
  padding: 0 10px;
  background: transparent;
  box-shadow: none;
  color: var(--s-text-2);
}
@media (hover: hover) and (pointer: fine) {
  .vl-settings .vl-set-btn--ghost:hover:not(:disabled) { background: var(--s-hover); color: var(--s-text); }
}
.vl-settings .vl-set-btn--danger {
  background: var(--s-bg);
  box-shadow: inset 0 0 0 1px var(--s-error);
  color: var(--s-text);
}
@media (hover: hover) and (pointer: fine) {
  .vl-settings .vl-set-btn--danger:hover:not(:disabled) {
    background: color-mix(in oklab, var(--s-error) 12%, var(--s-bg));
  }
}
.vl-settings .vl-set-btn--small { min-height: 32px; padding: 0 10px; font-size: 12px; }
.vl-settings .vl-set-iconbtn {
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 34px;
  height: 34px;
  min-height: 34px;
  padding: 0;
  border: 0;
  border-radius: var(--s-r-control);
  background: transparent;
  color: var(--s-text-2);
  cursor: pointer;
  transition:
    background-color var(--s-dur-fast) var(--s-ease),
    color var(--s-dur-fast) var(--s-ease),
    scale var(--s-dur-fast) var(--s-ease);
}
.vl-settings .vl-set-iconbtn .vl-icon { width: 18px; height: 18px; }
.vl-settings .vl-set-iconbtn .vl-icon svg { stroke-width: 1.6; }
@media (hover: hover) and (pointer: fine) {
  .vl-settings .vl-set-iconbtn:hover:not(:disabled) { background: var(--s-hover); color: var(--s-text); }
}
.vl-settings .vl-set-iconbtn:active:not(:disabled) { background: var(--s-press); scale: 0.97; }
.vl-settings .vl-set-iconbtn:disabled { opacity: 0.4; cursor: default; }
.vl-settings .vl-set-iconbtn--danger:hover:not(:disabled) {
  color: var(--s-error);
  background: color-mix(in oklab, var(--s-error) 12%, transparent);
}
.vl-settings .vl-set-iconbtn[aria-busy="true"] .vl-icon { animation: vl-set-spin 0.9s linear infinite; }

/* Sections and cards ------------------------------------------------------ */
.vl-settings .vl-set-section {
  display: grid;
  align-content: start;
  gap: 8px;
  min-width: 0;
}
.vl-settings .vl-set-section-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  min-height: 20px;
  min-width: 0;
  padding: 0 2px;
}
.vl-settings .vl-set-section-title {
  margin: 0;
  color: var(--s-text);
  font-size: 13px;
  font-weight: 620;
  line-height: 1.4;
}
.vl-settings .vl-set-section-aside {
  color: var(--s-text-3);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.vl-settings .vl-set-hint {
  margin: 0;
  padding: 0 2px;
  color: var(--s-text-2);
  font-size: 12px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.vl-settings .vl-set-hint a {
  color: var(--s-accent);
  font-weight: 500;
  text-decoration: none;
}
.vl-settings .vl-set-hint a:hover { text-decoration: underline; }
.vl-settings .vl-set-card {
  min-width: 0;
  overflow: hidden;
  border-radius: var(--s-r-card);
  background: var(--s-surface);
  box-shadow: 0 0 0 1px var(--s-line);
}
.vl-settings .vl-set-card--body {
  display: grid;
  gap: 12px;
  padding: 14px;
}
.vl-settings .vl-set-note {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin: 0;
  padding: 0 2px;
  color: var(--s-text-2);
  font-size: 12px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.vl-settings .vl-set-note .vl-icon { width: 15px; height: 15px; margin-top: 1px; color: var(--s-text-3); }
.vl-settings .vl-set-note--card {
  padding: 10px 12px;
  border-radius: var(--s-r-control);
  background: var(--s-surface-2);
  box-shadow: none;
}
.vl-settings .vl-set-note strong { color: var(--s-text); font-weight: 600; }
.vl-settings .vl-set-inline-link {
  color: var(--s-accent);
  font-weight: 500;
  text-decoration: none;
}
.vl-settings .vl-set-inline-link:hover { text-decoration: underline; }

/* Status card ------------------------------------------------------------- */
.vl-settings .vl-set-status-card {
  display: grid;
  min-width: 0;
  overflow: hidden;
  border-radius: var(--s-r-control);
  background: var(--s-surface);
  box-shadow: 0 0 0 1px var(--s-line);
}
.vl-settings .vl-set-status-head {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 14px;
}
.vl-settings .vl-set-dot {
  flex: none;
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--s-text-3);
}
.vl-settings .vl-set-dot[data-tone="ok"] {
  background: var(--s-success);
  box-shadow: 0 0 0 4px var(--s-success-surface);
}
.vl-settings .vl-set-dot[data-tone="warn"] {
  background: var(--s-warning);
  box-shadow: 0 0 0 4px var(--s-warning-surface);
}
.vl-settings .vl-set-dot[data-tone="bad"] {
  background: var(--s-error);
  box-shadow: 0 0 0 4px var(--s-error-surface);
}
.vl-settings .vl-set-status-copy { display: grid; gap: 2px; min-width: 0; }
.vl-settings .vl-set-status-title {
  margin: 0;
  color: var(--s-text);
  font-size: 16px;
  font-weight: 620;
  letter-spacing: -0.01em;
  line-height: 1.3;
}
.vl-settings .vl-set-status-sub {
  margin: 0;
  color: var(--s-text-2);
  font-size: 12px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.vl-settings .vl-set-facts {
  display: grid;
  margin: 0;
  padding: 0;
  border-top: 1px solid var(--s-line-soft);
}
.vl-settings .vl-set-fact {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 16px;
  min-width: 0;
  padding: 10px 14px;
  border-top: 1px solid var(--s-line-soft);
}
.vl-settings .vl-set-fact:first-child { border-top: 0; }
.vl-settings .vl-set-fact dt {
  flex: none;
  max-width: 48%;
  color: var(--s-text-2);
  font-size: 12px;
  line-height: 1.45;
}
.vl-settings .vl-set-fact dd {
  display: grid;
  gap: 2px;
  justify-items: end;
  min-width: 0;
  margin: 0;
  color: var(--s-text);
  font-size: 13px;
  font-weight: 500;
  line-height: 1.45;
  text-align: right;
  overflow-wrap: anywhere;
}
.vl-settings .vl-set-fact dd[data-quiet="true"] { color: var(--s-text-3); font-weight: 450; }
.vl-settings .vl-set-fact-sub {
  color: var(--s-text-3);
  font-size: 12px;
  font-weight: 450;
  line-height: 1.4;
}
.vl-settings .vl-set-status-extra {
  display: grid;
  gap: 10px;
  padding: 12px 14px;
  border-top: 1px solid var(--s-line-soft);
}
.vl-settings .vl-set-status-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

/* Chips ------------------------------------------------------------------- */
.vl-settings .vl-set-chips {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  min-width: 0;
}
.vl-settings .vl-set-chip {
  display: inline-flex;
  align-items: center;
  max-width: 100%;
  min-height: 22px;
  padding: 1px 8px;
  border-radius: var(--s-r-pill);
  background: var(--s-surface-2);
  color: var(--s-text-2);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.vl-settings .vl-set-chip--tag {
  background: transparent;
  box-shadow: inset 0 0 0 1px var(--s-line);
}
.vl-settings .vl-set-code {
  display: inline-block;
  max-width: 100%;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--s-select);
  color: var(--s-text);
  font-family: var(--s-mono);
  font-size: 12px;
  line-height: 1.5;
  overflow-wrap: anywhere;
  white-space: normal;
}

/* Camera list ------------------------------------------------------------- */
.vl-settings .vl-set-list { display: flex; flex-direction: column; min-width: 0; }
.vl-settings .vl-set-camera-row {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto auto;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 60px;
  padding: 10px 12px 10px 14px;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: var(--s-text);
  text-align: left;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
  transition: background-color var(--s-dur-fast) var(--s-ease);
}
.vl-settings .vl-set-camera-row + .vl-set-camera-row,
.vl-settings .vl-set-trigger-row + .vl-set-trigger-row { border-top: 1px solid var(--s-line-soft); }
@media (hover: hover) and (pointer: fine) {
  .vl-settings .vl-set-camera-row:hover { background: var(--s-hover); }
}
.vl-settings .vl-set-camera-row:active { background: var(--s-press); }
.vl-settings .vl-set-camera-copy {
  display: grid;
  gap: 2px;
  min-width: 0;
}
.vl-settings .vl-set-camera-name {
  overflow: hidden;
  color: var(--s-text);
  font-size: 13px;
  font-weight: 550;
  line-height: 1.35;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.vl-settings .vl-set-camera-meta {
  overflow: hidden;
  color: var(--s-text-2);
  font-size: 12px;
  line-height: 1.4;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.vl-settings .vl-set-camera-status {
  color: var(--s-text-2);
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
}
.vl-settings .vl-set-camera-status[data-status="online"] { color: var(--s-success); }
.vl-settings .vl-set-camera-status[data-status="offline"] { color: var(--s-error); }
.vl-settings .vl-set-camera-status[data-status="unknown"] { color: var(--s-text-3); }
.vl-settings .vl-set-camera-chevron {
  display: inline-flex;
  width: 14px;
  height: 14px;
  color: var(--s-text-3);
}
.vl-settings .vl-set-camera-chevron .vl-icon { width: 14px; height: 14px; }

/* LPR triggers ------------------------------------------------------------ */
.vl-settings .vl-set-trigger-row {
  position: relative;
  display: grid;
  grid-template-columns: 20px minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
  min-height: 60px;
  min-width: 0;
  padding: 10px 8px 10px 14px;
}
.vl-settings .vl-set-trigger-icon { display: inline-grid; place-items: center; color: var(--s-text-2); }
.vl-settings .vl-set-trigger-icon .vl-icon { width: 20px; height: 20px; }
.vl-settings .vl-set-trigger-copy { display: grid; gap: 2px; min-width: 0; }
.vl-settings .vl-set-trigger-name {
  margin: 0;
  color: var(--s-text);
  font-size: 13px;
  font-weight: 550;
  line-height: 1.35;
  overflow-wrap: anywhere;
}
.vl-settings .vl-set-trigger-fields {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 3px 8px;
  min-width: 0;
  color: var(--s-text-2);
  font-size: 12px;
  line-height: 1.45;
}
.vl-settings .vl-set-trigger-field { min-width: 0; overflow-wrap: anywhere; }
.vl-settings .vl-set-trigger-plate {
  display: inline-flex;
  align-items: center;
  padding: 0 5px;
  border-radius: 4px;
  background: var(--s-select);
  color: var(--s-text);
  font-family: var(--s-mono);
  font-size: 12px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.vl-settings .vl-set-trigger-controls {
  display: flex;
  align-items: center;
  gap: 2px;
  justify-self: end;
}
.vl-settings .vl-set-trigger-status { padding: 0 6px; color: var(--s-text-2); font-size: 12px; }
.vl-settings .vl-set-switch {
  display: inline-grid;
  place-items: center;
  width: 44px;
  height: 44px;
  flex: none;
  padding: 0;
  border: 0;
  border-radius: var(--s-r-control);
  background: transparent;
  cursor: pointer;
}
.vl-settings .vl-set-switch:disabled { opacity: 0.5; cursor: default; }
.vl-settings .vl-set-switch-track {
  position: relative;
  display: block;
  width: 40px;
  height: 24px;
  border-radius: 999px;
  background: var(--s-surface-3);
  box-shadow: inset 0 0 0 1px var(--s-line-strong);
  transition: background-color var(--s-dur-fast) var(--s-ease), box-shadow var(--s-dur-fast) var(--s-ease);
}
.vl-settings .vl-set-switch-track::after {
  content: "";
  position: absolute;
  top: 3px;
  left: 3px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: var(--s-text-2);
  transition: transform var(--s-dur-fast) var(--s-ease), background-color var(--s-dur-fast) var(--s-ease);
}
.vl-settings .vl-set-switch[aria-checked="true"] .vl-set-switch-track {
  background: var(--s-accent);
  box-shadow: none;
}
.vl-settings .vl-set-switch[aria-checked="true"] .vl-set-switch-track::after {
  transform: translateX(16px);
  background: var(--s-bg);
}
.vl-settings .vl-set-switch[aria-busy="true"] .vl-set-switch-track { opacity: 0.65; }

.vl-settings .vl-set-banner {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin: 0;
  padding: 10px 12px;
  border-radius: var(--s-r-control);
  background: color-mix(in oklab, var(--s-error) 9%, var(--s-surface));
  box-shadow: 0 0 0 1px color-mix(in oklab, var(--s-error) 35%, var(--s-line));
  color: var(--s-text);
  font-size: 12px;
  line-height: 1.45;
}
.vl-settings .vl-set-banner .vl-icon { width: 16px; height: 16px; margin-top: 1px; color: var(--s-error); }
.vl-settings .vl-set-banner-text { flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; }
.vl-settings .vl-set-banner .vl-set-btn { flex: none; }

.vl-settings .vl-set-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 28px 16px;
  color: var(--s-text-2);
  font-size: 13px;
  line-height: 1.5;
  text-align: center;
}
.vl-settings .vl-set-empty .vl-icon { width: 24px; height: 24px; opacity: 0.7; }
.vl-settings .vl-set-empty p { margin: 0; max-width: 34rem; }

.vl-settings .vl-set-error-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  min-height: 200px;
  padding: 28px 16px;
  color: var(--s-text-2);
  font-size: 13px;
  line-height: 1.5;
  text-align: center;
}
.vl-settings .vl-set-error-state .vl-icon { width: 24px; height: 24px; color: var(--s-error); }
.vl-settings .vl-set-error-title {
  margin: 0;
  color: var(--s-text);
  font-size: 15px;
  font-weight: 620;
  line-height: 1.4;
}
.vl-settings .vl-set-error-detail {
  margin: 0;
  max-width: 34rem;
  color: var(--s-text-2);
  overflow-wrap: anywhere;
}

/* Loading skeleton -------------------------------------------------------- */
.vl-settings .vl-set-skeleton-pane {
  display: grid;
  gap: 14px;
  min-width: 0;
}
.vl-settings .vl-set-skeleton-pane .vl-visually-hidden { position: absolute; }
.vl-settings .vl-set-skeleton-block {
  border-radius: var(--s-r-card);
  background: var(--s-surface);
  box-shadow: 0 0 0 1px var(--s-line-soft);
  animation: vl-set-pulse 1.4s ease-in-out infinite alternate;
  overflow: hidden;
}
.vl-settings .vl-set-skeleton-line {
  display: block;
  height: 12px;
  width: 44%;
  max-width: 220px;
  border-radius: 4px;
  background: var(--s-surface-3);
}
.vl-settings .vl-set-skeleton-line--short { width: 28%; height: 10px; }
.vl-settings .vl-set-skeleton-head {
  display: grid;
  gap: 8px;
  padding: 4px 2px;
}
.vl-settings .vl-set-skeleton-card {
  display: grid;
  gap: 12px;
  padding: 14px;
}
.vl-settings .vl-set-skeleton-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 36px;
}
.vl-settings .vl-set-skeleton-row .vl-set-skeleton-line { width: 34%; }
.vl-settings .vl-set-skeleton-row .vl-set-skeleton-line + .vl-set-skeleton-line { width: 22%; }
.vl-settings .vl-set-skeleton-nav {
  display: grid;
  gap: 10px;
  align-content: start;
  min-width: 0;
}
.vl-settings .vl-set-skeleton-nav .vl-set-skeleton-block { padding: 12px; }

/* Trigger form ------------------------------------------------------------ */
.vl-settings .vl-set-form {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
  padding: 16px 14px;
}
.vl-settings .vl-set-form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  min-width: 0;
}
.vl-settings .vl-set-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  color: var(--s-text-2);
  font-size: 12px;
  line-height: 1.4;
}
.vl-settings .vl-set-field input,
.vl-settings .vl-set-field select {
  width: 100%;
  min-width: 0;
  min-height: 36px;
  padding: 0 10px;
  border: 1px solid var(--s-line-strong);
  border-radius: var(--s-r-control);
  background: var(--s-input);
  color: var(--s-text);
  font-size: 13px;
  transition: border-color var(--s-dur-fast) var(--s-ease);
}
.vl-settings .vl-set-field select {
  appearance: none;
  padding-right: 30px;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='%238a8f98' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m4 6 4 4 4-4'/%3E%3C/svg%3E");
  background-position: right 9px center;
  background-repeat: no-repeat;
  background-size: 14px;
  cursor: pointer;
}
.vl-settings .vl-set-field input:hover:not(:focus),
.vl-settings .vl-set-field select:hover:not(:focus) { border-color: color-mix(in oklab, var(--s-text) 24%, transparent); }
.vl-settings .vl-set-field input:focus-visible,
.vl-settings .vl-set-field select:focus-visible { border-color: var(--s-accent); outline-offset: 0; }
.vl-settings .vl-set-field input::placeholder { color: var(--s-text-3); opacity: 1; }
.vl-settings .vl-set-field input[aria-invalid="true"],
.vl-settings .vl-set-field select[aria-invalid="true"] { border-color: var(--s-error); }
.vl-settings .vl-set-form-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 12px;
  min-width: 0;
}
.vl-settings .vl-set-form-helper {
  flex: 1 1 200px;
  margin: 0;
  color: var(--s-text-2);
  font-size: 12px;
  line-height: 1.5;
}
.vl-settings .vl-set-form-message {
  margin: 0;
  font-size: 12px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.vl-settings .vl-set-form-error { color: var(--s-error); }
.vl-settings .vl-set-form-success { color: var(--s-success); }

/* Events reference and examples ------------------------------------------- */
.vl-settings .vl-set-fact dd .vl-set-chips { justify-content: flex-end; }
.vl-settings .vl-set-examples { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.vl-settings .vl-set-example {
  min-width: 0;
  overflow: hidden;
  border-radius: var(--s-r-card);
  background: var(--s-surface);
  box-shadow: 0 0 0 1px var(--s-line);
}
.vl-settings .vl-set-example-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 10px 4px 14px;
}
.vl-settings .vl-set-example-title {
  margin: 0;
  color: var(--s-text);
  font-size: 13px;
  font-weight: 550;
  line-height: 1.35;
}
.vl-settings .vl-set-example-copywrap {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  min-width: 0;
}
.vl-settings .vl-set-copy-feedback { color: var(--s-text-2); font-size: 12px; }
.vl-settings .vl-set-example-desc {
  margin: 0;
  padding: 0 14px 12px;
  color: var(--s-text-2);
  font-size: 12px;
  line-height: 1.5;
}
.vl-settings .vl-set-codeblock {
  margin: 0;
  padding: 12px 14px;
  border-top: 1px solid var(--s-line-soft);
  background: var(--code-editor-background-color, var(--s-input));
  color: var(--s-text);
  font-family: var(--s-mono);
  font-size: 12px;
  line-height: 1.55;
  overflow-x: auto;
  max-width: 100%;
  tab-size: 2;
}
.vl-settings .vl-set-codeblock code {
  font: inherit;
  white-space: pre;
  color: inherit;
  background: transparent;
  padding: 0;
}

/* Full error state -------------------------------------------------------- */
.vl-settings .vl-set-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  min-height: 240px;
  padding: 32px 16px;
  color: var(--s-text-2);
  font-size: 13px;
  line-height: 1.5;
  text-align: center;
}
.vl-settings .vl-set-state .vl-icon { width: 26px; height: 26px; color: var(--s-error); }
.vl-settings .vl-set-state-title {
  margin: 0;
  color: var(--s-text);
  font-size: 16px;
  font-weight: 620;
  line-height: 1.35;
}
.vl-settings .vl-set-state-text {
  margin: 0;
  max-width: 40ch;
  color: var(--s-text-2);
  font-size: 13px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.vl-settings .vl-set-state .vl-set-btn { margin-top: 4px; }

/* Dialogs and mobile bottom sheets ---------------------------------------- */
.vl-settings .vl-set-dialog-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1300;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  overflow-y: auto;
  background: var(--s-scrim);
  animation: vl-set-fade-in var(--s-dur-fast) var(--s-ease);
}
.vl-settings .vl-set-dialog {
  display: flex;
  flex-direction: column;
  width: min(440px, calc(100vw - 32px));
  max-height: min(680px, calc(100dvh - 48px));
  overflow: hidden;
  border: 0;
  border-radius: 18px;
  background: var(--s-float);
  color: var(--s-text);
  box-shadow: var(--s-shadow-float);
  animation: vl-set-dialog-in var(--s-dur) var(--s-ease);
}
.vl-settings .vl-set-dialog--camera { width: min(440px, calc(100vw - 32px)); }
.vl-settings .vl-set-dialog-handle { display: none; }
.vl-settings .vl-set-dialog-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 8px 8px 16px;
  min-width: 0;
}
.vl-settings .vl-set-dialog-head h3 {
  margin: 0;
  min-width: 0;
  font-size: 15px;
  font-weight: 620;
  line-height: 1.3;
  overflow-wrap: anywhere;
}
.vl-settings .vl-set-dialog-head .vl-set-iconbtn {
  width: 44px;
  height: 44px;
  min-height: 44px;
}
.vl-settings .vl-set-dialog-body {
  display: grid;
  gap: 12px;
  align-content: start;
  min-height: 0;
  padding: 8px 16px 16px;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.vl-settings .vl-set-dialog-body p { margin: 0; color: var(--s-text-2); font-size: 13px; line-height: 1.5; overflow-wrap: anywhere; }
.vl-settings .vl-set-dialog-status {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
  color: var(--s-text-2);
  font-size: 12px;
}
.vl-settings .vl-set-dialog-status strong {
  color: var(--s-text);
  font-size: 13px;
  font-weight: 550;
}
.vl-settings .vl-set-dialog .vl-set-facts {
  border: 1px solid var(--s-line-soft);
  border-radius: var(--s-r-card);
  background: var(--s-surface);
}
.vl-settings .vl-set-dialog .vl-set-fact { padding: 8px 12px; }
.vl-settings .vl-set-dialog-error {
  color: var(--s-error);
  font-size: 12px !important;
  line-height: 1.45;
}
.vl-settings .vl-set-dialog-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 16px;
  padding-bottom: max(12px, env(safe-area-inset-bottom, 0px));
  border-top: 1px solid var(--s-line);
}
.vl-settings .vl-set-dialog-actions .vl-set-btn { min-height: 44px; }

@media (min-width: 960px) {
  .vl-settings { --s-gutter: clamp(20px, 2.5vw, 36px); }
  .vl-settings .vl-set-shell {
    grid-template-columns: 224px minmax(0, 1fr);
    max-width: 1720px;
    column-gap: clamp(24px, 3vw, 40px);
    align-items: start;
    padding: 24px var(--s-gutter) 40px;
  }
  .vl-settings[data-mode="error"] .vl-set-shell {
    display: block;
    max-width: 720px;
    padding: 24px var(--s-gutter) 40px;
  }
  .vl-settings .vl-set-nav {
    position: sticky;
    top: 24px;
    gap: 20px;
    margin: -2px 0 0;
    max-height: calc(100dvh - 50px - 48px);
    overflow-y: auto;
    scrollbar-width: thin;
    padding: 2px 3px 8px;
    padding-inline-end: 12px;
    border-inline-end: 1px solid var(--s-line);
  }
  .vl-settings .vl-set-nav-title {
    display: block;
    margin: 0 8px -8px;
    font-size: 24px;
    line-height: 1.25;
  }
  .vl-settings .vl-set-search { height: 36px; margin: 0 2px; }
  .vl-settings .vl-set-search input { font-size: 13px; padding-left: 32px; }
  .vl-settings .vl-set-search-clear { width: 32px; height: 32px; }
  .vl-settings .vl-set-nav-group { gap: 2px; background: transparent; }
  .vl-settings .vl-set-nav-heading { margin: 0 0 4px 9px; color: var(--s-text-3); }
  .vl-settings .vl-set-nav-item,
  .vl-settings .vl-set-nav-item + .vl-set-nav-item {
    grid-template-columns: 16px minmax(0, 1fr);
    min-height: 36px;
    gap: 8px;
    padding: 0 8px;
    background: transparent;
    color: var(--s-text-2);
  }
  .vl-settings .vl-set-nav-item:hover { background: var(--s-hover); color: var(--s-text); }
  .vl-settings .vl-set-nav-item:active { background: var(--s-press); }
  .vl-settings .vl-set-nav-item[aria-current="page"] {
    background: var(--s-select);
    color: var(--s-text);
    padding-inline-end: 8px;
  }
  .vl-settings .vl-set-nav-icon { width: 16px; height: 16px; }
  .vl-settings .vl-set-nav-copy strong { font-size: 14px; }
  .vl-settings .vl-set-nav-value,
  .vl-settings .vl-set-nav-chevron { display: none; }
  .vl-settings .vl-set-nav-item[aria-current="page"]::after { display: none; }
  .vl-settings .vl-set-pane { gap: 24px; }
  .vl-settings .vl-set-pane-head {
    min-height: 36px;
    padding-bottom: 14px;
    border-bottom: 1px solid var(--s-line);
  }
  .vl-settings .vl-set-back { display: none; }
  .vl-settings .vl-set-pane-title { font-size: 24px; }
  .vl-settings .vl-set-pane-value { font-size: 13px; }
  .vl-settings .vl-set-pane-body {
    width: min(100%, 1000px);
    gap: 20px;
  }
  .vl-settings .vl-set-status-head { padding: 16px 18px; }
  .vl-settings .vl-set-fact { padding: 10px 16px; }
  .vl-settings .vl-set-fact dt { font-size: 13px; }
  .vl-settings .vl-set-fact dd { font-size: 14px; }
  .vl-settings .vl-set-status-extra { padding: 14px 18px; }
  .vl-settings .vl-set-card--body { padding: 16px 18px; gap: 14px; }
  .vl-settings .vl-set-camera-row { padding: 10px 14px 10px 18px; }
  .vl-settings .vl-set-camera-name { font-size: 14px; }
  .vl-settings .vl-set-camera-meta { font-size: 13px; }
  .vl-settings .vl-set-camera-status { font-size: 13px; }
  .vl-settings .vl-set-trigger-row { padding: 10px 10px 10px 18px; }
  .vl-settings .vl-set-trigger-name { font-size: 14px; }
  .vl-settings .vl-set-section-title { font-size: 14px; }
  .vl-settings .vl-set-hint,
  .vl-settings .vl-set-note { font-size: 13px; }
  .vl-settings .vl-set-chip { min-height: 24px; padding: 2px 9px; font-size: 12px; }
  .vl-settings .vl-set-empty { padding: 36px 18px; }
  .vl-settings .vl-set-dialog-head h3 { font-size: 17px; }
  .vl-settings .vl-set-form { padding: 18px 18px; }
  .vl-settings .vl-set-field input,
  .vl-settings .vl-set-field select { min-height: 38px; font-size: 13px; }
  .vl-settings .vl-set-btn { min-height: 38px; }
}

@media (max-width: 959px) {
  .vl-settings[data-mobile-pane="true"] .vl-set-nav { display: none; }
  .vl-settings[data-mobile-pane="false"] .vl-set-pane { display: none; }
  .vl-settings .vl-set-nav-title { font-size: 20px; }
  .vl-settings .vl-set-pane-title { font-size: 20px; }
  .vl-settings[data-mode="loading"] .vl-set-nav { display: none; }
}
@media (min-width: 960px) {
  .vl-settings .vl-set-back { display: none !important; }
}

@media (max-width: 959px) {
  .vl-settings .vl-set-nav { gap: 10px; margin-bottom: 8px; }
  .vl-settings .vl-set-nav-item {
    min-height: 50px;
    padding: 0 12px;
    border-radius: var(--s-r-card);
    background: var(--s-surface);
    color: var(--s-text);
  }
  .vl-settings .vl-set-nav-item[aria-current="page"] { background: var(--s-surface); color: var(--s-text); }
  .vl-settings .vl-set-nav-item .vl-set-nav-chevron { color: var(--s-text-3); }
  .vl-settings .vl-set-nav-copy strong { font-size: 14px; }
  .vl-settings .vl-set-nav-group { gap: 4px; }
  .vl-settings .vl-set-nav-heading { margin-top: 4px; }
}
@media (max-width: 720px), (pointer: coarse) {
  .vl-settings .vl-set-iconbtn { width: 44px; height: 44px; min-height: 44px; }
  .vl-settings .vl-set-btn,
  .vl-settings .vl-set-btn--small { min-height: 44px; }
  .vl-settings .vl-set-btn--small { padding: 0 12px; }
  .vl-settings .vl-set-search-clear { width: 44px; height: 44px; }
  .vl-settings .vl-set-field input,
  .vl-settings .vl-set-field select { min-height: 44px; font-size: 16px; }
  .vl-settings .vl-set-camera-row { min-height: 60px; }
  .vl-settings .vl-set-trigger-row { padding: 10px 4px 10px 14px; }
  .vl-settings .vl-set-status-actions .vl-set-btn { min-height: 44px; }
  .vl-settings .vl-set-inline-link {
    display: inline-flex;
    align-items: center;
    min-height: 44px;
  }
}
@media (max-width: 600px) {
  .vl-settings .vl-set-form-grid { grid-template-columns: 1fr; }
  .vl-settings .vl-set-dialog-backdrop { align-items: flex-end; padding: 0; overflow: hidden; }
  .vl-settings .vl-set-dialog,
  .vl-settings .vl-set-dialog--camera {
    width: 100vw;
    max-width: 100vw;
    max-height: calc(100dvh - 24px);
    margin: auto 0 0;
    border: 0;
    border-bottom: 0;
    border-radius: var(--s-r-sheet) var(--s-r-sheet) 0 0;
    animation: vl-set-sheet-up var(--s-dur) var(--s-ease);
  }
  .vl-settings .vl-set-dialog-handle { display: none; }
  .vl-settings .vl-set-dialog-handle::after {
    content: "";
    display: block;
    width: 36px;
    height: 4px;
    border-radius: 2px;
    background: var(--s-line-strong);
  }
  .vl-settings .vl-set-dialog-handle:focus-visible { outline: none; }
  .vl-settings .vl-set-dialog-head { padding: 0 8px 4px 16px; }
  .vl-settings .vl-set-dialog-body { padding: 8px 16px 16px; }
  .vl-settings .vl-set-dialog-actions { padding: 12px 16px; padding-bottom: max(12px, env(safe-area-inset-bottom, 0px)); }
  .vl-settings .vl-set-dialog-actions .vl-set-btn { flex: 1 1 0; min-height: 44px; }
}
@media (max-width: 380px) {
  .vl-settings .vl-set-nav-item {
    grid-template-columns: 20px minmax(0, 1fr) 14px;
  }
  .vl-settings .vl-set-nav-chevron { grid-column: 3; }
  .vl-settings .vl-set-nav-value { display: none; }
  .vl-settings .vl-set-fact {
    flex-direction: column;
    gap: 2px;
  }
  .vl-settings .vl-set-fact dt { max-width: none; }
  .vl-settings .vl-set-fact dd { justify-items: start; text-align: left; }
}

.vl-settings .vl-set-camera-preview { position: relative; display: grid; place-items: center; aspect-ratio: 16 / 9; border-radius: 6px; overflow: hidden; background: var(--s-input); color: var(--s-text-3); }
.vl-settings .vl-set-camera-preview > img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
.vl-settings .vl-set-camera-fact { display: grid; gap: 2px; min-width: 0; }
.vl-settings .vl-set-camera-fact-label { color: var(--s-text-3); font-size: 12px; }
.vl-settings .vl-set-camera-status-value { display: flex; align-items: center; gap: 5px; }
/* The mobile settings index uses the same narrow rows and rhythm as the
   rest of the product. Keep integration-specific sections, not empty
   counterparts of recorder-only features. */
@media (max-width: 959px) {
  .vl-settings .vl-set-nav { gap: 10px; }
  .vl-settings .vl-set-nav-title { font-size: 13px; margin: 0; font-weight: 620; }
  .vl-settings .vl-set-ha-menu { width: 44px; height: 44px; padding: 0; background: transparent; border: 0; box-shadow: none; color: var(--s-text-2); }
  .vl-settings .vl-set-search { height: 44px; border-radius: 10px; }
  .vl-settings .vl-set-nav-group { gap: 2px; }
  .vl-settings .vl-set-nav-heading { margin: 0 0 6px 2px; font-size: 12px; color: var(--s-text-2); }
  .vl-settings .vl-set-nav-item { min-height: 44px; border-radius: var(--s-r-control); padding-inline: 10px; }
  .vl-settings .vl-set-nav-copy strong { font-size: 13px; }
  .vl-settings .vl-set-nav-icon { width: 18px; height: 18px; }
  .vl-settings .vl-set-nav-item[aria-current="page"] .vl-set-nav-chevron { visibility: visible; }
  .vl-settings .vl-set-pane-title { font-size: 17px; }
  .vl-settings .vl-set-camera-row { grid-template-columns: 84px minmax(0, 1fr) auto 14px; gap: 8px; min-height: 64px; padding: 8px; }
  .vl-settings .vl-set-camera-preview { width: 84px; }
  .vl-settings .vl-set-camera-recording { display: none; }
  .vl-settings .vl-set-camera-fact-label { display: none; }
}
@media (min-width: 960px) {
  .vl-settings .vl-set-nav { gap: 18px; border-inline-end-color: var(--s-line-soft); }
  .vl-settings .vl-set-ha-menu { display: none !important; }
  .vl-settings .vl-set-nav-item,
  .vl-settings .vl-set-nav-item + .vl-set-nav-item { min-height: 40px; }
  .vl-settings .vl-set-search { height: 38px; border-radius: 10px; }
  .vl-settings .vl-set-pane-body { width: 100%; }
  .vl-settings .vl-set-camera-row { grid-template-columns: minmax(112px, 158px) minmax(0, 1fr) 88px 108px 16px; gap: 16px; min-height: 110px; padding: 10px 14px; }
  .vl-settings .vl-set-camera-preview { width: 100%; }
  .vl-settings .vl-set-camera-name { font-size: 15px; }
  .vl-settings .vl-set-pane-head { border-bottom-color: var(--s-line-soft); }
}


/* Settings controls share the same quiet rows and compact rhythm as the
   camera and playback controls. Allow the form to use available width. */
.vl-settings .vl-set-pane-body { gap: 14px; }
.vl-settings .vl-set-status-extra { padding: 0; }
.vl-settings .vl-set-status-actions { display: grid; gap: 0; width: 100%; }
.vl-settings .vl-set-status-actions .vl-set-btn {
  display: grid; grid-template-columns: 20px minmax(0,1fr) 16px; gap: 10px;
  align-items: center; text-align: left; justify-content: stretch;
  min-height: 44px; width: 100%; padding: 0 14px; border: 0;
  border-radius: 0; box-shadow: none; background: transparent; color: var(--s-text);
}
.vl-settings .vl-set-status-actions .vl-set-btn + .vl-set-btn { border-top: 1px solid var(--s-line-soft); }
.vl-settings .vl-set-status-actions .vl-set-btn:hover { background: var(--s-hover); }
.vl-settings .vl-set-status-actions .vl-set-btn > .vl-icon { color: var(--s-text-2); }
.vl-settings .vl-set-status-actions .vl-set-btn > .vl-icon:last-child:not(:first-child) { width: 14px; height: 14px; color: var(--s-text-3); }
.vl-settings .vl-set-status-actions .vl-set-note { padding: 12px 14px; }
.vl-settings .vl-set-form { gap: 12px; padding: 12px; }
.vl-settings .vl-set-form-grid { grid-template-columns: repeat(2,minmax(0,1fr)); gap: 10px; }
.vl-settings .vl-set-field--camera { grid-column: 1 / -1; }
.vl-settings .vl-set-field { gap: 4px; }
.vl-settings .vl-set-field select { appearance: auto; padding-right: 6px; background-image: none; }
.vl-settings .vl-set-form-footer { justify-content: flex-end; }
.vl-settings .vl-set-example-details > summary { cursor: pointer; padding: 10px 14px; color: var(--s-text-2); font-size: 12px; min-height: 36px; }
.vl-settings .vl-set-example-details > summary:focus-visible { outline: 2px solid var(--s-accent); outline-offset: -2px; }
.vl-settings .vl-set-example-desc { padding-bottom: 4px; }
.vl-settings .vl-set-example-details[open] > summary { border-top: 1px solid var(--s-line-soft); }
@media (min-width:960px) {
  .vl-settings .vl-set-form-grid { grid-template-columns: repeat(4,minmax(0,1fr)); }
  .vl-settings .vl-set-form { padding: 14px; }
  .vl-settings .vl-set-examples { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); align-items: start; }
}
@media (max-width:720px), (pointer:coarse) {
  .vl-settings .vl-set-example-details > summary { min-height: 44px; display: list-item; padding-block: 13px; }
}

@keyframes vl-set-spin { to { transform: rotate(360deg); } }
@keyframes vl-set-pulse { from { opacity: 0.72; } to { opacity: 1; } }
@keyframes vl-set-fade-in { from { opacity: 0.65; } }
@keyframes vl-set-dialog-in { from { opacity: 0.72; transform: translateY(10px) scale(0.985); } }
@keyframes vl-set-sheet-up { from { opacity: 0.78; transform: translateY(14px); } }

@media (prefers-reduced-motion: reduce) {
  .vl-settings *,
  .vl-settings *::before,
  .vl-settings *::after {
    animation: none !important;
    transition: none !important;
  }
}
`;

function ensureStyles(root) {
  if (typeof document === "undefined" || !root) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = SETTINGS_CSS;
  root.appendChild(style);
}

function make(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function icon(name) {
  const span = document.createElement("span");
  span.className = "vl-icon";
  span.setAttribute("aria-hidden", "true");
  span.innerHTML = ICONS[name] || ICONS.info;
  return span;
}

function setTestId(node, value) {
  node.setAttribute("data-testid", value);
  return node;
}

function valueText(value) {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

function hasText(value) {
  return valueText(value).length > 0;
}

function errorText(err) {
  if (err && typeof err.message === "string" && err.message.trim()) {
    return err.message.trim();
  }
  return "Something went wrong.";
}

function boolOrNull(...values) {
  for (const value of values) {
    if (typeof value === "boolean") return value;
  }
  return null;
}

function nonNegativeInt(value) {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return Math.floor(value);
  }
  return null;
}

function normalizeTags(tags) {
  if (!Array.isArray(tags)) return [];
  const out = [];
  for (const tag of tags) {
    const text = valueText(tag);
    if (text && !out.includes(text)) out.push(text);
  }
  return out;
}

function cameraStatus(camera) {
  if (camera && typeof camera.online === "boolean") {
    return camera.online ? "online" : "offline";
  }
  const raw = camera && typeof camera.status === "string" ? camera.status.trim().toLowerCase() : "";
  if (raw === "online") return "online";
  if (raw === "offline") return "offline";
  return "unknown";
}

function statusLabel(status) {
  if (status === "online") return "Online";
  if (status === "offline") return "Offline";
  return "Unknown";
}

function capabilityState(value) {
  if (value === true) return "Enabled";
  if (value === false) return "Disabled";
  return "Not reported";
}

function liveStateLabel(raw) {
  const text = valueText(raw);
  if (!text) return "";
  const known = {
    active: "Active",
    live: "Active",
    starting: "Starting",
    unavailable: "Unavailable",
    error: "Error",
    idle: "Idle",
    stopped: "Idle",
    inactive: "Idle",
  };
  const key = text.toLowerCase();
  if (known[key]) return known[key];
  return text.length > 40 ? `${text.slice(0, 40)}…` : text;
}

function viewersLabel(value) {
  const count = nonNegativeInt(value);
  if (count === null) return "";
  return `${count} viewer${count === 1 ? "" : "s"}`;
}

function liveSummary(camera) {
  const stateLabel = liveStateLabel(camera.liveState);
  const viewers = viewersLabel(camera.liveViewers);
  if (stateLabel && viewers) return `${stateLabel} · ${viewers}`;
  if (stateLabel) return stateLabel;
  if (viewers) return viewers;
  return "Not reported";
}

function tagsLabel(tags) {
  return tags && tags.length ? tags.join(", ") : "None";
}

function formatUptime(seconds) {
  const total = nonNegativeInt(seconds);
  if (total === null) return { value: "Unknown", unavailable: true };
  if (total < 60) {
    return { value: total === 0 ? "Just started" : `${total}s`, unavailable: false };
  }
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const parts = [];
  if (days > 0) {
    parts.push(`${days}d`);
    if (hours > 0) parts.push(`${hours}h`);
  } else if (hours > 0) {
    parts.push(`${hours}h`);
    if (minutes > 0) parts.push(`${minutes}m`);
  } else {
    parts.push(`${minutes}m`);
  }
  return { value: parts.join(" "), unavailable: false };
}

function normalizeCamera(raw) {
  if (!raw || typeof raw !== "object") return null;
  const uidd = valueText(raw.uidd);
  if (!uidd) return null;
  const caps = raw.capabilities && typeof raw.capabilities === "object" ? raw.capabilities : {};
  const status = cameraStatus(raw);
  return {
    uidd,
    entryId: valueText(raw.entry_id),
    name: valueText(raw.name) || valueText(raw.phonename) || uidd,
    status,
    online: status === "online",
    model: valueText(raw.model),
    resolution: valueText(raw.resolution),
    firmware: valueText(raw.firmware),
    thumbnailUrl: valueText(raw.thumbnail_url),
    cloudRecording: boolOrNull(raw.cloud_recording, caps.cloud_recording),
    analytics: boolOrNull(raw.analytics, caps.analytics),
    analyticsScheme: valueText(raw.analytics_scheme) || valueText(caps.analytics_scheme),
    lpr: boolOrNull(raw.lpr, caps.lpr),
    ptz: boolOrNull(raw.ptz, caps.ptz),
    talkback: boolOrNull(raw.talkback, caps.talkback),
    audio: boolOrNull(raw.audio, caps.audio),
    rom: boolOrNull(raw.rom, caps.rom),
    mainstreamLive: boolOrNull(raw.mainstream_live, caps.mainstream_live),
    tags: normalizeTags(raw.tags),
    liveState: valueText(raw.live_state),
    liveViewers: nonNegativeInt(raw.live_viewers),
  };
}

function mergeCamera(base, extra) {
  if (!extra) return base;
  return {
    ...base,
    entryId: extra.entryId || base.entryId,
    name: extra.name || base.name,
    status: extra.status !== "unknown" ? extra.status : base.status,
    online: extra.status !== "unknown" ? extra.online : base.online,
    model: extra.model || base.model,
    resolution: extra.resolution || base.resolution,
    firmware: extra.firmware || base.firmware,
    thumbnailUrl: extra.thumbnailUrl || base.thumbnailUrl,
    cloudRecording: extra.cloudRecording ?? base.cloudRecording,
    analytics: extra.analytics ?? base.analytics,
    analyticsScheme: extra.analyticsScheme || base.analyticsScheme,
    lpr: extra.lpr ?? base.lpr,
    ptz: extra.ptz ?? base.ptz,
    talkback: extra.talkback ?? base.talkback,
    audio: extra.audio ?? base.audio,
    rom: extra.rom ?? base.rom,
    mainstreamLive: extra.mainstreamLive ?? base.mainstreamLive,
    tags: extra.tags.length ? extra.tags : base.tags,
    liveState: extra.liveState || base.liveState,
    liveViewers: extra.liveViewers ?? base.liveViewers,
  };
}

function buildModel(stateData, dashboardRaw) {
  const stateCameras = Array.isArray(stateData && stateData.cameras)
    ? stateData.cameras.map(normalizeCamera).filter(Boolean)
    : [];
  const dashCameras = Array.isArray(dashboardRaw && dashboardRaw.cameras)
    ? dashboardRaw.cameras.map(normalizeCamera).filter(Boolean)
    : [];
  const dashByUidd = new Map();
  for (const camera of dashCameras) dashByUidd.set(camera.uidd, camera);
  const merged = [];
  const seen = new Set();
  for (const camera of stateCameras) {
    if (seen.has(camera.uidd)) continue;
    seen.add(camera.uidd);
    merged.push(mergeCamera(camera, dashByUidd.get(camera.uidd)));
  }
  for (const camera of dashCameras) {
    if (seen.has(camera.uidd)) continue;
    seen.add(camera.uidd);
    merged.push(camera);
  }
  const online = merged.filter((camera) => camera.status === "online").length;
  const offline = merged.filter((camera) => camera.status === "offline").length;
  const hasRecording = merged.some((camera) => typeof camera.cloudRecording === "boolean");
  const hasAnalytics = merged.some((camera) => typeof camera.analytics === "boolean");
  const hasLive = merged.some((camera) => typeof camera.mainstreamLive === "boolean");
  const hasLpr = merged.some((camera) => typeof camera.lpr === "boolean");
  const counts = {
    cameras: nonNegativeInt(dashboardRaw && dashboardRaw.camera_count) ?? merged.length,
    online: nonNegativeInt(dashboardRaw && dashboardRaw.online_count) ?? online,
    offline: nonNegativeInt(dashboardRaw && dashboardRaw.offline_count) ?? offline,
    activeStreams: nonNegativeInt(dashboardRaw && dashboardRaw.active_live_streams),
    liveCapable:
      nonNegativeInt(dashboardRaw && dashboardRaw.live_count) ??
      (hasLive ? merged.filter((camera) => camera.mainstreamLive === true).length : null),
    recording:
      nonNegativeInt(dashboardRaw && dashboardRaw.recording_count) ??
      (hasRecording ? merged.filter((camera) => camera.cloudRecording === true).length : null),
    analytics:
      nonNegativeInt(dashboardRaw && dashboardRaw.analytics_count) ??
      (hasAnalytics ? merged.filter((camera) => camera.analytics === true).length : null),
    lpr:
      nonNegativeInt(dashboardRaw && dashboardRaw.lpr_count) ??
      (hasLpr ? merged.filter((camera) => camera.lpr === true).length : null),
  };
  return {
    entryId: valueText(stateData && stateData.entry_id) || valueText(dashboardRaw && dashboardRaw.entry_id) || null,
    entries: Array.isArray(stateData && stateData.entries) ? stateData.entries.slice() : [],
    user: stateData && stateData.user && typeof stateData.user === "object" ? stateData.user : {},
    capabilities:
      stateData && stateData.capabilities && typeof stateData.capabilities === "object"
        ? { ...stateData.capabilities }
        : {},
    uptimeSeconds: nonNegativeInt(dashboardRaw && dashboardRaw.integration_uptime_seconds),
    counts,
    cameras: merged.sort((a, b) => {
      const rank = (camera) => (camera.status === "offline" ? 0 : camera.status === "unknown" ? 1 : 2);
      return rank(a) - rank(b);
    }),
    hasDashboard: Boolean(dashboardRaw),
  };
}

function normalizeTriggerCameras(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const uidd = valueText(item.uidd);
    if (!uidd) continue;
    out.push({ uidd, name: valueText(item.name) || uidd });
  }
  return out;
}

function normalizeTriggers(list) {
  return Array.isArray(list) ? list.slice() : [];
}

async function copyText(text) {
  if (
    typeof navigator !== "undefined" &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === "function"
  ) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      /* fall through to the textarea fallback */
    }
  }
  let textarea = null;
  try {
    textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.setAttribute("aria-hidden", "true");
    textarea.style.position = "fixed";
    textarea.style.top = "0";
    textarea.style.left = "0";
    textarea.style.width = "1px";
    textarea.style.height = "1px";
    textarea.style.padding = "0";
    textarea.style.border = "0";
    textarea.style.opacity = "0";
    (document.body || document.documentElement).appendChild(textarea);
    textarea.focus();
    textarea.select();
    textarea.setSelectionRange(0, textarea.value.length);
    const ok = typeof document.execCommand === "function" ? document.execCommand("copy") : false;
    textarea.remove();
    return ok === true;
  } catch {
    if (textarea && textarea.parentNode) textarea.remove();
    return false;
  }
}

/**
 * Create the Settings view.
 * @param {object} client Videoloft client from the panel shell (W7).
 * @param {object} ctx Shared panel context from the shell (W7).
 * @returns {{element: HTMLElement, activate(): void, deactivate(): void, setSelection(uidds: string[]|null): void, refresh(): void, destroy(): void}}
 */
export function createSettingsView(client, ctx = {}) {
  const state = {
    status: "idle",
    refreshing: false,
    error: null,
    seq: 0,
    model: null,
    dashboardRaw: null,
    stateData: null,
    section: null,
    search: "",
    lastOpenerId: null,
    triggers: {
      status: "idle",
      list: [],
      cameras: [],
      editable: false,
      error: null,
      actionError: null,
      busyToggleIndex: null,
      adding: false,
      seq: 0,
    },
  };

  let destroyed = false;
  let active = false;
  let successTimer = null;
  const copyControls = [];
  const copyTimers = new Set();
  let dialogEl = null;
  let dialogCtx = null;
  let dialogRefs = null;
  let dialogKeydown = null;
  let formRefs = null;

  const root = setTestId(make("section", "vl-settings"), "settings-view");
  root.setAttribute("aria-label", "Videoloft settings");
  ensureStyles(root);
  const srTitle = make("h1", "vl-visually-hidden", "Settings");
  const shellHost = make("div", "vl-set-shell-host");
  shellHost.style.display = "contents";
  root.append(srTitle, shellHost);

  function getRootActiveElement() {
    try {
      const node = root.getRootNode && root.getRootNode();
      if (node && node.activeElement) return node.activeElement;
    } catch {
      /* ignore shadow root lookup failure */
    }
    return typeof document !== "undefined" ? document.activeElement : null;
  }

  function isDesktop() {
    try {
      return (
        typeof window !== "undefined" &&
        typeof window.matchMedia === "function" &&
        window.matchMedia("(min-width: 960px)").matches
      );
    } catch {
      return false;
    }
  }

  function isAdmin() {
    try {
      if (typeof ctx.isAdmin === "function") return ctx.isAdmin() === true;
      if (typeof ctx.isAdmin === "boolean") return ctx.isAdmin;
    } catch {
      /* fall through to state/hass */
    }
    if (state.model && state.model.user && typeof state.model.user.is_admin === "boolean") {
      return state.model.user.is_admin;
    }
    const hass = ctx.hass;
    return Boolean(hass && hass.user && hass.user.is_admin);
  }

  function canEditTriggers() {
    return (
      isAdmin() &&
      state.triggers.status === "loaded" &&
      state.triggers.editable === true
    );
  }

  function notify(message, kind = "error") {
    if (typeof ctx.showToast === "function") {
      try {
        ctx.showToast(message, kind);
      } catch {
        /* ignore toast failures */
      }
    }
  }

  function clearSuccessTimer() {
    if (successTimer !== null) {
      clearTimeout(successTimer);
      successTimer = null;
    }
  }

  function clearCopyControls() {
    for (const timer of copyTimers) clearTimeout(timer);
    copyTimers.clear();
    copyControls.length = 0;
  }

  function clearAllTimers() {
    clearSuccessTimer();
    clearCopyControls();
  }

  function entryTitle() {
    const model = state.model;
    if (!model) return "Videoloft";
    const entryId = model.entryId;
    if (entryId && Array.isArray(model.entries)) {
      const found = model.entries.find(
        (entry) => entry && typeof entry === "object" && entry.entry_id === entryId
      );
      if (found && hasText(found.title)) return valueText(found.title);
    }
    return "Videoloft";
  }

  function cameraNameFor(uidd) {
    if (typeof uidd !== "string" || !uidd) return "Unknown camera";
    const found =
      state.triggers.cameras.find((camera) => camera.uidd === uidd) ||
      (state.model && state.model.cameras.find((camera) => camera.uidd === uidd));
    return found ? found.name : uidd;
  }

  function triggerCameraOptions() {
    if (state.triggers.cameras.length > 0) return state.triggers.cameras;
    if (state.model && state.model.cameras.length > 0) {
      return state.model.cameras.map((camera) => ({ uidd: camera.uidd, name: camera.name }));
    }
    return [];
  }

  function buildCopyControl({ key, text, defaultLabel, testId, feedbackTestId, codeEl }) {
    const wrap = make("div", "vl-set-example-copywrap");
    const btn = setTestId(make("button", "vl-set-btn vl-set-btn--ghost vl-set-btn--small"), testId);
    btn.type = "button";
    btn.setAttribute("aria-label", `Copy ${key} example`);
    const iconEl = make("span", "vl-icon");
    iconEl.innerHTML = ICONS.copy;
    iconEl.setAttribute("aria-hidden", "true");
    const labelEl = make("span", "", defaultLabel);
    btn.append(iconEl, labelEl);
    const feedback = setTestId(make("span", "vl-set-copy-feedback"), feedbackTestId);
    feedback.setAttribute("role", "status");
    feedback.setAttribute("aria-live", "polite");
    wrap.append(btn, feedback);

    const control = {
      key,
      text,
      btn,
      iconEl,
      labelEl,
      feedback,
      defaultLabel,
      defaultIcon: ICONS.copy,
      timer: null,
      codeEl,
    };
    copyControls.push(control);

    btn.addEventListener("click", async () => {
      const ok = await copyText(text);
      if (destroyed) return;
      if (!ok && codeEl) {
        const disclosure = codeEl.closest("details");
        if (disclosure) disclosure.open = true;
        try {
          if (typeof window !== "undefined" && typeof window.getSelection === "function") {
            const selection = window.getSelection();
            if (selection) {
              const range = document.createRange();
              range.selectNodeContents(codeEl);
              selection.removeAllRanges();
              selection.addRange(range);
            }
          }
        } catch {
          /* ignore selection fallback failure */
        }
      }
      labelEl.textContent = ok ? "Copied" : "Copy failed";
      iconEl.innerHTML = ok ? ICONS.check : ICONS.copy;
      feedback.textContent = ok
        ? "Copied to clipboard."
        : "Couldn't copy automatically. Select the text and copy it manually.";
      if (control.timer) clearTimeout(control.timer);
      control.timer = setTimeout(() => {
        copyTimers.delete(control.timer);
        control.timer = null;
        if (destroyed || !labelEl.isConnected) return;
        labelEl.textContent = control.defaultLabel;
        iconEl.innerHTML = control.defaultIcon;
        feedback.textContent = "";
      }, COPY_FEEDBACK_MS);
      copyTimers.add(control.timer);
    });

    return { wrap, btn, feedback, control };
  }

  function factRow(label, value, { quiet = false, sub = "" } = {}) {
    const row = make("div", "vl-set-fact");
    row.appendChild(make("dt", "", label));
    const dd = make("dd");
    if (quiet) dd.dataset.quiet = "true";
    dd.appendChild(make("span", "", value));
    if (sub) dd.appendChild(make("span", "vl-set-fact-sub", sub));
    row.appendChild(dd);
    return row;
  }

  function chip(textValue, extraClass = "") {
    return make("span", `vl-set-chip${extraClass ? ` ${extraClass}` : ""}`, textValue);
  }

  /* Navigation ------------------------------------------------------------ */

  function navValueFor(id) {
    if (!state.model) return "";
    if (id === "cameras") {
      const count = state.model.counts.cameras;
      return `${count} camera${count === 1 ? "" : "s"}`;
    }
    if (id === "lpr") {
      if (state.triggers.status === "loaded") {
        const count = state.triggers.list.length;
        return `${count} trigger${count === 1 ? "" : "s"}`;
      }
      if (state.triggers.status === "error") return "Unavailable";
      return "";
    }
    if (id === "integration") return "";
    return "";
  }

  function applyNavFilter(navEl) {
    if (!navEl) return;
    const needle = state.search.trim().toLowerCase();
    const words = needle.split(/\s+/).filter(Boolean);
    let visible = 0;
    for (const group of navEl.querySelectorAll(".vl-set-nav-group")) {
      let groupVisible = 0;
      for (const item of group.querySelectorAll(".vl-set-nav-item")) {
        const haystack = (item.dataset.search || "").toLowerCase();
        const match = words.every((word) => haystack.includes(word));
        item.hidden = !match;
        if (match) {
          groupVisible += 1;
          visible += 1;
        }
      }
      group.hidden = groupVisible === 0;
    }
    const appearance = navEl.querySelector(".vl-set-appearance");
    if (appearance) {
      const matches = words.every((word) => appearance.dataset.search.includes(word));
      appearance.hidden = !matches;
      if (matches) visible += 1;
    }
    const countEl = navEl.querySelector(".vl-set-search-count");
    if (countEl) {
      if (needle) {
        countEl.textContent = `${visible} ${visible === 1 ? "result" : "results"}`;
        countEl.hidden = false;
      } else {
        countEl.textContent = "";
        countEl.hidden = true;
      }
    }
    const empty = navEl.querySelector(".vl-set-nav-empty");
    if (empty) empty.hidden = !(needle && visible === 0);
    const clear = navEl.querySelector(".vl-set-search-clear");
    if (clear) clear.hidden = !state.search;
  }

  function buildNav(activeSection) {
    const nav = setTestId(make("div", "vl-set-nav"), "settings-nav");
    nav.setAttribute("role", "group");
    nav.setAttribute("aria-label", "Settings sections");
    const heading = make("div", "vl-set-nav-head");
    heading.appendChild(make("h2", "vl-set-nav-title", "Settings"));
    if (typeof ctx.openHaMenu === "function") {
      const menu = setTestId(make("button", "vl-set-iconbtn vl-set-ha-menu"), "settings-open-ha-navigation");
      menu.type = "button";
      menu.setAttribute("aria-label", "Open Home Assistant navigation");
      menu.title = "Open Home Assistant navigation";
      menu.appendChild(icon("sidebar"));
      menu.addEventListener("click", () => ctx.openHaMenu());
      heading.appendChild(menu);
    }
    nav.appendChild(heading);

    const search = make("div", "vl-set-search");
    search.appendChild(icon("search"));
    const searchInput = setTestId(make("input"), "settings-search");
    searchInput.type = "search";
    searchInput.placeholder = "Find a setting…";
    searchInput.setAttribute("aria-label", "Find a setting");
    searchInput.autocomplete = "off";
    searchInput.value = state.search;
    search.appendChild(searchInput);
    const clearBtn = setTestId(make("button", "vl-set-search-clear"), "settings-search-clear");
    clearBtn.type = "button";
    clearBtn.setAttribute("aria-label", "Clear setting search");
    clearBtn.title = "Clear search";
    clearBtn.appendChild(icon("close"));
    clearBtn.hidden = !state.search;
    search.appendChild(clearBtn);
    searchInput.addEventListener("input", () => {
      state.search = searchInput.value;
      applyNavFilter(nav);
    });
    searchInput.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      if (state.search) {
        state.search = "";
        searchInput.value = "";
        applyNavFilter(nav);
      } else {
        searchInput.blur();
      }
    });
    clearBtn.addEventListener("click", () => {
      state.search = "";
      searchInput.value = "";
      applyNavFilter(nav);
      try {
        searchInput.focus();
      } catch {
        /* ignore focus failure */
      }
    });
    nav.appendChild(search);

    const countEl = make("p", "vl-set-search-count");
    countEl.setAttribute("role", "status");
    countEl.hidden = true;
    nav.appendChild(countEl);

    for (const group of NAV_GROUPS) {
      const groupEl = make("div", "vl-set-nav-group");
      groupEl.setAttribute("role", "group");
      groupEl.setAttribute("aria-label", group.label);
      groupEl.appendChild(make("p", "vl-set-nav-heading", group.label));
      for (const item of group.items) {
        const btn = setTestId(make("button", "vl-set-nav-item"), `settings-nav-${item.id}`);
        btn.type = "button";
        btn.dataset.navId = item.id;
        btn.dataset.search = `${item.label} ${item.keywords}`;
        if (activeSection === item.id) btn.setAttribute("aria-current", "page");
        btn.appendChild(icon(item.icon));
        btn.firstChild.classList.add("vl-set-nav-icon");
        const copy = make("span", "vl-set-nav-copy");
        copy.appendChild(make("strong", "", item.label));
        btn.appendChild(copy);
        btn.appendChild(make("span", "vl-set-nav-value", navValueFor(item.id)));
        const chev = make("span", "vl-set-nav-chevron");
        chev.appendChild(icon("chevron"));
        btn.appendChild(chev);
        btn.addEventListener("click", () => openSection(item.id, item.id));
        groupEl.appendChild(btn);
      }
      nav.appendChild(groupEl);
    }

    const appearanceBtn = setTestId(
      make("button", "vl-set-nav-item vl-set-appearance"),
      "appearance-button"
    );
    appearanceBtn.type = "button";
    appearanceBtn.dataset.search = "appearance theme themes colour color dark light display";
    appearanceBtn.setAttribute("aria-haspopup", "dialog");
    appearanceBtn.setAttribute("aria-controls", "vl-appearance-dialog");
    appearanceBtn.setAttribute("aria-expanded", "false");
    const appearanceIcon = icon("palette");
    appearanceIcon.classList.add("vl-set-nav-icon");
    const appearanceCopy = make("span", "vl-set-nav-copy");
    appearanceCopy.appendChild(make("strong", "", "Appearance"));
    const appearanceChev = make("span", "vl-set-nav-chevron");
    appearanceChev.appendChild(icon("chevron"));
    appearanceBtn.append(appearanceIcon, appearanceCopy, make("span", "vl-set-nav-value", "Themes"), appearanceChev);
    appearanceBtn.addEventListener("click", () => {
      if (ctx && typeof ctx.openAppearance === "function") ctx.openAppearance();
    });
    nav.appendChild(appearanceBtn);

    const empty = make("div", "vl-set-nav-empty");
    empty.hidden = true;
    empty.appendChild(make("p", "", "No matching settings."));
    const showAll = setTestId(make("button", "vl-set-btn vl-set-btn--small", "Show all settings"), "settings-search-reset");
    showAll.type = "button";
    showAll.addEventListener("click", () => {
      state.search = "";
      searchInput.value = "";
      applyNavFilter(nav);
      try {
        searchInput.focus();
      } catch {
        /* ignore focus failure */
      }
    });
    empty.appendChild(showAll);
    nav.appendChild(empty);

    applyNavFilter(nav);
    return nav;
  }

  function updateNavBadges() {
    const nav = shellHost.querySelector(".vl-set-nav");
    if (!nav) return;
    for (const item of nav.querySelectorAll(".vl-set-nav-item")) {
      const id = item.dataset.navId;
      if (!id) continue;
      const valueEl = item.querySelector(".vl-set-nav-value");
      if (valueEl) valueEl.textContent = navValueFor(id);
    }
  }

  /* Panes ----------------------------------------------------------------- */

  function buildIntegrationPane() {
    const model = state.model;
    const section = make("section", "vl-set-section");
    section.setAttribute("aria-label", "Integration status");

    const card = setTestId(make("div", "vl-set-status-card"), "settings-integration-status");
    const head = make("div", "vl-set-status-head");
    const dot = make("span", "vl-set-dot");
    dot.dataset.tone = "ok";
    dot.setAttribute("aria-hidden", "true");
    const copy = make("div", "vl-set-status-copy");
    copy.appendChild(make("h3", "vl-set-status-title", "Connected"));
    copy.appendChild(make("p", "vl-set-status-sub", "Home Assistant integration"));
    head.append(dot, copy);
    card.appendChild(head);

    const facts = make("dl", "vl-set-facts");
    const entryId = model.entryId || "Not reported";
    let accountEntries = [];
    try {
      const snapshot = typeof ctx.getState === "function" ? ctx.getState() : null;
      accountEntries = snapshot && Array.isArray(snapshot.entries) ? snapshot.entries : [];
    } catch {
      accountEntries = [];
    }
    if (accountEntries.length > 1 && typeof ctx.selectEntry === "function") {
      const accountRow = make("div", "vl-set-fact vl-set-entry-fact");
      accountRow.appendChild(make("dt", "", "Account"));
      const accountDd = make("dd");
      const accountSelect = setTestId(make("select", "vl-set-entry-select"), "settings-entry-select");
      accountSelect.setAttribute("aria-label", "Videoloft account");
      for (const entry of accountEntries) {
        if (!entry || typeof entry.entry_id !== "string" || !entry.entry_id) continue;
        const option = document.createElement("option");
        option.value = entry.entry_id;
        option.textContent =
          typeof entry.title === "string" && entry.title.trim() ? entry.title.trim() : "Videoloft";
        accountSelect.appendChild(option);
      }
      const currentEntry = model.entryId || entryId;
      if (accountEntries.some((entry) => entry && entry.entry_id === currentEntry)) {
        accountSelect.value = currentEntry;
      }
      accountSelect.addEventListener("change", () => {
        if (ctx && typeof ctx.selectEntry === "function" && accountSelect.value) {
          ctx.selectEntry(accountSelect.value);
        }
      });
      accountDd.appendChild(accountSelect);
      accountRow.appendChild(accountDd);
      facts.appendChild(accountRow);
    } else {
      facts.appendChild(factRow("Account", entryTitle()));
    }
    const uptime = formatUptime(model.uptimeSeconds);
    facts.appendChild(
      factRow("Integration uptime", uptime.value, {
        quiet: uptime.unavailable,
      })
    );
    card.appendChild(facts);

    const extra = make("div", "vl-set-status-extra");
    const actions = make("div", "vl-set-status-actions");
    const refreshCams = setTestId(make("button", "vl-set-btn vl-set-btn--small"), "refresh-button");
    refreshCams.type = "button";
    refreshCams.append(icon("refresh"), make("span", "", "Refresh camera list"));
    refreshCams.addEventListener("click", () => {
      if (typeof ctx.refresh === "function") ctx.refresh();
    });
    actions.appendChild(refreshCams);
    if (isAdmin()) {
      const settingsLink = setTestId(
        make("a", "vl-set-btn vl-set-btn--small"),
        "settings-open-integration"
      );
      settingsLink.href = SETTINGS_URL;
      settingsLink.title = "Open Videoloft integration settings in Home Assistant";
      settingsLink.appendChild(icon("settings"));
      settingsLink.appendChild(make("span", "", "Manage integration"));
      settingsLink.appendChild(icon("chevron"));
      settingsLink.addEventListener("click", (event) => {
        if (typeof ctx.openUrl === "function") {
          try {
            const handled = ctx.openUrl(SETTINGS_URL);
            if (handled !== false) event.preventDefault();
          } catch {
            /* let the anchor handle navigation */
          }
        }
      });
      actions.appendChild(settingsLink);
    } else {
      actions.appendChild(
        make(
          "p",
          "vl-set-note",
          "Only administrators can manage the integration."
        )
      );
    }
    const appLink = setTestId(
      make("a", "vl-set-btn vl-set-btn--small vl-set-btn--ghost"),
      "settings-videoloft-app"
    );
    appLink.href = VIDEOLOFT_APP_URL;
    appLink.target = "_blank";
    appLink.rel = "noopener noreferrer";
    appLink.appendChild(icon("open"));
    appLink.appendChild(make("span", "", "Manage cloud cameras"));
    appLink.appendChild(icon("chevron"));
    actions.appendChild(appLink);
    extra.appendChild(actions);
    card.appendChild(extra);
    section.appendChild(card);

    return [section];
  }

  function buildCameraRow(camera) {
    const row = setTestId(make("button", "vl-set-camera-row"), "settings-camera-row");
    row.type = "button";
    row.dataset.uidd = camera.uidd;
    row.setAttribute("aria-label", `View details for ${camera.name}`);
    const dot = make("span", "vl-set-dot");
    dot.dataset.tone =
      camera.status === "online" ? "ok" : camera.status === "offline" ? "bad" : "neutral";
    dot.setAttribute("aria-hidden", "true");
    const copy = make("span", "vl-set-camera-copy");
    copy.appendChild(make("strong", "vl-set-camera-name", camera.name));
    const meta = [
      camera.model || "Model not reported",
      camera.resolution || "Resolution not reported",
    ];
    if (camera.firmware) meta.push(`FW ${camera.firmware}`);
    copy.appendChild(make("span", "vl-set-camera-meta", meta.join(" · ")));
    const status = make("span", "vl-set-camera-status", statusLabel(camera.status));
    status.dataset.status = camera.status;
    const chev = make("span", "vl-set-camera-chevron");
    chev.appendChild(icon("chevron"));
    const preview = make("span", "vl-set-camera-preview");
    preview.append(icon("camera"));
    // Use only the existing, scoped same-origin HA thumbnail URL if supplied.
    // Settings must never start live video or fetch a new upstream still.
    if (camera.thumbnailUrl && camera.thumbnailUrl.startsWith("/") && !camera.thumbnailUrl.startsWith("//")) {
      const image = document.createElement("img");
      image.alt = "";
      image.loading = "lazy";
      image.decoding = "async";
      image.addEventListener("error", () => image.remove(), { once: true });
      image.src = camera.thumbnailUrl;
      preview.append(image);
    }
    const statusFact = make("span", "vl-set-camera-fact");
    const statusValue = make("span", "vl-set-camera-status-value");
    statusValue.append(dot, status);
    statusFact.append(make("span", "vl-set-camera-fact-label", "Status"), statusValue);
    const recordingFact = make("span", "vl-set-camera-fact vl-set-camera-recording");
    recordingFact.append(make("span", "vl-set-camera-fact-label", "Recording"),
      make("span", "vl-set-camera-status", capabilityState(camera.cloudRecording)));
    row.append(preview, copy, statusFact, recordingFact, chev);
    row.addEventListener("click", () => openCameraDialog(camera, row));
    return row;
  }

  function buildCamerasPane() {
    const model = state.model;
    const nodes = [];
    const hint = make(
      "p",
      "vl-set-hint",
      "Model, firmware and capabilities reported by Videoloft. These details are read-only in Home Assistant; use the Videoloft app to change camera settings."
    );
    nodes.push(hint);
    if (model.cameras.length === 0) {
      const empty = setTestId(make("div", "vl-set-card vl-set-empty"), "settings-cameras-empty");
      empty.appendChild(icon("camera"));
      empty.appendChild(make("p", "", "No cameras found in this Videoloft account."));
      nodes.push(empty);
      return nodes;
    }
    const list = setTestId(make("div", "vl-set-card vl-set-list"), "settings-camera-list");
    for (const camera of model.cameras) {
      list.appendChild(buildCameraRow(camera));
    }
    nodes.push(list);
    return nodes;
  }

  function buildTriggerRow(trigger, index) {
    const item = trigger && typeof trigger === "object" ? trigger : {};
    const uidd = typeof item.uidd === "string" ? item.uidd : "";
    const cameraName = cameraNameFor(uidd);
    const enabled = item.enabled !== false;
    const editable = canEditTriggers();
    const row = setTestId(make("article", "vl-set-trigger-row"), "settings-trigger-item");
    row.setAttribute("role", "listitem");
    row.dataset.index = String(index);
    const iconWrap = make("span", "vl-set-trigger-icon");
    iconWrap.setAttribute("aria-hidden", "true");
    iconWrap.appendChild(icon("lpr"));
    const copy = make("div", "vl-set-trigger-copy");
    copy.appendChild(make("h4", "vl-set-trigger-name", cameraName));
    const fields = make("div", "vl-set-trigger-fields");
    const addField = (value, { plate = false } = {}) => {
      if (!hasText(value)) return;
      fields.appendChild(
        make(plate ? "span" : "span", plate ? "vl-set-trigger-plate" : "vl-set-trigger-field", valueText(value))
      );
    };
    addField(item.license_plate, { plate: true });
    addField(item.make);
    addField(item.model);
    addField(item.color);
    if (!fields.childElementCount) {
      fields.appendChild(make("span", "vl-set-trigger-field", "No identifiers stored."));
    }
    copy.appendChild(fields);

    const controls = make("div", "vl-set-trigger-controls");
    if (editable) {
      const toggle = setTestId(make("button", "vl-set-switch"), "settings-trigger-toggle");
      toggle.type = "button";
      toggle.dataset.action = "toggle";
      toggle.dataset.index = String(index);
      toggle.setAttribute("role", "switch");
      toggle.setAttribute("aria-checked", enabled ? "true" : "false");
      toggle.setAttribute("aria-label", `Enable LPR trigger for ${cameraName}`);
      toggle.title = enabled ? "Disable trigger" : "Enable trigger";
      if (state.triggers.busyToggleIndex === index) {
        toggle.disabled = true;
        toggle.setAttribute("aria-busy", "true");
      }
      const track = make("span", "vl-set-switch-track");
      track.setAttribute("aria-hidden", "true");
      toggle.appendChild(track);
      toggle.addEventListener("click", () => handleToggle(index, !enabled));
      controls.appendChild(toggle);

      const deleteBtn = setTestId(
        make("button", "vl-set-iconbtn vl-set-iconbtn--danger"),
        "settings-trigger-delete"
      );
      deleteBtn.type = "button";
      deleteBtn.dataset.action = "delete";
      deleteBtn.dataset.index = String(index);
      deleteBtn.setAttribute("aria-label", `Delete LPR trigger for ${cameraName}`);
      deleteBtn.title = "Delete trigger";
      deleteBtn.appendChild(icon("trash"));
      deleteBtn.addEventListener("click", () => openDeleteDialog(index, cameraName, deleteBtn));
      controls.appendChild(deleteBtn);
    } else {
      controls.appendChild(
        make("span", "vl-set-trigger-status", enabled ? "Enabled" : "Disabled")
      );
    }
    row.append(iconWrap, copy, controls);
    row.dataset.action = "";
    return row;
  }

  function buildTriggerForm() {
    const section = make("section", "vl-set-section");
    const head = make("div", "vl-set-section-head");
    head.appendChild(make("h3", "vl-set-section-title", "Add LPR trigger"));
    section.appendChild(head);
    section.appendChild(
      make(
        "p",
        "vl-set-hint",
        "Choose a camera and at least one vehicle detail."
      )
    );

    const form = setTestId(make("form", "vl-set-card vl-set-form"), "settings-trigger-form");
    form.noValidate = true;
    const grid = make("div", "vl-set-form-grid");
    const wrapField = (labelText, control) => {
      const label = make("label", "vl-set-field");
      label.append(make("span", "", labelText), control);
      return label;
    };

    const select = setTestId(make("select"), "settings-trigger-camera");
    select.name = "uidd";
    const options = triggerCameraOptions();
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = options.length > 0 ? "Select a camera" : "No cameras available";
    select.appendChild(placeholder);
    for (const camera of options) {
      const option = document.createElement("option");
      option.value = camera.uidd;
      option.textContent = camera.name;
      select.appendChild(option);
    }
    select.disabled = options.length === 0;
    const cameraField = wrapField("Camera", select);
    cameraField.classList.add("vl-set-field--camera");
    grid.appendChild(cameraField);

    const makeInput = (name, placeholderText, testId) => {
      const input = setTestId(make("input"), testId);
      input.type = "text";
      input.name = name;
      input.autocomplete = "off";
      input.spellcheck = false;
      input.placeholder = placeholderText;
      return input;
    };
    const plate = makeInput("license_plate", "e.g. TEST-123", "settings-trigger-plate");
    const makeField = makeInput("make", "e.g. Toyota", "settings-trigger-make");
    const model = makeInput("model", "e.g. Corolla", "settings-trigger-model");
    const color = makeInput("color", "e.g. Blue", "settings-trigger-color");
    grid.append(
      wrapField("License plate", plate),
      wrapField("Make", makeField),
      wrapField("Model", model),
      wrapField("Colour", color)
    );

    const footer = make("div", "vl-set-form-footer");
    const submit = setTestId(make("button", "vl-set-btn vl-set-btn--primary"), "settings-trigger-add");
    submit.type = "submit";
    const submitIcon = icon("plus");
    const submitLabel = make("span", "", "Add trigger");
    submit.append(submitIcon, submitLabel);
    footer.append(submit);

    const errorEl = setTestId(
      make("p", "vl-set-form-message vl-set-form-error"),
      "settings-trigger-form-error"
    );
    errorEl.setAttribute("role", "alert");
    errorEl.hidden = true;
    const successEl = setTestId(
      make("p", "vl-set-form-message vl-set-form-success"),
      "settings-trigger-form-success"
    );
    successEl.setAttribute("role", "status");
    successEl.hidden = true;

    form.append(grid, footer, errorEl, successEl);
    section.appendChild(form);

    const clearFormError = () => {
      errorEl.hidden = true;
      errorEl.textContent = "";
      for (const field of [select, plate, makeField, model, color]) {
        field.removeAttribute("aria-invalid");
      }
    };
    const showFormError = (message, field) => {
      errorEl.textContent = message;
      errorEl.hidden = false;
      if (field) {
        field.setAttribute("aria-invalid", "true");
        try {
          field.focus();
        } catch {
          /* ignore focus failure */
        }
      }
    };
    const showFormSuccess = (message) => {
      successEl.textContent = message;
      successEl.hidden = false;
      clearSuccessTimer();
      successTimer = setTimeout(() => {
        successTimer = null;
        if (destroyed || !successEl.isConnected) return;
        successEl.hidden = true;
        successEl.textContent = "";
      }, SUCCESS_MESSAGE_MS);
    };
    const setBusy = (busy) => {
      submit.disabled = busy;
      submit.setAttribute("aria-busy", busy ? "true" : "false");
      submitLabel.textContent = busy ? "Adding…" : "Add trigger";
    };
    const onEdit = () => {
      clearFormError();
      successEl.hidden = true;
      successEl.textContent = "";
      clearSuccessTimer();
    };
    for (const input of [select, plate, makeField, model, color]) {
      input.addEventListener("input", onEdit);
      input.addEventListener("change", onEdit);
    }

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (state.triggers.adding || destroyed) return;
      clearFormError();
      successEl.hidden = true;
      successEl.textContent = "";
      clearSuccessTimer();
      const currentOptions = triggerCameraOptions();
      const uidd = select.value;
      if (currentOptions.length === 0) {
        showFormError("No cameras are available to add a trigger for.", select);
        return;
      }
      if (!uidd) {
        showFormError("Choose a camera.", select);
        return;
      }
      const values = {
        license_plate: plate.value.trim(),
        make: makeField.value.trim(),
        model: model.value.trim(),
        color: color.value.trim(),
      };
      const payload = { uidd };
      for (const key of ["license_plate", "make", "model", "color"]) {
        if (values[key]) payload[key] = values[key];
      }
      if (Object.keys(payload).length === 1) {
        showFormError("Enter a license plate, or a make, model or colour.", plate);
        return;
      }
      state.triggers.adding = true;
      setBusy(true);
      let res;
      try {
        res = await client.addTrigger(payload);
      } catch (err) {
        if (destroyed) return;
        state.triggers.adding = false;
        setBusy(false);
        showFormError(`Couldn't add trigger: ${errorText(err)}`, null);
        return;
      }
      if (destroyed) return;
      state.triggers.adding = false;
      setBusy(false);
      plate.value = "";
      makeField.value = "";
      model.value = "";
      color.value = "";
      state.triggers.actionError = null;
      const applied = applyTriggersPayload(res);
      if (applied) {
        render();
        updateNavBadges();
        focusAfterTriggerChange("add");
      } else {
        reloadTriggers();
      }
    });

    formRefs = { form, select, plate, make: makeField, model, color, submit, submitLabel, error: errorEl, success: successEl };
    return section;
  }

  function buildLprNodes() {
    const nodes = [];
    nodes.push(make("p", "vl-set-hint", "Match vehicles in Home Assistant by plate, make, model or colour."));

    const admin = isAdmin();
    if (!admin) {
      const readonly = setTestId(make("p", "vl-set-note vl-set-note--card"), "settings-triggers-readonly");
      readonly.appendChild(icon("info"));
      readonly.appendChild(
        make(
          "span",
          "",
          "Only administrators can change these triggers."
        )
      );
      nodes.push(readonly);
    } else if (state.triggers.status === "loaded" && !state.triggers.editable) {
      const readonly = setTestId(make("p", "vl-set-note vl-set-note--card"), "settings-triggers-readonly");
      readonly.appendChild(icon("info"));
      readonly.appendChild(
        make("span", "", "Trigger editing is unavailable.")
      );
      nodes.push(readonly);
    }

    if (state.triggers.status === "idle" || state.triggers.status === "loading") {
      const loading = setTestId(make("div", "vl-set-card"), "settings-triggers-loading");
      loading.setAttribute("role", "status");
      loading.setAttribute("aria-busy", "true");
      loading.appendChild(make("span", "vl-visually-hidden", "Loading LPR triggers"));
      const skeleton = make("div", "vl-set-skeleton-pane");
      skeleton.setAttribute("aria-hidden", "true");
      skeleton.style.padding = "0";
      for (let i = 0; i < 3; i += 1) {
        const row = make("div", "vl-set-skeleton-row");
        row.style.minHeight = "48px";
        row.style.padding = "0 14px";
        row.append(
          make("span", "vl-set-skeleton-line"),
          make("span", "vl-set-skeleton-line")
        );
        skeleton.appendChild(row);
      }
      loading.appendChild(skeleton);
      nodes.push(loading);
      return nodes;
    }

    if (state.triggers.status === "error") {
      const wrap = setTestId(make("div", "vl-set-card vl-set-error-state"), "settings-triggers-error");
      wrap.setAttribute("role", "alert");
      wrap.appendChild(icon("alert"));
      wrap.appendChild(make("strong", "vl-set-error-title", "Couldn't load LPR triggers"));
      wrap.appendChild(
        make("p", "vl-set-error-detail", state.triggers.error || "Something went wrong.")
      );
      const retry = setTestId(make("button", "vl-set-btn"), "settings-triggers-retry");
      retry.type = "button";
      retry.appendChild(icon("refresh"));
      retry.appendChild(make("span", "", "Try again"));
      retry.addEventListener("click", () => reloadTriggers());
      wrap.appendChild(retry);
      nodes.push(wrap);
      return nodes;
    }

    if (state.triggers.actionError) {
      const banner = setTestId(make("div", "vl-set-banner"), "settings-triggers-action-error");
      banner.setAttribute("role", "alert");
      banner.appendChild(icon("alert"));
      banner.appendChild(make("span", "vl-set-banner-text", state.triggers.actionError));
      const dismiss = make("button", "vl-set-btn vl-set-btn--ghost vl-set-btn--small", "Dismiss");
      dismiss.type = "button";
      dismiss.setAttribute("aria-label", "Dismiss error");
      dismiss.addEventListener("click", () => {
        state.triggers.actionError = null;
        renderPaneOnly();
      });
      banner.appendChild(dismiss);
      nodes.push(banner);
    }

    if (state.triggers.list.length === 0) {
      const empty = setTestId(make("div", "vl-set-card vl-set-empty"), "settings-triggers-empty");
      empty.appendChild(icon("lpr"));
      empty.appendChild(
        make(
          "p",
          "",
          canEditTriggers()
            ? "No vehicle matches yet."
            : "No LPR triggers configured."
        )
      );
      nodes.push(empty);
    } else {
      const list = setTestId(make("div", "vl-set-card vl-set-list"), "settings-trigger-list");
      list.setAttribute("role", "list");
      state.triggers.list.forEach((trigger, index) => {
        list.appendChild(buildTriggerRow(trigger, index));
      });
      nodes.push(list);
    }

    if (canEditTriggers()) {
      nodes.push(buildTriggerForm());
    } else {
      formRefs = null;
    }
    return nodes;
  }

  function buildEventsNodes() {
    const nodes = [];
    nodes.push(
      make(
        "p",
        "vl-set-hint",
        "Use detection events to trigger Home Assistant automations."
      )
    );

    const card = setTestId(make("div", "vl-set-card"), "settings-events-reference");
    const facts = make("dl", "vl-set-facts");
    facts.appendChild(
      factRow("Event entity", "event.videoloft_event", {
        sub: "Default entity name",
      })
    );
    facts.appendChild(factRow("Bus event", "videoloft_event"));
    facts.appendChild(
      factRow("LPR sensor", "sensor.videoloft_lpr_matched_event", {

      })
    );
    const typeRow = make("div", "vl-set-fact");
    typeRow.appendChild(make("dt", "", "Event types"));
    const typeDd = make("dd");
    const typeChips = make("div", "vl-set-chips");
    for (const typeName of EVENT_TYPES) typeChips.appendChild(chip(typeName));
    typeDd.appendChild(typeChips);
    typeRow.appendChild(typeDd);
    facts.appendChild(typeRow);

    card.appendChild(facts);
    nodes.push(card);

    const examplesSection = make("section", "vl-set-section");
    examplesSection.setAttribute("aria-label", "Automation examples");
    const examplesHead = make("div", "vl-set-section-head");
    examplesHead.appendChild(make("h3", "vl-set-section-title", "Automation examples"));
    examplesSection.appendChild(examplesHead);
    examplesSection.appendChild(
      make(
        "p",
        "vl-set-hint",
        "Copy an example and customise it in Home Assistant."
      )
    );
    const examples = make("div", "vl-set-examples");
    const items = [
      {
        key: "sensor",
        title: "Vehicle matched",
        description:
          "Notify when a matching vehicle appears.",
        yaml: LPR_SENSOR_YAML,
      },
      {
        key: "bus",
        title: "Person detected",
        description:
          "Notify when a person is detected at a chosen camera.",
        yaml: EVENT_BUS_YAML,
      },
    ];
    for (const item of items) {
      const block = setTestId(make("article", "vl-set-example"), `settings-example-${item.key}`);
      const blockHead = make("div", "vl-set-example-header");
      blockHead.appendChild(make("h4", "vl-set-example-title", item.title));
      const pre = make("pre", "vl-set-codeblock");
      pre.tabIndex = 0;
      pre.setAttribute("aria-label", `${item.title} YAML example`);
      const code = make("code", "", item.yaml);
      pre.appendChild(code);
      const copy = buildCopyControl({
        key: item.key,
        text: item.yaml,
        defaultLabel: "Copy",
        testId: `copy-example-${item.key}`,
        feedbackTestId: `copy-feedback-${item.key}`,
        codeEl: code,
      });
      copy.btn.setAttribute("aria-label", `Copy ${item.title} automation example`);
      blockHead.appendChild(copy.wrap);
      const details = make("details", "vl-set-example-details");
      details.append(make("summary", "", "View YAML"), pre);
      block.append(blockHead, make("p", "vl-set-example-desc", item.description), details);
      examples.appendChild(block);
    }
    examplesSection.appendChild(examples);
    nodes.push(examplesSection);
    return nodes;
  }

  function buildPane() {
    const desktop = isDesktop();
    const activeSection = state.section || (desktop ? "integration" : null);
    const renderSection = activeSection || "integration";
    const pane = make("div", "vl-set-pane");
    const head = make("div", "vl-set-pane-head");

    const back = setTestId(make("button", "vl-set-back"), "settings-back");
    back.type = "button";
    back.setAttribute("aria-label", "Back to Settings");
    back.title = "Back to Settings";
    back.appendChild(icon("back"));
    back.addEventListener("click", () => closeSection());
    head.appendChild(back);

    const title = make("h2", "vl-set-pane-title", SECTION_TITLES[renderSection] || "Settings");
    title.tabIndex = -1;
    title.dataset.paneHeading = "true";
    head.appendChild(title);

    let value = "";
    if (renderSection === "cameras") {
      const count = state.model ? state.model.cameras.length : 0;
      value = `${count} camera${count === 1 ? "" : "s"}`;
    } else if (renderSection === "lpr") {
      if (state.triggers.status === "loaded") {
        const count = state.triggers.list.length;
        value = `${count} trigger${count === 1 ? "" : "s"}`;
      } else if (state.triggers.status === "error") value = "Unavailable";
    }
    if (value) head.appendChild(setTestId(make("span", "vl-set-pane-value", value), "settings-pane-value"));

    const refreshBtn = setTestId(make("button", "vl-set-iconbtn"), "settings-refresh");
    refreshBtn.type = "button";
    refreshBtn.setAttribute("aria-label", "Refresh settings data");
    refreshBtn.title = "Refresh settings data";
    const busy = state.status === "loading" || state.refreshing;
    refreshBtn.disabled = busy;
    refreshBtn.setAttribute("aria-busy", busy ? "true" : "false");
    refreshBtn.appendChild(icon("refresh"));
    refreshBtn.addEventListener("click", () => {
      if (state.status === "loading" || state.refreshing) return;
      loadAll({ mode: "refresh" });
    });
    head.appendChild(refreshBtn);

    const body = make("div", "vl-set-pane-body");
    if (renderSection === "integration") {
      for (const node of buildIntegrationPane()) body.appendChild(node);
    } else if (renderSection === "cameras") {
      for (const node of buildCamerasPane()) body.appendChild(node);
    } else if (renderSection === "lpr") {
      for (const node of buildLprNodes()) body.appendChild(node);
    } else if (renderSection === "events") {
      for (const node of buildEventsNodes()) body.appendChild(node);
    }
    pane.append(head, body);
    return pane;
  }

  function buildLoadingShell() {
    const wrap = make("div", "vl-set-skeleton-pane");
    wrap.setAttribute("role", "status");
    wrap.setAttribute("aria-busy", "true");
    wrap.appendChild(make("span", "vl-visually-hidden", "Loading settings"));

    const head = make("div", "vl-set-skeleton-head");
    head.setAttribute("aria-hidden", "true");
    head.append(
      make("span", "vl-set-skeleton-line"),
      make("span", "vl-set-skeleton-line vl-set-skeleton-line--short")
    );
    wrap.appendChild(head);
    for (let i = 0; i < 2; i += 1) {
      const card = make("div", "vl-set-skeleton-block vl-set-skeleton-card");
      card.setAttribute("aria-hidden", "true");
      for (let r = 0; r < 4; r += 1) {
        const row = make("div", "vl-set-skeleton-row");
        row.append(
          make("span", "vl-set-skeleton-line"),
          make("span", "vl-set-skeleton-line")
        );
        card.appendChild(row);
      }
      wrap.appendChild(card);
    }
    const pane = make("div", "vl-set-pane");
    pane.appendChild(wrap);

    const nav = make("div", "vl-set-nav vl-set-skeleton-nav");
    nav.setAttribute("aria-hidden", "true");
    nav.appendChild(make("div", "vl-set-skeleton-block"));
    for (let i = 0; i < 4; i += 1) {
      const item = make("div", "vl-set-skeleton-block");
      item.appendChild(make("span", "vl-set-skeleton-line"));
      nav.appendChild(item);
    }
    return [nav, pane];
  }

  function buildErrorShell() {
    const wrap = setTestId(make("div", "vl-set-state"), "settings-error");
    wrap.setAttribute("role", "alert");
    wrap.appendChild(icon("alert"));
    wrap.appendChild(make("h3", "vl-set-state-title", "Couldn't load settings"));
    wrap.appendChild(
      make("p", "vl-set-state-text", state.error || "The Videoloft settings request failed.")
    );
    const retry = setTestId(make("button", "vl-set-btn vl-set-btn--primary"), "settings-retry");
    retry.type = "button";
    retry.appendChild(icon("refresh"));
    retry.appendChild(make("span", "", "Try again"));
    retry.addEventListener("click", () => loadAll({ mode: "initial" }));
    wrap.appendChild(retry);
    return [wrap];
  }

  function buildShellNode() {
    const shell = make("div", "vl-set-shell");
    if (state.status === "idle" || state.status === "loading") {
      const nodes = buildLoadingShell();
      for (const node of nodes) shell.appendChild(node);
      return shell;
    }
    if (state.status === "error") {
      for (const node of buildErrorShell()) shell.appendChild(node);
      return shell;
    }
    const desktop = isDesktop();
    const activeNav = state.section || (desktop ? "integration" : null);
    const mobilePane = Boolean(state.section);
    root.dataset.mobilePane = mobilePane ? "true" : "false";
    shell.appendChild(buildNav(activeNav));
    shell.appendChild(buildPane());
    return shell;
  }

  function render() {
    if (destroyed) return;
    clearCopyControls();
    formRefs = null;
    const searchWasFocused = (() => {
      const el = getRootActiveElement();
      return Boolean(el && el.getAttribute && el.getAttribute("data-testid") === "settings-search");
    })();
    const mode =
      state.status === "idle" || state.status === "loading"
        ? "loading"
        : state.status === "error"
          ? "error"
          : "ready";
    root.dataset.mode = mode;
    if (mode === "loading") root.dataset.mobilePane = "true";
    const newShell = buildShellNode();
    const oldShell = shellHost.querySelector(".vl-set-shell");
    if (oldShell && oldShell.parentNode === shellHost) oldShell.replaceWith(newShell);
    else shellHost.replaceChildren(newShell);
    if (searchWasFocused) {
      const input = shellHost.querySelector('[data-testid="settings-search"]');
      if (input) {
        try {
          input.focus();
        } catch {
          /* ignore focus failure */
        }
      }
    }
  }

  function renderPaneOnly() {
    if (destroyed) return;
    if (state.status !== "loaded") {
      render();
      return;
    }
    clearCopyControls();
    formRefs = null;
    const oldPane = shellHost.querySelector(".vl-set-pane");
    if (!oldPane) {
      render();
      return;
    }
    const newPane = buildPane();
    oldPane.replaceWith(newPane);
    updateNavBadges();
  }

  function updateRefreshButton() {
    const btn = shellHost.querySelector('[data-testid="settings-refresh"]');
    if (!btn) return;
    const busy = state.status === "loading" || state.refreshing;
    btn.disabled = busy;
    btn.setAttribute("aria-busy", busy ? "true" : "false");
  }

  function focusPaneHeading() {
    const heading = shellHost.querySelector('[data-pane-heading="true"]');
    if (!heading) return;
    try {
      heading.focus({ preventScroll: true });
    } catch {
      heading.focus?.();
    }
  }

  function focusAfterTriggerChange(kind) {
    if (!active) return;
    const section = state.section || (isDesktop() ? "integration" : null);
    if (section !== "lpr") return;
    if (kind === "add") {
      const input = shellHost.querySelector('[data-testid="settings-trigger-camera"]');
      if (input) {
        try {
          input.focus();
        } catch {
          /* ignore focus failure */
        }
        return;
      }
    }
    const target =
      shellHost.querySelector('[data-action="delete"]') ||
      shellHost.querySelector('[data-action="toggle"]') ||
      shellHost.querySelector('[data-testid="settings-trigger-add"]') ||
      shellHost.querySelector('[data-testid="settings-refresh"]');
    if (target && !target.disabled) {
      try {
        target.focus();
      } catch {
        /* ignore focus failure */
      }
    }
  }

  function openSection(id, openerId = null) {
    if (destroyed) return;
    if (state.section === id) return;
    state.section = id;
    state.lastOpenerId = openerId;
    render();
    if (!isDesktop()) {
      const scrollport = root.closest(".vl-main");
      if (scrollport) scrollport.scrollTop = 0;
    }
    focusPaneHeading();
  }

  function closeSection() {
    if (destroyed) return;
    const openerId = state.lastOpenerId;
    state.section = null;
    state.lastOpenerId = null;
    render();
    if (openerId) {
      const opener = shellHost.querySelector(`[data-testid="settings-nav-${openerId}"]`);
      if (opener) {
        try {
          opener.focus({ preventScroll: true });
        } catch {
          /* ignore focus failure */
        }
      }
    }
  }

  /* Dialogs --------------------------------------------------------------- */

  function dialogFocusables() {
    if (!dialogEl) return [];
    return Array.from(
      dialogEl.querySelectorAll(
        'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
    ).filter((node) => !node.hidden && !node.closest("[hidden]"));
  }

  function onDialogKeydown(event) {
    if (!dialogCtx) return;
    if (event.key === "Escape") {
      event.preventDefault();
      if (!dialogCtx.busy) closeDialog(true);
      return;
    }
    if (event.key !== "Tab") return;
    const focusables = dialogFocusables();
    if (focusables.length === 0) {
      event.preventDefault();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const activeEl = getRootActiveElement();
    if (
      event.shiftKey &&
      (activeEl === first || !dialogEl.contains(activeEl))
    ) {
      event.preventDefault();
      last.focus();
    } else if (
      !event.shiftKey &&
      (activeEl === last || !dialogEl.contains(activeEl))
    ) {
      event.preventDefault();
      first.focus();
    }
  }

  function closeDialog(restoreFocus = true) {
    if (dialogKeydown) {
      document.removeEventListener("keydown", dialogKeydown, true);
      dialogKeydown = null;
    }
    const opener = dialogCtx ? dialogCtx.opener : null;
    if (dialogEl) {
      dialogEl.remove();
      dialogEl = null;
    }
    dialogRefs = null;
    dialogCtx = null;
    if (restoreFocus) {
      if (opener && opener.isConnected) {
        try {
          opener.focus();
        } catch {
          /* ignore focus failure */
        }
      } else {
        const fallback = shellHost.querySelector('[data-testid="settings-refresh"]');
        if (fallback && !fallback.disabled) {
          try {
            fallback.focus();
          } catch {
            /* ignore focus failure */
          }
        }
      }
    }
  }

  function buildDialogShell(kind, initialFocusTarget = "cancel") {
    const backdrop = setTestId(
      make("div", "vl-set-dialog-backdrop"),
      kind === "camera" ? "settings-camera-dialog" : "settings-delete-dialog"
    );
    const dialog = make(
      "div",
      kind === "camera" ? "vl-set-dialog vl-set-dialog--camera" : "vl-set-dialog"
    );
    dialog.setAttribute("role", kind === "camera" ? "dialog" : "alertdialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "vl-set-dialog-title");
    if (kind !== "camera") dialog.setAttribute("aria-describedby", "vl-set-dialog-desc");

    const handle = make("button", "vl-set-dialog-handle");
    handle.type = "button";
    handle.setAttribute("aria-label", "Close dialog");
    handle.addEventListener("click", () => {
      if (dialogCtx && dialogCtx.busy) return;
      closeDialog(true);
    });

    const head = make("div", "vl-set-dialog-head");
    const titleEl = make("h3", "", "");
    titleEl.id = "vl-set-dialog-title";
    const closeBtn = setTestId(make("button", "vl-set-iconbtn"), kind === "camera" ? "settings-camera-close" : "settings-delete-close");
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", kind === "camera" ? "Close camera details" : "Close delete dialog");
    closeBtn.title = "Close";
    closeBtn.appendChild(icon("close"));
    closeBtn.addEventListener("click", () => {
      if (dialogCtx && dialogCtx.busy) return;
      closeDialog(true);
    });
    head.append(titleEl, closeBtn);

    const body = make("div", "vl-set-dialog-body");
    const actions = make("div", "vl-set-dialog-actions");

    dialog.append(handle, head, body, actions);
    backdrop.appendChild(dialog);
    backdrop.addEventListener("click", (event) => {
      if (event.target !== backdrop) return;
      if (dialogCtx && dialogCtx.busy) return;
      closeDialog(true);
    });
    dialogEl = backdrop;
    return { backdrop, dialog, titleEl, closeBtn, body, actions, initialFocusTarget };
  }

  function openCameraDialog(camera, opener) {
    if (destroyed) return;
    closeDialog(false);
    const ctxObj = { kind: "camera", camera, opener, busy: false };
    dialogCtx = ctxObj;
    const shell = buildDialogShell("camera");
    shell.titleEl.textContent = camera.name;

    const statusLine = make("div", "vl-set-dialog-status");
    const dot = make("span", "vl-set-dot");
    dot.dataset.tone =
      camera.status === "online" ? "ok" : camera.status === "offline" ? "bad" : "neutral";
    dot.setAttribute("aria-hidden", "true");
    statusLine.append(dot, make("strong", "", statusLabel(camera.status)));
    const liveText = liveSummary(camera);
    if (liveText !== "Not reported") statusLine.appendChild(make("span", "", `Live: ${liveText}`));
    shell.body.appendChild(statusLine);

    const facts = make("dl", "vl-set-facts");
    const known = (label, value) => {
      if (hasText(value)) facts.appendChild(factRow(label, value));
    };
    const capability = (label, value) => {
      if (value !== null) facts.appendChild(factRow(label, capabilityState(value)));
    };
    known("Model", camera.model);
    known("Resolution", camera.resolution);
    known("Firmware", camera.firmware);
    capability("Cloud recording", camera.cloudRecording);
    if (camera.analytics === true && camera.analyticsScheme) {
      facts.appendChild(factRow("Analytics", camera.analyticsScheme));
    } else capability("Analytics", camera.analytics);
    capability("Number plate recognition", camera.lpr);
    if (camera.ptz === true) capability("PTZ", camera.ptz);
    if (camera.talkback === true) capability("Talkback", camera.talkback);
    capability("Audio", camera.audio);
    if (camera.tags.length) known("Tags", tagsLabel(camera.tags));
    if (facts.childElementCount) shell.body.appendChild(facts);
    const technical = make("details", "vl-set-example-details vl-set-card");
    technical.appendChild(make("summary", "", "Technical details"));
    const technicalFacts = make("dl", "vl-set-facts");
    if (camera.rom !== null) technicalFacts.appendChild(factRow("ROM feature", capabilityState(camera.rom)));
    if (camera.mainstreamLive !== null) technicalFacts.appendChild(factRow("Mainstream live", capabilityState(camera.mainstreamLive)));
    const entryId = camera.entryId || (state.model && state.model.entryId) || "";
    if (entryId) technicalFacts.appendChild(factRow("Entry", entryId));
    technicalFacts.appendChild(factRow("Camera ID", camera.uidd));
    technical.appendChild(technicalFacts);
    shell.body.appendChild(technical);

    const note = make("p", "vl-set-note vl-set-note--card");
    note.appendChild(icon("info"));
    note.appendChild(
      make(
        "span",
        "",
        "Change camera settings in the Videoloft app."
      )
    );
    shell.body.appendChild(note);

    const appHref = `https://app.videoloft.com/cameras/${encodeURIComponent(
      camera.uidd
    )}?uidd=${encodeURIComponent(camera.uidd)}`;
    const appLink = setTestId(make("a", "vl-set-btn vl-set-btn--primary"), "settings-camera-app-link");
    appLink.href = appHref;
    appLink.target = "_blank";
    appLink.rel = "noopener noreferrer";
    appLink.appendChild(icon("open"));
    appLink.appendChild(make("span", "", "Open Videoloft app"));
    shell.actions.append(appLink);

    dialogRefs = { ...shell, titleEl: shell.titleEl, closeBtn: shell.closeBtn };
    root.appendChild(shell.backdrop);
    dialogKeydown = onDialogKeydown;
    document.addEventListener("keydown", dialogKeydown, true);
    try {
      shell.closeBtn.focus();
    } catch {
      /* ignore focus failure */
    }
  }

  function updateDeleteDialogUi() {
    if (!dialogCtx || !dialogRefs) return;
    const busy = dialogCtx.busy === true;
    if (dialogRefs.closeBtn) dialogRefs.closeBtn.disabled = busy;
    if (dialogRefs.cancelBtn) dialogRefs.cancelBtn.disabled = busy;
    if (dialogRefs.confirmBtn) dialogRefs.confirmBtn.disabled = busy;
    if (dialogRefs.confirmBtn) {
      dialogRefs.confirmBtn.setAttribute("aria-busy", busy ? "true" : "false");
    }
    if (dialogRefs.confirmLabel) {
      dialogRefs.confirmLabel.textContent = busy ? "Deleting…" : "Delete trigger";
    }
    if (dialogRefs.errorEl) {
      if (dialogCtx.error) {
        dialogRefs.errorEl.textContent = dialogCtx.error;
        dialogRefs.errorEl.hidden = false;
      } else {
        dialogRefs.errorEl.textContent = "";
        dialogRefs.errorEl.hidden = true;
      }
    }
  }

  function openDeleteDialog(index, cameraName, opener) {
    if (destroyed) return;
    closeDialog(false);
    const ctxObj = { kind: "delete", index, cameraName, opener, busy: false, error: null };
    dialogCtx = ctxObj;
    const shell = buildDialogShell("delete");
    shell.titleEl.textContent = "Delete LPR trigger?";
    const desc = make(
      "p",
      "",
      `Delete the LPR trigger for ${cameraName}? This cannot be undone.`
    );
    desc.id = "vl-set-dialog-desc";
    const errorEl = setTestId(make("p", "vl-set-dialog-error"), "settings-delete-error");
    errorEl.setAttribute("role", "alert");
    errorEl.hidden = true;
    shell.body.append(desc, errorEl);

    const cancelBtn = setTestId(
      make("button", "vl-set-btn vl-set-btn--ghost", "Cancel"),
      "settings-delete-cancel"
    );
    cancelBtn.type = "button";
    cancelBtn.addEventListener("click", () => {
      if (dialogCtx && dialogCtx.busy) return;
      closeDialog(true);
    });
    const confirmBtn = setTestId(
      make("button", "vl-set-btn vl-set-btn--danger"),
      "settings-delete-confirm"
    );
    confirmBtn.type = "button";
    const confirmIcon = icon("trash");
    const confirmLabel = make("span", "", "Delete trigger");
    confirmBtn.append(confirmIcon, confirmLabel);
    confirmBtn.addEventListener("click", () => confirmDelete());
    shell.actions.append(cancelBtn, confirmBtn);

    dialogRefs = {
      ...shell,
      cancelBtn,
      confirmBtn,
      confirmLabel,
      errorEl,
    };
    root.appendChild(shell.backdrop);
    dialogKeydown = onDialogKeydown;
    document.addEventListener("keydown", dialogKeydown, true);
    updateDeleteDialogUi();
    try {
      cancelBtn.focus();
    } catch {
      /* ignore focus failure */
    }
  }

  /* Triggers data and actions --------------------------------------------- */

  function applyTriggersPayload(res) {
    if (!res || typeof res !== "object" || !Array.isArray(res.triggers)) return false;
    state.triggers.list = normalizeTriggers(res.triggers);
    if (Array.isArray(res.cameras)) {
      state.triggers.cameras = normalizeTriggerCameras(res.cameras);
    }
    if (typeof res.editable === "boolean") state.triggers.editable = res.editable;
    state.triggers.status = "loaded";
    return true;
  }

  async function handleToggle(index, enabled) {
    if (destroyed || state.triggers.busyToggleIndex !== null) return;
    if (!state.triggers.list[index]) return;
    if (!client || typeof client.setTriggerEnabled !== "function") return;
    state.triggers.busyToggleIndex = index;
    state.triggers.actionError = null;
    renderPaneOnly();
    let res;
    try {
      res = await client.setTriggerEnabled(index, enabled);
    } catch (err) {
      if (destroyed) return;
      state.triggers.busyToggleIndex = null;
      state.triggers.actionError = `Couldn't update trigger: ${errorText(err)}`;
      renderPaneOnly();
      focusAfterTriggerChange("toggle");
      return;
    }
    if (destroyed) return;
    state.triggers.busyToggleIndex = null;
    if (applyTriggersPayload(res)) {
      render();
      focusAfterTriggerChange("toggle");
    } else {
      await reloadTriggers();
    }
  }

  async function confirmDelete() {
    const ctxObj = dialogCtx;
    if (!ctxObj || ctxObj.busy) return;
    if (!client || typeof client.deleteTrigger !== "function") return;
    ctxObj.busy = true;
    ctxObj.error = null;
    updateDeleteDialogUi();
    let res;
    try {
      res = await client.deleteTrigger(ctxObj.index);
    } catch (err) {
      if (destroyed) return;
      ctxObj.busy = false;
      ctxObj.error = `Couldn't delete trigger: ${errorText(err)}`;
      if (dialogCtx === ctxObj) updateDeleteDialogUi();
      return;
    }
    if (destroyed) return;
    const applied = applyTriggersPayload(res);
    if (dialogCtx === ctxObj) closeDialog(false);
    if (applied) {
      state.triggers.actionError = null;
      render();
      focusAfterTriggerChange("delete");
    } else {
      await reloadTriggers();
    }
  }

  async function reloadTriggers() {
    if (destroyed) return;
    if (!client || typeof client.listTriggers !== "function") {
      state.triggers.status = "error";
      state.triggers.error = "LPR triggers are unavailable.";
      if (state.status === "loaded") render();
      return;
    }
    const seq = ++state.triggers.seq;
    state.triggers.status = "loading";
    state.triggers.error = null;
    if (state.status === "loaded") renderPaneOnly();
    let res;
    try {
      res = await client.listTriggers();
      if (destroyed || seq !== state.triggers.seq) return;
      if (!res || typeof res !== "object" || !Array.isArray(res.triggers)) {
        throw new Error("Unexpected response from Home Assistant.");
      }
      state.triggers.list = normalizeTriggers(res.triggers);
      state.triggers.cameras = normalizeTriggerCameras(res.cameras);
      state.triggers.editable = res.editable === true;
      state.triggers.status = "loaded";
      state.triggers.error = null;
    } catch (err) {
      if (destroyed || seq !== state.triggers.seq) return;
      state.triggers.status = "error";
      state.triggers.error = errorText(err);
    }
    if (state.status === "loaded") {
      renderPaneOnly();
      updateNavBadges();
    }
  }

  /* Initial / refresh load ------------------------------------------------ */

  async function fetchTriggerSnapshot() {
    if (!client || typeof client.listTriggers !== "function") {
      return { ok: false, error: "LPR triggers are unavailable." };
    }
    try {
      const res = await client.listTriggers();
      if (!res || typeof res !== "object" || !Array.isArray(res.triggers)) {
        return { ok: false, error: "Unexpected response from Home Assistant." };
      }
      return {
        ok: true,
        list: normalizeTriggers(res.triggers),
        cameras: normalizeTriggerCameras(res.cameras),
        editable: res.editable === true,
      };
    } catch (err) {
      return { ok: false, error: errorText(err) };
    }
  }

  async function loadAll({ mode = "initial" } = {}) {
    if (destroyed) return;
    const seq = ++state.seq;
    const background = mode === "refresh" && state.status === "loaded";
    if (background) {
      if (state.refreshing) return;
      state.refreshing = true;
      state.triggers.actionError = null;
      updateRefreshButton();
    } else {
      state.status = "loading";
      state.error = null;
      state.refreshing = false;
      render();
    }

    let refreshedState = null;
    if (mode === "refresh" && client && typeof client.refresh === "function") {
      try {
        refreshedState = await client.refresh();
      } catch (err) {
        if (destroyed || seq !== state.seq) return;
        state.refreshing = false;
        const message = errorText(err);
        if (state.status === "loaded") {
          notify(`Couldn't refresh settings: ${message}`, "error");
          updateRefreshButton();
        } else {
          state.status = "error";
          state.error = message;
          render();
        }
        return;
      }
      if (destroyed || seq !== state.seq) return;
    }

    const dashboardPromise =
      client && typeof client.getDashboard === "function"
        ? client
            .getDashboard()
            .then((raw) =>
              raw && typeof raw === "object" && !Array.isArray(raw) ? raw : null
            )
            .catch(() => null)
        : Promise.resolve(null);

    let stateData = refreshedState && typeof refreshedState === "object" && !Array.isArray(refreshedState)
      ? refreshedState
      : null;
    let stateError = null;
    if (!stateData) {
      if (client && typeof client.getState === "function") {
        try {
          stateData = await client.getState();
        } catch (err) {
          stateError = err;
        }
        if (destroyed || seq !== state.seq) return;
      }
      if (!stateData && typeof ctx.getState === "function") {
        try {
          stateData = ctx.getState();
        } catch (err) {
          stateError = stateError || err;
        }
      }
    }

    const [dashboardRaw, triggerResult] = await Promise.all([
      dashboardPromise,
      fetchTriggerSnapshot(),
    ]);
    if (destroyed || seq !== state.seq) return;

    const hasState = stateData && typeof stateData === "object" && !Array.isArray(stateData);
    if (!hasState && !dashboardRaw) {
      state.refreshing = false;
      const message = errorText(
        stateError || new Error("Videoloft returned an unexpected response.")
      );
      if (state.status === "loaded" && state.model) {
        notify(`Couldn't refresh settings: ${message}`, "error");
        render();
      } else {
        state.status = "error";
        state.error = message;
        render();
      }
      return;
    }

    const effectiveState = hasState
      ? stateData
      : {
          entry_id: dashboardRaw.entry_id || null,
          entries: [],
          user: {},
          cameras: Array.isArray(dashboardRaw.cameras) ? dashboardRaw.cameras : [],
          capabilities: null,
        };

    state.stateData = effectiveState;
    state.dashboardRaw = dashboardRaw;
    state.model = buildModel(effectiveState, dashboardRaw);
    state.status = "loaded";
    state.error = null;
    state.refreshing = false;

    if (triggerResult.ok) {
      state.triggers.list = triggerResult.list;
      state.triggers.cameras = triggerResult.cameras;
      state.triggers.editable = triggerResult.editable;
      state.triggers.status = "loaded";
      state.triggers.error = null;
    } else if (state.triggers.status === "loaded") {
      state.triggers.actionError = `Couldn't refresh LPR triggers: ${triggerResult.error}`;
    } else {
      state.triggers.status = "error";
      state.triggers.error = triggerResult.error;
    }
    state.triggers.busyToggleIndex = null;
    state.triggers.adding = false;
    render();
  }

  render();

  return {
    element: root,
    activate() {
      if (destroyed) return;
      active = true;
      if (state.status === "idle" || state.status === "error") {
        return loadAll({ mode: "initial" });
      }
      if (state.status === "loaded") render();
    },
    deactivate() {
      active = false;
      clearAllTimers();
      closeDialog(false);
    },
    setSelection() {
      /* Settings shows account-level cameras and is not filtered by the sidebar. */
    },
    refresh() {
      if (destroyed) return;
      if (state.status === "loading") return;
      return loadAll({ mode: "refresh" });
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      active = false;
      state.seq += 1;
      state.triggers.seq += 1;
      clearAllTimers();
      closeDialog(false);
      formRefs = null;
      root.remove();
    },
  };
}
