/**
 * Videoloft Automations view for the Home Assistant custom panel.
 *
 * Self-contained ES module exporting `createAutomationsView(client, ctx)`.
 * View interface:
 *   {element, activate(), deactivate(), setSelection(uidds|null), refresh(), destroy()}
 *
 * Manages LPR triggers through the authenticated client and provides copyable
 * Home Assistant automation YAML examples. Trigger form data and plates are
 * never logged.
 */

const STYLE_ID = "vl-automations-styles";
const SETTINGS_URL = "/config/integrations/integration/videoloft";
const SUCCESS_MESSAGE_MS = 6000;
const COPY_FEEDBACK_MS = 3500;

const ICONS = {
  refresh:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 0 0-14.6-4.4L4 8"/><path d="M4 4v4h4"/><path d="M4 13a8 8 0 0 0 14.6 4.4L20 16"/><path d="M20 20v-4h-4"/></svg>',
  settings:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3.2"/><path d="M19.4 13.5a7.6 7.6 0 0 0 0-3l1.8-1.3-2-3.4-2.1.9a7.8 7.8 0 0 0-2.6-1.5L14.2 3h-4l-.3 2.2a7.8 7.8 0 0 0-2.6 1.5L5.2 5.8 3.2 9.2l1.8 1.3a7.6 7.6 0 0 0 0 3l-1.8 1.3 2 3.4 2.1-.9a7.8 7.8 0 0 0 2.6 1.5l.3 2.2h4l.3-2.2a7.8 7.8 0 0 0 2.6-1.5l2.1.9 2-3.4-1.8-1.3Z"/></svg>',
  info:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 11v5"/><circle cx="12" cy="8" r="0.8" fill="currentColor" stroke="none"/></svg>',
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
  lpr:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="7" width="17" height="10" rx="2"/><path d="M7 11h4M7 14h10"/></svg>',
  close:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  search:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.2 4.2"/></svg>',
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

const AUTOMATIONS_CSS = `
.vl-automations {
  --au-bg: var(--vl-bg, var(--primary-background-color, #f4f4f4));
  --au-surface: var(--vl-surface, var(--card-background-color, var(--ha-card-background, #ffffff)));
  --au-text: var(--vl-text, var(--primary-text-color, #212121));
  --au-text-2: var(--vl-text-2, var(--secondary-text-color, #5c5c5c));
  --au-text-3: var(--vl-text-3, var(--disabled-text-color, #8a8a8a));
  --au-input: color-mix(in oklab, var(--au-bg) 97.5%, var(--au-text));
  --au-surface-2: color-mix(in oklab, var(--au-surface) 96%, var(--au-text));
  --au-surface-3: color-mix(in oklab, var(--au-surface) 92%, var(--au-text));
  --au-line: var(--vl-line, var(--divider-color, color-mix(in oklab, var(--au-text) 10%, transparent)));
  --au-line-soft: color-mix(in oklab, var(--au-text) 5%, transparent);
  --au-line-strong: var(--vl-line-strong, var(--ha-card-border-color, color-mix(in oklab, var(--au-text) 18%, transparent)));
  --au-accent: var(--vl-accent, var(--primary-color, var(--accent-color, #03a9f4)));
  --au-accent-soft: color-mix(in oklab, var(--au-accent) 16%, transparent);
  --au-on-accent: var(--vl-on-accent, var(--text-primary-color, #ffffff));
  --au-hover: color-mix(in oklab, var(--au-text) 5%, transparent);
  --au-press: color-mix(in oklab, var(--au-text) 9%, transparent);
  --au-select: color-mix(in oklab, var(--au-text) 8%, transparent);
  --au-error: var(--vl-error, var(--error-color, #c62828));
  --au-success: var(--vl-success, var(--success-color, #2e7d32));
  --au-float: var(--ha-dialog-surface-background-color, color-mix(in oklab, var(--au-bg) 94%, var(--au-text)));
  --au-shadow-float: var(--vl-shadow, 0 14px 32px -18px rgb(0 0 0 / 75%), 0 2px 10px -4px rgb(0 0 0 / 35%), 0 0 0 1px var(--au-line));
  --au-shadow-control: inset 0 1px rgb(255 255 255 / 6%);
  --au-font: var(--vl-font, var(--ha-font-family-body, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif));
  --au-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  --au-scrim: var(--dialog-backdrop-color, rgb(0 0 0 / 62%));
  --au-ease: cubic-bezier(0.32, 0.72, 0, 1);
  --au-dur-fast: 120ms;
  --au-dur: 170ms;
  --au-r-control: 8px;
  --au-r-thumb: 10px;
  --au-r-card: 12px;
  --au-r-sheet: 18px;

  display: block;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  box-sizing: border-box;
  color: var(--au-text);
  font-family: var(--au-font);
  font-size: 13px;
  font-weight: 450;
  line-height: 1.45;
  -webkit-font-smoothing: antialiased;
}
.vl-automations *,
.vl-automations *::before,
.vl-automations *::after { box-sizing: border-box; }
.vl-automations [hidden] { display: none !important; }
.vl-automations .vl-icon { display: inline-flex; align-items: center; justify-content: center; flex: 0 0 auto; width: 18px; height: 18px; }
.vl-automations .vl-icon svg { display: block; width: 100%; height: 100%; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; }
.vl-automations button,
.vl-automations input,
.vl-automations select,
.vl-automations a { font: inherit; color: inherit; }
.vl-automations button { -webkit-tap-highlight-color: transparent; }
.vl-automations button:focus-visible,
.vl-automations input:focus-visible,
.vl-automations select:focus-visible,
.vl-automations a:focus-visible,
.vl-automations pre:focus-visible { outline: 2px solid var(--au-accent); outline-offset: 2px; }
.vl-automations .vl-visually-hidden {
  position: absolute !important;
  width: 1px; height: 1px;
  padding: 0; margin: -1px;
  overflow: hidden; clip-path: inset(50%);
  white-space: nowrap; border: 0;
}

.vl-automations .vl-automations-inner {
  width: 100%;
  max-width: 920px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}

/* Header ------------------------------------------------------------------ */
.vl-automations .vl-automations-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-width: 0;
}
.vl-automations .vl-automations-title {
  margin: 0;
  color: var(--au-text);
  font-size: 20px;
  font-weight: 620;
  letter-spacing: -0.02em;
  line-height: 1.2;
}
.vl-automations .vl-automations-header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
}
.vl-automations .vl-icon-btn {
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 36px;
  height: 36px;
  min-height: 36px;
  padding: 0;
  border: 0;
  border-radius: var(--au-r-control);
  background: transparent;
  color: var(--au-text-2);
  cursor: pointer;
  transition: background-color var(--au-dur-fast) var(--au-ease), color var(--au-dur-fast) var(--au-ease), scale var(--au-dur-fast) var(--au-ease);
}
.vl-automations .vl-icon-btn .vl-icon { width: 18px; height: 18px; }
.vl-automations .vl-icon-btn .vl-icon svg { stroke-width: 1.6; }
@media (hover: hover) and (pointer: fine) {
  .vl-automations .vl-icon-btn:hover:not(:disabled) { background: var(--au-hover); color: var(--au-text); }
}
.vl-automations .vl-icon-btn:active:not(:disabled) { background: var(--au-press); scale: 0.97; }
.vl-automations .vl-icon-btn:disabled { opacity: 0.4; cursor: default; }
.vl-automations .vl-icon-btn[aria-busy="true"] .vl-icon { animation: vl-automations-spin 0.9s linear infinite; }
.vl-automations .vl-icon-btn--danger:hover:not(:disabled) {
  color: var(--au-error);
  background: color-mix(in oklab, var(--au-error) 12%, transparent);
}
.vl-automations .vl-settings-link { height: 36px; min-height: 36px; padding: 0 12px; font-size: 13px; }
.vl-automations .vl-settings-link .vl-icon { width: 15px; height: 15px; }

/* Buttons: tonal, 8px radius, one accent action -------------------------- */
.vl-automations .vl-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 36px;
  padding: 0 14px;
  border: 0;
  border-radius: var(--au-r-control);
  background: var(--au-surface-2);
  box-shadow: 0 0 0 1px var(--au-line-strong), var(--au-shadow-control);
  color: var(--au-text);
  font-size: 13px;
  font-weight: 550;
  line-height: 1.2;
  text-decoration: none;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color var(--au-dur-fast) var(--au-ease), color var(--au-dur-fast) var(--au-ease), scale var(--au-dur-fast) var(--au-ease);
}
@media (hover: hover) and (pointer: fine) {
  .vl-automations .vl-button:hover:not(:disabled) { background: var(--au-surface-3); }
}
.vl-automations .vl-button:active:not(:disabled) { scale: 0.97; }
.vl-automations .vl-button:disabled { opacity: 0.5; cursor: default; }
.vl-automations .vl-button .vl-icon { width: 14px; height: 14px; }
.vl-automations .vl-button--primary {
  background: var(--au-accent);
  box-shadow: none;
  color: var(--au-on-accent);
}
@media (hover: hover) and (pointer: fine) {
  .vl-automations .vl-button--primary:hover:not(:disabled) { background: color-mix(in oklab, var(--au-accent) 88%, var(--au-text)); }
}
.vl-automations .vl-button--primary:active:not(:disabled) { background: color-mix(in oklab, var(--au-accent) 90%, var(--au-text)); }
.vl-automations .vl-button--ghost,
.vl-automations .vl-button--quiet {
  padding: 0 10px;
  background: transparent;
  box-shadow: none;
  color: var(--au-text-2);
}
@media (hover: hover) and (pointer: fine) {
  .vl-automations .vl-button--ghost:hover:not(:disabled),
  .vl-automations .vl-button--quiet:hover:not(:disabled) { background: var(--au-hover); color: var(--au-text); }
}
.vl-automations .vl-button--danger {
  background: var(--au-bg);
  box-shadow: inset 0 0 0 1px var(--au-error);
  color: var(--au-text);
}
@media (hover: hover) and (pointer: fine) {
  .vl-automations .vl-button--danger:hover:not(:disabled) { background: var(--au-hover); }
}
.vl-automations .vl-button--small { min-height: 32px; padding: 0 10px; font-size: 12px; }
@media (pointer: coarse) {
  .vl-automations .vl-button { min-height: 44px; }
  .vl-automations .vl-button--small { min-height: 44px; }
}

/* Read-only notice -------------------------------------------------------- */
.vl-automations .vl-automations-readonly {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  min-width: 0;
  padding: 10px 14px;
  border-radius: var(--au-r-card);
  background: var(--au-surface);
  box-shadow: 0 0 0 1px var(--au-line);
  color: var(--au-text-2);
  font-size: 13px;
  line-height: 1.5;
}
.vl-automations .vl-automations-readonly .vl-icon { width: 16px; height: 16px; margin-top: 2px; }

/* Search field ------------------------------------------------------------ */
.vl-automations .vl-automations-search {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  max-width: 360px;
  min-width: 0;
  height: 36px;
  padding: 0 10px;
  border-radius: var(--au-r-control);
  background: var(--au-input);
  box-shadow: 0 0 0 1px var(--au-line-strong);
  color: var(--au-text-3);
  cursor: text;
  transition: box-shadow var(--au-dur-fast) ease-out;
}
@media (hover: hover) and (pointer: fine) {
  .vl-automations .vl-automations-search:hover:not(:focus-within) { box-shadow: 0 0 0 1px color-mix(in oklab, var(--au-text) 24%, transparent); }
}
.vl-automations .vl-automations-search:focus-within {
  box-shadow: 0 0 0 1px var(--au-accent), 0 0 0 4px var(--au-accent-soft);
  color: var(--au-text-2);
}
.vl-automations .vl-automations-search > .vl-icon { width: 15px; height: 15px; }
.vl-automations .vl-automations-search input {
  flex: 1 1 auto;
  width: 100%;
  min-width: 0;
  height: 100%;
  min-height: 0;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 0;
  outline: none;
  box-shadow: none;
  background: transparent;
  color: var(--au-text);
  font-size: 13px;
  appearance: none;
}
.vl-automations .vl-automations-search input:focus-visible { outline: none; }
.vl-automations .vl-automations-search input::placeholder { color: var(--au-text-3); opacity: 1; }
.vl-automations .vl-automations-search input::-webkit-search-cancel-button { display: none; }
.vl-automations .vl-automations-search-clear {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 0;
  border-radius: var(--au-r-control);
  background: transparent;
  color: var(--au-text-2);
  cursor: pointer;
}
.vl-automations .vl-automations-search-clear:hover { background: var(--au-hover); color: var(--au-text); }
.vl-automations .vl-automations-search-clear .vl-icon { width: 14px; height: 14px; }

/* Sections and cards ------------------------------------------------------ */
.vl-automations .vl-section {
  display: grid;
  align-content: start;
  gap: 8px;
  min-width: 0;
}
.vl-automations .vl-section-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  min-height: 20px;
  min-width: 0;
  padding: 0 2px;
}
.vl-automations .vl-section-title {
  margin: 0;
  color: var(--au-text);
  font-size: 13px;
  font-weight: 620;
  line-height: 1.4;
}
.vl-automations .vl-section-aside {
  color: var(--au-text-3);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.vl-automations .vl-section-hint {
  margin: 0;
  padding: 0 2px;
  color: var(--au-text-2);
  font-size: 12px;
  line-height: 1.5;
}
.vl-automations .vl-card {
  min-width: 0;
  overflow: hidden;
  border-radius: var(--au-r-card);
  background: var(--au-surface);
  box-shadow: 0 0 0 1px var(--au-line);
}

/* Trigger rows ------------------------------------------------------------ */
.vl-automations .vl-automations-list { display: flex; flex-direction: column; min-width: 0; }
.vl-automations .vl-trigger-row {
  position: relative;
  display: grid;
  grid-template-columns: 20px minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
  min-height: 60px;
  min-width: 0;
  padding: 10px 8px 10px 14px;
}
.vl-automations .vl-trigger-row + .vl-trigger-row { border-top: 1px solid var(--au-line-soft); }
.vl-automations .vl-trigger-icon { display: inline-grid; place-items: center; color: var(--au-text-2); }
.vl-automations .vl-trigger-icon .vl-icon { width: 20px; height: 20px; }
.vl-automations .vl-trigger-copy { display: grid; gap: 2px; min-width: 0; }
.vl-automations .vl-trigger-name {
  margin: 0;
  color: var(--au-text);
  font-size: 13px;
  font-weight: 550;
  line-height: 1.35;
  overflow-wrap: anywhere;
}
.vl-automations .vl-trigger-fields {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 3px 8px;
  min-width: 0;
  color: var(--au-text-2);
  font-size: 12px;
  line-height: 1.45;
}
.vl-automations .vl-trigger-field { min-width: 0; overflow-wrap: anywhere; }
.vl-automations .vl-trigger-plate {
  display: inline-flex;
  align-items: center;
  padding: 0 5px;
  border-radius: 4px;
  background: var(--au-select);
  color: var(--au-text);
  font-family: var(--au-mono);
  font-size: 12px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.vl-automations .vl-trigger-controls {
  display: flex;
  align-items: center;
  gap: 2px;
  justify-self: end;
}
.vl-automations .vl-trigger-status { padding: 0 6px; color: var(--au-text-2); font-size: 12px; }
.vl-automations .vl-automations-switch {
  display: inline-grid;
  place-items: center;
  width: 44px;
  height: 44px;
  flex: none;
  padding: 0;
  border: 0;
  border-radius: var(--au-r-control);
  background: transparent;
  cursor: pointer;
}
.vl-automations .vl-automations-switch:disabled { opacity: 0.5; cursor: default; }
.vl-automations .vl-automations-switch-track {
  position: relative;
  display: block;
  width: 40px;
  height: 24px;
  border-radius: 999px;
  background: var(--au-surface-3);
  box-shadow: inset 0 0 0 1px var(--au-line-strong);
  transition: background-color var(--au-dur-fast) var(--au-ease), box-shadow var(--au-dur-fast) var(--au-ease);
}
.vl-automations .vl-automations-switch-track::after {
  content: "";
  position: absolute;
  top: 3px;
  left: 3px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: var(--au-text-2);
  transition: transform var(--au-dur-fast) var(--au-ease), background-color var(--au-dur-fast) var(--au-ease);
}
.vl-automations .vl-automations-switch[aria-checked="true"] .vl-automations-switch-track {
  background: var(--au-accent);
  box-shadow: none;
}
.vl-automations .vl-automations-switch[aria-checked="true"] .vl-automations-switch-track::after {
  transform: translateX(16px);
  background: var(--au-bg);
}
.vl-automations .vl-automations-switch[aria-busy="true"] .vl-automations-switch-track { opacity: 0.65; }

/* Banners, empty and error states ----------------------------------------- */
.vl-automations .vl-automations-banner {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin: 10px 10px 0;
  padding: 10px 12px;
  border-radius: var(--au-r-control);
  background: color-mix(in oklab, var(--au-error) 9%, var(--au-surface));
  box-shadow: 0 0 0 1px color-mix(in oklab, var(--au-error) 35%, var(--au-line));
  color: var(--au-text);
  font-size: 12px;
  line-height: 1.45;
}
.vl-automations .vl-automations-banner .vl-icon { width: 16px; height: 16px; margin-top: 1px; color: var(--au-error); }
.vl-automations .vl-automations-banner-text { flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; }
.vl-automations .vl-automations-banner .vl-button { flex: none; }
.vl-automations .vl-automations-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 28px 16px;
  color: var(--au-text-2);
  font-size: 13px;
  line-height: 1.5;
  text-align: center;
}
.vl-automations .vl-automations-empty .vl-icon { width: 24px; height: 24px; opacity: 0.7; }
.vl-automations .vl-automations-empty p { margin: 0; max-width: 32rem; }
.vl-automations .vl-automations-error-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  min-height: 220px;
  padding: 32px 16px;
  color: var(--au-text-2);
  font-size: 13px;
  line-height: 1.5;
  text-align: center;
}
.vl-automations .vl-automations-error-state .vl-icon { width: 24px; height: 24px; color: var(--au-error); }
.vl-automations .vl-automations-error-title {
  margin: 0;
  color: var(--au-text);
  font-size: 15px;
  font-weight: 620;
  line-height: 1.4;
}
.vl-automations .vl-automations-error-state p { margin: 0; max-width: 32rem; }
.vl-automations .vl-automations-error-detail { color: var(--au-text-2); overflow-wrap: anywhere; }
.vl-automations .vl-automations-error-state .vl-button { margin-top: 2px; }

/* Loading skeleton -------------------------------------------------------- */
.vl-automations .vl-automations-loading { display: flex; flex-direction: column; min-width: 0; }
.vl-automations .vl-automations-skeleton {
  display: grid;
  grid-template-columns: 20px minmax(0, 1fr) 40px;
  align-items: center;
  gap: 12px;
  min-height: 60px;
  padding: 12px 14px;
  animation: vl-automations-pulse 1.4s ease-in-out infinite alternate;
}
.vl-automations .vl-automations-skeleton + .vl-automations-skeleton { border-top: 1px solid var(--au-line-soft); }
.vl-automations .vl-skeleton-icon { width: 20px; height: 20px; border-radius: 4px; background: var(--au-surface-3); }
.vl-automations .vl-skeleton-copy { display: grid; gap: 6px; min-width: 0; }
.vl-automations .vl-skeleton-line { width: 42%; max-width: 180px; height: 12px; border-radius: 4px; background: var(--au-surface-3); }
.vl-automations .vl-skeleton-line--short { width: 28%; height: 11px; }
.vl-automations .vl-skeleton-switch { width: 40px; height: 24px; border-radius: 999px; background: var(--au-surface-3); }

/* Add trigger form -------------------------------------------------------- */
.vl-automations .vl-automations-form {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
  padding: 16px 14px;
}
.vl-automations .vl-automations-form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  min-width: 0;
}
.vl-automations .vl-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  color: var(--au-text-2);
  font-size: 12px;
  line-height: 1.4;
}
.vl-automations .vl-field input,
.vl-automations .vl-field select {
  width: 100%;
  min-width: 0;
  min-height: 36px;
  padding: 0 10px;
  border: 1px solid var(--au-line-strong);
  border-radius: var(--au-r-control);
  background: var(--au-input);
  color: var(--au-text);
  font-size: 13px;
  transition: border-color var(--au-dur-fast) var(--au-ease);
}
.vl-automations .vl-field select {
  appearance: none;
  padding-right: 30px;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='%238a8f98' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m4 6 4 4 4-4'/%3E%3C/svg%3E");
  background-position: right 9px center;
  background-repeat: no-repeat;
  background-size: 14px;
  cursor: pointer;
}
.vl-automations .vl-field input:hover:not(:focus),
.vl-automations .vl-field select:hover:not(:focus) { border-color: color-mix(in oklab, var(--au-text) 24%, transparent); }
.vl-automations .vl-field input:focus-visible,
.vl-automations .vl-field select:focus-visible { border-color: var(--au-accent); outline-offset: 0; }
.vl-automations .vl-field input::placeholder { color: var(--au-text-3); opacity: 1; }
.vl-automations .vl-field input[aria-invalid="true"],
.vl-automations .vl-field select[aria-invalid="true"] { border-color: var(--au-error); }
.vl-automations .vl-automations-form-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 12px;
  min-width: 0;
}
.vl-automations .vl-automations-form-helper {
  flex: 1 1 200px;
  margin: 0;
  color: var(--au-text-2);
  font-size: 12px;
  line-height: 1.5;
}
.vl-automations .vl-automations-form-message {
  margin: 0;
  font-size: 12px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.vl-automations .vl-automations-form-error { color: var(--au-error); }
.vl-automations .vl-automations-form-success { color: var(--au-success); }

/* Automation examples ----------------------------------------------------- */
.vl-automations .vl-automations-examples { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.vl-automations .vl-automation-example {
  min-width: 0;
  overflow: hidden;
  border-radius: var(--au-r-card);
  background: var(--au-surface);
  box-shadow: 0 0 0 1px var(--au-line);
}
.vl-automations .vl-automation-example-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 10px 4px 14px;
}
.vl-automations .vl-automation-example-title {
  margin: 0;
  color: var(--au-text);
  font-size: 13px;
  font-weight: 550;
  line-height: 1.35;
}
.vl-automations .vl-automation-example-copywrap {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  min-width: 0;
}
.vl-automations .vl-automation-copy-feedback { color: var(--au-text-2); font-size: 12px; }
.vl-automations .vl-automation-example-desc {
  margin: 0;
  padding: 0 14px 12px;
  color: var(--au-text-2);
  font-size: 12px;
  line-height: 1.5;
}
.vl-automations .vl-automation-code {
  margin: 0;
  padding: 12px 14px;
  border-top: 1px solid var(--au-line-soft);
  background: var(--code-editor-background-color, var(--au-input));
  color: var(--au-text);
  font-family: var(--au-mono);
  font-size: 12px;
  line-height: 1.55;
  overflow-x: auto;
  max-width: 100%;
  tab-size: 2;
}
.vl-automations .vl-automation-code code { font: inherit; white-space: pre; color: inherit; background: transparent; padding: 0; }
.vl-automations .vl-automation-event-note {
  margin: 0;
  padding: 0 2px;
  color: var(--au-text-3);
  font-size: 12px;
  line-height: 1.5;
}

/* Delete dialog ----------------------------------------------------------- */
.vl-automations .vl-automations-dialog-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1300;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  overflow-y: auto;
  background: var(--au-scrim);
  animation: vl-automations-fade-in var(--au-dur-fast) var(--au-ease);
}
.vl-automations .vl-automations-dialog {
  display: flex;
  flex-direction: column;
  width: min(440px, calc(100vw - 48px));
  max-height: min(640px, calc(100dvh - 48px));
  overflow: hidden;
  border: 1px solid var(--au-line);
  border-radius: 16px;
  background: var(--au-float);
  color: var(--au-text);
  box-shadow: var(--au-shadow-float);
  animation: vl-automations-dialog-in var(--au-dur) var(--au-ease);
}
.vl-automations .vl-automations-dialog-handle { display: none; }
.vl-automations .vl-automations-dialog-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 8px 8px 16px;
  min-width: 0;
}
.vl-automations .vl-automations-dialog h3 {
  margin: 0;
  font-size: 15px;
  font-weight: 620;
  line-height: 1.3;
}
.vl-automations .vl-automations-dialog-head .vl-icon-btn { width: 44px; height: 44px; min-height: 44px; }
.vl-automations .vl-automations-dialog-body {
  display: grid;
  gap: 12px;
  align-content: start;
  min-height: 0;
  padding: 8px 16px 16px;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.vl-automations .vl-automations-dialog p { margin: 0; color: var(--au-text-2); font-size: 13px; line-height: 1.5; }
.vl-automations .vl-automations-dialog-error { color: var(--au-error); font-size: 12px !important; overflow-wrap: anywhere; }
.vl-automations .vl-automations-dialog-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 16px;
  padding-bottom: max(12px, env(safe-area-inset-bottom, 0px));
  border-top: 1px solid var(--au-line);
}
.vl-automations .vl-automations-dialog-actions .vl-button { min-height: 44px; }
@media (min-width: 900px) {
  .vl-automations .vl-automations-dialog h3 { font-size: 17px; }
}

@media (max-width: 720px) {
  .vl-automations .vl-icon-btn { width: 44px; height: 44px; min-height: 44px; }
  .vl-automations .vl-settings-link { width: 44px; height: 44px; min-height: 44px; padding: 0; }
  .vl-automations .vl-settings-link .vl-button-label,
  .vl-automations .vl-button-label {
    position: absolute !important;
    width: 1px; height: 1px;
    margin: -1px; padding: 0;
    overflow: hidden; clip-path: inset(50%);
    white-space: nowrap; border: 0;
  }
  .vl-automations .vl-automations-search { height: 44px; max-width: 420px; }
  .vl-automations .vl-automations-search input { font-size: 16px; }
  .vl-automations .vl-automations-search-clear { width: 44px; height: 44px; margin-right: -8px; }
  .vl-automations .vl-field input,
  .vl-automations .vl-field select { min-height: 44px; font-size: 16px; }
  .vl-automations .vl-button,
  .vl-automations .vl-button--small { min-height: 44px; }
  .vl-automations .vl-button--small { padding: 0 12px; }
  .vl-automations .vl-trigger-row { padding: 10px 4px 10px 14px; }
}
@media (max-width: 600px) {
  .vl-automations .vl-automations-search { max-width: none; }
  .vl-automations .vl-automations-form-grid { grid-template-columns: 1fr; }
  .vl-automations .vl-automations-dialog-backdrop { align-items: flex-end; padding: 0; overflow: hidden; }
  .vl-automations .vl-automations-dialog {
    width: 100vw;
    max-width: 100vw;
    max-height: calc(100dvh - 24px);
    margin: auto 0 0;
    border: 0;
    border-bottom: 0;
    border-radius: var(--au-r-sheet) var(--au-r-sheet) 0 0;
    animation: vl-automations-sheet-up var(--au-dur) var(--au-ease);
  }
  .vl-automations .vl-automations-dialog-handle {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 100%;
    height: 18px;
    min-height: 18px;
    flex: none;
    padding: 0;
    border: 0;
    background: transparent;
    cursor: pointer;
  }
  .vl-automations .vl-automations-dialog-handle::after {
    content: "";
    display: block;
    width: 36px;
    height: 4px;
    border-radius: 2px;
    background: var(--au-line-strong);
  }
  .vl-automations .vl-automations-dialog-handle:focus-visible { outline: none; }
  .vl-automations .vl-automations-dialog-head { padding: 2px 8px 4px 16px; }
  .vl-automations .vl-automations-dialog-body { padding: 8px 16px 16px; }
  .vl-automations .vl-automations-dialog-actions { padding: 12px 16px; padding-bottom: max(12px, env(safe-area-inset-bottom, 0px)); }
  .vl-automations .vl-automations-dialog-actions .vl-button { flex: 1 1 0; min-height: 44px; }
}
@media (pointer: coarse) {
  .vl-automations .vl-icon-btn { width: 44px; height: 44px; min-height: 44px; }
  .vl-automations .vl-settings-link { width: 44px; height: 44px; min-height: 44px; padding: 0; }
  .vl-automations .vl-automations-search { height: 44px; }
  .vl-automations .vl-automations-search input { font-size: 16px; }
  .vl-automations .vl-automations-search-clear { width: 44px; height: 44px; margin-right: -8px; }
  .vl-automations .vl-field input,
  .vl-automations .vl-field select { min-height: 44px; font-size: 16px; }
  .vl-automations .vl-button,
  .vl-automations .vl-button--small { min-height: 44px; }
  .vl-automations .vl-trigger-row { padding: 10px 4px 10px 14px; }
}

@keyframes vl-automations-spin { to { transform: rotate(360deg); } }
@keyframes vl-automations-pulse { from { opacity: 0.72; } to { opacity: 1; } }
@keyframes vl-automations-fade-in { from { opacity: 0.65; } }
@keyframes vl-automations-dialog-in { from { opacity: 0.72; transform: translateY(10px) scale(0.985); } }
@keyframes vl-automations-sheet-up { from { opacity: 0.78; transform: translateY(14px); } }

@media (prefers-reduced-motion: reduce) {
  .vl-automations *,
  .vl-automations *::before,
  .vl-automations *::after {
    animation: none !important;
    transition: none !important;
  }
  .vl-automations .vl-automations-skeleton,
  .vl-automations .vl-automations-dialog-backdrop,
  .vl-automations .vl-automations-dialog,
  .vl-automations .vl-icon-btn[aria-busy="true"] .vl-icon { animation: none !important; }
}
`;;

function ensureStyles(root) {
  if (typeof document === "undefined" || !root) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = AUTOMATIONS_CSS;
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
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

function hasText(value) {
  return valueText(value).trim().length > 0;
}

function errorText(err) {
  if (err && typeof err.message === "string" && err.message.trim()) {
    return err.message.trim();
  }
  return "Something went wrong.";
}

function normalizeCameras(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    if (typeof item.uidd !== "string" || !item.uidd) continue;
    const name = typeof item.name === "string" && item.name.trim() ? item.name : item.uidd;
    out.push({ uidd: item.uidd, name });
  }
  return out;
}

function normalizeTriggers(list) {
  if (!Array.isArray(list)) return [];
  return list.slice();
}

async function copyText(text) {
  if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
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
 * Create the Automations view.
 * @param {object} client Videoloft client from the panel shell (W7).
 * @param {object} ctx Shared panel context from the shell (W7).
 * @returns {{element: HTMLElement, activate(): void, deactivate(): void, setSelection(uidds: string[]|null): void, refresh(): void, destroy(): void}}
 */
export function createAutomationsView(client, ctx = {}) {
  const state = {
    status: "idle",
    refreshing: false,
    triggers: [],
    cameras: [],
    editable: false,
    listError: null,
    actionError: null,
    busyToggleIndex: null,
    adding: false,
    search: "",
    seq: 0,
  };

  let destroyed = false;
  let active = false;
  let formRefs = null;
  let successTimer = null;
  const copyTimers = new Map();
  const copyControls = [];
  let dialogEl = null;
  let dialogContext = null;
  let dialogRefs = null;
  let dialogKeydown = null;

  function isAdmin() {
    try {
      if (typeof ctx.isAdmin === "function") return ctx.isAdmin() === true;
      if (typeof ctx.isAdmin === "boolean") return ctx.isAdmin;
      return false;
    } catch {
      return false;
    }
  }

  function canEdit() {
    return isAdmin() && state.status === "loaded" && state.editable === true;
  }

  function cameraNameFor(uidd) {
    if (typeof uidd !== "string" || !uidd) return "Unknown camera";
    const found = state.cameras.find((camera) => camera.uidd === uidd);
    return found ? found.name : uidd;
  }

  const root = setTestId(make("section", "vl-automations"), "automations-view");
  root.setAttribute("aria-label", "Videoloft automations");
  ensureStyles(root);
  const inner = make("div", "vl-automations-inner");

  const header = make("div", "vl-automations-header");
  const title = make("h2", "vl-automations-title", "Automations");
  const headerActions = make("div", "vl-automations-header-actions");

  const refreshBtn = setTestId(make("button", "vl-icon-btn"), "automations-refresh");
  refreshBtn.type = "button";
  refreshBtn.setAttribute("aria-label", "Refresh triggers");
  refreshBtn.title = "Refresh triggers";
  refreshBtn.appendChild(icon("refresh"));

  const settingsLink = setTestId(make("a", "vl-button vl-button--ghost vl-settings-link"), "automations-settings-link");
  settingsLink.href = SETTINGS_URL;
  settingsLink.title = "Open Videoloft integration settings";
  settingsLink.setAttribute("aria-label", "Integration settings");
  settingsLink.append(icon("settings"), make("span", "vl-button-label", "Integration settings"));
  settingsLink.hidden = true;
  settingsLink.addEventListener("click", (event) => {
    if (typeof ctx.openUrl === "function") {
      event.preventDefault();
      try {
        ctx.openUrl(SETTINGS_URL);
      } catch {
        if (typeof window !== "undefined" && window.location) {
          window.location.href = SETTINGS_URL;
        }
      }
    }
  });

  headerActions.append(refreshBtn, settingsLink);
  header.append(title, headerActions);

  const readonlyHost = make("div", "vl-automations-readonly-host");

  const listSection = make("section", "vl-section");
  const listHead = make("div", "vl-section-head");
  const listTitle = make("h3", "vl-section-title", "LPR triggers");
  const listCount = setTestId(make("span", "vl-section-aside"), "triggers-count");
  listHead.append(listTitle, listCount);
  const listHint = make(
    "p",
    "vl-section-hint",
    "Match a vehicle detected by Videoloft LPR by plate, or by make, model and colour."
  );
  const listCard = make("div", "vl-card");
  const listHost = make("div", "vl-automations-list-host");
  listCard.appendChild(listHost);
  listSection.append(listHead, listHint, listCard);

  const searchWrap = setTestId(make("div", "vl-automations-search"), "automations-search-wrap");
  searchWrap.hidden = true;
  searchWrap.appendChild(icon("search"));
  const searchInput = setTestId(make("input"), "automations-search");
  searchInput.type = "search";
  searchInput.placeholder = "Find a trigger…";
  searchInput.setAttribute("aria-label", "Search LPR triggers");
  searchInput.autocomplete = "off";
  searchWrap.appendChild(searchInput);
  const searchClearBtn = setTestId(make("button", "vl-automations-search-clear"), "automations-search-clear");
  searchClearBtn.type = "button";
  searchClearBtn.setAttribute("aria-label", "Clear trigger search");
  searchClearBtn.title = "Clear search";
  searchClearBtn.appendChild(icon("close"));
  searchClearBtn.hidden = true;
  searchWrap.appendChild(searchClearBtn);

  const formHost = make("div", "vl-automations-form-host");

  const examplesSection = setTestId(make("section", "vl-section"), "automation-examples");
  const examplesHead = make("div", "vl-section-head");
  examplesHead.appendChild(make("h3", "vl-section-title", "Home Assistant automation examples"));
  const examplesHint = make(
    "p",
    "vl-section-hint",
    "Copy an example into an automation YAML editor and adjust names, conditions and actions to suit your setup."
  );
  const examplesList = make("div", "vl-automations-examples");
  examplesSection.append(examplesHead, examplesHint, examplesList);

  const EXAMPLES = [
    {
      id: "sensor",
      title: "LPR sensor (legacy attributes)",
      description:
        "Triggers when sensor.videoloft_lpr_matched_event changes. The sensor exposes license_plate, make, model, color, alertid and recording_url attributes.",
      yaml: LPR_SENSOR_YAML,
    },
    {
      id: "event",
      title: "Videoloft event bus",
      description:
        "Triggers on the videoloft_event event. Event data includes event_id, camera_uidd, camera_name, start_ms, end_ms, duration_ms and labels.",
      yaml: EVENT_BUS_YAML,
    },
  ];

  for (const item of EXAMPLES) {
    const block = setTestId(make("article", "vl-automation-example"), `automation-example-${item.id}`);
    const head = make("div", "vl-automation-example-header");
    const copyWrap = make("div", "vl-automation-example-copywrap");
    const copyBtn = setTestId(
      make("button", "vl-button vl-button--ghost vl-button--small"),
      `copy-example-${item.id}`
    );
    copyBtn.type = "button";
    copyBtn.setAttribute("aria-label", `Copy ${item.title} automation example`);
    const copyIcon = icon("copy");
    const copyLabel = make("span", "", "Copy");
    copyBtn.append(copyIcon, copyLabel);
    const feedback = setTestId(make("span", "vl-automation-copy-feedback"), `copy-feedback-${item.id}`);
    feedback.setAttribute("role", "status");
    feedback.setAttribute("aria-live", "polite");
    copyWrap.append(copyBtn, feedback);
    head.append(make("h4", "vl-automation-example-title", item.title), copyWrap);
    const desc = make("p", "vl-automation-example-desc", item.description);
    const pre = make("pre", "vl-automation-code");
    pre.tabIndex = 0;
    pre.setAttribute("aria-label", `${item.title} YAML example`);
    const code = make("code", "", item.yaml);
    pre.appendChild(code);
    block.append(head, desc, pre);
    examplesList.appendChild(block);

    const control = { id: item.id, copyIcon, copyLabel, feedback, timer: null };
    copyControls.push(control);

    copyBtn.addEventListener("click", async () => {
      const ok = await copyText(item.yaml);
      if (destroyed) return;
      if (!ok) {
        try {
          if (typeof window !== "undefined" && typeof window.getSelection === "function") {
            const selection = window.getSelection();
            if (selection) {
              const range = document.createRange();
              range.selectNodeContents(code);
              selection.removeAllRanges();
              selection.addRange(range);
            }
          }
        } catch {
          /* ignore selection fallback failure */
        }
      }
      copyLabel.textContent = ok ? "Copied" : "Copy failed";
      copyIcon.innerHTML = ok ? ICONS.check : ICONS.copy;
      feedback.textContent = ok
        ? "Copied to clipboard."
        : "Couldn't copy automatically. Select the code and copy it manually.";
      clearCopyTimer(control);
      control.timer = setTimeout(() => {
        control.timer = null;
        if (destroyed) return;
        resetCopyControl(control);
      }, COPY_FEEDBACK_MS);
      copyTimers.set(item.id, control.timer);
    });
  }

  const eventEntityNote = setTestId(make("p", "vl-automation-event-note"), "automation-event-entity-note");
  eventEntityNote.textContent =
    "Event entity: the integration also exposes a Videoloft Event event entity (for example event.videoloft_event) with the event types motion, person, vehicle, animal, lpr, package and unknown. Use it in Home Assistant's automation editor or trigger on its state changes.";
  examplesSection.appendChild(eventEntityNote);

  inner.append(header, readonlyHost, searchWrap, listSection, formHost, examplesSection);
  root.appendChild(inner);

  function resetCopyControl(control) {
    if (!control) return;
    control.copyLabel.textContent = "Copy";
    control.copyIcon.innerHTML = ICONS.copy;
    control.feedback.textContent = "";
  }

  function clearCopyTimer(control) {
    if (!control) return;
    if (control.timer !== null) {
      clearTimeout(control.timer);
      control.timer = null;
      copyTimers.delete(control.id);
    }
  }

  function clearCopyTimers({ reset = true } = {}) {
    for (const timer of copyTimers.values()) clearTimeout(timer);
    copyTimers.clear();
    for (const control of copyControls) {
      control.timer = null;
      if (reset) resetCopyControl(control);
    }
  }

  function clearSuccessTimer() {
    if (successTimer !== null) {
      clearTimeout(successTimer);
      successTimer = null;
    }
  }

  function resetSuccessMessage() {
    clearSuccessTimer();
    if (formRefs && formRefs.success) {
      formRefs.success.hidden = true;
      formRefs.success.textContent = "";
    }
  }

  function clearAllTimers() {
    clearSuccessTimer();
    clearCopyTimers({ reset: true });
  }

  function renderSearchState() {
    const show = state.status === "loaded" && state.triggers.length > 0;
    searchWrap.hidden = !show;
    if (!show) {
      if (state.search) {
        state.search = "";
      }
      if (searchInput.value) searchInput.value = "";
    } else if (searchInput.value !== state.search) {
      searchInput.value = state.search;
    }
    searchClearBtn.hidden = !state.search;
  }

  function renderHeader() {
    settingsLink.hidden = !isAdmin();
    const busy = state.status === "loading" || state.refreshing;
    refreshBtn.disabled = state.status === "loading";
    refreshBtn.setAttribute("aria-busy", busy ? "true" : "false");
  }

  function renderReadonly() {
    readonlyHost.replaceChildren();
    if (state.status !== "loaded") return;
    const admin = isAdmin();
    if (admin && state.editable) return;
    const note = setTestId(make("div", "vl-automations-readonly"), "triggers-readonly");
    note.setAttribute("role", "note");
    const message = admin
      ? "Read-only: trigger editing is currently unavailable."
      : "Read-only: only Home Assistant administrators can add, change or delete LPR triggers.";
    note.append(icon("info"), make("span", "", message));
    readonlyHost.appendChild(note);
  }

  function buildLoading() {
    const wrap = setTestId(make("div", "vl-automations-loading"), "triggers-loading");
    wrap.setAttribute("role", "status");
    wrap.setAttribute("aria-busy", "true");
    wrap.appendChild(make("span", "vl-visually-hidden", "Loading LPR triggers"));
    for (let i = 0; i < 3; i += 1) {
      const row = make("div", "vl-automations-skeleton");
      row.setAttribute("aria-hidden", "true");
      const copy = make("div", "vl-skeleton-copy");
      copy.append(
        make("div", "vl-skeleton-line"),
        make("div", "vl-skeleton-line vl-skeleton-line--short")
      );
      row.append(make("div", "vl-skeleton-icon"), copy, make("div", "vl-skeleton-switch"));
      wrap.appendChild(row);
    }
    return wrap;
  }

  function buildErrorState() {
    const wrap = setTestId(make("div", "vl-automations-error-state"), "triggers-error");
    wrap.setAttribute("role", "alert");
    wrap.appendChild(icon("alert"));
    wrap.appendChild(make("strong", "vl-automations-error-title", "Couldn't load LPR triggers"));
    wrap.appendChild(make("p", "vl-automations-error-detail", state.listError || "Something went wrong."));
    const retry = setTestId(make("button", "vl-button", "Try again"), "triggers-retry");
    retry.type = "button";
    retry.addEventListener("click", () => loadTriggers());
    wrap.appendChild(retry);
    return wrap;
  }

  function captureListFocus() {
    const activeEl = document.activeElement;
    if (!activeEl || !listHost.contains(activeEl)) return null;
    if (activeEl.dataset && activeEl.dataset.action) {
      return { action: activeEl.dataset.action, index: activeEl.dataset.index };
    }
    return null;
  }

  function restoreListFocus(info) {
    if (!info || !info.action || info.index === undefined) return;
    const selector = `[data-action="${info.action}"][data-index="${info.index}"]`;
    const target = listHost.querySelector(selector);
    if (target && !target.disabled) target.focus();
  }

  function filteredTriggerEntries() {
    const query = state.search.trim().toLowerCase();
    const entries = state.triggers.map((trigger, index) => ({ trigger, index }));
    if (!query) return entries;
    return entries.filter(({ trigger }) => {
      const item = trigger && typeof trigger === "object" ? trigger : {};
      const parts = [
        cameraNameFor(item.uidd),
        valueText(item.license_plate),
        valueText(item.make),
        valueText(item.model),
        valueText(item.color),
        item.enabled === false ? "disabled" : "enabled",
      ];
      return parts.some((part) => part.toLowerCase().includes(query));
    });
  }

  function updateListCount(visibleCount) {
    const total = state.triggers.length;
    if (state.search.trim() && total > 0) {
      listCount.textContent = `${visibleCount} of ${total} trigger${total === 1 ? "" : "s"}`;
    } else {
      listCount.textContent = `${total} trigger${total === 1 ? "" : "s"}`;
    }
  }

  function renderList() {
    if (destroyed) return;
    const focusInfo = captureListFocus();
    if (state.status === "loaded" && state.triggers.length === 0 && state.search) {
      state.search = "";
      searchInput.value = "";
    }
    renderSearchState();
    listHost.replaceChildren();

    if (state.actionError) {
      const banner = setTestId(make("div", "vl-automations-banner"), "triggers-action-error");
      banner.setAttribute("role", "alert");
      banner.appendChild(icon("alert"));
      banner.appendChild(make("span", "vl-automations-banner-text", state.actionError));
      const dismiss = make("button", "vl-button vl-button--ghost vl-button--small", "Dismiss");
      dismiss.type = "button";
      dismiss.setAttribute("aria-label", "Dismiss error");
      dismiss.addEventListener("click", () => {
        state.actionError = null;
        renderList();
      });
      banner.appendChild(dismiss);
      listHost.appendChild(banner);
    }

    if (state.status === "idle" || state.status === "loading") {
      updateListCount(0);
      listHost.appendChild(buildLoading());
      return;
    }
    if (state.status === "error") {
      updateListCount(0);
      listHost.appendChild(buildErrorState());
      return;
    }

    if (state.triggers.length === 0) {
      updateListCount(0);
      const empty = setTestId(make("div", "vl-automations-empty"), "triggers-empty");
      empty.append(
        icon("lpr"),
        make(
          "p",
          "",
          canEdit()
            ? "No LPR triggers yet. Add one below to match a vehicle."
            : "No LPR triggers configured."
        )
      );
      listHost.appendChild(empty);
      return;
    }

    const entries = filteredTriggerEntries();
    updateListCount(entries.length);
    if (entries.length === 0) {
      const noMatch = setTestId(make("div", "vl-automations-empty"), "triggers-no-match");
      noMatch.appendChild(icon("search"));
      noMatch.appendChild(make("p", "", "No triggers match your search."));
      const clear = setTestId(make("button", "vl-button vl-button--ghost vl-button--small", "Clear search"), "triggers-clear-search");
      clear.type = "button";
      clear.addEventListener("click", () => {
        state.search = "";
        searchInput.value = "";
        renderList();
        try {
          searchInput.focus();
        } catch {
          /* ignore */
        }
      });
      noMatch.appendChild(clear);
      listHost.appendChild(noMatch);
      return;
    }

    const listEl = setTestId(make("div", "vl-automations-list"), "trigger-list");
    listEl.setAttribute("role", "list");
    for (const { trigger, index } of entries) {
      listEl.appendChild(buildTriggerCard(trigger, index));
    }
    listHost.appendChild(listEl);
    restoreListFocus(focusInfo);
  }

  function buildTriggerCard(trigger, index) {
    const item = trigger && typeof trigger === "object" ? trigger : {};
    const uidd = typeof item.uidd === "string" ? item.uidd : "";
    const cameraName = cameraNameFor(uidd);
    const enabled = item.enabled !== false;
    const editable = canEdit();

    const row = make("article", "vl-trigger-row");
    setTestId(row, "trigger-item");
    row.setAttribute("role", "listitem");
    row.dataset.index = String(index);

    const iconWrap = make("span", "vl-trigger-icon");
    iconWrap.setAttribute("aria-hidden", "true");
    iconWrap.appendChild(icon("lpr"));

    const copy = make("div", "vl-trigger-copy");
    const nameEl = make("h4", "vl-trigger-name", cameraName);
    const fieldsRow = make("div", "vl-trigger-fields");
    const addField = (value, { plate = false } = {}) => {
      if (!hasText(value)) return;
      const field = make("span", plate ? "vl-trigger-field vl-trigger-plate" : "vl-trigger-field", valueText(value));
      fieldsRow.appendChild(field);
    };
    addField(item.license_plate, { plate: true });
    addField(item.make);
    addField(item.model);
    addField(item.color);
    if (!fieldsRow.childElementCount) {
      fieldsRow.appendChild(make("span", "vl-trigger-field", "No identifiers stored."));
    }
    copy.append(nameEl, fieldsRow);

    const controls = make("div", "vl-trigger-controls");
    if (editable) {
      const toggle = setTestId(make("button", "vl-automations-switch"), "trigger-toggle");
      toggle.type = "button";
      toggle.dataset.action = "toggle";
      toggle.dataset.index = String(index);
      toggle.setAttribute("role", "switch");
      toggle.setAttribute("aria-checked", enabled ? "true" : "false");
      toggle.setAttribute("aria-label", `Enable LPR trigger for ${cameraName}`);
      toggle.title = enabled ? "Disable trigger" : "Enable trigger";
      if (state.busyToggleIndex === index) {
        toggle.disabled = true;
        toggle.setAttribute("aria-busy", "true");
      }
      const track = make("span", "vl-automations-switch-track");
      track.setAttribute("aria-hidden", "true");
      toggle.appendChild(track);
      toggle.addEventListener("click", () => handleToggle(index, !enabled));
      controls.appendChild(toggle);

      const deleteBtn = setTestId(make("button", "vl-icon-btn vl-icon-btn--danger"), "trigger-delete");
      deleteBtn.type = "button";
      deleteBtn.dataset.action = "delete";
      deleteBtn.dataset.index = String(index);
      deleteBtn.setAttribute("aria-label", `Delete LPR trigger for ${cameraName}`);
      deleteBtn.title = "Delete trigger";
      deleteBtn.appendChild(icon("trash"));
      deleteBtn.addEventListener("click", () => openDeleteDialog(index, cameraName, deleteBtn));
      controls.appendChild(deleteBtn);
    } else {
      controls.appendChild(make("span", "vl-trigger-status", enabled ? "Enabled" : "Disabled"));
    }

    row.append(iconWrap, copy, controls);
    return row;
  }

  function applyListResult(res) {
    if (!res || typeof res !== "object" || !Array.isArray(res.triggers)) return false;
    state.triggers = normalizeTriggers(res.triggers);
    state.cameras = normalizeCameras(res.cameras);
    state.editable = res.editable === true;
    return true;
  }

  function applyTriggersPayload(res) {
    if (!res || typeof res !== "object" || !Array.isArray(res.triggers)) return false;
    state.triggers = normalizeTriggers(res.triggers);
    if (Array.isArray(res.cameras)) state.cameras = normalizeCameras(res.cameras);
    if (typeof res.editable === "boolean") state.editable = res.editable;
    return true;
  }

  async function loadTriggers({ background = false } = {}) {
    if (destroyed) return;
    const seq = ++state.seq;
    const hadLoaded = state.status === "loaded";
    if (!background || !hadLoaded) {
      state.status = "loading";
      state.listError = null;
      state.refreshing = false;
      renderHeader();
      renderReadonly();
      renderList();
      renderForm();
    } else {
      state.refreshing = true;
      renderHeader();
    }
    try {
      const res = await client.listTriggers();
      if (destroyed || seq !== state.seq) return;
      if (!applyListResult(res)) {
        throw new Error("Unexpected response from Home Assistant.");
      }
      state.status = "loaded";
      state.listError = null;
      state.refreshing = false;
      render();
    } catch (err) {
      if (destroyed || seq !== state.seq) return;
      state.refreshing = false;
      const message = errorText(err);
      if (background && state.status === "loaded") {
        state.actionError = `Couldn't refresh triggers: ${message}`;
        renderHeader();
        renderList();
      } else {
        state.status = "error";
        state.listError = message;
        state.actionError = null;
        render();
      }
    }
  }

  function updateCameraOptions() {
    if (!formRefs) return;
    const select = formRefs.select;
    const current = select.value;
    select.replaceChildren();
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = state.cameras.length > 0 ? "Select a camera" : "No cameras available";
    select.appendChild(placeholder);
    for (const camera of state.cameras) {
      const option = document.createElement("option");
      option.value = camera.uidd;
      option.textContent = camera.name;
      select.appendChild(option);
    }
    const stillValid = state.cameras.some((camera) => camera.uidd === current);
    select.value = stillValid ? current : "";
    select.disabled = state.cameras.length === 0;
  }

  function clearFormError() {
    if (!formRefs) return;
    formRefs.error.hidden = true;
    formRefs.error.textContent = "";
    for (const field of [formRefs.select, formRefs.plate, formRefs.make, formRefs.model, formRefs.color]) {
      field.removeAttribute("aria-invalid");
    }
  }

  function showFormError(message, field) {
    if (!formRefs) return;
    formRefs.error.textContent = message;
    formRefs.error.hidden = false;
    if (field) {
      field.setAttribute("aria-invalid", "true");
      try {
        field.focus();
      } catch {
        /* ignore focus failure */
      }
    }
  }

  function showFormSuccess(message) {
    if (!formRefs) return;
    formRefs.success.textContent = message;
    formRefs.success.hidden = false;
    clearSuccessTimer();
    successTimer = setTimeout(() => {
      successTimer = null;
      if (destroyed || !formRefs) return;
      formRefs.success.hidden = true;
      formRefs.success.textContent = "";
    }, SUCCESS_MESSAGE_MS);
  }

  function setFormBusy(busy) {
    if (!formRefs) return;
    formRefs.submit.disabled = busy;
    formRefs.submit.setAttribute("aria-busy", busy ? "true" : "false");
    formRefs.submitLabel.textContent = busy ? "Adding…" : "Add trigger";
  }

  function buildForm() {
    const section = make("section", "vl-section");
    const head = make("div", "vl-section-head");
    head.appendChild(make("h3", "vl-section-title", "Add LPR trigger"));
    const hint = make(
      "p",
      "vl-section-hint",
      "Enter a license plate, or a vehicle make, model or colour. At least one identifier is required."
    );

    const form = setTestId(make("form", "vl-card vl-automations-form"), "trigger-form");
    form.noValidate = true;

    const grid = make("div", "vl-automations-form-grid");

    const wrapField = (labelText, control) => {
      const label = make("label", "vl-field");
      label.append(make("span", "", labelText), control);
      return label;
    };

    const select = setTestId(make("select"), "trigger-camera");
    select.name = "uidd";
    grid.appendChild(wrapField("Camera", select));

    const makeInput = (name, placeholder, testId) => {
      const input = setTestId(make("input"), testId);
      input.type = "text";
      input.name = name;
      input.autocomplete = "off";
      input.spellcheck = false;
      input.placeholder = placeholder;
      return input;
    };
    const plate = makeInput("license_plate", "e.g. TEST-123", "trigger-plate");
    const makeField = makeInput("make", "e.g. Toyota", "trigger-make");
    const model = makeInput("model", "e.g. Corolla", "trigger-model");
    const color = makeInput("color", "e.g. Blue", "trigger-color");
    grid.append(
      wrapField("License plate", plate),
      wrapField("Make", makeField),
      wrapField("Model", model),
      wrapField("Colour", color)
    );

    const footer = make("div", "vl-automations-form-footer");
    const submit = setTestId(make("button", "vl-button vl-button--primary"), "trigger-add");
    submit.type = "submit";
    const submitIcon = icon("plus");
    const submitLabel = make("span", "", "Add trigger");
    submit.append(submitIcon, submitLabel);
    const helper = make(
      "p",
      "vl-automations-form-helper",
      "Plate, make, model and colour are optional individually, but at least one is required."
    );
    footer.append(submit, helper);

    const errorEl = setTestId(make("p", "vl-automations-form-message vl-automations-form-error"), "trigger-form-error");
    errorEl.setAttribute("role", "alert");
    errorEl.hidden = true;
    const successEl = setTestId(
      make("p", "vl-automations-form-message vl-automations-form-success"),
      "trigger-form-success"
    );
    successEl.setAttribute("role", "status");
    successEl.hidden = true;

    form.append(grid, footer, errorEl, successEl);
    section.append(head, hint, form);

    const onEdit = () => {
      clearFormError();
      if (formRefs) {
        formRefs.success.hidden = true;
        formRefs.success.textContent = "";
      }
      clearSuccessTimer();
    };
    for (const input of [select, plate, makeField, model, color]) {
      input.addEventListener("input", onEdit);
      input.addEventListener("change", onEdit);
    }

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (state.adding || destroyed) return;
      clearFormError();
      if (formRefs.success) {
        formRefs.success.hidden = true;
        formRefs.success.textContent = "";
        clearSuccessTimer();
      }
      const uidd = select.value;
      if (state.cameras.length === 0) {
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

      state.adding = true;
      setFormBusy(true);
      try {
        const res = await client.addTrigger(payload);
        if (destroyed) return;
        state.adding = false;
        setFormBusy(false);
        if (formRefs) {
          formRefs.plate.value = "";
          formRefs.make.value = "";
          formRefs.model.value = "";
          formRefs.color.value = "";
          formRefs.plate.removeAttribute("aria-invalid");
        }
        showFormSuccess("Trigger added.");
        state.actionError = null;
        const applied = applyTriggersPayload(res);
        if (applied) {
          render();
          await loadTriggers({ background: true });
        } else {
          await loadTriggers();
        }
      } catch (err) {
        if (destroyed) return;
        state.adding = false;
        setFormBusy(false);
        showFormError(`Couldn't add trigger: ${errorText(err)}`, null);
      }
    });

    formRefs = {
      section,
      form,
      select,
      plate,
      make: makeField,
      model,
      color,
      submit,
      submitLabel,
      error: errorEl,
      success: successEl,
    };
  }

  function renderForm() {
    const show = canEdit();
    if (!show) {
      if (formRefs) {
        formRefs = null;
        formHost.replaceChildren();
      }
      clearSuccessTimer();
      return;
    }
    if (!formRefs) {
      buildForm();
      formHost.replaceChildren(formRefs.section);
    } else if (!formRefs.section.isConnected) {
      formHost.replaceChildren(formRefs.section);
    }
    updateCameraOptions();
  }

  function render() {
    if (destroyed) return;
    renderHeader();
    renderReadonly();
    renderList();
    renderForm();
  }

  function focusAction(action, index) {
    if (!active) return;
    const target = listHost.querySelector(
      `[data-action="${action}"][data-index="${String(index)}"]`
    );
    if (target && !target.disabled) target.focus();
  }

  function focusAfterDelete() {
    if (!active) return;
    const next =
      listHost.querySelector('[data-action="delete"]') ||
      listHost.querySelector('[data-action="toggle"]');
    if (next && !next.disabled) {
      next.focus();
      return;
    }
    if (formRefs) {
      formRefs.select.focus();
      return;
    }
    refreshBtn.focus();
  }

  async function handleToggle(index, enabled) {
    if (destroyed || state.busyToggleIndex !== null) return;
    if (!state.triggers[index]) return;
    state.busyToggleIndex = index;
    state.actionError = null;
    renderList();
    try {
      const res = await client.setTriggerEnabled(index, enabled);
      if (destroyed) return;
      state.busyToggleIndex = null;
      if (applyTriggersPayload(res)) {
        render();
      } else {
        await loadTriggers({ background: state.status === "loaded" });
      }
      focusAction("toggle", index);
    } catch (err) {
      if (destroyed) return;
      state.busyToggleIndex = null;
      state.actionError = `Couldn't update trigger: ${errorText(err)}`;
      renderList();
      focusAction("toggle", index);
    }
  }

  function updateDeleteDialogUi() {
    if (!dialogContext || !dialogRefs) return;
    const busy = dialogContext.busy === true;
    dialogRefs.closeBtn.disabled = busy;
    dialogRefs.cancelBtn.disabled = busy;
    dialogRefs.confirmBtn.disabled = busy;
    dialogRefs.confirmBtn.setAttribute("aria-busy", busy ? "true" : "false");
    dialogRefs.confirmLabel.textContent = busy ? "Deleting…" : "Delete trigger";
    if (dialogContext.error) {
      dialogRefs.errorEl.textContent = dialogContext.error;
      dialogRefs.errorEl.hidden = false;
    } else {
      dialogRefs.errorEl.textContent = "";
      dialogRefs.errorEl.hidden = true;
    }
  }

  function onDeleteKeydown(event) {
    if (!dialogContext) return;
    if (event.key === "Escape") {
      event.preventDefault();
      if (!dialogContext.busy) closeDeleteDialog(true);
      return;
    }
    if (event.key !== "Tab") return;
    const focusables = Array.from(
      dialogEl.querySelectorAll("button:not([disabled])")
    ).filter((node) => !node.hidden);
    if (focusables.length === 0) {
      event.preventDefault();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey && (document.activeElement === first || !dialogEl.contains(document.activeElement))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (document.activeElement === last || !dialogEl.contains(document.activeElement))) {
      event.preventDefault();
      first.focus();
    }
  }

  function closeDeleteDialog(restoreFocus) {
    if (dialogKeydown) {
      document.removeEventListener("keydown", dialogKeydown, true);
      dialogKeydown = null;
    }
    const opener = dialogContext ? dialogContext.opener : null;
    if (dialogEl) {
      dialogEl.remove();
      dialogEl = null;
    }
    dialogRefs = null;
    dialogContext = null;
    if (restoreFocus) {
      if (opener && opener.isConnected) {
        try {
          opener.focus();
        } catch {
          /* ignore focus failure */
        }
      } else {
        const fallback =
          listHost.querySelector('[data-action="delete"]') ||
          listHost.querySelector('[data-action="toggle"]') ||
          refreshBtn;
        if (fallback && !fallback.disabled) fallback.focus();
      }
    }
  }

  function openDeleteDialog(index, cameraName, opener) {
    if (destroyed) return;
    closeDeleteDialog(false);
    const ctxObj = { index, cameraName, opener, busy: false, error: null, operation: 0 };
    dialogContext = ctxObj;

    const backdrop = setTestId(make("div", "vl-automations-dialog-backdrop"), "trigger-delete-dialog");
    const dialog = make("div", "vl-automations-dialog");
    dialog.setAttribute("role", "alertdialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "vl-automations-delete-title");
    dialog.setAttribute("aria-describedby", "vl-automations-delete-desc");

    const handle = make("button", "vl-automations-dialog-handle");
    handle.type = "button";
    handle.setAttribute("aria-label", "Close delete dialog");
    handle.addEventListener("click", () => {
      if (dialogContext && dialogContext.busy) return;
      closeDeleteDialog(true);
    });

    const head = make("div", "vl-automations-dialog-head");
    const titleEl = make("h3", "", "Delete LPR trigger?");
    titleEl.id = "vl-automations-delete-title";
    const closeBtn = setTestId(make("button", "vl-icon-btn"), "trigger-delete-close");
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", "Close delete dialog");
    closeBtn.title = "Close";
    closeBtn.appendChild(icon("close"));
    closeBtn.addEventListener("click", () => {
      if (dialogContext && dialogContext.busy) return;
      closeDeleteDialog(true);
    });
    head.append(titleEl, closeBtn);

    const body = make("div", "vl-automations-dialog-body");
    const desc = make(
      "p",
      "",
      `Delete the LPR trigger for ${cameraName}? This cannot be undone.`
    );
    desc.id = "vl-automations-delete-desc";
    const errorEl = setTestId(make("p", "vl-automations-dialog-error"), "trigger-delete-error");
    errorEl.setAttribute("role", "alert");
    errorEl.hidden = true;
    body.append(desc, errorEl);

    const actions = make("div", "vl-automations-dialog-actions");
    const cancelBtn = setTestId(make("button", "vl-button vl-button--ghost", "Cancel"), "trigger-delete-cancel");
    cancelBtn.type = "button";
    cancelBtn.addEventListener("click", () => {
      if (dialogContext && dialogContext.busy) return;
      closeDeleteDialog(true);
    });
    const confirmBtn = setTestId(make("button", "vl-button vl-button--danger"), "trigger-delete-confirm");
    confirmBtn.type = "button";
    const confirmIcon = icon("trash");
    const confirmLabel = make("span", "", "Delete trigger");
    confirmBtn.append(confirmIcon, confirmLabel);
    confirmBtn.addEventListener("click", () => confirmDelete());
    actions.append(cancelBtn, confirmBtn);

    dialog.append(handle, head, body, actions);
    backdrop.appendChild(dialog);
    backdrop.addEventListener("click", (event) => {
      if (event.target !== backdrop) return;
      if (dialogContext && dialogContext.busy) return;
      closeDeleteDialog(true);
    });

    dialogEl = backdrop;
    dialogRefs = { backdrop, dialog, closeBtn, cancelBtn, confirmBtn, confirmLabel, errorEl };
    root.appendChild(backdrop);
    dialogKeydown = onDeleteKeydown;
    document.addEventListener("keydown", dialogKeydown, true);
    updateDeleteDialogUi();
    cancelBtn.focus();
  }

  async function confirmDelete() {
    const ctxObj = dialogContext;
    if (!ctxObj || ctxObj.busy) return;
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
      if (dialogContext === ctxObj) {
        updateDeleteDialogUi();
      } else {
        state.actionError = ctxObj.error;
        renderList();
      }
      return;
    }
    if (destroyed) return;
    const applied = applyTriggersPayload(res);
    if (dialogContext === ctxObj) closeDeleteDialog(false);
    if (applied) {
      state.actionError = null;
      render();
      focusAfterDelete();
    } else {
      await loadTriggers({ background: state.status === "loaded" });
      focusAfterDelete();
    }
  }

  searchInput.addEventListener("input", () => {
    state.search = searchInput.value;
    renderList();
  });
  searchInput.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    if (state.search) {
      state.search = "";
      searchInput.value = "";
      renderList();
    } else {
      searchInput.blur();
    }
  });
  searchClearBtn.addEventListener("click", () => {
    state.search = "";
    searchInput.value = "";
    renderList();
    try {
      searchInput.focus();
    } catch {
      /* ignore */
    }
  });

  refreshBtn.addEventListener("click", () => {
    loadTriggers({ background: state.status === "loaded" });
  });

  render();

  return {
    element: root,
    activate() {
      if (destroyed) return;
      active = true;
      return loadTriggers({ background: state.status === "loaded" });
    },
    deactivate() {
      active = false;
      clearAllTimers();
      if (formRefs) {
        formRefs.success.hidden = true;
        formRefs.success.textContent = "";
      }
      closeDeleteDialog(false);
    },
    setSelection() {
      /* LPR triggers apply to the whole account and are not camera-filtered. */
    },
    refresh() {
      if (destroyed) return;
      return loadTriggers({ background: state.status === "loaded" });
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      active = false;
      state.seq += 1;
      clearAllTimers();
      closeDeleteDialog(false);
      formRefs = null;
      root.remove();
    },
  };
}
