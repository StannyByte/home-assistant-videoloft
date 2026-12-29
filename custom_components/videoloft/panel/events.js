import { EVENT_PLAYBAR_CSS, createEventSeek, eventPlayerIcon } from "./event-playbar.js?v=1";
import { loadRecordingDecoder, createRecordingPlayer, safeRecordingUrl, recordingExtension } from "./recording-player.js?v=2";
/**
 * Videoloft Events view for the Home Assistant custom panel.
 *
 * Self-contained ES module exporting `createEventsView(client, ctx)`.
 * View interface:
 *   {element, activate(), deactivate(), setSelection(uidds|null), refresh(), destroy()}
 *
 * Events are rendered only from data returned by `client.getEvents`. No
 * events, timestamps, labels, thumbnails or capabilities are fabricated.
 * Tokens and media URLs are never logged. Layout, icon language and
 * interaction geometry use Home Assistant theme variables and the
 * authenticated Videoloft WebSocket contract.
 */

const STYLE_ID = "vl-events-styles";
const EVENTS_LIMIT = 100;
const THUMB_REFRESH_LEAD_MS = 10_000;
const MAX_THUMB_FAILURES = 3;
const EXPIRY_RETRY_FLOOR_MS = 10_000;
const FILTER_STORAGE_KEY = "videoloft-events-filters-v1";

const KNOWN_TYPES = ["motion", "person", "vehicle", "animal", "lpr", "package"];
const KNOWN_TYPE_SET = new Set(KNOWN_TYPES);
const KIND_LABELS = {
  motion: "Motion",
  person: "Person",
  vehicle: "Vehicle",
  animal: "Animal",
  lpr: "LPR",
  package: "Package",
  other: "Other",
};

const ICONS = {
  camera: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="6" width="13" height="12" rx="2"/><path d="m16 9 5-3v12l-5-3"/></svg>',
  calendar:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5.5" width="16" height="15" rx="2"/><path d="M4 10h16M8.5 3.5v4M15.5 3.5v4"/></svg>',
  filter:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 6h17M6.5 12h11M9.5 18h5"/></svg>',
  grid:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="6.5" height="6.5" rx="1.2"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.2"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.2"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.2"/></svg>',
  refresh:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 0 0-14.6-4.4L4 8"/><path d="M4 4v4h4"/><path d="M4 13a8 8 0 0 0 14.6 4.4L20 16"/><path d="M20 20v-4h-4"/></svg>',
  close:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  check:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>',
  image:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m8 14 2-2 2 2 2-3 3 4"/></svg>',
  alert:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4 3 20h18L12 4Z"/><path d="M12 10v4.5"/><circle cx="12" cy="17" r="0.7" fill="currentColor" stroke="none"/></svg>',
  info:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 11v5"/><circle cx="12" cy="8" r="0.8" fill="currentColor" stroke="none"/></svg>',
  external:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6"/><path d="M20 4 11 13"/><path d="M18 14v4.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10"/></svg>',
  live:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M6.3 6.3a8 8 0 0 0 0 11.4M17.7 6.3a8 8 0 0 1 0 11.4"/></svg>',
  newer:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>',
  older:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>',
  tag:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4H5v7l8 8 7-7-8-8Z"/><circle cx="8.5" cy="7.5" r="1"/></svg>',
  person:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="7" r="3.5"/><path d="M5 21a7 7 0 0 1 14 0"/></svg>',
  vehicle:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 16v-3l2-5h14l2 5v3H3Z"/><circle cx="7.5" cy="16.5" r="1.8"/><circle cx="16.5" cy="16.5" r="1.8"/></svg>',
  animal:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="10" r="1.8"/><circle cx="10" cy="6" r="1.8"/><circle cx="14" cy="6" r="1.8"/><circle cx="18" cy="10" r="1.8"/><path d="M12 11c-3 0-5 4-5 6s2 3 5 3 5-1 5-3-2-6-5-6Z"/></svg>',
  motion:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12h3l3-7 4 14 3-7h5"/></svg>',
  lpr:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="7" width="17" height="10" rx="2"/><path d="M7 11h4M7 14h10"/></svg>',
  package:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5 4.5 7.5v9L12 20.5l7.5-4v-9L12 3.5Z"/><path d="m4.5 7.5 7.5 4 7.5-4M12 11.5v9"/></svg>',
  back:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12H5"/><path d="m11 6-6 6 6 6"/></svg>',
  play:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 11 7-11 7Z"/></svg>',
  pause:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14M16 5v14"/></svg>',
  mute:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m11 4-6 5H2v6h3l6 5ZM16 9l6 6m0-6-6 6"/></svg>',
  sound:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m11 4-6 5H2v6h3l6 5ZM15 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"/></svg>',
  download:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11"/><path d="m7 10 5 5 5-5"/><path d="M4 20h16"/></svg>',
  fullscreen:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 3H3v6m12-6h6v6M3 15v6h6m12-6v6h-6"/></svg>',
  options:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h8M16 7h4M4 12h2M10 12h10M4 17h6M14 17h6"/><circle cx="14" cy="7" r="2"/><circle cx="8" cy="12" r="2"/><circle cx="12" cy="17" r="2"/></svg>',
  info:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 11v5"/><circle cx="12" cy="8" r="0.8" fill="currentColor" stroke="none"/></svg>',
};

const EVENTS_CSS = `
.vl-events {
  --ev-bg: var(--vl-bg, var(--primary-background-color, #f4f4f4));
  --ev-surface: var(--vl-surface, var(--card-background-color, var(--ha-card-background, #ffffff)));
  --ev-surface-2: var(--vl-surface-2, color-mix(in oklab, var(--ev-surface) 96.5%, var(--ev-text)));
  --ev-surface-3: var(--vl-surface-3, color-mix(in oklab, var(--ev-surface) 91%, var(--ev-text)));
  --ev-text: var(--vl-text, var(--primary-text-color, #212121));
  --ev-text-2: var(--vl-text-2, var(--secondary-text-color, #5c5c5c));
  --ev-text-3: var(--vl-text-3, var(--disabled-text-color, #8a8a8a));
  --ev-input: var(--vl-input, color-mix(in oklab, var(--ev-bg) 97.5%, var(--ev-text)));
  --ev-line: var(--vl-line, var(--divider-color, color-mix(in oklab, var(--ev-text) 10%, transparent)));
  --ev-line-soft: var(--vl-line-soft, color-mix(in oklab, var(--ev-text) 5%, transparent));
  --ev-line-strong: var(--vl-line-strong, var(--ha-card-border-color, color-mix(in oklab, var(--ev-text) 18%, transparent)));
  --ev-accent: var(--vl-accent, var(--primary-color, var(--accent-color, #03a9f4)));
  --ev-accent-soft: var(--vl-accent-soft, color-mix(in oklab, var(--ev-accent) 16%, transparent));
  --ev-on-accent: var(--vl-on-accent, var(--text-primary-color, #ffffff));
  --ev-hover: var(--vl-hover, color-mix(in oklab, var(--ev-text) 5%, transparent));
  --ev-press: var(--vl-press, color-mix(in oklab, var(--ev-text) 9%, transparent));
  --ev-select: var(--vl-select, color-mix(in oklab, var(--ev-text) 8%, transparent));
  --ev-quiet-fill: color-mix(in oklab, var(--ev-text) 6%, transparent);
  --ev-error: var(--vl-error, var(--error-color, #c62828));
  --ev-success: var(--vl-success, var(--success-color, #2e7d32));
  --ev-float-solid: var(--vl-float-solid, var(--ha-dialog-surface-background-color, color-mix(in oklab, var(--ev-bg) 94%, var(--ev-text))));
  --ev-float: var(--vl-float, var(--ev-float-solid));
  --ev-shadow-float: var(--vl-shadow-float, var(--vl-shadow, 0 14px 32px -18px rgb(0 0 0 / 75%), 0 2px 10px -4px rgb(0 0 0 / 35%), 0 0 0 1px var(--ev-line)));
  --ev-shadow-control: inset 0 1px rgb(255 255 255 / 6%);
  --ev-scrim: var(--vl-scrim, var(--dialog-backdrop-color, rgb(0 0 0 / 62%)));
  --ev-font: var(--vl-font, var(--ha-font-family-body, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif));
  --ev-ease: cubic-bezier(0.32, 0.72, 0, 1);
  --ev-dur-fast: 120ms;
  --ev-dur: 170ms;
  --ev-dur-slow: 220ms;

  --ev-r-xs: 4px;
  --ev-r-control: 8px;
  --ev-r-thumb: 10px;
  --ev-r-card: 12px;
  --ev-r-sheet: 18px;
  --ev-r-pill: 9px;

  --ev-kind-person: var(--vl-kind-person, oklch(0.76 0.14 5));
  --ev-kind-vehicle: var(--vl-kind-vehicle, oklch(0.82 0.13 85));
  --ev-kind-animal: var(--vl-kind-animal, oklch(0.78 0.14 150));
  --ev-kind-motion: var(--ev-accent);
  --ev-kind-other: var(--ev-text-2);
  --ev-video-bg: var(--vl-video-bg, #000000);
  --ev-on-video: var(--vl-overlay-fg, #ffffff);
  --ev-scrim-soft: rgb(0 0 0 / 45%);
  --ev-scrim-mid: rgb(0 0 0 / 58%);
  --ev-scrim-strong: rgb(0 0 0 / 72%);

  display: block;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  box-sizing: border-box;
  padding: 0 0 24px;
  color: var(--ev-text);
  font-family: var(--ev-font);
  font-size: 13px;
  font-weight: 450;
  line-height: 1.4;
  -webkit-font-smoothing: antialiased;
  text-size-adjust: 100%;
}
.vl-events *,
.vl-events *::before,
.vl-events *::after { box-sizing: border-box; }
.vl-events [hidden] { display: none !important; }
.vl-events .vl-icon { display: inline-flex; align-items: center; justify-content: center; flex: 0 0 auto; width: 18px; height: 18px; }
.vl-events .vl-icon svg { display: block; width: 100%; height: 100%; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; }
.vl-events button,
.vl-events input,
.vl-events a { font: inherit; color: inherit; }
.vl-events button { border: 0; background: none; padding: 0; cursor: pointer; -webkit-tap-highlight-color: transparent; }
.vl-events button:focus-visible,
.vl-events input:focus-visible,
.vl-events a:focus-visible { outline: 2px solid var(--ev-accent); outline-offset: 2px; }
.vl-events .vl-visually-hidden {
  position: absolute !important;
  width: 1px; height: 1px;
  padding: 0; margin: -1px;
  overflow: hidden; clip-path: inset(50%);
  white-space: nowrap; border: 0;
}

/* Toolbar: thin 42px rail, 30px painted chips with 44px touch targets ------- */
.vl-events .vl-events-toolbar {
  position: sticky;
  top: 0;
  z-index: 6;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
  height: 42px;
  min-height: 42px;
  padding: 0 12px;
  background: var(--ev-bg);
}
.vl-events .vl-events-controls {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-width: 0;
  max-width: 100%;
  overflow: visible;
}
.vl-events .vl-tool-btn {
  position: relative;
  isolation: isolate;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 2px;
  flex: none;
  width: 44px;
  height: 44px;
  min-width: 44px;
  padding: 0;
  border: 0;
  border-radius: var(--ev-r-pill);
  background: transparent;
  color: var(--ev-text);
  cursor: pointer;
  transition: background-color var(--ev-dur-fast) var(--ev-ease), color var(--ev-dur-fast) var(--ev-ease);
}
.vl-events .vl-tool-btn::before {
  content: "";
  position: absolute;
  inset: 7px 1px;
  z-index: -1;
  border: 0;
  border-radius: var(--ev-r-pill);
  background: var(--ev-quiet-fill);
  pointer-events: none;
  transition: background-color var(--ev-dur-fast) var(--ev-ease), scale var(--ev-dur-fast) var(--ev-ease);
}
.vl-events .vl-tool-btn .vl-icon { width: 15px; height: 15px; }
.vl-events .vl-tool-btn .vl-icon svg { stroke-width: 1.6; }
.vl-events .vl-tool-btn:hover:not(:disabled)::before { background: var(--ev-hover); }
.vl-events .vl-tool-btn:active:not(:disabled)::before { background: var(--ev-press); }
.vl-events .vl-tool-btn[data-active="true"]::before,
.vl-events .vl-tool-btn[aria-expanded="true"]::before { background: var(--ev-select); }
.vl-events .vl-tool-btn:focus-visible { outline: none; }
.vl-events .vl-tool-btn:focus-visible::before { outline: 2px solid var(--ev-accent); outline-offset: 2px; }
.vl-events .vl-tool-btn:disabled { opacity: 0.35; cursor: default; }
.vl-events .vl-tool-btn[data-loading="true"] .vl-icon { animation: vl-events-spin 0.9s linear infinite; }
.vl-events .vl-tool-count {
  color: var(--ev-accent);
  font-size: 12px;
  font-weight: 600;
  line-height: 1;
  font-variant-numeric: tabular-nums;
}

/* Columns toggle is only offered where the gallery is 1-2 columns. */
@media (min-width: 601px) {
  .vl-events .vl-events-columns-btn { display: none; }
}

/* Inline custom range panel (watch-filter-panel geometry) ------------------ */
.vl-events .vl-events-custom {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 12px;
  min-width: 0;
  margin: -4px 16px 12px;
  padding: 12px;
  border-radius: var(--ev-r-card);
  background: var(--ev-surface);
  box-shadow: 0 0 0 1px var(--ev-line);
}
.vl-events .vl-events-custom-fields {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 8px;
  flex: 1 1 auto;
  min-width: 0;
}
.vl-events .vl-events-field {
  display: grid;
  gap: 4px;
  flex: 1 1 180px;
  min-width: 0;
  color: var(--ev-text-2);
  font-size: 12px;
  line-height: 1.4;
}
.vl-events .vl-events-field input {
  width: 100%;
  min-width: 0;
  min-height: 36px;
  padding: 0 10px;
  border: 1px solid var(--ev-line-strong);
  border-radius: var(--ev-r-control);
  background: var(--ev-input);
  color: var(--ev-text);
  font: inherit;
  font-size: 13px;
  color-scheme: inherit;
  transition: border-color var(--ev-dur-fast) var(--ev-ease);
}
.vl-events .vl-events-field input:hover:not(:focus) {
  border-color: color-mix(in oklab, var(--ev-text) 24%, transparent);
}
.vl-events .vl-events-field input:focus-visible {
  border-color: var(--ev-accent);
  outline: none;
  box-shadow: 0 0 0 4px var(--ev-accent-soft);
}
.vl-events .vl-events-field input::placeholder { color: var(--ev-text-3); opacity: 1; }
.vl-events .vl-events-custom-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
}
.vl-events .vl-events-custom .vl-button { min-height: 36px; }
.vl-events .vl-events-custom-error {
  flex-basis: 100%;
  margin: 0;
  color: var(--ev-error);
  font-size: 12px;
  line-height: 1.45;
}

/* Buttons: tonal, 8px radius, one accent action ---------------------------- */
.vl-events .vl-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-height: 36px;
  padding: 0 14px;
  border: 0;
  border-radius: var(--ev-r-control);
  background: var(--ev-surface-2);
  box-shadow: var(--ev-shadow-control);
  color: var(--ev-text);
  font-size: 13px;
  font-weight: 550;
  line-height: 1.2;
  text-decoration: none;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color var(--ev-dur-fast) var(--ev-ease), scale var(--ev-dur-fast) var(--ev-ease);
}
.vl-events .vl-button .vl-icon { width: 16px; height: 16px; }
.vl-events .vl-button:hover:not(:disabled) { background: var(--ev-surface-3); }
.vl-events .vl-button:active:not(:disabled) { scale: 0.97; background: var(--ev-press); }
.vl-events .vl-button:disabled { opacity: 0.45; cursor: default; }
.vl-events .vl-button--primary { background: var(--ev-accent); box-shadow: none; color: var(--ev-on-accent); }
.vl-events .vl-button--primary:hover:not(:disabled) {
  background: color-mix(in oklab, var(--ev-accent) 88%, var(--ev-text));
}
.vl-events .vl-button--primary:active:not(:disabled) {
  background: color-mix(in oklab, var(--ev-accent) 90%, var(--ev-text));
}
.vl-events .vl-button--quiet,
.vl-events .vl-button--ghost {
  padding: 0 10px;
  background: transparent;
  box-shadow: none;
  color: var(--ev-text-2);
}
.vl-events .vl-button--quiet:hover:not(:disabled),
.vl-events .vl-button--ghost:hover:not(:disabled) { background: var(--ev-hover); color: var(--ev-text); }
.vl-events .vl-button--danger {
  background: var(--ev-bg);
  box-shadow: inset 0 0 0 1px var(--ev-error);
  color: var(--ev-text);
}
.vl-events .vl-button--danger:hover:not(:disabled) { background: var(--ev-hover); }
.vl-events .vl-button--small { min-height: 32px; padding: 0 10px; font-size: 12px; }
.vl-events .vl-events-text-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 36px;
  padding: 0 10px;
  border: 0;
  border-radius: var(--ev-r-control);
  background: transparent;
  color: var(--ev-accent);
  font-size: 13px;
  font-weight: 550;
  cursor: pointer;
}
.vl-events .vl-events-text-btn:hover { background: var(--ev-hover); }
.vl-events .vl-events-text-btn:disabled { color: var(--ev-text-2); opacity: 0.45; cursor: default; }
.vl-events .vl-icon-btn {
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 32px;
  height: 32px;
  min-height: 32px;
  padding: 0;
  border: 0;
  border-radius: var(--ev-r-control);
  background: transparent;
  color: var(--ev-text);
  cursor: pointer;
  transition: background-color var(--ev-dur-fast) var(--ev-ease);
}
.vl-events .vl-icon-btn .vl-icon { width: 20px; height: 20px; }
.vl-events .vl-icon-btn .vl-icon svg { stroke-width: 1.8; }
.vl-events .vl-icon-btn:hover:not(:disabled) { background: var(--ev-hover); }
.vl-events .vl-icon-btn:active:not(:disabled) { background: var(--ev-press); }
.vl-events .vl-icon-btn:disabled { opacity: 0.3; cursor: default; }
.vl-events .vl-icon-btn--danger:hover:not(:disabled) {
  color: var(--ev-error);
  background: color-mix(in oklab, var(--ev-error) 12%, transparent);
}

/* Surface card, feed and gallery ------------------------------------------- */
.vl-events .vl-events-surface { min-width: 0; }
.vl-events .vl-events-surface-head {
  position: absolute !important;
  width: 1px; height: 1px;
  margin: -1px; padding: 0;
  overflow: hidden; clip-path: inset(50%);
  white-space: nowrap; border: 0;
}
.vl-events .vl-events-status { color: var(--ev-text-2); font-size: 12px; padding: 0 16px; }
.vl-events .vl-events-status:not(:empty) { margin-bottom: 8px; }
.vl-events .vl-events-content { min-width: 0; }
.vl-events .vl-events-gallery { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
.vl-events .vl-events-day { min-width: 0; }
.vl-events .vl-events-day-title {
  position: sticky;
  top: 42px;
  z-index: 3;
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin: 0 0 4px;
  padding: 8px 16px 6px;
  background: var(--ev-bg);
  color: var(--ev-text);
  font-size: 12px;
  font-weight: 620;
  line-height: 1.4;
}
.vl-events .vl-events-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(184px, 1fr));
  gap: 4px;
  align-items: start;
  min-width: 0;
}

/* Event tile: overlay variant (phones and tablets) ------------------------- */
.vl-events .vl-event-card {
  position: relative;
  display: block;
  width: 100%;
  min-width: 0;
  margin: 0;
  padding: 0;
  overflow: hidden;
  border: 1px solid var(--ev-line);
  border-radius: var(--ev-r-card);
  background: var(--ev-surface);
  color: var(--ev-text);
  text-align: left;
  cursor: pointer;
  container-type: inline-size;
  transition: border-color var(--ev-dur-fast) var(--ev-ease), background-color var(--ev-dur-fast) var(--ev-ease);
}
.vl-events .vl-event-thumb {
  position: relative;
  display: block;
  width: 100%;
  aspect-ratio: 16 / 9;
  overflow: hidden;
  background: var(--ev-surface-2);
}
.vl-events .vl-event-thumb img {
  position: absolute;
  inset: 0;
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  opacity: 0;
  transition: opacity var(--ev-dur) var(--ev-ease), transform var(--ev-dur-slow) var(--ev-ease);
}
.vl-events .vl-event-thumb img.is-loaded { opacity: 1; }
.vl-events .vl-event-thumb-fallback {
  position: absolute;
  inset: 0;
  z-index: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  color: var(--ev-text-2);
  font-size: 12px;
  pointer-events: none;
}
.vl-events .vl-event-thumb-fallback .vl-icon { width: 18px; height: 18px; stroke-width: 1.5; opacity: 0.85; }
.vl-events .vl-event-copy {
  position: absolute;
  inset: auto 0 0;
  z-index: 1;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 6px;
  padding: 28px 10px 8px;
  color: var(--ev-on-video);
  background: linear-gradient(transparent, var(--ev-scrim-soft) 45%, var(--ev-scrim-strong));
  pointer-events: none;
}
.vl-events .vl-event-copy-strong {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  min-width: max-content;
  padding: 3px 4px;
  border-radius: var(--ev-r-xs);
  background: var(--ev-scrim-mid);
  color: var(--ev-on-video);
  font-size: 12px;
  font-weight: 550;
  line-height: 1.25;
}
.vl-events .vl-event-kinds { display: inline-flex; align-items: center; gap: 4px; flex: none; }
.vl-events .vl-kind { display: inline-flex; align-items: center; justify-content: center; width: 16px; height: 16px; flex: none; }
.vl-events .vl-kind .vl-icon { width: 16px; height: 16px; }
.vl-events .vl-kind svg { stroke-width: 1.9; filter: drop-shadow(0 1px 1px var(--ev-scrim-mid)); }
.vl-events .vl-event-copy .vl-kind svg { stroke: color-mix(in oklab, currentColor 35%, var(--ev-on-video)); }
.vl-events .vl-kind-person { color: var(--ev-kind-person); }
.vl-events .vl-kind-vehicle { color: var(--ev-kind-vehicle); }
.vl-events .vl-kind-animal { color: var(--ev-kind-animal); }
.vl-events .vl-kind-motion { color: var(--ev-kind-motion); }
.vl-events .vl-kind-tag,
.vl-events .vl-kind-lpr,
.vl-events .vl-kind-package { color: var(--ev-kind-other); }
.vl-events .vl-event-meta {
  grid-column: 2;
  min-width: 0;
  overflow: hidden;
  color: var(--ev-on-video);
  font-size: 12px;
  font-weight: 550;
  line-height: 1.25;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.vl-events .vl-event-meta-more { display: none; }
.vl-events .vl-event-time {
  grid-column: 3;
  padding: 2px 5px;
  border-radius: var(--ev-r-xs);
  background: var(--ev-scrim-mid);
  color: var(--ev-on-video);
  font-size: 13px;
  font-weight: 620;
  line-height: 1.25;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  justify-self: end;
}
.vl-events .vl-event-check {
  position: absolute;
  top: 8px;
  right: 8px;
  z-index: 2;
  display: none;
  place-items: center;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: var(--ev-text);
  color: var(--ev-bg);
}
.vl-events .vl-event-check .vl-icon { width: 12px; height: 12px; }
.vl-events .vl-event-check svg { stroke-width: 2.2; }
.vl-events .vl-event-card.is-current .vl-event-check { display: grid; }
.vl-events .vl-event-card.is-current {
  border-color: var(--ev-line-strong);
  box-shadow: inset 0 0 0 1px var(--ev-line-strong);
}
.vl-events .vl-event-card:focus-visible { outline: 2px solid var(--ev-accent); outline-offset: -3px; }
@media (hover: hover) and (pointer: fine) {
  .vl-events .vl-event-card:hover { border-color: var(--ev-line-strong); }
  .vl-events .vl-event-card:hover .vl-event-thumb img.is-loaded { transform: scale(1.02); }
}
@container (max-width: 160px) {
  .vl-events .vl-event-meta { display: none; }
}
@container (max-width: 140px) {
  .vl-events .vl-event-time { font-size: 12px; }
  .vl-events .vl-event-copy { gap: 4px; padding: 16px 6px 5px; }
  .vl-events .vl-event-copy .vl-kind,
  .vl-events .vl-event-copy .vl-kind .vl-icon { width: 12px; height: 12px; }
}
@container (max-width: 110px) {
  .vl-events .vl-event-time { overflow: hidden; white-space: nowrap; }
}
@media (pointer: coarse) {
  .vl-events .vl-event-card:active .vl-event-thumb { opacity: 0.83; }
}

/* Phones: edge-to-edge 2 columns (1 under 380px), 2px canvas gap ----------- */
@media (max-width: 600px) {
  .vl-events { width: 100%; max-width: 100%; margin-inline: 0; }
  .vl-events .vl-events-gallery { gap: 4px; }
  .vl-events .vl-events-toolbar { margin-bottom: 6px; }
  .vl-events .vl-events-day-title {
    position: static;
    align-items: center;
    min-height: 24px;
    margin: 0;
    padding: 4px 16px;
    background: var(--ev-bg);
    color: var(--ev-text-2);
    font-size: 12px;
    font-weight: 550;
    line-height: 1.35;
  }
  .vl-events .vl-events-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1px; }
  .vl-events .vl-events-grid[data-columns="1"] { grid-template-columns: minmax(0, 1fr); }
  .vl-events .vl-events-grid[data-columns="2"] { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .vl-events .vl-event-card { border: 0; border-radius: 0; background: var(--ev-surface); }
  .vl-events .vl-event-card.is-current {
    outline: 1px solid var(--ev-text-2);
    outline-offset: -1px;
    border-color: transparent;
    box-shadow: none;
  }
  .vl-events .vl-event-card.is-current:focus-visible { outline: 2px solid var(--ev-accent); outline-offset: -2px; }
  .vl-events .vl-event-card:focus-visible { outline-offset: -2px; }
  .vl-events .vl-events-state { padding-inline: 16px; }
  .vl-events .vl-events-status { padding: 0 16px; }
  .vl-events .vl-events-custom { margin-inline: 16px; }
}
@media (max-width: 379px) {
  .vl-events .vl-events-grid { grid-template-columns: minmax(0, 1fr); }
}
@media (min-width: 601px) and (max-width: 1023px) {
  .vl-events .vl-events-gallery,
  .vl-events .vl-events-state,
  .vl-events .vl-events-loading,
  .vl-events .vl-events-status { padding-inline: 16px; }
}

/* Mobile and touch hit sizes ----------------------------------------------- */
@media (max-width: 720px), (pointer: coarse) {
  .vl-events .vl-events-field input { min-height: 44px; font-size: 16px; }
  .vl-events .vl-events-custom .vl-button { min-height: 44px; }
  .vl-events .vl-button { min-height: 44px; }
  .vl-events .vl-button--small { min-height: 44px; }
  .vl-events .vl-events-text-btn { min-height: 44px; }
  .vl-events .vl-icon-btn { width: 44px; height: 44px; min-height: 44px; }
  .vl-events .vl-sheet-close { width: 44px; height: 44px; min-height: 44px; }
  .vl-events .vl-events-menu-option { min-height: 44px; }
}

/* Desktop toolbar and wide screen rail geometry ---------------------------- */
@media (min-width: 601px) and (pointer: fine) {
  .vl-events { padding: 0 12px 12px; }
  .vl-events .vl-events-toolbar { padding: 4px 0; margin-bottom: 10px; }
  .vl-events .vl-events-surface {
    border: 1px solid var(--ev-line);
    border-radius: var(--ev-r-card);
    background: var(--ev-surface);
    overflow: hidden;
  }
  .vl-events .vl-events-surface-head {
    position: static !important;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    width: auto;
    height: auto;
    min-height: 40px;
    margin: 0;
    padding: 6px 12px;
    overflow: visible;
    clip-path: none;
    white-space: normal;
  }
  .vl-events .vl-events-title { margin: 0; color: var(--ev-text); font-size: 13px; font-weight: 620; line-height: 1.3; }
  .vl-events .vl-events-count { color: var(--ev-text-2); font-size: 12px; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .vl-events .vl-events-status { padding: 0 12px; }
  .vl-events .vl-events-status:not(:empty) { margin-bottom: 6px; }
  .vl-events .vl-events-content { padding: 0 8px 8px; }
  .vl-events .vl-events-gallery { gap: 12px; }
  .vl-events .vl-events-day-title { position: sticky; top: 0; z-index: 3; margin: 0; padding: 4px 2px 6px; background: var(--ev-surface); color: var(--ev-text); font-size: 12px; font-weight: 620; }
  .vl-events .vl-events-controls { gap: 4px; }
  .vl-events .vl-tool-btn {
    width: 34px;
    height: 34px;
    min-width: 34px;
    border-radius: var(--ev-r-control);
    background: var(--ev-quiet-fill);
  }
  .vl-events .vl-tool-btn::before { display: none; }
  .vl-events .vl-tool-btn:hover:not(:disabled) { background: var(--ev-hover); }
  .vl-events .vl-tool-btn:active:not(:disabled) { background: var(--ev-press); }
  .vl-events .vl-tool-btn[data-active="true"],
  .vl-events .vl-tool-btn[aria-expanded="true"] { background: var(--ev-select); }
  .vl-events .vl-tool-btn:focus-visible { outline: 2px solid var(--ev-accent); outline-offset: -2px; }
  .vl-events .vl-events-custom { margin: -4px 0 12px; }
}

@media (min-width: 601px) and (min-height: 620px), (min-width: 1024px) and (min-height: 620px) and (orientation: landscape) {
  .vl-events { padding: 0 12px 12px; }
  .vl-events .vl-events-toolbar { padding: 4px 0; margin-bottom: 10px; }
  .vl-events .vl-events-controls { gap: 4px; }
  .vl-events .vl-tool-btn {
    width: 30px;
    height: 30px;
    min-width: 30px;
    border-radius: var(--ev-r-pill);
    background: var(--ev-quiet-fill);
  }
  .vl-events .vl-tool-btn::before { display: none; }
  .vl-events .vl-events-grid {
    grid-template-columns: repeat(
      auto-fill,
      minmax(max(300px, calc((100% - 40px) / 6)), 1fr)
    );
    gap: 8px;
  }
  .vl-events .vl-event-card {
    background: transparent;
    border-color: transparent;
    border-radius: var(--ev-r-thumb);
  }
  .vl-events .vl-event-thumb {
    border: 1px solid var(--ev-line);
    border-radius: var(--ev-r-thumb);
  }
  .vl-events .vl-event-card.is-current {
    border-color: transparent;
    box-shadow: none;
  }
  .vl-events .vl-event-card.is-current .vl-event-thumb {
    box-shadow: inset 0 0 0 1px var(--ev-line-strong);
    outline: 2px solid var(--ev-line-strong);
    outline-offset: -2px;
  }
  .vl-events .vl-events-day-title {
    position: sticky;
    top: 0;
    z-index: 3;
    margin: 0;
    padding: 6px 4px;
    background: var(--ev-bg);
    color: var(--ev-text);
    font-size: 12px;
    font-weight: 620;
    line-height: 1.4;
  }
  .vl-events .vl-events-state {
    min-height: 220px;
    padding: 40px 20px;
    border-radius: var(--ev-r-card);
    background: color-mix(in oklab, var(--ev-bg), var(--ev-video-bg) 8%);
  }
  .vl-events .vl-events-state strong { font-size: var(--ev-fs-lg, 17px); }
}

/* Loading skeleton --------------------------------------------------------- */
.vl-events .vl-events-loading { min-width: 0; }
.vl-events .vl-events-skeleton-groups { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
.vl-events .vl-skeleton-dayline {
  width: 56px;
  height: 12px;
  margin: 8px 16px 8px;
  border-radius: var(--ev-r-xs);
  background: var(--ev-surface-3);
  animation: vl-events-pulse 1.4s ease-in-out infinite alternate;
}
.vl-events .vl-events-skeleton-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(184px, 1fr));
  gap: 4px;
  min-width: 0;
}
.vl-events .vl-skeleton-tile {
  display: block;
  width: 100%;
  aspect-ratio: 16 / 9;
  border: 1px solid var(--ev-line);
  border-radius: var(--ev-r-card);
  background: var(--ev-surface-2);
  animation: vl-events-pulse 1.4s ease-in-out infinite alternate;
}
@media (max-width: 600px) {
  .vl-events .vl-events-skeleton-groups { gap: 16px; }
  .vl-events .vl-skeleton-dayline { margin: 8px 16px 8px; }
  .vl-events .vl-events-skeleton-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1px; }
  .vl-events .vl-events-skeleton-grid[data-columns="1"] { grid-template-columns: minmax(0, 1fr); }
  .vl-events .vl-events-skeleton-grid[data-columns="2"] { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .vl-events .vl-skeleton-tile { border: 0; border-radius: 0; }
}
@media (max-width: 379px) {
  .vl-events .vl-events-skeleton-grid { grid-template-columns: minmax(0, 1fr); }
}
@media (min-width: 1024px) and (min-height: 620px) and (orientation: landscape) {
  .vl-events .vl-events-loading { padding: 0 8px 8px; }
  .vl-events .vl-skeleton-dayline { margin: 5px 4px; }
  .vl-events .vl-events-skeleton-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; }
  .vl-events .vl-skeleton-tile { aspect-ratio: 16 / 10; border: 0; border-radius: var(--ev-r-thumb); background: var(--ev-surface-3); }
}
@media (min-width: 1600px) and (min-height: 620px) and (orientation: landscape) {
  .vl-events .vl-events-skeleton-grid { grid-template-columns: repeat(5, minmax(0, 1fr)); }
}

/* Empty and error states --------------------------------------------------- */
.vl-events .vl-events-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  min-height: 220px;
  padding: 40px 20px;
  color: var(--ev-text-2);
  font-size: 13px;
  line-height: 1.6;
  text-align: center;
}
.vl-events .vl-events-state-title {
  margin: 0;
  color: var(--ev-text);
  font-size: 15px;
  font-weight: 620;
  line-height: 1.4;
}
.vl-events .vl-events-state p { margin: 0; max-width: 360px; }
.vl-events .vl-events-state-detail { max-width: 360px; overflow-wrap: anywhere; }
.vl-events .vl-events-state .vl-button { margin-top: 2px; }
@media (max-width: 600px) {
  .vl-events .vl-events-state { min-height: 0; padding: 24px 16px; }
  .vl-events .vl-events-state--empty .vl-events-state-detail { display: none; }
}

/* Desktop dropdown menus and mobile bottom sheets -------------------------- */
.vl-events .vl-events-popover-layer {
  position: fixed;
  inset: 0;
  z-index: 1200;
  display: flex;
  align-items: flex-end;
  justify-content: center;
  background: var(--ev-scrim);
  animation: vl-events-backdrop-in var(--ev-dur-fast) var(--ev-ease);
}
.vl-events .vl-events-sheet {
  display: flex;
  flex-direction: column;
  width: 100%;
  max-height: 92dvh;
  padding: 4px 10px calc(12px + env(safe-area-inset-bottom, 0px));
  overflow-y: auto;
  overflow-x: hidden;
  border: 0;
  border-radius: var(--ev-r-sheet) var(--ev-r-sheet) 0 0;
  background: var(--ev-bg);
  color: var(--ev-text);
  box-shadow: 0 -10px 30px -12px rgb(0 0 0 / 55%), 0 0 0 1px var(--ev-line);
  animation: vl-events-sheet-up var(--ev-dur-slow) var(--ev-ease);
}
.vl-events .vl-sheet-handle {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 100%;
  height: 44px;
  min-height: 44px;
  padding: 0;
  border: 0;
  background: transparent;
  cursor: pointer;
}
.vl-events .vl-sheet-handle::after {
  content: "";
  display: block;
  width: 36px;
  height: 4px;
  border-radius: 2px;
  background: var(--ev-line-strong);
}
.vl-events .vl-sheet-handle:focus-visible { outline: none; }
.vl-events .vl-sheet-handle:focus-visible::after { outline: 2px solid var(--ev-accent); outline-offset: 2px; }
.vl-events .vl-events-sheet-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 2px 4px 4px;
}
.vl-events .vl-events-sheet-title {
  margin: 0;
  color: var(--ev-text);
  font-size: 13px;
  font-weight: 620;
  line-height: 1.35;
}
.vl-events .vl-sheet-close {
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 44px;
  height: 44px;
  min-height: 44px;
  padding: 0;
  border: 0;
  border-radius: var(--ev-r-control);
  background: transparent;
  color: var(--ev-text-2);
  cursor: pointer;
}
.vl-events .vl-sheet-close:hover { background: var(--ev-hover); color: var(--ev-text); }
.vl-events .vl-sheet-close .vl-icon { width: 18px; height: 18px; }
.vl-events .vl-events-menu-list { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.vl-events .vl-events-menu-option {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 44px;
  padding: 0 10px;
  border: 0;
  border-radius: var(--ev-r-control);
  background: transparent;
  color: var(--ev-text);
  font-size: 13px;
  font-weight: 450;
  text-align: left;
  cursor: pointer;
  transition: background-color var(--ev-dur-fast) var(--ev-ease), color var(--ev-dur-fast) var(--ev-ease);
}
.vl-events .vl-events-menu-option:hover { background: var(--ev-hover); color: var(--ev-text); }
.vl-events .vl-events-menu-option:active { background: var(--ev-press); }
.vl-events .vl-events-menu-option[aria-checked="true"] { background: var(--ev-press); color: var(--ev-text); }
.vl-events .vl-events-menu-option:focus-visible { outline: 2px solid var(--ev-accent); outline-offset: -2px; }
.vl-events .vl-events-menu-option-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.vl-events .vl-menu-check {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 16px;
  height: 16px;
  margin-left: auto;
  color: var(--ev-accent);
}
.vl-events .vl-menu-check .vl-icon { width: 16px; height: 16px; }
.vl-events .vl-menu-check svg { stroke-width: 2; }
.vl-events .vl-events-type-empty {
  margin: 4px 10px 8px;
  color: var(--ev-text-2);
  font-size: 12px;
  line-height: 1.5;
}
/* Desktop: an anchored menu 6px below its chip, like the app's ChipMenu. */
.vl-events .vl-events-popover-layer--menu {
  align-items: flex-start;
  justify-content: flex-start;
  background: transparent;
  animation: none;
}
.vl-events .vl-events-menu {
  position: fixed;
  inset: auto;
  z-index: 1201;
  box-sizing: border-box;
  min-width: 200px;
  max-width: calc(100vw - 24px);
  max-height: min(480px, calc(100dvh - 24px));
  margin: 0;
  padding: 4px;
  overflow-y: auto;
  overscroll-behavior: contain;
  border: 0;
  border-radius: var(--ev-r-card);
  background: var(--ev-float-solid);
  color: var(--ev-text);
  box-shadow: 0 8px 24px -12px rgb(0 0 0 / 40%), 0 0 0 1px color-mix(in oklab, var(--ev-text) 10%, transparent);
  animation: vl-events-menu-in var(--ev-dur-fast) var(--ev-ease);
}
.vl-events .vl-events-menu .vl-events-menu-option {
  min-height: 32px;
  height: 32px;
  padding: 0 10px 0 8px;
  color: var(--ev-text-2);
  font-variant-numeric: tabular-nums;
}
.vl-events .vl-events-menu .vl-events-menu-option:hover { background: var(--ev-hover); color: var(--ev-text); }
.vl-events .vl-events-menu .vl-events-menu-option[aria-checked="true"] {
  background: var(--ev-press);
  color: var(--ev-text);
}
.vl-events .vl-events-menu .vl-events-menu-option:focus-visible {
  background: var(--ev-hover);
  color: var(--ev-text);
  outline: 2px solid var(--ev-accent);
  outline-offset: -2px;
}
.vl-events .vl-events-menu .vl-events-menu-option[aria-checked="true"]:focus-visible {
  background: var(--ev-press);
}
.vl-events .vl-events-menu .vl-events-type-empty { margin: 4px 8px 6px; padding: 0 2px; }

/* Event detail: dialog on desktop, bottom sheet on phones ------------------ */
.vl-events .vl-events-detail {
  position: fixed;
  inset: 0;
  z-index: 1250;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  overflow-y: auto;
  background: var(--ev-scrim);
  animation: vl-events-backdrop-in var(--ev-dur-fast) var(--ev-ease);
}
.vl-events .vl-events-dialog {
  display: flex;
  flex-direction: column;
  width: min(1180px, calc(100vw - 48px));
  max-height: calc(100dvh - 48px);
  overflow: hidden;
  border: 1px solid var(--ev-line);
  border-radius: var(--ev-r-sheet);
  background: var(--ev-float-solid);
  color: var(--ev-text);
  box-shadow: var(--ev-shadow-float);
  animation: vl-events-dialog-in var(--ev-dur) var(--ev-ease);
}
.vl-events .vl-events-dialog-handle { display: none; }
.vl-events .vl-events-dialog-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  height: 42px;
  min-height: 42px;
  padding: 4px 8px;
  border-bottom: 1px solid var(--ev-line);
  min-width: 0;
}
.vl-events .vl-events-dialog-heading { display: grid; gap: 1px; min-width: 0; }
.vl-events .vl-events-dialog-title {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  margin: 0;
  overflow: hidden;
  color: var(--ev-text);
  font-size: 13px;
  font-weight: 620;
  letter-spacing: -0.01em;
  line-height: 16px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.vl-events .vl-events-dialog-title > span:last-child { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.vl-events .vl-events-dialog-kinds { display: inline-flex; align-items: center; gap: 3px; flex: none; }
.vl-events .vl-events-dialog-kinds .vl-kind,
.vl-events .vl-events-dialog-kinds .vl-kind .vl-icon { width: 15px; height: 15px; }
.vl-events .vl-events-dialog-sub {
  overflow: hidden;
  color: var(--ev-text-2);
  font-size: 12px;
  line-height: 14px;
  font-variant-numeric: tabular-nums;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.vl-events .vl-events-dialog-head-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  flex: none;
}
.vl-events .vl-events-detail-nav { display: flex; align-items: center; gap: 2px; }
.vl-events .vl-events-dialog-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  padding: 0 0 16px;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.vl-events .vl-events-detail-media {
  position: relative;
  flex: none;
  width: 100%;
  max-height: min(62dvh, 640px);
  aspect-ratio: 16 / 9;
  overflow: hidden;
  border-radius: 0;
  background: color-mix(in oklab, var(--ev-video-bg) 40%, var(--ev-surface));
}
.vl-events .vl-events-detail-media img {
  position: absolute;
  inset: 0;
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  opacity: 0;
  transition: opacity var(--ev-dur) var(--ev-ease);
}
.vl-events .vl-events-detail-media img.is-loaded { opacity: 1; }
.vl-events .vl-events-detail-media .vl-event-thumb-fallback { color: var(--ev-text-2); font-size: 12px; }
.vl-events .vl-detail-list {
  margin-inline: 16px;
  display: grid;
  grid-template-columns: minmax(68px, max-content) minmax(0, 1fr);
  gap: 7px 14px;
  align-items: baseline;
  margin: 0;
}
.vl-events .vl-detail-list dt { color: var(--ev-text-2); font-size: 12px; line-height: 1.45; }
.vl-events .vl-detail-list dd { margin: 0; min-width: 0; color: var(--ev-text); font-size: 13px; line-height: 1.45; overflow-wrap: anywhere; }
.vl-events .vl-detail-labels { display: flex; flex-wrap: wrap; gap: 4px; }
.vl-events .vl-detail-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: var(--ev-r-pill);
  background: var(--ev-select);
  color: var(--ev-text);
  font-size: 12px;
  font-weight: 550;
  line-height: 1.5;
}
.vl-events .vl-detail-label .vl-kind,
.vl-events .vl-detail-label .vl-kind .vl-icon { width: 13px; height: 13px; }
.vl-events .vl-detail-note {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin: 0 16px;
  padding: 0;
  border-radius: 0;
  background: transparent;
  color: var(--ev-text-2);
  font-size: 13px;
  line-height: 1.5;
}
.vl-events .vl-detail-note .vl-icon { width: 16px; height: 16px; margin-top: 1px; }
.vl-events .vl-detail-analytics {
  display: grid;
  gap: 6px;
  margin: 0 16px;
  padding: 0;
  border-radius: 0;
  background: transparent;
  color: var(--ev-text-2);
  font-size: 12px;
  line-height: 1.5;
}
.vl-events .vl-detail-analytics-title { margin: 0; color: var(--ev-text); font-size: 12px; font-weight: 620; line-height: 1.4; }
.vl-events .vl-detail-analytics dl { display: grid; grid-template-columns: minmax(72px, max-content) minmax(0, 1fr); gap: 4px 12px; margin: 0; }
.vl-events .vl-detail-analytics dt { color: var(--ev-text-2); }
.vl-events .vl-detail-analytics dd { margin: 0; color: var(--ev-text); overflow-wrap: anywhere; }
.vl-events .vl-detail-related { display: grid; gap: 6px; min-width: 0; }
.vl-events .vl-detail-related-title {
  margin: 4px 0 0;
  overflow: hidden;
  color: var(--ev-text);
  font-size: 12px;
  font-weight: 620;
  line-height: 1.4;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.vl-events .vl-detail-related-list { display: grid; gap: 2px; min-width: 0; }
.vl-events .vl-detail-related-row {
  display: grid;
  grid-template-columns: 88px minmax(0, 1fr);
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 44px;
  padding: 4px;
  margin: 0 -4px;
  border: 0;
  border-radius: var(--ev-r-control);
  background: transparent;
  color: var(--ev-text);
  text-align: left;
  cursor: pointer;
}
.vl-events .vl-detail-related-row:hover { background: var(--ev-hover); }
.vl-events .vl-detail-related-row:focus-visible { outline: 2px solid var(--ev-accent); outline-offset: -2px; }
.vl-events .vl-detail-related-thumb {
  position: relative;
  display: block;
  width: 88px;
  aspect-ratio: 16 / 9;
  overflow: hidden;
  border-radius: var(--ev-r-control);
  background: var(--ev-surface-2);
}
.vl-events .vl-detail-related-thumb img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  opacity: 0;
  transition: opacity var(--ev-dur) var(--ev-ease);
}
.vl-events .vl-detail-related-thumb img.is-loaded { opacity: 1; }
.vl-events .vl-detail-related-thumb > .vl-icon {
  position: absolute;
  inset: 0;
  margin: auto;
  width: 18px;
  height: 18px;
  color: var(--ev-text-2);
}
.vl-events .vl-detail-related-copy { display: grid; gap: 2px; min-width: 0; }
.vl-events .vl-detail-related-copy strong {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  color: var(--ev-text);
  font-size: 13px;
  font-weight: 550;
  line-height: 1.35;
}
.vl-events .vl-detail-related-copy strong > span:last-child { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.vl-events .vl-detail-related-meta {
  overflow: hidden;
  color: var(--ev-text-2);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.vl-events .vl-events-dialog-actions { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 8px 16px; margin-inline: 16px; }
.vl-events .vl-events-dialog-actions:empty { display: none; }

@media (min-width: 1024px) {
  .vl-events .vl-events-dialog:has(.vl-detail-related) { width: min(1580px, calc(100vw - 48px)); }
  .vl-events .vl-events-dialog-body {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    column-gap: 0;
    row-gap: 12px;
    align-content: start;
  }
  .vl-events .vl-events-dialog-body:has(> .vl-detail-related) {
    grid-template-columns: minmax(0, 1fr) clamp(300px, 24vw, 380px);
  }
  .vl-events .vl-events-dialog-body > * { grid-column: 1; }
  .vl-events .vl-events-dialog-body > .vl-detail-related {
    grid-column: 2;
    grid-row: 1 / span 10;
    align-self: stretch;
    margin: 0;
    padding: 8px 12px;
    border-left: 1px solid var(--ev-line);
  }
}
@media (max-width: 760px) {
  .vl-events .vl-events-detail { align-items: flex-end; padding: 0; overflow: hidden; }
  .vl-events .vl-events-dialog {
    width: 100%;
    max-width: 100%;
    max-height: 92dvh;
    border: 0;
    border-radius: var(--ev-r-sheet) var(--ev-r-sheet) 0 0;
    background: var(--ev-bg);
    box-shadow: 0 -10px 30px -12px rgb(0 0 0 / 55%), 0 0 0 1px var(--ev-line);
    animation: vl-events-sheet-up var(--ev-dur-slow) var(--ev-ease);
  }
  .vl-events .vl-events-dialog-handle {
    position: relative;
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
  .vl-events .vl-events-dialog-handle::before {
    content: "";
    position: absolute;
    top: 50%;
    left: 0;
    right: 0;
    height: 44px;
    transform: translateY(-50%);
    pointer-events: auto;
  }
  .vl-events .vl-events-dialog-handle::after {
    content: "";
    display: block;
    width: 36px;
    height: 4px;
    margin: 0 auto;
    border-radius: 2px;
    background: var(--ev-line-strong);
  }
  .vl-events .vl-events-dialog-handle:focus-visible { outline: none; }
  .vl-events .vl-events-dialog-handle:focus-visible::after { outline: 2px solid var(--ev-accent); outline-offset: 2px; }
  .vl-events .vl-events-dialog-head {
    min-height: 44px;
    height: 44px;
    padding: 0 8px 0 12px;
    border: 0;
  }
  .vl-events .vl-events-dialog-heading { display: flex; flex: 1 1 auto; align-items: baseline; gap: 6px; }
  .vl-events .vl-events-dialog-title { display: block; flex: 0 1 auto; min-width: 0; }
  .vl-events .vl-events-dialog-kinds { display: none; }
  .vl-events .vl-events-dialog-sub { flex: 0 0 auto; }
  .vl-events .vl-events-dialog-sub::before { content: "· "; }
  .vl-events .vl-events-detail-nav { display: none; }
  .vl-events .vl-events-dialog-head-actions .vl-icon-btn { width: 44px; height: 44px; min-height: 44px; }
  .vl-events .vl-events-dialog-body {
    gap: 0;
    padding: 0 0 calc(16px + env(safe-area-inset-bottom, 0px));
  }
  .vl-events .vl-events-detail-media { border-radius: 0; }
  .vl-events .vl-events-dialog-body > .vl-detail-list { padding: 12px 16px 0; }
  .vl-events .vl-events-dialog-body > .vl-detail-note { margin: 12px 16px 0; }
  .vl-events .vl-events-dialog-body > .vl-detail-analytics { margin: 12px 16px 0; }
  .vl-events .vl-events-dialog-body > .vl-detail-related { padding: 12px 16px 0; }
  .vl-events .vl-events-dialog-body > .vl-events-dialog-actions { padding: 12px 16px 0; }
  .vl-events .vl-events-dialog-actions .vl-button { width: 100%; min-height: 44px; }

}

@keyframes vl-events-spin { to { transform: rotate(360deg); } }
@keyframes vl-events-pulse { from { opacity: 0.72; } to { opacity: 1; } }
@keyframes vl-events-backdrop-in { from { opacity: 0.65; } }
@keyframes vl-events-dialog-in { from { opacity: 0.72; transform: translateY(10px) scale(0.985); } }
@keyframes vl-events-sheet-up { from { opacity: 0; transform: translateY(32px); } }
@keyframes vl-events-menu-in { from { opacity: 0; translate: 0 -4px; } }

@media (prefers-reduced-motion: reduce) {
  .vl-events *,
  .vl-events *::before,
  .vl-events *::after {
    animation: none !important;
    transition: none !important;
    scroll-behavior: auto !important;
  }
}
/* In-place event review player ------------------------------------------- */
.vl-events-review { position: relative; min-width: 0; margin: 0 0 10px; background: var(--ev-bg); }
.vl-events-review-stage {
  position: relative;
  width: 100%;
  aspect-ratio: 16 / 9;
  overflow: hidden;
  background: var(--ev-video-bg);
}
.vl-events-review-video {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  background: transparent;
  object-fit: contain;
  cursor: pointer;
}
.vl-events-review-name {
  position: absolute;
  z-index: 3;
  top: 8px;
  left: 8px;
  max-width: min(62%, 220px);
  padding: 2px 6px;
  overflow: hidden;
  border-radius: 6px;
  background: rgb(0 0 0 / 58%);
  color: #fff;
  font-size: 12px;
  font-weight: 550;
  line-height: 1.35;
  text-overflow: ellipsis;
  white-space: nowrap;
  pointer-events: none;
  backdrop-filter: blur(6px);
}
.vl-events-review-status {
  position: absolute;
  inset: 0;
  z-index: 2;
  display: grid;
  place-content: center;
  justify-items: center;
  gap: 4px;
  padding: 16px;
  background: rgb(0 0 0 / 58%);
  color: #fff;
  font-size: 12px;
  text-align: center;
}
.vl-events-review-status strong { font-size: 15px; font-weight: 620; }
.vl-events-review-controls {
  position: relative;
  display: flex;
  align-items: center;
  gap: 4px;
  min-height: 44px;
  padding: 0 8px;
  background: var(--ev-bg);
  border-bottom: 1px solid var(--ev-line-soft);
}
.vl-events-review-btn {
  position: relative;
  isolation: isolate;
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 44px;
  height: 44px;
  padding: 0;
  border: 0;
  border-radius: var(--ev-r-control);
  background: transparent;
  color: var(--ev-text);
  cursor: pointer;
}
.vl-events-review-btn:not(.vl-events-review-options-btn)::before {
  content: "";
  position: absolute;
  inset: 7px 4px;
  z-index: -1;
  border-radius: var(--ev-r-control);
  background: var(--ev-surface-2);
  pointer-events: none;
}
.vl-events-review-btn .vl-icon { width: 20px; height: 20px; }
.vl-events-review-options-btn .vl-icon { width: 19px; height: 19px; }
.vl-events-review-speed { width: 44px; min-width: 44px; font-size: 12px; font-weight: 550; }
.vl-events-review-clock {
  flex: none;
  padding: 0 2px;
  color: var(--ev-text);
  font-size: 12px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.vl-events-review-controls .vl-event-seek { --seek-accent:var(--ev-accent); --seek-text:var(--ev-text); --seek-surface:var(--ev-surface); }
.vl-events-review-controls .vl-events-review-btn::before { display:none; }
.vl-events-review-controls .vl-events-review-btn:hover { background:var(--ev-hover); }
.vl-events-review-status { pointer-events:none; }
.vl-events-review-options-wrap { position: relative; flex: none; display: flex; }
.vl-events-review-menu {
  position:absolute; z-index:8; right:0; bottom:calc(100% + 6px);
  display:flex; align-items:center; justify-content:center; gap:0; width:max-content; max-width:calc(100vw - 32px);
  padding:3px; border-radius:18px; background:var(--ev-float); color:var(--ev-text);
  box-shadow:var(--ev-shadow-float); backdrop-filter:blur(16px);
}
.vl-events-review-menu[hidden] { display:none; }
.vl-events-review-menu-item {
  display:grid; place-items:center; flex:none; width:44px; height:44px;
  padding:0; border:0; border-radius:var(--ev-r-control); background:transparent; color:var(--ev-text);
  text-decoration:none; cursor:pointer;
}
.vl-events-review-menu-item > span:not(.vl-icon) { display:none; }
.vl-events-review-menu-item:hover,
.vl-events-review-menu-item:focus-visible { background: var(--ev-hover); }
.vl-events-review-menu-item:focus-visible { outline: 2px solid var(--ev-accent); outline-offset: -2px; }
@media (max-width: 899px) {
  .vl-events .vl-events-review { margin-inline: 0; }
  .vl-events[data-reviewing="true"] .vl-events-review { position: sticky; top: 42px; z-index: 5; margin-bottom: 0; }
  .vl-events .vl-events-review-stage { margin-inline: 0; }
  .vl-events-review-controls { gap: 2px; padding: 0 6px; }
  .vl-events[data-reviewing="true"] .vl-events-toolbar { margin-bottom: 6px; }
}
/* Desktop investigation keeps video central and gives thumbnails the full
   width below it. The rail scrolls without moving the selected video. */
@media (min-width: 900px) {
  .vl-events .vl-events-surface { min-height: 0; }
  .vl-events .vl-events-day-title { background:var(--ev-surface); padding:4px 4px; }
  .vl-events .vl-events-grid {
    gap: 8px;
    grid-template-columns: repeat(auto-fill,minmax(max(300px,calc((100% - 40px)/6)),1fr));
  }
  .vl-events .vl-event-card {
    display:grid;
    grid-template-columns:minmax(0,1fr) auto;
    grid-template-areas:"image image" "meta time";
    gap:6px;
    padding:4px;
    border:1px solid transparent;
    border-radius:var(--ev-r-thumb);
    background:transparent;
  }
  .vl-events .vl-event-card:hover { background:var(--ev-hover); }
  .vl-events .vl-event-card.is-current { background:var(--ev-select); }
  .vl-events .vl-event-thumb { grid-area:image; border-radius:var(--ev-r-thumb); }
  .vl-events .vl-event-thumb img { object-fit:contain; }
  .vl-events .vl-event-copy { display:contents; }
  .vl-events .vl-event-copy-strong { grid-area:image; align-self:end; justify-self:start; z-index:1; margin:5px; padding:3px 4px; }
  .vl-events .vl-event-copy-strong:has(.vl-kind-motion:only-child) { display:none; }
  .vl-events .vl-event-meta { grid-area:meta; display:block; color:var(--ev-text); font-size:12px; font-weight:450; }
  .vl-events .vl-event-time { grid-area:image; z-index:1; align-self:end; justify-self:end; margin:5px; }
  .vl-events .vl-event-check { top:12px; right:12px; }
  .vl-events[data-reviewing="true"] {
    display:flex;
    flex-direction:column;
    align-items:stretch;
    gap:12px;
    height:calc(100dvh - 50px);
    min-height:0;
    overflow:hidden;
  }
  .vl-events[data-reviewing="true"] .vl-events-toolbar { flex:none; margin-bottom:0; }
  .vl-events[data-reviewing="true"] .vl-events-review {
    align-self:center; flex:none; width:min(100%, max(360px, calc((100dvh - 470px)*1.77778)));
    margin:0; border-radius:var(--ev-r-card); background:var(--ev-surface);
  }
  .vl-events[data-reviewing="true"] .vl-events-surface { flex:1 1 auto; display:flex; flex-direction:column; min-height:0; }
  .vl-events[data-reviewing="true"] .vl-events-surface-head { flex:none; }
  .vl-events[data-reviewing="true"] .vl-events-content { overflow-y:auto; min-height:0; overscroll-behavior-y:contain; }
  .vl-events-review-stage { border-radius:var(--ev-r-card) var(--ev-r-card) 0 0; }
  .vl-events-review-controls { background:var(--ev-surface); border-bottom:0; border-radius:0 0 var(--ev-r-card) var(--ev-r-card); }
}
/* Touch tablets keep complete hit targets even when desktop-width gallery rules apply. */
@media (min-width: 601px) and (max-width: 899px) and (pointer: coarse) {
  .vl-events .vl-events-toolbar .vl-tool-btn {
    width:44px; min-width:44px; height:44px; min-height:44px;
    background:transparent; border-radius:8px;
  }
  .vl-events .vl-events-toolbar .vl-tool-btn::before { display:block; inset:7px; }
}

.vl-events .vl-events-type-label { font-size:12px; }
.vl-events .vl-tool-btn:has(.vl-events-type-label) { width:auto; min-width:44px; padding-inline:8px; }


`;

const KIND_ICON_NAMES = new Set(["motion", "person", "vehicle", "animal", "lpr", "package"]);

/* Locale formatting: fixed British English, 24-hour clock with seconds. */
const timeFormatterSeconds = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});
const timeZoneName =
  (() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || "Local time";
    } catch {
      return "Local time";
    }
  })();

function timeLabel(ms, { seconds = true } = {}) {
  const date = new Date(ms);
  if (!Number.isFinite(date.getTime())) return "Unknown time";
  try {
    return timeFormatterSeconds.format(date);
  } catch {
    return "";
  }
}

function dayDate(ms, { weekday = true, year = "auto" } = {}) {
  const date = new Date(ms);
  if (!Number.isFinite(date.getTime())) return "Unknown date";
  const currentYear = new Date().getFullYear();
  const withYear =
    year === true || (year === "auto" && date.getFullYear() !== currentYear);
  try {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat("en-GB", {
        ...(weekday ? { weekday: "short" } : {}),
        day: "numeric",
        month: "short",
        ...(withYear ? { year: "numeric" } : {}),
      })
        .formatToParts(date)
        .filter((part) => part.type !== "literal")
        .map((part) => [part.type, part.value])
    );
    return [parts.weekday, parts.day, parts.month, parts.year].filter(Boolean).join(" ");
  } catch {
    return "";
  }
}

function dayHeading(ms, now = new Date()) {
  const date = new Date(ms);
  if (!Number.isFinite(date.getTime())) return "Unknown day";
  const dayStart = (value) => new Date(value.getFullYear(), value.getMonth(), value.getDate());
  const days = Math.round((dayStart(now) - dayStart(date)) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return dayDate(ms, { weekday: true });
}

const PRESET_OPTIONS = [
  { id: "today", label: "Today" },
  { id: "yesterday", label: "Yesterday" },
  { id: "24h", label: "Last 24 hours" },
  { id: "7d", label: "Last 7 days" },
  { id: "30d", label: "Last 30 days" },
  { id: "custom", label: "Custom range" },
];
const PRESET_IDS = new Set(PRESET_OPTIONS.map((option) => option.id));

function presetLabel(id) {
  const found = PRESET_OPTIONS.find((option) => option.id === id);
  return found ? found.label : "Today";
}

function startOfLocalDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function presetRange(preset, now) {
  if (preset === "today") {
    return { start_ms: startOfLocalDay(now).getTime(), end_ms: now.getTime() };
  }
  if (preset === "yesterday") {
    const midnight = startOfLocalDay(now).getTime();
    return {
      start_ms: new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime(),
      end_ms: midnight - 1,
    };
  }
  if (preset === "24h") {
    return { start_ms: now.getTime() - 24 * 3_600_000, end_ms: now.getTime() };
  }
  if (preset === "7d") {
    return { start_ms: now.getTime() - 7 * 86_400_000, end_ms: now.getTime() };
  }
  if (preset === "30d") {
    return { start_ms: now.getTime() - 30 * 86_400_000, end_ms: now.getTime() };
  }
  return null;
}

function parseLocalInputValue(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  const parsed = new Date(value);
  const ms = parsed.getTime();
  return Number.isFinite(ms) ? ms : null;
}

function toLocalInputValue(ms) {
  const date = new Date(ms);
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function customRangeFrom(startValue, endValue) {
  const start = parseLocalInputValue(startValue);
  const end = parseLocalInputValue(endValue);
  if (start === null || end === null) {
    return { error: "Enter both a start and end date and time." };
  }
  if (end < start) {
    return { error: "End time must follow start time." };
  }
  return { start_ms: start, end_ms: end };
}

function expiryToMs(value) {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n > 1e12 ? n : n * 1000;
}

function errorText(err) {
  if (err && typeof err.message === "string" && err.message.trim()) {
    return err.message.trim();
  }
  return "Something went wrong.";
}

function sameSelection(a, b) {
  if (a === null && b === null) return true;
  if (!Array.isArray(a) || !Array.isArray(b)) return false;
  if (a.length !== b.length) return false;
  const setA = new Set(a);
  return b.every((item) => setA.has(item));
}

function safeHttpUrl(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const base = typeof window !== "undefined" && window.location ? window.location.href : "https://localhost/";
    const url = new URL(value, base);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.href;
  } catch {
    return null;
  }
}

function storageGet(key) {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function storageSet(key, value) {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    window.localStorage.setItem(key, value);
  } catch {
    /* Browser-local persistence is optional. */
  }
}

function normalizeFilterFields(raw, fallbackPreset = "today") {
  const item = raw && typeof raw === "object" ? raw : {};
  let preset = typeof item.preset === "string" && PRESET_IDS.has(item.preset) ? item.preset : fallbackPreset;
  let customStart = typeof item.customStart === "string" ? item.customStart : "";
  let customEnd = typeof item.customEnd === "string" ? item.customEnd : "";
  const customValid =
    parseLocalInputValue(customStart) !== null &&
    parseLocalInputValue(customEnd) !== null &&
    parseLocalInputValue(customEnd) >= parseLocalInputValue(customStart);
  if (preset === "custom" && !customValid) {
    preset = fallbackPreset === "custom" ? "today" : fallbackPreset;
  }
  if (!customValid) {
    customStart = "";
    customEnd = "";
  }
  const label = typeof item.activeLabel === "string" && item.activeLabel.trim() ? item.activeLabel.trim() : null;
  const columns = item.columns === 1 || item.columns === 2 ? item.columns : null;
  return {
    preset,
    customStart,
    customEnd,
    activeLabel: label,
    columns,
  };
}

function loadStoredFilters() {
  const raw = storageGet(FILTER_STORAGE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    return normalizeFilterFields(parsed);
  } catch {
    return null;
  }
}

function ensureStyles(root) {
  if (typeof document === "undefined" || !root) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = EVENTS_CSS + EVENT_PLAYBAR_CSS;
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
  span.innerHTML = ICONS[name] || ICONS.tag;
  return span;
}

function setTestId(node, value) {
  node.setAttribute("data-testid", value);
  return node;
}

function asText(value) {
  return typeof value === "string" ? value : "";
}

function eventIdOf(ev) {
  if (!ev || ev.id === null || ev.id === undefined) return "";
  return String(ev.id);
}

function isRenderableEvent(ev) {
  if (!ev || typeof ev !== "object") return false;
  if (!eventIdOf(ev)) return false;
  return typeof ev.start_ms === "number" && Number.isFinite(ev.start_ms);
}

function eventLabels(ev) {
  const out = [];
  const seen = new Set();
  const add = (value) => {
    if (typeof value !== "string") return;
    const trimmed = value.trim();
    if (!trimmed) return;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(trimmed);
  };
  if (Array.isArray(ev.labels)) ev.labels.forEach(add);
  add(ev.event_type);
  return out;
}

function kindLabel(label) {
  if (typeof label !== "string" || !label.trim()) return "Other";
  const lower = label.trim().toLowerCase();
  if (KIND_LABELS[lower]) return lower === "lpr" ? "LPR" : KIND_LABELS[lower];
  return label.trim();
}

function kindIconName(label) {
  const lower = typeof label === "string" ? label.trim().toLowerCase() : "";
  return KIND_ICON_NAMES.has(lower) ? lower : "tag";
}

function eventKinds(ev) {
  const labels = eventLabels(ev);
  const lowered = labels.map((label) => label.toLowerCase());
  const specific = lowered.filter((label) => KNOWN_TYPE_SET.has(label) && label !== "motion");
  const chosen = specific.length ? specific : lowered.slice(0, 1);
  const out = [];
  for (const label of chosen.length ? chosen : ["tag"]) {
    const kind = KNOWN_TYPE_SET.has(label) || label === "tag" ? label : "tag";
    if (!out.includes(kind)) out.push(kind);
    if (out.length >= 3) break;
  }
  return out;
}

function kindIcon(kind) {
  const wrap = make("span", `vl-kind vl-kind-${kind}`);
  wrap.setAttribute("aria-hidden", "true");
  wrap.appendChild(icon(ICONS[kind] ? kind : "tag"));
  return wrap;
}

function cameraNameOf(ev) {
  const name = asText(ev.camera_name).trim();
  return name || "Unknown camera";
}

function formatDuration(ms) {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return null;
  const total = Math.round(ms / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  if (minutes > 0) return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
  return `${seconds}s`;
}

function localDayKey(ms) {
  const date = new Date(ms);
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * Create the Events view.
 * @param {object} client Videoloft client from the panel shell (W7).
 * @param {object} ctx Shared panel context from the shell (W7).
 * @returns {{element: HTMLElement, activate(): void, deactivate(): void, setSelection(uidds: string[]|null): void, refresh(): void, destroy(): void}}
 */
export function createEventsView(client, ctx = {}) {
  const now = new Date();
  const initialCameras = (() => {
    try {
      const selected = typeof ctx.getSelectedCameras === "function" ? ctx.getSelectedCameras() : null;
      return Array.isArray(selected) ? selected.slice() : null;
    } catch {
      return null;
    }
  })();

  const storedFilters = loadStoredFilters();
  const initialPreset = storedFilters ? storedFilters.preset : "today";
  const defaultStart = toLocalInputValue(startOfLocalDay(now).getTime());
  const defaultEnd = toLocalInputValue(now.getTime());
  const initialCustomStart =
    storedFilters && storedFilters.customStart ? storedFilters.customStart : defaultStart;
  const initialCustomEnd =
    storedFilters && storedFilters.customEnd ? storedFilters.customEnd : defaultEnd;
  const state = {
    loaded: false,
    loading: false,
    error: null,
    notice: null,
    events: [],
    truncated: false,
    labels: [],
    activeLabel: storedFilters ? storedFilters.activeLabel : null,
    preset: initialPreset,
    customStart: initialCustomStart,
    customEnd: initialCustomEnd,
    customOpen: initialPreset === "custom",
    customError: "",
    columns: storedFilters ? storedFilters.columns : null,
    selectedCameras: initialCameras,
    requestSeq: 0,
    dataVersion: 0,
    detailEventId: null,
    reviewEventId: null,
  };

  let destroyed = false;
  let active = false;
  let expiryTimer = null;
  const pendingThumbs = new Map();
  const thumbFailures = new Map();
  const expiryAttemptedAt = new Map();
  const thumbNodes = new Map();
  let detailThumb = null;
  let detailOpener = null;
  let detailKeydownHandler = null;
  let detailRequestSeq = 0;
  let reviewOpener = null;
  let reviewPlayer = null;
  let reviewRetried = false;
  let reviewGeneration = 0;
  let reviewTimeout = null;
  let reviewVideo = null;
  let reviewFrame = 0;
  let reviewSeek = null;
  let reviewEvent = null;
  let reviewStatus = null;
  let reviewKeydownHandler = null;
  let reviewPointerHandler = null;
  let unsubscribeCameras = null;
  let popover = null;

  const root = setTestId(make("section", "vl-events"), "events-view");
  root.setAttribute("aria-label", "Videoloft events");
  ensureStyles(root);

  /* Toolbar --------------------------------------------------------------- */
  const toolbar = setTestId(make("header", "vl-events-toolbar"), "event-filters");
  toolbar.setAttribute("aria-label", "Events controls");
  const controls = make("div", "vl-events-controls");
  controls.setAttribute("role", "toolbar");
  controls.setAttribute("aria-label", "Events controls");

  const cameraBtn = setTestId(make("button", "vl-tool-btn vl-events-camera-btn"), "camera-sidebar-toggle");
  cameraBtn.type = "button";
  cameraBtn.setAttribute("aria-label", "Choose cameras");
  cameraBtn.setAttribute("aria-controls", "vl-camera-sidebar");
  cameraBtn.setAttribute("aria-expanded", "false");
  cameraBtn.setAttribute("aria-haspopup", "dialog");
  cameraBtn.title = "Choose cameras";
  cameraBtn.appendChild(icon("camera"));
  cameraBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    if (ctx && typeof ctx.openSidebar === "function") {
      ctx.openSidebar();
    }
  });

  const dateBtn = setTestId(make("button", "vl-tool-btn"), "events-date-button");
  dateBtn.type = "button";
  dateBtn.setAttribute("aria-haspopup", "menu");
  dateBtn.setAttribute("aria-expanded", "false");
  dateBtn.appendChild(icon("calendar"));

  const typeBtn = setTestId(make("button", "vl-tool-btn"), "events-type-button");
  typeBtn.type = "button";
  typeBtn.appendChild(icon("filter"));

  const columnsBtn = setTestId(make("button", "vl-tool-btn vl-events-columns-btn"), "events-columns-button");
  columnsBtn.type = "button";
  columnsBtn.appendChild(icon("grid"));
  const columnsCount = make("span", "vl-tool-count", "2");
  columnsCount.setAttribute("aria-hidden", "true");
  columnsBtn.appendChild(columnsCount);

  const refreshBtn = setTestId(make("button", "vl-tool-btn"), "events-refresh");
  refreshBtn.hidden = true;
  refreshBtn.type = "button";
  refreshBtn.setAttribute("aria-label", "Refresh events");
  refreshBtn.title = "Refresh events";
  refreshBtn.appendChild(icon("refresh"));

  controls.append(cameraBtn, dateBtn, typeBtn, columnsBtn);
  toolbar.append(controls);

  /* Inline custom range panel --------------------------------------------- */
  const customForm = setTestId(make("form", "vl-events-custom"), "events-custom");
  customForm.noValidate = true;
  customForm.hidden = true;
  const customFields = make("div", "vl-events-custom-fields");
  const startField = make("label", "vl-events-field");
  startField.append(make("span", "", "From"));
  const startInput = setTestId(make("input"), "events-custom-start");
  startInput.type = "datetime-local";
  startInput.step = "1";
  startInput.value = state.customStart || defaultStart;
  startInput.setAttribute("aria-label", "Custom range start date and time");
  startField.appendChild(startInput);
  const endField = make("label", "vl-events-field");
  endField.append(make("span", "", "Until"));
  const endInput = setTestId(make("input"), "events-custom-end");
  endInput.type = "datetime-local";
  endInput.step = "1";
  endInput.value = state.customEnd || defaultEnd;
  endInput.setAttribute("aria-label", "Custom range end date and time");
  endField.appendChild(endInput);
  customFields.append(startField, endField);
  const customActions = make("div", "vl-events-custom-actions");
  const applyBtn = setTestId(make("button", "vl-button vl-button--primary", "Apply range"), "events-custom-apply");
  applyBtn.type = "submit";
  const customDoneBtn = setTestId(make("button", "vl-events-text-btn", "Done"), "events-custom-done");
  customDoneBtn.type = "button";
  customActions.append(applyBtn, customDoneBtn);
  const customErrorEl = setTestId(make("p", "vl-events-custom-error"), "events-custom-error");
  customErrorEl.setAttribute("role", "alert");
  customErrorEl.hidden = true;
  customForm.append(customFields, customActions, customErrorEl);

  /* Active filter chips ---------------------------------------------------- */

  /* Surface + gallery ------------------------------------------------------ */
  const surface = make("div", "vl-events-surface");
  const surfaceHead = make("div", "vl-events-surface-head");
  const title = setTestId(make("h2", "vl-events-title", "Events"), "events-title");
  const countEl = setTestId(make("span", "vl-events-count"), "events-count");
  surfaceHead.append(title, countEl);
  const statusEl = setTestId(make("div", "vl-events-status"), "events-status");
  statusEl.setAttribute("aria-live", "polite");
  const contentEl = make("div", "vl-events-content");
  surface.append(surfaceHead, statusEl, contentEl);

  /* Detail dialog backdrop (content built on open) -------------------------- */
  const detailEl = setTestId(make("div", "vl-events-detail"), "event-detail");
  detailEl.setAttribute("role", "dialog");
  detailEl.setAttribute("aria-modal", "true");
  detailEl.setAttribute("aria-labelledby", "vl-event-detail-title");
  detailEl.hidden = true;
  detailEl.addEventListener("click", (event) => {
    if (event.target === detailEl) closeDetail(true);
  });

  const reviewHost = setTestId(make("section", "vl-events-review"), "event-review");
  reviewHost.hidden = true;
  const srTitle = make("h1", "vl-visually-hidden", "Events");
  root.append(srTitle, toolbar, reviewHost, customForm, surface, detailEl);

  /* Focus helper: the panel lives in a ShadowRoot under Home Assistant, so
     document.activeElement is the host element rather than the focused
     control. Read the active element from the root that contains the view. */
  function activeEl() {
    try {
      const tree = root.getRootNode();
      if (tree && typeof tree === "object" && "activeElement" in tree) {
        return tree.activeElement;
      }
    } catch {
      /* fall through */
    }
    return typeof document !== "undefined" ? document.activeElement : null;
  }

  /* Storage helpers -------------------------------------------------------- */
  function persistFilters() {
    storageSet(
      FILTER_STORAGE_KEY,
      JSON.stringify({
        preset: state.preset,
        customStart: state.customStart,
        customEnd: state.customEnd,
        activeLabel: state.activeLabel,
        columns: state.columns,
      })
    );
  }

  /* Layout helpers --------------------------------------------------------- */
  function isSmallScreen() {
    if (typeof window === "undefined") return false;
    if (typeof window.matchMedia === "function") {
      return window.matchMedia("(max-width: 600px)").matches;
    }
    return window.innerWidth <= 600;
  }

  function phoneColumns() {
    if (!isSmallScreen()) return null;
    if (state.columns === 1 || state.columns === 2) return state.columns;
    const width =
      typeof window !== "undefined" && Number.isFinite(window.innerWidth)
        ? window.innerWidth
        : 390;
    return width < 380 ? 1 : 2;
  }

  /* Custom range UI -------------------------------------------------------- */
  function showCustomError(message) {
    state.customError = message || "";
    customErrorEl.textContent = state.customError;
    customErrorEl.hidden = !state.customError;
  }

  function renderCustomPanel() {
    const show = state.preset === "custom" && state.customOpen;
    if (show) {
      const focused = activeEl();
      if (focused !== startInput) {
        if (startInput.value !== state.customStart) startInput.value = state.customStart || defaultStart;
      }
      if (focused !== endInput) {
        if (endInput.value !== state.customEnd) endInput.value = state.customEnd || defaultEnd;
      }
    }
    customForm.hidden = !show;
  }

  /* Toolbar state ---------------------------------------------------------- */
  function updateToolbar() {
    const presetText = presetLabel(state.preset);
    dateBtn.dataset.active = state.preset !== "today" ? "true" : "false";
    dateBtn.setAttribute("aria-label", `Event date: ${presetText}`);
    dateBtn.title = `Event date: ${presetText}`;
    dateBtn.setAttribute("aria-expanded", popover && popover.type === "date" ? "true" : "false");

    const activeType = state.activeLabel ? kindLabel(state.activeLabel) : "All types";
    typeBtn.replaceChildren(icon(state.activeLabel ? kindIconName(state.activeLabel) : "filter"));
    typeBtn.dataset.active = state.activeLabel ? "true" : "false";
    typeBtn.setAttribute("aria-label", `Event type: ${activeType}`);
    typeBtn.title = `Event type: ${activeType} · Tap to change`;
    typeBtn.hidden = !state.activeLabel && eventTypeChoices().length <= 2;
    if (state.activeLabel && /^(motion|other)$/i.test(state.activeLabel)) {
      typeBtn.append(make("span", "vl-events-type-label", activeType));
    }

    const cols = phoneColumns() || 2;
    columnsCount.textContent = String(cols);
    const nextColumns = cols === 2 ? 1 : 2;
    const columnsLabel = nextColumns === 1 ? "Show one column" : "Show two columns";
    columnsBtn.setAttribute("aria-label", columnsLabel);
    columnsBtn.title = columnsLabel;

    const busy = state.loading || state.refreshing;
    refreshBtn.disabled = busy;
    refreshBtn.dataset.loading = busy ? "true" : "false";
    refreshBtn.setAttribute("aria-busy", busy ? "true" : "false");

    renderCustomPanel();
  }

  function resetAllFilters() {
    const nowDate = new Date();
    const range = presetRange("today", nowDate);
    state.preset = "today";
    state.customOpen = false;
    state.customStart = toLocalInputValue(range.start_ms);
    state.customEnd = toLocalInputValue(range.end_ms);
    state.customError = "";
    state.activeLabel = null;
    showCustomError("");
    persistFilters();
    updateToolbar();
    loadEvents();
  }

  /* Custom range handlers -------------------------------------------------- */
  startInput.addEventListener("input", () => {
    state.customStart = startInput.value;
    showCustomError("");
  });
  endInput.addEventListener("input", () => {
    state.customEnd = endInput.value;
    showCustomError("");
  });
  customDoneBtn.addEventListener("click", () => {
    state.customOpen = false;
    renderCustomPanel();
    try {
      dateBtn.focus();
    } catch {
      /* ignore */
    }
  });
  customForm.addEventListener("submit", (event) => {
    event.preventDefault();
    state.customStart = startInput.value;
    state.customEnd = endInput.value;
    const range = customRangeFrom(state.customStart, state.customEnd);
    if (range.error) {
      showCustomError(range.error);
      const target = parseLocalInputValue(state.customStart) === null ? startInput : endInput;
      try {
        target.focus();
      } catch {
        /* ignore */
      }
      return;
    }
    showCustomError("");
    state.preset = "custom";
    persistFilters();
    updateToolbar();
    loadEvents();
  });

  /* Menus and mobile sheets ------------------------------------------------ */
  function collectFocusable(container) {
    return Array.from(
      container.querySelectorAll(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
    ).filter((node) => !node.hidden && node.offsetParent !== null);
  }

  function trapTab(event, container) {
    if (event.key !== "Tab") return false;
    const focusable = collectFocusable(container);
    if (focusable.length === 0) {
      event.preventDefault();
      return true;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const focused = activeEl();
    if (event.shiftKey && (focused === first || !container.contains(focused))) {
      event.preventDefault();
      last.focus();
      return true;
    }
    if (!event.shiftKey && (focused === last || !container.contains(focused))) {
      event.preventDefault();
      first.focus();
      return true;
    }
    return false;
  }

  function closePopover(restoreFocus) {
    if (!popover) return;
    const info = popover;
    popover = null;
    if (info.keydown) document.removeEventListener("keydown", info.keydown, true);
    if (info.onResize) window.removeEventListener("resize", info.onResize);
    if (info.onScroll) window.removeEventListener("scroll", info.onScroll, true);
    info.layer.remove();
    updateToolbar();
    if (restoreFocus && info.opener && info.opener.isConnected) {
      try {
        info.opener.focus();
      } catch {
        /* ignore */
      }
    }
  }

  function placeMenu(menu, opener) {
    if (!menu || !opener) return;
    const rect = opener.getBoundingClientRect();
    const margin = 12;
    const gap = 6;
    menu.style.maxWidth = `${Math.max(160, window.innerWidth - margin * 2)}px`;
    const width = Math.min(menu.offsetWidth || 200, window.innerWidth - margin * 2);
    const left = Math.max(margin, Math.min(rect.left, window.innerWidth - width - margin));
    const maxBelow = Math.max(80, window.innerHeight - rect.bottom - gap - margin);
    const maxAbove = Math.max(80, rect.top - gap - margin);
    const needed = Math.min(480, menu.scrollHeight || 200);
    const flip = maxBelow < needed && maxAbove > maxBelow;
    const height = Math.min(480, flip ? maxAbove : maxBelow);
    menu.style.left = `${left}px`;
    menu.style.maxHeight = `${height}px`;
    menu.style.top = flip ? "auto" : `${rect.bottom + gap}px`;
    menu.style.bottom = flip ? `${window.innerHeight - rect.top + gap}px` : "auto";
  }

  function buildDateOption(id, label, selected, role) {
    const btn = setTestId(make("button", "vl-events-menu-option"), `events-preset-${id}`);
    btn.type = "button";
    btn.dataset.preset = id;
    btn.setAttribute("role", role);
    btn.setAttribute("aria-checked", selected ? "true" : "false");
    btn.append(make("span", "vl-events-menu-option-label", label));
    if (selected) {
      const check = make("span", "vl-menu-check");
      check.setAttribute("aria-hidden", "true");
      check.appendChild(icon("check"));
      btn.appendChild(check);
    }
    return btn;
  }

  function buildTypeOption(value, label, selected, role) {
    const btn = setTestId(make("button", "vl-events-menu-option"), "event-label-chip");
    btn.type = "button";
    btn.dataset.label = value === null ? "" : value;
    btn.setAttribute("role", role);
    btn.setAttribute("aria-checked", selected ? "true" : "false");
    btn.append(make("span", "vl-events-menu-option-label", label));
    if (selected) {
      const check = make("span", "vl-menu-check");
      check.setAttribute("aria-hidden", "true");
      check.appendChild(icon("check"));
      btn.appendChild(check);
    }
    return btn;
  }

  function chooseDatePreset(id) {
    const nowDate = new Date();
    if (id === "custom") {
      if (state.preset !== "custom") {
        const base = presetRange(state.preset, nowDate) || presetRange("today", nowDate);
        state.customStart = toLocalInputValue(base.start_ms);
        state.customEnd = toLocalInputValue(base.end_ms);
      } else if (!state.customStart || !state.customEnd) {
        const base = presetRange("today", nowDate);
        state.customStart = toLocalInputValue(base.start_ms);
        state.customEnd = toLocalInputValue(base.end_ms);
      }
      state.preset = "custom";
      state.customOpen = true;
      showCustomError("");
      persistFilters();
      closePopover(true);
      updateToolbar();
      try {
        startInput.focus();
      } catch {
        /* ignore */
      }
      return;
    }
    if (state.preset === id && !state.customOpen && !state.customError) {
      closePopover(true);
      return;
    }
    state.preset = id;
    state.customOpen = false;
    state.customError = "";
    showCustomError("");
    persistFilters();
    closePopover(true);
    updateToolbar();
    loadEvents();
  }

  function chooseTypeFilter(value) {
    const next = value === null || value === "" ? null : value;
    if (state.activeLabel === next) {
      closePopover(true);
      return;
    }
    state.activeLabel = next;
    persistFilters();
    closePopover(true);
    updateToolbar();
    loadEvents();
  }

  function openPopover(type, opener) {
    if (destroyed) return;
    closePopover(false);
    const sheet = isSmallScreen();
    const layer = setTestId(
      make("div", `vl-events-popover-layer${sheet ? "" : " vl-events-popover-layer--menu"}`),
      `events-${type}-popover`
    );
    const titleText = type === "date" ? "Event date" : "Event type";
    let container = null;
    let optionButtons = [];
    let sheetHandle = null;
    let closeBtn = null;

    if (sheet) {
      container = make("div", "vl-events-sheet");
      container.setAttribute("role", "dialog");
      container.setAttribute("aria-modal", "true");
      container.setAttribute("aria-labelledby", `vl-events-${type}-sheet-title`);
      sheetHandle = setTestId(make("button", "vl-sheet-handle"), `events-${type}-handle`);
      sheetHandle.type = "button";
      sheetHandle.setAttribute("aria-label", "Close");
      sheetHandle.addEventListener("click", () => closePopover(true));
      const head = make("div", "vl-events-sheet-head");
      const heading = make("h2", "vl-events-sheet-title", titleText);
      heading.id = `vl-events-${type}-sheet-title`;
      closeBtn = setTestId(make("button", "vl-sheet-close"), `events-${type}-close`);
      closeBtn.type = "button";
      closeBtn.setAttribute("aria-label", `Close ${titleText.toLowerCase()}`);
      closeBtn.title = "Close";
      closeBtn.appendChild(icon("close"));
      closeBtn.addEventListener("click", () => closePopover(true));
      head.append(heading, closeBtn);
      container.append(sheetHandle, head);
    } else {
      container = setTestId(make("div", "vl-events-menu"), `events-${type}-menu`);
    }

    const list = setTestId(make("div", "vl-events-menu-list"), `events-${type}-options`);
    list.setAttribute("role", "menu");
    list.setAttribute("aria-label", titleText);
    const optionRole = "menuitemradio";

    if (type === "date") {
      for (const option of PRESET_OPTIONS) {
        const btn = buildDateOption(option.id, option.label, state.preset === option.id, optionRole);
        btn.addEventListener("click", () => chooseDatePreset(option.id));
        optionButtons.push(btn);
        list.appendChild(btn);
      }
    } else {
      const activeKey = state.activeLabel ? state.activeLabel.toLowerCase() : "";
      const allBtn = buildTypeOption(null, "All types", activeKey === "", optionRole);
      allBtn.addEventListener("click", () => chooseTypeFilter(null));
      optionButtons.push(allBtn);
      list.appendChild(allBtn);
      const seen = new Set();
      const ordered = [];
      for (const label of state.labels) {
        if (typeof label !== "string" || !label.trim()) continue;
        const key = label.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        ordered.push(label);
      }
      ordered.sort((a, b) => {
        const ai = KNOWN_TYPES.indexOf(a.toLowerCase());
        const bi = KNOWN_TYPES.indexOf(b.toLowerCase());
        if (ai !== -1 && bi !== -1) return ai - bi;
        if (ai !== -1) return -1;
        if (bi !== -1) return 1;
        return 0;
      });
      for (const label of ordered) {
        const selected = activeKey !== "" && activeKey === label.toLowerCase();
        const btn = buildTypeOption(label, kindLabel(label), selected, optionRole);
        btn.addEventListener("click", () => chooseTypeFilter(label));
        optionButtons.push(btn);
        list.appendChild(btn);
      }
      if (ordered.length === 0) {
        const hint = setTestId(make("p", "vl-events-type-empty", "No event types were reported for this range."), "events-type-empty");
        list.appendChild(hint);
      }
    }

    container.appendChild(list);
    layer.appendChild(container);
    root.appendChild(layer);

    const info = { type, opener, layer, container, sheet, refs: { optionButtons }, keydown: null, onResize: null, onScroll: null };

    function focusOption(target) {
      if (target && target.isConnected) {
        try {
          target.focus();
        } catch {
          /* ignore */
        }
      }
    }

    const selectedOption =
      optionButtons.find((option) => option.getAttribute("aria-checked") === "true") || optionButtons[0];

    if (!sheet) {
      info.onResize = () => placeMenu(container, opener);
      info.onScroll = (event) => {
        if (container.contains(event.target instanceof Node ? event.target : null)) return;
        placeMenu(container, opener);
      };
      placeMenu(container, opener);
      window.addEventListener("resize", info.onResize);
      window.addEventListener("scroll", info.onScroll, true);
    }

    list.addEventListener("keydown", (event) => {
      if (!["ArrowDown", "ArrowUp", "Home", "End", "ArrowRight", "ArrowLeft"].includes(event.key)) return;
      const current = optionButtons.indexOf(activeEl());
      if (current < 0) return;
      event.preventDefault();
      let next = current;
      if (event.key === "ArrowDown" || event.key === "ArrowRight") next = (current + 1) % optionButtons.length;
      else if (event.key === "ArrowUp" || event.key === "ArrowLeft") next = (current - 1 + optionButtons.length) % optionButtons.length;
      else if (event.key === "Home") next = 0;
      else if (event.key === "End") next = optionButtons.length - 1;
      focusOption(optionButtons[next]);
    });

    info.keydown = (event) => {
      if (!popover || popover !== info) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closePopover(true);
        return;
      }
      if (event.key === "Tab") {
        if (sheet) {
          trapTab(event, container);
        } else {
          event.preventDefault();
          closePopover(true);
        }
      }
    };
    popover = info;
    layer.addEventListener("click", (event) => {
      if (event.target === layer) closePopover(true);
    });
    document.addEventListener("keydown", info.keydown, true);
    updateToolbar();
    focusOption(selectedOption);
  }

  dateBtn.addEventListener("click", () => {
    if (popover && popover.type === "date") {
      closePopover(true);
      return;
    }
    openPopover("date", dateBtn);
  });
  function eventTypeChoices() {
    const seen = new Set();
    const available = [...state.labels, state.activeLabel].filter(label => {
      if (typeof label !== "string" || !label.trim()) return false;
      const key = label.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    available.sort((a, b) => {
      const rank = key => {
        const i = KNOWN_TYPES.indexOf(key.toLowerCase());
        return i < 0 ? KNOWN_TYPES.length : i;
      };
      return rank(a) - rank(b);
    });
    return [null, ...available];
  }
  typeBtn.addEventListener("click", () => {
    const choices = eventTypeChoices();
    const current = choices.findIndex(label => (label || "").toLowerCase() === (state.activeLabel || "").toLowerCase());
    chooseTypeFilter(choices[(current + 1) % choices.length]);
  });
  columnsBtn.addEventListener("click", () => {
    const current = phoneColumns() || 2;
    state.columns = current === 2 ? 1 : 2;
    persistFilters();
    updateToolbar();
    renderContent();
  });

  /* Data helpers ----------------------------------------------------------- */
  function visibleEvents() {
    const activeLabel = state.activeLabel ? state.activeLabel.toLowerCase() : null;
    const list = state.events.filter((ev) => {
      if (!isRenderableEvent(ev)) return false;
      if (activeLabel) {
        const labels = eventLabels(ev).map((label) => label.toLowerCase());
        if (!labels.includes(activeLabel)) return false;
      }
      return true;
    });
    list.sort((a, b) => b.start_ms - a.start_ms);
    return list;
  }

  function renderableEventCount() {
    return state.events.filter(isRenderableEvent).length;
  }

  function updateCount(visibleCount) {
    if (state.loading && !state.events.length) {
      countEl.textContent = "";
    } else if (state.error) {
      countEl.textContent = "";
    } else if (state.truncated) {
      countEl.textContent = `${visibleCount}+ event${visibleCount === 1 ? "" : "s"}`;
    } else {
      countEl.textContent = `${visibleCount} event${visibleCount === 1 ? "" : "s"}`;
    }
  }

  function updateStatus() {
    statusEl.replaceChildren();
    const total = renderableEventCount();
    if (state.truncated && !state.loading && !state.error && total > 0) {
      statusEl.appendChild(
        setTestId(make("span", "", `Showing the newest ${total} events. Narrow the range for older events.`), "events-truncated")
      );
    }
  }

  function buildSkeleton() {
    const wrap = setTestId(make("div", "vl-events-loading"), "events-loading");
    wrap.setAttribute("role", "status");
    wrap.setAttribute("aria-busy", "true");
    wrap.appendChild(make("span", "vl-visually-hidden", "Loading events"));
    const groups = make("div", "vl-events-skeleton-groups");
    const group = make("div", "vl-events-skeleton-group");
    group.setAttribute("aria-hidden", "true");
    group.appendChild(make("div", "vl-skeleton-dayline"));
    const grid = make("div", "vl-events-skeleton-grid");
    const cols = phoneColumns();
    if (cols) grid.dataset.columns = String(cols);
    for (let i = 0; i < 8; i += 1) {
      grid.appendChild(make("span", "vl-skeleton-tile"));
    }
    group.appendChild(grid);
    groups.appendChild(group);
    wrap.appendChild(groups);
    return wrap;
  }

  function buildErrorState() {
    const wrap = setTestId(make("div", "vl-events-state vl-events-state--error"), "events-error");
    wrap.setAttribute("role", "alert");
    wrap.appendChild(make("strong", "vl-events-state-title", "Events unavailable"));
    wrap.appendChild(make("span", "vl-events-state-detail", state.error || "Something went wrong."));
    const retry = setTestId(make("button", "vl-button", "Try again"), "events-retry");
    retry.type = "button";
    retry.addEventListener("click", () => loadEvents());
    wrap.appendChild(retry);
    return wrap;
  }

  function buildEmptyState() {
    const wrap = setTestId(make("div", "vl-events-state vl-events-state--empty"), "events-empty");
    let title = "No events in this range";
    let detail = "Only events returned by Videoloft are shown.";
    if (state.notice) {
      detail = state.notice;
    } else if (state.activeLabel || (Array.isArray(state.selectedCameras) && state.selectedCameras.length > 0)) {
      detail = "No events match the current camera or type filters.";
    }
    wrap.appendChild(make("strong", "vl-events-state-title", title));
    wrap.appendChild(make("span", "vl-events-state-detail", detail));
    if (state.activeLabel) {
      const reset = setTestId(make("button", "vl-button", "Show all types"), "events-empty-reset-type");
      reset.type = "button";
      reset.addEventListener("click", () => {
        state.activeLabel = null;
        persistFilters();
        updateToolbar();
        loadEvents();
      });
      wrap.appendChild(reset);
    } else if (state.preset !== "today") {
      const reset = setTestId(make("button", "vl-button", "Show today"), "events-empty-reset-range");
      reset.type = "button";
      reset.addEventListener("click", () => resetAllFilters());
      wrap.appendChild(reset);
    }
    return wrap;
  }

  /* Thumbnails ------------------------------------------------------------- */
  function attachTileImage(img, ev, id) {
    const markLoaded = () => {
      img.classList.add("is-loaded");
      thumbFailures.delete(id);
    };
    img.addEventListener("load", markLoaded);
    img.addEventListener("error", () => {
      if (destroyed) return;
      handleThumbError(ev);
    });
    if (typeof ev.thumbnail_url === "string" && ev.thumbnail_url) {
      img.src = ev.thumbnail_url;
      if (img.complete && img.naturalWidth > 0) markLoaded();
    }
  }

  function makeFallback(text, hidden) {
    const fallback = make("span", "vl-event-thumb-fallback");
    fallback.hidden = Boolean(hidden);
    fallback.append(icon("image"), make("span", "vl-event-thumb-fallback-text", text));
    return fallback;
  }

  function buildTile(ev) {
    const id = eventIdOf(ev);
    const cameraName = cameraNameOf(ev);
    const labels = eventLabels(ev);
    const duration = formatDuration(ev.duration_ms);
    const clock = timeLabel(ev.start_ms);
    const kinds = eventKinds(ev);
    const tile = setTestId(make("button", "vl-event-card"), "event-tile");
    tile.type = "button";
    tile.dataset.eventId = id;
    const labelText = labels.join(", ");
    tile.setAttribute(
      "aria-label",
      `Open event from ${cameraName} at ${clock || "unknown time"} on ${dayDate(ev.start_ms)}` +
        `${labelText ? `, ${labelText}` : ""}${duration ? `, duration ${duration}` : ""}`
    );

    const thumb = make("span", "vl-event-thumb");
    const hasUrl = typeof ev.thumbnail_url === "string" && Boolean(ev.thumbnail_url);
    const fallback = makeFallback(hasUrl ? "Preview unavailable" : "No preview", hasUrl);
    let img = null;
    if (hasUrl) {
      img = document.createElement("img");
      img.alt = "";
      img.loading = "lazy";
      img.decoding = "async";
      attachTileImage(img, ev, id);
      thumb.appendChild(img);
      let nodes = thumbNodes.get(id);
      if (!nodes) {
        nodes = new Set();
        thumbNodes.set(id, nodes);
      }
      nodes.add(img);
    }
    thumb.appendChild(fallback);
    const check = make("span", "vl-event-check");
    check.setAttribute("aria-hidden", "true");
    check.appendChild(icon("check"));
    thumb.appendChild(check);

    const copy = make("span", "vl-event-copy");
    const strong = make("strong", "vl-event-copy-strong");
    const kindsEl = make("span", "vl-event-kinds");
    for (const kind of kinds) kindsEl.appendChild(kindIcon(kind));
    strong.appendChild(kindsEl);
    const meta = make("span", "vl-event-meta has-camera", cameraName);
    const timeEl = make("time", "vl-event-time", clock);
    try {
      timeEl.dateTime = new Date(ev.start_ms).toISOString();
    } catch {
      /* leave the visible time without a machine timestamp */
    }
    copy.append(strong, meta, timeEl);

    tile.append(thumb, copy);
    if (state.detailEventId === id || state.reviewEventId === id) {
      tile.classList.add("is-current");
      tile.setAttribute("aria-current", "true");
    }
    tile.addEventListener("click", () => openReview(ev, tile));
    return tile;
  }

  function groupEvents(list, referenceNow) {
    const groups = [];
    const byKey = new Map();
    for (const ev of list) {
      const key = localDayKey(ev.start_ms);
      let group = byKey.get(key);
      if (!group) {
        group = { key, title: dayHeading(ev.start_ms, referenceNow), events: [] };
        byKey.set(key, group);
        groups.push(group);
      }
      group.events.push(ev);
    }
    return groups;
  }

  function renderContent() {
    thumbNodes.clear();
    if (state.detailEventId === null) detailThumb = null;
    const visible = state.error || (state.loading && !state.events.length) ? [] : visibleEvents();
    updateCount(visible.length);
    updateStatus();
    contentEl.replaceChildren();

    if (state.error) {
      contentEl.appendChild(buildErrorState());
      return;
    }
    if (state.loading && !state.events.length) {
      contentEl.appendChild(buildSkeleton());
      return;
    }
    if (visible.length === 0) {
      contentEl.appendChild(buildEmptyState());
      return;
    }

    const gallery = setTestId(make("div", "vl-events-gallery"), "events-gallery");
    const referenceNow = new Date();
    for (const group of groupEvents(visible, referenceNow)) {
      const section = make("section", "vl-events-day");
      section.setAttribute("data-testid", "events-day");
      section.setAttribute("aria-label", group.title);
      const headingEl = make("h3", "vl-events-day-title", group.title);
      section.appendChild(headingEl);
      const grid = make("div", "vl-events-grid");
      const cols = phoneColumns();
      if (cols) grid.dataset.columns = String(cols);
      for (const ev of group.events) {
        const tile = buildTile(ev);
        grid.appendChild(tile);
        if (state.detailEventId === eventIdOf(ev)) detailOpener = tile;
      }
      section.appendChild(grid);
      gallery.appendChild(section);
    }
    contentEl.appendChild(gallery);
  }

  function render() {
    if (destroyed) return;
    updateToolbar();
    renderContent();
    if (state.detailEventId !== null && !state.events.some((ev) => eventIdOf(ev) === state.detailEventId)) {
      closeDetail(false);
    }
    if (state.reviewEventId !== null && !state.events.some((ev) => eventIdOf(ev) === state.reviewEventId)) {
      closeReview(false);
    }
  }

  function buildRequestParams(range) {
    const params = {
      start_ms: range.start_ms,
      end_ms: range.end_ms,
      limit: EVENTS_LIMIT,
    };
    if (Array.isArray(state.selectedCameras)) {
      params.camera_uidds = state.selectedCameras.slice();
    }
    if (state.activeLabel) {
      params.labels = [state.activeLabel];
    }
    return params;
  }

  async function loadEvents() {
    if (destroyed) return;
    let range;
    if (state.preset === "custom") {
      const custom = customRangeFrom(state.customStart, state.customEnd);
      if (custom.error) {
        state.events = [];
        state.loading = false;
        state.refreshing = false;
        state.loaded = true;
        state.error = null;
        state.truncated = false;
        state.notice = "Choose a start and end date and time, then select Apply range.";
        render();
        return;
      }
      range = custom;
    } else {
      range = presetRange(state.preset, new Date());
    }
    if (!range) range = presetRange("today", new Date());

    const seq = ++state.requestSeq;
    clearExpiryTimer();
    const hadEvents = state.events.length > 0;
    state.loading = !hadEvents;
    state.refreshing = hadEvents;
    state.error = null;
    state.notice = null;
    if (state.detailEventId !== null) closeDetail(false);
    if (state.reviewEventId !== null) closeReview(false);
    render();
    if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      /* keep the spinner static under reduced motion, CSS handles it */
    }

    try {
      const result = await client.getEvents(buildRequestParams(range));
      if (destroyed || seq !== state.requestSeq) return;
      const events = result && Array.isArray(result.events) ? result.events.slice() : [];
      const labels = result && Array.isArray(result.supported_labels)
        ? result.supported_labels.filter((label) => typeof label === "string" && label.trim())
        : [];
      const merged = state.labels.slice();
      for (const label of labels) {
        if (!merged.some((existing) => existing.toLowerCase() === label.toLowerCase())) {
          merged.push(label);
        }
      }
      state.labels = merged;
      state.events = events;
      state.truncated = Boolean(result && result.truncated === true);
      state.loading = false;
      state.refreshing = false;
      state.loaded = true;
      state.error = null;
      state.dataVersion += 1;
      thumbFailures.clear();
      expiryAttemptedAt.clear();
      render();
      scheduleExpiry();
    } catch (err) {
      if (destroyed || seq !== state.requestSeq) return;
      state.loading = false;
      state.refreshing = false;
      state.loaded = false;
      state.error = errorText(err);
      state.events = [];
      state.truncated = false;
      render();
    }
  }

  function markLoaded(imgNode, fallback) {
    imgNode.hidden = false;
    imgNode.classList.add("is-loaded");
    if (fallback) fallback.hidden = true;
  }

  function applyThumbUrl(ev) {
    const id = eventIdOf(ev);
    if (!ev || !id || typeof ev.thumbnail_url !== "string" || !ev.thumbnail_url) return;
    const nodes = thumbNodes.get(id);
    if (nodes) {
      for (const img of nodes) {
        if (!img.isConnected) continue;
        const fallback = img.nextElementSibling;
        const isFallback = fallback && fallback.classList.contains("vl-event-thumb-fallback");
        img.classList.remove("is-loaded");
        img.hidden = false;
        if (isFallback) fallback.hidden = true;
        if (img.src !== ev.thumbnail_url) img.src = ev.thumbnail_url;
        else markLoaded(img, isFallback ? fallback : null);
      }
    }
    if (detailThumb && detailThumb.eventId === id) {
      detailThumb.img.hidden = false;
      detailThumb.img.classList.remove("is-loaded");
      if (detailThumb.fallback) detailThumb.fallback.hidden = true;
      if (detailThumb.img.src !== ev.thumbnail_url) detailThumb.img.src = ev.thumbnail_url;
      else markLoaded(detailThumb.img, detailThumb.fallback);
    }
  }

  function markThumbFailed(ev, reason) {
    const id = eventIdOf(ev);
    const updateFallback = (img) => {
      img.hidden = true;
      img.classList.remove("is-loaded");
      const fallback = img.nextElementSibling;
      if (fallback && fallback.classList.contains("vl-event-thumb-fallback")) {
        fallback.hidden = false;
        const text = fallback.querySelector(".vl-event-thumb-fallback-text");
        if (text && reason) text.textContent = reason;
      }
    };
    const nodes = thumbNodes.get(id);
    if (nodes) {
      for (const img of nodes) {
        if (!img.isConnected) continue;
        updateFallback(img);
      }
    }
    if (detailThumb && detailThumb.eventId === id) {
      detailThumb.img.hidden = true;
      detailThumb.img.classList.remove("is-loaded");
      if (detailThumb.fallback) {
        detailThumb.fallback.hidden = false;
        const text = detailThumb.fallback.querySelector(".vl-event-thumb-fallback-text");
        if (text && reason) text.textContent = reason;
      }
    }
  }

  function requestThumbToken(ev, { silent = false } = {}) {
    const id = eventIdOf(ev);
    if (!id || destroyed) return Promise.resolve(false);
    if (pendingThumbs.has(id)) return pendingThumbs.get(id);
    const cameraUidd = asText(ev.camera_uidd);
    if (!cameraUidd) return Promise.resolve(false);
    const version = state.dataVersion;
    const promise = (async () => {
      try {
        const result = await client.mediaToken({
          kind: "event_thumbnail",
          camera_uidd: cameraUidd,
          event_id: id,
        });
        if (destroyed) return false;
        const url = result && typeof result.url === "string" ? result.url : "";
        if (!url) return false;
        const current = state.events.find((item) => eventIdOf(item) === id);
        if (!current) return false;
        if (version === state.dataVersion) {
          current.thumbnail_url = url;
          const expiresAt =
            result && typeof result.expires_at === "number" && Number.isFinite(result.expires_at)
              ? result.expires_at
              : null;
          current.thumbnail_expires_at = expiresAt;
          applyThumbUrl(current);
          scheduleExpiry();
          return true;
        }
        return false;
      } catch {
        return false;
      } finally {
        pendingThumbs.delete(id);
      }
    })();
    pendingThumbs.set(id, promise);
    return promise;
  }

  function handleThumbError(ev) {
    const id = eventIdOf(ev);
    if (!id || destroyed) return;
    const failures = (thumbFailures.get(id) || 0) + 1;
    thumbFailures.set(id, failures);
    if (failures > MAX_THUMB_FAILURES) {
      markThumbFailed(ev, "Preview unavailable");
      return;
    }
    if (!active || state.loading || state.error) {
      const current = state.events.find((item) => eventIdOf(item) === id);
      if (current) markThumbFailed(current, "Preview unavailable");
      return;
    }
    const versionAtError = state.dataVersion;
    requestThumbToken(ev).then((ok) => {
      if (destroyed || state.dataVersion !== versionAtError) return;
      if (!ok) {
        const current = state.events.find((item) => eventIdOf(item) === id);
        if (current) markThumbFailed(current, "Preview unavailable");
      }
    });
  }

  function clearExpiryTimer() {
    if (expiryTimer !== null) {
      clearTimeout(expiryTimer);
      expiryTimer = null;
    }
  }

  function clearTimers() {
    clearExpiryTimer();
  }

  function scheduleExpiry() {
    clearExpiryTimer();
    if (destroyed || !active || state.loading || state.error) return;
    const nowMs = Date.now();
    let soonest = null;
    const due = [];
    for (const ev of state.events) {
      if (!isRenderableEvent(ev)) continue;
      if (!ev.thumbnail_url) continue;
      const expiresMs = expiryToMs(ev.thumbnail_expires_at);
      if (expiresMs === null) continue;
      const target = expiresMs - THUMB_REFRESH_LEAD_MS;
      const lastAttempt = expiryAttemptedAt.get(eventIdOf(ev)) || 0;
      let when = target;
      if (when <= nowMs) {
        when = Math.max(target, lastAttempt + EXPIRY_RETRY_FLOOR_MS);
        if (when <= nowMs) when = nowMs;
      }
      due.push({ ev, when });
      if (soonest === null || when < soonest) soonest = when;
    }
    if (soonest === null) return;
    const delay = Math.min(Math.max(0, soonest - nowMs), 2_000_000_000);
    expiryTimer = setTimeout(() => {
      expiryTimer = null;
      if (destroyed || !active) return;
      const nowAtFire = Date.now();
      for (const item of due) {
        if (item.when > nowAtFire + 1000) continue;
        const id = eventIdOf(item.ev);
        if (pendingThumbs.has(id)) continue;
        expiryAttemptedAt.set(id, nowAtFire);
        requestThumbToken(item.ev);
      }
      scheduleExpiry();
    }, delay);
  }

  /* Event detail dialog ---------------------------------------------------- */
  function relatedEventsFor(ev) {
    const id = eventIdOf(ev);
    const cameraUidd = asText(ev.camera_uidd);
    if (!cameraUidd) return [];
    return state.events
      .filter((item) => {
        if (!isRenderableEvent(item)) return false;
        if (eventIdOf(item) === id) return false;
        return asText(item.camera_uidd) === cameraUidd;
      })
      .sort((a, b) => b.start_ms - a.start_ms)
      .slice(0, 4);
  }

  function currentVisibleOrder() {
    return visibleEvents();
  }

  function findVisibleNeighbours(ev) {
    const list = currentVisibleOrder();
    const id = eventIdOf(ev);
    const index = list.findIndex((item) => eventIdOf(item) === id);
    if (index < 0) return { previous: null, next: null, position: null };
    return {
      previous: index > 0 ? list[index - 1] : null,
      next: index < list.length - 1 ? list[index + 1] : null,
      position: `${index + 1} of ${list.length}`,
    };
  }

  function renderAnalytics(host, list) {
    if (!host) return false;
    host.replaceChildren();
    if (!Array.isArray(list) || list.length === 0) {
      host.hidden = true;
      return false;
    }
    const fieldMap = [
      ["license_plate", "Licence plate"],
      ["plate", "Licence plate"],
      ["make", "Make"],
      ["model", "Model"],
      ["color", "Colour"],
      ["colour", "Colour"],
      ["direction", "Direction"],
      ["confidence", "Confidence"],
    ];
    const rows = [];
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      for (const [key, label] of fieldMap) {
        const value = item[key];
        if (value === null || value === undefined) continue;
        if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") continue;
        const text = String(value).trim();
        if (!text) continue;
        if (rows.some((row) => row.label === label && row.value === text)) continue;
        rows.push({ label, value: text });
      }
    }
    if (rows.length === 0) {
      host.hidden = true;
      return false;
    }
    host.hidden = false;
    host.appendChild(make("h3", "vl-detail-analytics-title", "Vehicle analytics"));
    const dl = make("dl");
    for (const row of rows) {
      dl.append(make("dt", "", row.label), make("dd", "", row.value));
    }
    host.appendChild(dl);
    return true;
  }

  async function loadEventDetail(ev, id) {
    const cameraUidd = asText(ev.camera_uidd);
    if (!cameraUidd || typeof client.getEventDetail !== "function") return;
    const seq = ++detailRequestSeq;
    try {
      const result = await client.getEventDetail({ camera_uidd: cameraUidd, event_id: id });
      if (destroyed || seq !== detailRequestSeq || state.detailEventId !== id) return;
      const analyticsHost = detailEl.querySelector('[data-testid="event-detail-analytics-host"]');
      if (result && Array.isArray(result.vehicle_analytics)) {
        const shown = renderAnalytics(analyticsHost, result.vehicle_analytics);
        if (shown) {
          const genericNote = detailEl.querySelector('[data-testid="event-detail-analytics"]');
          if (genericNote) genericNote.hidden = true;
        }
      }
      const detailEvent = result && result.event && typeof result.event === "object" ? result.event : null;
      if (detailEvent) {
        const current = state.events.find((item) => eventIdOf(item) === id);
        if (current && typeof detailEvent.thumbnail_url === "string" && detailEvent.thumbnail_url && !current.thumbnail_url) {
          current.thumbnail_url = detailEvent.thumbnail_url;
          if (typeof detailEvent.thumbnail_expires_at === "number") {
            current.thumbnail_expires_at = detailEvent.thumbnail_expires_at;
          }
          applyThumbUrl(current);
        }
      }
    } catch {
      /* Detail metadata stays usable from the feed row. */
    }
  }

  /* In-place event player -------------------------------------------------- */
  function formatMediaClock(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
    const total = Math.floor(seconds);
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}:${String(s).padStart(2, "0")}`;
  }

  function destroyReviewPlayer() {
    reviewGeneration++;
    clearTimeout(reviewTimeout);
    reviewTimeout = null;
    if (reviewFrame) cancelAnimationFrame(reviewFrame);
    reviewFrame = 0;
    if (reviewPlayer) {
      try {
        reviewPlayer.pause?.();
        reviewPlayer.unload?.();
        reviewPlayer.detachMediaElement?.();
        reviewPlayer.destroy?.();
      } catch {
        /* ignore player cleanup errors */
      }
      reviewPlayer = null;
    }
    if (reviewVideo) {
      try {
        reviewVideo.pause();
        reviewVideo.removeAttribute("src");
        reviewVideo.load();
      } catch {
        /* ignore */
      }
    }
  }

  function setReviewStatus(title, detail) {
    if (!reviewStatus) return;
    if (!title) {
      reviewStatus.hidden = true;
      reviewStatus.replaceChildren();
      return;
    }
    reviewStatus.hidden = false;
    reviewStatus.replaceChildren(
      make("strong", "", title),
      detail ? make("span", "", detail) : document.createTextNode("")
    );
  }

  function updateReviewControls() {
    if (!reviewHost || reviewHost.hidden || !reviewVideo) return;
    const playBtn = reviewHost.querySelector('[data-testid="event-review-play"]');
    const seek = reviewHost.querySelector('[data-testid="event-review-seek"]');
    const clock = reviewHost.querySelector('[data-testid="event-review-clock"]');
    const duration = Number.isFinite(reviewVideo.duration) && reviewVideo.duration > 0
      ? reviewVideo.duration
      : Math.max(0, ((reviewEvent && (reviewEvent.end_ms || reviewEvent.start_ms)) - (reviewEvent?.start_ms || 0)) / 1000);
    const current = Number.isFinite(reviewVideo.currentTime) ? reviewVideo.currentTime : 0;
    if (clock) {
      clock.firstChild.textContent = formatMediaClock(current);
      clock.lastChild.textContent = ` / ${duration > 0 ? formatMediaClock(duration) : "--:--"}`;
    }
    reviewSeek?.update(current,duration,!reviewVideo.paused&&!reviewVideo.ended,Boolean(safeRecordingUrl(reviewEvent?.clip_url) && Number.isFinite(reviewVideo.duration) && reviewVideo.duration>0));
    if (playBtn) {
      const playing = !reviewVideo.paused && !reviewVideo.ended;
      const label = playing ? "Pause video" : "Play video";
      if (playBtn.getAttribute("aria-label") !== label) {
        playBtn.replaceChildren(eventPlayerIcon(playing ? "pause" : "play"));
        playBtn.setAttribute("aria-label", label);
      }
      playBtn.disabled = !safeRecordingUrl(reviewEvent?.clip_url);
    }
  }

  async function startReviewPlayback(ev, { retried = false } = {}) {
    if (!reviewHost || reviewHost.hidden) return;
    destroyReviewPlayer();
    const run = reviewGeneration;
    const current = () => !destroyed && run === reviewGeneration && state.reviewEventId === eventIdOf(ev);
    setReviewStatus("", "");
    reviewRetried = retried;
    if (!ev || !safeRecordingUrl(ev.clip_url)) {
      setReviewStatus(
        "Playback unavailable for this event",
        "No clip was saved for this event."
      );
      updateReviewControls();
      return;
    }
    if (!reviewVideo) return;
    reviewVideo.muted = true;
    reviewVideo.playbackRate = 1;
    if (typeof ev.thumbnail_url === "string" && ev.thumbnail_url) {
      reviewVideo.setAttribute("poster", ev.thumbnail_url);
    } else {
      reviewVideo.removeAttribute("poster");
    }
    setReviewStatus("Loading video", "");
    let lib;
    try {
      lib = await loadRecordingDecoder(ev.clip_url);
    } catch {
      if (!current()) return;
      setReviewStatus("Playback unavailable", "Tap play to try again.");
      updateReviewControls();
      return;
    }
    if (!current()) return;
    try {
      const player = createRecordingPlayer(lib, ev.clip_url);
      reviewPlayer = player;
      player.attachMediaElement(reviewVideo);
      const fail = () => {
        if (!current()) return;
        destroyReviewPlayer();
        if (!reviewRetried) {
          setReviewStatus("Loading video", "");
          void refreshReviewClip(eventIdOf(ev));
        } else {
          setReviewStatus("Playback unavailable", "Tap play to try again.");
          updateReviewControls();
        }
      };
      player.on(lib.Events?.ERROR || "error", fail);
      reviewVideo.addEventListener("error", fail, { once: true });
      reviewVideo.addEventListener("playing", () => {
        if (!current()) return;
        clearTimeout(reviewTimeout);
        reviewTimeout = null;
        setReviewStatus("", "");
      }, { once: true });
      reviewTimeout = setTimeout(fail, 20000);
      player.load();
      await Promise.resolve(player.play()).catch((error) => {
        if (!current()) return;
        if (error?.name === "NotAllowedError") {
          clearTimeout(reviewTimeout);
          reviewTimeout = null;
          setReviewStatus("Tap play to start", "");
        } else if (error?.name !== "AbortError") fail();
      });
    } catch {
      if (current()) {
        destroyReviewPlayer();
        setReviewStatus("Playback unavailable", "Tap play to try again.");
      }
    }
    updateReviewControls();
  }

  async function refreshReviewClip(eventId) {
    const run = reviewGeneration;
    if (!client || typeof client.getEvents !== "function") return;
    let range;
    if (state.preset === "custom") {
      const custom = customRangeFrom(state.customStart, state.customEnd);
      if (custom.error) return;
      range = custom;
    } else {
      range = presetRange(state.preset, new Date());
    }
    if (!range) return;
    try {
      const result = await client.getEvents(buildRequestParams(range));
      if (destroyed || run !== reviewGeneration || state.reviewEventId !== eventId) return;
      const rows = result && Array.isArray(result.events) ? result.events : [];
      const fresh = rows.find((row) => eventIdOf(row) === eventId);
      if (fresh) {
        state.events = state.events.map((row) => (eventIdOf(row) === eventId ? fresh : row));
        reviewEvent = fresh;
        await startReviewPlayback(fresh, { retried: true });
        return;
      }
      destroyReviewPlayer();
      setReviewStatus("Playback unavailable", "This clip could not be played.");
      updateReviewControls();
    } catch {
      if (destroyed || run !== reviewGeneration || state.reviewEventId !== eventId) return;
      destroyReviewPlayer();
      setReviewStatus("Playback unavailable", "Tap play to try again.");
      updateReviewControls();
    }
  }

  function toggleReviewPlayback() {
    if (!reviewVideo || !safeRecordingUrl(reviewEvent?.clip_url)) return;
    if (!reviewPlayer) { void startReviewPlayback(reviewEvent); return; }
    if (!reviewVideo.paused) { reviewPlayer.pause?.(); return; }
    const run = reviewGeneration;
    Promise.resolve(reviewPlayer.play?.()).catch((error) => {
      if (run !== reviewGeneration || error?.name === "AbortError") return;
      setReviewStatus("Playback unavailable", "Tap play to try again.");
      destroyReviewPlayer();
    });
    updateReviewControls();
  }

  function closeReviewOptionsMenu(restoreFocus = false) {
    if (!reviewHost) return;
    const menu = reviewHost.querySelector('[data-testid="event-review-menu"]');
    const btn = reviewHost.querySelector('[data-testid="event-review-options"]');
    if (!menu || menu.hidden) return;
    menu.hidden = true;
    if (btn) {
      btn.setAttribute("aria-expanded", "false");
      btn.replaceChildren(eventPlayerIcon("options"));
      if (restoreFocus && typeof btn.focus === "function") {
        try {
          btn.focus({ preventScroll: true });
        } catch {
          /* ignore */
        }
      }
    }
  }

  function openReview(ev, openerEl) {
    const id = eventIdOf(ev);
    if (!id) return;
    if (state.detailEventId !== null) closeDetail(false);
    state.reviewEventId = id;
    reviewEvent = ev;
    reviewOpener = openerEl || null;
    root.dataset.reviewing = "true";
    reviewHost.hidden = false;
    reviewHost.replaceChildren();
    const cameraName = cameraNameOf(ev);
    const srHeading = setTestId(
      make("h2", "vl-visually-hidden", `${cameraName} event clip, ${dayDate(ev.start_ms)} ${timeLabel(ev.start_ms)}`),
      "event-review-title"
    );
    srHeading.id = "vl-event-review-heading";
    reviewHost.setAttribute("aria-labelledby", srHeading.id);

    const stage = setTestId(make("div", "vl-events-review-stage"), "event-review-stage");
    const video = setTestId(make("video", "vl-events-review-video"), "event-review-video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "metadata";
    video.setAttribute("playsinline", "");
    video.setAttribute("muted", "");
    video.setAttribute("aria-label", `Event clip for ${cameraName}, ${dayDate(ev.start_ms)} ${timeLabel(ev.start_ms)}`);
    video.tabIndex = 0;
    reviewVideo = video;
    reviewStatus = setTestId(make("div", "vl-events-review-status"), "event-review-status");
    reviewStatus.hidden = true;
    const nameOverlay = setTestId(make("span", "vl-events-review-name", cameraName), "event-review-name");
    stage.append(video, reviewStatus, nameOverlay);

    const controls = make("div", "vl-events-review-controls");
    const backBtn = setTestId(make("button", "vl-events-review-btn vl-events-review-back"), "event-review-back");
    backBtn.type = "button";
    backBtn.setAttribute("aria-label", "Back to events");
    backBtn.title = "Back to events";
    backBtn.appendChild(eventPlayerIcon("back"));
    backBtn.addEventListener("click", () => closeReview(true));

    const playBtn = setTestId(make("button", "vl-events-review-btn"), "event-review-play");
    playBtn.type = "button";
    playBtn.setAttribute("aria-label", "Play video");
    playBtn.appendChild(eventPlayerIcon("play"));
    playBtn.addEventListener("click", () => {
      toggleReviewPlayback();
    });

    const seek = setTestId(make("input", "vl-events-review-seek"), "event-review-seek");
    seek.disabled = true;
    seek.setAttribute("aria-label", "Seek video");
    reviewSeek = createEventSeek(seek, seconds => {
      if(reviewVideo && Number.isFinite(reviewVideo.duration) && reviewVideo.duration>0)reviewVideo.currentTime=seconds;
    });
    const thisSeek=reviewSeek;
    thisSeek.setMarkers(ev.smart_markers,ev.start_ms);
    const clock = setTestId(make("span", "vl-events-review-clock"), "event-review-clock");
    clock.append(document.createTextNode("0:00"),make("span","vl-event-clock-total"," / --:--"));
    const speedBtn = setTestId(make("button", "vl-events-review-btn vl-events-review-speed", "1×"), "event-review-speed");
    speedBtn.type = "button";
    speedBtn.setAttribute("aria-label", "Playback speed: 1×");
    speedBtn.title = "Playback speed";
    const speeds = [1, 2, 4, 8, 16, 0.5];
    let speedIndex = 0;
    speedBtn.addEventListener("click", () => {
      speedIndex = (speedIndex + 1) % speeds.length;
      const rate = speeds[speedIndex];
      if (reviewVideo) reviewVideo.playbackRate = rate;
      speedBtn.textContent = `${rate}×`;
      speedBtn.setAttribute("aria-label", `Playback speed: ${rate}×`);
    });

    const optionsWrap = make("div", "vl-events-review-options-wrap");
    const optionsBtn = setTestId(make("button", "vl-events-review-btn vl-events-review-options-btn"), "event-review-options");
    optionsBtn.type = "button";
    optionsBtn.setAttribute("aria-label", "More options");
    optionsBtn.title = "More options";
    optionsBtn.setAttribute("aria-haspopup", "menu");
    optionsBtn.setAttribute("aria-expanded", "false");
    optionsBtn.appendChild(eventPlayerIcon("options"));
    const menu = setTestId(make("div", "vl-events-review-menu"), "event-review-menu");
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "Clip options");
    menu.hidden = true;
    menu.addEventListener("click", (event) => event.stopPropagation());

    const muteBtn = setTestId(make("button", "vl-events-review-menu-item"), "event-review-mute");
    muteBtn.type = "button";
    muteBtn.setAttribute("role", "menuitem");
    muteBtn.setAttribute("aria-label", "Unmute video");
    const syncMuteItem = () => {
      if (!reviewVideo) return;
      muteBtn.replaceChildren(
        eventPlayerIcon(reviewVideo.muted ? "mute" : "sound"),
        make("span", "", reviewVideo.muted ? "Unmute" : "Mute")
      );
      muteBtn.setAttribute("aria-label", reviewVideo.muted ? "Unmute video" : "Mute video");
    };
    syncMuteItem();
    muteBtn.addEventListener("click", () => {
      if (!reviewVideo) return;
      reviewVideo.muted = !reviewVideo.muted;
      syncMuteItem();
      closeReviewOptionsMenu(true);
    });
    menu.appendChild(muteBtn);

    if (safeRecordingUrl(ev.clip_url)) {
      const download = setTestId(make("a", "vl-events-review-menu-item"), "event-review-download");
      download.setAttribute("role", "menuitem");
      const url = safeRecordingUrl(ev.clip_url);
      download.href = `${url}${url.includes("?") ? "&" : "?"}download=1`;
      const safeId = String(id).replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "clip";
      download.setAttribute("download", `videoloft-${safeId}.${recordingExtension(url)}`);
      download.setAttribute("aria-label", "Download clip");
      download.title = "Download clip";
      download.append(eventPlayerIcon("download"), make("span", "", "Download clip"));
      download.addEventListener("click", () => closeReviewOptionsMenu());
      menu.appendChild(download);
    }

    const fullBtn = setTestId(make("button", "vl-events-review-menu-item"), "event-review-fullscreen");
    fullBtn.type = "button";
    fullBtn.setAttribute("role", "menuitem");
    fullBtn.setAttribute("aria-label", "Fullscreen video");
    fullBtn.title = "Fullscreen";
    fullBtn.append(eventPlayerIcon("fullscreen"), make("span", "", "Fullscreen"));
    fullBtn.addEventListener("click", () => {
      closeReviewOptionsMenu();
      try {
        if (document.fullscreenElement) document.exitFullscreen?.();
        else reviewHost.requestFullscreen?.();
      } catch {
        /* ignore unsupported fullscreen */
      }
    });
    menu.appendChild(fullBtn);

    const infoBtn = setTestId(make("button", "vl-events-review-menu-item"), "event-review-info");
    infoBtn.type = "button";
    infoBtn.setAttribute("role", "menuitem");
    infoBtn.setAttribute("aria-label", "Event details");
    infoBtn.title = "Event details";
    infoBtn.append(eventPlayerIcon("info"), make("span", "", "Event details"));
    infoBtn.addEventListener("click", () => {
      closeReviewOptionsMenu();
      openDetail(ev, optionsBtn);
    });
    menu.appendChild(infoBtn);
    optionsWrap.append(optionsBtn, menu);

    optionsBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      const opening = menu.hidden;
      menu.hidden = !opening;
      optionsBtn.setAttribute("aria-expanded", opening ? "true" : "false");
      optionsBtn.replaceChildren(eventPlayerIcon(opening ? "close" : "options"));
      if (opening) {
        const firstItem = menu.querySelector("button, a");
        if (firstItem && typeof firstItem.focus === "function") {
          try {
            firstItem.focus({ preventScroll: true });
          } catch {
            /* ignore */
          }
        }
      }
    });

    controls.append(backBtn, playBtn, thisSeek.shell, clock, speedBtn, optionsWrap);

    reviewHost.append(srHeading, stage, controls);
    reviewKeydownHandler = (event) => {
      if (state.reviewEventId === null || state.detailEventId !== null) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        const openMenu = reviewHost.querySelector('[data-testid="event-review-menu"]');
        if (openMenu && !openMenu.hidden) {
          closeReviewOptionsMenu(true);
          return;
        }
        closeReview(true);
      }
    };
    document.addEventListener("keydown", reviewKeydownHandler, true);
    reviewPointerHandler = (event) => {
      if (state.reviewEventId === null || !reviewHost || reviewHost.hidden) return;
      const openMenu = reviewHost.querySelector('[data-testid="event-review-menu"]');
      if (!openMenu || openMenu.hidden) return;
      const wrap = reviewHost.querySelector(".vl-events-review-options-wrap");
      if (!wrap) return;
      const path = typeof event.composedPath === "function" ? event.composedPath() : [];
      if (path.includes(wrap) || wrap.contains(event.target)) return;
      closeReviewOptionsMenu();
    };
    document.addEventListener("pointerdown", reviewPointerHandler, true);
    video.addEventListener("timeupdate", updateReviewControls);
    video.addEventListener("durationchange", updateReviewControls);
    video.addEventListener("loadedmetadata", updateReviewControls);
    const animateSeek = () => {
      reviewFrame = 0;
      if (reviewVideo !== video || video.paused || video.ended || reviewHost.hidden) return;
      if (Number.isFinite(video.duration) && video.duration > 0) {
        thisSeek.update(video.currentTime,video.duration,true,true);
      }
      reviewFrame = requestAnimationFrame(animateSeek);
    };
    video.addEventListener("play", () => {
      updateReviewControls();
      if (!reviewFrame) reviewFrame = requestAnimationFrame(animateSeek);
    });
    video.addEventListener("pause", () => {
      if (reviewFrame) cancelAnimationFrame(reviewFrame);
      reviewFrame = 0;
      updateReviewControls();
    });
    video.addEventListener("ended", updateReviewControls);
    stage.addEventListener("click", toggleReviewPlayback);
    video.addEventListener("keydown",event=>{
      if(event.key===" "||event.key==="Enter"){event.preventDefault();toggleReviewPlayback();}
    });

    renderContent();
    requestAnimationFrame(() => {
      try {
        root.scrollIntoView({ block: "start" });
      } catch {
        /* ignore */
      }
      backBtn.focus({ preventScroll: true });
    });
    void startReviewPlayback(ev);
    if (typeof client?.getEventDetail === "function" && ev.camera_uidd) {
      void client.getEventDetail({camera_uidd:ev.camera_uidd,event_id:id}).then(result=>{
        if(destroyed || state.reviewEventId!==id || reviewSeek!==thisSeek || reviewHost.hidden)return;
        thisSeek.setMarkers(result?.event?.smart_markers,ev.start_ms);
      }).catch(()=>{});
    }
  }

  function closeReview(restoreFocus = true) {
    if (state.reviewEventId === null && reviewHost.hidden) return;
    if (reviewKeydownHandler) {
      document.removeEventListener("keydown", reviewKeydownHandler, true);
      reviewKeydownHandler = null;
    }
    if (reviewPointerHandler) {
      document.removeEventListener("pointerdown", reviewPointerHandler, true);
      reviewPointerHandler = null;
    }
    const opener = reviewOpener;
    const closedId = state.reviewEventId;
    destroyReviewPlayer();
    reviewVideo = null;
    reviewSeek = null;
    reviewStatus = null;
    reviewEvent = null;
    state.reviewEventId = null;
    reviewOpener = null;
    reviewRetried = false;
    reviewHost.hidden = true;
    reviewHost.replaceChildren();
    reviewHost.removeAttribute("aria-labelledby");
    delete root.dataset.reviewing;
    if (!destroyed) renderContent();
    if (restoreFocus) {
      const target = opener && opener.isConnected ? opener : findTileForEvent(closedId);
      if (target && typeof target.focus === "function") {
        try {
          target.focus({ preventScroll: true });
        } catch {
          /* ignore */
        }
      }
    }
  }

  function openDetail(ev, openerEl) {
    const id = eventIdOf(ev);
    if (!id) return;
    const cameraName = cameraNameOf(ev);
    const labels = eventLabels(ev);
    const kinds = eventKinds(ev);
    const duration = formatDuration(ev.duration_ms);
    const clock = timeLabel(ev.start_ms);
    const dateStamp = `${dayDate(ev.start_ms)}, ${clock}`;
    let neighbours = findVisibleNeighbours(ev);

    if (state.detailEventId !== null && state.detailEventId !== id) {
      const previous = state.detailEventId;
      const prevTile = detailOpener && detailOpener.isConnected ? detailOpener : null;
      if (prevTile && prevTile.dataset && prevTile.dataset.eventId === previous) {
        prevTile.classList.remove("is-current");
        prevTile.removeAttribute("aria-current");
      }
    }
    state.detailEventId = id;
    detailOpener = openerEl || null;
    if (detailOpener) {
      detailOpener.classList.add("is-current");
      detailOpener.setAttribute("aria-current", "true");
    }
    detailEl.replaceChildren();

    const dialog = make("div", "vl-events-dialog");
    const handle = setTestId(make("button", "vl-events-dialog-handle"), "event-detail-handle");
    handle.type = "button";
    handle.setAttribute("aria-label", "Close event playback");
    handle.addEventListener("click", () => closeDetail(true));

    const dialogHeader = make("div", "vl-events-dialog-head");
    const headingWrap = make("div", "vl-events-dialog-heading");
    const headingEl = setTestId(make("h2", "vl-events-dialog-title"), "event-detail-title");
    headingEl.id = "vl-event-detail-title";
    const kindsEl = make("span", "vl-events-dialog-kinds");
    kindsEl.setAttribute("aria-hidden", "true");
    for (const kind of kinds) kindsEl.appendChild(kindIcon(kind));
    headingEl.append(kindsEl, make("span", "", cameraName));
    const subEl = setTestId(make("span", "vl-events-dialog-sub", dateStamp), "event-detail-sub");
    headingWrap.append(headingEl, subEl);
    const headActions = make("div", "vl-events-dialog-head-actions");

    const nav = make("div", "vl-events-detail-nav");
    const prevBtn = setTestId(make("button", "vl-icon-btn"), "event-detail-prev");
    prevBtn.type = "button";
    prevBtn.setAttribute("aria-label", "Previous event");
    prevBtn.title = "Newer event (Shift+←)";
    prevBtn.appendChild(icon("newer"));
    prevBtn.disabled = !neighbours.previous;
    prevBtn.addEventListener("click", () => {
      if (neighbours.previous) openDetail(neighbours.previous, findTileForEvent(eventIdOf(neighbours.previous)) || detailOpener);
    });
    const nextBtn = setTestId(make("button", "vl-icon-btn"), "event-detail-next");
    nextBtn.type = "button";
    nextBtn.setAttribute("aria-label", "Next event");
    nextBtn.title = "Older event (Shift+→)";
    nextBtn.appendChild(icon("older"));
    nextBtn.disabled = !neighbours.next;
    nextBtn.addEventListener("click", () => {
      if (neighbours.next) openDetail(neighbours.next, findTileForEvent(eventIdOf(neighbours.next)) || detailOpener);
    });
    nav.append(prevBtn, nextBtn);

    const cameraUidd = asText(ev.camera_uidd);
    let liveBtn = null;
    if (cameraUidd && typeof ctx.openCamera === "function") {
      liveBtn = setTestId(make("button", "vl-icon-btn"), "event-detail-live");
      liveBtn.type = "button";
      liveBtn.setAttribute("aria-label", "Live now");
      liveBtn.title = "Live now: open this camera";
      liveBtn.appendChild(icon("live"));
      liveBtn.addEventListener("click", () => {
        closeDetail(false);
        try {
          ctx.openCamera(cameraUidd);
        } catch {
          /* the Live tab remains usable if the shell cannot focus the camera */
        }
      });
    }
    const closeBtn = setTestId(make("button", "vl-icon-btn vl-events-dialog-close"), "event-detail-close");
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", "Close event playback");
    closeBtn.title = "Close (Esc)";
    closeBtn.appendChild(icon("close"));
    closeBtn.addEventListener("click", () => closeDetail(true));
    if (liveBtn) headActions.appendChild(liveBtn);
    headActions.append(nav, closeBtn);
    dialogHeader.append(headingWrap, headActions);

    const body = make("div", "vl-events-dialog-body");

    const media = setTestId(make("div", "vl-events-detail-media"), "event-detail-image");
    const hasUrl = typeof ev.thumbnail_url === "string" && Boolean(ev.thumbnail_url);
    const mediaFallback = makeFallback(hasUrl ? "Preview unavailable" : "No preview", hasUrl);
    let detailImg = null;
    if (hasUrl) {
      detailImg = document.createElement("img");
      detailImg.alt = `Event thumbnail from ${cameraName}`;
      detailImg.decoding = "async";
      detailImg.addEventListener("load", () => {
        detailImg.classList.add("is-loaded");
        thumbFailures.delete(id);
      });
      detailImg.addEventListener("error", () => {
        if (destroyed) return;
        handleThumbError(ev);
      });
      detailImg.src = ev.thumbnail_url;
      if (detailImg.complete && detailImg.naturalWidth > 0) detailImg.classList.add("is-loaded");
      media.appendChild(detailImg);
      detailThumb = {
        eventId: id,
        img: detailImg,
        fallback: mediaFallback,
      };
    } else {
      detailThumb = null;
    }
    media.appendChild(mediaFallback);

    const list = make("dl", "vl-detail-list");
    const addRow = (label, value, testId) => {
      const dt = make("dt", "", label);
      const dd = make("dd", "", value);
      if (testId) setTestId(dd, testId);
      list.append(dt, dd);
      return dd;
    };
    const timeRow = addRow("Time", dateStamp, "event-detail-time");
    try {
      timeRow.dataset.timestamp = new Date(ev.start_ms).toISOString();
    } catch {
      /* ignore invalid timestamp formatting */
    }
    addRow("Time zone", timeZoneName, "event-detail-timezone");
    addRow("Camera", cameraName, "event-detail-camera");
    if (duration) addRow("Duration", duration, "event-detail-duration");
    const labelsRow = addRow("Labels", "", "event-detail-labels");
    if (labels.length > 0) {
      const chipRow = make("span", "vl-detail-labels");
      for (const label of labels) {
        const chip = make("span", "vl-detail-label");
        chip.appendChild(kindIcon(kindIconName(label)));
        chip.appendChild(make("span", "", kindLabel(label)));
        chipRow.appendChild(chip);
      }
      labelsRow.appendChild(chipRow);
    } else {
      labelsRow.textContent = "No labels reported";
    }

    body.append(media, list);

    const analyticsHost = setTestId(make("section", "vl-detail-analytics"), "event-detail-analytics-host");
    analyticsHost.hidden = true;
    body.appendChild(analyticsHost);

    if (ev.has_analytics === true) {
      const analyticsNote = setTestId(make("p", "vl-detail-note"), "event-detail-analytics");
      analyticsNote.append(icon("info"), make("span", "", "Analytics data is reported for this event."));
      body.appendChild(analyticsNote);
    }

    const playbackNote = setTestId(make("p", "vl-detail-note"), "event-detail-playback-note");
    playbackNote.append(
      icon("info"),
      make(
        "span",
        "",
        "Recorded clip playback is available in Timeline when Videoloft returns a clip for this event."
      )
    );
    body.appendChild(playbackNote);

    const related = relatedEventsFor(ev);
    if (related.length > 0) {
      const relatedSection = setTestId(make("section", "vl-detail-related"), "event-detail-related");
      relatedSection.setAttribute("aria-label", `More events from ${cameraName}`);
      relatedSection.appendChild(make("h3", "vl-detail-related-title", `More from ${cameraName}`));
      const relatedList = make("div", "vl-detail-related-list");
      for (const other of related) {
        const otherId = eventIdOf(other);
        const row = setTestId(make("button", "vl-detail-related-row"), "event-detail-related-item");
        row.type = "button";
        row.dataset.eventId = otherId;
        const otherClock = timeLabel(other.start_ms);
        row.setAttribute(
          "aria-label",
          `Open event from ${cameraNameOf(other)} at ${otherClock} on ${dayDate(other.start_ms)}`
        );
        const thumbWrap = make("span", "vl-detail-related-thumb");
        if (typeof other.thumbnail_url === "string" && other.thumbnail_url) {
          const mini = document.createElement("img");
          mini.alt = "";
          mini.decoding = "async";
          mini.addEventListener("load", () => mini.classList.add("is-loaded"));
          mini.src = other.thumbnail_url;
          if (mini.complete && mini.naturalWidth > 0) mini.classList.add("is-loaded");
          thumbWrap.appendChild(mini);
        } else {
          thumbWrap.appendChild(icon("image"));
        }
        const otherCopy = make("span", "vl-detail-related-copy");
        const otherStrong = make("strong");
        otherStrong.appendChild(kindIcon(eventKinds(other)[0] || "tag"));
        otherStrong.appendChild(make("span", "", otherClock));
        const otherMeta = make(
          "span",
          "vl-detail-related-meta",
          `${dayDate(other.start_ms)}${eventLabels(other).length ? ` · ${eventLabels(other).map(kindLabel).join(", ")}` : ""}`
        );
        otherCopy.append(otherStrong, otherMeta);
        row.append(thumbWrap, otherCopy);
        row.addEventListener("click", () => {
          const tile = findTileForEvent(otherId);
          openDetail(other, tile || detailOpener);
        });
        relatedList.appendChild(row);
      }
      relatedSection.appendChild(relatedList);
      body.appendChild(relatedSection);
    }

    const actions = make("div", "vl-events-dialog-actions");
    const recordingUrl = safeHttpUrl(ev.recording_url);
    if (recordingUrl) {
      const link = setTestId(make("a", "vl-button", "Open recording in Videoloft"), "event-detail-recording");
      link.href = recordingUrl;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.appendChild(icon("external"));
      link.addEventListener("click", (event) => {
        if (typeof ctx.openUrl === "function") {
          event.preventDefault();
          try {
            ctx.openUrl(recordingUrl);
          } catch {
            try {
              window.open(recordingUrl, "_blank", "noopener");
            } catch {
              /* ignore popup failure; link remains available */
            }
          }
        }
      });
      actions.appendChild(link);
    }
    body.appendChild(actions);

    dialog.append(handle, dialogHeader, body);
    detailEl.replaceChildren(dialog);
    detailEl.hidden = false;

    detailRequestSeq += 1;
    loadEventDetail(ev, id);

    detailKeydownHandler = (event) => {
      if (state.detailEventId === null) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        closeDetail(true);
        return;
      }
      if (event.key === "PageUp" || (event.shiftKey && event.key === "ArrowLeft")) {
        if (neighbours.previous) {
          event.preventDefault();
          openDetail(neighbours.previous, findTileForEvent(eventIdOf(neighbours.previous)) || detailOpener);
        }
        return;
      }
      if (event.key === "PageDown" || (event.shiftKey && event.key === "ArrowRight")) {
        if (neighbours.next) {
          event.preventDefault();
          openDetail(neighbours.next, findTileForEvent(eventIdOf(neighbours.next)) || detailOpener);
        }
        return;
      }
      trapTab(event, detailEl);
    };
    document.addEventListener("keydown", detailKeydownHandler, true);
    const smallScreen =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(max-width: 760px)").matches
        : false;
    try {
      if (smallScreen) handle.focus();
      else closeBtn.focus();
    } catch {
      /* ignore focus failures */
    }
  }

  function findTileForEvent(id) {
    if (!id) return null;
    return contentEl.querySelector(`[data-testid="event-tile"][data-event-id="${CSS.escape(id)}"]`);
  }

  function closeDetail(restoreFocus) {
    if (state.detailEventId === null && detailEl.hidden) return;
    if (detailKeydownHandler) {
      document.removeEventListener("keydown", detailKeydownHandler, true);
      detailKeydownHandler = null;
    }
    detailRequestSeq += 1;
    const opener = detailOpener;
    if (opener && opener.isConnected) {
      opener.classList.remove("is-current");
      opener.removeAttribute("aria-current");
    }
    state.detailEventId = null;
    detailThumb = null;
    detailEl.hidden = true;
    detailEl.replaceChildren();
    detailOpener = null;
    if (restoreFocus && opener && opener.isConnected) {
      try {
        opener.focus();
      } catch {
        /* ignore */
      }
    }
  }

  /* Selection, refresh and lifecycle --------------------------------------- */
  function onCamerasChanged(selection) {
    if (destroyed) return;
    const next = Array.isArray(selection) ? selection.slice() : null;
    if (sameSelection(state.selectedCameras, next)) return;
    state.selectedCameras = next;
    if (state.detailEventId !== null) closeDetail(false);
    if (state.reviewEventId !== null) closeReview(false);
    loadEvents();
  }

  refreshBtn.addEventListener("click", () => {
    if (!state.loading && !state.refreshing) loadEvents();
  });

  function onWindowResize() {
    if (destroyed) return;
    if (popover && popover.sheet !== isSmallScreen()) {
      closePopover(true);
    } else if (popover && !popover.sheet && popover.container) {
      placeMenu(popover.container, popover.opener);
    }
    updateToolbar();
    if (state.events.length > 0 && !state.loading && !state.error) renderContent();
  }
  if (typeof window !== "undefined") window.addEventListener("resize", onWindowResize);

  if (typeof ctx.onCamerasChanged === "function") {
    try {
      const off = ctx.onCamerasChanged(onCamerasChanged);
      if (typeof off === "function") unsubscribeCameras = off;
    } catch {
      unsubscribeCameras = null;
    }
  }

  updateToolbar();
  renderContent();

  return {
    element: root,
    activate() {
      if (destroyed) return;
      active = true;
      if (!state.loaded && !state.loading) {
        return loadEvents();
      }
      scheduleExpiry();
    },
    deactivate() {
      active = false;
      clearTimers();
      if (state.detailEventId !== null) closeDetail(false);
      if (state.reviewEventId !== null) closeReview(false);
      closePopover(false);
    },
    setSelection(uidds) {
      if (destroyed) return;
      const next = Array.isArray(uidds) ? uidds.slice() : null;
      if (sameSelection(state.selectedCameras, next)) return;
      state.selectedCameras = next;
      if (state.detailEventId !== null) closeDetail(false);
      return loadEvents();
    },
    refresh() {
      if (destroyed) return;
      return loadEvents();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      active = false;
      state.requestSeq += 1;
      detailRequestSeq += 1;
      clearTimers();
      closePopover(false);
      closeDetail(false);
      if (state.reviewEventId !== null) closeReview(false);
      if (typeof window !== "undefined") window.removeEventListener("resize", onWindowResize);
      if (typeof unsubscribeCameras === "function") {
        try {
          unsubscribeCameras();
        } catch {
          /* ignore */
        }
      }
      unsubscribeCameras = null;
      pendingThumbs.clear();
      thumbNodes.clear();
      root.remove();
    },
  };
}
