/**
 * Videoloft Dashboard view for the Home Assistant custom panel.
 *
 * Self-contained ES module exporting `createDashboardView(client, ctx)`.
 * View interface:
 *   {element, activate(), deactivate(), setSelection(uidds|null), refresh(), destroy()}
 *
 * Reads real Videoloft data from `client.getDashboard()` (WS command
 * `videoloft/get_dashboard`) and falls back to the cached `get_state` camera
 * list when the dashboard command is unavailable. Nothing here fabricates
 * recorder/cloud metrics: fields absent from the API render as "Not reported"
 * or "Unknown", and integration uptime is labelled as Home Assistant
 * integration uptime, not cloud infrastructure uptime.
 */

const STYLE_ID = "vl-dashboard-styles";

const ICONS = {
  refresh:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 0 0-14.6-4.4L4 8"/><path d="M4 4v4h4"/><path d="M4 13a8 8 0 0 0 14.6 4.4L20 16"/><path d="M20 20v-4h-4"/></svg>',
  camera:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="6" width="13" height="12" rx="2"/><path d="m16 10 5-3v10l-5-3"/></svg>',
  alert:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4 3 20h18L12 4Z"/><path d="M12 10v4.5"/><circle cx="12" cy="17" r="0.7" fill="currentColor" stroke="none"/></svg>',
  info:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 11v5"/><circle cx="12" cy="8" r="0.8" fill="currentColor" stroke="none"/></svg>',
  chevron:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9.5 6 6 6-6 6"/></svg>',
  clock:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>',
  video:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8.5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-7Z"/><path d="m15 10.5 5-3v9l-5-3"/></svg>',
  overview:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20V10M10 20V4M16 20v-7M21 20H3"/></svg>',
  activity:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12h3l3-7 4 14 3-7h5"/></svg>',
  lpr:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="7" width="17" height="10" rx="2"/><path d="M7 11h4M7 14h10"/></svg>',
  server:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5" width="17" height="6" rx="1.5"/><rect x="3.5" y="13" width="17" height="6" rx="1.5"/><path d="M7 8h.01M7 16h.01"/></svg>',
  play:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 11 7-11 7Z"/></svg>',
  external:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 5h5v5"/><path d="M19 5 10 14"/><path d="M12 7H7a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2v-5"/></svg>',
  person:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="7" r="3.5"/><path d="M5 21a7 7 0 0 1 14 0"/></svg>',
  vehicle:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 16v-3l2-5h14l2 5v3H3Z"/><circle cx="7.5" cy="16.5" r="1.8"/><circle cx="16.5" cy="16.5" r="1.8"/></svg>',
  animal:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="10" r="1.8"/><circle cx="10" cy="6" r="1.8"/><circle cx="14" cy="6" r="1.8"/><circle cx="18" cy="10" r="1.8"/><path d="M12 11c-3 0-5 4-5 6s2 3 5 3 5-1 5-3-2-6-5-6Z"/></svg>',
  motion:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12h3l3-7 4 14 3-7h5"/></svg>',
  package:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5 4.5 7.5v9L12 20.5l7.5-4v-9L12 3.5Z"/><path d="m4.5 7.5 7.5 4 7.5-4M12 11.5v9"/></svg>',
};

const DASHBOARD_CSS = `
.vl-dashboard {
  --d-bg: var(--vl-bg, var(--primary-background-color, #f4f4f4));
  --d-surface: var(--vl-surface, var(--card-background-color, var(--ha-card-background, #ffffff)));
  --d-text: var(--vl-text, var(--primary-text-color, #212121));
  --d-text-2: var(--vl-text-2, var(--secondary-text-color, #5c5c5c));
  --d-text-3: var(--vl-text-3, var(--disabled-text-color, #8a8a8a));
  --d-line: var(--vl-line, var(--divider-color, color-mix(in oklab, var(--d-text) 10%, transparent)));
  --d-line-soft: var(--vl-line-soft, color-mix(in oklab, var(--d-text) 5%, transparent));
  --d-line-strong: var(--vl-line-strong, var(--ha-card-border-color, color-mix(in oklab, var(--d-text) 18%, transparent)));
  --d-surface-2: var(--vl-surface-2, color-mix(in oklab, var(--d-surface) 96.5%, var(--d-text)));
  --d-surface-3: var(--vl-surface-3, color-mix(in oklab, var(--d-surface) 91%, var(--d-text)));
  --d-accent: var(--vl-accent, var(--primary-color, var(--accent-color, #03a9f4)));
  --d-on-accent: var(--vl-on-accent, var(--text-primary-color, #ffffff));
  --d-success: var(--vl-success, var(--success-color, #2e7d32));
  --d-warning: var(--vl-warning, var(--warning-color, #ea8600));
  --d-error: var(--vl-error, var(--error-color, #c62828));
  --d-success-surface: color-mix(in oklab, var(--d-success) 14%, transparent);
  --d-warning-surface: color-mix(in oklab, var(--d-warning) 14%, transparent);
  --d-error-surface: color-mix(in oklab, var(--d-error) 14%, transparent);
  --d-hover: var(--vl-hover, color-mix(in oklab, var(--d-text) 5%, transparent));
  --d-press: var(--vl-press, color-mix(in oklab, var(--d-text) 9%, transparent));
  --d-select: var(--vl-select, color-mix(in oklab, var(--d-text) 8%, transparent));
  --d-font: var(--vl-font, var(--ha-font-family-body, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif));
  --d-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  --d-ease: cubic-bezier(0.32, 0.72, 0, 1);
  --d-dur-fast: 120ms;
  --d-dur: 170ms;
  --d-r-control: var(--vl-radius-s, 8px);
  --d-r-card: var(--vl-radius-l, 12px);
  --d-r-pill: var(--vl-radius-pill, 999px);
  --d-gutter: clamp(10px, 1.25vw, 20px);

  display: block;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  box-sizing: border-box;
  color: var(--d-text);
  font-family: var(--d-font);
  font-size: 13px;
  font-weight: 450;
  line-height: 1.45;
  -webkit-font-smoothing: antialiased;
}
.vl-dashboard *,
.vl-dashboard *::before,
.vl-dashboard *::after { box-sizing: border-box; }
.vl-dashboard [hidden] { display: none !important; }
.vl-dashboard :is(h1, h2, h3, p, dl, dd, dt) { margin: 0; padding: 0; }
.vl-dashboard .vl-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  width: 18px;
  height: 18px;
}
.vl-dashboard .vl-icon svg {
  display: block;
  width: 100%;
  height: 100%;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.7;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.vl-dashboard button { font: inherit; color: inherit; -webkit-tap-highlight-color: transparent; }
.vl-dashboard button:focus-visible { outline: 2px solid var(--d-accent); outline-offset: 2px; }
.vl-dashboard .vl-visually-hidden {
  position: absolute !important;
  width: 1px; height: 1px;
  margin: -1px; padding: 0;
  overflow: hidden; clip-path: inset(50%);
  white-space: nowrap; border: 0;
}

.vl-dashboard .vl-dash-inner {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-content: start;
  gap: 16px;
  width: 100%;
  min-width: 0;
  max-width: 1760px;
  margin: 0 auto;
  padding: 12px var(--d-gutter) 24px;
}
.vl-dashboard .vl-dash-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-width: 0;
}
.vl-dashboard .vl-dash-title {
  margin: 0;
  color: var(--d-text);
  font-size: 20px;
  font-weight: 620;
  letter-spacing: -0.02em;
  line-height: 1.2;
  min-width: 0;
}
.vl-dashboard .vl-dash-head-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
}
.vl-dashboard .vl-dash-iconbtn {
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 34px;
  height: 34px;
  min-height: 34px;
  padding: 0;
  border: 0;
  border-radius: var(--d-r-control);
  background: transparent;
  color: var(--d-text-2);
  cursor: pointer;
  transition:
    background-color var(--d-dur-fast) var(--d-ease),
    color var(--d-dur-fast) var(--d-ease),
    scale var(--d-dur-fast) var(--d-ease);
}
.vl-dashboard .vl-dash-iconbtn .vl-icon { width: 18px; height: 18px; }
.vl-dashboard .vl-dash-iconbtn .vl-icon svg { stroke-width: 1.6; }
@media (hover: hover) and (pointer: fine) {
  .vl-dashboard .vl-dash-iconbtn:hover:not(:disabled) { background: var(--d-hover); color: var(--d-text); }
}
.vl-dashboard .vl-dash-iconbtn:active:not(:disabled) { background: var(--d-press); scale: 0.97; }
.vl-dashboard .vl-dash-iconbtn:disabled { opacity: 0.45; cursor: default; }
.vl-dashboard .vl-dash-iconbtn[aria-busy="true"] .vl-icon { animation: vl-dash-spin 0.9s linear infinite; }

.vl-dashboard .vl-dash-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 36px;
  padding: 0 14px;
  border: 0;
  border-radius: var(--d-r-control);
  background: var(--d-surface-2);
  box-shadow: 0 0 0 1px var(--d-line-strong), inset 0 1px rgb(255 255 255 / 6%);
  color: var(--d-text);
  font-size: 13px;
  font-weight: 550;
  line-height: 1.2;
  white-space: nowrap;
  cursor: pointer;
  transition:
    background-color var(--d-dur-fast) var(--d-ease),
    color var(--d-dur-fast) var(--d-ease),
    scale var(--d-dur-fast) var(--d-ease);
}
.vl-dashboard .vl-dash-btn .vl-icon { width: 14px; height: 14px; }
@media (hover: hover) and (pointer: fine) {
  .vl-dashboard .vl-dash-btn:hover:not(:disabled) { background: var(--d-surface-3); }
}
.vl-dashboard .vl-dash-btn:active:not(:disabled) { scale: 0.97; }
.vl-dashboard .vl-dash-btn:disabled { opacity: 0.5; cursor: default; }
.vl-dashboard .vl-dash-btn--primary {
  background: var(--d-accent);
  box-shadow: none;
  color: var(--d-on-accent);
}
@media (hover: hover) and (pointer: fine) {
  .vl-dashboard .vl-dash-btn--primary:hover:not(:disabled) {
    background: color-mix(in oklab, var(--d-accent) 88%, var(--d-text));
  }
}

.vl-dashboard .vl-dash-content {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-content: start;
  gap: 16px;
  min-width: 0;
}

/* Status hero ------------------------------------------------------------- */
.vl-dashboard .vl-dash-hero {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  min-width: 0;
  padding: 10px;
  border-radius: var(--d-r-card);
  background: color-mix(in oklab, var(--d-text) 6%, transparent);
}
.vl-dashboard .vl-dash-hero-copy {
  display: grid;
  gap: 2px;
  min-width: 0;
}
.vl-dashboard .vl-dash-hero-dot {
  flex: none;
  width: 8px;
  height: 8px;
  margin-top: 6px;
  border-radius: 50%;
  background: var(--d-text-3);
}
.vl-dashboard .vl-dash-hero[data-tone="ok"] .vl-dash-hero-dot { background: var(--d-success); }
.vl-dashboard .vl-dash-hero[data-tone="warn"] .vl-dash-hero-dot { background: var(--d-warning); }
.vl-dashboard .vl-dash-hero[data-tone="bad"] .vl-dash-hero-dot { background: var(--d-error); }
.vl-dashboard .vl-dash-hero-text {
  margin: 0;
  color: var(--d-text);
  font-size: 13px;
  font-weight: 550;
  line-height: 1.4;
  overflow-wrap: anywhere;
}
.vl-dashboard .vl-dash-hero-sub {
  margin: 0;
  color: var(--d-text-2);
  font-size: 12px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}

/* Stats ------------------------------------------------------------------- */
.vl-dashboard .vl-dash-stats {
  display: flex;
  flex-wrap: wrap;
  margin: 0;
  overflow: hidden;
  border-radius: var(--d-r-card);
  background: var(--d-surface);
  box-shadow: 0 0 0 1px var(--d-line);
  font-variant-numeric: tabular-nums;
  min-width: 0;
}
.vl-dashboard .vl-dash-stat {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-content: start;
  gap: 2px;
  flex: 1 1 148px;
  min-width: 0;
  padding: 12px 14px;
  box-shadow: 1px 0 var(--d-line-soft), 0 1px var(--d-line-soft);
}
.vl-dashboard .vl-dash-stat dt,
.vl-dashboard .vl-dash-stat-label {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  color: var(--d-text-2);
  font-size: 12px;
  line-height: 1.35;
  overflow-wrap: anywhere;
}
.vl-dashboard .vl-dash-stat dt .vl-icon { display:inline-flex; width:16px; height:16px; flex:none; }
.vl-dashboard .vl-dash-stat dd {
  display: grid;
  gap: 1px;
  min-width: 0;
  margin: 0;
}
.vl-dashboard .vl-dash-stat-value {
  color: var(--d-text);
  font-size: 17px;
  font-weight: 620;
  line-height: 1.3;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.vl-dashboard .vl-dash-stat-value--text {
  font-size: 16px;
}
.vl-dashboard .vl-dash-stat-sub {
  color: var(--d-text-3);
  font-size: 12px;
  line-height: 1.4;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.vl-dashboard .vl-dash-stat[data-tone="warn"] .vl-dash-stat-value { color: var(--d-warning); }
.vl-dashboard .vl-dash-stat[data-tone="danger"] .vl-dash-stat-value { color: var(--d-error); }

/* Section head ------------------------------------------------------------ */
.vl-dashboard .vl-dash-section {
  display: grid;
  align-content: start;
  gap: 10px;
  min-width: 0;
}
.vl-dashboard .vl-dash-section-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  min-height: 20px;
  min-width: 0;
  padding: 0 2px;
}
.vl-dashboard .vl-dash-section-title {
  margin: 0;
  color: var(--d-text);
  font-size: 15px;
  font-weight: 620;
  line-height: 1.4;
}
.vl-dashboard .vl-dash-section-aside {
  color: var(--d-text-3);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.vl-dashboard .vl-dash-note {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin: 0;
  padding: 8px 10px;
  border-radius: var(--d-r-control);
  background: var(--d-surface-2);
  color: var(--d-text-2);
  font-size: 12px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.vl-dashboard .vl-dash-note .vl-icon { width: 15px; height: 15px; margin-top: 1px; color: var(--d-text-3); }

/* Camera cards ------------------------------------------------------------ */
.vl-dashboard .vl-dash-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
  min-width: 0;
  align-items: start;
}
.vl-dashboard .vl-dash-cam {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-content: start;
  gap: 10px;
  width: 100%;
  min-width: 0;
  margin: 0;
  padding: 12px 14px;
  border: 0;
  border-radius: var(--d-r-card);
  background: var(--d-surface);
  box-shadow: 0 0 0 1px var(--d-line-soft);
  color: var(--d-text);
  font: inherit;
  text-align: left;
  text-decoration: none;
}
.vl-dashboard button.vl-dash-cam {
  cursor: pointer;
  transition:
    background-color var(--d-dur-fast) var(--d-ease),
    box-shadow var(--d-dur-fast) var(--d-ease),
    scale var(--d-dur-fast) var(--d-ease);
}
@media (hover: hover) and (pointer: fine) {
  .vl-dashboard button.vl-dash-cam:hover {
    background: color-mix(in oklab, var(--d-surface) 96.5%, var(--d-text));
    box-shadow: 0 0 0 1px var(--d-line);
  }
  .vl-dashboard button.vl-dash-cam:hover .vl-dash-cam-chevron { color: var(--d-text-2); transform: translateX(1px); }
}
.vl-dashboard button.vl-dash-cam:active { scale: 0.995; }
.vl-dashboard .vl-dash-cam[data-selected="true"] {
  box-shadow: 0 0 0 1px var(--d-accent);
}
.vl-dashboard .vl-dash-cam-head {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto auto;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.vl-dashboard .vl-dash-dot {
  flex: none;
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--d-text-3);
}
.vl-dashboard .vl-dash-dot[data-status="online"] { background: var(--d-success); }
.vl-dashboard .vl-dash-dot[data-status="offline"] { background: var(--d-error); }
.vl-dashboard .vl-dash-dot[data-status="unknown"] { background: var(--d-text-3); }
.vl-dashboard .vl-dash-cam-identity {
  display: grid;
  gap: 2px;
  min-width: 0;
}
.vl-dashboard .vl-dash-cam-name {
  color: var(--d-text);
  font-size: 14px;
  font-weight: 550;
  line-height: 1.35;
  overflow-wrap: anywhere;
}
.vl-dashboard .vl-dash-cam-sub {
  color: var(--d-text-2);
  font-size: 12px;
  line-height: 1.4;
  overflow-wrap: anywhere;
}
.vl-dashboard .vl-dash-cam-status {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--d-text-2);
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
}
.vl-dashboard .vl-dash-cam-status[data-status="online"] { color: var(--d-success); }
.vl-dashboard .vl-dash-cam-status[data-status="offline"] { color: var(--d-error); }
.vl-dashboard .vl-dash-cam-status[data-status="unknown"] { color: var(--d-text-3); }
.vl-dashboard .vl-dash-cam-chevron {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  color: var(--d-text-3);
  transition: transform var(--d-dur-fast) var(--d-ease), color var(--d-dur-fast) var(--d-ease);
}
.vl-dashboard .vl-dash-cam-chevron .vl-icon { width: 15px; height: 15px; }
.vl-dashboard .vl-dash-cam-facts {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px 12px;
  padding-top: 9px;
  border-top: 1px solid var(--d-line-soft);
  min-width: 0;
}
.vl-dashboard .vl-dash-fact {
  display: grid;
  gap: 2px;
  min-width: 0;
}
.vl-dashboard .vl-dash-fact-label {
  color: var(--d-text-2);
  font-size: 12px;
  line-height: 1.35;
}
.vl-dashboard .vl-dash-fact-value {
  color: var(--d-text);
  font-size: 12.5px;
  font-weight: 550;
  line-height: 1.4;
  overflow-wrap: anywhere;
}
.vl-dashboard .vl-dash-fact-value[data-quiet="true"] {
  color: var(--d-text-3);
  font-weight: 450;
}
.vl-dashboard .vl-dash-chips {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  min-width: 0;
}
.vl-dashboard .vl-dash-chip {
  display: inline-flex;
  align-items: center;
  max-width: 100%;
  min-height: 22px;
  padding: 1px 8px;
  border-radius: var(--d-r-pill);
  background: var(--d-surface-2);
  color: var(--d-text-2);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.vl-dashboard .vl-dash-chip--tag {
  background: transparent;
  box-shadow: inset 0 0 0 1px var(--d-line);
  color: var(--d-text-2);
}

/* Loading skeleton -------------------------------------------------------- */
.vl-dashboard .vl-dash-loading {
  display: grid;
  gap: 16px;
  min-width: 0;
}
.vl-dashboard .vl-dash-skeleton {
  position: relative;
  overflow: hidden;
  border-radius: var(--d-r-card);
  background: var(--d-surface);
  box-shadow: 0 0 0 1px var(--d-line-soft);
  animation: vl-dash-pulse 1.4s ease-in-out infinite alternate;
}
.vl-dashboard .vl-dash-skeleton--hero {
  height: 66px;
  background: var(--d-surface-2);
  box-shadow: none;
  padding: 14px;
  display: flex;
  align-items: center;
  gap: 12px;
}
.vl-dashboard .vl-dash-skeleton-dot {
  flex: none;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: var(--d-surface-3);
}
.vl-dashboard .vl-dash-skeleton-copy {
  display: grid;
  gap: 7px;
  flex: 1 1 auto;
  min-width: 0;
}
.vl-dashboard .vl-dash-skeleton-line {
  display: block;
  height: 12px;
  width: 58%;
  max-width: 280px;
  border-radius: 4px;
  background: var(--d-surface-3);
}
.vl-dashboard .vl-dash-skeleton-line--short { width: 34%; height: 10px; }
.vl-dashboard .vl-dash-skeleton--stats {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 1px;
  padding: 0;
}
.vl-dashboard .vl-dash-skeleton-stat {
  display: grid;
  gap: 8px;
  padding: 12px;
  background: var(--d-surface);
  box-shadow: 1px 0 var(--d-line-soft), 0 1px var(--d-line-soft);
}
.vl-dashboard .vl-dash-skeleton--card {
  display: grid;
  gap: 10px;
  padding: 14px;
}
.vl-dashboard .vl-dash-skeleton-row {
  display: flex;
  align-items: center;
  gap: 10px;
}

/* Error and empty states -------------------------------------------------- */
.vl-dashboard .vl-dash-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  min-height: 240px;
  padding: 32px 16px;
  color: var(--d-text-2);
  font-size: 13px;
  line-height: 1.5;
  text-align: center;
}
.vl-dashboard .vl-dash-state .vl-icon { width: 26px; height: 26px; color: var(--d-text-3); }
.vl-dashboard .vl-dash-state[data-kind="error"] .vl-icon { color: var(--d-error); }
.vl-dashboard .vl-dash-state-title {
  margin: 0;
  color: var(--d-text);
  font-size: 16px;
  font-weight: 620;
  line-height: 1.35;
}
.vl-dashboard .vl-dash-state-text {
  margin: 0;
  max-width: 40ch;
  color: var(--d-text-2);
  font-size: 13px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.vl-dashboard .vl-dash-state .vl-dash-btn { margin-top: 4px; }

@media (max-width: 599px) {
  .vl-dashboard .vl-dash-inner { padding-top: 8px; gap: 12px; }
  .vl-dashboard .vl-dash-content { gap: 12px; }
  .vl-dashboard .vl-dash-loading { gap: 12px; }
  .vl-dashboard .vl-dash-hero-text { font-size: 13px; }
}
@media (min-width: 700px) {
  .vl-dashboard .vl-dash-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
  .vl-dashboard .vl-dash-skeleton--stats { grid-template-columns: repeat(4, minmax(0, 1fr)); }
}
@media (min-width: 900px) {
  .vl-dashboard { --d-gutter: clamp(20px, 2vw, 32px); }
  .vl-dashboard .vl-dash-inner { gap: 20px; padding-top: 20px; padding-bottom: 24px; }
  .vl-dashboard .vl-dash-content { gap: 20px; }
  .vl-dashboard .vl-dash-loading { gap: 20px; }
  .vl-dashboard .vl-dash-title { font-size: 22px; letter-spacing: -0.015em; }
  .vl-dashboard .vl-dash-hero {
    align-items: center;
    padding: 14px 18px;
    background: var(--d-surface);
    box-shadow: inset 0 0 0 1px var(--d-line-soft);
  }
  .vl-dashboard .vl-dash-hero-dot { margin-top: 0; }
  .vl-dashboard .vl-dash-hero-text { font-size: 20px; line-height: 1.3; }
  .vl-dashboard .vl-dash-hero-sub { font-size: 14px; }
  .vl-dashboard .vl-dash-stat { padding: 14px 16px; }
  .vl-dashboard .vl-dash-stat-value { font-size: 22px; }
  .vl-dashboard .vl-dash-stat-value--text { font-size: 19px; }
  .vl-dashboard .vl-dash-stat dt { font-size: 13px; }
  .vl-dashboard .vl-dash-stat-sub { font-size: 12px; }
  .vl-dashboard .vl-dash-section { gap: 12px; }
  .vl-dashboard .vl-dash-section-title { font-size: 17px; }
  .vl-dashboard .vl-dash-grid { gap: 16px; }
  .vl-dashboard .vl-dash-cam { gap: 16px; padding: 18px; box-shadow: inset 0 0 0 1px var(--d-line-soft); }
  .vl-dashboard .vl-dash-cam-name { font-size: 18px; font-weight: 620; line-height: 1.3; }
  .vl-dashboard .vl-dash-cam-sub { font-size: 13px; }
  .vl-dashboard .vl-dash-cam-chevron .vl-icon { width: 17px; height: 17px; }
  .vl-dashboard .vl-dash-cam-facts { gap: 14px 18px; padding-top: 12px; }
  .vl-dashboard .vl-dash-fact-label { font-size: 12px; }
  .vl-dashboard .vl-dash-fact-value { font-size: 14px; }
  .vl-dashboard .vl-dash-chip { min-height: 24px; padding: 2px 9px; font-size: 12px; }
  .vl-dashboard .vl-dash-note { padding: 10px 12px; font-size: 13px; }
}
@media (min-width: 1180px) {
  .vl-dashboard .vl-dash-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}
@media (max-width: 720px), (pointer: coarse) {
  .vl-dashboard .vl-dash-iconbtn { width: 44px; height: 44px; min-height: 44px; }
  .vl-dashboard .vl-dash-btn { min-height: 44px; }
}
.vl-dashboard .vl-dash-pill-btn { min-height: 32px; }
@media (max-width: 899px), (pointer: coarse) {
  .vl-dashboard .vl-dash-pill-btn { min-height: 44px; }
}
@media (pointer: coarse) {
  .vl-dashboard .vl-dash-cam { min-height: 44px; }
}
@keyframes vl-dash-spin { to { transform: rotate(360deg); } }
@keyframes vl-dash-pulse { from { opacity: 0.72; } to { opacity: 1; } }
@media (prefers-reduced-motion: reduce) {
  .vl-dashboard *,
  .vl-dashboard *::before,
  .vl-dashboard *::after {
    animation: none !important;
    transition: none !important;
  }
}
/* Refined consumer dashboard: section tabs, real-data panels and charts -- */
.vl-dash-tabs {
  display: flex;
  align-items: stretch;
  justify-content: center;
  gap: 0;
  width: 100%;
  min-width: 0;
  overflow-x: auto;
  scrollbar-width: none;
  border-bottom: 1px solid var(--d-line-soft);
}
.vl-dash-tabs::-webkit-scrollbar { display: none; }
.vl-dash-tab {
  position: relative;
  display: inline-flex;
  flex: 0 1 auto;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-width: 0;
  min-height: 44px;
  padding: 0 12px;
  border: 0;
  background: transparent;
  color: var(--d-text-2);
  font-size: 12px;
  font-weight: 550;
  white-space: nowrap;
  cursor: pointer;
}
.vl-dash-tab .vl-icon { width: 16px; height: 16px; }
.vl-dash-tab[aria-selected="true"] { color: var(--d-text); }
.vl-dash-tab[aria-selected="true"]::after {
  content: "";
  position: absolute;
  left: 8px;
  right: 8px;
  bottom: 0;
  height: 2px;
  border-radius: 2px;
  background: var(--d-accent);
}
.vl-dash-pane {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 16px;
  align-content: start;
  width: 100%;
  min-width: 0;
}
.vl-dash-overview-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 16px;
  width: 100%;
  min-width: 0;
}
.vl-dash-overview-main,
.vl-dash-overview-side {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 16px;
  align-content: start;
  width: 100%;
  min-width: 0;
}
.vl-dash-panel {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  padding: 14px;
  border-radius: var(--d-r-card);
  background: var(--d-surface);
  box-shadow: inset 0 0 0 1px var(--d-line-soft);
}
.vl-dash-panel-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-width: 0; }
.vl-dash-panel-title {
  min-width: 0;
  margin: 0;
  overflow: hidden;
  color: var(--d-text);
  font-size: 15px;
  font-weight: 620;
  line-height: 1.35;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.vl-dash-pill-btn {
  flex: none;
  min-height: 32px;
  padding: 0 12px;
  border: 0;
  border-radius: var(--d-r-control);
  background: var(--d-surface-2);
  box-shadow: inset 0 0 0 1px var(--d-line);
  color: var(--d-text);
  font-size: 12px;
  font-weight: 550;
  cursor: pointer;
}
.vl-dash-pill-btn:hover { background: var(--d-hover); }
.vl-dash-recent { padding: 14px; background: var(--d-surface); box-shadow: inset 0 0 0 1px var(--d-line-soft); }
.vl-dash-recent .vl-dash-panel-head { padding: 0 2px; }
.vl-dash-clips { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.vl-dash-clip {
  position: relative;
  display: block;
  width: 100%;
  aspect-ratio: 16 / 9;
  padding: 0;
  overflow: hidden;
  border: 1px solid var(--d-line);
  border-radius: 10px;
  background: color-mix(in oklab, var(--d-bg), #000 14%);
  color: #fff;
  text-align: left;
  cursor: pointer;
}
.vl-dash-clip-thumb { position: absolute; inset: 0; display: grid; place-items: center; color: var(--d-text-3); }
.vl-dash-clip-thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
.vl-dash-clip-meta {
  position: absolute;
  inset: auto 0 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 22px 8px 8px;
  background: linear-gradient(transparent, rgb(0 0 0 / 58%));
  font-size: 12px;
  font-weight: 550;
}
.vl-dash-clip-kind { display: inline-flex; align-items: center; gap: 4px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.vl-dash-clip-kind .vl-icon { width: 15px; height: 15px; flex: none; }
.vl-dash-clip-time {
  flex: none;
  padding: 2px 5px;
  border-radius: 4px;
  background: rgb(0 0 0 / 58%);
  font-weight: 620;
  font-variant-numeric: tabular-nums;
}
.vl-dash-bars { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; min-width: 0; }
.vl-dash-bar-row { display: grid; grid-template-columns: minmax(64px, 92px) minmax(0, 1fr) auto; align-items: center; gap: 8px; min-width: 0; font-size: 12px; }
.vl-dash-bar-label { overflow: hidden; color: var(--d-text-2); text-overflow: ellipsis; white-space: nowrap; }
.vl-dash-bar-track { height: 6px; overflow: hidden; border-radius: 999px; background: var(--d-surface-3); }
.vl-dash-bar-fill { display: block; height: 100%; border-radius: 999px; background: var(--d-accent); }
.vl-dash-bar-value { color: var(--d-text); font-variant-numeric: tabular-nums; white-space: nowrap; }
.vl-dash-chart-empty { margin: 0; color: var(--d-text-2); font-size: 12px; }
.vl-dash-health {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 0;
  width: 100%;
  min-width: 0;
}
.vl-dash-health-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  max-width: 100%;
  min-height: 34px;
  border-top: 1px solid var(--d-line-soft);
  font-size: 13px;
}
.vl-dash-health-row:first-child { border-top: 0; }
.vl-dash-health-name {
  flex: 1 1 auto;
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  color: var(--d-text);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.vl-dash-health-state {
  flex: 0 0 auto;
  color: var(--d-text-2);
  font-size: 12px;
  white-space: nowrap;
}
.vl-dash-activity-grid { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; }
.vl-dash-filters { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; }
.vl-dash-filter-btn {
  min-height: 32px;
  padding: 0 12px;
  border: 1px solid var(--d-line);
  border-radius: 9px;
  background: transparent;
  color: var(--d-text-2);
  font-size: 12px;
  font-weight: 550;
  cursor: pointer;
}
.vl-dash-filter-btn[aria-pressed="true"] { border-color: transparent; background: var(--d-select); color: var(--d-text); }
.vl-dash-overview .vl-dash-stats {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0;
  background: var(--d-surface);
}
.vl-dash-overview .vl-dash-stat { flex: none; min-width: 0; }
.vl-dash-overview .vl-dash-stat-sub { white-space: normal; overflow-wrap: anywhere; }

@media (min-width: 900px) {
  .vl-dash-overview-grid { grid-template-columns: minmax(0, 1.7fr) minmax(320px, 1fr); gap: 18px; }
  .vl-dash-clips { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .vl-dash-activity-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .vl-dash-tabs { justify-content: center; }
  .vl-dash-tab { padding: 0 16px; font-size: 13px; min-height: 40px; }
  .vl-dash-overview .vl-dash-stats { grid-template-columns: repeat(4, minmax(0, 1fr)); }
  .vl-dash-overview .vl-dash-stat { flex: none; }
}
@media (max-width: 899px) {
  .vl-dash-pill-btn { min-height: 44px; }
  .vl-dash-tabs {
    justify-content: stretch;
    width: calc(100% + (var(--d-gutter) * 2));
    margin-inline: calc(-1 * var(--d-gutter));
    padding-inline: 4px;
    border-bottom-color: transparent;
  }
  .vl-dash-tab {
    flex: 1 1 0;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
    min-height: 52px;
    padding: 5px 2px 6px;
    font-size: 11px;
    line-height: 1.1;
  }
  .vl-dash-tab .vl-icon { width: 17px; height: 17px; }
  .vl-dash-dash-inner,
  .vl-dash-inner { padding-bottom: calc(84px + env(safe-area-inset-bottom, 0px)); }
  .vl-dash-panel { padding: 12px; }
  .vl-dash-recent { padding: 12px; }
  .vl-dash-overview .vl-dash-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .vl-dash-stats { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .vl-dash-stat-sub { white-space: normal; overflow-wrap: anywhere; }
  .vl-dash-bar-row { grid-template-columns: minmax(60px, 82px) minmax(0, 1fr) auto; }
}

/* Shared overview geometry: compact tab rail and single operational card.
   Mobile reads status, system, footage, analytics; wide screens keep footage
   in the larger lane and system/health in the operational lane. */
.vl-dashboard .vl-dash-inner { padding-top: 0; gap: 20px; }
.vl-dash-tabs { border-bottom: 0; gap: 22px; }
.vl-dash-tab { padding: 0 3px; min-height: 42px; font-size: 14px; }
.vl-dash-tab[aria-selected="true"]::after { left: 0; right: 0; bottom: 1px; }
.vl-dashboard .vl-dash-hero-copy { display: flex; flex-wrap: wrap; align-items: baseline; column-gap: 16px; row-gap: 4px; }
.vl-dashboard .vl-dash-hero-dot { margin-top: 0; }
.vl-dashboard .vl-dash-hero { align-items: center; }
.vl-dash-metrics { gap: 8px; padding-bottom: 8px; }
.vl-dash-metrics .vl-dash-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); border-radius: 0; background: transparent; box-shadow: none; }
.vl-dash-metrics .vl-dash-stat { padding: 10px; }
.vl-dash-metrics .vl-dash-stat:last-child { grid-column: 1 / -1; }
.vl-dash-metrics .vl-dash-stat-value--text { font-size: inherit; }
.vl-dash-metrics .vl-dash-stat-value { font-size: 18px; }
.vl-dash-clip { border: 0; }
.vl-dash-clip-kind > span:not(.vl-icon) { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.vl-dash-clip-kind .vl-icon { width: 24px; height: 22px; padding: 4px; border-radius: 4px; background: rgb(0 0 0 / 60%); }
.vl-dash-pill-btn { box-shadow: none; background: var(--d-surface-3); }
@media (min-width: 900px) {
  .vl-dash-overview-grid { grid-template-columns: minmax(0, 2fr) minmax(320px, 1fr); gap: 20px; }
  .vl-dash-overview-main, .vl-dash-overview-side, .vl-dash-pane { gap: 20px; }
  .vl-dash-recent { padding: 18px; gap: 14px; }
  .vl-dash-panel-title { font-size: 17px; }
  .vl-dash-clips { gap: 10px; }
  .vl-dash-metrics .vl-dash-stat-value { font-size: 22px; }
  .vl-dash-metrics .vl-dash-stat { padding: 10px 12px 12px; }
}
@media (max-width: 899px) {
  .vl-dashboard .vl-dash-inner { padding-top: 0; gap: 8px; }
  .vl-dash-tabs { justify-content: center; gap: 4px; }
  .vl-dash-tab { flex: 0 1 64px; min-width: 44px; min-height: 44px; font-size: 12px; gap: 2px; padding: 0 2px; }
  .vl-dash-tab .vl-icon { width: 15px; height: 15px; }
  .vl-dash-pane, .vl-dash-overview-grid { gap: 12px; }
  .vl-dash-overview-main, .vl-dash-overview-side { display: contents; }
  .vl-dash-metrics { order: -1; gap: 4px; padding: 10px; }
  .vl-dash-metrics .vl-dash-stat { padding: 8px 2px; }
  .vl-dash-metrics .vl-dash-stat:nth-child(even) { padding-left: 10px; }
  .vl-dash-recent { padding: 10px; gap: 12px; }
  .vl-dash-clips { gap: 6px; }
  .vl-dash-pill-btn { min-height: 32px; position: relative; }
  .vl-dash-pill-btn::after { content: ""; position: absolute; inset: -6px 0; }
  .vl-dashboard .vl-dash-hero-copy { column-gap: 12px; }
  .vl-dashboard .vl-dash-hero-sub { font-size: 12px; }
}

/* One compact activity surface: labels and source coverage share the same
   grid; unavailable values remain honest rather than empty chart bars. */
.vl-dashboard .vl-dash-detections { gap:8px; }
.vl-dashboard .vl-dash-detections .vl-dash-stats {
  display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); background:transparent;
  border-radius:0; box-shadow:none;
}
.vl-dashboard .vl-dash-detections .vl-dash-stat {
  padding:10px 8px; gap:4px; box-shadow:1px 0 var(--d-line-soft),0 1px var(--d-line-soft);
}
.vl-dashboard .vl-dash-detections .vl-dash-stat dt .vl-icon {
  display:inline-flex; width:16px; height:16px; flex:none; color:var(--d-text-3);
}
.vl-dashboard .vl-dash-detections .vl-dash-stat-value { font-size:22px; font-weight:650; }
.vl-dashboard .vl-dash-detections .vl-dash-stat-sub { font-size:11px; }
.vl-dashboard .vl-dash-detections .vl-dash-stat[data-missing="true"] .vl-dash-stat-value { color:var(--d-text-3); }
.vl-dashboard .vl-dash-detections .vl-dash-coverage {
  color:var(--d-text-3); font-size:12px; line-height:1.4; margin:2px 0 0;
}
.vl-dashboard .vl-dash-health-row button { min-width:0; }
@media (min-width:900px) {
  .vl-dashboard .vl-dash-detections .vl-dash-stats { grid-template-columns:repeat(2,minmax(0,1fr)); }
  .vl-dashboard .vl-dash-detections .vl-dash-stat-value { font-size:26px; }
}
@media (max-width:899px) {
  .vl-dashboard .vl-dash-detections { order:-1; }
}


/* Camera inventory only: thumbnail, identity and useful status in one compact
   surface. Grid tracks respond to the actual available panel width. */
.vl-dashboard .vl-dash-camera-pane .vl-dash-grid {
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 355px), 1fr));
  align-items: stretch;
  gap: 8px;
}
.vl-dashboard .vl-dash-camera-pane .vl-dash-cam {
  grid-template-columns: minmax(84px, 31%) minmax(0,1fr) 14px;
  align-items: center;
  gap: 10px;
  padding: 8px;
}
.vl-dashboard .vl-dash-cam-preview {
  position: relative; display: grid; place-items: center;
  width: 100%; aspect-ratio: 16/9; min-width: 0;
  border-radius: 7px; overflow: hidden; background: var(--d-surface-2);
  color: var(--d-text-3);
}
.vl-dashboard .vl-dash-cam-preview img {
  position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover;
}
.vl-dashboard .vl-dash-camera-pane .vl-dash-cam-identity { gap: 4px; }
.vl-dashboard .vl-dash-camera-pane .vl-dash-cam-name { font-size: 14px; line-height: 1.3; }
.vl-dashboard .vl-dash-camera-pane .vl-dash-cam-status { font-size: 11px; line-height: 1.25; }
.vl-dashboard .vl-dash-camera-pane .vl-dash-dot { width: 6px; height: 6px; }
.vl-dashboard .vl-dash-camera-pane .vl-dash-cam-sub { font-size: 11px; line-height: 1.35; }
.vl-dashboard .vl-dash-cam-features {
  display: flex; flex-wrap: wrap; align-items: center; gap: 4px 9px; min-width: 0;
}
.vl-dashboard .vl-dash-cam-feature {
  display: inline-flex; align-items: center; gap: 4px;
  font-size: 11px; line-height: 1.35; color: var(--d-text-2); min-width: 0;
}
.vl-dashboard .vl-dash-cam-feature .vl-icon { width: 12px; height: 12px; }
.vl-dashboard .vl-dash-camera-toolbar {
  display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap;
  gap: 8px; min-width: 0;
}
.vl-dashboard .vl-dash-camera-summary { color: var(--d-text-2); font-size: 12px; }
.vl-dashboard .vl-dash-camera-toolbar .vl-dash-filter-btn { min-height: 36px; padding-inline: 10px; }
.vl-dashboard .vl-dash-camera-empty { padding: 16px; color: var(--d-text-2); text-align: center; }
@media (min-width: 900px) {
  .vl-dashboard .vl-dash-camera-pane .vl-dash-grid { gap: 12px; }
  .vl-dashboard .vl-dash-camera-pane .vl-dash-cam { padding: 12px; gap: 12px; }
  .vl-dashboard .vl-dash-camera-pane .vl-dash-cam-name { font-size: 15px; }
}
@media (max-width: 720px), (pointer: coarse) {
  .vl-dashboard .vl-dash-camera-toolbar .vl-dash-filter-btn { min-height: 44px; min-width: 44px; }
}
`;

function ensureStyles(root) {
  if (typeof document === "undefined" || !root) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = DASHBOARD_CSS;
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
    name: valueText(raw.name) || valueText(raw.phonename) || uidd,
    status,
    online: status === "online",
    model: valueText(raw.model),
    resolution: valueText(raw.resolution),
    firmware: valueText(raw.firmware),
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
    thumbnailUrl: valueText(raw.thumbnail_url),
    siteName: valueText(raw.site_name),
  };
}

function computeCounts(cameras) {
  const hasRecording = cameras.some((camera) => typeof camera.cloudRecording === "boolean");
  const hasAnalytics = cameras.some((camera) => typeof camera.analytics === "boolean");
  const hasLive = cameras.some((camera) => typeof camera.mainstreamLive === "boolean");
  const hasLpr = cameras.some((camera) => typeof camera.lpr === "boolean");
  return {
    cameras: cameras.length,
    online: cameras.filter((camera) => camera.status === "online").length,
    offline: cameras.filter((camera) => camera.status === "offline").length,
    liveCapable: hasLive
      ? cameras.filter((camera) => camera.mainstreamLive === true).length
      : null,
    activeStreams: null,
    recording: hasRecording
      ? cameras.filter((camera) => camera.cloudRecording === true).length
      : null,
    analytics: hasAnalytics
      ? cameras.filter((camera) => camera.analytics === true).length
      : null,
    lpr: hasLpr ? cameras.filter((camera) => camera.lpr === true).length : null,
  };
}

function normalizeAnalytics(raw) {
  if (!raw || typeof raw !== "object") return null;
  const normalize = (entry, valueKey) => {
    const state = ["available","not_enabled","unavailable","partial"].includes(entry?.state) ? entry.state : "unavailable";
    return {
      state,
      value: state === "available" ? nonNegativeInt(entry?.[valueKey]) : null,
      cameras: nonNegativeInt(entry?.camera_count),
    };
  };
  const smart = normalize(raw.smart_motion, "count");
  const labels = new Map();
  if (smart.state === "available" && Array.isArray(raw.smart_motion.labels)) {
    for (const row of raw.smart_motion.labels) {
      const label = valueText(row?.label);
      const count = nonNegativeInt(row?.count);
      // Never sum duplicate or ambiguous source labels.
      if (label && count !== null && !labels.has(label.toLowerCase())) labels.set(label.toLowerCase(),count);
    }
  }
  return {
    start: nonNegativeInt(raw.start_ms), end: nonNegativeInt(raw.end_ms),
    smart: {...smart, labels}, people: {...normalize(raw.people_counting,"count"), out:raw.people_counting?.state === "available" ? nonNegativeInt(raw.people_counting?.out) : null},
    lpr: normalize(raw.lpr,"detections"),
  };
}

function normalizeDashboardData(raw) {
  const rawCameras = Array.isArray(raw.cameras) ? raw.cameras : [];
  const cameras = rawCameras.map(normalizeCamera).filter(Boolean);
  const computed = computeCounts(cameras);
  return {
    entryId: valueText(raw.entry_id) || null,
    uptimeSeconds: nonNegativeInt(raw.integration_uptime_seconds),
    counts: {
      cameras: nonNegativeInt(raw.camera_count) ?? computed.cameras,
      online: nonNegativeInt(raw.online_count) ?? computed.online,
      offline: nonNegativeInt(raw.offline_count) ?? computed.offline,
      liveCapable: nonNegativeInt(raw.live_count) ?? computed.liveCapable,
      activeStreams: nonNegativeInt(raw.active_live_streams),
      recording: nonNegativeInt(raw.recording_count) ?? computed.recording,
      analytics: nonNegativeInt(raw.analytics_count) ?? computed.analytics,
      lpr: nonNegativeInt(raw.lpr_count) ?? computed.lpr,
    },
    cameras,
    source: "dashboard",
    analytics: normalizeAnalytics(raw.analytics),
    capabilities: null,
    entries: [],
  };
}

function normalizeStateData(state) {
  const rawCameras = Array.isArray(state.cameras) ? state.cameras : [];
  const cameras = rawCameras.map(normalizeCamera).filter(Boolean);
  const computed = computeCounts(cameras);
  return {
    entryId: valueText(state.entry_id) || null,
    uptimeSeconds: null,
    counts: computed,
    cameras,
    source: "state",
    analytics: null,
    capabilities:
      state.capabilities && typeof state.capabilities === "object"
        ? { ...state.capabilities }
        : null,
    entries: Array.isArray(state.entries) ? state.entries.slice() : [],
  };
}

/**
 * Create the Dashboard view.
 * @param {object} client Videoloft client from the panel shell (W7/R1).
 * @param {object} ctx Shared panel context from the shell (W7).
 * @returns {{element: HTMLElement, activate(): void, deactivate(): void, setSelection(uidds: string[]|null): void, refresh(): void, destroy(): void}}
 */
export function createDashboardView(client, ctx = {}) {
  const state = {
    status: "idle",
    refreshing: false,
    loadedAt: 0,
    data: null,
    error: null,
    seq: 0,
    selection: null,
    tab: "overview",
    events: [],
    eventsMeta: {},
    eventsError: null,
    cameraFilter: "all",
    activityRange: "24h",
  };

  let destroyed = false;
  let active = false;

  const root = setTestId(make("section", "vl-dashboard"), "dashboard-view");
  root.setAttribute("aria-label", "Videoloft dashboard");
  ensureStyles(root);

  const inner = make("div", "vl-dash-inner");
  const header = make("div", "vl-dash-tabs");
  header.setAttribute("role", "tablist");
  header.setAttribute("aria-label", "Dashboard sections");
  const DASH_TABS = [
    ["overview", "Overview", "overview"],
    ["cameras", "Cameras", "camera"],
    ["activity", "Activity", "activity"],
    ["system", "System", "server"],
  ];
  const tabButtons = new Map();
  const selectTab = (next) => {
    if (!DASH_TABS.some(([id]) => id === next)) return;
    state.tab = next;
    for (const [id, btn] of tabButtons) {
      const active = id === next;
      btn.setAttribute("aria-selected", active ? "true" : "false");
      btn.tabIndex = active ? 0 : -1;
    }
    render();
  };
  for (const [id, label, iconName] of DASH_TABS) {
    const btn = setTestId(make("button", "vl-dash-tab"), `dashboard-tab-${id}`);
    btn.type = "button";
    btn.setAttribute("role", "tab");
    btn.setAttribute("aria-controls", `vl-dash-pane-${id}`);
    btn.setAttribute("aria-selected", id === state.tab ? "true" : "false");
    btn.tabIndex = id === state.tab ? 0 : -1;
    btn.append(icon(iconName), make("span", "", label));
    btn.addEventListener("click", () => selectTab(id));
    btn.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      const index = DASH_TABS.findIndex(([tabId]) => tabId === id);
      const next = (index + (event.key === "ArrowRight" ? 1 : -1) + DASH_TABS.length) % DASH_TABS.length;
      const nextId = DASH_TABS[next][0];
      selectTab(nextId);
      tabButtons.get(nextId)?.focus();
    });
    btn.dataset.tab = id;
    header.appendChild(btn);
    tabButtons.set(id, btn);
  }

  const refreshBtn = setTestId(make("button", "vl-dash-iconbtn"), "dashboard-refresh");
  refreshBtn.type = "button";
  refreshBtn.setAttribute("aria-label", "Refresh dashboard");
  refreshBtn.title = "Refresh dashboard";
  refreshBtn.appendChild(icon("refresh"));

  const contentHost = make("div", "vl-dash-content");
  contentHost.setAttribute("data-testid", "dashboard-content");
  inner.append(header, contentHost);
  const srTitle = make("h1", "vl-visually-hidden", "Dashboard");
  root.append(srTitle, inner);

  function notify(message, kind = "error") {
    if (typeof ctx.showToast === "function") {
      try {
        ctx.showToast(message, kind);
      } catch {
        /* ignore toast failures */
      }
    }
  }

  function renderHeader() {
    const busy = state.status === "loading" || state.refreshing;
    refreshBtn.disabled = state.status === "loading" || state.refreshing;
    refreshBtn.setAttribute("aria-busy", busy ? "true" : "false");
  }

  function statCard({ id, label, value, sub, tone, iconName, textValue }) {
    const stat = setTestId(make("div", "vl-dash-stat"), `dashboard-stat-${id}`);
    if (tone) stat.dataset.tone = tone;
    const dt = make("dt", "vl-dash-stat-label");
    if (iconName) dt.appendChild(icon(iconName));
    dt.appendChild(make("span", "", label));
    const dd = make("dd");
    const strong = make(
      "strong",
      `vl-dash-stat-value${textValue ? " vl-dash-stat-value--text" : ""}`,
      value
    );
    if (typeof value === "string") strong.title = value;
    dd.appendChild(strong);
    if (sub) dd.appendChild(make("span", "vl-dash-stat-sub", sub));
    stat.append(dt, dd);
    return stat;
  }

  function numericOrDash(value) {
    return typeof value === "number" && Number.isFinite(value) ? String(value) : "—";
  }

  function cameraThumbnail(camera, data) {
    let url = camera.thumbnailUrl;
    if (!url && typeof ctx.getState === "function") {
      try {
        const cached = ctx.getState();
        if (cached?.entry_id === data.entryId) {
          const match = cached.cameras?.find((row) => row.uidd === camera.uidd);
          url = valueText(match?.thumbnail_url);
        }
      } catch { /* Missing cached thumbnail is safe. */ }
    }
    // Only the already-authorised local thumbnail route; never start a live
    // session to populate this inventory card, or load external image URLs.
    return typeof url === "string" &&
      /^\/api\/videoloft\/media\/[^/\\?#]+\/thumbnail(?:\?.*)?$/.test(url)
      ? url : "";
  }

  function knownMetadata(value) {
    return Boolean(value && !/^(unknown|not reported|unavailable|n\/a|-)$/i.test(value));
  }

  function buildCameraCard(camera, data) {
    const interactive = typeof ctx.openCamera === "function";
    const tag = interactive ? "button" : "article";
    const card = setTestId(make(tag, "vl-dash-cam"), "dashboard-camera-card");
    card.dataset.uidd = camera.uidd;
    card.dataset.status = camera.status;
    if (interactive) {
      card.type = "button";
      card.setAttribute(
        "aria-label",
        `Open ${camera.name} live stream (${statusLabel(camera.status)})`
      );
      card.addEventListener("click", () => {
        if (destroyed) return;
        try {
          ctx.openCamera(camera.uidd);
        } catch {
          /* ignore host navigation failure */
        }
      });
    }
    if (state.selection && state.selection.includes(camera.uidd)) {
      card.dataset.selected = "true";
    }

    const preview = make("span", "vl-dash-cam-preview");
    preview.appendChild(icon("camera"));
    const thumbnail = cameraThumbnail(camera, data);
    if (thumbnail) {
      const image = document.createElement("img");
      image.alt = "";
      image.loading = "lazy";
      image.decoding = "async";
      image.addEventListener("error", () => image.remove(), { once: true });
      image.src = thumbnail;
      preview.appendChild(image);
    }

    const identity = make("span", "vl-dash-cam-identity");
    identity.appendChild(make("strong", "vl-dash-cam-name", camera.name));
    const status = make("span", "vl-dash-cam-status");
    status.dataset.status = camera.status;
    const dot = make("span", "vl-dash-dot");
    dot.dataset.status = camera.status;
    dot.setAttribute("aria-hidden", "true");
    status.append(dot, make("span", "", statusLabel(camera.status)));
    identity.appendChild(status);
    const meta = [camera.model, camera.resolution].filter(knownMetadata);
    if (camera.siteName && knownMetadata(camera.siteName)) meta.push(camera.siteName);
    if (meta.length) identity.appendChild(make("span", "vl-dash-cam-sub", meta.join(" · ")));

    const capabilities = [];
    if (camera.cloudRecording === true) capabilities.push(["video", "Recording enabled"]);
    else if (camera.cloudRecording === false) capabilities.push(["video", "Recording off"]);
    if (camera.analytics === true) capabilities.push(["activity", "Analytics"]);
    if (camera.lpr === true) capabilities.push(["lpr", "LPR"]);
    if (camera.liveViewers > 0) capabilities.push(["person", viewersLabel(camera.liveViewers)]);
    if (capabilities.length) {
      const details = make("span", "vl-dash-cam-features");
      for (const [symbol, label] of capabilities) {
        const feature = make("span", "vl-dash-cam-feature");
        feature.append(icon(symbol), make("span", "", label));
        details.appendChild(feature);
      }
      identity.appendChild(details);
    }

    card.append(preview, identity);
    if (interactive) {
      const chev = make("span", "vl-dash-cam-chevron");
      chev.appendChild(icon("chevron"));
      card.appendChild(chev);
    }
    return card;
  }

  function buildHero(data) {
    const counts = data.counts;
    const total = counts.cameras;
    const offline = counts.offline;
    const online = counts.online;
    const knownStatuses = online + offline;
    const unknown = Math.max(0, total - knownStatuses);
    let tone = "ok";
    let headline = "";
    if (offline > 0 && online > 0) {
      tone = "warn";
      headline = `${offline} camera${offline === 1 ? "" : "s"} offline`;
    } else if (offline > 0) {
      tone = "bad";
      headline = `${offline} camera${offline === 1 ? "" : "s"} offline`;
    } else if (unknown > 0 && online === 0) {
      tone = "warn";
      headline = "Camera status unknown";
    } else if (total === 1 && online === 1) {
      tone = "ok";
      headline = "Camera online";
    } else {
      tone = "ok";
      headline = `All ${total} cameras online`;
    }
    const parts = [];
    if (offline > 0 && online > 0) parts.push(`${online} of ${total} online`);
    if (offline > 0 && online === 0) parts.push("No cameras online");
    if (unknown > 0 && offline === 0 && online > 0) parts.push(`${unknown} status unknown`);
    if (data.counts.activeStreams !== null) {
      const streams = data.counts.activeStreams;
      parts.push(
        streams > 0
          ? `${streams} active live stream${streams === 1 ? "" : "s"}`
          : "No active live streams"
      );
    } else if (data.counts.liveCapable !== null) {
      const liveCapable = data.counts.liveCapable;
      parts.push(`${liveCapable} live-capable camera${liveCapable === 1 ? "" : "s"}`);
    }
    if (data.counts.recording !== null) {
      parts.push(`Recording on ${data.counts.recording}`);
    }
    if (data.source === "state") {
      parts.push("Cached Home Assistant camera state");
    }

    const hero = setTestId(make("section", "vl-dash-hero"), "dashboard-status");
    hero.dataset.tone = tone;
    hero.setAttribute("role", "status");
    const dot = make("span", "vl-dash-hero-dot");
    dot.setAttribute("aria-hidden", "true");
    const copy = make("div", "vl-dash-hero-copy");
    copy.appendChild(setTestId(make("p", "vl-dash-hero-text", headline), "dashboard-status-text"));
    copy.appendChild(make("p", "vl-dash-hero-sub", parts.join(" · ")));
    hero.append(dot, copy);
    return hero;
  }

  function buildStats(data) {
    const counts = data.counts;
    const stats = setTestId(make("dl", "vl-dash-stats"), "dashboard-stats");
    stats.appendChild(
      statCard({
        id: "cameras",
        label: "Total cameras",
        value: numericOrDash(counts.cameras),
        sub: counts.cameras === 0 ? "No cameras reported" : null,
        iconName: "camera",
      })
    );
    stats.appendChild(
      statCard({
        id: "online",
        label: "Online",
        value: numericOrDash(counts.online),
        sub:
          counts.offline > 0
            ? `${counts.offline} offline`
            : counts.offline === 0
              ? "No cameras offline"
              : null,
        tone: counts.offline > 0 ? (counts.online === 0 ? "danger" : "warn") : null,
      })
    );
    stats.appendChild(
      statCard({
        id: "streams",
        label: "Active live streams",
        value: numericOrDash(counts.activeStreams),
        sub:
          counts.activeStreams === null
            ? "Not reported"
            : counts.liveCapable !== null
              ? `${counts.liveCapable} live-capable`
              : null,
      })
    );
    stats.appendChild(
      statCard({
        id: "recording",
        label: "Cloud recording",
        value: numericOrDash(counts.recording),
        sub:
          counts.recording === null
            ? "Not reported"
            : counts.cameras
              ? `enabled of ${counts.cameras} camera${counts.cameras === 1 ? "" : "s"}`
              : null,
      })
    );
    stats.appendChild(
      statCard({
        id: "analytics",
        label: "Analytics",
        value: numericOrDash(counts.analytics),
        sub:
          counts.analytics === null
            ? "Not reported"
            : counts.cameras
              ? `enabled of ${counts.cameras} camera${counts.cameras === 1 ? "" : "s"}`
              : null,
      })
    );
    stats.appendChild(
      statCard({
        id: "lpr",
        label: "LPR enabled",
        value: numericOrDash(counts.lpr),
        sub: counts.lpr === null ? "Not reported" : "LPR enabled cameras",
      })
    );
    const uptime = formatUptime(data.uptimeSeconds);
    stats.appendChild(
      statCard({
        id: "uptime",
        label: "Integration uptime",
        value: uptime.value,
        sub: "Home Assistant integration",
        textValue: true,
      })
    );
    return stats;
  }

  function buildLoading() {
    const wrap = setTestId(make("div", "vl-dash-loading"), "dashboard-loading");
    wrap.setAttribute("role", "status");
    wrap.setAttribute("aria-busy", "true");
    wrap.appendChild(make("span", "vl-visually-hidden", "Loading dashboard"));

    const hero = make("div", "vl-dash-skeleton vl-dash-skeleton--hero");
    hero.setAttribute("aria-hidden", "true");
    const dot = make("span", "vl-dash-skeleton-dot");
    const copy = make("div", "vl-dash-skeleton-copy");
    copy.append(
      make("span", "vl-dash-skeleton-line"),
      make("span", "vl-dash-skeleton-line vl-dash-skeleton-line--short")
    );
    hero.append(dot, copy);
    wrap.appendChild(hero);

    const stats = make("div", "vl-dash-skeleton vl-dash-skeleton--stats");
    stats.setAttribute("aria-hidden", "true");
    for (let i = 0; i < 4; i += 1) {
      const stat = make("div", "vl-dash-skeleton-stat");
      stat.append(
        make("span", "vl-dash-skeleton-line vl-dash-skeleton-line--short"),
        make("span", "vl-dash-skeleton-line")
      );
      stats.appendChild(stat);
    }
    wrap.appendChild(stats);

    for (let i = 0; i < 2; i += 1) {
      const card = make("div", "vl-dash-skeleton vl-dash-skeleton--card");
      card.setAttribute("aria-hidden", "true");
      const row = make("div", "vl-dash-skeleton-row");
      row.appendChild(make("span", "vl-dash-skeleton-dot"));
      const copyRow = make("div", "vl-dash-skeleton-copy");
      copyRow.append(
        make("span", "vl-dash-skeleton-line"),
        make("span", "vl-dash-skeleton-line vl-dash-skeleton-line--short")
      );
      row.appendChild(copyRow);
      card.append(row, make("span", "vl-dash-skeleton-line"), make("span", "vl-dash-skeleton-line vl-dash-skeleton-line--short"));
      wrap.appendChild(card);
    }
    return wrap;
  }

  function buildErrorState() {
    const wrap = setTestId(make("div", "vl-dash-state"), "dashboard-error");
    wrap.dataset.kind = "error";
    wrap.setAttribute("role", "alert");
    wrap.appendChild(icon("alert"));
    wrap.appendChild(make("h3", "vl-dash-state-title", "Couldn't load dashboard"));
    wrap.appendChild(
      make("p", "vl-dash-state-text", state.error || "The Videoloft dashboard request failed.")
    );
    const retry = setTestId(make("button", "vl-dash-btn vl-dash-btn--primary"), "dashboard-retry");
    retry.type = "button";
    retry.appendChild(icon("refresh"));
    retry.appendChild(make("span", "", "Try again"));
    retry.addEventListener("click", () => {
      load({ mode: "initial" });
    });
    wrap.appendChild(retry);
    return wrap;
  }

  function buildEmptyState() {
    const wrap = setTestId(make("div", "vl-dash-state"), "dashboard-empty");
    wrap.setAttribute("role", "status");
    wrap.appendChild(icon("camera"));
    wrap.appendChild(make("h3", "vl-dash-state-title", "No cameras found"));
    wrap.appendChild(
      make(
        "p",
        "vl-dash-state-text",
        "This Videoloft account does not report any cameras yet. Check the integration in Home Assistant and try again."
      )
    );
    const retry = setTestId(make("button", "vl-dash-btn"), "dashboard-empty-refresh");
    retry.type = "button";
    retry.appendChild(icon("refresh"));
    retry.appendChild(make("span", "", "Refresh"));
    retry.addEventListener("click", () => {
      load({ mode: "refresh" });
    });
    wrap.appendChild(retry);
    return wrap;
  }

  function eventLabels(ev) {
    const out = [];
    const add = (v) => {
      if (typeof v !== "string") return;
      const t = v.trim();
      if (t && !out.some((x) => x.toLowerCase() === t.toLowerCase())) out.push(t);
    };
    if (Array.isArray(ev.labels)) ev.labels.forEach(add);
    add(ev.event_type);
    return out;
  }

  function eventSummaryIcon(ev) {
    const labels = eventLabels(ev).map((label) => label.toLowerCase());
    if (labels.some((l) => l.includes("plate") || l === "lpr" || l.includes("vehicle"))) return "vehicle";
    if (labels.includes("person")) return "person";
    if (labels.includes("animal")) return "animal";
    if (labels.includes("package")) return "package";
    if (labels.includes("motion")) return "motion";
    return "activity";
  }

  function eventClock(ms) {
    try {
      return new Intl.DateTimeFormat("en-GB", {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hourCycle: "h23",
      }).format(new Date(ms));
    } catch {
      return "";
    }
  }

  function eventDay(ms) {
    try {
      return new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short" }).format(new Date(ms));
    } catch {
      return "";
    }
  }

  function eventCountsFor(events) {
    const byLabel = new Map();
    const byCamera = new Map();
    let labelled = 0;
    for (const ev of events) {
      const labels = eventLabels(ev);
      if (labels.length) labelled += 1;
      for (const label of labels) {
        const key = label.toLowerCase();
        byLabel.set(key, (byLabel.get(key) || 0) + 1);
      }
      const cam = valueText(ev.camera_name) || valueText(ev.camera_uidd) || "Unknown camera";
      byCamera.set(cam, (byCamera.get(cam) || 0) + 1);
    }
    const sortedLabels = [...byLabel.entries()].sort((a, b) => b[1] - a[1]);
    const sortedCameras = [...byCamera.entries()].sort((a, b) => b[1] - a[1]);
    return { total: events.length, labelled, sortedLabels, sortedCameras };
  }

  function buildBarChart(title, rows, emptyText, total) {
    const panel = make("section", "vl-dash-panel vl-dash-chart-card");
    panel.appendChild(make("h3", "vl-dash-panel-title", title));
    if (!rows.length) {
      panel.appendChild(make("p", "vl-dash-chart-empty", emptyText));
      return panel;
    }
    const max = Math.max(1, ...rows.map(([, count]) => count));
    const list = make("div", "vl-dash-bars");
    for (const [label, count] of rows.slice(0, 8)) {
      const row = make("div", "vl-dash-bar-row");
      row.appendChild(make("span", "vl-dash-bar-label", label));
      const track = make("span", "vl-dash-bar-track");
      const fill = make("span", "vl-dash-bar-fill");
      fill.style.width = `${Math.max(4, Math.round((count / max) * 100))}%`;
      track.appendChild(fill);
      row.appendChild(track);
      const pct = total ? Math.round((count / Math.max(1, total)) * 100) : 0;
      row.appendChild(make("span", "vl-dash-bar-value", `${count}${pct ? ` · ${pct}%` : ""}`));
      list.appendChild(row);
    }
    panel.appendChild(list);
    return panel;
  }

  function buildRecentClips(events) {
    const panel = setTestId(make("section", "vl-dash-panel vl-dash-recent"), "dashboard-recent");
    const head = make("div", "vl-dash-panel-head");
    head.appendChild(make("h3", "vl-dash-panel-title", "Recent event clips"));
    const openBtn = setTestId(make("button", "vl-dash-pill-btn", "Open Events"), "dashboard-open-events");
    openBtn.type = "button";
    openBtn.addEventListener("click", () => {
      const rootNode = root.getRootNode();
      const host = rootNode && typeof rootNode.querySelector === "function" ? rootNode : document;
      const tab = host.querySelector('[data-testid="tab-events"]');
      if (tab && typeof tab.click === "function") tab.click();
    });
    head.appendChild(openBtn);
    panel.appendChild(head);
    const recent = events.slice(0, 6);
    if (!recent.length) {
      panel.appendChild(make("p", "vl-dash-chart-empty", state.eventsError ? "Recent events unavailable." : "No recent events."));
      return panel;
    }
    const grid = setTestId(make("div", "vl-dash-clips"), "dashboard-recent-clips");
    for (const ev of recent) {
      const card = make("button", "vl-dash-clip");
      card.type = "button";
      const thumb = make("span", "vl-dash-clip-thumb");
      const url = valueText(ev.thumbnail_url);
      if (url) {
        const img = document.createElement("img");
        img.alt = "";
        img.loading = "lazy";
        img.decoding = "async";
        img.src = url;
        thumb.appendChild(img);
      } else {
        thumb.appendChild(icon("camera"));
      }
      const labels = eventLabels(ev);
      const meta = make("span", "vl-dash-clip-meta");
      const left = make("span", "vl-dash-clip-kind");
      left.append(icon(eventSummaryIcon(ev)), make("span", "", valueText(ev.camera_name) || valueText(ev.camera_uidd) || "Camera"));
      const time = make("time", "vl-dash-clip-time", eventClock(ev.start_ms));
      time.title = `${eventDay(ev.start_ms)} ${labels.join(", ")}`;
      meta.append(left, time);
      card.append(thumb, meta);
      card.setAttribute(
        "aria-label",
        `Open Events at ${valueText(ev.camera_name) || "camera"} ${eventClock(ev.start_ms)}`
      );
      card.addEventListener("click", () => {
        const rootNode = root.getRootNode();
        const host = rootNode && typeof rootNode.querySelector === "function" ? rootNode : document;
        host.querySelector('[data-testid="tab-events"]')?.click();
      });
      grid.appendChild(card);
    }
    panel.appendChild(grid);
    return panel;
  }

  function coverageText(entry) {
    if (!entry || entry.state === "unavailable") return "Unavailable";
    if (entry.state === "not_enabled") return "Not enabled";
    if (entry.state === "partial") return "Incomplete results";
    if (entry.cameras === null) return "Coverage unknown";
    return `${entry.cameras} camera${entry.cameras === 1 ? "" : "s"}`;
  }

  function windowLabel(analytics) {
    if (!analytics?.start || !analytics?.end || analytics.end <= analytics.start) return "Last 24 hours";
    const hours = Math.round((analytics.end - analytics.start) / 3600000);
    return hours === 24 ? "Last 24 hours" : `Last ${hours} hours`;
  }

  function detectionMetric(stats, {id,label,iconName,value,entry}) {
    const item = statCard({id,label,iconName,value:numericOrDash(value),
      sub: value === null && entry?.state === "available" ? "Not reported" : coverageText(entry)});
    if (value === null) item.dataset.missing = "true";
    const descriptions = {
      "person-events":"Smart Motion result groups labelled Person; not a count of unique people.",
      "vehicle-events":"Smart Motion result groups labelled Vehicle; not a count of unique vehicles.",
      "people-count":"People counting entries through enabled counting zones; not unique people.",
      "plate-detections":"Vehicle sightings from LPR-enabled cameras; not unique vehicles or registration plates."
    };
    item.title = descriptions[id] || label;
    stats.append(item);
  }

  function buildDetectionSummary(data) {
    const analytics = data.analytics;
    const panel = setTestId(make("section", "vl-dash-panel vl-dash-detections"), "dashboard-detections");
    const head = make("div", "vl-dash-panel-head");
    head.append(make("h3", "vl-dash-panel-title", "Detections"), make("span","vl-dash-section-aside",windowLabel(analytics)));
    panel.append(head);
    const stats = setTestId(make("dl", "vl-dash-stats"), "dashboard-detection-stats");
    const smart = analytics?.smart;
    detectionMetric(stats,{id:"person-events",label:"Person detections",iconName:"person",entry:smart,value:smart?.labels.get("person") ?? null});
    const vehicleLabel = smart?.labels.has("vehicle") || !smart?.labels.has("car") ? "vehicle" : "car";
    detectionMetric(stats,{id:"vehicle-events",label:vehicleLabel === "vehicle" ? "Vehicle detections" : "Car detections",iconName:"vehicle",entry:smart,value:smart?.labels.get(vehicleLabel) ?? null});
    detectionMetric(stats,{id:"people-count",label:"People entering",iconName:"activity",entry:analytics?.people,value:analytics?.people?.value ?? null});
    detectionMetric(stats,{id:"plate-detections",label:"LPR sightings",iconName:"lpr",entry:analytics?.lpr,value:analytics?.lpr?.value ?? null});
    if (analytics?.people?.out !== null && analytics?.people?.out !== undefined) {
      const entries=stats.querySelector('[data-testid="dashboard-stat-people-count"] .vl-dash-stat-sub');
      entries.textContent = `${analytics.people.out} exiting · ${coverageText(analytics.people)}`;
    }
    panel.append(stats);
    return panel;
  }

  function buildOverviewPane(data) {
    const pane = setTestId(make("div", "vl-dash-pane vl-dash-overview"), "dashboard-pane-overview");
    pane.id = "vl-dash-pane-overview";
    pane.setAttribute("role", "tabpanel");
    pane.appendChild(buildHero(data));
    const layout = make("div", "vl-dash-overview-grid");
    const main = make("div", "vl-dash-overview-main");
    const events = (state.events || []).filter(ev => ev.start_ms >= Date.now() - 86400000);
    main.append(buildRecentClips(events));
    const side = make("div", "vl-dash-overview-side");
    side.append(buildDetectionSummary(data));
    const camPanel = make("section", "vl-dash-panel");
    const camHead = make("div", "vl-dash-panel-head");
    const title = make("h3", "vl-dash-panel-title", "Camera health");
    camHead.appendChild(title);
    const camMore = make("button", "vl-dash-pill-btn", "View cameras");
    camMore.type = "button";
    camMore.addEventListener("click", () => selectTab("cameras"));
    camHead.appendChild(camMore);
    camPanel.appendChild(camHead);
    const healthSummary = setTestId(make("p","vl-dash-section-aside",`${data.counts.online} of ${data.counts.cameras} cameras online`),"dashboard-stat-cameras");
    camPanel.append(healthSummary);
    const health = make("div", "vl-dash-health");
    for (const camera of data.cameras.slice(0, 6)) {
      const row = make("div", "vl-dash-health-row");
      const dot = make("span", "vl-dash-dot");
      dot.dataset.status = camera.status;
      const nameEl = make("span", "vl-dash-health-name", camera.name);
      nameEl.title = camera.name;
      row.append(dot, nameEl, make("span", "vl-dash-health-state", statusLabel(camera.status)));
      health.appendChild(row);
    }
    camPanel.appendChild(health);
    side.appendChild(camPanel);
    layout.append(main, side);
    pane.appendChild(layout);
    return pane;
  }

  function buildCamerasPane(data) {
    const pane = setTestId(make("div", "vl-dash-pane vl-dash-camera-pane"), "dashboard-pane-cameras");
    pane.id = "vl-dash-pane-cameras";
    pane.setAttribute("role", "tabpanel");
    const section = setTestId(make("section", "vl-dash-section"), "dashboard-cameras");
    section.setAttribute("aria-label", "Cameras");
    const head = make("div", "vl-dash-camera-toolbar");
    const online = data.cameras.filter(camera => camera.status === "online").length;
    head.appendChild(make("span", "vl-dash-camera-summary", `${online} of ${data.cameras.length} online`));
    const filters = make("div", "vl-dash-filters");
    filters.setAttribute("role", "group");
    filters.setAttribute("aria-label", "Camera status");
    for (const [id, label] of [["all", "All"], ["online", "Online"], ["offline", "Offline"]]) {
      const btn = setTestId(make("button", "vl-dash-filter-btn"), `dashboard-camera-filter-${id}`);
      btn.type = "button";
      btn.textContent = label;
      btn.setAttribute("aria-pressed", state.cameraFilter === id ? "true" : "false");
      btn.addEventListener("click", () => {
        state.cameraFilter = id;
        render();
        const replacement = contentHost.querySelector(`[data-testid="dashboard-camera-filter-${id}"]`);
        replacement?.focus({ preventScroll: true });
      });
      filters.appendChild(btn);
    }
    head.appendChild(filters);
    section.appendChild(head);
    if (data.source === "state") {
      const note = setTestId(make("p", "vl-dash-note"), "dashboard-fallback-note");
      note.appendChild(icon("info"));
      note.appendChild(make("span", "", "Showing cached camera state."));
      section.appendChild(note);
    }
    const grid = make("div", "vl-dash-grid");
    for (const camera of data.cameras) {
      if (state.cameraFilter === "online" && camera.status !== "online") continue;
      if (state.cameraFilter === "offline" && camera.status !== "offline") continue;
      grid.appendChild(buildCameraCard(camera, data));
    }
    if (grid.childElementCount === 0) {
      const empty = make("p", "vl-dash-camera-empty", state.cameraFilter === "offline"
        ? "No offline cameras" : "No online cameras");
      grid.appendChild(empty);
    }
    section.appendChild(grid);
    pane.appendChild(section);
    return pane;
  }

  function buildActivityPane(data) {
    const pane = setTestId(make("div", "vl-dash-pane"), "dashboard-pane-activity");
    pane.id = "vl-dash-pane-activity";
    pane.setAttribute("role", "tabpanel");
    const counts = eventCountsFor(state.events || []);
    const head = make("div", "vl-dash-section-head");
    head.appendChild(make("h3", "vl-dash-section-title", "Activity"));
    const ranges = make("div", "vl-dash-filters");
    for (const [id, label] of [["24h", "Last 24 hours"], ["7d", "Last 7 days"]]) {
      const btn = setTestId(make("button", "vl-dash-filter-btn"), `dashboard-range-${id}`);
      btn.type = "button";
      btn.textContent = label;
      btn.setAttribute("aria-pressed", state.activityRange === id ? "true" : "false");
      btn.addEventListener("click", async () => {
        if (state.activityRange === id) return;
        state.activityRange = id;
        await loadEventsForDashboard();
        render();
      });
      ranges.appendChild(btn);
    }
    head.appendChild(ranges);
    pane.appendChild(head);
    if (state.eventsError) {
      const note = make("p", "vl-dash-note");
      note.appendChild(icon("alert"));
      note.appendChild(make("span", "", "Event analytics could not be loaded from Videoloft."));
      pane.appendChild(note);
      return pane;
    }
    const panels = make("div", "vl-dash-activity-grid");
    panels.appendChild(
      buildBarChart(
        "Recorded event labels",
        counts.sortedLabels.map(([label, count]) => [label.charAt(0).toUpperCase() + label.slice(1), count]),
        "Videoloft did not return labels for these events.",
        counts.labelled || counts.total
      )
    );
    panels.appendChild(
      buildBarChart(
        "Events by camera",
        counts.sortedCameras,
        "No events in this window.",
        counts.total
      )
    );
    pane.appendChild(panels);
    const statRow = make("dl", "vl-dash-stats");
    statRow.appendChild(statCard({ id: "events-total", label: "Events in results", value: String(counts.total), sub: state.eventsMeta?.truncated ? "Partial results" : state.activityRange === "7d" ? "Last 7 days" : "Last 24 hours" }));
    statRow.appendChild(statCard({ id: "events-labelled", label: "Labelled events", value: String(counts.labelled), sub: "With Videoloft labels" }));
    pane.appendChild(statRow);
    return pane;
  }

  function buildSystemPane(data) {
    const pane = setTestId(make("div", "vl-dash-pane"), "dashboard-pane-system");
    pane.id = "vl-dash-pane-system";
    pane.setAttribute("role", "tabpanel");
    const head = make("div", "vl-dash-section-head");
    head.appendChild(make("h3", "vl-dash-section-title", "System"));
    const actions = make("div", "vl-dash-filters");
    actions.appendChild(refreshBtn);
    head.appendChild(actions);
    pane.appendChild(head);
    const stats = buildStats(data);
    pane.appendChild(stats);
    const capPanel = make("section", "vl-dash-panel");
    capPanel.appendChild(make("h3", "vl-dash-panel-title", "Integration"));
    const detail = make("div", "vl-dash-health");
    const rows = [
      ["Config entry", data.entryId || "Not reported"],
      ["Data source", data.source === "state" ? "Cached camera state" : "Videoloft cloud summary"],
    ];
    const caps = data.capabilities ? Object.entries(data.capabilities).filter(([, v]) => v === true).map(([k]) => k) : [];
    if (caps.length) rows.push(["Capabilities", caps.join(", ")]);
    for (const [label, value] of rows) {
      const row = make("div", "vl-dash-health-row");
      row.append(make("span", "vl-dash-health-name", label), make("span", "vl-dash-health-state", String(value)));
      detail.appendChild(row);
    }
    capPanel.appendChild(detail);
    pane.appendChild(capPanel);
    return pane;
  }

  function renderSelection() {
    if (state.status !== "loaded" || !state.data) return;
    const selected = state.selection;
    for (const card of contentHost.querySelectorAll('[data-testid="dashboard-camera-card"]')) {
      if (selected && selected.includes(card.dataset.uidd)) {
        card.dataset.selected = "true";
      } else {
        delete card.dataset.selected;
      }
    }
  }

  function render() {
    if (destroyed) return;
    renderHeader();
    contentHost.replaceChildren();
    if (state.status === "idle" || state.status === "loading") {
      contentHost.appendChild(buildLoading());
      return;
    }
    if (state.status === "error") {
      contentHost.appendChild(buildErrorState());
      return;
    }
    const data = state.data;
    if (!data || data.cameras.length === 0) {
      contentHost.appendChild(buildEmptyState());
      return;
    }
    let pane;
    if (state.tab === "cameras") pane = buildCamerasPane(data);
    else if (state.tab === "activity") pane = buildActivityPane(data);
    else if (state.tab === "system") pane = buildSystemPane(data);
    else pane = buildOverviewPane(data);
    contentHost.appendChild(pane);
    renderSelection();
  }

  async function loadEventsForDashboard() {
    if (!client || typeof client.getEvents !== "function") {
      state.events = [];
      state.eventsError = null;
      return;
    }
    const now = Date.now();
    const span = state.activityRange === "7d" ? 7 * 24 * 60 * 60 * 1000 : 24 * 60 * 60 * 1000;
    try {
      const result = await client.getEvents({
        start_ms: now - span,
        end_ms: now,
        limit: 200,
      });
      const rows = Array.isArray(result && result.events) ? result.events : [];
      state.events = rows.filter(
        (ev) => ev && typeof ev === "object" && typeof ev.start_ms === "number" && Number.isFinite(ev.start_ms)
      );
      state.eventsMeta = {
        label_counts: result && result.label_counts && typeof result.label_counts === "object" ? result.label_counts : {},
        truncated: Boolean(result && result.truncated),
      };
      state.eventsError = null;
    } catch (err) {
      state.events = [];
      state.eventsMeta = {};
      state.eventsError = errorText(err);
    }
  }

  async function fetchDashboardData() {
    let dashboardError = null;
    if (client && typeof client.getDashboard === "function") {
      try {
        const raw = await client.getDashboard();
        if (raw && typeof raw === "object" && !Array.isArray(raw)) {
          return normalizeDashboardData(raw);
        }
        dashboardError = new Error("Videoloft returned an unexpected dashboard response.");
      } catch (err) {
        dashboardError = err;
      }
    }
    let stateData = null;
    let stateError = null;
    if (client && typeof client.getState === "function") {
      try {
        stateData = await client.getState();
      } catch (err) {
        stateError = err;
      }
    }
    if (!stateData && typeof ctx.getState === "function") {
      try {
        stateData = ctx.getState();
      } catch (err) {
        stateError = stateError || err;
      }
    }
    if (stateData && typeof stateData === "object" && !Array.isArray(stateData)) {
      return normalizeStateData(stateData);
    }
    throw stateError || dashboardError || new Error("Videoloft returned an unexpected response.");
  }

  async function load({ mode = "initial" } = {}) {
    if (destroyed || state.refreshing || state.status === "loading") return;
    const seq = ++state.seq;
    const background = mode !== "initial" && Boolean(state.data);
    if (background) {
      state.refreshing = true;
      renderHeader();
    } else {
      state.status = "loading";
      state.error = null;
      state.refreshing = false;
      render();
    }

    let refreshedState = null;
    try {
      if (mode === "refresh" && client && typeof client.refresh === "function") {
        refreshedState = await client.refresh();
        if (destroyed || seq !== state.seq) return;
      }
      let data;
      if (refreshedState && typeof refreshedState === "object" && !Array.isArray(refreshedState)) {
        if (client && typeof client.getDashboard === "function") {
          let raw = null;
          try {
            raw = await client.getDashboard();
          } catch {
            raw = null;
          }
          if (destroyed || seq !== state.seq) return;
          data =
            raw && typeof raw === "object" && !Array.isArray(raw)
              ? normalizeDashboardData(raw)
              : normalizeStateData(refreshedState);
        } else {
          data = normalizeStateData(refreshedState);
        }
      } else {
        data = await fetchDashboardData();
        if (destroyed || seq !== state.seq) return;
      }
      await loadEventsForDashboard();
      if (destroyed || seq !== state.seq) return;
      state.data = data;
      state.loadedAt = Date.now();
      state.status = "loaded";
      state.error = null;
      state.refreshing = false;
      render();
    } catch (err) {
      if (destroyed || seq !== state.seq) return;
      state.refreshing = false;
      const message = errorText(err);
      if (state.data) {
        notify(`Couldn't refresh dashboard: ${message}`, "error");
        render();
      } else {
        state.status = "error";
        state.error = message;
        render();
      }
    }
  }

  refreshBtn.addEventListener("click", () => {
    if (state.status === "loading" || state.refreshing) return;
    load({ mode: "refresh" });
  });

  render();

  return {
    element: root,
    activate() {
      if (destroyed) return;
      active = true;
      if (state.status === "idle" || state.status === "error") {
        return load({ mode: "initial" });
      }
      if (state.status === "loaded") {
        render();
        // Read fresh cached analytics on return, never poll hidden pages.
        if (Date.now() - state.loadedAt >= 120000) return load({ mode: "background" });
      }
    },
    deactivate() {
      active = false;
    },
    setSelection(uidds) {
      state.selection = Array.isArray(uidds) ? uidds.slice() : null;
      renderSelection();
    },
    refresh() {
      if (destroyed) return;
      if (state.status === "loading") return;
      return load({ mode: "refresh" });
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      active = false;
      state.seq += 1;
      root.remove();
    },
  };
}
