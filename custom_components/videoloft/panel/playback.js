import { loadRecordingDecoder, createRecordingPlayer, safeRecordingUrl, recordingExtension } from "./recording-player.js?v=2";
/**
 * Videoloft Timeline / Playback view for the Home Assistant custom panel.
 *
 * Self-contained ES module exporting `createPlaybackView(client, ctx)`.
 * View interface:
 *   {element, activate(), deactivate(), setSelection(uidds|null), refresh(), destroy()}
 *
 * Only real events returned by `client.getEvents` are rendered. Event blocks
 * are positioned from their exact `start_ms`/`end_ms`; there are no invented
 * timestamps, continuous-recording claims or fake footage. Playback uses the
 * signed `clip_url` MPEG-TS proxy with the same-origin vendor mpegts.js build;
 * clip tokens are refreshed through `getEvents` on expiry or playback failure.
 * Media URLs and tokens are never logged.
 */

const STYLE_ID = "vl-playback-styles";
const EVENTS_LIMIT = 200;
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const MIN_SPAN_MS = 2 * MINUTE_MS;
const MAX_RANGE_MS = 31 * DAY_MS;
const DEFAULT_SPAN_MS = HOUR_MS;
const CLIP_EXPIRY_MARGIN_S = 30;
const PLAYBACK_SPEEDS = Object.freeze([1, 2, 4, 8, 16, 0.5]);
const EVENT_START_PRESETS = Object.freeze([2 * MINUTE_MS, 3 * MINUTE_MS, 15 * MINUTE_MS, HOUR_MS, 6 * HOUR_MS, DAY_MS]);

const KNOWN_KINDS = Object.freeze(["person", "vehicle", "animal", "lpr", "package", "motion"]);
const KIND_LABELS = Object.freeze({
  motion: "Motion",
  person: "Person",
  vehicle: "Vehicle",
  animal: "Animal",
  lpr: "LPR",
  package: "Package",
  event: "Event",
});
const KIND_ICONS = Object.freeze({
  motion: "motion",
  person: "person",
  vehicle: "vehicle",
  animal: "animal",
  lpr: "lpr",
  package: "package",
  event: "tag",
});
const KIND_ORDER = Object.freeze(["person", "vehicle", "animal", "lpr", "package", "motion"]);
const TICK_STEPS = Object.freeze([
  10 * 1000,
  30 * 1000,
  MINUTE_MS,
  2 * MINUTE_MS,
  5 * MINUTE_MS,
  10 * MINUTE_MS,
  15 * MINUTE_MS,
  30 * MINUTE_MS,
  HOUR_MS,
  2 * HOUR_MS,
  3 * HOUR_MS,
  6 * HOUR_MS,
  12 * HOUR_MS,
  DAY_MS,
  2 * DAY_MS,
  7 * DAY_MS,
  14 * DAY_MS,
]);

const ICONS = Object.freeze({
  refresh:
    '<path d="M20 11a8 8 0 0 0-14.6-4.4L4 8"/><path d="M4 4v4h4"/><path d="M4 13a8 8 0 0 0 14.6 4.4L20 16"/><path d="M20 20v-4h-4"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  prev: '<path d="M15 18l-6-6 6-6"/>',
  next: '<path d="M9 18l6-6-6-6"/>',
  chevronDown: '<path d="m7 10 5 5 5-5"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  play: '<path d="M8 5v14l11-7Z"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
  sound:
    '<path d="M4 9v6h4l5 4V5L8 9H4Zm12.5-.5a5 5 0 0 1 0 7"/>',
  muted: '<path d="M4 9v6h4l5 4V5L8 9H4Zm13 1 4 4m0-4-4 4"/>',
  fullscreen: '<path d="M9 3H3v6m12-6h6v6M3 15v6h6m12-6v6h-6"/>',
  exitFullscreen: '<path d="M3 9h6V3m6 0v6h6M9 21v-6H3m18 0h-6v6"/>',
  live: '<path d="M3 12h11M9 7l5 5-5 5"/><circle cx="19.5" cy="12" r="2"/>',
  external:
    '<path d="M14 4h6v6"/><path d="M20 4 11 13"/><path d="M18 14v4.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5"/><circle cx="12" cy="8" r=".8" fill="currentColor" stroke="none"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  camera: '<rect x="3" y="6.5" width="13" height="11" rx="2"/><path d="m16 10.5 5-3v9l-5-3"/>',
  calendar: '<rect x="4" y="5.5" width="16" height="15" rx="2"/><path d="M8 3.5v4M16 3.5v4M4 10h16"/>',
  motion: '<path d="M3 12h3l3-7 4 14 3-7h5"/>',
  person: '<circle cx="12" cy="7.5" r="3.2"/><path d="M5.5 20a6.5 6.5 0 0 1 13 0"/>',
  vehicle:
    '<path d="M3 16v-3l2-5h14l2 5v3H3Z"/><circle cx="7.5" cy="16.5" r="1.7"/><circle cx="16.5" cy="16.5" r="1.7"/>',
  animal:
    '<circle cx="6.5" cy="10" r="1.7"/><circle cx="10" cy="6.5" r="1.7"/><circle cx="14" cy="6.5" r="1.7"/><circle cx="17.5" cy="10" r="1.7"/><path d="M12 11.5c-2.8 0-5 3.4-5 5.4 0 2 2.2 2.8 5 2.8s5-.8 5-2.8c0-2-2.2-5.4-5-5.4Z"/>',
  lpr: '<rect x="3.5" y="7" width="17" height="10" rx="2"/><path d="M7 11h4M7 14h10"/>',
  package:
    '<path d="M12 3.5 4.5 7.5v9L12 20.5l7.5-4v-9L12 3.5Z"/><path d="m4.5 7.5 7.5 4 7.5-4M12 11.5v9"/>',
  tag: '<path d="M12 4H5v7l8 8 7-7-8-8Z"/><circle cx="8.5" cy="7.5" r="1"/>',
  grid: '<rect x="4" y="4" width="6.5" height="6.5" rx="1.2"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.2"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.2"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.2"/>',
  download: '<path d="M12 4v11m-5-5 5 5 5-5M5 20h14"/>',
});

const PLAYBACK_CSS = `
.vl-playback {
  --pb-bg: var(--vl-bg, var(--primary-background-color, #f4f4f4));
  --pb-surface: var(--vl-surface, var(--card-background-color, var(--ha-card-background, #ffffff)));
  --pb-text: var(--vl-text, var(--primary-text-color, #212121));
  --pb-text-2: var(--vl-text-2, var(--secondary-text-color, #5c5c5c));
  --pb-text-3: var(--vl-text-3, var(--disabled-text-color, #8a8a8a));
  --pb-surface-2: color-mix(in oklab, var(--pb-surface) 96%, var(--pb-text));
  --pb-surface-3: color-mix(in oklab, var(--pb-surface) 91%, var(--pb-text));
  --pb-line: var(--vl-line, var(--divider-color, color-mix(in oklab, var(--pb-text) 12%, transparent)));
  --pb-line-soft: var(--vl-line-soft, color-mix(in oklab, var(--pb-text) 5%, transparent));
  --pb-line-strong: var(--vl-line-strong, var(--ha-card-border-color, color-mix(in oklab, var(--pb-text) 20%, transparent)));
  --pb-accent: var(--vl-accent, var(--primary-color, var(--accent-color, #03a9f4)));
  --pb-on-accent: var(--vl-on-accent, var(--text-primary-color, #ffffff));
  --pb-accent-soft: var(--vl-accent-soft, color-mix(in oklab, var(--pb-accent) 16%, transparent));
  --pb-hover: var(--vl-hover, color-mix(in oklab, var(--pb-text) 5%, transparent));
  --pb-press: var(--vl-press, color-mix(in oklab, var(--pb-text) 9%, transparent));
  --pb-select: var(--vl-select, color-mix(in oklab, var(--pb-text) 8%, transparent));
  --pb-error: var(--vl-error, var(--error-color, #c62828));
  --pb-input: var(--vl-input, color-mix(in oklab, var(--pb-bg) 97.5%, var(--pb-text)));
  --pb-float: var(--vl-float, var(--ha-dialog-surface-background-color, color-mix(in oklab, var(--pb-bg) 94%, var(--pb-text))));
  --pb-shadow-float: var(--vl-shadow-float, 0 14px 32px -18px rgb(0 0 0 / 62%), 0 2px 10px -4px rgb(0 0 0 / 26%), 0 0 0 1px var(--pb-line));
  --pb-font: var(--vl-font, var(--ha-font-family-body, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif));
  --pb-ease: cubic-bezier(0.32, 0.72, 0, 1);
  --pb-dur-fast: 120ms;
  --pb-dur: 170ms;
  --pb-r-xs: 4px;
  --pb-r-control: 8px;
  --pb-r-card: 12px;
  --pb-r-pill: 999px;
  --pb-video-bg: #000000;
  --pb-on-video: #ffffff;
  --pb-video-scrim: rgb(0 0 0 / 58%);
  --pb-video-scrim-soft: rgb(0 0 0 / 45%);
  --pb-video-scrim-strong: rgb(0 0 0 / 72%);
  --pb-kind-person: var(--vl-kind-person, oklch(0.76 0.14 5));
  --pb-kind-vehicle: var(--vl-kind-vehicle, oklch(0.82 0.13 85));
  --pb-kind-animal: var(--vl-kind-animal, oklch(0.78 0.14 150));
  --pb-kind-motion: oklch(0.7 0.11 250);
  --pb-kind-lpr: var(--pb-text-2);
  --pb-kind-package: var(--pb-text-2);
  --pb-kind-other: var(--pb-text-2);
  --pb-ruler-h: 30px;
  --pb-lane-h: 44px;
  --pb-lanes: 1;
  --pb-chip-line: color-mix(in oklab, var(--pb-text) 14%, transparent);
  --pb-chip-fill: color-mix(in oklab, var(--pb-text) 5%, transparent);

  position: relative;
  display: block;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  box-sizing: border-box;
  padding: 0 16px 16px;
  color: var(--pb-text);
  font-family: var(--pb-font);
  font-size: 13px;
  font-weight: 450;
  line-height: 1.4;
  -webkit-font-smoothing: antialiased;
}
.vl-playback *,
.vl-playback *::before,
.vl-playback *::after { box-sizing: border-box; }
.vl-playback [hidden] { display: none !important; }
.vl-playback .vl-sr-only {
  position: absolute !important;
  width: 1px; height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
  border: 0;
}
.vl-playback button,
.vl-playback input,
.vl-playback a { font: inherit; color: inherit; }
.vl-playback button { -webkit-tap-highlight-color: transparent; }
.vl-playback button:focus-visible,
.vl-playback input:focus-visible,
.vl-playback a:focus-visible { outline: 2px solid var(--pb-accent); outline-offset: 2px; }
.vl-playback .vl-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 18px;
  height: 18px;
  color: currentColor;
}
.vl-playback .vl-icon svg {
  display: block;
  width: 100%;
  height: 100%;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.7;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.vl-playback .vl-kind[data-kind="person"],
.vl-playback .vl-tl-event[data-kind="person"],
.vl-playback .vl-tl-legend-dot[data-kind="person"] { --pb-event-color: var(--pb-kind-person); }
.vl-playback .vl-kind[data-kind="vehicle"],
.vl-playback .vl-tl-event[data-kind="vehicle"],
.vl-playback .vl-tl-legend-dot[data-kind="vehicle"] { --pb-event-color: var(--pb-kind-vehicle); }
.vl-playback .vl-kind[data-kind="animal"],
.vl-playback .vl-tl-event[data-kind="animal"],
.vl-playback .vl-tl-legend-dot[data-kind="animal"] { --pb-event-color: var(--pb-kind-animal); }
.vl-playback .vl-kind[data-kind="motion"],
.vl-playback .vl-tl-event[data-kind="motion"],
.vl-playback .vl-tl-legend-dot[data-kind="motion"] { --pb-event-color: var(--pb-kind-motion); }
.vl-playback .vl-kind[data-kind="lpr"],
.vl-playback .vl-tl-event[data-kind="lpr"],
.vl-playback .vl-tl-legend-dot[data-kind="lpr"] { --pb-event-color: var(--pb-kind-lpr); }
.vl-playback .vl-kind[data-kind="package"],
.vl-playback .vl-tl-event[data-kind="package"],
.vl-playback .vl-tl-legend-dot[data-kind="package"] { --pb-event-color: var(--pb-kind-package); }
.vl-playback .vl-kind[data-kind="event"],
.vl-playback .vl-tl-event[data-kind="event"],
.vl-playback .vl-tl-legend-dot[data-kind="event"] { --pb-event-color: var(--pb-kind-other); }
.vl-playback .vl-kind {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 16px;
  height: 16px;
  color: var(--pb-event-color, var(--pb-text-2));
}
.vl-playback .vl-kind .vl-icon { width: 16px; height: 16px; }

/* Toolbar strip ----------------------------------------------------------- */
.vl-pb-strip {
  margin: 0 -16px 12px;
  min-height: 52px;
  padding: 4px 16px;
  border-bottom: 1px solid var(--pb-line-soft);
}
.vl-pb-strip-inner {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  align-items: center;
  gap: 12px;
  min-height: 42px;
}
.vl-pb-strip-start {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  padding-left: 4px;
  color: var(--pb-text-2);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.vl-pb-status {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
  border: 0;
}
.vl-pb-cam-chip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  flex: none;
  height: 30px;
  min-height: 30px;
  max-width: 160px;
  padding: 0 10px 0 8px;
  border: 1px solid var(--pb-chip-line);
  border-radius: var(--pb-r-pill);
  background: var(--pb-chip-fill);
  color: var(--pb-text);
  font-size: 13px;
  font-weight: 550;
  white-space: nowrap;
  cursor: pointer;
}
.vl-pb-cam-chip:hover { background: var(--pb-hover); }
.vl-pb-cam-chip .vl-icon { width: 16px; height: 16px; }
.vl-pb-cam-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.vl-day-btn .vl-cal-icon { width: 16px; height: 16px; opacity: 0.9; }
.vl-pb-strip-mid { display: flex; justify-content: center; min-width: 0; }
.vl-pb-strip-end { display: flex; align-items: center; justify-content: flex-end; gap: 4px; }
.vl-day-chip { display: flex; align-items: center; gap: 2px; min-width: 0; }
.vl-tool {
  position: relative;
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 30px;
  height: 30px;
  min-width: 30px;
  min-height: 30px;
  padding: 0;
  border: 0;
  border-radius: var(--pb-r-control);
  background: transparent;
  color: var(--pb-text-2);
  cursor: pointer;
  transition: background-color var(--pb-dur-fast) var(--pb-ease), color var(--pb-dur-fast) var(--pb-ease), opacity var(--pb-dur-fast) var(--pb-ease);
}
.vl-tool .vl-icon { width: 19px; height: 19px; }
.vl-tool:hover:not(:disabled) { background: var(--pb-hover); color: var(--pb-text); }
.vl-tool:active:not(:disabled) { background: var(--pb-press); }
.vl-tool:disabled { opacity: 0.3; cursor: default; }
.vl-tool[data-loading="true"] .vl-icon { animation: vl-pb-spin 0.9s linear infinite; }
.vl-chip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 30px;
  min-height: 30px;
  min-width: 0;
  padding: 0 10px;
  border: 1px solid var(--pb-chip-line);
  border-radius: var(--pb-r-control);
  background: var(--pb-chip-fill);
  color: var(--pb-text);
  font-size: 12px;
  font-weight: 550;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color var(--pb-dur-fast) var(--pb-ease), border-color var(--pb-dur-fast) var(--pb-ease);
}
.vl-chip:hover:not(:disabled) { background: var(--pb-hover); }
.vl-chip:active:not(:disabled) { background: var(--pb-press); }
.vl-chip[aria-expanded="true"],
.vl-chip[data-active="true"] { border-color: var(--pb-line-strong); background: var(--pb-select); }
.vl-chip:disabled { opacity: 0.5; cursor: default; }
.vl-day-wrap { position: relative; display: flex; min-width: 0; }
.vl-day-btn { max-width: min(44vw, 270px); }
.vl-day-btn > .vl-day-btn-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.vl-day-btn > .vl-icon { width: 14px; height: 14px; opacity: 0.7; transition: rotate var(--pb-dur-fast) var(--pb-ease); }
.vl-day-btn[aria-expanded="true"] > .vl-icon { rotate: 180deg; }
.vl-day-today { font-size: 12px; }
.vl-day-input {
  position: absolute;
  left: 32px;
  bottom: 0;
  width: 1px;
  height: 1px;
  min-height: 0;
  padding: 0;
  border: 0;
  opacity: 0;
  pointer-events: none;
}
.vl-day-menu {
  position: absolute;
  z-index: 45;
  top: calc(100% + 6px);
  left: 50%;
  translate: -50% 0;
  display: grid;
  min-width: 216px;
  max-width: min(300px, calc(100vw - 24px));
  max-height: min(70dvh, 460px);
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 4px;
  border-radius: var(--pb-r-card);
  background: var(--pb-float);
  box-shadow: var(--pb-shadow-float);
  color: var(--pb-text);
  backdrop-filter: blur(16px) saturate(140%);
}
.vl-menu-heading {
  display: block;
  padding: 6px 10px 4px;
  color: var(--pb-text-3);
  font-size: 12px;
  font-weight: 550;
  letter-spacing: 0.02em;
  text-transform: uppercase;
}
.vl-menu-divider { margin: 4px 0; border: 0; border-top: 1px solid var(--pb-line); }
.vl-menu-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  height: 34px;
  min-height: 34px;
  padding: 0 10px 0 8px;
  border: 0;
  border-radius: var(--pb-r-control);
  background: transparent;
  color: var(--pb-text-2);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  text-align: left;
  cursor: pointer;
}
.vl-menu-item > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.vl-menu-item:hover,
.vl-menu-item:focus-visible { background: var(--pb-hover); color: var(--pb-text); }
.vl-menu-item[aria-checked="true"] { background: var(--pb-press); color: var(--pb-text); }
.vl-menu-item .vl-menu-check { margin-left: auto; width: 16px; height: 16px; color: var(--pb-accent); }
.vl-menu-item .vl-menu-check svg { stroke-width: 2.2; }

/* Custom date range panel ------------------------------------------------- */
.vl-pb-custom {
  display: flex;
  flex-wrap: wrap;
  align-items: end;
  gap: 8px;
  margin: 0 0 12px;
  padding: 10px 12px;
  border: 1px solid var(--pb-line);
  border-radius: var(--pb-r-card);
  background: var(--pb-surface);
}
.vl-pb-custom label {
  display: grid;
  flex: 1 1 180px;
  gap: 4px;
  min-width: 0;
  color: var(--pb-text-2);
  font-size: 12px;
}
.vl-pb-custom input {
  width: 100%;
  min-width: 0;
  height: 36px;
  min-height: 36px;
  padding: 0 10px;
  border: 1px solid var(--pb-line-strong);
  border-radius: var(--pb-r-control);
  background: var(--pb-input);
  color: var(--pb-text);
  font-size: 13px;
}
.vl-pb-custom-actions { display: flex; align-items: center; gap: 6px; }
.vl-pb-custom-error { flex-basis: 100%; margin: 0; color: var(--pb-error); font-size: 12px; }
.vl-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-height: 36px;
  padding: 0 14px;
  border: 0;
  border-radius: var(--pb-r-control);
  background: var(--pb-surface-2);
  box-shadow: inset 0 1px rgb(255 255 255 / 6%);
  color: var(--pb-text);
  font-size: 13px;
  font-weight: 550;
  line-height: 1.2;
  white-space: nowrap;
  text-decoration: none;
  cursor: pointer;
  transition: background-color var(--pb-dur-fast) var(--pb-ease), scale var(--pb-dur-fast) var(--pb-ease);
}
.vl-btn:hover:not(:disabled) { background: var(--pb-surface-3); }
.vl-btn:active:not(:disabled) { scale: 0.98; background: var(--pb-press); }
.vl-btn:disabled { opacity: 0.5; cursor: default; }
.vl-btn--primary { background: var(--pb-accent); color: var(--pb-on-accent); box-shadow: none; }
.vl-btn--primary:hover:not(:disabled) { background: color-mix(in oklab, var(--pb-accent) 88%, var(--pb-text)); }
.vl-btn--ghost { background: transparent; box-shadow: none; color: var(--pb-text-2); }
.vl-btn--ghost:hover:not(:disabled) { background: var(--pb-hover); color: var(--pb-text); }

/* Content, player and timeline layout ------------------------------------- */
.vl-pb-content { min-width: 0; }
.vl-pb-ready { display: flex; flex-direction: column; gap: 10px; min-width: 0; }

.vl-player {
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
  overflow: hidden;
  border: 1px solid var(--pb-line);
  border-radius: var(--pb-r-card);
  background: var(--pb-surface);
  container: vl-player / inline-size;
}
.vl-player-head {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
  min-height: 42px;
  padding: 3px 8px 3px 12px;
  border-bottom: 1px solid var(--pb-line);
  background: var(--pb-surface);
}
.vl-player-heading { display: grid; gap: 1px; min-width: 0; }
.vl-player-title {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  margin: 0;
  overflow: hidden;
  color: var(--pb-text);
  font-size: 13px;
  font-weight: 620;
  letter-spacing: -0.01em;
  line-height: 16px;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.vl-player-title-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.vl-player-stamp {
  overflow: hidden;
  color: var(--pb-text-2);
  font-size: 12px;
  line-height: 14px;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.vl-player-head-actions { display: flex; align-items: center; gap: 2px; }
.vl-icon-btn {
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 36px;
  height: 36px;
  min-height: 36px;
  padding: 0;
  border: 0;
  border-radius: var(--pb-r-control);
  background: transparent;
  color: var(--pb-text);
  cursor: pointer;
  transition: background-color var(--pb-dur-fast) var(--pb-ease);
}
.vl-icon-btn .vl-icon { width: 20px; height: 20px; }
.vl-icon-btn:hover:not(:disabled) { background: var(--pb-hover); }
.vl-icon-btn:active:not(:disabled) { background: var(--pb-press); }
.vl-icon-btn:focus-visible { outline-offset: -2px; }

.vl-player-stage {
  position: relative;
  width: 100%;
  aspect-ratio: var(--pb-aspect, 1.7778);
  margin-inline: auto;
  overflow: hidden;
  background: var(--pb-video-bg);
  touch-action: pan-y;
}
.vl-player-video {
  position: absolute;
  inset: 0;
  display: block;
  width: 100%;
  height: 100%;
  border: 0;
  background: var(--pb-video-bg);
  object-fit: contain;
  outline: none;
  cursor: pointer;
  touch-action: pan-y;
}
.vl-player-video:focus-visible { outline: 2px solid var(--pb-accent); outline-offset: -2px; }
.vl-stage-status {
  position: absolute;
  inset: 0;
  z-index: 2;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 16px;
  color: var(--pb-on-video);
  background: var(--pb-video-scrim);
  font-size: 13px;
  line-height: 1.5;
  text-align: center;
}
.vl-stage-status[data-mode="loading"] { background: var(--pb-video-scrim-soft); pointer-events: none; }
.vl-stage-status[data-mode="empty"] {
  background: color-mix(in oklab, var(--pb-video-bg) 78%, var(--pb-surface));
  color: var(--pb-text-2);
}
.vl-stage-status strong { color: var(--pb-on-video); font-size: 15px; font-weight: 620; line-height: 1.35; }
.vl-stage-status p { max-width: 38ch; margin: 0; color: rgb(255 255 255 / 82%); }
.vl-stage-status[data-mode="empty"] strong { color: var(--pb-text); }
.vl-stage-status[data-mode="empty"] p { color: var(--pb-text-2); }
.vl-stage-status .vl-btn {
  margin-top: 4px;
  background: rgb(255 255 255 / 14%);
  box-shadow: inset 0 0 0 1px rgb(255 255 255 / 22%);
  color: var(--pb-on-video);
}
.vl-stage-status .vl-btn:hover:not(:disabled) { background: rgb(255 255 255 / 24%); }
.vl-stage-notice {
  position: absolute;
  z-index: 3;
  left: 50%;
  bottom: 10px;
  translate: -50% 0;
  max-width: calc(100% - 20px);
  margin: 0;
  padding: 5px 10px;
  border-radius: var(--pb-r-pill);
  background: var(--pb-video-scrim-strong);
  color: var(--pb-on-video);
  font-size: 12px;
  line-height: 1.4;
  text-align: center;
  pointer-events: none;
}
.vl-media-busy {
  flex: none;
  width: 12px;
  height: 12px;
  border: 1.5px solid currentColor;
  border-right-color: transparent;
  border-radius: 50%;
  animation: vl-pb-spin 0.8s linear infinite;
}

.vl-player-controls {
  position: relative;
  padding: 2px 8px;
  background: var(--pb-surface);
}
.vl-player-seekrow { display: flex; align-items: center; gap: 4px; min-height: 40px; }
.vl-player-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 36px;
  min-width: 36px;
  height: 36px;
  min-height: 36px;
  padding: 0;
  border: 0;
  border-radius: var(--pb-r-control);
  background: transparent;
  color: var(--pb-text);
  cursor: pointer;
  transition: background-color var(--pb-dur-fast) var(--pb-ease), scale var(--pb-dur-fast) var(--pb-ease);
}
.vl-player-btn .vl-icon { width: 20px; height: 20px; }
.vl-player-btn:hover:not(:disabled) { background: var(--pb-hover); }
.vl-player-btn:active:not(:disabled) { background: var(--pb-press); }
.vl-player-btn:disabled { opacity: 0.35; cursor: default; }
.vl-player-btn:focus-visible { outline-offset: -2px; }
.vl-seek-shell {
  --played: 0%;
  --seek-track: 3px;
  --seek-thumb: 12px;
  position: relative;
  display: flex;
  flex: 1;
  min-width: 0;
}
.vl-seek-input {
  appearance: none;
  -webkit-appearance: none;
  position: relative;
  z-index: 1;
  display: block;
  width: 100%;
  min-width: 0;
  height: 30px;
  margin: 0;
  padding: 0;
  border: 0;
  background: transparent;
  cursor: pointer;
  touch-action: pan-y;
}
.vl-seek-input:disabled { cursor: default; }
.vl-seek-input::-webkit-slider-runnable-track {
  height: var(--seek-track);
  border-radius: var(--seek-track);
  background: transparent;
}
.vl-seek-input::-webkit-slider-thumb {
  appearance: none;
  -webkit-appearance: none;
  width: var(--seek-thumb);
  height: var(--seek-thumb);
  margin-top: calc((var(--seek-track) - var(--seek-thumb)) / 2);
  border: 0;
  border-radius: 50%;
  background: transparent;
  box-shadow: none;
}
.vl-seek-input::-moz-range-track {
  height: var(--seek-track);
  border-radius: var(--seek-track);
  background: transparent;
}
.vl-seek-input::-moz-range-progress { height: var(--seek-track); background: transparent; }
.vl-seek-input::-moz-range-thumb {
  width: var(--seek-thumb);
  height: var(--seek-thumb);
  border: 0;
  border-radius: 50%;
  background: var(--pb-accent);
}
.vl-seek-track {
  position: absolute;
  inset-inline: calc(var(--seek-thumb) / 2);
  top: 50%;
  height: var(--seek-track);
  translate: 0 -50%;
  pointer-events: none;
}
.vl-seek-track::before,
.vl-seek-track::after { content: ""; position: absolute; inset-block: 0; border-radius: var(--seek-track); }
.vl-seek-track::before {
  inset-inline: 0;
  background: color-mix(in oklab, var(--pb-text) 42%, var(--pb-surface));
  clip-path: inset(0 0 0 var(--played));
}
.vl-seek-track::after {
  inset-inline: 0;
  background: var(--pb-accent);
  clip-path: inset(0 calc(100% - var(--played)) 0 0);
}
.vl-seek-thumb {
  position: absolute;
  z-index: 1;
  top: 50%;
  left: var(--played);
  width: var(--seek-thumb);
  height: var(--seek-thumb);
  border-radius: 50%;
  background: var(--pb-accent);
  box-shadow: 0 0 0 3px var(--pb-accent-soft);
  translate: -50% -50%;
}
.vl-seek-input:disabled ~ .vl-seek-thumb { opacity: 0.55; }
.vl-seek-shell[data-playing="true"]:not(:has(.vl-seek-input:active)) .vl-seek-track::after {
  inset-block: -3px;
  mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='20' height='8' viewBox='0 0 20 8'%3E%3Cpath d='M-10 4C-6.67 6 -3.33 6 0 4S6.67 2 10 4S16.67 6 20 4S26.67 2 30 4' fill='none' stroke='black' stroke-width='2' stroke-linecap='round'/%3E%3C/svg%3E") repeat-x center / 20px 8px;
  animation: vl-pb-wave 2500ms linear infinite;
}
.vl-player-clock {
  flex: none;
  margin: 0 4px;
  color: var(--pb-text);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.vl-player-clock .vl-clock-total { color: var(--pb-text-2); }
.vl-player-buttons {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 40px;
  padding-bottom: 2px;
}
.vl-player-rate {
  width: auto;
  min-width: 48px;
  height: 32px;
  min-height: 32px;
  padding: 0 10px;
  border: 1px solid var(--pb-chip-line);
  border-radius: var(--pb-r-pill);
  background: var(--pb-chip-fill);
  font-size: 12px;
  font-weight: 550;
  font-variant-numeric: tabular-nums;
}
.vl-player-rate:hover:not(:disabled) { background: var(--pb-hover); }

.vl-player-details {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
  padding: 8px 12px;
  border-top: 1px solid var(--pb-line);
  background: var(--pb-surface);
  color: var(--pb-text-2);
  font-size: 12px;
  line-height: 1.4;
}
.vl-player-tags { display: flex; flex-wrap: wrap; gap: 4px; }
.vl-player-tag {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border: 1px solid var(--pb-line);
  border-radius: var(--pb-r-pill);
  background: var(--pb-surface-2);
  color: var(--pb-text);
  font-size: 12px;
  font-weight: 550;
  line-height: 1.5;
}
.vl-player-times { font-variant-numeric: tabular-nums; }
.vl-player-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-left: auto;
  color: var(--pb-accent);
  font-size: 12px;
  font-weight: 550;
  text-decoration: none;
}
.vl-player-link:hover { text-decoration: underline; }
.vl-player-link .vl-icon { width: 14px; height: 14px; }

/* Timeline surface -------------------------------------------------------- */
.vl-tl-card {
  min-width: 0;
  padding: 0 12px 8px;
  border: 1px solid var(--pb-line);
  border-radius: var(--pb-r-card);
  background: var(--pb-surface);
  container: vl-timeline / inline-size;
}
.vl-tl-bar {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  align-items: center;
  gap: 8px;
  min-height: 48px;
  padding: 0 4px;
}
.vl-tl-bar-start {
  min-width: 0;
  overflow: hidden;
  color: var(--pb-text-2);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.vl-tl-bar-end { display: flex; align-items: center; justify-content: flex-end; }
.vl-tl-clock {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 1px;
  min-width: max-content;
  color: var(--pb-text);
}
.vl-tl-clock-time {
  font-size: 17px;
  font-weight: 620;
  letter-spacing: -0.01em;
  line-height: 1.15;
  font-variant-numeric: tabular-nums;
}
.vl-tl-clock-note {
  padding: 0 8px;
  border-radius: var(--pb-r-pill);
  background: var(--pb-surface-3);
  color: var(--pb-text-2);
  font-size: 12px;
  font-weight: 550;
  line-height: 15px;
}
.vl-tl-range {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 44px;
  height: 32px;
  min-height: 32px;
  padding: 0 10px;
  border: 1px solid var(--pb-chip-line);
  border-radius: var(--pb-r-control);
  background: var(--pb-chip-fill);
  color: var(--pb-text);
  font-size: 12px;
  font-weight: 550;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color var(--pb-dur-fast) var(--pb-ease);
}
.vl-tl-range:hover:not(:disabled) { background: var(--pb-hover); }
.vl-tl-range:active:not(:disabled) { background: var(--pb-press); }
.vl-tl-range:focus-visible { outline-offset: -2px; }
.vl-tl-view {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-items: start;
  min-width: 0;
}
.vl-tl-labels { display: none; }
.vl-tl-track {
  position: relative;
  height: calc(var(--pb-ruler-h) + var(--pb-lanes, 1) * var(--pb-lane-h));
  min-width: 0;
  overflow: hidden;
  border: 1px solid var(--pb-line-soft);
  border-radius: var(--pb-r-control);
  background: var(--pb-bg);
  cursor: grab;
  touch-action: pan-y;
  user-select: none;
  -webkit-user-select: none;
}
.vl-tl-track.is-dragging { cursor: grabbing; }
.vl-tl-track:focus-visible { outline: 2px solid var(--pb-accent); outline-offset: 2px; }
.vl-tl-ruler {
  position: absolute;
  inset: 0 0 auto 0;
  height: var(--pb-ruler-h);
  pointer-events: none;
}
.vl-tl-ruler span {
  position: absolute;
  top: 0;
  left: 0;
  width: 1px;
  height: 5px;
  background: color-mix(in oklab, var(--pb-text) 18%, transparent);
}
.vl-tl-ruler span.is-major {
  height: 8px;
  background: color-mix(in oklab, var(--pb-text) 40%, transparent);
}
.vl-tl-ruler b {
  position: absolute;
  top: 10px;
  left: 0;
  transform: translateX(-50%);
  color: var(--pb-text-2);
  font-size: 12px;
  font-weight: 550;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.vl-tl-ruler span.is-edge b { transform: translateX(-2px); }
.vl-tl-ruler span.is-end b { transform: translateX(-100%); }
.vl-tl-outside {
  position: absolute;
  top: 0;
  bottom: 0;
  z-index: 2;
  background: var(--pb-hover);
  pointer-events: none;
}
.vl-tl-lanes { position: absolute; inset: 0; pointer-events: none; }
.vl-tl-lane {
  position: absolute;
  top: calc(var(--pb-ruler-h) + var(--lane, 0) * var(--pb-lane-h));
  left: 0;
  right: 0;
  height: var(--pb-lane-h);
  pointer-events: none;
}
.vl-tl-lane::before {
  content: "";
  position: absolute;
  inset: 4px 0;
  border-radius: var(--pb-r-xs);
  background: var(--pb-surface-2);
}
.vl-tl-lane-name {
  position: absolute;
  z-index: 3;
  top: 50%;
  left: 6px;
  display: block;
  max-width: 58%;
  overflow: hidden;
  padding: 0 5px;
  border-radius: var(--pb-r-xs);
  background: var(--pb-surface);
  color: var(--pb-text-2);
  font-size: 12px;
  font-weight: 550;
  line-height: 16px;
  text-overflow: ellipsis;
  white-space: nowrap;
  transform: translateY(-50%);
  pointer-events: none;
}
.vl-tl-event {
  position: absolute;
  top: 50%;
  z-index: 1;
  display: block;
  height: calc(var(--pb-lane-h) - 10px);
  min-width: 0;
  padding: 0;
  overflow: visible;
  border: 0;
  background: transparent;
  color: var(--pb-text);
  cursor: pointer;
  pointer-events: auto;
  transform: translateY(-50%);
}
.vl-tl-event::before {
  content: "";
  position: absolute;
  inset: -4px -8px;
}
.vl-tl-event-bar {
  position: absolute;
  top: 50%;
  left: 0;
  container-type: inline-size;
  display: flex;
  align-items: center;
  width: 100%;
  height: 100%;
  overflow: hidden;
  border: 1px solid color-mix(in oklab, var(--pb-event-color, var(--pb-text-2)) 58%, transparent);
  border-radius: 5px;
  background: color-mix(in oklab, var(--pb-event-color, var(--pb-text-2)) 26%, var(--pb-surface));
  color: var(--pb-text);
  pointer-events: none;
  translate: 0 -50%;
  transition: background-color var(--pb-dur-fast) var(--pb-ease), border-color var(--pb-dur-fast) var(--pb-ease);
}
.vl-tl-event[data-unavailable="true"] .vl-tl-event-bar {
  border-style: dashed;
  border-color: var(--pb-line-strong);
  background:
    repeating-linear-gradient(135deg, color-mix(in oklab, var(--pb-text) 5%, transparent) 0 5px, transparent 5px 10px),
    var(--pb-surface-2);
  color: var(--pb-text-2);
}
.vl-tl-event:hover .vl-tl-event-bar {
  border-color: color-mix(in oklab, var(--pb-event-color, var(--pb-text-2)) 82%, transparent);
  background: color-mix(in oklab, var(--pb-event-color, var(--pb-text-2)) 38%, var(--pb-surface));
}
.vl-tl-event[data-selected="true"] { z-index: 3; }
.vl-tl-event[data-selected="true"] .vl-tl-event-bar {
  border-color: var(--pb-accent);
  outline: 2px solid var(--pb-accent);
  outline-offset: -1px;
  background: color-mix(in oklab, var(--pb-event-color, var(--pb-text-2)) 42%, var(--pb-surface));
}
.vl-tl-event:focus-visible { outline: none; z-index: 4; }
.vl-tl-event:focus-visible .vl-tl-event-bar {
  outline: 2px solid var(--pb-accent);
  outline-offset: 1px;
}
.vl-tl-event-inner {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  width: 100%;
  min-width: 0;
  padding: 0 4px;
  overflow: hidden;
  pointer-events: none;
}
.vl-tl-event-inner .vl-icon {
  width: 14px;
  height: 14px;
  color: var(--pb-event-color, var(--pb-text-2));
}
.vl-tl-event-inner .vl-icon svg { stroke-width: 1.9; }
.vl-tl-event-label {
  min-width: 0;
  overflow: hidden;
  color: var(--pb-text);
  font-size: 12px;
  font-weight: 550;
  line-height: 1;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.vl-tl-hover {
  position: absolute;
  z-index: 3;
  top: 0;
  bottom: 0;
  left: 0;
  width: 1px;
  background: color-mix(in oklab, var(--pb-text) 45%, transparent);
  pointer-events: none;
}
.vl-tl-hover b {
  position: absolute;
  top: 4px;
  left: 6px;
  padding: 2px 6px;
  border-radius: 6px;
  background: var(--pb-float);
  box-shadow: var(--pb-shadow-float);
  color: var(--pb-text);
  font-size: 12px;
  font-weight: 620;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.vl-tl-hover.is-end b { left: auto; right: 6px; }
.vl-tl-playhead {
  position: absolute;
  z-index: 4;
  top: 0;
  bottom: 0;
  left: 50%;
  width: 2px;
  margin-left: -1px;
  background: var(--pb-accent);
  box-shadow: 0 0 0 1px color-mix(in oklab, var(--pb-bg) 60%, transparent);
  pointer-events: none;
}
.vl-tl-playhead::before {
  content: "";
  position: absolute;
  top: 0;
  left: 50%;
  border: 5px solid transparent;
  border-top-color: var(--pb-accent);
  transform: translateX(-50%);
}
.vl-tl-legend {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px 12px;
  padding: 8px 4px 0;
  color: var(--pb-text-2);
  font-size: 12px;
}
.vl-tl-legend-item { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; }
.vl-tl-legend-dot {
  display: inline-block;
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 2px;
  background: var(--pb-event-color, var(--pb-text-2));
}

@container (max-width: 44px) {
  .vl-playback .vl-tl-event-label { display: none; }
}
@container (max-width: 20px) {
  .vl-playback .vl-tl-event-inner { display: none; }
}

/* Loading skeleton, states ----------------------------------------------- */
.vl-pb-skeleton { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.vl-pb-skeleton-player {
  overflow: hidden;
  border: 1px solid var(--pb-line);
  border-radius: var(--pb-r-card);
  background: var(--pb-surface);
}
.vl-pb-skeleton-head { height: 42px; border-bottom: 1px solid var(--pb-line); }
.vl-pb-skeleton-stage {
  width: 100%;
  aspect-ratio: 16 / 9;
  max-height: 58dvh;
  background: var(--pb-surface-2);
}
.vl-pb-skeleton-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 84px;
  padding: 8px 12px;
}
.vl-pb-skeleton-timeline {
  padding: 0 12px 12px;
  border: 1px solid var(--pb-line);
  border-radius: var(--pb-r-card);
  background: var(--pb-surface);
}
.vl-pb-skeleton-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 48px;
  padding: 0 4px;
}
.vl-pb-skeleton-track {
  height: calc(var(--pb-ruler-h) + 2 * var(--pb-lane-h));
  margin-top: 4px;
  border-radius: var(--pb-r-control);
  background: var(--pb-bg);
  border: 1px solid var(--pb-line-soft);
}
.vl-skeleton-pulse { background: var(--pb-surface-3); animation: vl-pb-pulse 1.4s ease-in-out infinite alternate; }
.vl-skeleton-line { width: 120px; height: 14px; border-radius: 6px; }
.vl-skeleton-line--short { width: 64px; height: 12px; }
.vl-skeleton-circle { width: 36px; height: 36px; border-radius: 50%; flex: none; }
.vl-skeleton-bar { flex: 1; height: 5px; border-radius: 5px; }
.vl-skeleton-clock { width: 72px; height: 17px; border-radius: 6px; }

.vl-pb-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  min-height: 220px;
  padding: 40px 20px;
  border-radius: var(--pb-r-card);
  background: color-mix(in oklab, var(--pb-bg), var(--pb-video-bg) 8%);
  color: var(--pb-text-2);
  font-size: 13px;
  line-height: 1.6;
  text-align: center;
}
.vl-pb-state strong { color: var(--pb-text); font-size: 15px; font-weight: 620; line-height: 1.4; }
.vl-pb-state-detail { max-width: 380px; overflow-wrap: anywhere; }
.vl-pb-state .vl-btn { margin-top: 2px; }

/* Responsive ------------------------------------------------------------- */
@media (min-width: 721px) {
  .vl-playback { --pb-stage-max-h: min(58dvh, 620px); --pb-lane-h: 38px; }
  .vl-player-stage {
    height: var(--pb-stage-max-h);
    aspect-ratio: auto;
    background: color-mix(in oklab, var(--pb-bg), var(--pb-video-bg) 12%);
  }
  .vl-player-video,
  .vl-stage-status {
    inset: auto;
    top: 0;
    bottom: 0;
    left: 50%;
    right: auto;
    width: min(100%, calc(var(--pb-stage-max-h) * var(--pb-aspect, 1.7778)));
    height: 100%;
    translate: -50% 0;
  }
}
@media (min-width: 1024px) {
  .vl-playback { padding: 0 16px 12px; --pb-ruler-h: 29px; --pb-lane-h: 36px; }
  .vl-pb-strip { min-height: 52px; padding: 4px 16px; margin: 0 -16px 12px; border-bottom: 1px solid var(--pb-line-soft); }
  .vl-player { --pb-stage-max-h: clamp(220px, calc(100dvh - 360px - var(--pb-lanes, 4) * var(--pb-lane-h, 36px)), 760px); }
  .vl-tl-view {
    grid-template-columns: var(--pb-timeline-gutter, clamp(112px, 12vw, 168px)) minmax(0, 1fr);
  }
  .vl-tl-labels {
    display: grid;
    grid-template-rows: repeat(var(--pb-lanes, 1), var(--pb-lane-h));
    margin-top: var(--pb-ruler-h);
    padding-right: 12px;
  }
  .vl-tl-labels span {
    align-self: center;
    overflow: hidden;
    color: var(--pb-text-2);
    font-size: 13px;
    font-weight: 550;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .vl-tl-lane-name { display: none; }
  .vl-tl-track { border-left: 1px solid var(--pb-line-soft); }
  .vl-tl-lane::before { inset: 4px 0; }
}
@media (max-width: 720px) {
  .vl-playback { padding: 0 12px 16px; --pb-ruler-h: 30px; --pb-lane-h: 44px; }
  .vl-pb-strip { margin: 0 -12px 8px; min-height: 42px; padding: 0 12px; border-bottom: 0; }
  .vl-pb-strip-start { visibility: visible; padding-left: 0; }
  .vl-pb-strip-inner { min-height: 42px; gap: 4px; }
  .vl-pb-cam-chip {
    position: relative;
    isolation: isolate;
    height: 44px;
    min-height: 44px;
    padding: 0 10px 0 8px;
    border-color: transparent;
    background: transparent;
  }
  .vl-pb-cam-chip::before {
    content: "";
    position: absolute;
    inset: 6px 0;
    z-index: -1;
    border-radius: var(--pb-r-control);
    background: var(--pb-quiet-fill, color-mix(in oklab, var(--pb-text) 6%, transparent));
    pointer-events: none;
  }
  .vl-day-btn {
    width: 44px;
    min-width: 44px;
    padding: 0;
    justify-content: center;
    border-color: transparent;
    background: transparent;
  }
  .vl-day-btn > .vl-day-btn-label,
  .vl-day-btn > .vl-icon { display: none; }
  .vl-day-btn .vl-cal-icon { display: inline-flex; }
  .vl-tool { width: 44px; height: 44px; min-width: 44px; min-height: 44px; }
  .vl-chip {
    height: 44px;
    min-height: 44px;
    padding-inline: 8px;
    border-color: transparent;
    background: transparent;
    font-size: 13px;
  }
  .vl-day-btn { max-width: 52vw; }
  .vl-day-today { display: none !important; }
  .vl-day-input { left: 44px; }
  .vl-day-menu { min-width: 232px; }
  .vl-menu-item { height: 44px; min-height: 44px; font-size: 14px; }
  .vl-player {
    position: sticky;
    top: var(--vl-playback-sticky-top, 44px);
    z-index: 8;
    margin-inline: -12px;
    border-inline: 0;
    border-radius: 0;
    box-shadow: 0 8px 18px -18px rgb(0 0 0 / 60%);
  }
  .vl-player-head { min-height: 42px; padding: 3px 4px 3px 12px; }
  .vl-icon-btn { width: 44px; height: 44px; min-height: 44px; }
  .vl-player-stage { width: 100%; height: auto; aspect-ratio: var(--pb-aspect, 1.7778); background: var(--pb-video-bg); }
  .vl-player-video,
  .vl-stage-status { inset: 0; left: 0; width: 100%; height: 100%; translate: none; }
  .vl-player-controls { padding: 0 4px; }
  .vl-player-seekrow { height: 44px; min-height: 44px; gap: 2px; }
  .vl-player-btn { width: 44px; min-width: 44px; height: 44px; min-height: 44px; }
  .vl-player-buttons {
    justify-content: space-between;
    gap: 0;
    height: 44px;
    min-height: 44px;
    padding: 0 4px;
  }
  .vl-player-rate {
    height: 44px;
    min-height: 44px;
    min-width: 44px;
    border-color: transparent;
    background: transparent;
  }
  .vl-seek-input { height: 44px; }
  .vl-player-link { min-height: 44px; padding-inline: 4px; }
  .vl-player-details { padding: 6px 12px; }
  .vl-tl-card {
    margin-inline: -12px;
    padding: 0 8px 8px;
    border-inline: 0;
    border-radius: 0;
  }
  .vl-tl-bar { min-height: 45px; padding: 0 4px; }
  .vl-tl-bar-start { visibility: hidden; }
  .vl-tl-clock-time { font-size: 15px; }
  .vl-tl-range {
    height: 44px;
    min-height: 44px;
    border-color: transparent;
    background: transparent;
  }
  .vl-tl-event { height: 44px; }
  .vl-tl-event::before { content: none; }
  .vl-tl-event-bar { height: calc(var(--pb-lane-h) - 8px); }
  .vl-tl-event-inner { padding: 0 4px; }
  .vl-tl-event-inner .vl-icon { width: 15px; height: 15px; }
  .vl-pb-custom { padding: 10px; }
  .vl-pb-custom label { flex: 1 1 100%; }
  .vl-pb-custom input { height: 44px; min-height: 44px; font-size: 16px; }
  .vl-pb-custom-actions { width: 100%; }
  .vl-pb-custom-actions .vl-btn { flex: 1; min-height: 44px; }
  .vl-btn { min-height: 44px; }
  .vl-pb-skeleton-stage { max-height: none; }
  .vl-pb-state { border-radius: 0; margin-inline: -12px; padding-inline: 16px; }
}
@media (pointer: coarse) {
  .vl-playback { --pb-lane-h: 44px; }
  .vl-seek-input { height: 44px; }
  .vl-player-link { min-height: 44px; padding-inline: 4px; }
  .vl-tool { width: 44px; height: 44px; min-width: 44px; min-height: 44px; }
  .vl-chip { height: 44px; min-height: 44px; }
  .vl-icon-btn { width: 44px; height: 44px; min-height: 44px; }
  .vl-player-btn { width: 44px; min-width: 44px; height: 44px; min-height: 44px; }
  .vl-player-rate { height: 44px; min-height: 44px; min-width: 44px; }
  .vl-tl-range { height: 44px; min-height: 44px; }
  .vl-menu-item { height: 44px; min-height: 44px; }
  .vl-pb-custom input { min-height: 44px; font-size: 16px; }
  .vl-btn { min-height: 44px; }
  .vl-tl-event { height: 44px; }
  .vl-tl-event::before { content: none; }
  .vl-tl-event-bar { height: calc(var(--pb-lane-h) - 8px); }
  .vl-tl-lane-name { line-height: 18px; }
}

/* Fullscreen: the picture fills the view, controls float at the bottom ---- */
.vl-player:fullscreen {
  width: 100%;
  height: 100%;
  border: 0;
  border-radius: 0;
  background: var(--pb-video-bg);
  justify-content: center;
}
.vl-player:fullscreen .vl-player-head,
.vl-player:fullscreen .vl-player-details { display: none; }
.vl-player-video { background: transparent; }
.vl-player:fullscreen .vl-player-stage {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  max-height: none;
  aspect-ratio: auto;
  background: var(--pb-video-bg);
}
.vl-player:fullscreen .vl-player-video,
.vl-player:fullscreen .vl-stage-status {
  inset: 0;
  left: 0;
  width: 100%;
  height: 100%;
  translate: none;
}
.vl-player:fullscreen .vl-player-controls {
  position: absolute;
  z-index: 4;
  bottom: max(8px, env(safe-area-inset-bottom));
  left: 50%;
  width: min(640px, calc(100% - 16px));
  padding: 2px 4px;
  border-radius: var(--pb-r-card);
  background: rgb(9 11 15 / 88%);
  --pb-text: #ffffff;
  --pb-text-2: rgb(255 255 255 / 78%);
  --pb-hover: rgb(255 255 255 / 22%);
  --pb-press: rgb(255 255 255 / 34%);
  --pb-surface: #000000;
  --pb-surface-2: #111111;
  --pb-surface-3: #222222;
  color: var(--pb-text);
  translate: -50% 0;
}
.vl-player:fullscreen .vl-player-controls .vl-player-btn { color: var(--pb-text); }
.vl-player:fullscreen .vl-player-rate {
  border-color: rgb(255 255 255 / 22%);
  background: rgb(255 255 255 / 14%);
  color: var(--pb-text);
}

@keyframes vl-pb-spin { to { transform: rotate(360deg); } }
@keyframes vl-pb-pulse { from { opacity: 0.62; } }
@keyframes vl-pb-wave {
  from { mask-position: 0 center; }
  to { mask-position: -20px center; }
}
@media (prefers-reduced-motion: reduce) {
  .vl-playback *,
  .vl-playback *::before,
  .vl-playback *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
    scroll-behavior: auto !important;
  }
  .vl-media-busy,
  .vl-skeleton-pulse,
  .vl-tool[data-loading="true"] .vl-icon,
  .vl-seek-shell[data-playing="true"]:not(:has(.vl-seek-input:active)) .vl-seek-track::after {
    animation: none !important;
  }
  .vl-seek-shell[data-playing="true"]:not(:has(.vl-seek-input:active)) .vl-seek-track::after {
    mask: none;
    inset-block: 0;
  }
}
/* NVR-style Timeline parity refinements -------------------------------- */
.vl-player { border: 0; border-radius: 0; background: transparent; overflow: visible; }
.vl-player-head {
  position: absolute;
  top: 4px;
  right: 4px;
  z-index: 6;
  display: flex;
  min-height: 0;
  padding: 0;
  border: 0;
  background: transparent;
}
.vl-player-heading { display: none; }
.vl-player-head-actions .vl-icon-btn {
  width: 32px;
  height: 32px;
  border-radius: 8px;
  background: rgb(0 0 0 / 58%);
  color: #fff;
}
.vl-player-head-actions .vl-icon-btn:hover:not(:disabled) { background: rgb(0 0 0 / 72%); }
.vl-player-stage {
  border-radius: 8px;
  background: color-mix(in oklab, var(--pb-bg), var(--pb-video-bg) 14%);
}
.vl-player-controls {
  padding: 2px 8px;
  border: 1px solid var(--pb-line);
  border-top: 0;
  border-radius: 0 0 8px 8px;
  background: var(--pb-surface);
}
.vl-player-details { display: none; }
.vl-player-rate {
  border-color: transparent;
  background: transparent;
}
.vl-player-rate:hover:not(:disabled) { background: var(--pb-hover); }
.vl-player-buttons { min-height: 36px; }
.vl-player-controls { display: flex; align-items: center; gap: 4px; }
.vl-player-seekrow { flex: 1 1 auto; min-width: 0; min-height: 36px; }
.vl-player-buttons { flex: none; padding: 0; gap: 4px; }

.vl-tl-card { position: relative; }
.vl-tl-view { position: relative; }
.vl-tl-key {
  position: absolute;
  z-index: 6;
  top: 4px;
  right: 4px;
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 1px solid var(--pb-line);
  border-radius: 50%;
  background: var(--pb-surface-2);
  color: var(--pb-text-2);
  font-size: 12px;
  font-weight: 550;
  line-height: 1;
  cursor: pointer;
}
.vl-tl-key:hover { background: var(--pb-hover); color: var(--pb-text); }
.vl-tl-legend {
  position: absolute;
  z-index: 12;
  top: 34px;
  right: 4px;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 6px;
  max-width: 260px;
  margin: 0;
  padding: 12px;
  border: 1px solid var(--pb-line);
  border-radius: 8px;
  background: var(--pb-float);
  box-shadow: var(--pb-shadow-float);
  font-size: 12px;
}
.vl-tl-bar { grid-template-areas: "start clock end"; }
.vl-tl-bar-start {
  grid-area: start;
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
  border: 0;
}
.vl-tl-clock { grid-area: clock; justify-self: center; }
.vl-tl-bar-end { grid-area: end; }
.vl-tl-clock-note { display: none; }
.vl-tl-clock { position: relative; }

/* Phone: flat NVR transport strip, full-bleed stage and timeline ------- */
@media (max-width: 720px) {
  .vl-playback {
    display: flex;
    flex-direction: column;
    min-height: calc(100dvh - var(--vl-nav-h, 60px));
    padding: 0 12px 16px;
    --pb-ruler-h: 28px;
    --pb-lane-h: 24px;
  }
  .vl-playback .vl-pb-content { display: flex; flex: 1 1 auto; flex-direction: column; min-height: 0; }
  .vl-playback .vl-pb-ready { flex: 1 1 auto; min-height: 0; }
  .vl-playback .vl-player { flex: none; display: flex; flex-direction: column; }
  .vl-playback .vl-player-stage { flex: none; aspect-ratio: 16 / 9; }
  .vl-playback .vl-tl-card { margin-top: auto; }
  .vl-pb-strip {
    min-height: 42px;
    margin: 0 -12px 8px;
    padding: 0 12px;
    border-bottom: 0;
  }
  .vl-pb-strip-inner { min-height: 42px; gap: 4px; }
  .vl-player {
    position: relative;
    top: auto;
    margin-inline: -12px;
    border: 0;
    border-radius: 0;
    background: transparent;
    box-shadow: none;
    overflow: visible;
  }
  .vl-player-stage { border-radius: 0; }
  .vl-player-controls {
    padding: 0 4px;
    border: 0;
    border-radius: 0;
    background: var(--pb-surface);
  }
  .vl-player-head-actions .vl-icon-btn { width: 44px; height: 44px; }
  .vl-player-controls { min-height: 44px; gap: 2px; padding: 0 4px; }
  .vl-player-seekrow { min-height: 44px; gap: 2px; }
  .vl-player-buttons { min-height: 44px; padding: 0; gap: 0; }
  .vl-tl-card {
    margin-inline: -12px;
    padding: 0;
    border: 0;
    border-radius: 0;
    background: transparent;
  }
  .vl-tl-bar {
    min-height: 45px;
    padding: 0;
    border-top: 1px solid var(--pb-line);
    background: var(--pb-bg);
  }
  .vl-tl-clock-time { font-size: 13px; font-weight: 550; letter-spacing: 0; }
  .vl-tl-range {
    height: 44px;
    min-height: 44px;
    border-color: transparent;
    background: transparent;
  }
  .vl-tl-track {
    border: 0;
    border-top: 1px solid var(--pb-line);
    border-radius: 0;
    background: var(--pb-bg);
  }
  .vl-tl-lane::before {
    inset: auto 0;
    top: 50%;
    height: 6px;
    border-radius: 0;
    background: var(--pb-surface-3);
    transform: translateY(-50%);
  }
  .vl-tl-lane-name {
    left: 4px;
    padding: 0 3px;
    border-radius: 0;
    background: var(--pb-bg);
    font-size: 12px;
    line-height: 14px;
  }
  .vl-playback .vl-tl-event-bar {
    height: 6px;
    border: 0;
    border-radius: 2px;
    background: color-mix(in oklab, var(--pb-event-color, var(--pb-text-2)) 62%, transparent);
  }
  .vl-playback .vl-tl-event[data-unavailable="true"] .vl-tl-event-bar {
    background:
      repeating-linear-gradient(135deg, color-mix(in oklab, var(--pb-text) 8%, transparent) 0 4px, transparent 4px 8px),
      var(--pb-surface-3);
  }
  .vl-playback .vl-tl-event-inner { display: none; }
  .vl-tl-key {
    top: 0;
    right: 0;
    width: 44px;
    height: 44px;
    border: 0;
    background: transparent;
    isolation: isolate;
  }
  .vl-tl-key::before {
    content: "";
    position: absolute;
    inset: 9px;
    z-index: -1;
    border: 1px solid var(--pb-line);
    border-radius: 50%;
    background: var(--pb-surface-2);
  }
  .vl-pb-state { min-height: 160px; border-radius: 8px; }
}

/* Desktop: NVR card, label gutter and thin lane guides ------------------ */
@media (min-width: 721px) {
  .vl-tl-lane::before {
    inset: auto 0;
    top: 50%;
    height: 8px;
    border-radius: 0;
    background: var(--pb-surface-3);
    transform: translateY(-50%);
  }
  .vl-tl-labels { margin-top: var(--pb-ruler-h); padding-right: 12px; }
  .vl-tl-track {
    border: 0;
    border-left: 1px solid var(--pb-line-soft);
    border-radius: 8px;
    background: var(--pb-bg);
  }
  .vl-playback .vl-tl-event-bar {
    height: 8px;
    border: 0;
    border-radius: 2px;
    background: color-mix(in oklab, var(--pb-event-color, var(--pb-text-2)) 55%, transparent);
  }
  .vl-playback .vl-tl-event[data-unavailable="true"] .vl-tl-event-bar {
    background:
      repeating-linear-gradient(135deg, color-mix(in oklab, var(--pb-text) 8%, transparent) 0 4px, transparent 4px 8px),
      var(--pb-surface-3);
  }
  .vl-playback .vl-tl-event:hover .vl-tl-event-bar {
    background: color-mix(in oklab, var(--pb-event-color, var(--pb-text-2)) 72%, transparent);
  }
  .vl-playback .vl-tl-event[data-selected="true"] .vl-tl-event-bar {
    background: color-mix(in oklab, var(--pb-event-color, var(--pb-text-2)) 78%, transparent);
    outline: 2px solid var(--pb-accent);
    outline-offset: 1px;
  }
  .vl-playback .vl-tl-event-inner { display: none; }
  .vl-tl-clock { transform: translateX(calc(var(--pb-timeline-gutter, clamp(112px, 12vw, 168px)) / 2)); }
  .vl-tl-bar { min-height: 48px; padding: 0; border-top: 0; background: transparent; }
  .vl-pb-state { min-height: 160px; border-radius: 8px; }
  .vl-pb-state strong { font-size: 17px; }
}

/* Selected-camera tile wall + single playback dock ----------------------- */
.vl-sync-grid { display: grid; gap: 6px; width: 100%; min-width: 0; }
.vl-sync-grid[data-count="1"] { grid-template-columns: minmax(0, 1fr); }
.vl-sync-grid[data-count="2"] { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.vl-sync-grid[data-count="3"] {
  grid-template-columns: minmax(0, 2.015fr) minmax(0, 1fr);
  grid-template-rows: auto auto;
}
.vl-sync-grid[data-count="3"] > .vl-sync-tile:first-child { grid-row: 1 / span 2; }
.vl-sync-grid[data-count="4"] { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.vl-sync-grid:not([data-count="1"]):not([data-count="2"]):not([data-count="3"]):not([data-count="4"]) {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}
.vl-sync-tile {
  position: relative;
  min-width: 0;
  aspect-ratio: 16 / 9;
  overflow: hidden;
  border-radius: var(--pb-r-control);
  background: color-mix(in oklab, var(--pb-bg), var(--pb-video-bg) 14%);
  color: #fff;
}
.vl-sync-grid[data-count="3"] > .vl-sync-tile:first-child {
  aspect-ratio: auto;
  height: 100%;
}
.vl-sync-tile > .vl-player-stage {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  max-height: none;
  aspect-ratio: auto;
  translate: none;
  border-radius: 0;
  background: var(--pb-video-bg);
}
.vl-sync-tile > .vl-player-stage .vl-player-video,
.vl-sync-tile > .vl-player-stage .vl-stage-status {
  inset: 0;
  left: 0;
  width: 100%;
  height: 100%;
  translate: none;
}
.vl-sync-poster {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  filter: saturate(0.72);
  opacity: 0.82;
  pointer-events: none;
}
.vl-sync-tile.is-empty-at-time .vl-sync-poster { filter: saturate(0.45); opacity: 0.58; }
.vl-sync-empty {
  position: absolute;
  inset: 0;
  display: grid;
  place-content: center;
  justify-items: center;
  gap: 6px;
  background: color-mix(in oklab, var(--pb-bg), var(--pb-video-bg) 20%);
  color: var(--pb-text-3);
  font-size: 12px;
}
.vl-sync-empty .vl-icon { width: 26px; height: 26px; opacity: 0.55; }
.vl-sync-overlay { position: absolute; inset: 0; z-index: 3; pointer-events: none; }
.vl-sync-name {
  position: absolute;
  z-index: 5;
  top: 8px;
  left: 8px;
  max-width: calc(100% - 16px);
  padding: 2px 6px;
  overflow: hidden;
  border-radius: 6px;
  background: rgb(0 0 0 / 58%);
  color: #fff;
  font-size: 11px;
  font-weight: 550;
  line-height: 1.35;
  text-overflow: ellipsis;
  white-space: nowrap;
  pointer-events: none;
  backdrop-filter: blur(6px);
}
.vl-sync-status {
  position: absolute;
  left: 8px;
  bottom: 8px;
  display: grid;
  gap: 4px;
  justify-items: start;
}
.vl-sync-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 8px;
  border-radius: 6px;
  background: rgb(0 0 0 / 62%);
  color: #fff;
  font-size: 12px;
  font-weight: 550;
  line-height: 1.2;
  white-space: nowrap;
}
.vl-sync-badge .vl-icon { width: 14px; height: 14px; }
.vl-sync-badge--time { position: absolute; right: 8px; bottom: 8px; }
.vl-sync-overlay > .vl-sync-badge:not(.vl-sync-badge--time):not(.vl-sync-mode) {
  position: absolute;
  left: 8px;
  bottom: 8px;
}
.vl-sync-jump {
  position: absolute;
  right: 8px;
  bottom: 8px;
  z-index: 4;
  pointer-events: auto;
  min-height: 36px;
  padding: 0 12px;
  border: 0;
  border-radius: var(--pb-r-control);
  background: rgb(0 0 0 / 62%);
  color: #fff;
  font-size: 12px;
  font-weight: 550;
  cursor: pointer;
}
.vl-sync-tile.is-clickable { cursor: pointer; }
.vl-sync-tile.is-clickable:focus-visible { outline: 2px solid var(--pb-accent); outline-offset: -3px; }

/* Dock + track card ------------------------------------------------------- */
.vl-pb-ready { gap: 10px; }
.vl-player { gap: 0; }
.vl-tl-card {
  padding: 0 12px 8px;
  border: 1px solid var(--pb-line);
  border-radius: var(--pb-r-card);
  background: var(--pb-surface);
}
.vl-tl-card > .vl-player-controls {
  display: flex;
  align-items: center;
  gap: 2px;
  min-height: 48px;
  padding: 0 2px;
  border: 0;
  border-radius: 0;
  background: transparent;
}
.vl-tl-card > .vl-player-seekrow {
  display: flex;
  flex: 1 1 auto;
  align-items: center;
  gap: 2px;
  min-width: 0;
  min-height: 48px;
}
.vl-tl-card .vl-player-seekrow .vl-tl-range { order: 0; height: 44px; min-height: 44px; min-width: 44px; padding: 0 8px; border-color: transparent; background: transparent; }
.vl-tl-card .vl-player-seekrow .vl-tl-download {
  order: 1;
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 44px;
  min-width: 44px;
  height: 44px;
  padding: 0;
  border-radius: var(--pb-r-control);
  color: var(--pb-text);
  text-decoration: none;
}
.vl-tl-card .vl-player-seekrow .vl-tl-download:hover { background: var(--pb-hover); }
.vl-tl-card .vl-player-seekrow .vl-tl-download .vl-icon { width: 18px; height: 18px; }
.vl-tl-card .vl-tl-clock {
  order: 2;
  position: static;
  flex: 1 1 auto;
  min-width: 0;
  justify-content: center;
  min-height: 44px;
  transform: none !important;
}
.vl-tl-card .vl-tl-clock-time { font-size: 13px; font-weight: 550; letter-spacing: 0; text-decoration: underline dotted; text-underline-offset: 4px; }
.vl-tl-card .vl-player-seekrow .vl-player-play { order: 3; }
.vl-tl-card .vl-player-seekrow .vl-player-rate { order: 4; height: 44px; min-height: 44px; min-width: 44px; padding: 0 8px; border-color: transparent; background: transparent; }
.vl-playback[data-timeline-layout="single"] .vl-sync-grid { grid-template-columns: minmax(0, 1fr) !important; }
.vl-playback[data-timeline-layout="single"] .vl-sync-tile:not(.is-selected) { display: none; }
.vl-playback[data-timeline-layout="single"] .vl-sync-grid > .vl-sync-tile:first-child { grid-row: auto; height: auto; aspect-ratio: 16 / 9; }
.vl-tl-layout-btn { display: none; }
@media (min-width: 721px) {
  .vl-pb-strip-inner { display: flex; align-items: center; justify-content: center; gap: 6px; }
  .vl-pb-strip-start { flex: none; padding-left: 0; }
  .vl-pb-strip-mid { flex: none; }
  .vl-pb-strip-end { flex: none; }
  .vl-tl-layout-btn { display: inline-grid; width: 34px; height: 34px; min-width: 34px; min-height: 34px; border-radius: var(--pb-r-control); background: var(--pb-chip-fill); }
  .vl-pb-cam-chip { height: 34px; min-height: 34px; min-width: 44px; padding: 0 9px 0 7px; }
  .vl-day-btn { height: 34px; min-height: 34px; }
  .vl-day-chip .vl-tool { width: 34px; height: 34px; min-width: 34px; min-height: 34px; }
}
.vl-tl-card .vl-player-btn,
.vl-tl-card .vl-icon-btn {
  width: 44px;
  min-width: 44px;
  height: 44px;
  min-height: 44px;
  border-radius: var(--pb-r-control);
}
.vl-tl-card .vl-tl-view { padding-top: 0; }

@media (min-width: 721px) {
  .vl-tl-card { padding: 0 12px 8px; }
  .vl-tl-card .vl-tl-clock-time { font-size: 17px; font-weight: 620; letter-spacing: -0.01em; }
  .vl-day-btn.is-today { width: 34px; padding: 0; justify-content: center; }
  .vl-day-btn.is-today > .vl-day-btn-label,
  .vl-day-btn.is-today > .vl-icon:not(.vl-cal-icon) { display: none; }
  .vl-playback {
    display: flex;
    flex-direction: column;
    min-height: calc(100dvh - 52px);
    --pb-wall-h: max(240px, calc(100dvh - 370px));
  }
  .vl-playback .vl-pb-content,
  .vl-playback .vl-pb-ready,
  .vl-playback .vl-pb-ready:not([hidden]) { display: flex; flex: 1 1 auto; flex-direction: column; min-height: 0; }
  .vl-playback .vl-player { flex: 1 1 auto; display: flex; align-items: center; justify-content: center; min-height: 0; }
  .vl-playback .vl-sync-grid { margin-inline: auto; }
  .vl-playback .vl-sync-grid[data-count="1"] { max-width: calc(var(--pb-wall-h) * 16 / 9); }
  .vl-playback .vl-sync-grid[data-count="2"] { max-width: calc(var(--pb-wall-h) * 32 / 9); }
  .vl-playback .vl-sync-grid[data-count="3"] { max-width: calc(var(--pb-wall-h) * 8 / 3); }
  .vl-playback .vl-sync-grid[data-count="4"] { max-width: calc(var(--pb-wall-h) * 16 / 9); }
  .vl-playback .vl-tl-card { flex: none; margin-top: 10px; }
}
@media (max-width: 720px) {
  .vl-sync-grid {
    display: flex;
    flex-direction: column;
    gap: 4px;
    width: calc(100% + 24px);
    margin-inline: -12px;
    max-height: calc(100dvh - 42px - 190px - var(--vl-nav-h, 60px));
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  .vl-sync-tile,
  .vl-sync-grid[data-count="3"] > .vl-sync-tile:first-child {
    flex: none;
    width: 100%;
    height: auto;
    aspect-ratio: 16 / 9;
    border-radius: 0;
  }
  .vl-pb-ready { gap: 0; }
  .vl-tl-card {
    margin-top: auto;
    padding: 0 0 8px;
    border: 0;
    border-radius: 0;
    background: transparent;
  }
  .vl-tl-card > .vl-player-controls { min-height: 48px; padding: 0 8px; }
  .vl-tl-card > .vl-player-seekrow { min-height: 48px; }
  .vl-tl-card .vl-tl-view { border-top: 1px solid var(--pb-line); }
  .vl-sync-jump { min-height: 44px; }
}

/* Phone timeline: compact 16:9 wall, rounded transport surfaces, clear dock */
@media (max-width: 720px) {
  .vl-playback {
    height: 100%;
    max-height: 100%;
    min-height: 0;
    padding: 0 12px 2px;
    --pb-ruler-h: 26px;
    --pb-lane-h: 24px;
  }
  .vl-playback .vl-pb-content,
  .vl-playback .vl-pb-ready { display: flex; flex: 1 1 auto; flex-direction: column; min-height: 0; }
  .vl-playback .vl-player {
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    flex-direction: column;
    overflow: visible;
  }
  .vl-playback .vl-sync-grid {
    display: flex;
    flex-direction: column;
    gap: 2px;
    flex: 1 1 auto;
    min-height: 0;
    width: 100%;
    margin-inline: 0;
    max-height: none;
    overflow-y: auto;
    overscroll-behavior: contain;
    scrollbar-width: none;
  }
  .vl-playback .vl-sync-grid::-webkit-scrollbar { display: none; }
  .vl-pb-strip { min-height: 44px; margin: 0 -12px 4px; padding: 0 12px; }
  .vl-pb-strip-inner { min-height: 44px; }
  .vl-sync-tile,
  .vl-sync-grid[data-count="3"] > .vl-sync-tile:first-child {
    flex: none;
    width: 100%;
    height: auto;
    aspect-ratio: 16 / 9;
    border-radius: 0;
  }
  .vl-tl-card {
    flex: none;
    margin-top: 4px;
    padding: 0 0 6px;
    border: 0;
    border-radius: 0;
    background: transparent;
  }
  .vl-tl-card > .vl-player-controls { min-height: 44px; padding: 0 2px; }
  .vl-tl-card > .vl-player-seekrow { min-height: 44px; gap: 2px; }
  .vl-tl-card .vl-tl-clock { min-height: 44px; }
  .vl-tl-card .vl-tl-view { border-top: 1px solid var(--pb-line); }
  .vl-day-btn {
    position: relative;
    isolation: isolate;
    border-color: transparent;
    background: transparent;
  }
  .vl-day-btn::before {
    content: "";
    position: absolute;
    inset: 7px 1px;
    z-index: -1;
    border-radius: var(--pb-r-control);
    background: var(--pb-surface-2);
    pointer-events: none;
  }
  .vl-pb-cam-chip::before { background: var(--pb-surface-2); }
  .vl-tl-card .vl-player-seekrow .vl-tl-range,
  .vl-tl-card .vl-player-seekrow .vl-tl-download,
  .vl-tl-card .vl-player-seekrow .vl-player-play,
  .vl-tl-card .vl-player-seekrow .vl-player-rate {
    position: relative;
    isolation: isolate;
    background: transparent;
    border-color: transparent;
    width: 44px;
    min-width: 44px;
    height: 44px;
    min-height: 44px;
    padding: 0;
    justify-content: center;
    font-size: 12px;
    font-weight: 550;
  }
  .vl-tl-card .vl-player-seekrow .vl-tl-range::before,
  .vl-tl-card .vl-player-seekrow .vl-tl-download::before,
  .vl-tl-card .vl-player-seekrow .vl-player-play::before,
  .vl-tl-card .vl-player-seekrow .vl-player-rate::before {
    content: "";
    position: absolute;
    inset: 7px 3px;
    z-index: -1;
    border-radius: var(--pb-r-control);
    background: var(--pb-surface-2);
    pointer-events: none;
  }
  .vl-tl-card .vl-player-seekrow .vl-player-play .vl-icon { width: 20px; height: 20px; }
  .vl-tl-card .vl-player-seekrow .vl-tl-download .vl-icon { width: 18px; height: 18px; }
}

/* Final timeline geometry follows the shared compact transport and native-ratio wall. */
.vl-tl-card .vl-tl-clock { position: relative; overflow: visible; }
.vl-tl-clock-time {
  border: 0; padding: 0; background: transparent;
  cursor: pointer; min-height: 44px; min-width: 44px;
  font-variant-numeric: tabular-nums;
}
.vl-tl-clock-form {
  position: absolute; bottom: calc(100% + 6px); left: 50%;
  transform: translateX(-50%); z-index: 20;
  padding: 12px; border: 1px solid var(--pb-line);
  border-radius: var(--pb-r-control); background: var(--pb-float);
  box-shadow: var(--pb-shadow-float);
  display: flex; align-items: end; gap: 8px; white-space: nowrap;
}
.vl-tl-clock-form label { display: grid; gap: 4px; font-size: 12px; color: var(--pb-text-2); }
.vl-tl-clock-form input, .vl-tl-clock-form button {
  min-height: 38px; border: 1px solid var(--pb-line);
  background: var(--pb-surface-2); border-radius: var(--pb-r-control);
  padding: 0 8px; color: var(--pb-text);
}
.vl-tl-clock-form button { cursor: pointer; }
.vl-sync-status .vl-sync-badge { padding: 2px 6px; border-radius: 5px; font-weight: 500; }
.vl-sync-status .vl-sync-badge:first-child { font-weight: 600; }
.vl-pb-cam-chip { border: 0; border-radius: var(--pb-r-control); gap: 3px; }
@media (min-width: 1024px) {
  .vl-playback { --pb-wall-h: max(180px, calc(100dvh - 256px - var(--pb-lanes, 3) * 36px)); }
  .vl-playback .vl-pb-strip { margin-bottom: 15px; }
  .vl-playback .vl-player { flex: 0 1 auto; }
  .vl-playback .vl-pb-ready { gap: 12px; }
  .vl-playback .vl-tl-card { margin-top: 0; border-color: transparent; }
  .vl-playback .vl-sync-grid[data-count="3"] { max-width: calc(var(--pb-wall-h) * 8 / 3 + 6px); }
  .vl-playback .vl-sync-grid[data-count="4"] { max-width: calc(var(--pb-wall-h) * 16 / 9 + 6px); }
  .vl-tl-card .vl-tl-clock { transform: translateX(calc(var(--pb-timeline-gutter, clamp(112px, 12vw, 168px)) / 2)) !important; pointer-events: none; }
  .vl-tl-clock-time, .vl-tl-clock-form { pointer-events: auto; }
  .vl-tl-card .vl-player-seekrow :is(.vl-tl-range,.vl-tl-download,.vl-player-play,.vl-player-rate) {
    min-width: 30px; width: 30px; height: 30px; min-height: 30px;
    padding: 0; background: var(--pb-surface-2); border: 0;
  }
  .vl-tl-card .vl-player-seekrow { gap: 16px; padding-inline: 5px; }
  .vl-tl-card .vl-player-seekrow .vl-player-play .vl-icon { width: 17px; height: 17px; }
  .vl-sync-jump { min-height: 30px; border-radius: 10px; }
}
@media (max-width: 720px) {
  .vl-tl-card .vl-player-seekrow :is(.vl-tl-range,.vl-tl-download,.vl-player-play,.vl-player-rate)::before { inset: 7px; }
  .vl-tl-card .vl-player-seekrow .vl-tl-download .vl-icon { width: 16px; height: 16px; }
}

@media (min-width: 721px) and (max-width: 899px) and (pointer: coarse) {
  .vl-playback .vl-pb-strip :is(.vl-tool,.vl-chip,.vl-pb-cam-chip),
  .vl-playback .vl-sync-jump, .vl-playback .vl-tl-key {
    min-height:44px; min-width:44px;
  }
}

.vl-tl-smart-marker {
  position:absolute; z-index:4; top:50%; transform:translateY(-50%);
  height:12px; min-width:3px; pointer-events:auto;
  border:0; padding:0; border-radius:2px; cursor:pointer;
  background:var(--pb-marker-color);
}
.vl-tl-smart-marker[data-kind="person"] { --pb-marker-color:var(--pb-kind-person); }
.vl-tl-smart-marker[data-kind="vehicle"] { --pb-marker-color:var(--pb-kind-vehicle); }
.vl-tl-smart-marker[data-kind="animal"] { --pb-marker-color:var(--pb-kind-animal); }
.vl-tl-smart-marker::before { content:""; position:absolute; inset:-10px -6px; }
.vl-tl-smart-marker:focus-visible { outline:2px solid var(--pb-text); outline-offset:2px; }
.vl-tl-legend-dot[data-kind="person"] { border-radius:50%; }
.vl-tl-legend-dot[data-kind="vehicle"] { border-radius:2px; }
.vl-tl-legend-dot[data-kind="animal"] { clip-path:polygon(50% 0,100% 100%,0 100%); }
.vl-tl-legend-dot[data-kind="motion"] { clip-path:polygon(50% 0,100% 50%,50% 100%,0 50%); }
.vl-sync-companion {
  position: absolute; inset: 0; width: 100%; height: 100%;
  object-fit: contain; background: var(--pb-video-bg); opacity: 0;
  pointer-events: none;
}
.vl-sync-companion[data-playing="true"] { opacity: 1; }
.vl-sync-overlay > .vl-sync-mode {
  position: absolute; top: 8px; right: 8px; bottom: auto; left: auto;
  z-index: 4; width: max-content; height: auto; padding: 3px 6px;
  font-size: 11px;
}
/* Connection status is a compact, non-dimming badge rather than a scrim. */
.vl-sync-tile > .vl-player-stage .vl-stage-status[data-mode="loading"] {
  inset: 8px 8px auto auto;
  width: max-content; height: auto;
  flex-direction: row; padding: 3px 7px; gap: 5px;
  border-radius: 6px; background: rgb(0 0 0 / 62%);
  font-size: 11px; line-height: 1.3;
}
.vl-sync-tile > .vl-player-stage .vl-stage-notice {
  inset: auto auto 8px 50%; width: max-content; height: auto;
  translate: -50% 0; max-width: calc(100% - 20px);
}
@media (min-width: 721px) and (max-width: 899px) {
  .vl-playback { height: 100%; max-height: 100%; min-height: 0; }
  .vl-playback .vl-sync-grid { max-height: 100%; overflow-y: auto; overscroll-behavior: contain; }
}

`;

/* Date and time formatting ------------------------------------------------ */

const TIME_FORMAT = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const TIME_SECONDS_FORMAT = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});
const DATE_PARTS_FORMAT = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
  month: "short",
});
const DATE_PARTS_WITH_YEAR_FORMAT = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
  month: "short",
  year: "numeric",
});

function pad2(value) {
  return String(value).padStart(2, "0");
}

function localDayKey(ms) {
  const date = new Date(ms);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function todayKey() {
  return localDayKey(Date.now());
}

function parseDayKey(key) {
  if (typeof key !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(key)) return NaN;
  const [year, month, day] = key.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  const ms = date.getTime();
  return Number.isFinite(ms) ? ms : NaN;
}

function shiftDayKey(key, delta) {
  const ms = parseDayKey(key);
  if (!Number.isFinite(ms)) return localDayKey(Date.now() + delta * DAY_MS);
  const date = new Date(ms);
  date.setDate(date.getDate() + delta);
  return localDayKey(date.getTime());
}

function dayBounds(key) {
  const startMs = parseDayKey(key);
  if (!Number.isFinite(startMs)) return null;
  const end = new Date(startMs);
  end.setDate(end.getDate() + 1);
  return { startMs, endMs: end.getTime() - 1 };
}

function parseLocalInput(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  const parsed = new Date(value);
  const ms = parsed.getTime();
  return Number.isFinite(ms) ? ms : null;
}

function toLocalInputValue(ms) {
  const date = new Date(ms);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

function formatTime(ms, { seconds = false } = {}) {
  if (!Number.isFinite(ms)) return "Unknown time";
  try {
    return (seconds ? TIME_SECONDS_FORMAT : TIME_FORMAT).format(new Date(ms));
  } catch {
    return "Unknown time";
  }
}

function formatDayDate(ms, { weekday = true, year = "auto" } = {}) {
  if (!Number.isFinite(ms)) return "Unknown date";
  try {
    const date = new Date(ms);
    const withYear =
      year === true ||
      (year === "auto" && date.getFullYear() !== new Date().getFullYear());
    const formatter = withYear ? DATE_PARTS_WITH_YEAR_FORMAT : DATE_PARTS_FORMAT;
    const parts = {};
    for (const part of formatter.formatToParts(date)) {
      if (part.type !== "literal") parts[part.type] = part.value;
    }
    return [weekday ? parts.weekday : null, parts.day, parts.month, parts.year]
      .filter(Boolean)
      .join(" ");
  } catch {
    return "Unknown date";
  }
}

function shortDate(ms) {
  return formatDayDate(ms, { weekday: false });
}

function dayNameLabel(key, today) {
  if (key === today) return "Today";
  const ms = parseDayKey(key);
  if (!Number.isFinite(ms)) return "Unknown day";
  if (key === shiftDayKey(today, -1)) return "Yesterday";
  return formatDayDate(ms, { weekday: true });
}

function formatClock(seconds) {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const total = Math.floor(safe);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total / 60) % 60;
  const secs = total % 60;
  if (hours > 0) return `${hours}:${pad2(minutes)}:${pad2(secs)}`;
  return `${minutes}:${pad2(secs)}`;
}

function playbackClockLabel(seconds) {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const total = Math.floor(safe);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total / 60) % 60;
  const secs = total % 60;
  if (hours > 0) return `${hours}:${pad2(minutes)}:${pad2(secs)}`;
  return `${minutes}:${pad2(secs)}`;
}

function durationLabel(ms) {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return "";
  const seconds = ms / 1000;
  if (seconds < 1) return `${Math.round(ms)} ms`;
  const rounded = Math.round(seconds * 10) / 10;
  return `${rounded}s`;
}

function spanLabel(spanMs) {
  if (!Number.isFinite(spanMs) || spanMs <= 0) return "1h";
  if (spanMs > DAY_MS + MINUTE_MS) return `${Math.max(1, Math.round(spanMs / DAY_MS))}d`;
  if (spanMs >= HOUR_MS - MINUTE_MS) return `${Math.round((spanMs / HOUR_MS) * 10) / 10}h`;
  return `${Math.max(1, Math.round(spanMs / MINUTE_MS))}m`;
}

/* URL and model helpers --------------------------------------------------- */

function sameSelection(a, b) {
  if (a === null && b === null) return true;
  if (!Array.isArray(a) || !Array.isArray(b)) return false;
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((item) => set.has(item));
}

function safeMediaPath(value, suffix) {
  if (typeof value !== "string" || !value || value.startsWith("//")) return null;
  try {
    const base =
      typeof window !== "undefined" && window.location && window.location.origin
        ? window.location.origin
        : "https://localhost";
    const url = new URL(value, base);
    if (url.origin !== base && url.origin !== "null") {
      if (typeof window === "undefined" || !window.location) return null;
      if (url.origin !== window.location.origin) return null;
    }
    if (!url.pathname.startsWith("/api/videoloft/media/")) return null;
    if (suffix && !url.pathname.endsWith(`/${suffix}`)) return null;
    return `${url.pathname}${url.search}`;
  } catch {
    return null;
  }
}

function safeExternalUrl(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.href;
  } catch {
    return null;
  }
}

function epochSeconds(value) {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number) || number <= 0) return null;
  return number > 1e12 ? Math.floor(number / 1000) : Math.floor(number);
}

function normaliseLabels(raw, eventType) {
  const labels = [];
  const add = (value) => {
    if (typeof value !== "string") return;
    const trimmed = value.trim();
    if (!trimmed) return;
    const key = trimmed.toLowerCase();
    if (labels.some((item) => item.toLowerCase() === key)) return;
    labels.push(trimmed);
  };
  if (Array.isArray(raw)) {
    for (const item of raw) add(item);
  } else if (typeof raw === "string") {
    add(raw);
  }
  if (!labels.length) add(eventType);
  return labels;
}

function chooseKind(labels) {
  const lowered = labels.map((label) => String(label).toLowerCase());
  const specific = lowered.find((label) => label !== "motion" && KNOWN_KINDS.includes(label));
  if (specific) return specific;
  const firstKnown = lowered.find((label) => KNOWN_KINDS.includes(label));
  if (firstKnown) return firstKnown;
  return "event";
}

function labelDisplay(label) {
  const raw = String(label || "").trim();
  if (!raw) return "";
  const lowered = raw.toLowerCase();
  if (KIND_LABELS[lowered]) return KIND_LABELS[lowered];
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

function eventTitle(labels) {
  if (!Array.isArray(labels) || !labels.length) return "Event";
  return labels.slice(0, 3).map(labelDisplay).filter(Boolean).join(" · ") || "Event";
}

function kindIconName(kind) {
  const key = String(kind || "").toLowerCase();
  return KIND_ICONS[key] || "tag";
}

function kindLabel(kind) {
  const key = String(kind || "").toLowerCase();
  return KIND_LABELS[key] || labelDisplay(kind) || "Event";
}

function errorText(error) {
  if (error && typeof error.message === "string" && error.message.trim()) {
    return error.message.trim();
  }
  return "The timeline request failed.";
}

function clamp(value, low, high) {
  return Math.min(high, Math.max(low, value));
}

function icon(name, size = 18) {
  const span = document.createElement("span");
  span.className = "vl-icon";
  span.setAttribute("aria-hidden", "true");
  span.innerHTML = `<svg viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true" focusable="false">${ICONS[name] || ICONS.info}</svg>`;
  return span;
}

function make(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function setTestId(node, value) {
  node.setAttribute("data-testid", value);
  return node;
}

function ensureStyles(root) {
  if (typeof document === "undefined" || !root) return;
  if (root.querySelector(`#${STYLE_ID}`)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = PLAYBACK_CSS;
  root.appendChild(style);
}

function buttonWithIcon({ className, testId, label, title, iconName, onClick }) {
  const button = make("button", className);
  button.type = "button";
  if (testId) setTestId(button, testId);
  if (label) button.setAttribute("aria-label", label);
  if (title) button.title = title;
  button.appendChild(icon(iconName, 20));
  if (typeof onClick === "function") button.addEventListener("click", onClick);
  return button;
}

function replaceButtonIcon(button, iconName) {
  if (!button) return;
  const existing = button.querySelector(".vl-icon");
  if (existing) existing.remove();
  button.insertBefore(icon(iconName, 20), button.firstChild);
}

/* mpegts.js loader -------------------------------------------------------- */

/* View -------------------------------------------------------------------- */

/**
 * Create the Timeline / Playback view.
 * @param {object} client Videoloft client from the panel shell.
 * @param {object} ctx Shared panel context from the shell.
 * @returns {{element: HTMLElement, activate(): void, deactivate(): void, setSelection(uidds: string[]|null): void, refresh(): void, destroy(): void}}
 */
export function createPlaybackView(client, ctx = {}) {
  const markerCache = new Map();
  const markerPending = new Set();
  const context = ctx && typeof ctx === "object" ? ctx : {};
  const now = Date.now();
  const initialSelection = (() => {
    try {
      const selected =
        typeof context.getSelectedCameras === "function"
          ? context.getSelectedCameras()
          : null;
      return Array.isArray(selected) ? selected.slice() : null;
    } catch {
      return null;
    }
  })();

  const state = {
    loaded: false,
    loading: false,
    refreshing: false,
    error: null,
    loadedAt: 0,
    events: [],
    eventsKey: "",
    truncated: false,
    cameras: [],
    selectedCameras: initialSelection,
    rangeMode: "day",
    dayKey: todayKey(),
    anchorDay: todayKey(),
    customStart: toLocalInputValue(now - 2 * HOUR_MS),
    customEnd: toLocalInputValue(now),
    customOpen: false,
    customError: "",
    range: null,
    lastQueryKey: null,
    selectedEventId: null,
    userClosed: false,
    spanMs: null,
    centerMs: null,
    displayCenterMs: null,
    timelineWidth: 0,
    timelineCameras: [],
    eventButtons: new Map(),
    menuOpen: false,
    requestSeq: 0,
    clipState: "idle",
    clipError: "",
    clipNotice: "",
    playing: false,
    duration: 0,
    currentTime: 0,
    muted: true,
    rate: 1,
    fullscreen: false,
    suppressVideoEvents: false,
    scrubbing: false,
    hover: null,
    attemptRetried: false,
    legendOpen: false,
  };

  let destroyed = false;
  let active = false;
  let stageWallKey = "";
  const wallTiles = new Map();
  const companionPlayers = new Map();
  const companionFailures = new Set();
  let stageWallJumpHandlers = [];
  let playbackRun = 0;
  let startupTimer = null;
  let activePlayer = null;
  let clockRaf = 0;
  let paintRaf = 0;
  let clipRefreshPromise = null;
  let querySeq = 0;
  let dismissMenuListeners = null;
  let fullscreenHandler = null;
  let visibilityHandler = null;
  let pagehideHandler = null;
  let resizeHandler = null;
  let resizeObserver = null;
  let draftCustomStart = state.customStart;
  let draftCustomEnd = state.customEnd;
  let seekDragging = false;
  let drag = null;
  let resumeOnVisible = false;
  let selectedBeforeClose = null;

  const root = setTestId(make("section", "vl-playback"), "playback-view");
  root.setAttribute("aria-label", "Timeline");
  ensureStyles(root);

  const srTitle = make("h1", "vl-sr-only", "Timeline");
  root.appendChild(srTitle);

  /* Toolbar --------------------------------------------------------------- */
  const strip = setTestId(make("header", "vl-pb-strip"), "playback-toolbar");
  strip.setAttribute("aria-label", "Timeline controls");
  const stripInner = make("div", "vl-pb-strip-inner");
  const stripStart = setTestId(make("div", "vl-pb-strip-start"), "playback-summary");
  const cameraChip = setTestId(make("button", "vl-pb-cam-chip"), "playback-camera-picker");
  cameraChip.type = "button";
  cameraChip.title = "Choose cameras";
  const cameraChipIcon = icon("camera", 16);
  cameraChipIcon.classList.add("vl-pb-cam-icon");
  const cameraChipLabel = make("span", "vl-pb-cam-label", "All cameras");
  cameraChip.append(cameraChipIcon, cameraChipLabel);
  cameraChip.addEventListener("click", (event) => {
    event.stopPropagation();
    const rootNode = (() => {
      try {
        return root.getRootNode();
      } catch {
        return document;
      }
    })();
    const host = rootNode && typeof rootNode.querySelector === "function" ? rootNode : document;
    const toggle = host.querySelector('[data-testid="camera-sidebar-toggle"], [data-testid="live-camera-toggle"]');
    if (toggle && typeof toggle.click === "function") toggle.click();
  });
  const stripStatus = setTestId(make("span", "vl-pb-status"), "timeline-status");
  stripStatus.setAttribute("role", "status");
  stripStatus.setAttribute("aria-live", "polite");
  stripStart.append(cameraChip, stripStatus);
  const stripMid = make("div", "vl-pb-strip-mid");
  const dayChip = make("div", "vl-day-chip");
  dayChip.setAttribute("role", "group");
  dayChip.setAttribute("aria-label", "Day");

  const prevDayBtn = buttonWithIcon({
    className: "vl-tool",
    testId: "playback-prev-day",
    label: "Previous day",
    title: "Previous day",
    iconName: "prev",
    onClick: () => shiftRange(-1),
  });
  const nextDayBtn = buttonWithIcon({
    className: "vl-tool",
    testId: "playback-next-day",
    label: "Next day",
    title: "Next day",
    iconName: "next",
    onClick: () => shiftRange(1),
  });

  const dayWrap = make("div", "vl-day-wrap");
  const dayBtn = setTestId(make("button", "vl-chip vl-day-btn"), "playback-day-button");
  dayBtn.type = "button";
  dayBtn.setAttribute("aria-haspopup", "menu");
  dayBtn.setAttribute("aria-expanded", "false");
  dayBtn.setAttribute("aria-controls", "vl-pb-day-menu");
  const dayBtnLabel = make("span", "vl-day-btn-label", "Today");
  const dayBtnCalendar = icon("calendar", 16);
  dayBtnCalendar.classList.add("vl-cal-icon");
  dayBtn.append(dayBtnCalendar, dayBtnLabel, icon("chevronDown", 14));

  const dayMenu = setTestId(make("div", "vl-day-menu"), "playback-day-menu");
  dayMenu.id = "vl-pb-day-menu";
  dayMenu.setAttribute("role", "menu");
  dayMenu.setAttribute("aria-label", "Recording day and range");
  dayMenu.hidden = true;

  const dayInput = setTestId(make("input", "vl-day-input"), "playback-day-input");
  dayInput.type = "date";
  dayInput.tabIndex = -1;
  dayInput.setAttribute("aria-label", "Recording date");
  dayInput.addEventListener("change", () => {
    const value = dayInput.value;
    if (value) chooseDay(value);
  });

  dayWrap.append(dayBtn, dayMenu, dayInput);

  const todayBtn = setTestId(make("button", "vl-chip vl-day-today", "Today"), "playback-today");
  todayBtn.type = "button";
  todayBtn.addEventListener("click", () => goToday());

  dayChip.append(prevDayBtn, dayWrap, nextDayBtn, todayBtn);
  stripMid.appendChild(dayChip);

  const stripEnd = make("div", "vl-pb-strip-end");
  const refreshBtn = buttonWithIcon({
    className: "vl-tool",
    testId: "playback-refresh",
    label: "Refresh timeline",
    title: "Refresh timeline",
    iconName: "refresh",
    onClick: () => loadEvents({ silent: state.loaded }),
  });
  refreshBtn.hidden = true;
  const layoutBtn = buttonWithIcon({
    className: "vl-tool vl-tl-layout-btn",
    testId: "timeline-layout-button",
    label: "Switch timeline layout",
    title: "Timeline layout",
    iconName: "grid",
    onClick: () => {
      setTimelineFocus(root.dataset.timelineLayout !== "single");
    },
  });
  layoutBtn.setAttribute("aria-pressed", "false");
  stripEnd.append(layoutBtn);

  stripInner.append(stripStart, stripMid, stripEnd);
  strip.appendChild(stripInner);
  root.appendChild(strip);

  /* Custom range panel ---------------------------------------------------- */
  const customPanel = setTestId(make("form", "vl-pb-custom"), "playback-custom-panel");
  customPanel.hidden = true;
  customPanel.setAttribute("aria-label", "Custom date range");
  const customStartLabel = make("label", "", "Start");
  const customStartInput = setTestId(make("input"), "playback-custom-start");
  customStartInput.type = "datetime-local";
  customStartInput.step = "1";
  customStartLabel.appendChild(customStartInput);
  const customEndLabel = make("label", "", "End");
  const customEndInput = setTestId(make("input"), "playback-custom-end");
  customEndInput.type = "datetime-local";
  customEndInput.step = "1";
  customEndLabel.appendChild(customEndInput);
  const customActions = make("div", "vl-pb-custom-actions");
  const customApply = setTestId(make("button", "vl-btn vl-btn--primary", "Apply range"), "playback-custom-apply");
  customApply.type = "submit";
  const customCancel = setTestId(make("button", "vl-btn vl-btn--ghost", "Cancel"), "playback-custom-cancel");
  customCancel.type = "button";
  customActions.append(customApply, customCancel);
  const customError = setTestId(make("p", "vl-pb-custom-error"), "playback-custom-error");
  customError.setAttribute("role", "alert");
  customError.hidden = true;
  customPanel.append(customStartLabel, customEndLabel, customActions, customError);
  root.appendChild(customPanel);

  customCancel.addEventListener("click", () => closeCustomPanel({ restoreFocus: true }));
  customPanel.addEventListener("submit", (event) => {
    event.preventDefault();
    applyCustomRange();
  });

  /* Content --------------------------------------------------------------- */
  const content = make("div", "vl-pb-content");
  root.appendChild(content);

  // Loading skeleton
  const loadingEl = setTestId(make("div", "vl-pb-skeleton"), "playback-loading");
  loadingEl.setAttribute("role", "status");
  loadingEl.setAttribute("aria-busy", "true");
  loadingEl.appendChild(make("span", "vl-sr-only", "Loading timeline"));
  const skeletonPlayer = make("div", "vl-pb-skeleton-player");
  skeletonPlayer.setAttribute("aria-hidden", "true");
  const skeletonHead = make("div", "vl-pb-skeleton-head vl-skeleton-pulse");
  const skeletonStage = make("div", "vl-pb-skeleton-stage vl-skeleton-pulse");
  const skeletonControls = make("div", "vl-pb-skeleton-controls");
  skeletonControls.append(
    make("span", "vl-skeleton-circle vl-skeleton-pulse"),
    make("span", "vl-skeleton-bar vl-skeleton-pulse"),
    make("span", "vl-skeleton-line vl-skeleton-line--short vl-skeleton-pulse"),
  );
  skeletonControls.lastChild.classList.remove("vl-skeleton-line");
  skeletonPlayer.append(skeletonHead, skeletonStage, skeletonControls);
  const skeletonTimeline = make("div", "vl-pb-skeleton-timeline");
  skeletonTimeline.setAttribute("aria-hidden", "true");
  const skeletonBar = make("div", "vl-pb-skeleton-bar");
  skeletonBar.append(
    make("span", "vl-skeleton-line vl-skeleton-line--short vl-skeleton-pulse"),
    make("span", "vl-skeleton-clock vl-skeleton-pulse"),
    make("span", "vl-skeleton-line vl-skeleton-line--short vl-skeleton-pulse"),
  );
  const skeletonTrack = make("div", "vl-pb-skeleton-track vl-skeleton-pulse");
  skeletonTimeline.append(skeletonBar, skeletonTrack);
  loadingEl.append(skeletonPlayer, skeletonTimeline);

  // Error state
  const errorEl = setTestId(make("div", "vl-pb-state"), "playback-error");
  errorEl.setAttribute("role", "alert");
  errorEl.hidden = true;
  const errorTitle = make("strong", "", "Recordings unavailable");
  const errorDetail = make("span", "vl-pb-state-detail", "");
  const errorRetry = setTestId(make("button", "vl-btn", "Try again"), "playback-retry");
  errorRetry.type = "button";
  errorRetry.addEventListener("click", () => loadEvents({ silent: false }));
  errorEl.append(errorTitle, errorDetail, errorRetry);

  // Empty state
  const emptyEl = setTestId(make("div", "vl-pb-state"), "playback-empty");
  emptyEl.hidden = true;
  const emptyTitle = make("strong", "", "No recorded events in this range");
  const emptyDetail = make("span", "vl-pb-state-detail", "");
  const emptyAction = setTestId(make("button", "vl-btn", "Show yesterday"), "playback-empty-action");
  emptyAction.type = "button";
  emptyEl.append(emptyTitle, emptyDetail, emptyAction);

  // Ready layout
  const readyEl = setTestId(make("div", "vl-pb-ready"), "playback-ready");
  readyEl.hidden = true;

  /* Player ---------------------------------------------------------------- */
  const playerEl = setTestId(make("section", "vl-player"), "playback-player");
  playerEl.setAttribute("aria-label", "Clip playback");

  const playerHead = make("header", "vl-player-head");
  const playerHeading = make("div", "vl-player-heading");
  const playerTitle = make("h2", "vl-player-title");
  const playerStamp = make("span", "vl-player-stamp", "");
  playerHeading.append(playerTitle, playerStamp);

  const headActions = make("div", "vl-player-head-actions");
  const liveBtn = buttonWithIcon({
    className: "vl-icon-btn",
    testId: "playback-live",
    label: "Live now",
    title: "Live now: open this camera",
    iconName: "live",
    onClick: () => openLive(),
  });
  liveBtn.hidden = true;
  const closeBtn = buttonWithIcon({
    className: "vl-icon-btn",
    testId: "playback-close",
    label: "Close event playback",
    title: "Close (Esc)",
    iconName: "close",
    onClick: () => closePlayer(),
  });
  headActions.append(liveBtn, closeBtn);
  playerHead.append(playerHeading, headActions);

  const stage = setTestId(make("div", "vl-player-stage"), "playback-stage");
  const video = setTestId(make("video", "vl-player-video"), "playback-video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "metadata";
  video.tabIndex = 0;
  video.setAttribute("playsinline", "");
  video.setAttribute("aria-label", "Event clip");
  const stageStatus = setTestId(make("div", "vl-stage-status"), "playback-status");
  stageStatus.hidden = true;
  const stageNotice = setTestId(make("p", "vl-stage-notice"), "playback-notice");
  stageNotice.setAttribute("role", "status");
  stageNotice.hidden = true;
  stage.append(video, stageStatus, stageNotice);

  const controls = make("div", "vl-player-controls");
  const seekRow = make("div", "vl-player-seekrow");
  const playBtn = buttonWithIcon({
    className: "vl-player-btn vl-player-play",
    testId: "playback-play",
    label: "Play video",
    title: "Play (K)",
    iconName: "play",
    onClick: () => togglePlay(),
  });

  const seekShell = make("div", "vl-seek-shell");
  const seekTrack = make("span", "vl-seek-track");
  seekTrack.setAttribute("aria-hidden", "true");
  const seekThumb = make("span", "vl-seek-thumb");
  seekThumb.setAttribute("aria-hidden", "true");
  const seekInput = setTestId(make("input", "vl-seek-input"), "playback-seek");
  seekInput.type = "range";
  seekInput.min = "0";
  seekInput.max = "1";
  seekInput.step = "0.1";
  seekInput.value = "0";
  seekInput.disabled = true;
  seekInput.setAttribute("aria-label", "Seek video");
  seekShell.append(seekTrack, seekThumb, seekInput);

  const clockEl = setTestId(make("span", "vl-player-clock"), "playback-clock");
  const elapsedEl = make("span", "vl-clock-elapsed", "0:00");
  const totalEl = make("span", "vl-clock-total", " / --:--");
  clockEl.append(elapsedEl, totalEl);

  seekRow.append(playBtn, seekShell, clockEl);

  const buttonsRow = make("div", "vl-player-buttons");
  const speedBtn = setTestId(make("button", "vl-player-btn vl-player-rate", "1×"), "playback-speed");
  speedBtn.type = "button";
  speedBtn.setAttribute("aria-label", "Playback speed: 1×");
  speedBtn.title = "Playback speed";
  speedBtn.addEventListener("click", () => cycleSpeed());
  const muteBtn = buttonWithIcon({
    className: "vl-player-btn",
    testId: "playback-mute",
    label: "Unmute video",
    title: "Unmute video",
    iconName: "muted",
    onClick: () => toggleMute(),
  });
  muteBtn.setAttribute("aria-pressed", "false");
  const fullBtn = buttonWithIcon({
    className: "vl-player-btn",
    testId: "playback-fullscreen",
    label: "Fullscreen video",
    title: "Fullscreen",
    iconName: "fullscreen",
    onClick: () => toggleFullscreen(),
  });
  fullBtn.setAttribute("aria-pressed", "false");
  buttonsRow.append(speedBtn, muteBtn, fullBtn);
  controls.append(seekRow, buttonsRow);

  const detailsEl = setTestId(make("div", "vl-player-details"), "playback-details");
  detailsEl.hidden = true;

  const stageGrid = make("div", "vl-sync-grid");
  stageGrid.setAttribute("aria-label", "Camera recordings at the timeline position");
  stageGrid.addEventListener("scroll", () => syncCompanions(), { passive: true });
  playerEl.append(playerHead, stageGrid, controls, detailsEl);
  readyEl.appendChild(playerEl);

  /* Timeline -------------------------------------------------------------- */
  const tlCard = setTestId(make("section", "vl-tl-card"), "playback-timeline");
  tlCard.setAttribute("aria-label", "Recorded events timeline");

  const tlBar = make("div", "vl-tl-bar");
  const tlBarStart = setTestId(make("div", "vl-tl-bar-start"), "timeline-status");
  tlBarStart.setAttribute("aria-live", "polite");
  const tlClock = make("div", "vl-tl-clock");
  const tlClockTime = setTestId(make("button", "vl-tl-clock-time", formatTime(state.centerMs || now, { seconds: true })), "timeline-clock");
  tlClockTime.type = "button";
  tlClockTime.setAttribute("aria-label", "Jump to time");
  tlClockTime.setAttribute("aria-haspopup", "dialog");
  tlClockTime.setAttribute("aria-expanded", "false");
  tlClockTime.title = "Jump to a time";
  const clockForm = make("form", "vl-tl-clock-form");
  clockForm.hidden = true;
  clockForm.setAttribute("role", "dialog");
  clockForm.setAttribute("aria-label", "Jump to time");
  const clockInputLabel = make("label", "", "Time");
  const clockInput = make("input");
  clockInput.type = "time";
  clockInput.step = "1";
  clockInput.required = true;
  clockInputLabel.appendChild(clockInput);
  const clockSubmit = make("button", "", "Jump");
  clockSubmit.type = "submit";
  clockForm.append(clockInputLabel, clockSubmit);
  function closeClockForm() {
    clockForm.hidden = true;
    tlClockTime.setAttribute("aria-expanded", "false");
  }
  tlClockTime.addEventListener("click", () => {
    if (!clockForm.hidden) { closeClockForm(); return; }
    clockInput.value = formatTime(state.displayCenterMs ?? state.centerMs ?? Date.now(), { seconds: true });
    clockForm.hidden = false;
    tlClockTime.setAttribute("aria-expanded", "true");
    clockInput.focus();
  });
  clockForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const target = Date.parse(`${localDayKey(state.displayCenterMs ?? state.centerMs ?? Date.now())}T${clockInput.value}`);
    if (!Number.isFinite(target) || !state.range) return;
    state.centerMs = clampCenter(target);
    paintTimeline();
    commitTimelineSeek();
    closeClockForm();
    tlClockTime.focus();
  });
  clockForm.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    closeClockForm();
    tlClockTime.focus();
  });
  root.addEventListener("pointerdown", (event) => {
    if (!tlClock.contains(event.target)) closeClockForm();
  });
  const tlClockNote = make("small", "vl-tl-clock-note", "No recording");
  tlClockNote.hidden = true;
  tlClock.append(tlClockTime, tlClockNote, clockForm);
  const tlBarEnd = make("div", "vl-tl-bar-end");
  const tlRangeBtn = setTestId(make("button", "vl-tl-range", "1h"), "timeline-range");
  tlRangeBtn.type = "button";
  tlRangeBtn.title = "Timeline range";
  tlRangeBtn.addEventListener("click", () => cycleZoom());
  const downloadLink = setTestId(make("a", "vl-tl-download"), "playback-download");
  downloadLink.setAttribute("aria-label", "Download clip");
  downloadLink.title = "Download clip";
  downloadLink.appendChild(icon("download", 18));
  downloadLink.hidden = true;
  tlBarEnd.appendChild(tlRangeBtn);
  tlBar.append(tlBarStart, tlClock, tlBarEnd);

  const tlHelp = setTestId(
    make(
      "p",
      "vl-sr-only",
      "Time ruler with one lane per selected camera. Use the left and right arrow keys to pan, Page Up and Page Down to jump ten minutes, Home and End to reach the first or last clip, and plus or minus to zoom. Press Tab to move through event clips.",
    ),
    "timeline-help",
  );
  tlHelp.id = "vl-pb-timeline-help";

  const tlView = make("div", "vl-tl-view");
  const tlLabels = make("div", "vl-tl-labels");
  tlLabels.setAttribute("aria-hidden", "true");
  const tlTrack = setTestId(make("div", "vl-tl-track"), "timeline-track");
  tlTrack.tabIndex = 0;
  tlTrack.setAttribute("role", "group");
  tlTrack.setAttribute("aria-label", "Recorded events timeline");
  tlTrack.setAttribute("aria-describedby", tlHelp.id);

  const tlRuler = make("div", "vl-tl-ruler");
  tlRuler.setAttribute("aria-hidden", "true");
  const tlOutsideLeft = make("span", "vl-tl-outside");
  const tlOutsideRight = make("span", "vl-tl-outside");
  const tlLanes = make("div", "vl-tl-lanes");
  const tlHover = make("span", "vl-tl-hover");
  tlHover.setAttribute("aria-hidden", "true");
  tlHover.hidden = true;
  const tlHoverLabel = make("b", "", "");
  tlHover.appendChild(tlHoverLabel);
  const tlPlayhead = make("span", "vl-tl-playhead");
  tlPlayhead.setAttribute("aria-hidden", "true");
  tlTrack.append(tlRuler, tlOutsideLeft, tlOutsideRight, tlLanes, tlHover, tlPlayhead);
  const tlKey = setTestId(make("button", "vl-tl-key", "?"), "timeline-key");
  tlKey.type = "button";
  tlKey.setAttribute("aria-label", "Colour key");
  tlKey.setAttribute("aria-haspopup", "dialog");
  tlKey.setAttribute("aria-expanded", "false");
  tlKey.title = "Colour key";
  const tlLegend = setTestId(make("div", "vl-tl-legend"), "timeline-legend");
  tlLegend.id = "vl-pb-legend";
  tlLegend.setAttribute("role", "dialog");
  tlLegend.setAttribute("aria-label", "Timeline colour key");
  tlLegend.hidden = true;
  tlKey.setAttribute("aria-controls", tlLegend.id);
  tlKey.addEventListener("click", (event) => {
    event.stopPropagation();
    state.legendOpen = !state.legendOpen;
    tlKey.setAttribute("aria-expanded", state.legendOpen ? "true" : "false");
    rebuildLegend();
  });
  document.addEventListener("pointerdown", (event) => {
    if (!state.legendOpen) return;
    const path = typeof event.composedPath === "function" ? event.composedPath() : [];
    if (path.includes(tlKey) || path.includes(tlLegend) || tlKey.contains(event.target) || tlLegend.contains(event.target)) return;
    state.legendOpen = false;
    tlKey.setAttribute("aria-expanded", "false");
    rebuildLegend();
  });
  tlView.append(tlLabels, tlTrack, tlKey);
  // One compact playback dock: range left, wall clock centred, controls
  // right. The separate clip slider/header are folded away.
  playerHead.hidden = true;
  liveBtn.hidden = true;
  seekShell.hidden = true;
  clockEl.hidden = true;
  buttonsRow.hidden = true;
  tlBar.hidden = true;
  seekRow.append(tlRangeBtn, downloadLink, tlClock, playBtn, speedBtn);
  tlCard.append(tlBar, controls, tlView, tlLegend);
  readyEl.appendChild(tlCard);
  readyEl.appendChild(tlHelp);

  content.append(loadingEl, errorEl, emptyEl, readyEl);

  /* Range and query helpers ---------------------------------------------- */

  function readSelection() {
    try {
      const selected =
        typeof context.getSelectedCameras === "function"
          ? context.getSelectedCameras()
          : null;
      return Array.isArray(selected) ? selected.slice() : null;
    } catch {
      return null;
    }
  }

  function syncCameras() {
    let cameras = [];
    try {
      const snapshot =
        typeof context.getState === "function" ? context.getState() : null;
      if (snapshot && Array.isArray(snapshot.cameras)) {
        cameras = snapshot.cameras
          .filter((camera) => camera && typeof camera.uidd === "string" && camera.uidd)
          .map((camera) => ({
            uidd: camera.uidd,
            name:
              typeof camera.name === "string" && camera.name.trim()
                ? camera.name.trim()
                : "Camera",
          }));
      }
    } catch {
      cameras = [];
    }
    state.cameras = cameras;
  }

  function cameraNameForUidd(uidd) {
    const found = state.cameras.find((camera) => camera.uidd === uidd);
    return found ? found.name : "";
  }

  function nameFromEvents(uidd) {
    const found = state.events.find(
      (event) => event.camera_uidd === uidd && event.camera_name,
    );
    return found ? found.camera_name : "";
  }

  function effectiveCameras() {
    if (state.selectedCameras === null) return state.cameras.slice();
    const known = new Map(state.cameras.map((camera) => [camera.uidd, camera]));
    return state.selectedCameras
      .filter((uidd) => typeof uidd === "string" && uidd)
      .map((uidd) => {
        const camera = known.get(uidd);
        return (
          camera || {
            uidd,
            name: nameFromEvents(uidd) || "Camera",
          }
        );
      });
  }

  function computeRange() {
    const currentNow = Date.now();
    const today = localDayKey(currentNow);
    if (state.rangeMode === "7d" || state.rangeMode === "30d") {
      const days = state.rangeMode === "7d" ? 7 : 30;
      const anchor = state.anchorDay <= today ? state.anchorDay : today;
      const endBounds = dayBounds(anchor);
      const startBounds = dayBounds(shiftDayKey(anchor, -(days - 1)));
      const startMs = startBounds.startMs;
      const isToday = anchor === today;
      const endMs = isToday ? Math.min(endBounds.endMs, currentNow) : endBounds.endMs;
      return {
        mode: state.rangeMode,
        dayKey: state.dayKey,
        anchorDay: anchor,
        customStart: state.customStart,
        customEnd: state.customEnd,
        startMs,
        endMs,
        seekMaxMs: endMs,
        queryStartMs: startMs,
        queryEndMs: endMs,
      };
    }
    if (state.rangeMode === "custom") {
      const parsedStart = parseLocalInput(state.customStart);
      const parsedEnd = parseLocalInput(state.customEnd);
      const startMs = Number.isFinite(parsedStart) ? parsedStart : currentNow - 2 * HOUR_MS;
      const endMs = Number.isFinite(parsedEnd) ? parsedEnd : currentNow;
      const queryEndMs = Math.max(startMs, Math.min(endMs, currentNow));
      const seekMaxMs = Math.max(startMs, Math.min(endMs, currentNow));
      return {
        mode: "custom",
        dayKey: state.dayKey,
        anchorDay: state.anchorDay,
        customStart: state.customStart,
        customEnd: state.customEnd,
        startMs,
        endMs,
        seekMaxMs,
        queryStartMs: startMs,
        queryEndMs,
      };
    }
    const key = state.dayKey <= today ? state.dayKey : today;
    const bounds = dayBounds(key);
    const isToday = key === today;
    const endMs = bounds.endMs;
    const queryEndMs = isToday ? Math.min(endMs, currentNow) : endMs;
    return {
      mode: "day",
      dayKey: key,
      anchorDay: state.anchorDay,
      customStart: state.customStart,
      customEnd: state.customEnd,
      startMs: bounds.startMs,
      endMs,
      seekMaxMs: queryEndMs,
      queryStartMs: bounds.startMs,
      queryEndMs,
    };
  }

  function queryKeyOf(range, cameras) {
    return [
      range.mode,
      range.dayKey,
      range.anchorDay,
      range.customStart,
      range.customEnd,
      range.queryStartMs,
      range.queryEndMs,
      cameras.map((camera) => camera.uidd).join(","),
    ].join("|");
  }

  function defaultSpanFor(range) {
    const duration = Math.max(1000, range.endMs - range.startMs);
    if (range.mode === "day") return Math.min(duration, DEFAULT_SPAN_MS);
    if (range.mode === "7d" || range.mode === "30d") return duration;
    return duration <= HOUR_MS ? duration : duration <= DAY_MS ? DEFAULT_SPAN_MS : duration;
  }

  function maxSpanFor(range) {
    return Math.max(MIN_SPAN_MS, range.endMs - range.startMs);
  }

  function zoomLevelsFor(range) {
    const maxSpan = maxSpanFor(range);
    const levels = EVENT_START_PRESETS.filter((value) => value < maxSpan - 1000);
    levels.push(maxSpan);
    return [...new Set(levels)].sort((left, right) => left - right);
  }

  function nextTimelineSpan(currentSpan, range) {
    const levels = zoomLevelsFor(range);
    const next = [...levels].reverse().find((value) => value < currentSpan * 0.95);
    return next !== undefined ? next : levels[levels.length - 1];
  }

  function rangeKeyFor(range, cameras) {
    return queryKeyOf(range, cameras);
  }

  function rangeChipLabel() {
    const today = todayKey();
    if (state.rangeMode === "day") {
      const key = state.dayKey > today ? today : state.dayKey;
      return dayNameLabel(key, today);
    }
    if (state.rangeMode === "7d") {
      if (state.anchorDay === today) return "Last 7 days";
      const start = shiftDayKey(state.anchorDay, -6);
      return `${shortDate(parseDayKey(start))} – ${shortDate(parseDayKey(state.anchorDay))}`;
    }
    if (state.rangeMode === "30d") {
      if (state.anchorDay === today) return "Last 30 days";
      const start = shiftDayKey(state.anchorDay, -29);
      return `${shortDate(parseDayKey(start))} – ${shortDate(parseDayKey(state.anchorDay))}`;
    }
    const startMs = parseLocalInput(state.customStart);
    const endMs = parseLocalInput(state.customEnd);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return "Custom range";
    if (localDayKey(startMs) === localDayKey(endMs)) {
      return `${shortDate(startMs)} ${formatTime(startMs)}–${formatTime(endMs)}`;
    }
    return `${shortDate(startMs)} – ${shortDate(endMs)}`;
  }

  /* Event normalisation --------------------------------------------------- */

  function normaliseEvent(raw) {
    if (!raw || typeof raw !== "object") return null;
    const rawId = raw.id !== undefined && raw.id !== null ? raw.id : raw.event_id;
    if (rawId === undefined || rawId === null || String(rawId) === "") return null;
    const id = String(rawId);
    const start = Number(raw.start_ms);
    if (!Number.isFinite(start)) return null;
    const cameraUidd =
      typeof raw.camera_uidd === "string" && raw.camera_uidd ? raw.camera_uidd : null;
    const rawEnd = raw.end_ms;
    const parsedEnd =
      rawEnd === null || rawEnd === undefined || rawEnd === ""
        ? null
        : Number(rawEnd);
    const endMs =
      Number.isFinite(parsedEnd) && parsedEnd > start ? Math.round(parsedEnd) : null;
    let durationMs = null;
    const rawDuration = raw.duration_ms;
    if (rawDuration !== null && rawDuration !== undefined && rawDuration !== "") {
      const parsedDuration = Number(rawDuration);
      if (Number.isFinite(parsedDuration) && parsedDuration >= 0) {
        durationMs = Math.round(parsedDuration);
      }
    }
    if (durationMs === null && endMs !== null) durationMs = endMs - Math.round(start);
    const labels = normaliseLabels(raw.labels, raw.event_type);
    const kind = chooseKind(labels);
    return {
      id,
      camera_uidd: cameraUidd,
      camera_name:
        typeof raw.camera_name === "string" && raw.camera_name.trim()
          ? raw.camera_name.trim()
          : "",
      start_ms: Math.round(start),
      end_ms: endMs,
      duration_ms: durationMs,
      labels,
      title: eventTitle(labels),
      kind,
      thumbnail_url: safeMediaPath(raw.thumbnail_url, "event-thumb"),
      thumbnail_expires_at: epochSeconds(raw.thumbnail_expires_at),
      clip_url: safeRecordingUrl(raw.clip_url),
      clip_expires_at: epochSeconds(raw.clip_expires_at),
      recording_url: safeExternalUrl(raw.recording_url),
      has_analytics: Boolean(raw.has_analytics),
      smart_markers: normaliseSmartMarkers(raw.smart_markers, start, endMs),
    };
  }

  function normaliseSmartMarkers(value, start, end) {
    if (!Array.isArray(value) || !Number.isFinite(start) || !Number.isFinite(end)) return [];
    const seen = new Set();
    return value.slice(0,512).flatMap(marker => {
      const label = marker?.label;
      const from = marker?.start_ms, to = marker?.end_ms;
      if (!["person","vehicle","animal"].includes(label) || !Number.isFinite(from) ||
          !Number.isFinite(to) || to < from || from < start || to > end) return [];
      const key = `${label}:${from}:${to}`;
      if (seen.has(key)) return [];
      seen.add(key);
      return [{label,start_ms:from,end_ms:to}];
    });
  }

  function markerKey(event) {
    return `${event.camera_uidd}:${event.id}:${event.start_ms}:${event.end_ms}`;
  }

  function markersFor(event) {
    return markerCache.get(markerKey(event)) || event.smart_markers || [];
  }

  async function loadSelectedMarkers(event) {
    if (!active || !event?.camera_uidd || !event.clip_url || typeof client?.getEventDetail !== "function") return;
    const key = markerKey(event);
    if (markerCache.has(key) || markerPending.has(key) || markerPending.size >= 2 || event.smart_markers?.length) return;
    markerPending.add(key);
    try {
      const result = await client.getEventDetail({camera_uidd:event.camera_uidd,event_id:event.id});
      if (destroyed) return;
      const detail = result?.event;
      if (!detail || String(detail.id ?? detail.event_id) !== event.id ||
          detail.camera_uidd !== event.camera_uidd) return;
      const markers = normaliseSmartMarkers(detail.smart_markers,event.start_ms,event.end_ms);
      markerCache.set(key, markers);
      while (markerCache.size > 128) markerCache.delete(markerCache.keys().next().value);
      if (active && eventById(event.id)?.camera_uidd === event.camera_uidd) {
        updateMarkerNodes(eventById(event.id));
        rebuildLegend();
        paintTimeline();
      }
    } catch {
      // Detail loading never prevents playback, and never fabricates evidence.
    } finally { markerPending.delete(key); }
  }

  function normaliseEvents(result) {
    const raw = result && Array.isArray(result.events) ? result.events : [];
    const seen = new Set();
    const events = [];
    for (const item of raw) {
      const event = normaliseEvent(item);
      if (!event || seen.has(event.id)) continue;
      seen.add(event.id);
      events.push(event);
    }
    return events;
  }

  function eventById(id) {
    if (id === null || id === undefined) return null;
    const key = String(id);
    return state.events.find((event) => event.id === key) || null;
  }

  function selectedEvent() {
    return eventById(state.selectedEventId);
  }

  function eventsKeyOf(events) {
    return events
      .map((event) => `${event.id}@${event.start_ms}@${event.end_ms ?? ""}`)
      .join("|");
  }

  function pickDefaultEvent(events) {
    if (!events.length) return null;
    const withClip = events.filter((event) => event.clip_url);
    const pool = withClip.length ? withClip : events;
    return pool.reduce((latest, event) =>
      latest === null || event.start_ms > latest.start_ms ? event : latest,
    null);
  }

  function cameraNameForEvent(event) {
    if (!event) return "";
    return (
      event.camera_name ||
      cameraNameForUidd(event.camera_uidd) ||
      "Unknown camera"
    );
  }

  function eventTimeRangeText(event) {
    if (!event) return "";
    const start = `${formatDayDate(event.start_ms)}, ${formatTime(event.start_ms, { seconds: true })}`;
    if (event.end_ms !== null && event.end_ms > event.start_ms) {
      const sameDay = localDayKey(event.start_ms) === localDayKey(event.end_ms);
      const end = sameDay
        ? formatTime(event.end_ms, { seconds: true })
        : `${formatDayDate(event.end_ms)}, ${formatTime(event.end_ms, { seconds: true })}`;
      return `${start} to ${end}`;
    }
    return start;
  }

  function eventAriaLabel(event) {
    const duration =
      event.duration_ms !== null
        ? `, duration ${durationLabel(event.duration_ms)}`
        : ", duration unavailable";
    const clip = event.clip_url ? "Play clip." : "Playback unavailable.";
    return `${event.title}, ${cameraNameForEvent(event)}, ${eventTimeRangeText(event)}${duration}. ${clip}`;
  }

  function eventTooltip(event) {
    const endText =
      event.end_ms !== null
        ? `–${formatTime(event.end_ms, { seconds: true })}`
        : "";
    const duration =
      event.duration_ms !== null ? ` (${durationLabel(event.duration_ms)})` : "";
    return `${event.title} · ${cameraNameForEvent(event)} · ${formatDayDate(event.start_ms)} ${formatTime(event.start_ms, { seconds: true })}${endText}${duration}`;
  }

  /* Toolbar state and menu ------------------------------------------------ */

  function rebuildDayMenu() {
    const today = todayKey();
    const items = [];

    const addSeparator = () => {
      const hr = make("hr", "vl-menu-divider");
      hr.setAttribute("role", "separator");
      items.push(hr);
    };
    const addHeading = (text) => {
      const heading = make("span", "vl-menu-heading", text);
      heading.setAttribute("role", "presentation");
      items.push(heading);
    };
    const addItem = ({ label, checked = false, onClick, testId }) => {
      const button = make("button", "vl-menu-item");
      button.type = "button";
      button.setAttribute("role", "menuitemradio");
      button.setAttribute("aria-checked", checked ? "true" : "false");
      if (testId) setTestId(button, testId);
      const text = make("span", "", label);
      button.appendChild(text);
      if (checked) {
        const check = make("span", "vl-icon vl-menu-check");
        check.setAttribute("aria-hidden", "true");
        check.innerHTML = `<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">${ICONS.check}</svg>`;
        button.appendChild(check);
      }
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        onClick();
      });
      items.push(button);
    };

    addItem({
      label: "Today",
      checked: state.rangeMode === "day" && state.dayKey === today,
      onClick: () => {
        closeDayMenu({ restoreFocus: false });
        goToday();
      },
      testId: "playback-preset-today",
    });
    addItem({
      label: "Last 7 days",
      checked: state.rangeMode === "7d" && state.anchorDay === today,
      onClick: () => {
        closeDayMenu({ restoreFocus: false });
        choosePreset("7d");
      },
      testId: "playback-preset-7d",
    });
    addItem({
      label: "Last 30 days",
      checked: state.rangeMode === "30d" && state.anchorDay === today,
      onClick: () => {
        closeDayMenu({ restoreFocus: false });
        choosePreset("30d");
      },
      testId: "playback-preset-30d",
    });
    addItem({
      label: "Custom range…",
      checked: state.rangeMode === "custom",
      onClick: () => {
        closeDayMenu({ restoreFocus: false });
        openCustomPanel();
      },
      testId: "playback-preset-custom",
    });
    addSeparator();
    addHeading("Another day");
    const recentDays = [];
    for (let back = 1; back <= 6; back += 1) {
      recentDays.push(shiftDayKey(today, -back));
    }
    if (
      state.rangeMode === "day" &&
      state.dayKey !== today &&
      !recentDays.includes(state.dayKey)
    ) {
      recentDays.push(state.dayKey);
    }
    for (const value of recentDays) {
      addItem({
        label: dayNameLabel(value, today),
        checked: state.rangeMode === "day" && state.dayKey === value,
        onClick: () => {
          closeDayMenu({ restoreFocus: false });
          chooseDay(value);
        },
        testId: `playback-day-${value}`,
      });
    }
    addItem({
      label: "Another date…",
      onClick: () => {
        closeDayMenu({ restoreFocus: false });
        triggerDatePicker();
      },
      testId: "playback-another-date",
    });

    dayMenu.replaceChildren(...items);
    return items;
  }

  function menuFocusables() {
    return [...dayMenu.querySelectorAll("button:not(:disabled)")];
  }

  function openDayMenu() {
    if (state.menuOpen) return;
    rebuildDayMenu();
    state.menuOpen = true;
    dayMenu.hidden = false;
    dayBtn.setAttribute("aria-expanded", "true");
    const checked = dayMenu.querySelector('[aria-checked="true"]');
    const focusTarget = checked || menuFocusables()[0];
    try {
      focusTarget?.focus({ preventScroll: true });
    } catch {
      focusTarget?.focus?.();
    }
    if (!dismissMenuListeners && typeof document !== "undefined") {
      const onPointerDown = (event) => {
        const target =
          event.composedPath && event.composedPath().length
            ? event.composedPath()[0]
            : event.target;
        if (dayWrap.contains(target)) return;
        closeDayMenu({ restoreFocus: false });
      };
      const onFocusIn = (event) => {
        const target =
          event.composedPath && event.composedPath().length
            ? event.composedPath()[0]
            : event.target;
        if (dayWrap.contains(target)) return;
        closeDayMenu({ restoreFocus: false });
      };
      document.addEventListener("pointerdown", onPointerDown, true);
      document.addEventListener("focusin", onFocusIn, true);
      dismissMenuListeners = { onPointerDown, onFocusIn };
    }
  }

  function closeDayMenu({ restoreFocus = false } = {}) {
    if (!state.menuOpen) return;
    state.menuOpen = false;
    dayMenu.hidden = true;
    dayBtn.setAttribute("aria-expanded", "false");
    if (dismissMenuListeners && typeof document !== "undefined") {
      document.removeEventListener("pointerdown", dismissMenuListeners.onPointerDown, true);
      document.removeEventListener("focusin", dismissMenuListeners.onFocusIn, true);
      dismissMenuListeners = null;
    }
    if (restoreFocus) {
      try {
        dayBtn.focus({ preventScroll: true });
      } catch {
        dayBtn.focus?.();
      }
    }
  }

  dayBtn.addEventListener("click", () => {
    if (state.menuOpen) closeDayMenu({ restoreFocus: false });
    else openDayMenu();
  });
  dayMenu.addEventListener("keydown", (event) => {
    const options = menuFocusables();
    const currentIndex = options.indexOf(event.target);
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeDayMenu({ restoreFocus: true });
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!options.length) return;
      const delta = event.key === "ArrowDown" ? 1 : -1;
      const nextIndex =
        currentIndex < 0
          ? 0
          : (currentIndex + delta + options.length) % options.length;
      options[nextIndex].focus();
      return;
    }
    if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      if (!options.length) return;
      options[event.key === "Home" ? 0 : options.length - 1].focus();
      return;
    }
    if (event.key === "Tab") {
      closeDayMenu({ restoreFocus: false });
    }
  });

  function triggerDatePicker() {
    try {
      if (typeof dayInput.showPicker === "function") {
        dayInput.showPicker();
        return;
      }
    } catch {
      // Fall through to focus/click for browsers without showPicker support.
    }
    try {
      dayInput.focus();
      dayInput.click();
    } catch {
      // The date picker is unavailable; the menu still offers recent days.
    }
  }

  function syncDateInput() {
    const today = todayKey();
    dayInput.max = today;
    dayInput.value = state.rangeMode === "day" ? state.dayKey : "";
  }

  function updateStrip() {
    const label = rangeChipLabel();
    const effective = effectiveCameras();
    const selectedCount = state.selectedCameras === null ? effective.length : effective.length;
    if (!effective.length) {
      cameraChipLabel.textContent = "0";
    } else if (state.selectedCameras === null || effective.length > 1) {
      cameraChipLabel.textContent = String(effective.length);
    } else {
      cameraChipLabel.textContent = effective[0].name || "Camera";
    }
    cameraChip.setAttribute("aria-label", `Cameras: ${state.selectedCameras === null ? "All" : "Selected"} (${effective.length})`);
    cameraChip.hidden = !state.loaded;
    dayBtnLabel.textContent = label;
    dayBtn.classList.toggle("is-today", label === "Today");
    dayBtn.setAttribute("aria-label", `Recording day: ${label}`);
    dayBtn.title = label;
    syncDateInput();

    const today = todayKey();
    const atToday =
      (state.rangeMode === "day" && state.dayKey >= today) ||
      ((state.rangeMode === "7d" || state.rangeMode === "30d") &&
        state.anchorDay >= today);
    prevDayBtn.disabled = state.rangeMode === "custom";
    nextDayBtn.disabled = state.rangeMode === "custom" || atToday;
    const showToday =
      state.rangeMode !== "custom" &&
      !(state.rangeMode === "day" && state.dayKey === today);
    todayBtn.hidden = !showToday;

    const busy = state.loading || state.refreshing;
    refreshBtn.disabled = busy;
    refreshBtn.dataset.loading = busy ? "true" : "false";
    refreshBtn.setAttribute("aria-busy", busy ? "true" : "false");
    refreshBtn.setAttribute(
      "aria-label",
      busy ? "Refreshing timeline" : "Refresh timeline",
    );
    refreshBtn.title = busy ? "Refreshing timeline" : "Refresh timeline";

    if (state.loading) {
      stripStatus.textContent = "Loading timeline…";
    } else if (state.error) {
      stripStatus.textContent = "";
    } else if (state.loaded) {
      if (!effective.length) {
        stripStatus.textContent = "No cameras selected";
      } else if (state.truncated) {
        stripStatus.textContent = `Showing latest ${state.events.length} events`;
      } else {
        const clips = state.events.length;
        stripStatus.textContent = `${clips} clip${clips === 1 ? "" : "s"}`;
      }
    } else {
      stripStatus.textContent = "";
    }
  }

  /* Custom range ---------------------------------------------------------- */

  function openCustomPanel() {
    if (state.customOpen) return;
    state.customOpen = true;
    draftCustomStart = state.customStart;
    draftCustomEnd = state.customEnd;
    customStartInput.value = draftCustomStart;
    customEndInput.value = draftCustomEnd;
    customError.hidden = true;
    customError.textContent = "";
    customPanel.hidden = false;
    try {
      customStartInput.focus({ preventScroll: true });
    } catch {
      customStartInput.focus?.();
    }
  }

  function closeCustomPanel({ restoreFocus = false } = {}) {
    if (!state.customOpen) return;
    state.customOpen = false;
    customPanel.hidden = true;
    state.customError = "";
    customError.hidden = true;
    customError.textContent = "";
    if (restoreFocus) {
      try {
        dayBtn.focus({ preventScroll: true });
      } catch {
        dayBtn.focus?.();
      }
    }
  }

  function applyCustomRange() {
    draftCustomStart = customStartInput.value;
    draftCustomEnd = customEndInput.value;
    const start = parseLocalInput(draftCustomStart);
    const end = parseLocalInput(draftCustomEnd);
    let message = "";
    if (start === null || end === null) {
      message = "Enter both a start and end date and time.";
    } else if (end < start) {
      message = "End time must follow start time.";
    } else if (end - start > MAX_RANGE_MS) {
      message = "Choose a range of 31 days or less.";
    }
    if (message) {
      state.customError = message;
      customError.textContent = message;
      customError.hidden = false;
      return;
    }
    state.customStart = draftCustomStart;
    state.customEnd = draftCustomEnd;
    state.rangeMode = "custom";
    state.customError = "";
    customError.hidden = true;
    closeCustomPanel({ restoreFocus: false });
    loadEvents();
  }

  /* Navigation actions ---------------------------------------------------- */

  function shiftRange(delta) {
    if (state.rangeMode === "custom") return;
    const today = todayKey();
    if (state.rangeMode === "day") {
      const next = shiftDayKey(state.dayKey, delta);
      if (next > today) return;
      state.dayKey = next;
    } else {
      const next = shiftDayKey(state.anchorDay, delta);
      if (next > today) return;
      state.anchorDay = next;
    }
    state.userClosed = false;
    loadEvents();
  }

  function chooseDay(key) {
    if (typeof key !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(key)) return;
    const today = todayKey();
    const safeKey = key > today ? today : key;
    state.rangeMode = "day";
    state.dayKey = safeKey;
    state.anchorDay = safeKey;
    state.userClosed = false;
    closeCustomPanel({ restoreFocus: false });
    loadEvents();
  }

  function choosePreset(mode) {
    state.rangeMode = mode;
    state.anchorDay = todayKey();
    state.userClosed = false;
    closeCustomPanel({ restoreFocus: false });
    loadEvents();
  }

  function goToday() {
    const today = todayKey();
    state.rangeMode = "day";
    state.dayKey = today;
    state.anchorDay = today;
    state.userClosed = false;
    closeCustomPanel({ restoreFocus: false });
    loadEvents();
  }

  /* Loading events -------------------------------------------------------- */

  async function loadEvents({ silent = false } = {}) {
    if (destroyed) return;
    syncCameras();
    const cameras = effectiveCameras();
    const range = computeRange();
    const queryKey = queryKeyOf(range, cameras);
    const seq = ++state.requestSeq;
    const showSkeleton = !state.loaded || !silent;

    if (!cameras.length) {
      state.loading = false;
      state.refreshing = false;
      state.loaded = true;
      state.loadedAt = Date.now();
      state.error = null;
      state.events = [];
      state.eventsKey = "";
      state.truncated = false;
      state.range = range;
      state.lastQueryKey = queryKey;
      state.selectedEventId = null;
      state.userClosed = false;
      stopPlayback({ resetTime: true });
      state.clipState = "idle";
      rebuildTimeline();
      renderUI();
      return;
    }
    if (!client || typeof client.getEvents !== "function") {
      state.loading = false;
      state.refreshing = false;
      state.loaded = true;
      state.error = "Timeline is not available.";
      stopPlayback({ resetTime: true });
      renderUI();
      return;
    }

    if (showSkeleton) {
      state.loading = true;
      state.refreshing = false;
      state.selectedEventId = null;
      stopPlayback({ resetTime: true });
    } else {
      state.refreshing = true;
      state.loading = false;
    }
    state.error = null;
    renderUI();

    const params = {
      camera_uidds: cameras.map((camera) => camera.uidd),
      start_ms: range.queryStartMs,
      end_ms: range.queryEndMs,
      limit: EVENTS_LIMIT,
    };

    try {
      const result = await client.getEvents(params);
      if (destroyed || seq !== state.requestSeq) return;
      const events = normaliseEvents(result);
      const rangeChanged = state.lastQueryKey !== queryKey;
      const previousSelectedId = state.selectedEventId;
      state.events = events;
      state.eventsKey = eventsKeyOf(events);
      state.truncated = Boolean(result && result.truncated);
      state.range = range;
      state.lastQueryKey = queryKey;
      state.loaded = true;
      state.loading = false;
      state.refreshing = false;
      state.loadedAt = Date.now();
      state.error = null;

      if (rangeChanged) {
        state.userClosed = false;
        state.spanMs = null;
        state.centerMs = null;
        if (previousSelectedId !== null || activePlayer) {
          stopPlayback({ resetTime: true });
        }
        state.selectedEventId = null;
      }

      let selected = eventById(state.selectedEventId);
      if (!selected && !state.userClosed) {
        const chosen = pickDefaultEvent(events);
        const nextId = chosen ? chosen.id : null;
        if (nextId !== previousSelectedId && (previousSelectedId !== null || activePlayer)) {
          stopPlayback({ resetTime: true });
        }
        state.selectedEventId = nextId;
        selected = chosen;
      } else if (!selected) {
        state.selectedEventId = null;
      }
      if (selected && previousSelectedId !== selected.id) {
        stopPlayback({ resetTime: true });
      }

      const spanBounds = { min: Math.min(MIN_SPAN_MS, maxSpanFor(range)), max: maxSpanFor(range) };
      if (state.spanMs === null) state.spanMs = defaultSpanFor(range);
      state.spanMs = clamp(state.spanMs, spanBounds.min, spanBounds.max);
      if (state.centerMs === null || rangeChanged) {
        const seed = selected ? selected.start_ms : range.seekMaxMs;
        state.centerMs = clamp(seed, range.startMs, range.seekMaxMs);
      } else {
        state.centerMs = clamp(state.centerMs, range.startMs, range.seekMaxMs);
      }

      if (selected && !selected.clip_url) {
        state.clipState = "unavailable";
      } else if (!state.playing && !state.loading && state.clipState !== "error") {
        state.clipState = selected ? "idle" : "idle";
      }
      if (!selected) {
        stopPlayback({ resetTime: true });
        state.clipState = "idle";
      }
      if (selected && previousSelectedId === selected.id && previousSelectedId !== null && activePlayer) {
        // Silent refresh while playing/resumed: keep the active clip untouched.
      } else if (selected && previousSelectedId !== selected.id) {
        state.clipState = selected.clip_url ? "idle" : "unavailable";
      }

      if (selected && !selected.clip_url && activePlayer) {
        stopPlayback({ resetTime: true });
        state.clipState = "unavailable";
      }
      rebuildTimeline();
      updatePlayerForSelection({
        preservePlayback: Boolean(activePlayer && selected && selected.clip_url),
      });
      renderUI();
    } catch (error) {
      if (destroyed || seq !== state.requestSeq) return;
      state.loading = false;
      state.refreshing = false;
      state.loaded = true;
      state.error = errorText(error);
      stopPlayback({ resetTime: true });
      renderUI();
    }
  }

  async function refreshClipFor(eventId) {
    if (destroyed) return null;
    if (clipRefreshPromise) {
      try {
        await clipRefreshPromise;
      } catch {
        // Ignore a previous refresh failure; try again with the current query.
      }
      if (destroyed) return null;
    }
    const cameras = effectiveCameras();
    const range = state.range || computeRange();
    const queryKey = queryKeyOf(range, cameras);
    let promise;
    promise = (async () => {
      if (!client || typeof client.getEvents !== "function" || !cameras.length) return null;
      const result = await client.getEvents({
        camera_uidds: cameras.map((camera) => camera.uidd),
        start_ms: range.queryStartMs,
        end_ms: range.queryEndMs,
        limit: EVENTS_LIMIT,
      });
      if (destroyed) return null;
      const events = normaliseEvents(result);
      if (state.range && queryKeyOf(state.range, effectiveCameras()) === queryKey) {
        const previousKey = state.eventsKey;
        state.events = events;
        state.eventsKey = eventsKeyOf(events);
        state.truncated = Boolean(result && result.truncated);
        if (previousKey === state.eventsKey) {
          syncEventButtonsMeta();
          paintTimeline();
        } else {
          rebuildTimeline();
        }
        if (state.selectedEventId !== null) {
          updatePlayerHeader();
          updatePlayerDetails();
          updateTimelineSelection();
          renderPlayerStageState();
        }
      }
      return events.find((event) => event.id === String(eventId)) || null;
    })();
    clipRefreshPromise = promise;
    try {
      return await promise;
    } finally {
      if (clipRefreshPromise === promise) clipRefreshPromise = null;
    }
  }

  /* Timeline construction and painting ------------------------------------ */

  function timelineCameras() {
    const effective = effectiveCameras();
    const lanes = effective.map((camera) => ({
      uidd: camera.uidd,
      name: camera.name || "Camera",
    }));
    const known = new Set(lanes.map((lane) => lane.uidd));
    for (const event of state.events) {
      const uidd = event.camera_uidd || "__unknown__";
      if (known.has(uidd)) continue;
      known.add(uidd);
      lanes.push({
        uidd,
        name:
          event.camera_name ||
          (uidd === "__unknown__" ? "Unknown camera" : cameraNameForUidd(uidd) || "Camera"),
      });
    }
    return lanes;
  }

  function syncEventButtonsMeta() {
    for (const [id, button] of state.eventButtons) {
      const event = eventById(id);
      if (!event) continue;
      button.dataset.unavailable = event.clip_url ? "false" : "true";
      button.setAttribute("aria-label", eventAriaLabel(event));
      updateMarkerNodes(event);
      button.title = eventTooltip(event);
      const label = button.querySelector(".vl-tl-event-label");
      if (label) label.textContent = event.title;
    }
  }

  function rebuildTimeline() {
    const cameras = timelineCameras();
    state.timelineCameras = cameras;
    const laneCount = cameras.length;
    root.style.setProperty("--pb-lanes", String(Math.max(1, laneCount)));
    tlCard.style.setProperty("--pb-lanes", String(Math.max(1, laneCount)));
    tlLabels.style.setProperty("--pb-lanes", String(Math.max(1, laneCount)));
    tlTrack.style.setProperty("--pb-lanes", String(Math.max(1, laneCount)));

    const labelNodes = cameras.map((camera) => {
      const span = make("span", "", camera.name || "Camera");
      span.title = camera.name || "Camera";
      return span;
    });
    tlLabels.replaceChildren(...labelNodes);

    state.eventButtons = new Map();
    const laneNodes = cameras.map((camera, index) => {
      const lane = make("div", "vl-tl-lane");
      lane.dataset.camera = camera.uidd;
      lane.style.setProperty("--lane", String(index));
      const name = make("span", "vl-tl-lane-name", camera.name || "Camera");
      name.title = camera.name || "Camera";
      lane.appendChild(name);
      const laneEvents = state.events
        .filter((event) => (event.camera_uidd || "__unknown__") === camera.uidd)
        .sort(
          (left, right) =>
            left.start_ms - right.start_ms ||
            (left.end_ms || left.start_ms) - (right.end_ms || right.start_ms) ||
            left.id.localeCompare(right.id),
        );
      for (const event of laneEvents) {
        const button = make("button", "vl-tl-event");
        button.type = "button";
        button.dataset.eventId = event.id;
        // A label does not prove the object was present for the whole clip.
        button.dataset.kind = "motion";
        button.dataset.unavailable = event.clip_url ? "false" : "true";
        button.dataset.selected = "false";
        button.setAttribute("aria-pressed", "false");
        button.setAttribute("aria-label", eventAriaLabel(event));
        button.title = eventTooltip(event);
        const bar = make("span", "vl-tl-event-bar");
        const inner = make("span", "vl-tl-event-inner");
        inner.appendChild(icon(kindIconName(event.kind), 14));
        inner.appendChild(make("span", "vl-tl-event-label", event.title));
        bar.appendChild(inner);
        button.appendChild(bar);
        button.addEventListener("pointerdown", (pointerEvent) => {
          pointerEvent.stopPropagation();
        });
        button.addEventListener("click", (clickEvent) => {
          clickEvent.stopPropagation();
          selectEvent(event.id, { play: true });
        });
        state.eventButtons.set(event.id, button);
        lane.appendChild(button);
        updateMarkerNodes(event);
      }
      return lane;
    });
    tlLanes.replaceChildren(...laneNodes);
    rebuildLegend();
    updateTimelineSelection();
    updateTimelineStatus();
    state.hover = null;
    tlHover.hidden = true;
    measureTimeline();
  }

  function updateMarkerNodes(event) {
    const button=state.eventButtons.get(event.id);
    const lane=button?.parentElement;
    if (!lane) return;
    for (const marker of [...lane.querySelectorAll(".vl-tl-smart-marker")]) {
      if (marker.dataset.eventId === event.id) marker.remove();
    }
    if (!event.clip_url) return;
    for (const marker of markersFor(event)) {
      const node=make("button","vl-tl-smart-marker");
      node.type="button";
      node.dataset.eventId=event.id;
      node.dataset.kind=marker.label;
      node.dataset.startMs=String(marker.start_ms);
      node.dataset.endMs=String(marker.end_ms);
      node.setAttribute("aria-label",`${kindLabel(marker.label)} at ${formatTime(marker.start_ms,{seconds:true})}`);
      node.title=node.getAttribute("aria-label");
      node.addEventListener("pointerdown",e=>e.stopPropagation());
      node.addEventListener("click",e=>{
        e.stopPropagation();
        const at=marker.start_ms;
        const previous=selectedEvent();
        if (previous?.id !== event.id) selectEvent(event.id);
        state.centerMs=clampCenter(at);
        state.displayCenterMs=state.centerMs;
        const offset=(at-event.start_ms)/1000;
        if (activePlayer) seekTo(offset);
        else {state.currentTime=offset;void startPlayback({autoplay:true});}
        updateTransportValues();
        paintTimeline();
      });
      lane.appendChild(node);
    }
  }

  function rebuildLegend() {
    const present = [];
    const seen = new Set();
    for (const event of state.events) {
      const kinds=["motion",...markersFor(event).map(marker=>marker.label)];
      for (const kind of kinds) {
        if (seen.has(kind)) continue;
        seen.add(kind);
        present.push(kind);
      }
    }
    const ordered = [
      ...KIND_ORDER.filter((kind) => present.includes(kind)),
      ...present.filter((kind) => !KIND_ORDER.includes(kind)).sort(),
    ];
    if (!ordered.length) {
      tlLegend.replaceChildren();
      tlLegend.hidden = true;
      tlKey.hidden = true;
      return;
    }
    tlKey.hidden = false;
    tlLegend.hidden = !state.legendOpen;
    const items = ordered.map((kind) => {
      const item = make("span", "vl-tl-legend-item");
      const dot = make("i", "vl-tl-legend-dot");
      dot.dataset.kind = kind;
      dot.setAttribute("aria-hidden", "true");
      item.append(dot, make("span", "", kindLabel(kind)));
      return item;
    });
    tlLegend.replaceChildren(...items);
  }

  function updateTimelineStatus() {
    const count = state.events.length;
    if (state.truncated) {
      tlBarStart.textContent = `Showing latest ${count} event${count === 1 ? "" : "s"}`;
    } else if (count === 0) {
      tlBarStart.textContent = "";
    } else {
      tlBarStart.textContent = `${count} clip${count === 1 ? "" : "s"}`;
    }
  }

  function updateTimelineSelection() {
    for (const [id, button] of state.eventButtons) {
      const selected = state.selectedEventId !== null && id === state.selectedEventId;
      button.dataset.selected = selected ? "true" : "false";
      button.setAttribute("aria-pressed", selected ? "true" : "false");
    }
  }

  function measureTimeline() {
    if (destroyed) return;
    if (readyEl.hidden) return;
    const width = tlTrack.clientWidth;
    if (width && width !== state.timelineWidth) {
      state.timelineWidth = width;
    }
    paintTimeline();
  }

  function tickLabelFor(ms, { multiDay, major, previousDayKey }) {
    const date = new Date(ms);
    const timeText = formatTime(ms, { seconds: date.getSeconds() !== 0 });
    if (!multiDay) return { text: timeText, dayKey: localDayKey(ms) };
    if (major >= DAY_MS - 1000) {
      return { text: formatDayDate(ms, { weekday: true }), dayKey: localDayKey(ms) };
    }
    const dayKey = localDayKey(ms);
    if (previousDayKey === null || previousDayKey !== dayKey) {
      const day = formatDayDate(ms, { weekday: true });
      return { text: `${day} ${timeText}`, dayKey };
    }
    return { text: timeText, dayKey };
  }

  function paintTimeline() {
    if (destroyed || !state.range) return;
    const width = state.timelineWidth || tlTrack.clientWidth || 0;
    const range = state.range;
    const maxSpan = maxSpanFor(range);
    const minSpan = Math.min(MIN_SPAN_MS, maxSpan);
    if (state.spanMs === null) state.spanMs = defaultSpanFor(range);
    state.spanMs = clamp(state.spanMs, minSpan, maxSpan);
    const seekMax = Math.max(range.startMs, Math.min(range.endMs, range.seekMaxMs));
    if (state.centerMs === null) state.centerMs = seekMax;
    const [minCenter, maxCenter] = centerBounds();
    const preferredCenter = state.centerMs ?? seekMax;
    const center = clamp(preferredCenter, minCenter, maxCenter);
    state.displayCenterMs = center;

    const span = state.spanMs;
    const windowStart = center - span / 2;
    const pxPerMs = width > 0 ? width / span : 0;
    const toX = (ms) => (ms - windowStart) * pxPerMs;

    // Shade time outside the selected range and any future time.
    const leftWidth = width > 0 ? clamp(toX(range.startMs), 0, width) : 0;
    tlOutsideLeft.style.left = "0px";
    tlOutsideLeft.style.width = `${leftWidth}px`;
    const rightStart = width > 0 ? clamp(toX(seekMax), 0, width) : width;
    tlOutsideRight.style.left = `${rightStart}px`;
    tlOutsideRight.style.right = "0px";

    // Ruler ticks.
    if (width > 0 && pxPerMs > 0) {
      const threshold = span > DAY_MS * 0.95 ? 100 : 76;
      const major =
        TICK_STEPS.find((step) => step * pxPerMs >= threshold) ??
        TICK_STEPS[TICK_STEPS.length - 1];
      const minor =
        [...TICK_STEPS]
          .reverse()
          .find(
            (step) => step < major && major % step === 0 && step * pxPerMs >= 9,
          ) ?? major;
      const ticks = [];
      const alignedToRange = range.mode !== "custom";
      const startTick = alignedToRange
        ? range.startMs
        : Math.ceil(range.startMs / minor) * minor;
      for (let ms = startTick; ms <= range.endMs && ticks.length < 400; ms += minor) {
        const x = toX(ms);
        if (x < 0 || x > width) continue;
        const isMajor = alignedToRange
          ? (ms - range.startMs) % major === 0
          : ms % major === 0;
        ticks.push({ ms, x, major: isMajor });
      }
      const multiDay = span > DAY_MS * 0.95;
      let previousDayKey = null;
      const tickNodes = ticks.map((tick) => {
        const spanNode = make("span", tick.major ? "is-major" : "");
        spanNode.style.transform = `translateX(${tick.x}px)`;
        if (tick.x < 22) spanNode.classList.add("is-edge");
        if (tick.major) {
          const labelInfo = tickLabelFor(tick.ms, {
            multiDay,
            major,
            previousDayKey,
          });
          previousDayKey = labelInfo.dayKey;
          const b = make("b", "", labelInfo.text);
          spanNode.appendChild(b);
          if (tick.x > width - 24) spanNode.classList.add("is-end");
        }
        return spanNode;
      });
      tlRuler.replaceChildren(...tickNodes);
    } else {
      tlRuler.replaceChildren();
    }

    // Event blocks, positioned from their real start/end values.
    const touchLayout =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      (window.matchMedia("(pointer: coarse)").matches ||
        window.matchMedia("(max-width: 720px)").matches);
    for (const [id, button] of state.eventButtons) {
      const event = eventById(id);
      if (!event) {
        button.hidden = true;
        continue;
      }
      const startX = toX(event.start_ms);
      const endX =
        event.end_ms !== null && event.end_ms > event.start_ms
          ? toX(event.end_ms)
          : startX;
      const rawWidth = Math.max(0, endX - startX);
      const minWidth = event.end_ms !== null && event.end_ms > event.start_ms ? 4 : 8;
      const visualWidth = Math.max(minWidth, rawWidth);
      const bar = button.querySelector(".vl-tl-event-bar");
      if (touchLayout) {
        // Keep a 44px touch target while drawing the true duration as a bar.
        const hitWidth = Math.max(44, visualWidth);
        const hitLeft = startX + rawWidth / 2 - hitWidth / 2;
        button.style.left = `${hitLeft}px`;
        button.style.width = `${hitWidth}px`;
        button.style.height = "44px";
        if (bar) {
          bar.style.left = `${(hitWidth - visualWidth) / 2}px`;
          bar.style.width = `${visualWidth}px`;
        }
        button.hidden = hitLeft + hitWidth < -4 || hitLeft > width + 4;
      } else {
        button.style.left = `${startX}px`;
        button.style.width = `${visualWidth}px`;
        button.style.height = "";
        if (bar) {
          bar.style.left = "0px";
          bar.style.width = "100%";
        }
        button.hidden = startX + visualWidth < -4 || startX > width + 4;
      }
    }

    for (const node of tlLanes.querySelectorAll(".vl-tl-smart-marker")) {
      const left=toX(Number(node.dataset.startMs));
      const length=Math.max(3,toX(Number(node.dataset.endMs))-left);
      node.style.left=`${left}px`;
      node.style.width=`${length}px`;
      node.hidden=left+length<0||left>width;
    }

    // Clock and range control.
    const multiDayRange =
      range.mode !== "day" && range.endMs - range.startMs > DAY_MS;
    const centerLabel = multiDayRange
      ? `${shortDate(center)} ${formatTime(center, { seconds: true })}`
      : formatTime(center, { seconds: true });
    tlClockTime.textContent = centerLabel;
    tlClockTime.setAttribute("datetime", new Date(center).toISOString());
    const recorded = state.events.some((event) => {
      const end = event.end_ms !== null ? event.end_ms : event.start_ms;
      return event.start_ms <= center && end >= center;
    });
    const showGap = !recorded && !state.loading && state.events.length > 0;
    tlClockNote.hidden = !showGap;
    tlClockNote.textContent = showGap ? "No recording" : "";
    const label = spanLabel(span);
    tlRangeBtn.textContent = label;
    tlRangeBtn.setAttribute("aria-label", `Timeline range: ${label}`);
    tlRangeBtn.title = "Timeline range";

    if (state.hover !== null && width > 0) {
      const hoverX = toX(state.hover);
      if (hoverX >= 0 && hoverX <= width) {
        tlHover.hidden = false;
        tlHover.style.transform = `translateX(${hoverX}px)`;
        tlHover.classList.toggle("is-end", hoverX > width - 92);
        tlHoverLabel.textContent = formatTime(state.hover, { seconds: true });
      } else {
        tlHover.hidden = true;
      }
    } else {
      tlHover.hidden = true;
    }
    renderStageWall();
  }

  function schedulePaint() {
    if (paintRaf) return;
    paintRaf = requestAnimationFrame(() => {
      paintRaf = 0;
      paintTimeline();
    });
  }

  function setSpan(nextSpan) {
    if (!state.range) return;
    const maxSpan = maxSpanFor(state.range);
    const minSpan = Math.min(MIN_SPAN_MS, maxSpan);
    state.spanMs = clamp(nextSpan, minSpan, maxSpan);
    paintTimeline();
  }

  function cycleZoom() {
    if (!state.range) return;
    const current = state.spanMs || defaultSpanFor(state.range);
    setSpan(nextTimelineSpan(current, state.range));
  }

  function currentSeekMax() {
    if (!state.range) return Date.now();
    return Math.max(
      state.range.startMs,
      Math.min(state.range.endMs, state.range.seekMaxMs),
    );
  }

  function centerBounds() {
    const range = state.range;
    if (!range) return [0, 0];
    // The playhead may be anywhere in the real range. Outside-window portions
    // are shaded, not used to push the requested timestamp away from the edge.
    return [range.startMs, currentSeekMax()];
  }

  function clampCenter(value) {
    const [min, max] = centerBounds();
    return clamp(value, min, max);
  }

  function timeAtClientX(clientX) {
    if (!state.range) return state.centerMs || Date.now();
    const rect = tlTrack.getBoundingClientRect();
    if (!rect.width) return state.displayCenterMs || state.centerMs || state.range.seekMaxMs;
    const windowStart =
      (state.displayCenterMs ?? state.centerMs ?? 0) - (state.spanMs || 0) / 2;
    const ms = windowStart + ((clientX - rect.left) / rect.width) * (state.spanMs || 1);
    return clampCenter(ms);
  }

  /* Timeline pointer, wheel and keyboard interaction ---------------------- */

  tlTrack.addEventListener("pointerdown", (event) => {
    if (!state.range) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (event.target && typeof event.target.closest === "function") {
      if (event.target.closest(".vl-tl-event")) return;
    }
    const width = tlTrack.clientWidth || state.timelineWidth || 1;
    drag = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startCenter: state.displayCenterMs ?? state.centerMs ?? currentSeekMax(),
      moved: false,
      width,
      pointerType: event.pointerType,
    };
    tlTrack.classList.add("is-dragging");
    state.scrubbing = true;
    stopCompanions();
    state.hover = null;
    tlHover.hidden = true;
    try {
      tlTrack.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture is best-effort.
    }
    try {
      tlTrack.focus({ preventScroll: true });
    } catch {
      tlTrack.focus?.();
    }
  });

  tlTrack.addEventListener("pointermove", (event) => {
    if (drag && event.pointerId === drag.pointerId) {
      const dx = event.clientX - drag.startX;
      if (Math.abs(dx) > 4) drag.moved = true;
      if (drag.moved && state.range) {
        const nextCenter = clampCenter(
          drag.startCenter - (dx / drag.width) * (state.spanMs || 1),
        );
        state.centerMs = nextCenter;
        schedulePaint();
      }
      return;
    }
    if (event.pointerType === "mouse" && !event.buttons && state.range) {
      updateHoverAt(timeAtClientX(event.clientX));
    }
  });

  function updateHoverAt(ms) {
    state.hover = ms;
    if (!state.range || !state.spanMs) {
      tlHover.hidden = true;
      return;
    }
    const width = state.timelineWidth || tlTrack.clientWidth || 0;
    if (!width) {
      tlHover.hidden = true;
      return;
    }
    const windowStart =
      (state.displayCenterMs ?? state.centerMs ?? 0) - state.spanMs / 2;
    const x = ((ms - windowStart) / state.spanMs) * width;
    if (x < 0 || x > width) {
      tlHover.hidden = true;
      return;
    }
    tlHover.hidden = false;
    tlHover.style.transform = `translateX(${x}px)`;
    tlHover.classList.toggle("is-end", x > width - 92);
    tlHoverLabel.textContent = formatTime(ms, { seconds: true });
  }

  // A scrub changes the requested clip, never leaves an unrelated old
  // recording playing under the new time. No fetch until explicit playback.
  function commitTimelineSeek() {
    const at = state.displayCenterMs ?? state.centerMs;
    const previous = selectedEvent();
    const candidate = (previous && eventAtTimeForCamera(previous.camera_uidd, at)) ||
      effectiveCameras().map((camera) => eventAtTimeForCamera(camera.uidd, at)).find(Boolean);
    if (!candidate) {
      state.userClosed = true;
      state.selectedEventId = null;
      stopPlayback({ resetTime: true });
      updatePlayerForSelection();
      return;
    }
    if (candidate.id !== previous?.id) selectEvent(candidate.id);
    const offset = Math.max(0, (at - candidate.start_ms) / 1000);
    if (activePlayer) seekTo(offset);
    else state.currentTime = offset;
    updateTransportValues();
    syncCompanions();
  }

  function finishDrag(event, cancelled) {
    if (!drag) return;
    if (event && event.pointerId !== undefined && event.pointerId !== drag.pointerId) return;
    const info = drag;
    drag = null;
    state.scrubbing = false;
    tlTrack.classList.remove("is-dragging");
    try {
      tlTrack.releasePointerCapture?.(info.pointerId);
    } catch {
      // Ignore pointer capture release errors.
    }
    if (cancelled) {
      if (state.range) {
        state.centerMs = clampCenter(info.startCenter);
      }
      paintTimeline();
      return;
    }
    if (!info.moved && event && state.range) {
      state.centerMs = timeAtClientX(event.clientX);
    } else if (state.range) {
      state.centerMs = clampCenter(state.centerMs ?? info.startCenter);
    }
    paintTimeline();
    commitTimelineSeek();
  }

  tlTrack.addEventListener("pointerup", (event) => finishDrag(event, false));
  tlTrack.addEventListener("pointercancel", (event) => finishDrag(event, true));
  tlTrack.addEventListener("lostpointercapture", (event) => {
    if (drag) finishDrag(event, false);
  });
  tlTrack.addEventListener("pointerleave", () => {
    if (drag) return;
    state.hover = null;
    tlHover.hidden = true;
  });

  tlTrack.addEventListener(
    "wheel",
    (event) => {
      if (!state.range) return;
      const width = tlTrack.clientWidth || state.timelineWidth;
      if (!width) return;
      if (Math.abs(event.deltaX) > Math.abs(event.deltaY) && !event.ctrlKey) {
        event.preventDefault();
        const next = clampCenter(
          (state.displayCenterMs ?? state.centerMs ?? currentSeekMax()) +
            (event.deltaX / width) * (state.spanMs || 1),
        );
        state.centerMs = next;
        paintTimeline();
        commitTimelineSeek();
        return;
      }
      event.preventDefault();
      const factor = Math.exp(event.deltaY * (event.ctrlKey ? 0.01 : 0.002));
      setSpan((state.spanMs || 1) * factor);
    },
    { passive: false },
  );

  tlTrack.addEventListener("keydown", (event) => {
    if (event.target !== tlTrack || !state.range) return;
    const range = state.range;
    const seekMax = currentSeekMax();
    const startCenter = state.displayCenterMs ?? state.centerMs ?? seekMax;
    const step = 10 * 1000 * (event.shiftKey ? 6 : 1);
    let handled = true;
    if (event.key === "ArrowLeft") {
      state.centerMs = clampCenter(startCenter - step);
    } else if (event.key === "ArrowRight") {
      state.centerMs = clampCenter(startCenter + step);
    } else if (event.key === "PageUp") {
      state.centerMs = clampCenter(startCenter - 10 * MINUTE_MS);
    } else if (event.key === "PageDown") {
      state.centerMs = clampCenter(startCenter + 10 * MINUTE_MS);
    } else if (event.key === "Home") {
      const earliest = state.events.length
        ? Math.min(...state.events.map((item) => item.start_ms))
        : range.startMs;
      state.centerMs = clampCenter(earliest);
    } else if (event.key === "End") {
      const latest = state.events.length
        ? Math.max(...state.events.map((item) => item.start_ms))
        : seekMax;
      state.centerMs = clampCenter(latest);
    } else if (event.key === "+" || event.key === "=") {
      const levels = zoomLevelsFor(range);
      const next = [...levels].reverse().find((value) => value < (state.spanMs || 1) * 0.95);
      setSpan(next !== undefined ? next : levels[0]);
    } else if (event.key === "-" || event.key === "_") {
      const levels = zoomLevelsFor(range);
      const next = levels.find((value) => value > (state.spanMs || 1) * 1.05);
      setSpan(next !== undefined ? next : levels[levels.length - 1]);
    } else {
      handled = false;
    }
    if (handled) {
      event.preventDefault();
      paintTimeline();
      if (!["+", "=", "-", "_"].includes(event.key)) commitTimelineSeek();
    }
  });

  /* Player state and controls --------------------------------------------- */

  function hasValidClip(event) {
    return Boolean(event && event.clip_url);
  }

  function clipNeedsRefresh(event) {
    if (!event || !event.clip_url) return false;
    if (!event.clip_expires_at) return false;
    return event.clip_expires_at <= Math.floor(Date.now() / 1000) + CLIP_EXPIRY_MARGIN_S;
  }

  function eventDurationSeconds(event) {
    if (!event || event.duration_ms === null || !Number.isFinite(event.duration_ms)) {
      return 0;
    }
    return Math.max(0, event.duration_ms / 1000);
  }

  function effectiveDuration() {
    if (activePlayer) {
      const mediaDuration = Number(video.duration);
      if (Number.isFinite(mediaDuration) && mediaDuration > 0) return mediaDuration;
    }
    return eventDurationSeconds(selectedEvent());
  }

  function updatePlayerHeader() {
    const event = selectedEvent();
    playerTitle.replaceChildren();
    if (!event) {
      const kind = make("span", "vl-kind");
      kind.dataset.kind = "event";
      kind.appendChild(icon("tag", 17));
      playerTitle.append(kind, make("span", "vl-player-title-text", "No clip selected"));
      playerStamp.textContent = "Choose an event on the timeline";
      playerStamp.title = "";
      liveBtn.hidden = true;
      closeBtn.hidden = true;
      video.setAttribute("aria-label", "Event clip");
      return;
    }
    const kinds = [];
    for (const label of event.labels) {
      const key = String(label).toLowerCase();
      if (KNOWN_KINDS.includes(key) && !kinds.includes(key)) kinds.push(key);
    }
    if (!kinds.length) kinds.push(event.kind);
    for (const kind of kinds.slice(0, 3)) {
      const wrap = make("span", "vl-kind");
      wrap.dataset.kind = kind;
      wrap.appendChild(icon(kindIconName(kind), 17));
      playerTitle.appendChild(wrap);
    }
    playerTitle.appendChild(make("span", "vl-player-title-text", event.title));
    const stampText = `${cameraNameForEvent(event)} · ${formatDayDate(event.start_ms)}, ${formatTime(event.start_ms, { seconds: true })}`;
    playerStamp.textContent = stampText;
    playerStamp.title = stampText;
    liveBtn.hidden = !(
      typeof context.openCamera === "function" && event.camera_uidd
    );
    closeBtn.hidden = false;
    video.setAttribute(
      "aria-label",
      `Recording for ${cameraNameForEvent(event)}, ${event.title}, ${formatDayDate(event.start_ms)} at ${formatTime(event.start_ms, { seconds: true })}`,
    );
  }

  function updatePlayerDetails() {
    const event = selectedEvent();
    detailsEl.replaceChildren();
    if (!event) {
      detailsEl.hidden = true;
      return;
    }
    detailsEl.hidden = false;
    const tags = make("div", "vl-player-tags");
    const labels = event.labels.length ? event.labels : ["event"];
    for (const label of labels) {
      tags.appendChild(make("span", "vl-player-tag", labelDisplay(label) || "Event"));
    }
    const timePart =
      event.end_ms !== null && event.end_ms > event.start_ms
        ? `${formatTime(event.start_ms, { seconds: true })}–${formatTime(event.end_ms, { seconds: true })}${event.duration_ms !== null ? ` · ${durationLabel(event.duration_ms)}` : ""}`
        : `${formatTime(event.start_ms, { seconds: true })}${event.duration_ms !== null ? ` · ${durationLabel(event.duration_ms)}` : ""}`;
    const times = make(
      "span",
      "vl-player-times",
      `${formatDayDate(event.start_ms)} · ${timePart}`,
    );
    detailsEl.append(tags, times);
    const recordingUrl = safeExternalUrl(event.recording_url);
    if (recordingUrl) {
      const link = make("a", "vl-player-link");
      link.href = recordingUrl;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.appendChild(icon("external", 14));
      link.appendChild(make("span", "", "Open recording in Videoloft"));
      detailsEl.appendChild(link);
    }
  }

  function setClipError(title, detail) {
    stopMpegts();
    stopClockLoop();
    state.playing = false;
    state.clipState = "error";
    state.clipErrorTitle = title || "Playback unavailable";
    state.clipError = detail || "This clip could not be played.";
    state.clipNotice = "";
    renderPlayerStageState();
    updateTransportButtons();
    updateTransportValues();
  }

  function applyVideoPoster(event) {
    const poster = event && event.thumbnail_url ? event.thumbnail_url : "";
    if (poster) {
      if (video.getAttribute("poster") !== poster) video.setAttribute("poster", poster);
    } else if (video.hasAttribute("poster")) {
      video.removeAttribute("poster");
    }
  }

  function latestEventForCamera(uidd) {
    let best = null;
    for (const event of state.events) {
      if ((event.camera_uidd || "__unknown__") !== uidd) continue;
      if (!best || event.start_ms > best.start_ms) best = event;
    }
    return best;
  }

  function eventAtTimeForCamera(uidd, atMs) {
    let best = null;
    for (const event of state.events) {
      if ((event.camera_uidd || "__unknown__") !== uidd) continue;
      const end = event.end_ms !== null ? event.end_ms : event.start_ms;
      if (event.start_ms <= atMs && end >= atMs) {
        if (!best || event.start_ms > best.start_ms) best = event;
      }
    }
    return best;
  }

  function setTimelineFocus(single) {
    root.dataset.timelineLayout = single ? "single" : "wall";
    layoutBtn.setAttribute("aria-pressed", String(single));
    layoutBtn.setAttribute("aria-label", single ? "Show camera wall" : "Show selected camera");
    layoutBtn.title = layoutBtn.getAttribute("aria-label");
    syncCompanions();
  }

  function focusTimelineCamera(event) {
    const previous = selectedEvent();
    if (previous?.id === event.id) {
      if (effectiveCameras().length > 1) setTimelineFocus(root.dataset.timelineLayout !== "single");
      else togglePlay();
      return;
    }
    const wasPlaying=state.playing;
    const at=state.displayCenterMs ?? state.centerMs ?? event.start_ms;
    selectEvent(event.id);
    state.currentTime=Math.max(0,(at-event.start_ms)/1000);
    state.displayCenterMs=state.centerMs=clampCenter(at);
    setTimelineFocus(true);
    if (wasPlaying && event.clip_url) void startPlayback({autoplay:true});
    paintTimeline();
  }

  function renderStageWall(force = false) {
    if (!stageGrid) return;
    const cameras = effectiveCameras();
    const selected = selectedEvent();
    const center = state.displayCenterMs ?? state.centerMs ?? state.range?.seekMaxMs ?? Date.now();
    const plan = cameras.map((camera) => {
      const selectedHere = selected && selected.camera_uidd === camera.uidd &&
        (!state.scrubbing || (selected.start_ms <= center && center <= (selected.end_ms ?? selected.start_ms)))
        ? selected : null;
      const atTime = eventAtTimeForCamera(camera.uidd, center);
      const latest = latestEventForCamera(camera.uidd);
      return { camera, selectedHere, atTime, latest };
    });
    const key = plan
      .map((item) => `${item.camera.uidd}:${item.selectedHere?.id || ""}:${item.atTime?.id || ""}:${item.latest?.id || ""}`)
      .join("|") + `#${selected?.id || ""}`;
    if (!force && key === stageWallKey) return;
    stageWallKey = key;
    if (!cameras.length) {
      stageGrid.replaceChildren();
      stageGrid.appendChild(stage);
      return;
    }
    stageGrid.dataset.count = String(cameras.length);
    const tiles = [];
    let placedStage = false;
    for (const item of plan) {
      const { camera, selectedHere, atTime, latest } = item;
      const tileKey = selectedHere ? `selected:${selectedHere.id}` : `preview:${atTime?.id || ""}:${latest?.id || ""}`;
      const previousTile = wallTiles.get(camera.uidd);
      if (previousTile?.key === tileKey) {
        if (selectedHere) { placedStage = true; }
        tiles.push(previousTile.node);
        continue;
      }
      const tile = make("div", "vl-sync-tile");
      wallTiles.set(camera.uidd, { key: tileKey, node: tile });
      tile.dataset.uidd = camera.uidd;
      tile.dataset.state = selectedHere ? "selected" : atTime ? "clip" : "empty";
      const shownEvent = selectedHere || atTime || latest;
      const posterUrl =
        shownEvent && typeof shownEvent.thumbnail_url === "string" && shownEvent.thumbnail_url
          ? shownEvent.thumbnail_url
          : null;
      if (posterUrl) {
        const poster = document.createElement("img");
        poster.className = "vl-sync-poster";
        poster.alt = "";
        poster.decoding = "async";
        poster.src = posterUrl;
        tile.appendChild(poster);
      } else {
        const fallback = make("span", "vl-sync-empty");
        fallback.append(icon("camera", 26));
        tile.appendChild(fallback);
      }
      const nameEl = make("span", "vl-sync-name", camera.name || "Camera");
      tile.appendChild(nameEl);
      if (selectedHere) {
        tile.classList.add("is-selected");
        tile.appendChild(stage);
        placedStage = true;
        tiles.push(tile);
        continue;
      }
      const overlay = make("div", "vl-sync-overlay");
      if (atTime) {
        tile.dataset.eventId = atTime.id;
        const modeBadge = make("span", "vl-sync-badge vl-sync-mode", "Preview");
        overlay.appendChild(modeBadge);
        const kindBadge = make("span", "vl-sync-badge");
        kindBadge.append(icon(kindIconName(atTime.kind), 14), make("span", "", eventLabelsText(atTime)));
        overlay.appendChild(kindBadge);
        const timeBadge = make("span", "vl-sync-badge vl-sync-badge--time", formatTime(atTime.start_ms, { seconds: true }));
        overlay.appendChild(timeBadge);
        tile.classList.add("is-clickable");
        tile.setAttribute("role", "button");
        tile.tabIndex = 0;
        const activate = () => {
          focusTimelineCamera(atTime);
        };
        tile.addEventListener("click", activate);
        tile.addEventListener("keydown", (event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            activate();
          }
        });
      } else {
        tile.classList.add("is-empty-at-time");
        const status = make("div", "vl-sync-status");
        status.appendChild(make("span", "vl-sync-badge", "No recording"));
        if (latest) {
          status.appendChild(make("span", "vl-sync-badge", `Last clip ${formatTime(latest.start_ms)}`));
          const jump = setTestId(make("button", "vl-sync-jump", "Jump to last clip"), "timeline-jump-last");
          jump.type = "button";
          jump.addEventListener("click", (event) => {
            event.stopPropagation();
            jumpToEvent(latest);
          });
          overlay.appendChild(status);
          overlay.appendChild(jump);
        } else {
          status.appendChild(make("span", "vl-sync-badge", "No clips in this range"));
          overlay.appendChild(status);
        }
      }
      tile.appendChild(overlay);
      tiles.push(tile);
    }
    // Move only tiles whose order or content actually changed. In particular,
    // keep the primary video mounted while a neighbouring clip changes.
    const keep = new Set(tiles);
    for (const child of [...stageGrid.children]) if (!keep.has(child)) child.remove();
    tiles.forEach((tile, index) => {
      if (stageGrid.children[index] !== tile) stageGrid.insertBefore(tile, stageGrid.children[index] || null);
    });
    for (const [uidd, value] of wallTiles) if (!keep.has(value.node)) wallTiles.delete(uidd);
    if (!placedStage) {
      // Keep the shared player mounted even when nothing is selected.
      const first = tiles[0];
      if (first) first.appendChild(stage);
      stage.hidden = true;
    } else {
      stage.hidden = false;
    }
  }


  // All footage comes from the verified, scoped event clip proxy. The primary
  // clip provides the clock; only overlapping recorded clips can participate.
  // Bound the additional decoders (four total) and mute companions.
  function stopCompanion(uidd) {
    const companion = companionPlayers.get(uidd);
    if (!companion) return;
    companionPlayers.delete(uidd);
    for (const action of ["pause", "unload", "detachMediaElement", "destroy"]) {
      try { companion.player?.[action]?.(); } catch {}
    }
    companion.video.remove();
    const mode = companion.tile.querySelector(".vl-sync-mode");
    if (mode) {
      mode.textContent = "Preview";
      mode.hidden = false;
    }
  }

  function stopCompanions() {
    for (const uidd of [...companionPlayers.keys()]) stopCompanion(uidd);
    companionFailures.clear();
  }

  function companionSeek(companion, at) {
    const elapsed = Math.max(0, (at - companion.event.start_ms) / 1000);
    if (companion.video.readyState >= 1 && Math.abs(companion.video.currentTime - elapsed) > 0.75) {
      try { companion.video.currentTime = elapsed; } catch {}
    }
    try { companion.video.playbackRate = state.rate; } catch {}
  }

  async function beginCompanion(camera, event, tile, at) {
    const element = make("video", "vl-sync-companion");
    element.muted = true;
    element.playsInline = true;
    element.preload = "metadata";
    if (event.thumbnail_url) element.poster = event.thumbnail_url;
    element.setAttribute("aria-label", `${camera.name || "Camera"} recording`);
    tile.insertBefore(element, tile.querySelector(".vl-sync-overlay"));
    const item = { event, tile, video: element, player: null };
    const initialMode = tile.querySelector(".vl-sync-mode");
    if (initialMode) {
      initialMode.textContent = "Connecting";
      initialMode.hidden = false;
    }
    companionPlayers.set(camera.uidd, item);
    const stillCurrent = () => !destroyed && active && state.playing &&
      !document.hidden && companionPlayers.get(camera.uidd) === item;
    const fail = () => {
      if (companionPlayers.get(camera.uidd) !== item) return;
      companionFailures.add(event.id);
      stopCompanion(camera.uidd);
    };
    element.addEventListener("loadedmetadata", () => {
      if (stillCurrent()) companionSeek(item, (selectedEvent()?.start_ms || at) + (state.currentTime || 0) * 1000);
    });
    element.addEventListener("playing", () => {
      if (!stillCurrent()) return;
      element.dataset.playing = "true";
      const mode = tile.querySelector(".vl-sync-mode");
      if (mode) {
        mode.hidden = true;
        mode.textContent = "";
      }
    });
    element.addEventListener("waiting", () => {
      if (!stillCurrent()) return;
      // Keep the last decoded frame visible during transient buffering.
      const mode = tile.querySelector(".vl-sync-mode");
      if (mode) {
        mode.textContent = "Connecting";
        mode.hidden = false;
      }
    });
    element.addEventListener("error", fail);
    element.addEventListener("ended", fail);
    try {
      const lib = await loadRecordingDecoder(event.clip_url, root);
      if (!stillCurrent()) return;
      if (!lib?.createPlayer || (lib.isSupported && !lib.isSupported())) { fail(); return; }
      const player = createRecordingPlayer(lib, event.clip_url);
      item.player = player;
      if (lib.Events?.ERROR) player.on?.(lib.Events.ERROR, fail);
      player.attachMediaElement?.(element);
      companionSeek(item, at);
      player.load?.();
      if (!stillCurrent()) return;
      await (typeof player.play === "function" ? player.play() : element.play());
    } catch { fail(); }
  }

  function syncCompanions() {
    if (!active || !state.playing || state.scrubbing || document.hidden ||
        root.dataset.timelineLayout === "single") {
      if (companionPlayers.size) stopCompanions();
      return;
    }
    const primary = selectedEvent();
    if (!primary) return;
    const at = primary.start_ms + state.currentTime * 1000;
    const desired = new Map();
    for (const camera of effectiveCameras()) {
      if (camera.uidd === primary.camera_uidd || desired.size >= 3) continue;
      const event = eventAtTimeForCamera(camera.uidd, at);
      const tile = wallTiles.get(camera.uidd)?.node;
      if (!event?.clip_url || clipNeedsRefresh(event) || companionFailures.has(event.id) ||
          !tile?.isConnected || tile.dataset.eventId !== event.id) continue;
      const rect = tile.getBoundingClientRect();
      const gridRect = stageGrid.getBoundingClientRect();
      if (rect.bottom <= gridRect.top || rect.top >= gridRect.bottom) continue;
      desired.set(camera.uidd, { camera, event, tile });
    }
    for (const [uidd, item] of companionPlayers) {
      const target = desired.get(uidd);
      if (!target || item.event.id !== target.event.id || item.tile !== target.tile) stopCompanion(uidd);
    }
    for (const [uidd, target] of desired) {
      const existing = companionPlayers.get(uidd);
      if (existing) companionSeek(existing, at);
      else void beginCompanion(target.camera, target.event, target.tile, at);
    }
  }

  function eventLabelsText(event) {
    const labels = Array.isArray(event.labels) ? event.labels : [];
    const first = labels.length ? labels[0] : event.kind || "event";
    return labelDisplay(first) || "Event";
  }

  function jumpToEvent(event) {
    if (!event) return;
    state.centerMs = event.start_ms;
    state.displayCenterMs = event.start_ms;
    selectEvent(event.id, { play: true });
    paintTimeline();
    updateTimelineStatus();
  }

  function renderPlayerStageState() {
    const event = selectedEvent();
    playerEl.dataset.clipState = event ? state.clipState : "empty";
    playerEl.dataset.hasClip = event && event.clip_url ? "true" : "false";
    if (!event) {
      video.hidden = true;
      applyVideoPoster(null);
      stageStatus.hidden = false;
      stageStatus.dataset.mode = "empty";
      stageStatus.replaceChildren(
        make("strong", "", "No clip selected"),
        make("p", "", "Select a clip on the timeline to play."),
      );
    } else if (!event.clip_url || state.clipState === "unavailable") {
      video.hidden = false;
      applyVideoPoster(event);
      stageStatus.hidden = false;
      stageStatus.dataset.mode = "unavailable";
      stageStatus.replaceChildren(
        make("strong", "", "Playback unavailable for this event"),
        make("p", "", "No clip was saved for this event."),
      );
    } else if (state.clipState === "error") {
      video.hidden = false;
      applyVideoPoster(event);
      stageStatus.hidden = false;
      stageStatus.dataset.mode = "error";
      const retry = setTestId(
        make("button", "vl-btn", "Try playback again"),
        "playback-retry-clip",
      );
      retry.type = "button";
      retry.addEventListener("click", () => retryPlayback());
      stageStatus.replaceChildren(
        make("strong", "", state.clipErrorTitle || "Playback unavailable"),
        make("p", "", state.clipError || "This clip could not be played."),
        retry,
      );
    } else if (state.clipState === "loading") {
      video.hidden = false;
      applyVideoPoster(event);
      stageStatus.hidden = false;
      stageStatus.dataset.mode = "loading";
      const busy = make("span", "vl-media-busy");
      busy.setAttribute("aria-hidden", "true");
      stageStatus.replaceChildren(busy, make("span", "", "Connecting"));
    } else {
      video.hidden = false;
      applyVideoPoster(event);
      stageStatus.hidden = true;
      stageStatus.replaceChildren();
      stageStatus.dataset.mode = "";
    }
    if (state.clipNotice) {
      stageNotice.hidden = false;
      stageNotice.textContent = state.clipNotice;
    } else {
      stageNotice.hidden = true;
      stageNotice.textContent = "";
    }
  }

  function updateTransportButtons() {
    const event = selectedEvent();
    const clipAvailable = hasValidClip(event);
    const inError = state.clipState === "error";
    const busy = state.clipState === "loading";
    const playing = state.clipState === "playing" || busy;
    const playable = Boolean(event) && clipAvailable && !inError;
    playBtn.disabled = !playable;
    playBtn.setAttribute("aria-label", playing ? "Pause video" : "Play video");
    playBtn.title = playing ? "Pause (K)" : "Play (K)";
    replaceButtonIcon(playBtn, playing ? "pause" : "play");
    playBtn.dataset.playing = state.clipState === "playing" ? "true" : "false";

    if (downloadLink) {
      const url = event && typeof event.clip_url === "string" ? event.clip_url : "";
      if (url) {
        downloadLink.href = `${url}${url.includes("?") ? "&" : "?"}download=1`;
        downloadLink.setAttribute("download", `videoloft-${String(event.id || "clip").replace(/[^a-zA-Z0-9_-]+/g, "-")}.${recordingExtension(url)}`);
        downloadLink.hidden = false;
      } else {
        downloadLink.removeAttribute("href");
        downloadLink.hidden = true;
      }
    }
    const controlsDisabled = !clipAvailable || inError;
    speedBtn.disabled = controlsDisabled;
    muteBtn.disabled = controlsDisabled;
    fullBtn.disabled = !event || !clipAvailable;
    speedBtn.textContent = `${state.rate}×`;
    speedBtn.setAttribute("aria-label", `Playback speed: ${state.rate}×`);
    speedBtn.title = "Playback speed";

    const muted = Boolean(video.muted || state.muted);
    state.muted = muted;
    replaceButtonIcon(muteBtn, muted ? "muted" : "sound");
    muteBtn.setAttribute("aria-label", muted ? "Unmute video" : "Mute video");
    muteBtn.title = muted ? "Unmute video" : "Mute video";
    muteBtn.setAttribute("aria-pressed", muted ? "false" : "true");

    fullBtn.setAttribute("aria-label", state.fullscreen ? "Exit fullscreen video" : "Fullscreen video");
    fullBtn.title = state.fullscreen ? "Exit fullscreen" : "Fullscreen";
    fullBtn.setAttribute("aria-pressed", state.fullscreen ? "true" : "false");
    replaceButtonIcon(fullBtn, state.fullscreen ? "exitFullscreen" : "fullscreen");
    playerEl.dataset.fullscreen = state.fullscreen ? "true" : "false";
  }

  function updateTransportValues() {
    const event = selectedEvent();
    const duration = effectiveDuration();
    state.duration = duration;
    const mediaClockActive =
      Boolean(activePlayer) && ["playing", "paused", "ended"].includes(state.clipState);
    const rawCurrent = mediaClockActive && Number.isFinite(video.currentTime)
      ? video.currentTime
      : state.currentTime;
    const current = Math.max(
      0,
      duration > 0 ? Math.min(rawCurrent, duration) : rawCurrent || 0,
    );
    state.currentTime = current;
    elapsedEl.textContent = playbackClockLabel(current);
    totalEl.textContent = duration > 0 ? ` / ${playbackClockLabel(duration)}` : " / --:--";
    const percent = duration > 0 ? clamp((current / duration) * 100, 0, 100) : 0;
    seekShell.style.setProperty("--played", `${percent}%`);
    const active =
      state.clipState === "playing" &&
      duration > 0 &&
      !seekDragging;
    seekShell.dataset.playing = active ? "true" : "false";

    const max = duration > 0 ? duration : 1;
    if (seekInput.max !== String(max)) seekInput.max = String(max);
    if (!seekDragging) {
      const nextValue = String(Math.min(current, max));
      if (Math.abs(Number(seekInput.value) - Number(nextValue)) > 0.04) {
        seekInput.value = nextValue;
      }
    }
    const seekable =
      Boolean(event) &&
      hasValidClip(event) &&
      duration > 0 &&
      ["playing", "paused", "ended"].includes(state.clipState);
    seekInput.disabled = !seekable;
    seekInput.setAttribute(
      "aria-valuetext",
      `${playbackClockLabel(current)} of ${duration > 0 ? playbackClockLabel(duration) : "unknown duration"}`,
    );
  }

  function stopClockLoop() {
    if (clockRaf) cancelAnimationFrame(clockRaf);
    clockRaf = 0;
  }

  function startClockLoop() {
    if (clockRaf) return;
    const tick = () => {
      clockRaf = 0;
      if (!state.playing) return;
      updateTransportValues();
      const clip = selectedEvent();
      if (clip && !state.scrubbing) {
        const next = clip.start_ms + state.currentTime * 1000;
        const delta = Math.abs(next - (state.centerMs ?? next));
        const pixelMs = (state.spanMs || 1) / Math.max(1,state.timelineWidth || tlTrack.clientWidth);
        // Repaint whenever the ruler has genuinely moved half a CSS pixel,
        // or its second changed, rather than stepping whole seconds at close zoom.
        if (delta >= Math.max(40,pixelMs/2) ||
            Math.floor(next / 1000) !== Math.floor((state.centerMs ?? next) / 1000)) {
          state.centerMs = next;
          paintTimeline();
          syncCompanions();
        }
      }
      clockRaf = requestAnimationFrame(tick);
    };
    syncCompanions();
    clockRaf = requestAnimationFrame(tick);
  }

  function stopMpegts() {
    clearTimeout(startupTimer);
    startupTimer = null;
    stopCompanions();
    state.suppressVideoEvents = true;
    const player = activePlayer;
    activePlayer = null;
    if (player) {
      try {
        player.pause?.();
      } catch {
        // Ignore pause failures during teardown.
      }
      try {
        player.unload?.();
      } catch {
        // Ignore unload failures during teardown.
      }
      try {
        player.detachMediaElement?.();
      } catch {
        // Ignore detach failures during teardown.
      }
      try {
        player.destroy?.();
      } catch {
        // Ignore destroy failures during teardown.
      }
    }
    try {
      video.pause();
    } catch {
      // Ignore pause failures during teardown.
    }
    try {
      video.removeAttribute("src");
      video.srcObject = null;
      video.load?.();
    } catch {
      // Ignore media reset failures during teardown.
    }
  }

  function stopPlayback({ resetTime = true } = {}) {
    playbackRun += 1;
    stopClockLoop();
    stopMpegts();
    if (resetTime) {
      state.currentTime = 0;
      state.duration = selectedEvent() ? eventDurationSeconds(selectedEvent()) : 0;
    }
    state.playing = false;
    state.clipNotice = "";
    state.clipError = "";
    if (state.clipState !== "unavailable") state.clipState = "idle";
    updateTransportButtons();
    updateTransportValues();
  }

  function updatePlayerForSelection({ preservePlayback = false } = {}) {
    const event = selectedEvent();
    if (!preservePlayback) {
      if (!event || !event.clip_url) {
        state.clipState = "unavailable";
      } else if (state.clipState === "unavailable" || state.clipState === "error" || state.clipState === "loading") {
        state.clipState = "idle";
      }
      if (!event) state.clipState = "idle";
      if (event && event.clip_url && !state.playing && !activePlayer) {
        state.clipState = state.clipState === "error" ? "error" : "idle";
      }
    }
    updatePlayerHeader();
    updatePlayerDetails();
    renderPlayerStageState();
    renderStageWall();
    updateTransportButtons();
    updateTransportValues();
    updateTimelineSelection();
    void loadSelectedMarkers(event);
  }

  function selectEvent(eventId, { play = false } = {}) {
    const event = eventById(eventId);
    if (!event) return;
    state.userClosed = false;
    const id = event.id;
    if (state.selectedEventId !== id) {
      state.selectedEventId = id;
      if (play) {
        state.centerMs = event.start_ms;
        state.displayCenterMs = event.start_ms;
      }
      playbackRun += 1;
      stopClockLoop();
      stopMpegts();
      state.playing = false;
      state.currentTime = 0;
      state.clipNotice = "";
      state.clipError = "";
      state.clipState = event.clip_url ? "idle" : "unavailable";
      updateTimelineSelection();
      updatePlayerForSelection({ preservePlayback: false });
      if (play && event.clip_url) {
        paintTimeline();
        startPlayback({ autoplay: true });
      }
    } else if (play && event.clip_url) {
      if (state.clipState === "unavailable" || state.clipState === "error") {
        state.clipState = "idle";
        updatePlayerForSelection({ preservePlayback: false });
      }
      if (state.clipState === "playing" || state.clipState === "loading") return;
      startPlayback({ autoplay: true });
    }
  }

  function closePlayer() {
    const previousId = state.selectedEventId;
    selectedBeforeClose = previousId;
    state.userClosed = true;
    state.selectedEventId = null;
    stopPlayback({ resetTime: true });
    state.clipState = "idle";
    updatePlayerForSelection({ preservePlayback: false });
    updateTimelineSelection();
    let target = null;
    if (previousId !== null) {
      target = state.eventButtons.get(previousId) || null;
    }
    if (target && !target.hidden) {
      try {
        target.focus({ preventScroll: true });
      } catch {
        target.focus?.();
      }
    } else {
      try {
        tlTrack.focus({ preventScroll: true });
      } catch {
        tlTrack.focus?.();
      }
    }
  }

  function openLive() {
    const event = selectedEvent();
    if (!event || !event.camera_uidd || typeof context.openCamera !== "function") return;
    stopPlayback({ resetTime: true });
    state.playing = false;
    try {
      context.openCamera(event.camera_uidd);
    } catch {
      // The shell remains usable if switching tabs fails.
    }
  }

  async function startPlayback({ autoplay = true, _retried = false, forceRefresh = false } = {}) {
    const initial = selectedEvent();
    if (!initial) return;
    if (!initial.clip_url && !forceRefresh && !_retried) {
      state.clipState = "unavailable";
      renderPlayerStageState();
      updateTransportButtons();
      return;
    }
    const runId = ++playbackRun;
    stopClockLoop();
    stopMpegts();
    state.playing = false;
    const initialOffset = Math.max(0, state.currentTime || 0);
    state.currentTime = initialOffset;
    state.duration = eventDurationSeconds(initial);
    state.clipNotice = "";
    state.clipError = "";
    state.clipErrorTitle = "";
    state.attemptRetried = Boolean(_retried);
    state.clipState = "loading";
    renderPlayerStageState();
    updateTransportButtons();
    updateTransportValues();

    let event = initial;
    try {
      if (forceRefresh || clipNeedsRefresh(event)) {
        const fresh = await refreshClipFor(event.id);
        if (destroyed || runId !== playbackRun) return;
        if (fresh) {
          event = fresh;
          updatePlayerHeader();
          updatePlayerDetails();
        }
      }
      let url = event.clip_url;
      if (!url) {
        state.clipState = "unavailable";
        renderPlayerStageState();
        updateTransportButtons();
        return;
      }
      let lib;
      try {
        lib = await loadRecordingDecoder(url, root);
      } catch {
        if (destroyed || runId !== playbackRun) return;
        setClipError(
          "Playback could not start",
          "The video decoder could not be loaded. Try reloading the page.",
        );
        return;
      }
      if (destroyed || runId !== playbackRun) return;
      if (
        !lib ||
        typeof lib.createPlayer !== "function" ||
        (typeof lib.isSupported === "function" && !lib.isSupported())
      ) {
        setClipError(
          "Playback is not supported in this browser",
          "This browser cannot play this recording format.",
        );
        return;
      }
      if (selectedEvent()?.id !== event.id) return;

      let player;
      try {
        player = createRecordingPlayer(lib, url);
      } catch {
        if (runId !== playbackRun) return;
        handlePlaybackFailure(runId, event.id, url, { autoplay, _retried });
        return;
      }
      activePlayer = player;
      const playerEvents = lib.Events || {};
      let failed = false;
      const onFailure = () => {
        if (failed) return;
        failed = true;
        if (destroyed || runId !== playbackRun) return;
        handlePlaybackFailure(runId, event.id, url, { autoplay, _retried });
      };
      try {
        if (playerEvents.ERROR && typeof player.on === "function") {
          player.on(playerEvents.ERROR, onFailure);
        }
        state.suppressVideoEvents = false;
        if (typeof player.attachMediaElement === "function") {
          player.attachMediaElement(video);
        }
        video.muted = state.muted;
        try {
          video.playbackRate = state.rate;
        } catch {
          // Ignore unsupported playback rates on an empty element.
        }
        if (initialOffset > 0) {
          video.addEventListener("loadedmetadata", () => {
            if (!destroyed && runId === playbackRun) seekTo(initialOffset);
          }, { once: true });
        }
        startupTimer = setTimeout(onFailure, 20000);
        if (typeof player.load === "function") player.load();
      } catch {
        onFailure();
        return;
      }
      if (destroyed || runId !== playbackRun) return;
      if (!autoplay) {
        clearTimeout(startupTimer);
        state.clipState = "paused";
        updateTransportButtons();
        renderPlayerStageState();
        return;
      }
      try {
        const playback =
          typeof player.play === "function" ? player.play() : video.play?.();
        if (playback && typeof playback.then === "function") {
          await playback.catch((error) => handlePlayRejection(error, runId));
        } else if (video.paused) {
          const fallback = video.play?.();
          if (fallback && typeof fallback.then === "function") {
            await fallback.catch((error) => handlePlayRejection(error, runId));
          }
        }
      } catch (error) {
        handlePlayRejection(error, runId);
      }
    } catch {
      if (destroyed || runId !== playbackRun) return;
      setClipError("Playback unavailable", "This clip could not be played.");
    }
  }

  function handlePlayRejection(error, runId) {
    if (destroyed || runId !== playbackRun) return;
    const name = error && typeof error === "object" ? error.name : "";
    if (name === "AbortError") return;
    if (name === "NotAllowedError") {
      clearTimeout(startupTimer);
      startupTimer = null;
      state.clipState = activePlayer ? "paused" : "idle";
      state.playing = false;
      state.clipNotice = "Tap play to start video.";
      renderPlayerStageState();
      updateTransportButtons();
      updateTransportValues();
      return;
    }
    if (activePlayer) {
      // Treat decoder/media failures like a clip failure so the token can refresh.
      const event = selectedEvent();
      if (event) {
        const attempt = {
          autoplay: true,
          _retried: state.attemptRetried === true,
        };
        handlePlaybackFailure(runId, event.id, event.clip_url || "", attempt);
      } else {
        setClipError("Playback unavailable", "This clip could not be played.");
      }
    } else {
      setClipError("Playback unavailable", "This clip could not be played.");
    }
  }

  function handlePlaybackFailure(runId, eventId, attemptedUrl, options = {}) {
    if (destroyed || runId !== playbackRun) return;
    const recoveryRun = ++playbackRun;
    stopClockLoop();
    stopMpegts();
    state.playing = false;
    state.clipNotice = "";
    const retried = Boolean(options._retried);
    if (retried) {
      setClipError("Playback unavailable", "This clip could not be played.");
      return;
    }
    state.clipState = "loading";
    renderPlayerStageState();
    updateTransportButtons();
    refreshClipFor(eventId)
      .then((fresh) => {
        if (destroyed || recoveryRun !== playbackRun) return;
        if (state.selectedEventId !== eventId) return;
        const freshUrl = fresh ? fresh.clip_url : null;
        if (freshUrl) {
          updatePlayerHeader();
          updatePlayerDetails();
          updateTimelineSelection();
          void startPlayback({ autoplay: true, _retried: true });
        } else {
          setClipError(
            "Playback unavailable",
            "This clip could not be played. The clip link may have expired.",
          );
        }
      })
      .catch(() => {
        if (destroyed || recoveryRun !== playbackRun || state.selectedEventId !== eventId) return;
        setClipError("Playback unavailable", "This clip could not be played.");
      });
  }

  async function retryPlayback() {
    const event = selectedEvent();
    if (!event) return;
    const retryRun = ++playbackRun;
    state.clipError = "";
    state.clipErrorTitle = "";
    state.clipNotice = "";
    state.clipState = "loading";
    renderPlayerStageState();
    updateTransportButtons();
    try {
      const fresh = await refreshClipFor(event.id);
      if (destroyed || retryRun !== playbackRun || state.selectedEventId !== event.id) return;
      if (fresh) updatePlayerHeader();
      updatePlayerDetails();
    } catch {
      // Fall back to attempting playback with the current clip URL.
    }
    if (destroyed || retryRun !== playbackRun) return;
    startPlayback({ autoplay: true, _retried: true });
  }

  function togglePlay() {
    const event = selectedEvent();
    if (!event) return;
    if (!event.clip_url) {
      state.clipState = "unavailable";
      renderPlayerStageState();
      updateTransportButtons();
      return;
    }
    if (state.clipState === "error") return;
    if (state.clipState === "loading") {
      stopPlayback({ resetTime: true });
      state.clipState = "idle";
      renderPlayerStageState();
      updateTransportButtons();
      updateTransportValues();
      return;
    }
    if (state.clipState === "playing") {
      try {
        video.pause();
      } catch {
        // Ignore pause failures.
      }
      return;
    }
    if (state.clipState === "paused" && activePlayer) {
      try {
        const run = playbackRun;
        const result = activePlayer.play?.() ?? video.play();
        if (result && typeof result.then === "function") {
          result.catch((error) => handlePlayRejection(error, run));
        }
      } catch {
        // Remain paused if the browser refuses to resume.
      }
      return;
    }
    if (state.clipState === "ended") {
      state.currentTime = 0;
      try {
        video.currentTime = 0;
      } catch {
        // A fresh player will start at zero anyway.
      }
    }
    void startPlayback({ autoplay: true });
  }

  function cycleSpeed() {
    const index = PLAYBACK_SPEEDS.indexOf(state.rate);
    state.rate = PLAYBACK_SPEEDS[(index + 1) % PLAYBACK_SPEEDS.length];
    applyRate();
    updateTransportButtons();
  }

  function applyRate() {
    try {
      video.playbackRate = state.rate;
    } catch {
      // Ignore playbackRate failures while no media is loaded.
    }
  }

  function toggleMute() {
    state.muted = !video.muted;
    video.muted = state.muted;
    if (!video.muted && video.volume === 0) {
      try {
        video.volume = 1;
      } catch {
        // Ignore volume failures.
      }
    }
    updateTransportButtons();
  }

  async function toggleFullscreen() {
    try {
      if (typeof document !== "undefined" && document.fullscreenElement === playerEl) {
        await document.exitFullscreen();
      } else if (playerEl.requestFullscreen) {
        await playerEl.requestFullscreen();
        if (typeof document !== "undefined" && document.fullscreenElement !== playerEl) {
          state.clipNotice = "Fullscreen is unavailable in this browser.";
          renderPlayerStageState();
        }
      } else if (video.webkitEnterFullscreen) {
        video.webkitEnterFullscreen();
      } else {
        state.clipNotice = "Fullscreen is unavailable in this browser.";
        renderPlayerStageState();
      }
    } catch {
      state.clipNotice = "Fullscreen is unavailable in this browser.";
      renderPlayerStageState();
    }
  }

  function seekBy(deltaSeconds) {
    if (!activePlayer && state.clipState !== "playing" && state.clipState !== "paused") {
      return;
    }
    const duration = effectiveDuration();
    if (duration <= 0) return;
    const target = clamp((Number(video.currentTime) || 0) + deltaSeconds, 0, Math.max(0, duration - 0.05));
    try {
      video.currentTime = target;
    } catch {
      // Ignore seek failures; the clip keeps its position.
    }
    updateTransportValues();
  }

  function seekTo(value) {
    const event = selectedEvent();
    if (!event || !event.clip_url) return;
    const duration = effectiveDuration();
    if (duration <= 0) return;
    const target = clamp(Number(value) || 0, 0, Math.max(0, duration - 0.05));
    try {
      video.currentTime = target;
      state.currentTime = target;
    } catch {
      state.clipNotice = "Seeking is not available for this clip.";
      renderPlayerStageState();
    }
    updateTransportValues();
  }

  /* Player event listeners ------------------------------------------------ */

  video.addEventListener("loadedmetadata", () => {
    if (state.suppressVideoEvents) return;
    if (video.videoWidth && video.videoHeight) {
      playerEl.style.setProperty(
        "--pb-aspect",
        String(video.videoWidth / video.videoHeight),
      );
    }
    updateTransportValues();
  });
  video.addEventListener("durationchange", () => {
    if (state.suppressVideoEvents) return;
    updateTransportValues();
  });
  video.addEventListener("timeupdate", () => {
    if (state.suppressVideoEvents) return;
    updateTransportValues();
  });
  video.addEventListener("playing", () => {
    if (state.suppressVideoEvents) return;
    clearTimeout(startupTimer);
    startupTimer = null;
    state.playing = true;
    state.clipState = "playing";
    state.clipNotice = "";
    renderPlayerStageState();
    updateTransportButtons();
    updateTransportValues();
    startClockLoop();
  });
  video.addEventListener("pause", () => {
    if (state.suppressVideoEvents) return;
    if (state.clipState !== "playing" && state.clipState !== "paused" && state.clipState !== "ended") {
      return;
    }
    if (video.ended) return;
    state.playing = false;
    state.clipState = "paused";
    stopCompanions();
    stopClockLoop();
    renderPlayerStageState();
    updateTransportButtons();
    updateTransportValues();
  });
  video.addEventListener("ended", () => {
    if (state.suppressVideoEvents) return;
    state.playing = false;
    state.clipState = "ended";
    stopCompanions();
    stopClockLoop();
    updateTransportValues();
    renderPlayerStageState();
    updateTransportButtons();
  });
  video.addEventListener("volumechange", () => {
    if (state.suppressVideoEvents) return;
    state.muted = Boolean(video.muted);
    updateTransportButtons();
  });
  video.addEventListener("error", () => {
    if (state.suppressVideoEvents || !activePlayer) return;
    if (
      state.clipState === "loading" ||
      state.clipState === "playing" ||
      state.clipState === "paused"
    ) {
      const event = selectedEvent();
      if (!event) return;
      handlePlaybackFailure(playbackRun, event.id, event.clip_url || "", {
        autoplay: true,
        _retried: state.attemptRetried === true,
      });
    }
  });
  video.addEventListener("click", () => {
    if (!selectedEvent()) return;
    focusTimelineCamera(selectedEvent());
  });

  playBtn.addEventListener("click", (event) => event.stopPropagation());

  seekInput.addEventListener("pointerdown", () => {
    seekDragging = true;
    seekShell.dataset.playing = "false";
  });
  const endSeekDrag = () => {
    seekDragging = false;
  };
  seekInput.addEventListener("pointerup", endSeekDrag);
  seekInput.addEventListener("pointercancel", endSeekDrag);
  seekInput.addEventListener("blur", endSeekDrag);
  seekInput.addEventListener("input", () => {
    const value = Number(seekInput.value);
    if (!Number.isFinite(value)) return;
    const duration = effectiveDuration();
    if (duration > 0) {
      seekShell.style.setProperty(
        "--played",
        `${clamp((value / duration) * 100, 0, 100)}%`,
      );
      elapsedEl.textContent = playbackClockLabel(value);
      seekInput.setAttribute(
        "aria-valuetext",
        `${playbackClockLabel(value)} of ${playbackClockLabel(duration)}`,
      );
    }
  });
  seekInput.addEventListener("change", () => {
    seekDragging = false;
    seekTo(Number(seekInput.value));
    updateTransportValues();
  });

  playerEl.addEventListener("keydown", (event) => {
    if (event.target !== video && event.target !== playerEl) return;
    if (!state.selectedEventId) return;
    const key = event.key;
    if (key === " " || key.toLowerCase() === "k") {
      event.preventDefault();
      togglePlay();
    } else if (key === "ArrowLeft") {
      event.preventDefault();
      seekBy(-10);
    } else if (key === "ArrowRight") {
      event.preventDefault();
      seekBy(10);
    } else if (key.toLowerCase() === "f") {
      event.preventDefault();
      void toggleFullscreen();
    }
  });

  /* UI state rendering ---------------------------------------------------- */

  function updateEmptyState() {
    const effective = effectiveCameras();
    const today = todayKey();
    if (!effective.length) {
      emptyTitle.textContent = "No cameras selected";
      emptyDetail.textContent =
        "Choose cameras in the sidebar to see recorded events on the timeline.";
      emptyAction.hidden = true;
      return;
    }
    emptyTitle.textContent = "No recorded events in this range";
    emptyAction.hidden = false;
    if (state.rangeMode === "day") {
      const isToday = state.dayKey === today;
      emptyDetail.textContent =
        "There are no saved clips for this day. Try another date or select different cameras.";
      emptyAction.textContent = isToday ? "Show yesterday" : "Show the day before";
      emptyAction.onclick = () => shiftRange(-1);
    } else if (state.rangeMode === "7d") {
      emptyDetail.textContent =
        "There are no saved clips in this period. Try an earlier week or select different cameras.";
      emptyAction.textContent = "Show earlier 7 days";
      emptyAction.onclick = () => shiftRange(-1);
    } else if (state.rangeMode === "30d") {
      emptyDetail.textContent =
        "There are no saved clips in this period. Try an earlier period or select different cameras.";
      emptyAction.textContent = "Show earlier 30 days";
      emptyAction.onclick = () => shiftRange(-1);
    } else {
      emptyDetail.textContent =
        "There are no saved clips in this custom range. Choose another range or select different cameras.";
      emptyAction.textContent = "Show today";
      emptyAction.onclick = () => goToday();
    }
  }

  function renderUI() {
    updateStrip();
    const effective = effectiveCameras();
    const showLoading = state.loading;
    const showError = !state.loading && Boolean(state.error);
    const showEmpty =
      !state.loading &&
      !state.error &&
      state.loaded &&
      (effective.length === 0 || state.events.length === 0);
    const showReady =
      !state.loading &&
      !state.error &&
      state.loaded &&
      effective.length > 0 &&
      state.events.length > 0;

    loadingEl.hidden = !showLoading;
    errorEl.hidden = !showError;
    if (showError) {
      errorDetail.textContent = state.error || "The timeline request failed.";
    }
    emptyEl.hidden = !showEmpty;
    if (showEmpty) updateEmptyState();
    readyEl.hidden = !showReady;

    if (showError) {
      errorEl.setAttribute("aria-live", "assertive");
    }
    if (showReady) {
      renderStageWall(true);
      measureTimeline();
    }
  }

  /* Root key handling ----------------------------------------------------- */

  root.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    if (state.menuOpen) {
      event.preventDefault();
      event.stopPropagation();
      closeDayMenu({ restoreFocus: true });
      return;
    }
    if (state.customOpen) {
      event.preventDefault();
      event.stopPropagation();
      closeCustomPanel({ restoreFocus: true });
      return;
    }
    if (state.selectedEventId !== null) {
      event.preventDefault();
      event.stopPropagation();
      closePlayer();
    }
  });

  /* Shell plumbing -------------------------------------------------------- */

  function selectFromContext(next) {
    const normalized = Array.isArray(next) ? next.slice() : null;
    if (sameSelection(state.selectedCameras, normalized)) return false;
    state.selectedCameras = normalized;
    state.userClosed = false;
    state.spanMs = null;
    state.centerMs = null;
    if (state.selectedEventId !== null || activePlayer || state.playing) {
      stopPlayback({ resetTime: true });
    }
    state.selectedEventId = null;
    state.clipState = "idle";
    updatePlayerForSelection({ preservePlayback: false });
    loadEvents();
    return true;
  }

  if (typeof context.onCamerasChanged === "function") {
    try {
      const off = context.onCamerasChanged((selection) => {
        if (destroyed) return;
        const normalized = Array.isArray(selection) ? selection.slice() : null;
        if (sameSelection(state.selectedCameras, normalized)) return;
        state.selectedCameras = normalized;
        state.userClosed = false;
        state.spanMs = null;
        state.centerMs = null;
        if (state.selectedEventId !== null || activePlayer || state.playing) {
          stopPlayback({ resetTime: true });
        }
        state.selectedEventId = null;
        state.clipState = "idle";
        updatePlayerForSelection({ preservePlayback: false });
        loadEvents();
      });
      if (typeof off === "function") {
        root._vlOffCameras = off;
      }
    } catch {
      // A missing unsubscribe hook is safe; destroy still removes DOM.
    }
  }

  fullscreenHandler = () => {
    state.fullscreen = typeof document !== "undefined" && document.fullscreenElement === playerEl;
    updateTransportButtons();
  };
  if (typeof document !== "undefined") {
    document.addEventListener("fullscreenchange", fullscreenHandler);
  }
  visibilityHandler = () => {
    if (typeof document === "undefined" || destroyed) return;
    if (document.hidden) {
      resumeOnVisible = state.playing;
      stopCompanions();
      if (state.playing) {
        try {
          video.pause();
        } catch {
          // Ignore pause failures while hidden.
        }
      }
    } else if (resumeOnVisible) {
      resumeOnVisible = false;
      if (active && state.selectedEventId !== null && state.clipState === "paused") {
        try {
          const result = video.play();
          if (result && typeof result.then === "function") {
            result.catch(() => {});
          }
        } catch {
          // Stay paused if the browser refuses to resume.
        }
      }
    }
  };
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", visibilityHandler);
  }
  pagehideHandler = () => {
    if (!destroyed) stopPlayback({ resetTime: true });
  };
  if (typeof window !== "undefined") {
    window.addEventListener("pagehide", pagehideHandler);
  }

  resizeHandler = () => {
    if (destroyed || readyEl.hidden) return;
    const width = tlTrack.clientWidth;
    if (width && width !== state.timelineWidth) {
      state.timelineWidth = width;
      paintTimeline();
    }
  };
  if (typeof window !== "undefined") {
    window.addEventListener("resize", resizeHandler);
  }
  if (typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver(() => {
      if (destroyed || readyEl.hidden) return;
      const width = tlTrack.clientWidth;
      if (width && width !== state.timelineWidth) {
        state.timelineWidth = width;
        paintTimeline();
      }
    });
    resizeObserver.observe(tlTrack);
  }

  /* Initial render -------------------------------------------------------- */

  syncCameras();
  updateStrip();
  updatePlayerForSelection({ preservePlayback: false });
  renderUI();

  function teardown() {
    playbackRun += 1;
    stopClockLoop();
    if (paintRaf) cancelAnimationFrame(paintRaf);
    paintRaf = 0;
    stopMpegts();
    if (resizeObserver) {
      try {
        resizeObserver.disconnect();
      } catch {
        // Ignore observer teardown errors.
      }
      resizeObserver = null;
    }
    if (typeof window !== "undefined") {
      if (resizeHandler) window.removeEventListener("resize", resizeHandler);
      if (pagehideHandler) window.removeEventListener("pagehide", pagehideHandler);
    }
    if (typeof document !== "undefined") {
      if (fullscreenHandler) document.removeEventListener("fullscreenchange", fullscreenHandler);
      if (visibilityHandler) document.removeEventListener("visibilitychange", visibilityHandler);
    }
    if (dismissMenuListeners && typeof document !== "undefined") {
      document.removeEventListener("pointerdown", dismissMenuListeners.onPointerDown, true);
      document.removeEventListener("focusin", dismissMenuListeners.onFocusIn, true);
    }
    dismissMenuListeners = null;
    state.menuOpen = false;
    state.customOpen = false;
    if (root._vlOffCameras) {
      try {
        root._vlOffCameras();
      } catch {
        // Ignore unsubscribe errors.
      }
      delete root._vlOffCameras;
    }
    root.remove();
  }

  return {
    element: root,
    activate() {
      if (destroyed) return;
      active = true;
      const before = state.selectedCameras;
      const current = readSelection();
      const selectionChanged = !sameSelection(before, current);
      if (selectionChanged) {
        state.selectedCameras = current;
        state.userClosed = false;
        state.spanMs = null;
        state.centerMs = null;
        if (state.selectedEventId !== null || activePlayer || state.playing) {
          stopPlayback({ resetTime: true });
        }
        state.selectedEventId = null;
        state.clipState = "idle";
        updatePlayerForSelection({ preservePlayback: false });
      }
      if (!state.loaded && !state.loading) {
        return loadEvents();
      }
      if (selectionChanged) {
        return loadEvents({ silent: false });
      }
      renderUI();
      if (!state.refreshing && Date.now() - state.loadedAt > 5 * MINUTE_MS) {
        void loadEvents({ silent: true });
      } else if (state.loaded) {
        measureTimeline();
      }
      return undefined;
    },
    deactivate() {
      active = false;
      resumeOnVisible = false;
      closeDayMenu({ restoreFocus: false });
      closeCustomPanel({ restoreFocus: false });
      stopPlayback({ resetTime: true });
      const event = selectedEvent();
      state.clipState = event && !event.clip_url ? "unavailable" : "idle";
      updatePlayerForSelection({ preservePlayback: false });
    },
    setSelection(uidds) {
      if (destroyed) return;
      selectFromContext(uidds);
    },
    refresh() {
      if (destroyed) return;
      syncCameras();
      const current = readSelection();
      if (!sameSelection(state.selectedCameras, current)) {
        state.selectedCameras = current;
        state.userClosed = false;
        state.spanMs = null;
        state.centerMs = null;
        if (state.selectedEventId !== null || activePlayer || state.playing) {
          stopPlayback({ resetTime: true });
        }
        state.selectedEventId = null;
        state.clipState = "idle";
        updatePlayerForSelection({ preservePlayback: false });
        return loadEvents({ silent: false });
      }
      return loadEvents({ silent: state.loaded && active });
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      active = false;
      state.requestSeq += 1;
      teardown();
    },
  };
}

export default createPlaybackView;
