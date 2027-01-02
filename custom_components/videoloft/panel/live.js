import { EVENT_PLAYBAR_CSS, createEventSeek, eventPlayerIcon } from "./event-playbar.js?v=1";
import { loadRecordingDecoder, createRecordingPlayer, safeRecordingUrl, recordingExtension } from "./recording-player.js?v=2";
/**
 * Live cameras view for the native Videoloft Home Assistant panel.
 *
 * Live streams start automatically only while the Live view is active, the
 * document is visible, and a tile is near the viewport (or a camera is focused
 * and online). Tiles release their stream lease when scrolled away, paused by
 * the viewer, hidden, focused elsewhere, deactivated or destroyed. Thumbnails
 * are signed URLs from `get_state` and are refreshed through `media_token`;
 * they never request a live session.
 */

import { createLivePlayer } from "./player.js?v=6";
import { createIcon } from "./styles.js?v=6";

const HEARTBEAT_MS = 10000;
const LIVE_RETRY_DELAYS = [1000, 2000, 4000, 8000, 15000];
const THUMB_REFRESH_MARGIN_MS = 5000;
const THUMB_RETRY_BASE_MS = 10000;
const THUMB_ERROR_THROTTLE_MS = 5000;
const THUMB_RETRY_MAX_MS = 60000;
const MAX_TIMEOUT_MS = 2147483000;
const OUT_OF_VIEW_RELEASE_MS = 260;
const OBSERVER_MARGIN = "160px 0px";
const FOCUS_ACTIVITY_LIMIT = 30;
const LAYOUT_STORAGE_KEY = "videoloft-live-layout";
const QUALITY_STORAGE_KEY = "videoloft-live-quality";
const ORDER_STORAGE_KEY = "videoloft-live-order";
const NAMES_STORAGE_KEY = "videoloft-live-names";
const LIVE_STYLE_ID = "vl-live-styles";

const LIVE_CSS = `
.vl-live {
  --lv-bg: var(--vl-bg, var(--primary-background-color, #f4f4f4));
  --lv-surface: var(--vl-surface, var(--card-background-color, var(--ha-card-background, #ffffff)));
  --lv-surface-2: var(--vl-surface-2, color-mix(in oklab, var(--lv-surface) 96%, var(--lv-text)));
  --lv-surface-3: var(--vl-surface-3, color-mix(in oklab, var(--lv-surface) 91%, var(--lv-text)));
  --lv-text: var(--vl-text, var(--primary-text-color, #212121));
  --lv-text-2: var(--vl-text-2, var(--secondary-text-color, #5c5c5c));
  --lv-text-3: var(--vl-text-3, var(--disabled-text-color, #8a8a8a));
  --lv-line: var(--vl-line, var(--divider-color, color-mix(in oklab, var(--lv-text) 12%, transparent)));
  --lv-line-soft: var(--vl-line-soft, color-mix(in oklab, var(--lv-text) 5%, transparent));
  --lv-line-strong: var(--vl-line-strong, color-mix(in oklab, var(--lv-line) 84%, var(--lv-text)));
  --lv-float-solid: var(--vl-float-solid, var(--lv-surface));
  --lv-float: var(--vl-float, color-mix(in oklab, var(--lv-float-solid) 92%, transparent));
  --lv-hover: var(--vl-hover, color-mix(in oklab, var(--lv-text) 5%, transparent));
  --lv-press: var(--vl-press, color-mix(in oklab, var(--lv-text) 9%, transparent));
  --lv-select: var(--vl-select, color-mix(in oklab, var(--lv-text) 8%, transparent));
  --lv-accent: var(--vl-accent, var(--primary-color, var(--accent-color, #03a9f4)));
  --lv-on-accent: var(--vl-on-accent, var(--text-primary-color, #ffffff));
  --lv-accent-soft: var(--vl-accent-soft, color-mix(in oklab, var(--lv-accent) 16%, transparent));
  --lv-live: var(--vl-success, var(--success-color, #2e7d32));
  --lv-warn: var(--vl-warning, var(--warning-color, #ea8600));
  --lv-bad: var(--vl-error, var(--error-color, #c62828));
  --lv-bad-surface: var(--vl-error-surface, color-mix(in oklab, var(--lv-bad) 16%, transparent));
  --lv-bad-text: var(--vl-bad);

  /* Video stays dark in every theme: overlays use fixed black and white. */
  --lv-video: var(--vl-video-bg, #000000);
  --lv-on-video: var(--vl-overlay-fg, #ffffff);
  --lv-on-video-2: rgb(255 255 255 / 78%);
  --lv-video-scrim-soft: rgb(0 0 0 / 45%);
  --lv-video-scrim: rgb(0 0 0 / 58%);
  --lv-video-scrim-strong: rgb(0 0 0 / 72%);
  --lv-scrim: var(--vl-scrim, rgb(0 0 0 / 52%));

  /* Geometry: controls 8, cards 12, thumbnails 10, sheets 18; chips are
     compact rounded squares. */
  --lv-r-sm: 6px;
  --lv-r-control: 8px;
  --lv-r-thumb: 10px;
  --lv-r-card: 12px;
  --lv-r-sheet: 18px;
  --lv-r-pill: 9px;
  --lv-r-round: 999px;
  --lv-h-control: 32px;
  --lv-h-pagebar: 42px;
  --lv-h-tool: 36px;
  --lv-h-touch: 44px;
  --lv-fs-2xs: 12px;
  --lv-fs-xs: 12px;
  --lv-fs-sm: 13px;
  --lv-fs-md: 15px;
  --lv-fs-lg: 17px;
  --lv-fw-body: 450;
  --lv-fw-label: 550;
  --lv-fw-head: 620;
  --lv-ease: var(--vl-ease, cubic-bezier(0.32, 0.72, 0, 1));
  --lv-dur-fast: var(--vl-dur-fast, 120ms);
  --lv-dur: var(--vl-dur, 170ms);
  --lv-dur-slow: var(--vl-dur-slow, 220ms);
  --lv-shadow-float: var(--vl-shadow-float, 0 14px 32px -18px rgb(0 0 0 / 62%), 0 2px 10px -4px rgb(0 0 0 / 26%), 0 0 0 1px var(--lv-line));
  --lv-shadow-chip: 0 4px 16px rgb(0 0 0 / 35%);
  --lv-chip-fill: color-mix(in oklab, var(--lv-text) 5%, transparent);
  --lv-chip-line: color-mix(in oklab, var(--lv-text) 14%, transparent);
  --lv-quiet-fill: color-mix(in oklab, var(--lv-text) 6%, transparent);
  --lv-focus-w: min(100%, calc((100dvh - 184px) * 16 / 9));
  --lv-wall-gap: 6px;

  position: relative;
  display: flex;
  flex-direction: column;
  width: 100%;
  min-width: 0;
  margin: 0;
  padding: 0;
  gap: 0;
  color: var(--lv-text);
  font-family: var(--vl-font, var(--ha-font-family-body, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif));
  font-size: var(--lv-fs-sm);
  font-weight: var(--lv-fw-body);
  line-height: 1.4;
  -webkit-font-smoothing: antialiased;
  text-size-adjust: 100%;
}
.vl-live *,
.vl-live *::before,
.vl-live *::after {
  box-sizing: border-box;
}
.vl-live [hidden] {
  display: none !important;
}
.vl-live button,
.vl-live input,
.vl-live select,
.vl-live textarea {
  font: inherit;
  color: inherit;
}
.vl-live button {
  -webkit-tap-highlight-color: transparent;
}
.vl-live :is(button, a, input, select, textarea, [tabindex]):focus-visible {
  outline: 2px solid var(--lv-accent);
  outline-offset: 2px;
}
.vl-live .vl-sr-only {
  position: absolute !important;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
  border: 0;
}
.vl-live svg {
  display: block;
  flex: none;
}
.vl-live .vl-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
}

/* Toolbar ---------------------------------------------------------------- */
.vl-live > .vl-live-toolbar:not(.vl-shell-toolbar) {
  display: none !important;
}
:is(.vl-live, .vl-header-actions) .vl-live-toolbar {
  position: sticky;
  top: 0;
  z-index: 14;
  display: flex;
  flex: none;
  align-items: center;
  gap: 6px;
  box-sizing: border-box;
  height: var(--lv-h-pagebar);
  min-height: var(--lv-h-pagebar);
  max-height: var(--lv-h-pagebar);
  padding: 4px 8px;
  overflow-x: auto;
  overflow-y: visible;
  overscroll-behavior-x: contain;
  scrollbar-width: none;
  background: var(--lv-bg);
  border-bottom: 1px solid var(--lv-line);
}
:is(.vl-live, .vl-header-actions) .vl-live-toolbar::-webkit-scrollbar {
  display: none;
}
.vl-live[data-view="focus"] .vl-live-toolbar,
.vl-live[data-presenting="true"] .vl-live-toolbar,
.vl-live:fullscreen .vl-live-toolbar {
  display: none;
}
:is(.vl-live, .vl-header-actions) .vl-live-toolbar-end {
  display: flex;
  align-items: center;
  flex: none;
  gap: 2px;
  margin-left: auto;
}
:is(.vl-live, .vl-header-actions) .vl-live-toolbar-filters {
  display: flex;
  flex: 0 0 auto;
  min-width: 0;
}
:is(.vl-live, .vl-header-actions) .vl-live-strip {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 4px;
  min-width: 0;
  overflow: visible;
}
:is(.vl-live, .vl-header-actions) .vl-live-tool {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-width: 30px;
  height: 30px;
  min-height: 30px;
  padding: 0 8px;
  border: 0;
  border-radius: var(--lv-r-control);
  background: transparent;
  color: var(--lv-text-2);
  font-size: var(--lv-fs-sm);
  font-weight: var(--lv-fw-label);
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transition:
    background-color var(--lv-dur-fast) var(--lv-ease),
    color var(--lv-dur-fast) var(--lv-ease);
}
:is(.vl-live, .vl-header-actions) .vl-live-tool:hover:not(:disabled) {
  background: var(--lv-hover);
  color: var(--lv-text);
}
:is(.vl-live, .vl-header-actions) .vl-live-tool:active:not(:disabled) {
  background: var(--lv-press);
}
:is(.vl-live, .vl-header-actions) .vl-live-tool[aria-pressed="true"],
:is(.vl-live, .vl-header-actions) .vl-live-tool[aria-expanded="true"] {
  background: var(--lv-hover);
  color: var(--lv-text);
}
:is(.vl-live, .vl-header-actions) .vl-live-tool:disabled {
  opacity: 0.35;
  cursor: default;
}
:is(.vl-live, .vl-header-actions) .vl-live-tool svg {
  width: 18px;
  height: 18px;
  stroke-width: 1.6;
}
:is(.vl-live, .vl-header-actions) .vl-live-tool-label {
  font-size: var(--lv-fs-sm);
}
:is(.vl-live, .vl-header-actions) .vl-live-tool--cameras {
  gap: 7px;
  padding: 0 10px 0 8px;
}
:is(.vl-live, .vl-header-actions) .vl-live-chip {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 4px;
  height: 30px;
  min-height: 30px;
  padding: 0 8px;
  border: 1px solid var(--lv-chip-line);
  border-radius: var(--lv-r-control);
  background: var(--lv-quiet-fill);
  color: var(--lv-text);
  font-size: var(--lv-fs-xs);
  font-weight: var(--lv-fw-label);
  line-height: 1;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
  transition:
    background-color var(--lv-dur-fast) var(--lv-ease),
    border-color var(--lv-dur-fast) var(--lv-ease),
    color var(--lv-dur-fast) var(--lv-ease),
    scale var(--lv-dur-fast) var(--lv-ease);
}
:is(.vl-live, .vl-header-actions) .vl-live-chip:hover:not(:disabled) {
  background: var(--lv-hover);
  color: var(--lv-text);
}
:is(.vl-live, .vl-header-actions) .vl-live-chip:active:not(:disabled) {
  background: var(--lv-press);
  scale: 0.97;
}
:is(.vl-live, .vl-header-actions) .vl-live-chip:is([data-active], [aria-expanded="true"]) {
  border-color: transparent;
  background: var(--lv-select);
  color: var(--lv-text);
}
:is(.vl-live, .vl-header-actions) .vl-live-chip svg {
  width: 15px;
  height: 15px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.6;
  stroke-linecap: round;
  stroke-linejoin: round;
}
:is(.vl-live, .vl-header-actions) .vl-live-chip--menu {
  max-width: 44vw;
}
:is(.vl-live, .vl-header-actions) .vl-live-chip--menu > svg:last-child {
  width: 14px;
  height: 14px;
  opacity: 0.7;
  transition: rotate var(--lv-dur-fast) ease-out;
}
:is(.vl-live, .vl-header-actions) .vl-live-chip--menu[aria-expanded="true"] > svg:last-child {
  rotate: 180deg;
}
:is(.vl-live, .vl-header-actions) .vl-live-chip-count {
  color: var(--lv-text-3);
  font-variant-numeric: tabular-nums;
}
:is(.vl-live, .vl-header-actions) .vl-live-status-dot {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--lv-text-3);
}
:is(.vl-live, .vl-header-actions) .vl-live-status-dot[data-status="online"] {
  background: var(--lv-live);
}
:is(.vl-live, .vl-header-actions) .vl-live-status-dot[data-status="offline"] {
  background: var(--lv-bad);
}
:is(.vl-live, .vl-header-actions) .vl-live-pager {
  display: flex;
  align-items: center;
  margin-right: 4px;
  padding-right: 4px;
  border-right: 1px solid var(--lv-line);
}
:is(.vl-live, .vl-header-actions) .vl-live-pager .vl-live-tool {
  min-width: 30px;
  padding: 0;
}
:is(.vl-live, .vl-header-actions) .vl-live-pager-label {
  min-width: 52px;
  color: var(--lv-text-2);
  font-size: var(--lv-fs-xs);
  font-variant-numeric: tabular-nums;
  text-align: center;
}

/* Menus ------------------------------------------------------------------ */
:is(.vl-live, .vl-header-actions) .vl-menu-wrap {
  position: relative;
  display: inline-flex;
  flex: none;
  align-items: center;
}
:is(.vl-live, .vl-header-actions) .vl-menu {
  position: fixed;
  z-index: 80;
  inset: auto;
  top: var(--menu-y, 52px);
  bottom: auto;
  left: var(--menu-x, 12px);
  right: auto;
  display: grid;
  box-sizing: border-box;
  min-width: 188px;
  max-width: min(calc(100vw - 24px), 320px);
  max-height: var(--menu-h, min(70dvh, 520px));
  padding: 4px;
  overflow-y: auto;
  overscroll-behavior: contain;
  border: 0;
  border-radius: var(--lv-r-card);
  background: var(--lv-float-solid);
  color: var(--lv-text);
  box-shadow: var(--lv-shadow-float);
  backdrop-filter: blur(16px) saturate(140%);
}
@media (prefers-reduced-motion: no-preference) {
  :is(.vl-live, .vl-header-actions) .vl-menu:not([hidden]) {
    animation: vl-menu-in var(--lv-dur-fast) var(--lv-ease);
  }
}
@keyframes vl-menu-in {
  from {
    opacity: 0;
    translate: 0 -4px;
  }
}
:is(.vl-live, .vl-header-actions) .vl-menu button {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: 10px;
  width: 100%;
  height: var(--lv-h-control);
  min-height: var(--lv-h-control);
  padding: 0 10px 0 8px;
  border: 0;
  border-radius: var(--lv-r-control);
  background: transparent;
  color: var(--lv-text-2);
  font-size: var(--lv-fs-sm);
  line-height: 1;
  text-align: left;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
}
:is(.vl-live, .vl-header-actions) .vl-menu button:hover:not(:disabled) {
  background: var(--lv-hover);
  color: var(--lv-text);
}
:is(.vl-live, .vl-header-actions) .vl-menu button:active:not(:disabled) {
  background: var(--lv-press);
  color: var(--lv-text);
}
:is(.vl-live, .vl-header-actions) .vl-menu button[aria-checked="true"] {
  background: var(--lv-press);
  color: var(--lv-text);
}
:is(.vl-live, .vl-header-actions) .vl-menu button[aria-checked="true"] > svg:first-child {
  color: var(--lv-accent);
}
:is(.vl-live, .vl-header-actions) .vl-menu button:disabled {
  opacity: 0.45;
  cursor: default;
}
:is(.vl-live, .vl-header-actions) .vl-menu button svg {
  width: 18px;
  height: 18px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.6;
  stroke-linecap: round;
  stroke-linejoin: round;
}
:is(.vl-live, .vl-header-actions) .vl-menu button small {
  margin-left: auto;
  color: var(--lv-text-3);
  font-size: var(--lv-fs-2xs);
}
:is(.vl-live, .vl-header-actions) .vl-menu button .vl-menu-check {
  flex: none;
  width: 16px;
  height: 16px;
  margin-left: auto;
  stroke: var(--lv-accent);
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}
:is(.vl-live, .vl-header-actions) .vl-menu button small + .vl-menu-check {
  margin-left: 0;
}
:is(.vl-live, .vl-header-actions) .vl-menu-rule {
  margin: 4px 0;
  border: 0;
  border-top: 1px solid var(--lv-line);
}
:is(.vl-live, .vl-header-actions) .vl-menu__name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
:is(.vl-live, .vl-header-actions) .vl-menu__glyph {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 18px;
  height: 18px;
}
.vl-live .vl-layout-glyph {
  width: 18px;
  height: 18px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.3;
  stroke-linecap: round;
  stroke-linejoin: round;
}

/* Wall body and stage ---------------------------------------------------- */
.vl-live .vl-live-body {
  display: flex;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
}
.vl-live .vl-live-stage {
  position: relative;
  flex: 1 1 auto;
  width: 100%;
  min-width: 0;
  min-height: 0;
}
.vl-live .vl-live-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 4px;
  align-items: start;
  width: 100%;
  min-width: 0;
  margin: 0;
  padding: 0;
}
.vl-live .vl-live-grid.wall-fit {
  --wall-ratio: calc(var(--wall-cols, 1) * 16 / (var(--wall-rows, 1) * 9));
  grid-template-columns: repeat(var(--wall-cols, 1), minmax(0, 1fr));
  grid-template-rows: repeat(var(--wall-rows, 1), minmax(0, 1fr));
  width: min(100cqw - 16px, (100cqh - 12px) * var(--wall-ratio));
  aspect-ratio: var(--wall-ratio);
  padding: 0;
  align-items: stretch;
}
.vl-live .vl-live-grid.wall-fit.wall-hero > .vl-card:first-child {
  grid-column: span var(--wall-hero, 1);
  grid-row: span var(--wall-hero, 1);
}
.vl-live .vl-live-grid.wall-fit > .vl-card {
  height: 100%;
  min-height: 0;
}
.vl-live .vl-live-grid.wall-fit > .vl-card > .vl-surface {
  flex: 1 1 auto;
  height: auto;
  min-height: 0;
  aspect-ratio: auto;
}

@media (min-width: 520px) and (max-width: 699px) {
  .vl-live .vl-live-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    padding: 4px;
  }
}
@media (min-width: 700px) {
  .vl-live[data-view="grid"] {
    height: calc(100dvh - 82px);
    min-height: 360px;
  }
  .vl-live[data-view="grid"] .vl-live-stage {
    container-type: size;
    display: grid;
    place-content: center;
    place-items: center;
    padding: 4px 8px 8px;
  }
  .vl-live[data-view="focus"] .vl-live-body {
    display: none;
  }
  .vl-live[data-view="focus"] .vl-live-stage {
    display: flex;
    justify-content: center;
    align-items: flex-start;
    padding: 4px 8px 8px;
  }
}
@media (min-width: 1024px) {
  .vl-live[data-view="grid"] .vl-live-toolbar {
    min-height: 52px;
    height: 52px;
    max-height: 52px;
    padding: 4px 16px;
    border-bottom: 1px solid var(--lv-line-soft);
  }
  .vl-live[data-view="grid"] .vl-live-toolbar .vl-live-tool--cameras {
    min-width: 32px;
    justify-content: center;
    padding: 0 8px;
  }
  .vl-live[data-view="grid"] .vl-live-toolbar .vl-live-tool-label {
    display: none;
  }
  .vl-live[data-view="grid"] .vl-live-toolbar .vl-live-chip {
    padding-inline: 8px;
    gap: 4px;
  }
  .vl-live[data-view="grid"] .vl-live-stage {
    padding: 12px 16px;
    background: color-mix(in oklab, var(--lv-bg), var(--lv-video) 14%);
  }
  .vl-live[data-view="grid"] .vl-live-grid.wall-fit {
    --wall-gap: var(--lv-wall-gap);
    gap: var(--wall-gap);
    --wall-tile-width: min(
      calc((100cqw - (var(--wall-cols, 1) - 1) * var(--wall-gap)) / var(--wall-cols, 1)),
      calc((100cqh - (var(--wall-rows, 1) - 1) * var(--wall-gap)) / var(--wall-rows, 1) * 16 / 9)
    );
    width: calc(var(--wall-tile-width) * var(--wall-cols, 1) + (var(--wall-cols, 1) - 1) * var(--wall-gap));
    height: calc(var(--wall-tile-width) * 9 / 16 * var(--wall-rows, 1) + (var(--wall-rows, 1) - 1) * var(--wall-gap));
    aspect-ratio: auto;
  }
  .vl-live[data-view="grid"] .vl-live-grid .vl-card {
    border-radius: var(--lv-r-control);
    isolation: isolate;
  }
  .vl-live .vl-live-grid .vl-surface:focus-visible {
    outline: 2px solid var(--lv-accent);
    outline-offset: -3px;
  }
}

/* Camera card ------------------------------------------------------------ */
.vl-live .vl-card {
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  margin: 0;
  padding: 0;
  overflow: hidden;
  border: 0;
  border-radius: var(--lv-r-sm);
  background: var(--lv-video);
  box-shadow: none;
  isolation: isolate;
  transition: box-shadow var(--lv-dur-fast) var(--lv-ease);
}
.vl-live .vl-surface {
  position: relative;
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 100%;
  aspect-ratio: 16 / 9;
  min-width: 0;
  overflow: hidden;
  background: var(--lv-video);
  color: var(--lv-on-video);
  cursor: pointer;
  touch-action: pan-y;
}
.vl-live .vl-card.is-focused .vl-surface {
  cursor: default;
  touch-action: none;
}
.vl-live .vl-surface,
.vl-live .vl-surface * {
  -webkit-tap-highlight-color: transparent;
}
.vl-live .vl-surface:focus,
.vl-live .vl-surface:focus-visible {
  outline: none;
}
.vl-live .vl-thumb,
.vl-live .vl-video {
  position: absolute;
  inset: 0;
  display: block;
  width: 100%;
  height: 100%;
}
.vl-live .vl-thumb {
  z-index: 0;
  object-fit: cover;
  background: var(--lv-video);
}
.vl-live .vl-video {
  z-index: 1;
  object-fit: contain;
  background: var(--lv-video);
  animation: vl-live-video-in 160ms ease-out;
}
.vl-live .vl-thumb-placeholder {
  position: absolute;
  inset: 0;
  z-index: 0;
  display: grid;
  place-items: center;
  background: color-mix(in oklab, var(--lv-video) 78%, var(--lv-surface));
  color: var(--lv-text-3);
  pointer-events: none;
}
.vl-live .vl-thumb-placeholder svg {
  width: 26px;
  height: 26px;
  opacity: 0.55;
}

/* Single primary control: centred play when paused in the grid, top-right
   pause while live, and a 44px tool in the focused control strip. */
.vl-live .vl-action-btn {
  position: absolute;
  z-index: 4;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 0;
  color: var(--lv-on-video);
  cursor: pointer;
  transition:
    transform var(--lv-dur-fast) var(--lv-ease),
    background-color var(--lv-dur-fast) var(--lv-ease),
    opacity var(--lv-dur-fast) var(--lv-ease);
}
.vl-live .vl-card:not(.is-focused) .vl-action-btn[data-mode="pause"],
.vl-live .vl-card:not(.is-focused) .vl-action-btn[data-mode="play"] {
  top: 4px;
  right: 4px;
  width: 32px;
  height: 32px;
  border-radius: var(--lv-r-control);
  background: var(--lv-video-scrim-soft);
}
.vl-live .vl-card:not(.is-focused) .vl-action-btn:hover {
  background: var(--lv-video-scrim);
}
.vl-live .vl-card:not(.is-focused) .vl-action-btn:active {
  transform: scale(0.96);
}
.vl-live .vl-card:not(.is-focused) .vl-action-btn svg {
  width: 18px;
  height: 18px;
}
@media (hover: hover) and (pointer: fine) {
  .vl-live .vl-card:not(.is-focused) .vl-action-btn[data-mode="pause"] {
    opacity: 0;
  }
  .vl-live .vl-card:not(.is-focused):hover .vl-action-btn[data-mode="pause"],
  .vl-live .vl-card:not(.is-focused):focus-within .vl-action-btn[data-mode="pause"] {
    opacity: 1;
  }
  .vl-live .vl-card:not(.is-focused) .vl-action-btn[data-mode="play"] {
    opacity: 0.92;
  }
  .vl-live .vl-card:not(.is-focused):hover .vl-action-btn[data-mode="play"],
  .vl-live .vl-card:not(.is-focused):focus-within .vl-action-btn[data-mode="play"] {
    opacity: 1;
  }
}
@media not ((hover: hover) and (pointer: fine)) {
  .vl-live .vl-card:not(.is-focused) .vl-action-btn[data-mode="pause"] {
    display: none;
  }
}

/* Caption overlay -------------------------------------------------------- */
.vl-live .vl-card > * + * { border-top: 0; }
.vl-live .vl-card-meta {
  position: absolute;
  z-index: 3;
  right: 0;
  bottom: 0;
  left: 0;
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: 8px;
  min-width: 0;
  height: 32px;
  padding: 8px 10px 0;
  border-radius: 0;
  background: linear-gradient(transparent, var(--lv-video-scrim));
  pointer-events: none;
}
.vl-live .vl-card-meta > * {
  pointer-events: auto;
}
.vl-live .vl-card-meta[data-pill-only="true"] {
  right: 6px;
  bottom: 6px;
  left: auto;
  width: max-content;
  max-width: calc(100% - 12px);
  height: auto;
  padding: 0;
  background: none;
}
.vl-live .vl-card-name {
  display: block;
  flex: 1 1 auto;
  align-self: center;
  min-width: 0;
  max-width: 100%;
  height: 24px;
  padding: 0;
  overflow: hidden;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: var(--lv-on-video);
  font-size: var(--lv-fs-xs);
  font-weight: var(--lv-fw-label);
  line-height: 24px;
  text-align: left;
  text-overflow: ellipsis;
  text-shadow: 0 1px 2px var(--lv-video-scrim);
  white-space: nowrap;
  pointer-events: auto;
  cursor: pointer;
}
.vl-live .vl-card-name:hover {
  color: var(--lv-on-video);
  text-decoration: underline;
  text-underline-offset: 3px;
}
.vl-live .vl-card-meta .vl-camera-title {
  pointer-events: auto;
}
.vl-live .vl-tile-down {
  display: flex;
  flex: none;
  align-items: center;
  gap: 6px;
  max-width: 70%;
  height: 24px;
  margin-left: auto;
  padding: 0 10px 0 8px;
  border: 0;
  border-radius: var(--lv-r-pill);
  background: var(--lv-video-scrim);
  color: var(--lv-on-video);
  font-size: var(--lv-fs-xs);
  font-weight: var(--lv-fw-label);
  line-height: 1;
  white-space: nowrap;
  pointer-events: none;
}
.vl-live .vl-tile-down__loading,
.vl-live .vl-tile-message {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  color: var(--lv-on-video);
  font-size: var(--lv-fs-xs);
  font-weight: var(--lv-fw-label);
  line-height: 1;
}
.vl-live .vl-card-meta[data-pill-only="true"] .vl-tile-down {
  margin-left: 0;
  max-width: 100%;
}
.vl-live .vl-tile-down__loading,
.vl-live .vl-tile-message {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.vl-live .vl-tile-message-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.vl-live .vl-tile-down__dot {
  flex: none;
  width: 8px;
  height: 8px;
  border: 1.5px solid currentColor;
  border-top-color: transparent;
  border-radius: 50%;
  animation: vl-tile-down-spin 900ms linear infinite;
}
.vl-live .vl-tile-retry {
  flex: none;
  height: 24px;
  min-height: 24px;
  padding: 0;
  border: 0;
  border-radius: 0;
  background: none;
  color: inherit;
  font: inherit;
  font-weight: var(--lv-fw-label);
  white-space: nowrap;
  cursor: pointer;
  pointer-events: auto;
}
.vl-live .vl-tile-retry:hover {
  text-decoration: underline;
  text-underline-offset: 3px;
}
.vl-live .vl-tile-down[data-kind="offline"] {
  pointer-events: auto;
}
.vl-live .vl-tile-down[data-kind="offline"] .vl-tile-message {
  gap: 5px;
}
.vl-live .vl-tile-down[data-kind="error"] {
  max-width: min(86%, 300px);
  background: var(--lv-video-scrim-strong);
}

/* Focused camera control strip ------------------------------------------- */
.vl-live .vl-camera-tools {
  display: none;
  flex: none;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  height: 44px;
  min-height: 44px;
  padding: 0 4px 0 10px;
  border-top: 0;
  background: var(--lv-bg);
  color: var(--lv-text-2);
  box-shadow: inset 0 -1px var(--lv-line);
}
.vl-live .vl-card.is-focused .vl-camera-tools {
  display: flex;
}
.vl-live .vl-camera-tools-info {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  overflow: hidden;
}
.vl-live .vl-camera-tools__live {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  overflow: hidden;
  color: var(--lv-text-2);
  font-size: var(--lv-fs-sm);
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.vl-live .vl-camera-tools__live::before {
  content: "";
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--lv-text-3);
}
.vl-live .vl-camera-tools__live[data-state="live"]::before {
  background: var(--lv-live);
}
.vl-live .vl-camera-tools__live[data-state="starting"]::before {
  background: var(--lv-warn);
}
.vl-live .vl-camera-tools__live[data-state="error"]::before,
.vl-live .vl-camera-tools__live[data-state="unavailable"]::before {
  background: var(--lv-bad);
}
.vl-live .vl-stream-info {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--lv-text-2);
  font-size: var(--lv-fs-xs);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.vl-live .vl-stream-info:not([hidden])::before {
  content: "·";
  margin-inline-end: 2px;
  color: var(--lv-text-3);
}
.vl-live .vl-camera-tools-controls {
  display: flex;
  flex: none;
  align-items: center;
  gap: 0;
}
.vl-live .vl-tool-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 44px;
  height: 44px;
  min-width: 44px;
  min-height: 44px;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: var(--lv-r-control);
  background: transparent;
  color: var(--lv-text-2);
  cursor: pointer;
  transition:
    background-color var(--lv-dur-fast) var(--lv-ease),
    color var(--lv-dur-fast) var(--lv-ease),
    scale var(--lv-dur-fast) var(--lv-ease);
}
@media (hover: hover) and (pointer: fine) {
  .vl-live .vl-tool-btn:hover:not(:disabled) {
    background: var(--lv-hover);
    color: var(--lv-text);
  }
}
.vl-live .vl-tool-btn:active:not(:disabled) {
  background: var(--lv-press);
}
.vl-live .vl-tool-btn:active:not(:disabled) > svg {
  scale: 0.92;
}
.vl-live .vl-tool-btn:disabled {
  opacity: 0.35;
  cursor: default;
}
.vl-live .vl-tool-btn svg {
  width: 20px;
  height: 20px;
}

/* Arrange mode: explicit move controls over each tile ------------------- */
.vl-live .vl-arrange-hint {
  margin: 0;
  padding-inline: 4px;
  color: var(--lv-text-2);
  font-size: var(--lv-fs-sm);
  white-space: nowrap;
}
.vl-live .vl-arrange-done {
  display: inline-flex;
  align-items: center;
  height: 30px;
  padding: 0 10px;
  border: 0;
  border-radius: var(--lv-r-control);
  background: transparent;
  color: var(--lv-accent);
  font-size: var(--lv-fs-sm);
  font-weight: var(--lv-fw-label);
  cursor: pointer;
}
.vl-live .vl-arrange-done:hover {
  background: var(--lv-hover);
}
.vl-live .vl-slot-arrange {
  position: absolute;
  inset: 0;
  z-index: 6;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  border-radius: inherit;
  background: var(--lv-video-scrim-soft);
}
.vl-live .vl-slot-arrange button {
  -webkit-tap-highlight-color: transparent;
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  padding: 0;
  border: 1px solid var(--lv-line-strong);
  border-radius: var(--lv-r-round);
  background: var(--lv-float-solid);
  color: var(--lv-text);
  cursor: pointer;
  transition: background var(--lv-dur-fast) var(--lv-ease);
}
.vl-live .vl-slot-arrange button:hover:not(:disabled) {
  background: var(--lv-hover);
}
.vl-live .vl-slot-arrange button:disabled {
  opacity: 0.35;
  cursor: default;
}
.vl-live .vl-slot-arrange button:focus-visible {
  outline: 2px solid var(--lv-accent);
  outline-offset: 2px;
}
.vl-live .vl-slot-arrange svg {
  width: 18px;
  height: 18px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.vl-live .vl-slot-arrange-pos {
  display: grid;
  place-items: center;
  min-width: 44px;
  height: 44px;
  border-radius: var(--lv-r-round);
  background: var(--lv-float-solid);
  color: var(--lv-text);
  font-size: var(--lv-fs-lg);
  font-weight: var(--lv-fw-head);
  font-variant-numeric: tabular-nums;
  text-align: center;
}
.vl-live .vl-card[data-drop-target="true"] {
  outline: 2px dashed var(--lv-accent);
  outline-offset: -2px;
}
.vl-live .vl-card[data-drop-target="true"]::after {
  content: "Drop to swap";
  position: absolute;
  z-index: 7;
  right: 10px;
  bottom: 6px;
  color: var(--lv-accent);
  font-size: var(--lv-fs-2xs);
  font-weight: var(--lv-fw-label);
  white-space: nowrap;
}
.vl-live .vl-card[data-touch-reorder="true"] {
  -webkit-touch-callout: none;
  -webkit-user-select: none;
  user-select: none;
}
.vl-live .vl-card[data-lifted="true"] {
  position: relative;
  z-index: 8;
  touch-action: none;
  transform: scale(1.04);
  box-shadow: var(--lv-shadow-chip);
  transition: transform 120ms ease;
}
.vl-live .vl-card[draggable="true"] {
  cursor: grab;
}
.vl-live .vl-card[draggable="true"]:active {
  cursor: grabbing;
}
@media (prefers-reduced-motion: no-preference) {
  .vl-live .vl-card[data-viewer-dragging="true"] {
    transition: none;
  }
}
.vl-live .vl-card.is-focused[data-viewer-dragging="true"] {
  transition: none;
}

/* Empty state ------------------------------------------------------------- */
.vl-live .vl-empty {
  display: grid;
  justify-items: center;
  gap: 8px;
  max-width: 360px;
  margin: 12vh auto 0;
  padding: 0 16px;
  color: var(--lv-text-2);
  text-align: center;
}
.vl-live .vl-empty-icon {
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  margin-bottom: 8px;
  color: var(--lv-text-2);
}
.vl-live .vl-empty-icon svg {
  width: 40px;
  height: 40px;
  stroke-width: 1.5;
}
.vl-live .vl-empty-title {
  margin: 0;
  color: var(--lv-text);
  font-size: var(--lv-fs-md);
  font-weight: var(--lv-fw-head);
}
.vl-live .vl-empty-hint {
  margin: 0;
  color: var(--lv-text-2);
  font-size: var(--lv-fs-sm);
  line-height: 1.5;
}

/* Focused viewer ---------------------------------------------------------- */
.vl-live .vl-focus {
  --lv-current-focus-w: var(--lv-focus-w);
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: none;
  min-width: 0;
  margin: 0;
  padding: 0;
  gap: 0;
}
.vl-live .vl-focus[data-activity="true"] {
  --lv-current-focus-w: min(100%, calc((100dvh - 300px) * 16 / 9));
}
.vl-live .vl-focus-toolbar {
  position: sticky;
  top: 0;
  z-index: 14;
  display: flex;
  flex: none;
  align-items: center;
  gap: 6px;
  box-sizing: border-box;
  height: var(--lv-h-pagebar);
  min-height: var(--lv-h-pagebar);
  max-height: var(--lv-h-pagebar);
  padding: 4px 8px;
  background: var(--lv-bg);
  border-bottom: 1px solid var(--lv-line);
}
.vl-live .vl-focus-toolbar .vl-live-toolbar-end {
  margin-left: auto;
}
.vl-live .vl-back {
  width: auto;
  height: 30px;
  min-height: 30px;
  gap: 7px;
  padding: 0 10px 0 8px;
  color: var(--lv-text-2);
}
.vl-live .vl-back:hover {
  color: var(--lv-text);
}
.vl-live .vl-back span {
  font-size: var(--lv-fs-sm);
}
.vl-live .vl-back .vl-back-arrow {
  display: none;
}
.vl-live .vl-back .vl-back-desktop {
  display: inline-flex;
}
.vl-live .vl-focus-pager {
  display: flex;
  align-items: center;
}
.vl-live .vl-focus-pager .vl-live-tool {
  min-width: 30px;
  padding: 0;
}
.vl-live .vl-focus-pager .vl-live-tool svg {
  width: 18px;
  height: 18px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.6;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.vl-live .vl-focus-fullscreen {
  min-width: 30px;
  padding: 0;
}
.vl-live .vl-focus-gear {
  display: none;
  min-width: 44px;
  width: 44px;
  height: 44px;
  padding: 0;
}
.vl-live .vl-camera-picker-chip {
  max-width: min(44vw, 320px);
  color: var(--lv-text);
}
.vl-live .vl-focus-title {
  display: block;
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  color: var(--lv-text);
  font-size: var(--lv-fs-xs);
  font-weight: var(--lv-fw-label);
  line-height: 1.2;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.vl-live .vl-focus-stage {
  display: flex;
  justify-content: center;
  align-items: flex-start;
  width: 100%;
  margin: 0;
  min-width: 0;
}
.vl-live .vl-focus .vl-card {
  width: var(--lv-current-focus-w);
  max-width: 100%;
  margin: 0 auto;
  border-radius: 0 0 var(--lv-r-card) var(--lv-r-card);
  background: var(--lv-surface);
  box-shadow: 0 0 0 1px var(--lv-line);
}
.vl-live .vl-focus .vl-card > .vl-surface {
  width: 100%;
  max-height: calc(100dvh - 184px);
  aspect-ratio: 16 / 9;
}
.vl-live .vl-focus .vl-card > .vl-card-meta {
  top: 8px;
  right: 8px;
  bottom: auto;
  left: auto;
  width: max-content;
  max-width: calc(100% - 16px);
  height: auto;
  padding: 0;
  background: none;
}
.vl-live .vl-focus .vl-card > .vl-card-meta[data-pill-only="true"] {
  right: 8px;
  top: 8px;
  bottom: auto;
}
.vl-live .vl-card.is-focused .vl-card-meta {
  background: none;
}
.vl-live .vl-focus .vl-action-btn {
  position: static;
  width: 44px;
  height: 44px;
  min-width: 44px;
  min-height: 44px;
  border-radius: var(--lv-r-control);
  background: transparent;
  color: var(--lv-text-2);
  transform: none;
}
.vl-live .vl-focus .vl-action-btn:hover {
  background: var(--lv-hover);
  color: var(--lv-text);
}
.vl-live .vl-focus .vl-action-btn:active {
  background: var(--lv-press);
  transform: none;
}
.vl-live .vl-focus .vl-action-btn svg {
  width: 20px;
  height: 20px;
  margin: 0;
}

/* Recent camera activity under the focused viewer */
.vl-live .vl-focus-activity {
  width: min(100%, var(--lv-current-focus-w));
  margin: 8px auto 0;
  padding: 0 0 12px;
  min-width: 0;
}
.vl-live .vl-activity-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin: 0 0 4px;
  padding: 0 2px;
}
.vl-live .vl-activity-head h2 {
  margin: 0;
  color: var(--lv-text);
  font-size: var(--lv-fs-md);
  font-weight: var(--lv-fw-head);
  line-height: 1.3;
}
.vl-live .vl-activity-count {
  color: var(--lv-text-3);
  font-size: var(--lv-fs-xs);
  font-variant-numeric: tabular-nums;
}
.vl-live .vl-activity-grid {
  display: flex;
  gap: 4px;
  min-width: 0;
  overflow-x: auto;
  overscroll-behavior-x: contain;
  scrollbar-width: thin;
  padding-bottom: 2px;
}
.vl-live .vl-activity-card {
  position: relative;
  display: block;
  flex: 0 0 190px;
  width: 190px;
  aspect-ratio: 16 / 9;
  min-width: 0;
  padding: 0;
  overflow: hidden;
  border: 0;
  border-radius: var(--lv-r-control);
  background: var(--lv-surface-2);
  color: var(--lv-on-video);
  text-align: left;
  cursor: default;
}
.vl-live button.vl-activity-card {
  cursor: pointer;
}
.vl-live button.vl-activity-card:hover {
  background: var(--lv-surface-3);
}
.vl-live .vl-activity-card img {
  position: absolute;
  inset: 0;
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  background: var(--lv-video);
}
.vl-live .vl-activity-empty {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  align-content: center;
  gap: 4px;
  background: color-mix(in oklab, var(--lv-video) 78%, var(--lv-surface));
  color: var(--lv-text-3);
  font-size: var(--lv-fs-2xs);
}
.vl-live .vl-activity-empty svg {
  width: 22px;
  height: 22px;
  opacity: 0.6;
}
.vl-live .vl-activity-meta {
  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 18px 7px 6px;
  background: linear-gradient(transparent, var(--lv-video-scrim));
  pointer-events: none;
}
.vl-live .vl-activity-label {
  min-width: 0;
  overflow: hidden;
  padding: 3px 7px;
  border-radius: var(--lv-r-control);
  background: var(--lv-video-scrim-strong);
  color: var(--lv-on-video);
  font-size: var(--lv-fs-2xs);
  font-weight: var(--lv-fw-label);
  line-height: 1;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.vl-live .vl-activity-time {
  flex: none;
  padding: 3px 6px;
  border-radius: var(--lv-r-control);
  background: var(--lv-video-scrim-strong);
  color: var(--lv-on-video);
  font-size: var(--lv-fs-2xs);
  font-variant-numeric: tabular-nums;
  line-height: 1;
  white-space: nowrap;
}

/* Presentation and fullscreen -------------------------------------------- */
.vl-live[data-presenting="true"] {
  position: fixed;
  inset: 0;
  z-index: 40;
  height: 100dvh;
  min-height: 0;
  background: var(--lv-bg);
}
.vl-live[data-presenting="true"] .vl-live-stage {
  display: grid;
  place-content: center;
  place-items: center;
  padding: 4px 8px 8px;
  container-type: size;
}

.vl-live .vl-present-exit {
  position: absolute;
  top: max(12px, env(safe-area-inset-top));
  right: max(12px, env(safe-area-inset-right));
  z-index: 18;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: var(--lv-h-control);
  padding: 0 14px;
  border: 0;
  border-radius: var(--lv-r-pill);
  background: var(--lv-video-scrim);
  color: var(--lv-on-video);
  font-size: var(--lv-fs-xs);
  font-weight: var(--lv-fw-label);
  line-height: 1;
  backdrop-filter: blur(12px);
  transition: opacity var(--lv-dur-slow) var(--lv-ease);
}
.vl-live[data-presenting="true"][data-chrome="idle"] {
  cursor: none;
}
.vl-live[data-presenting="true"][data-chrome="idle"] .vl-present-exit:not(:focus-visible) {
  opacity: 0;
  pointer-events: none;
}

.vl-live:fullscreen {
  height: 100dvh;
  background: var(--lv-bg);
}
.vl-live:fullscreen .vl-live-stage {
  display: grid;
  place-content: center;
  place-items: center;
  padding: 4px 8px 8px;
  container-type: size;
}
.vl-live .vl-focus:fullscreen {
  width: 100vw;
  height: 100vh;
  margin: 0;
  padding: 0;
  background: #000000;
}
.vl-live .vl-focus:fullscreen .vl-focus-toolbar {
  position: absolute;
  top: 0;
  right: 0;
  left: 0;
  z-index: 6;
  color: var(--lv-on-video);
  background: linear-gradient(var(--lv-video-scrim-strong), transparent);
  border-bottom: 0;
}
.vl-live .vl-focus:fullscreen .vl-focus-toolbar .vl-live-tool,
.vl-live .vl-focus:fullscreen .vl-focus-toolbar .vl-focus-title {
  color: var(--lv-on-video);
}
.vl-live .vl-focus:fullscreen .vl-focus-toolbar .vl-live-chip {
  border-color: transparent;
  background: var(--lv-video-scrim-soft);
  color: var(--lv-on-video);
}
.vl-live .vl-focus:fullscreen .vl-focus-stage {
  height: 100vh;
}
.vl-live .vl-focus:fullscreen .vl-card {
  position: relative;
  width: 100%;
  height: 100%;
  max-width: none;
  margin: 0;
  border-radius: 0;
  background: var(--lv-video);
  box-shadow: none;
}
.vl-live .vl-focus:fullscreen .vl-card > .vl-surface {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  max-height: none;
  aspect-ratio: auto;
}
.vl-live .vl-focus:fullscreen .vl-camera-tools {
  position: absolute;
  z-index: 5;
  bottom: max(8px, env(safe-area-inset-bottom));
  left: 50%;
  width: max-content;
  max-width: calc(100% - 16px);
  padding: 0 4px;
  border-radius: var(--lv-r-card);
  background: rgb(9 11 15 / 88%);
  color: var(--lv-on-video);
  box-shadow: inset 0 0 0 1px rgb(255 255 255 / 14%);
  transform: translateX(-50%);
  --lv-hover: rgb(255 255 255 / 22%);
  --lv-press: rgb(255 255 255 / 34%);
  --lv-text-2: #ffffff;
}
.vl-live .vl-focus:fullscreen .vl-camera-tools .vl-camera-tools-info,
.vl-live .vl-focus:fullscreen .vl-card-meta {
  display: none;
}
.vl-live .vl-focus:fullscreen .vl-camera-tools .vl-tool-btn,
.vl-live .vl-focus:fullscreen .vl-focus .vl-action-btn {
  color: var(--lv-on-video);
}
.vl-live .vl-focus:fullscreen .vl-focus-activity {
  display: none;
}

/* Phones: one column, full-bleed cards, focused viewer overlay ----------- */
@media (max-width: 519px) {
  .vl-live .vl-live-grid .vl-card {
    border-radius: 0;
  }
}
@media (max-width: 640px) {
  .vl-live .vl-focus {
    position: fixed;
    z-index: 60;
    inset: 0;
    display: flex;
    flex-direction: column;
    background: var(--lv-bg);
    padding-top: env(safe-area-inset-top, 0px);
    padding-right: env(safe-area-inset-right, 0px);
    padding-bottom: env(safe-area-inset-bottom, 0px);
    padding-left: env(safe-area-inset-left, 0px);
    overscroll-behavior: contain;
  }
  .vl-live .vl-focus-toolbar {
    min-height: 44px;
    height: 44px;
    max-height: 44px;
    padding: 0 8px;
    gap: 4px;
    border-bottom: 0;
    background: var(--lv-bg);
  }
  .vl-live .vl-focus-toolbar .vl-live-toolbar-filters {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
  }
  .vl-live .vl-focus-toolbar .vl-live-strip {
    flex: 1 1 auto;
    min-width: 0;
  }
  .vl-live .vl-back {
    width: 44px;
    height: 44px;
    min-width: 44px;
    min-height: 44px;
    padding: 0;
    border-radius: var(--lv-r-pill);
  }
  .vl-live .vl-back:hover {
    background: var(--lv-surface-2);
  }
  .vl-live .vl-back .vl-back-arrow {
    display: inline-flex;
  }
  .vl-live .vl-back .vl-back-desktop,
  .vl-live .vl-back-label {
    display: none;
  }
  .vl-live .vl-camera-picker-chip {
    max-width: 100%;
    height: 44px;
    min-height: 44px;
    padding: 0 4px;
    border-color: transparent;
    background: transparent;
    gap: 4px;
  }
  .vl-live .vl-camera-picker-chip > svg:last-child {
    display: none;
  }
  .vl-live .vl-camera-picker-chip .vl-focus-title {
    font-size: var(--lv-fs-md);
    font-weight: var(--lv-fw-head);
  }
  .vl-live .vl-focus-pager {
    display: none;
  }
  .vl-live .vl-focus-fullscreen {
    width: 44px;
    height: 44px;
    min-width: 44px;
    min-height: 44px;
    padding: 0;
    border-radius: var(--lv-r-pill);
  }
  .vl-live .vl-focus-gear {
    display: inline-flex;
    width: 44px;
    height: 44px;
    min-width: 44px;
    min-height: 44px;
    padding: 0;
    border-radius: var(--lv-r-pill);
    color: var(--lv-text-2);
  }
  .vl-live .vl-focus-stage {
    flex: none;
    display: block;
    width: 100%;
    min-height: 0;
    padding: 0;
  }
  .vl-live .vl-focus .vl-card {
    display: flex;
    width: 100%;
    max-width: none;
    margin: 0;
    border-radius: 0;
    background: var(--lv-bg);
    box-shadow: none;
  }
  .vl-live .vl-focus .vl-card > .vl-surface {
    width: 100%;
    max-height: none;
    aspect-ratio: 16 / 9;
  }
  .vl-live .vl-focus .vl-card > .vl-card-meta {
    top: 8px;
    right: 8px;
    bottom: auto;
    left: auto;
    max-width: calc(100% - 16px);
  }
  .vl-live .vl-focus .vl-camera-tools {
    height: 44px;
    min-height: 44px;
    padding: 0 4px;
    justify-content: flex-end;
    background: var(--lv-video-scrim-strong);
    color: var(--lv-on-video);
    box-shadow: none;
    --lv-hover: rgb(255 255 255 / 18%);
    --lv-press: rgb(255 255 255 / 26%);
    --lv-text-2: var(--lv-on-video);
  }
  .vl-live .vl-focus .vl-camera-tools-info {
    margin-right: auto;
    padding-left: 8px;
    color: var(--lv-on-video);
  }
  .vl-live .vl-focus .vl-camera-tools__live {
    color: var(--lv-on-video);
  }
  .vl-live .vl-focus .vl-stream-info {
    display: none;
  }
  .vl-live .vl-focus .vl-camera-tools .vl-tool-btn,
  .vl-live .vl-focus .vl-camera-tools .vl-action-btn {
    color: var(--lv-on-video);
  }
  .vl-live .vl-focus-activity {
    flex: 1 1 auto;
    width: 100%;
    min-height: 0;
    margin: 0;
    padding: 4px 12px 12px;
    overflow-y: auto;
    overscroll-behavior: contain;
    background: var(--lv-bg);
  }
  .vl-live .vl-activity-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 4px;
    overflow: visible;
    padding-bottom: 0;
  }
  .vl-live .vl-activity-card {
    width: 100%;
    aspect-ratio: 16 / 9;
  }
}

/* Landscape phone / short wide overlay: the picture fills the screen and
   the controls float as a dock over it. */
@media (orientation: landscape) and (max-height: 540px) and (max-width: 1000px) {
  .vl-live .vl-focus {
    position: fixed;
    z-index: 60;
    inset: 0;
    background: var(--lv-video);
    padding: 0;
  }
  .vl-live .vl-focus-toolbar {
    position: absolute;
    top: max(8px, env(safe-area-inset-top));
    left: max(8px, env(safe-area-inset-left));
    right: auto;
    z-index: 6;
    width: auto;
    max-width: calc(100% - 16px);
    height: 44px;
    min-height: 44px;
    padding: 0 4px;
    gap: 2px;
    border-radius: var(--lv-r-card);
    background: rgb(9 11 15 / 78%);
    color: var(--lv-on-video);
    box-shadow: inset 0 0 0 1px rgb(255 255 255 / 14%);
    backdrop-filter: blur(12px);
  }
  .vl-live .vl-focus-toolbar .vl-back,
  .vl-live .vl-focus-toolbar .vl-focus-fullscreen {
    width: 44px;
    min-width: 44px;
    height: 44px;
    min-height: 44px;
    background: transparent;
    color: var(--lv-on-video);
  }
  .vl-live .vl-focus-toolbar .vl-back .vl-back-arrow {
    display: inline-flex;
  }
  .vl-live .vl-focus-toolbar .vl-back .vl-back-desktop,
  .vl-live .vl-focus-toolbar .vl-back-label {
    display: none;
  }
  .vl-live .vl-focus-toolbar .vl-camera-picker-chip {
    height: 44px;
    min-height: 44px;
    padding: 0 4px;
    border-color: transparent;
    background: transparent;
  }
  .vl-live .vl-focus-toolbar .vl-camera-picker-chip > svg:last-child,
  .vl-live .vl-focus-toolbar .vl-focus-pager {
    display: none;
  }
  .vl-live .vl-focus-toolbar .vl-focus-title {
    color: #ffffff;
    font-size: var(--lv-fs-sm);
  }
  .vl-live .vl-focus-stage {
    flex: 1 1 auto;
    display: block;
    width: 100%;
    height: 100%;
    padding: 0;
  }
  .vl-live .vl-focus .vl-card {
    width: 100%;
    height: 100%;
    max-width: none;
    margin: 0;
    border-radius: 0;
    background: var(--lv-video);
    box-shadow: none;
  }
  .vl-live .vl-focus .vl-card > .vl-surface {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    max-height: none;
    aspect-ratio: auto;
  }
  .vl-live .vl-focus .vl-card > .vl-card-meta {
    top: 8px;
    right: 8px;
    bottom: auto;
    left: auto;
  }
  .vl-live .vl-focus .vl-camera-tools {
    position: absolute;
    z-index: 5;
    right: auto;
    bottom: max(8px, env(safe-area-inset-bottom));
    left: 50%;
    width: max-content;
    max-width: calc(100% - 16px);
    padding: 0 4px;
    justify-content: center;
    border-radius: var(--lv-r-card);
    background: rgb(9 11 15 / 88%);
    color: var(--lv-on-video);
    box-shadow: inset 0 0 0 1px rgb(255 255 255 / 14%);
    transform: translateX(-50%);
    --lv-hover: rgb(255 255 255 / 22%);
    --lv-press: rgb(255 255 255 / 34%);
    --lv-text-2: var(--lv-on-video);
  }
  .vl-live .vl-focus .vl-camera-tools-info {
    display: none;
  }
  .vl-live .vl-focus .vl-camera-tools .vl-tool-btn,
  .vl-live .vl-focus .vl-camera-tools .vl-action-btn {
    color: var(--lv-on-video);
  }
  .vl-live .vl-focus-activity {
    display: none;
  }
}

/* Touch targets and phone toolbar ---------------------------------------- */
@media (pointer: coarse) {
  :is(.vl-live, .vl-header-actions) .vl-live-toolbar {
    --lv-h-pagebar: 44px;
    padding-block: 0;
    border-bottom: 0;
  }
  :is(.vl-live, .vl-header-actions) .vl-live-toolbar .vl-live-chip,
  :is(.vl-live, .vl-header-actions) .vl-live-toolbar .vl-live-tool {
    height: 44px;
    min-height: 44px;
    min-width: 44px;
  }
  :is(.vl-live, .vl-header-actions) .vl-live-toolbar .vl-live-chip {
    position: relative;
    isolation: isolate;
    border-color: transparent;
    background: transparent;
  }
  :is(.vl-live, .vl-header-actions) .vl-live-toolbar .vl-live-chip::before {
    content: "";
    position: absolute;
    inset: 6px 0;
    z-index: -1;
    border-radius: var(--lv-r-control);
    background: var(--lv-quiet-fill);
    pointer-events: none;
  }
  :is(.vl-live, .vl-header-actions) .vl-live-toolbar .vl-live-chip:is([data-active], [aria-expanded="true"])::before {
    background: var(--lv-select);
  }
  :is(.vl-live, .vl-header-actions) .vl-live-toolbar .vl-live-chip:active::before {
    background: var(--lv-press);
  }
  :is(.vl-live, .vl-header-actions) .vl-menu button {
    min-height: 44px;
  }
  .vl-live .vl-card:not(.is-focused) .vl-action-btn[data-mode="pause"] {
    width: 36px;
    height: 36px;
  }
}
@media (max-width: 699px) {
  :is(.vl-live, .vl-header-actions) .vl-live-toolbar {
    padding-inline: 12px;
  }
  :is(.vl-live, .vl-header-actions) .vl-live-toolbar .vl-live-tool--cameras,
  :is(.vl-live, .vl-header-actions) .vl-live-toolbar .vl-live-wall-fullscreen {
    display: none;
  }
  :is(.vl-live, .vl-header-actions) .vl-live-toolbar .vl-view-glyph {
    display: none;
  }
}
@media (pointer: coarse) and (max-width: 699px) {
  :is(.vl-live, .vl-header-actions) .vl-live-toolbar .vl-live-chip {
    padding-inline: 8px;
  }
}
@media (max-width: 720px), (pointer: coarse) {
  .vl-live .vl-card-meta {
    height: 32px;
    min-height: 32px;
    padding: 8px 10px 0;
  }
  .vl-live .vl-card-name {
    height: 44px;
    line-height: 44px;
    padding-right: 36px;
  }
  .vl-live .vl-tile-down {
    height: 24px;
    padding: 0 10px 0 8px;
  }
  .vl-live .vl-tile-retry {
    height: 44px;
    min-height: 44px;
    min-width: 44px;
    padding-inline: 6px;
    margin-block: -10px;
  }
}

@keyframes vl-tile-down-spin {
  to {
    transform: rotate(360deg);
  }
}
@keyframes vl-live-video-in {
  from {
    opacity: 0;
  }
}

@media (prefers-reduced-motion: reduce) {
  .vl-live *,
  .vl-live *::before,
  .vl-live *::after {
    animation: none !important;
    transition: none !important;
    scroll-behavior: auto !important;
  }
  .vl-live .vl-tile-down__dot {
    border-top-color: currentColor;
  }
}
/* Focused camera viewer parity ------------------------------------------ */
.vl-live .vl-focus .vl-card > .vl-card-meta { display: none; }
.vl-live .vl-focus .vl-camera-tools {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  width: 100%;
  height: 48px;
  min-height: 48px;
  padding: 0 8px;
  border: 0;
  border-top: 0;
  background: var(--lv-video);
  color: var(--lv-on-video);
  box-shadow: none;
}
.vl-live .vl-focus .vl-camera-tools-info {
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
.vl-live .vl-focus .vl-camera-tools-controls {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  width: auto;
}
.vl-live .vl-focus .vl-camera-tools .vl-tool-btn,
.vl-live .vl-focus .vl-camera-tools .vl-action-btn,
.vl-live .vl-focus .vl-camera-tools .vl-focus-fullscreen {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  min-width: 44px;
  min-height: 44px;
  padding: 0;
  border: 0;
  border-radius: var(--lv-r-control);
  color: var(--lv-on-video);
  background: transparent;
}
.vl-live .vl-focus .vl-camera-tools .vl-focus-fullscreen svg {
  width: 22px;
  height: 22px;
}
.vl-live .vl-focus .vl-camera-tools .vl-tool-btn svg,
.vl-live .vl-focus .vl-camera-tools .vl-action-btn svg {
  width: 22px;
  height: 22px;
}
.vl-live .vl-focus .vl-camera-tools .vl-tool-btn:hover:not(:disabled),
.vl-live .vl-focus .vl-camera-tools .vl-action-btn:hover,
.vl-live .vl-focus .vl-camera-tools .vl-focus-fullscreen:hover {
  background: rgb(255 255 255 / 12%);
}
.vl-live .vl-focus .vl-camera-tools .vl-tool-btn:disabled { opacity: 0.45; }
.vl-live .vl-focus .vl-activity-head { display: none; }
.vl-live .vl-focus-activity {
  width: 100%;
  margin: 0;
  padding: 0 0 calc(12px + env(safe-area-inset-bottom, 0px));
  background: var(--lv-bg);
}
.vl-live .vl-activity-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 2px;
  width: 100%;
  overflow: visible;
  padding: 0;
}
.vl-live .vl-activity-card {
  width: 100%;
  flex: none;
  aspect-ratio: 16 / 9;
  border-radius: 0;
}
.vl-live .vl-activity-meta {
  align-items: flex-end;
  padding: 24px 8px 8px;
  background: linear-gradient(transparent, rgb(0 0 0 / 46%));
}
.vl-live .vl-activity-kind {
  display: inline-grid;
  place-items: center;
  width: 34px;
  height: 34px;
  border-radius: 8px;
  background: rgb(0 0 0 / 62%);
  color: #fff;
}
.vl-live .vl-activity-kind svg { width: 18px; height: 18px; }
.vl-live .vl-activity-time {
  padding: 4px 7px;
  border-radius: 6px;
  background: rgb(0 0 0 / 62%);
  color: #fff;
  font-size: var(--lv-fs-xs);
  font-weight: 600;
}
.vl-live .vl-focus .vl-focus-fullscreen {
  color: var(--lv-on-video);
}
@media (max-width: 640px) {
  .vl-live .vl-focus-toolbar {
    display: grid;
    grid-template-columns: 44px minmax(0, 1fr) 44px;
    align-items: center;
    gap: 4px;
    padding: 0 8px;
  }
  .vl-live .vl-focus-toolbar .vl-live-toolbar-filters {
    justify-content: center;
  }
  .vl-live .vl-focus-toolbar .vl-live-strip {
    justify-content: center;
  }
  .vl-live .vl-camera-picker-chip {
    width: 100%;
    justify-content: center;
  }
  .vl-live .vl-focus-toolbar .vl-live-toolbar-end {
    justify-content: flex-end;
  }
  .vl-live .vl-focus .vl-camera-tools {
    height: 48px;
    min-height: 48px;
    background: var(--lv-video);
  }
  .vl-live .vl-focus-stage { background: var(--lv-video); }
  .vl-live .vl-focus .vl-camera-tools-controls { width:100%; justify-content:space-between; padding:0 4px; }
  .vl-live .vl-focus .vl-camera-tools { height:44px; min-height:44px; padding:0; }
  .vl-live .vl-activity-grid { grid-template-columns:repeat(2,minmax(0,1fr)); gap:1px; }
  .vl-live .vl-activity-grid[data-columns="1"] { grid-template-columns:minmax(0,1fr); }
  .vl-live .vl-activity-kind { width:26px; height:24px; border-radius:5px; }
  .vl-live .vl-activity-kind svg { width:16px; height:16px; }
  .vl-live .vl-activity-meta { padding:14px 7px 6px; }
}
@media (min-width:1024px) and (min-height:620px) and (orientation:landscape) {
  .vl-live .vl-focus[data-activity="true"] {
    --lv-gallery-cols:4;
    --lv-gallery-thumb:calc((min(100vw,1640px) - 60px)/var(--lv-gallery-cols));
    --lv-gallery-height:calc(var(--lv-gallery-thumb)*.5625 + 104px);
    --lv-current-focus-w:min(100%,max(560px,calc((100dvh - 155px - var(--lv-gallery-height))*1.7778)));
    max-height:calc(100dvh - 50px);
    min-height:0;
    overflow:hidden;
  }
  .vl-live .vl-focus[data-activity="true"] .vl-focus-stage { padding:10px 12px 0; flex:none; }
  .vl-live .vl-focus[data-activity="true"] .vl-focus-activity {
    width:min(calc(100% - 24px),1640px); margin:12px auto; flex:0 1 var(--lv-gallery-height); min-height:0;
    overflow:auto; overscroll-behavior:contain; padding:8px; border:1px solid var(--lv-line); border-radius:12px; background:var(--lv-surface);
  }
  .vl-live .vl-focus[data-activity="true"] .vl-activity-head { display:flex; min-height:28px; margin:0 4px 4px; }
  .vl-live .vl-focus[data-activity="true"] .vl-activity-grid { grid-template-columns:repeat(var(--lv-gallery-cols),minmax(0,1fr)); gap:8px; }
  .vl-live .vl-focus[data-activity="true"] .vl-activity-card { border-radius:10px; }
  .vl-live .vl-focus .vl-activity-columns { display:none; }
  .vl-live .vl-focus .vl-camera-tools { height:44px; min-height:44px; background:var(--lv-surface); color:var(--lv-text); }
  .vl-live .vl-focus .vl-camera-tools :is(.vl-tool-btn,.vl-action-btn,.vl-focus-fullscreen) { color:var(--lv-text-2); }
}
@media(min-width:1600px) and (min-height:620px) { .vl-live .vl-focus[data-activity="true"] { --lv-gallery-cols:5; } }
@media(min-width:1024px) and (min-height:1040px) { .vl-live .vl-focus[data-activity="true"] { --lv-gallery-height:calc(2 * (var(--lv-gallery-thumb)*.5625 + 28px) + 82px); } }
.vl-live .vl-focus[data-reviewing="true"] .vl-focus-stage { display:none; }
.vl-live .vl-focus-review[hidden] { display:none; }
.vl-live .vl-focus-review { width:min(100%,var(--lv-current-focus-w)); margin:0 auto; flex:none; min-width:0; }
.vl-live .vl-review-picture { position:relative; background:var(--lv-video); aspect-ratio:16/9; }
.vl-live .vl-review-picture video { width:100%; height:100%; object-fit:contain; display:block; }
.vl-live .vl-review-status { position:absolute; bottom:8px; left:8px; color:white; background:rgb(0 0 0 / 65%); padding:4px; border-radius:5px; }
.vl-live .vl-review-status:empty { display:none; }
.vl-live .vl-review-row { display:flex; align-items:center; gap:3px; min-height:44px; padding:0 4px; background:var(--lv-bg); border-bottom:1px solid var(--lv-line-soft); }
.vl-live .vl-review-row button { flex:none; display:grid; place-items:center; width:44px; height:44px; padding:0; color:var(--lv-text); background:transparent; border:0; border-radius:8px; cursor:pointer; }
.vl-live .vl-review-row button:hover { background:var(--lv-hover); }
.vl-live .vl-review-row .vl-event-seek { --seek-accent:var(--lv-accent); --seek-text:var(--lv-text); --seek-surface:var(--lv-surface); }
.vl-live .vl-review-picture { cursor:pointer; }
.vl-live .vl-review-status { pointer-events:none; }
.vl-live .vl-review-options-wrap { position:relative; flex:none; display:flex; }
.vl-live .vl-review-menu { position:absolute; z-index:8; right:0; bottom:calc(100% + 6px); display:flex; align-items:center; justify-content:center; gap:0; width:max-content; max-width:calc(100vw - 32px); padding:3px; border-radius:18px; background:var(--lv-float); color:var(--lv-text); box-shadow:var(--lv-shadow-float); backdrop-filter:blur(16px); }
.vl-live .vl-review-menu[hidden] { display:none; }
.vl-live .vl-review-menu :is(button,a) { display:grid; place-items:center; flex:none; width:44px; min-height:44px; height:44px; padding:0; color:var(--lv-text); background:transparent; border:0; border-radius:var(--lv-r-control); text-decoration:none; cursor:pointer; }
.vl-live .vl-review-menu :is(button,a)>span { display:none; }
.vl-live .vl-review-menu :is(button,a):hover,.vl-live .vl-review-menu :is(button,a):focus-visible { background:var(--lv-hover); }
.vl-live .vl-review-menu :is(button,a):focus-visible { outline:2px solid var(--lv-accent); outline-offset:-2px; }
.vl-live .vl-focus-review:fullscreen { width:100%; height:100%; display:flex; flex-direction:column; justify-content:center; background:var(--lv-video); }
.vl-live .vl-focus-review:fullscreen .vl-review-picture { flex:1; min-height:0; aspect-ratio:auto; }
.vl-live .vl-review-row span { flex:none; font-size:12px; white-space:nowrap; font-variant-numeric:tabular-nums; }
.vl-live .vl-activity-card[aria-current="true"] { outline:1px solid var(--lv-text-2); outline-offset:-1px; }
@media(max-width:640px) {
  .vl-live .vl-focus-review { width:100%; }
  .vl-live .vl-review-row button { width:44px; height:44px; background:transparent; }

}
`;

/* Wall layout definitions and auto-grid sizing. */
const LAYOUTS = Object.freeze([
  { id: "auto", label: "Auto" },
  { id: "1", label: "1", cols: 1, rows: 1 },
  { id: "4", label: "2 × 2", cols: 2, rows: 2 },
  { id: "9", label: "3 × 3", cols: 3, rows: 3 },
  { id: "16", label: "4 × 4", cols: 4, rows: 4 },
  { id: "25", label: "5 × 5", cols: 5, rows: 5 },
  { id: "1+2", label: "1 + 2", cols: 3, rows: 2, hero: 2 },
  { id: "1+4", label: "1 + 4", cols: 4, rows: 2, hero: 2 },
  { id: "1+5", label: "1 + 5", cols: 3, rows: 3, hero: 2 },
  { id: "1+6", label: "1 + 6", cols: 5, rows: 2, hero: 2 },
  { id: "1+7", label: "1 + 7", cols: 4, rows: 4, hero: 3 },
]);

const AUTO_STEPS = [
  [1, 1, 1],
  [2, 2, 1],
  [4, 2, 2],
  [6, 3, 2],
  [9, 3, 3],
  [12, 4, 3],
  [16, 4, 4],
];

const AUTO_MAX = 20;
const TILE_RATIO = 16 / 9;

function capacity(layout) {
  if (!layout || !layout.cols) return 16;
  const hero = layout.hero || 1;
  return layout.cols * layout.rows - hero * hero + 1;
}

function candidates(count, landscape) {
  const fits = (cap) => cap <= AUTO_MAX && cap >= count && cap - count <= 1;
  const list = [];
  for (let cols = 1; cols <= 6; cols += 1) {
    for (let rows = 1; rows <= 6; rows += 1) {
      const cap = cols * rows;
      if (fits(cap)) list.push({ cols, rows, hero: 0, capacity: cap });
    }
  }
  if (count < 3) return list;
  const heroes = [];
  for (const hero of [2, 3]) {
    for (let rows = hero; rows <= 4; rows += 1) {
      for (let cols = hero + 1; cols <= 8; cols += 1) {
        const cap = cols * rows - hero * hero + 1;
        if (fits(cap)) heroes.push({ cols, rows, hero, capacity: cap });
      }
    }
  }
  return count === 3 && landscape
    ? heroes.filter((shape) => shape.capacity === count)
    : [...list, ...heroes];
}

function autoGrid(count, width, height) {
  const wanted = Math.max(1, Math.min(count, AUTO_MAX));
  const stageAspect = width / height;
  let best = null;
  for (const candidate of candidates(wanted, stageAspect >= 1)) {
    const { cols, rows, hero = 0, capacity: cap } = candidate;
    const tileWidth = Math.min(width / cols, (height / rows) * TILE_RATIO);
    const tileArea = tileWidth * ((tileWidth * 9) / 16);
    const area = (wanted - 1 + Math.max(1, hero) ** 2) * tileArea;
    const wallAspect = (cols * TILE_RATIO) / rows;
    const score = [
      -Math.round(area),
      cap - wanted,
      Math.abs(Math.log(wallAspect / stageAspect)),
    ];
    if (
      !best ||
      score[0] < best.score[0] ||
      (score[0] === best.score[0] &&
        (score[1] < best.score[1] ||
          (score[1] === best.score[1] && score[2] < best.score[2])))
    ) {
      best = { ...candidate, score, area: Math.round(area) };
    }
  }
  return (
    best || {
      cols: 1,
      rows: 1,
      hero: 0,
      capacity: 1,
      score: [0, 0, 0],
      area: 0,
    }
  );
}

function resolveLayout(id, count, stage) {
  const chosen = LAYOUTS.find((layout) => layout.id === id) || LAYOUTS[0];
  if (chosen.cols) return { ...chosen, capacity: capacity(chosen) };
  if (stage && stage.width > 0 && stage.height > 0) {
    const { cols, rows, hero = 0, capacity: cap } = autoGrid(
      count,
      stage.width,
      stage.height,
    );
    return { ...chosen, cols, rows, hero, capacity: cap };
  }
  const [cap, cols, rows] =
    AUTO_STEPS.find(([max]) => count <= max) || AUTO_STEPS[AUTO_STEPS.length - 1];
  return { ...chosen, cols, rows, capacity: cap };
}

function pageCount(count, layout) {
  return Math.max(1, Math.ceil(count / Math.max(1, layout.capacity || 1)));
}

function pageOf(index, layout) {
  return Math.floor(index / Math.max(1, layout.capacity || 1));
}

function createStyleElement() {
  const style = document.createElement("style");
  style.id = LIVE_STYLE_ID;
  style.textContent = LIVE_CSS + EVENT_PLAYBAR_CSS;
  return style;
}

const SVG_NS = "http://www.w3.org/2000/svg";

const EXTRA_ICONS = Object.freeze({
  panelLeft: [
    "M5.5 4.5h13a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-11a2 2 0 0 1 2-2Z",
    "M9 4.5v15",
  ],
  chevronUp: ["M6 15l6-6 6 6"],
  arrowLeft: ["M19 12H5", "M11 6l-6 6 6 6"],
  expand: ["M8 3H3v5", "M16 3h5v5", "M3 16v5h5", "M16 21h5v-5"],
  contract: ["M3 8h5V3", "M16 3v5h5", "M3 16h5v5", "M16 21v-5h5"],
  pause: ["M8 5v14", "M16 5v14"],
  options: ["M4 7h8M16 7h4M4 12h2M10 12h10M4 17h6M14 17h6", "M14 5a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z", "M8 10a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z", "M12 15a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z"],
  snapshot: [
    "M4 8h4l1.5-2h5L16 8h4a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1Z",
    "M12 10.5a3.5 3.5 0 1 0 0 7a3.5 3.5 0 0 0 0-7Z",
  ],
  person: ["M12 8.5a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z", "M5.5 21a6.5 6.5 0 0 1 13 0"],
  vehicle: [
    "M3.5 16v-3l2-5h13l2 5v3h-17Z",
    "M7.5 16.5a1.7 1.7 0 1 0 0 3.4 1.7 1.7 0 0 0 0-3.4Z",
    "M16.5 16.5a1.7 1.7 0 1 0 0 3.4 1.7 1.7 0 0 0 0-3.4Z",
  ],
  animal: [
    "M6 10.5a1.6 1.6 0 1 0 0-3.2 1.6 1.6 0 0 0 0 3.2Z",
    "M10 6.8a1.6 1.6 0 1 0 0-3.2 1.6 1.6 0 0 0 0 3.2Z",
    "M14 6.8a1.6 1.6 0 1 0 0-3.2 1.6 1.6 0 0 0 0 3.2Z",
    "M18 10.5a1.6 1.6 0 1 0 0-3.2 1.6 1.6 0 0 0 0 3.2Z",
    "M12 11.5c-2.8 0-5 3.4-5 5.4 0 2 2.2 2.8 5 2.8s5-.8 5-2.8c0-2-2.2-5.4-5-5.4Z",
  ],
  motion: ["M3 12h3l3-7 4 14 3-7h5"],
});

function createExtraIcon(name, size = 20) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.7");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  for (const d of EXTRA_ICONS[name] || EXTRA_ICONS.snapshot) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
  }
  return svg;
}

function makeIcon(name, size = 20) {
  if (EXTRA_ICONS[name]) return createExtraIcon(name, size);
  return createIcon(name, size);
}

function createLayoutGlyph(layout) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "vl-layout-glyph");
  svg.setAttribute("aria-hidden", "true");
  const cols = layout && layout.cols ? layout.cols : 2;
  const rows = layout && layout.rows ? layout.rows : 2;
  const hero = layout && layout.hero ? layout.hero : 0;
  const w = 18 / cols;
  const h = 12 / rows;
  const rect = (x, y, rw, rh, rx) => {
    const el = document.createElementNS(SVG_NS, "rect");
    el.setAttribute("x", String(x));
    el.setAttribute("y", String(y));
    el.setAttribute("width", String(rw));
    el.setAttribute("height", String(rh));
    el.setAttribute("rx", String(rx));
    svg.appendChild(el);
  };
  if (!layout || !layout.cols) {
    rect(3, 6, 18, 12, 1.5);
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", "M8 12h8M12 9.5v5");
    svg.appendChild(path);
    return svg;
  }
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      if (hero && r < hero && c < hero) continue;
      rect(3 + c * w, 6 + r * h, w - 1, h - 1, 0.6);
    }
  }
  if (hero) rect(3, 6, hero * w - 1, hero * h - 1, 0.8);
  return svg;
}

let viewInstanceSeq = 0;
let viewerSeq = 0;

function safeReadStorage(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeWriteStorage(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Persistence is optional.
  }
}

function normalizeSelection(value) {
  if (value === null || value === undefined) return null;
  if (!Array.isArray(value)) return null;
  const seen = new Set();
  const result = [];
  for (const item of value) {
    if (typeof item === "string" && item && !seen.has(item)) {
      seen.add(item);
      result.push(item);
    }
  }
  return result;
}

function sameSelection(left, right) {
  if (left === null || right === null) return left === right;
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

function camerasFromState(state) {
  if (!state || !Array.isArray(state.cameras)) return [];
  return state.cameras.filter(
    (camera) =>
      camera &&
      typeof camera === "object" &&
      typeof camera.uidd === "string" &&
      camera.uidd,
  );
}

function cameraName(camera) {
  if (camera && typeof camera.name === "string" && camera.name.trim()) {
    return camera.name.trim();
  }
  if (camera && typeof camera.uidd === "string" && camera.uidd) return camera.uidd;
  return "Camera";
}

function cameraStatus(camera) {
  const status = camera && camera.status;
  if (status === "online" || status === "offline" || status === "unknown") {
    return status;
  }
  if (camera && camera.online === true) return "online";
  if (camera && camera.online === false) return "offline";
  return "unknown";
}

function statusLabel(status) {
  if (status === "online") return "Online";
  if (status === "offline") return "Offline";
  return "Unknown";
}

function sanitizeText(value, fallback) {
  if (typeof value !== "string") return fallback;
  const cleaned = value
    .replace(/(?:https?:\/\/|\/api\/videoloft\/media\/)[^\s"'<>]+/gi, "[link]")
    .replace(/[\r\n\t]+/g, " ")
    .trim()
    .slice(0, 240);
  return cleaned || fallback;
}

function playbackLabel(state, protocol) {
  if (state === "starting") return "Connecting…";
  if (state === "live") {
    if (protocol === "webrtc") return "Live via WebRTC";
    if (protocol === "hls") return "Live via HLS";
    return "Live";
  }
  if (state === "unavailable") return "Unavailable";
  if (state === "error") return "Playback error";
  return "Not playing";
}

function newViewerId() {
  viewerSeq += 1;
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return `vl-${crypto.randomUUID()}`;
    }
  } catch {
    // Fall back to a time and sequence based id.
  }
  const random = Math.random().toString(36).slice(2, 8);
  return `vl-${Date.now().toString(36)}-${viewerSeq}-${random}`;
}

function parseExpiry(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

function safeImageUrl(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return trimmed;
  if (/^(blob:|data:image\/)/i.test(trimmed)) return trimmed;
  return null;
}

function formatClock(ms) {
  try {
    return new Date(ms).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    });
  } catch {
    return "";
  }
}

function formatEventTitle(ms) {
  try {
    return new Date(ms).toLocaleString([], {
      weekday: "short",
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return "";
  }
}

function eventLabels(event) {
  const out = [];
  const add = (value) => {
    if (typeof value !== "string") return;
    const cleaned = sanitizeText(value, "");
    if (!cleaned) return;
    const lower = cleaned.toLowerCase();
    if (!out.some((item) => item.toLowerCase() === lower)) out.push(cleaned);
  };
  if (Array.isArray(event && event.labels)) event.labels.forEach(add);
  add(event && event.event_type);
  return out;
}

function validEvent(event) {
  return (
    event &&
    typeof event === "object" &&
    typeof event.id === "string" &&
    event.id &&
    typeof event.start_ms === "number" &&
    Number.isFinite(event.start_ms)
  );
}

/**
 * @param {import("./api.js").VideoloftClient} client
 * @param {{
 *   getState: () => object | null,
 *   getSelectedCameras: () => string[] | null,
 *   onCamerasChanged?: (callback: (selection: string[] | null) => void) => (() => void) | void,
 *   openUrl?: (url: string) => void,
 *   showToast?: (message: string, kind?: string) => void,
 * }} ctx
 */
export function createLiveView(client, ctx) {
  viewInstanceSeq += 1;

  let destroyed = false;
  let active = false;
  let selection = normalizeSelection(ctx?.getSelectedCameras?.());
  let focusUid = null;
  let layoutId = "auto";
  let streamQuality = safeReadStorage(QUALITY_STORAGE_KEY) === "sd" ? "sd" : "hd";
  let wallPage = 0;
  let statusFilter = "all";
  let namesShown = safeReadStorage(NAMES_STORAGE_KEY) !== "hidden";
  let presenting = false;
  let presentIdle = false;
  let presentTimer = null;
  let wideWall =
    typeof matchMedia === "function"
      ? matchMedia("(min-width: 700px)").matches
      : true;
  let stageSize = null;
  let focusMenuOpen = false;
  let focusActivitySeq = 0;
  let focusActivityUid = null;
  let focusReview = null;
  let focusReviewPlayer = null;
  let focusReviewGeneration = 0;
  let activityColumns = null;
  try {
    const value = JSON.parse(safeReadStorage("videoloft-events-filters-v1") || "{}").columns;
    if (value === 1 || value === 2) activityColumns = value;
  } catch {}

  let fullscreenFocus = false;
  let unsubscribe = null;
  let arranging = false;
  let dropTargetUid = null;
  let dragSourceUid = null;
  let touchDrag = null;
  let swallowGridClick = false;
  let renderState = { list: [], pageSessions: [], page: 0, totalPages: 1, shape: null };
  let orderIds = [];

  const storedLayout = safeReadStorage(LAYOUT_STORAGE_KEY);
  if (storedLayout && LAYOUTS.some((layout) => layout.id === storedLayout)) {
    layoutId = storedLayout;
  }
  try {
    const parsedOrder = JSON.parse(safeReadStorage(ORDER_STORAGE_KEY) || "[]");
    if (Array.isArray(parsedOrder)) {
      orderIds = parsedOrder.filter(
        (item) => typeof item === "string" && item,
      );
    }
  } catch {
    orderIds = [];
  }

  const sessions = new Map();
  let intersectionObserver = null;
  let resizeObserver = null;
  let mediaQuery = null;

  const element = document.createElement("section");
  element.className = "vl-live";
  element.setAttribute("data-testid", "live-view");
  element.setAttribute("data-view", "grid");
  element.setAttribute("aria-label", "Live cameras");
  element.appendChild(createStyleElement());

  /* Toolbar --------------------------------------------------------------- */
  const toolbar = document.createElement("header");
  toolbar.className = "vl-live-toolbar";

  const camerasToggle = document.createElement("button");
  camerasToggle.type = "button";
  camerasToggle.className = "vl-live-tool vl-live-tool--cameras";
  camerasToggle.setAttribute("data-testid", "live-cameras-toggle");
  camerasToggle.setAttribute("aria-label", "Show camera list");
  camerasToggle.title = "Show camera list";
  const camerasToggleIcon = createExtraIcon("panelLeft", 18);
  const camerasToggleLabel = document.createElement("span");
  camerasToggleLabel.className = "vl-live-tool-label";
  camerasToggleLabel.textContent = "Cameras";
  camerasToggle.append(camerasToggleIcon, camerasToggleLabel);

  const srTitle = document.createElement("h1");
  srTitle.className = "vl-sr-only";

  const arrangeHint = document.createElement("p");
  arrangeHint.className = "vl-arrange-hint";
  arrangeHint.textContent = "Move cameras into order";
  arrangeHint.hidden = true;

  const toolbarFilters = document.createElement("div");
  toolbarFilters.className = "vl-live-toolbar-filters";
  const toolbarStrip = document.createElement("div");
  toolbarStrip.className = "vl-live-strip";
  toolbarStrip.setAttribute("role", "group");
  toolbarStrip.setAttribute("aria-label", "Live filters");

  // Status filter chip + menu.
  const statusWrap = document.createElement("div");
  statusWrap.className = "vl-menu-wrap";
  const statusChip = document.createElement("button");
  statusChip.type = "button";
  statusChip.className = "vl-live-chip vl-live-chip--menu";
  statusChip.setAttribute("data-testid", "live-status-chip");
  statusChip.setAttribute("aria-haspopup", "menu");
  statusChip.setAttribute("aria-expanded", "false");
  const statusChipDot = document.createElement("span");
  statusChipDot.className = "vl-live-status-dot";
  statusChipDot.setAttribute("aria-hidden", "true");
  const statusChipLabel = document.createElement("span");
  const statusChipCount = document.createElement("span");
  statusChipCount.className = "vl-live-chip-count";
  statusChip.append(
    statusChipDot,
    statusChipLabel,
    statusChipCount,
    createIcon("chevronDown", 14),
  );
  const statusMenu = document.createElement("div");
  statusMenu.className = "vl-menu";
  statusMenu.setAttribute("role", "menu");
  statusMenu.setAttribute("aria-label", "Show cameras");
  statusMenu.hidden = true;
  statusWrap.append(statusChip, statusMenu);

  // Camera selection chip (opens the shell camera sidebar).
  const cameraChip = document.createElement("button");
  cameraChip.type = "button";
  cameraChip.className = "vl-live-chip";
  cameraChip.setAttribute("data-testid", "live-camera-picker");
  cameraChip.title = "Choose cameras";
  cameraChip.append(createIcon("live", 15), document.createElement("span"));
  const cameraChipText = cameraChip.lastElementChild;

  toolbarStrip.append(statusWrap, cameraChip);
  toolbarFilters.appendChild(toolbarStrip);

  const toolbarEnd = document.createElement("div");
  toolbarEnd.className = "vl-live-toolbar-end";

  const pager = document.createElement("div");
  pager.className = "vl-live-pager";
  pager.setAttribute("role", "group");
  pager.setAttribute("aria-label", "Camera pages");
  const pagePrev = document.createElement("button");
  pagePrev.type = "button";
  pagePrev.className = "vl-live-tool";
  pagePrev.setAttribute("data-testid", "live-page-prev");
  pagePrev.setAttribute("aria-label", "Previous page");
  pagePrev.title = "Previous page";
  pagePrev.appendChild(createIcon("chevronLeft", 18));
  const pageLabel = document.createElement("span");
  pageLabel.className = "vl-live-pager-label";
  pageLabel.setAttribute("aria-live", "polite");
  const pageNext = document.createElement("button");
  pageNext.type = "button";
  pageNext.className = "vl-live-tool";
  pageNext.setAttribute("data-testid", "live-page-next");
  pageNext.setAttribute("aria-label", "Next page");
  pageNext.title = "Next page";
  pageNext.appendChild(createIcon("chevronRight", 18));
  pager.append(pagePrev, pageLabel, pageNext);
  pager.hidden = true;

  // View menu: layout, names, present.
  const viewWrap = document.createElement("div");
  viewWrap.className = "vl-menu-wrap";
  const viewButton = document.createElement("button");
  viewButton.type = "button";
  viewButton.className = "vl-live-chip vl-live-chip--menu vl-view-button";
  viewButton.setAttribute("data-testid", "live-view-menu");
  viewButton.setAttribute("aria-haspopup", "menu");
  viewButton.setAttribute("aria-expanded", "false");
  viewButton.title = "View: layouts, camera names";
  const viewGlyphWrap = document.createElement("span");
  viewGlyphWrap.className = "vl-menu__glyph vl-view-glyph";
  const viewLabel = document.createElement("span");
  viewLabel.textContent = "View";
  viewButton.append(
    viewGlyphWrap,
    viewLabel,
    createIcon("chevronDown", 14),
  );
  const viewMenu = document.createElement("div");
  viewMenu.className = "vl-menu vl-menu--end vl-menu--view";
  viewMenu.setAttribute("role", "menu");
  viewMenu.setAttribute("aria-label", "View");
  viewMenu.hidden = true;
  viewWrap.append(viewButton, viewMenu);

  const wallFullscreen = document.createElement("button");
  wallFullscreen.type = "button";
  wallFullscreen.className = "vl-live-tool vl-live-wall-fullscreen";
  wallFullscreen.setAttribute("data-testid", "live-wall-fullscreen");
  wallFullscreen.setAttribute("aria-label", "Full screen wall");
  wallFullscreen.title = "Full screen";
  wallFullscreen.appendChild(createExtraIcon("expand", 18));

  const arrangeDone = document.createElement("button");
  arrangeDone.type = "button";
  arrangeDone.className = "vl-arrange-done";
  arrangeDone.setAttribute("data-testid", "live-arrange-done");
  arrangeDone.setAttribute("aria-label", "Done arranging");
  arrangeDone.textContent = "Done";
  arrangeDone.hidden = true;

  toolbarEnd.append(pager, viewWrap, arrangeDone, wallFullscreen);
  toolbar.append(camerasToggle, arrangeHint, toolbarFilters, toolbarEnd);

  /* Wall body ------------------------------------------------------------- */
  const body = document.createElement("div");
  body.className = "vl-live-body";
  const stage = document.createElement("div");
  stage.className = "vl-live-stage";
  stage.setAttribute("data-testid", "live-stage");

  const grid = document.createElement("section");
  grid.className = "vl-grid vl-live-grid";
  grid.setAttribute("data-testid", "live-grid");
  grid.setAttribute("aria-label", "Live cameras");

  const empty = document.createElement("div");
  empty.className = "vl-empty";
  empty.setAttribute("data-testid", "live-empty");
  empty.hidden = true;
  const emptyIcon = document.createElement("span");
  emptyIcon.className = "vl-empty-icon";
  emptyIcon.setAttribute("aria-hidden", "true");
  emptyIcon.appendChild(createIcon("camera", 40));
  const emptyTitle = document.createElement("h2");
  emptyTitle.className = "vl-empty-title";
  const emptyHint = document.createElement("p");
  emptyHint.className = "vl-empty-hint";
  empty.append(emptyIcon, emptyTitle, emptyHint);

  stage.append(grid, empty);
  body.appendChild(stage);

  /* Focused viewer -------------------------------------------------------- */
  const focus = document.createElement("section");
  focus.className = "vl-focus";
  focus.setAttribute("data-testid", "live-focus");
  focus.setAttribute("data-state", "idle");
  focus.hidden = true;

  const focusToolbar = document.createElement("header");
  focusToolbar.className = "vl-focus-toolbar";

  const backBtn = document.createElement("button");
  backBtn.type = "button";
  backBtn.className = "vl-live-tool vl-back";
  backBtn.setAttribute("data-testid", "live-back");
  backBtn.setAttribute("aria-label", "Back to cameras");
  backBtn.title = "Back to cameras";
  const backArrow = createExtraIcon("arrowLeft", 22);
  backArrow.classList.add("vl-back-arrow");
  const backGrid = createIcon("grid", 20);
  backGrid.classList.add("vl-back-desktop");
  const backLabel = document.createElement("span");
  backLabel.className = "vl-back-label";
  backLabel.textContent = "Cameras";
  backBtn.append(backArrow, backGrid, backLabel);

  const focusFilters = document.createElement("div");
  focusFilters.className = "vl-live-toolbar-filters";
  const focusStrip = document.createElement("div");
  focusStrip.className = "vl-live-strip";
  const focusPickerWrap = document.createElement("div");
  focusPickerWrap.className = "vl-menu-wrap";
  const focusPicker = document.createElement("button");
  focusPicker.type = "button";
  focusPicker.className = "vl-live-chip vl-camera-picker-chip";
  focusPicker.setAttribute("data-testid", "live-focus-camera-picker");
  focusPicker.setAttribute("aria-haspopup", "menu");
  focusPicker.setAttribute("aria-expanded", "false");
  const focusTitle = document.createElement("span");
  focusTitle.className = "vl-focus-title";
  focusTitle.setAttribute("data-testid", "live-focus-name");
  focusPicker.append(focusTitle, createIcon("chevronDown", 14));
  const focusMenu = document.createElement("div");
  focusMenu.className = "vl-menu";
  focusMenu.setAttribute("role", "menu");
  focusMenu.setAttribute("aria-label", "Cameras");
  focusMenu.hidden = true;
  focusPickerWrap.append(focusPicker, focusMenu);
  focusStrip.appendChild(focusPickerWrap);
  focusFilters.appendChild(focusStrip);

  const focusEnd = document.createElement("div");
  focusEnd.className = "vl-live-toolbar-end";
  const focusPager = document.createElement("div");
  focusPager.className = "vl-focus-pager";
  focusPager.setAttribute("role", "group");
  focusPager.setAttribute("aria-label", "Camera navigation");
  const focusPrev = document.createElement("button");
  focusPrev.type = "button";
  focusPrev.className = "vl-live-tool";
  focusPrev.setAttribute("data-testid", "live-focus-prev");
  focusPrev.setAttribute("aria-label", "Previous camera");
  focusPrev.title = "Previous camera";
  focusPrev.appendChild(createIcon("chevronLeft", 18));
  const focusPagerLabel = document.createElement("span");
  focusPagerLabel.className = "vl-live-pager-label";
  focusPagerLabel.setAttribute("aria-live", "polite");
  const focusNext = document.createElement("button");
  focusNext.type = "button";
  focusNext.className = "vl-live-tool";
  focusNext.setAttribute("data-testid", "live-focus-next");
  focusNext.setAttribute("aria-label", "Next camera");
  focusNext.title = "Next camera";
  focusNext.appendChild(createIcon("chevronRight", 18));
  focusPager.append(focusPrev, focusPagerLabel, focusNext);

  const focusFullscreen = document.createElement("button");
  focusFullscreen.type = "button";
  focusFullscreen.className = "vl-live-tool vl-focus-fullscreen";
  focusFullscreen.setAttribute("data-testid", "live-fullscreen");
  focusFullscreen.setAttribute("aria-label", "Fullscreen video");
  focusFullscreen.title = "Full screen";
  focusFullscreen.appendChild(createExtraIcon("expand", 18));
  const focusGear = document.createElement("button");
  focusGear.type = "button";
  focusGear.className = "vl-live-tool vl-focus-gear";
  focusGear.setAttribute("data-testid", "live-focus-settings");
  focusGear.setAttribute("aria-label", "Open settings");
  focusGear.title = "Settings";
  focusGear.appendChild(createIcon("settings", 20));
  focusGear.addEventListener("click", () => {
    if (ctx && typeof ctx.openSettings === "function") ctx.openSettings();
    else if (ctx && typeof ctx.openAppearance === "function") ctx.openAppearance();
  });
  focusEnd.append(focusPager, focusGear, focusFullscreen);

  focusToolbar.append(backBtn, focusFilters, focusEnd);

  const focusStage = document.createElement("div");
  focusStage.className = "vl-focus-stage";
  focusStage.setAttribute("data-testid", "live-focus-stage");

  const focusActivity = document.createElement("section");
  focusActivity.className = "vl-focus-activity";
  focusActivity.setAttribute("data-testid", "live-focus-activity");
  focusActivity.setAttribute("aria-label", "Recent camera activity");
  focusActivity.hidden = true;
  const focusActivityHead = document.createElement("div");
  focusActivityHead.className = "vl-activity-head";
  const focusActivityTitle = document.createElement("h2");
  focusActivityTitle.textContent = "Events";
  const focusActivityCount = document.createElement("span");
  focusActivityCount.className = "vl-activity-count";
  focusActivityHead.append(focusActivityTitle, focusActivityCount);
  const focusActivityGrid = document.createElement("div");
  focusActivityGrid.className = "vl-activity-grid";
  focusActivity.append(focusActivityHead, focusActivityGrid);

  const focusReviewHost = document.createElement("section");
  focusReviewHost.className = "vl-focus-review";
  focusReviewHost.setAttribute("data-testid", "live-event-review");
  focusReviewHost.hidden = true;
  focus.append(focusToolbar, focusStage, focusReviewHost, focusActivity);

  function columnsForScreen() {
    return activityColumns || (window.innerWidth >= 380 ? 2 : 1);
  }
  function updateActivityColumns() {
    focusActivityGrid.dataset.columns = String(columnsForScreen());
    element.querySelectorAll(".vl-activity-columns").forEach(btn => {
      btn.setAttribute("aria-label", `Event layout: ${columnsForScreen()} columns`);
      btn.replaceChildren(createLayoutGlyph({cols: columnsForScreen(), rows: 2}));
    });
  }
  function toggleActivityColumns() {
    activityColumns = columnsForScreen() === 2 ? 1 : 2;
    try {
      const filters = JSON.parse(safeReadStorage("videoloft-events-filters-v1") || "{}");
      safeWriteStorage("videoloft-events-filters-v1", JSON.stringify({...filters, columns:activityColumns}));
    } catch {}
    updateActivityColumns();
  }
  updateActivityColumns();


  const presentExit = document.createElement("button");
  presentExit.type = "button";
  presentExit.className = "vl-present-exit";
  presentExit.textContent = "Exit presentation";
  presentExit.hidden = true;

  const announcer = document.createElement("span");
  announcer.className = "vl-sr-only";
  announcer.setAttribute("role", "status");
  announcer.setAttribute("aria-live", "polite");

  element.append(srTitle, toolbar, body, focus, presentExit, announcer);

  /* Menus ----------------------------------------------------------------- */
  const menuEntries = [
    { wrap: statusWrap, trigger: statusChip, menu: statusMenu, build: buildStatusMenu },
    { wrap: viewWrap, trigger: viewButton, menu: viewMenu, build: buildViewMenu },
    { wrap: focusPickerWrap, trigger: focusPicker, menu: focusMenu, build: buildFocusMenu },
  ];

  function closeMenus() {
    for (const entry of menuEntries) {
      entry.menu.hidden = true;
      entry.trigger.setAttribute("aria-expanded", "false");
    }
    focusMenuOpen = false;
  }

  function positionMenu(entry) {
    const rect = entry.trigger.getBoundingClientRect();
    const viewW = window.innerWidth || 1024;
    const viewH = window.innerHeight || 768;
    const maxH = Math.max(140, Math.min(520, viewH - 24));
    entry.menu.style.setProperty("--menu-h", `${maxH}px`);
    entry.menu.style.setProperty("--menu-x", "12px");
    entry.menu.style.setProperty("--menu-y", `${Math.round(rect.bottom + 4)}px`);
    const width = Math.min(Math.max(entry.menu.offsetWidth || 200, 188), viewW - 24);
    let left = rect.right - width;
    if (entry.menu === statusMenu) left = rect.left;
    left = Math.max(12, Math.min(left, viewW - 12 - width));
    let top = Math.round(rect.bottom + 4);
    const height = Math.min(entry.menu.offsetHeight || 200, maxH);
    if (top + height > viewH - 8 && rect.top > height + 12) {
      top = Math.max(8, Math.round(rect.top - height - 4));
    }
    entry.menu.style.setProperty("--menu-x", `${Math.round(left)}px`);
    entry.menu.style.setProperty("--menu-y", `${top}px`);
  }

  function wireMenu(entry) {
    entry.trigger.addEventListener("click", (event) => {
      event.stopPropagation();
      const wasOpen = !entry.menu.hidden;
      closeMenus();
      if (wasOpen) return;
      entry.build();
      entry.menu.hidden = false;
      entry.trigger.setAttribute("aria-expanded", "true");
      if (entry.menu === focusMenu) focusMenuOpen = true;
      positionMenu(entry);
      const first = entry.menu.querySelector("button:not(:disabled)");
      if (first) {
        try {
          first.focus({ preventScroll: true });
        } catch {
          first.focus?.();
        }
      }
    });
    entry.menu.addEventListener("click", (event) => event.stopPropagation());
    entry.menu.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeMenus();
        entry.trigger.focus();
        return;
      }
      const items = [...entry.menu.querySelectorAll("button:not(:disabled)")];
      if (!items.length) return;
      const index = items.indexOf(document.activeElement);
      if (event.key === "ArrowDown") {
        event.preventDefault();
        items[(index + 1 + items.length) % items.length].focus();
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        items[(index - 1 + items.length) % items.length].focus();
      } else if (event.key === "Home") {
        event.preventDefault();
        items[0].focus();
      } else if (event.key === "End") {
        event.preventDefault();
        items[items.length - 1].focus();
      }
    });
  }
  menuEntries.forEach(wireMenu);

  function menuButton({ role, checked, icon, label, small, onSelect, disabled }) {
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("role", role);
    if (role === "menuitemradio" || role === "menuitemcheckbox") {
      button.setAttribute("aria-checked", checked ? "true" : "false");
    }
    if (disabled) button.disabled = true;
    if (icon) button.appendChild(icon);
    const text = document.createElement("span");
    text.className = "vl-menu__name";
    text.textContent = label;
    button.appendChild(text);
    if (small) {
      const smallEl = document.createElement("small");
      smallEl.textContent = small;
      button.appendChild(smallEl);
    }
    if (checked) {
      const check = createIcon("check", 16);
      check.classList.add("vl-menu-check");
      button.appendChild(check);
    }
    button.addEventListener("click", () => {
      closeMenus();
      if (typeof onSelect === "function") onSelect();
    });
    return button;
  }

  function currentStatusCounts() {
    const cameras = camerasFromState(getState());
    const selected = selectedCamerasFor(cameras);
    const counts = { all: selected.length, online: 0, offline: 0 };
    for (const camera of selected) {
      const status = cameraStatus(camera);
      if (status === "online") counts.online += 1;
      else if (status === "offline") counts.offline += 1;
    }
    return counts;
  }

  function buildStatusMenu() {
    const counts = currentStatusCounts();
    const entries = [
      { value: "all", label: "All", dot: "" },
      { value: "online", label: "Online", dot: "online" },
      { value: "offline", label: "Offline", dot: "offline" },
    ];
    const nodes = entries.map((entry) => {
      const dot = document.createElement("span");
      dot.className = "vl-live-status-dot";
      if (entry.dot) dot.dataset.status = entry.dot;
      const disabled =
        entry.value !== "all" &&
        entry.value !== statusFilter &&
        !counts[entry.value];
      return menuButton({
        role: "menuitemradio",
        checked: statusFilter === entry.value,
        icon: dot,
        label: entry.label,
        small: String(counts[entry.value]),
        disabled,
        onSelect: () => {
          statusFilter = entry.value;
          wallPage = 0;
          render();
        },
      });
    });
    statusMenu.replaceChildren(...nodes);
  }

  function setNamesShown(next) {
    const value = Boolean(next);
    if (destroyed || value === namesShown) return;
    namesShown = value;
    safeWriteStorage(NAMES_STORAGE_KEY,namesShown ? "shown" : "hidden");
    render();
  }

  function buildViewMenu() {
    const nodes = [];
    const cameras = camerasFromState(getState());
    const selected = selectedCamerasFor(cameras);
    const visible = selected.filter(
      (camera) => statusFilter === "all" || cameraStatus(camera) === statusFilter,
    );
    const current = resolveLayout(layoutId, visible.length, stageSize);
    for (const layout of LAYOUTS) {
      const glyph = createLayoutGlyph(layout.cols ? layout : current);
      const small = layout.id === "auto" ? `Fits ${current.capacity}` : "";
      nodes.push(
        menuButton({
          role: "menuitemradio",
          checked: layout.id === layoutId,
          icon: glyph,
          label: layout.label,
          small,
          onSelect: () => {
            layoutId = layout.id;
            wallPage = 0;
            safeWriteStorage(LAYOUT_STORAGE_KEY, layoutId);
            render();
          },
        }),
      );
    }
    const rule = document.createElement("hr");
    rule.className = "vl-menu-rule";
    nodes.push(rule);
    nodes.push(
      menuButton({
        role: "menuitemcheckbox",
        checked: namesShown,
        label: "Camera names",
        onSelect: () => {
          setNamesShown(!namesShown);
        },
      }),
    );
    const qualityRule = document.createElement("hr");
    qualityRule.className = "vl-menu-rule";
    nodes.push(qualityRule);
    const setQuality = (nextQuality) => {
      if (streamQuality === nextQuality) return;
      streamQuality = nextQuality;
      safeWriteStorage(QUALITY_STORAGE_KEY, streamQuality);
      stopAllLive();
      render();
      evaluateAutoLive();
      updateFocusUi();
    };
    nodes.push(
      menuButton({
        role: "menuitemradio",
        checked: streamQuality === "hd",
        label: "High quality",
        small: "HD",
        onSelect: () => setQuality("hd"),
      }),
    );
    nodes.push(
      menuButton({
        role: "menuitemradio",
        checked: streamQuality === "sd",
        label: "Lower bandwidth",
        small: "SD when available",
        onSelect: () => setQuality("sd"),
      }),
    );
    const presentRule = document.createElement("hr");
    presentRule.className = "vl-menu-rule";
    nodes.push(presentRule);
    nodes.push(
      menuButton({
        role: "menuitem",
        label: "Present",
        onSelect: () => {
          void startPresenting();
        },
      }),
    );
    if (selected.length > 1) {
      nodes.push(
        menuButton({
          role: "menuitem",
          label: "Arrange cameras…",
          onSelect: () => {
            arranging = true;
            closeMenus();
            render();
          },
        }),
      );
    }
    viewMenu.replaceChildren(...nodes);
    const glyph = createLayoutGlyph(current);
    viewGlyphWrap.replaceChildren(glyph);
    viewButton.setAttribute(
      "aria-label",
      `View: ${layoutId === "auto" ? "Auto" : (LAYOUTS.find((l) => l.id === layoutId) || {}).label || "Auto"}`,
    );
  }

  function buildFocusMenu() {
    const cameras = orderedCameras(camerasFromState(getState()));
    const nodes = cameras.map((camera) => {
      const dot = document.createElement("span");
      dot.className = "vl-live-status-dot";
      dot.dataset.status = cameraStatus(camera);
      return menuButton({
        role: "menuitemradio",
        checked: camera.uidd === focusUid,
        icon: dot,
        label: cameraName(camera),
        onSelect: () => openFocused(camera.uidd),
      });
    });
    focusMenu.replaceChildren(...nodes);
  }

  /* Activity feed --------------------------------------------------------- */
  function buildActivityCard(event, camera, activitySeq) {
    const recordingUrl = safeRecordingUrl(event.clip_url);
    const card = document.createElement(recordingUrl ? "button" : "div");
    card.className = "vl-activity-card";
    if (recordingUrl) {
      card.type = "button";
      const clock = formatClock(event.start_ms);
      card.setAttribute(
        "aria-label",
        `Open recording from ${cameraName(camera)} at ${clock}, ${formatEventTitle(event.start_ms)}`,
      );
      card.title = "Open recording";
      card.addEventListener("click", () => openFocusReview(event, card));
    }
    const thumbUrl = safeImageUrl(event.thumbnail_url);
    let thumbImg = null;
    let fallback = null;
    if (thumbUrl) {
      thumbImg = document.createElement("img");
      thumbImg.alt = "";
      thumbImg.decoding = "async";
      thumbImg.loading = "lazy";
      thumbImg.referrerPolicy = "no-referrer";
      thumbImg.src = thumbUrl;
      let tokenTried = false;
      thumbImg.addEventListener("error", () => {
        if (tokenTried || destroyed || activitySeq !== focusActivitySeq) return;
        tokenTried = true;
        if (!client || typeof client.mediaToken !== "function") return;
        Promise.resolve(
          client.mediaToken({
            kind: "event_thumbnail",
            camera_uidd: camera.uidd,
            event_id: event.id,
          }),
        )
          .then((result) => {
            if (destroyed || activitySeq !== focusActivitySeq) return;
            const next = safeImageUrl(result && result.url);
            if (next && next !== thumbImg.src) thumbImg.src = next;
          })
          .catch(() => {});
      });
      card.appendChild(thumbImg);
    } else {
      fallback = document.createElement("span");
      fallback.className = "vl-activity-empty";
      fallback.setAttribute("aria-hidden", "true");
      fallback.append(createIcon("camera", 22), document.createElement("span"));
      fallback.lastElementChild.textContent = "No preview";
      card.appendChild(fallback);
    }
    const meta = document.createElement("span");
    meta.className = "vl-activity-meta";
    const labels = eventLabels(event);
    if (labels.length) {
      const primary = labels[0].toLowerCase();
      const iconName = ["person", "vehicle", "animal", "motion"].includes(primary)
        ? primary
        : "motion";
      const label = document.createElement("span");
      label.className = "vl-activity-kind";
      label.setAttribute("role", "img");
      label.setAttribute("aria-label", labels.slice(0, 2).join(" · "));
      label.title = labels.slice(0, 2).join(" · ");
      label.appendChild(createExtraIcon(iconName, 18));
      meta.appendChild(label);
    }
    const time = document.createElement("time");
    time.className = "vl-activity-time";
    time.dateTime = new Date(event.start_ms).toISOString();
    time.title = formatEventTitle(event.start_ms);
    time.textContent = formatClock(event.start_ms);
    meta.appendChild(time);
    card.appendChild(meta);
    return card;
  }

  function closeFocusReview({restore = true, resume = true} = {}) {
    if (!focusReview) return;
    const prior = focusReview;
    if (document.fullscreenElement === focusReviewHost) {
      try { Promise.resolve(document.exitFullscreen?.()).catch(()=>{}); } catch {}
    }
    focusReviewGeneration++;
    if (prior.frame) cancelAnimationFrame(prior.frame);
    clearTimeout(prior.startupTimer);
    focusReview = null;
    try { focusReviewPlayer?.pause?.(); } catch {}
    try { focusReviewPlayer?.unload?.(); } catch {}
    try { focusReviewPlayer?.detachMediaElement?.(); } catch {}
    try { focusReviewPlayer?.destroy?.(); } catch {}
    focusReviewPlayer = null;
    focusReviewHost.replaceChildren();
    focusReviewHost.hidden = true;
    delete focus.dataset.reviewing;
    prior.opener?.removeAttribute("aria-current");
    if (resume) evaluateAutoLive();
    if (restore) prior.opener?.focus({preventScroll:true});
  }

  async function openFocusReview(event, opener, { retried = false } = {}) {
    if (!focusUid || destroyed || !active) return;
    const clip = safeRecordingUrl(event.clip_url);
    if (!clip) return;
    closeFocusReview({restore:false,resume:false});
    const generation = ++focusReviewGeneration;
    focusReview = {event, opener};
    opener.setAttribute("aria-current","true");
    focus.dataset.reviewing = "true";
    stopAllLive();
    focusReviewHost.hidden = false;
    const picture = document.createElement("div");
    picture.className = "vl-review-picture";
    const video = document.createElement("video");
    video.playsInline = true;
    video.muted = true;
    video.preload = "metadata";
    video.setAttribute("aria-label", "Recorded event");
    const poster = safeImageUrl(event.thumbnail_url);
    if (poster) video.poster = poster;
    const status = document.createElement("span");
    status.className = "vl-review-status";
    status.setAttribute("role","status");
    picture.append(video,status);
    const row = document.createElement("div");
    row.className = "vl-review-row";
    const button = (label, icon, callback) => {
      const b = document.createElement("button");
      b.type = "button";
      b.setAttribute("aria-label",label);
      b.title = label;
      if (icon) b.append(eventPlayerIcon(icon));
      b.addEventListener("click",callback);
      return b;
    };
    const back = button("Return to live video","live",()=>closeFocusReview());
    const togglePlayback=()=>{
      if (!focusReviewPlayer) { void openFocusReview(event, opener); return; }
      if (!video.paused) { focusReviewPlayer.pause?.(); return; }
      Promise.resolve(focusReviewPlayer.play?.()).catch(() => {
        if (generation === focusReviewGeneration) status.textContent = "Tap play to start";
      });
    };
    const play=button("Play recording","play",togglePlayback);
    picture.addEventListener("click",togglePlayback);
    video.tabIndex=0;
    video.addEventListener("keydown",event=>{
      if(event.key===" "||event.key==="Enter"){event.preventDefault();togglePlayback();}
    });
    const seek=document.createElement("input");
    seek.setAttribute("aria-label","Seek recording");
    seek.disabled=true;
    const scrub=createEventSeek(seek,seconds=>{
      if(Number.isFinite(video.duration)&&video.duration>0)video.currentTime=seconds;
    });
    scrub.setMarkers(event.smart_markers,event.start_ms);
    const clock=document.createElement("span");
    const total=document.createElement("span");total.className="vl-event-clock-total";
    clock.append(document.createTextNode("0:00"),total);
    const fmt=n=>`${Math.floor((Number.isFinite(n)?n:0)/60)}:${String(Math.floor((Number.isFinite(n)?n:0)%60)).padStart(2,"0")}`;
    const paintProgress=()=>{
      const valid=Number.isFinite(video.duration)&&video.duration>0;
      const d=valid?video.duration:Math.max(0,(event.end_ms-event.start_ms)/1000);
      scrub.update(video.currentTime,d,!video.paused&&!video.ended,valid);
      const t=fmt(video.currentTime),tail=` / ${fmt(d)}`;
      if(clock.firstChild.textContent!==t)clock.firstChild.textContent=t;
      if(total.textContent!==tail)total.textContent=tail;
    };
    const tick = () => {
      if (!focusReview || generation !== focusReviewGeneration) return;
      focusReview.frame = 0;
      paintProgress();
      if (!video.paused && !video.ended) focusReview.frame = requestAnimationFrame(tick);
    };
    const update = () => {
      paintProgress();
      const label=video.paused?"Play recording":"Pause recording";
      if (play.getAttribute("aria-label")!==label) {
        play.setAttribute("aria-label",label);
        play.replaceChildren(eventPlayerIcon(video.paused?"play":"pause"));
      }
      if (focusReview && generation === focusReviewGeneration && !video.paused && !focusReview.frame) focusReview.frame = requestAnimationFrame(tick);
    };
    for (const type of ["timeupdate","loadedmetadata","durationchange","play","pause"]) video.addEventListener(type,update);
    const speeds = [1,2,4,8,16,.5];
    let speedIndex = 0;
    const speed = button("Playback speed: 1×",null,()=>{
      speedIndex = (speedIndex+1)%speeds.length;
      video.playbackRate = speeds[speedIndex];
      speed.textContent = `${speeds[speedIndex]}×`;
      speed.setAttribute("aria-label",`Playback speed: ${speeds[speedIndex]}×`);
    });
    speed.textContent = "1×";
    const optionsWrap = document.createElement("div");
    optionsWrap.className = "vl-review-options-wrap";
    const menu = document.createElement("div");
    menu.className = "vl-review-menu";
    menu.hidden = true;
    menu.setAttribute("role","menu");
    menu.setAttribute("aria-label","Clip options");
    const options = button("More options","options",()=>{
      if (!menu.hidden) { closeOptions(true); return; }
      menu.hidden = false;
      options.setAttribute("aria-expanded","true");
      options.replaceChildren(eventPlayerIcon("close"));
      menu.querySelector("button,a")?.focus({preventScroll:true});
    });
    options.setAttribute("aria-haspopup","menu");
    options.setAttribute("aria-expanded","false");
    const closeOptions = (restore = false) => {
      if (menu.hidden) return false;
      menu.hidden = true;
      options.setAttribute("aria-expanded","false");
      options.replaceChildren(eventPlayerIcon("options"));
      if (restore) options.focus({preventScroll:true});
      return true;
    };
    focusReview.closeOptions = closeOptions;
    focusReview.optionsWrap = optionsWrap;
    const menuItem = (tag,label,icon) => {
      const item = document.createElement(tag);
      if (tag === "button") item.type = "button";
      item.setAttribute("role","menuitem");
      item.setAttribute("aria-label", label);
      const name = document.createElement("span");
      name.textContent = label;
      item.append(eventPlayerIcon(icon),name);
      return item;
    };
    const mute = menuItem("button","Unmute video","mute");
    const syncMute = () => {
      mute.replaceChildren(eventPlayerIcon(video.muted?"mute":"sound"));
      mute.setAttribute("aria-label", video.muted?"Unmute video":"Mute video");
    };
    mute.addEventListener("click",()=>{ video.muted = !video.muted; syncMute(); closeOptions(true); });
    video.addEventListener("volumechange",syncMute);
    syncMute();
    menu.append(mute);
    const download = menuItem("a","Download clip","download");
    const url = new URL(clip,location.origin);
    url.searchParams.set("download","1");
    download.href = url.href;
    const safeId = String(event.id || "clip").replace(/[^a-zA-Z0-9_-]+/g,"-").replace(/^-+|-+$/g,"") || "clip";
    download.download = `videoloft-${safeId}.${recordingExtension(clip)}`;
    download.addEventListener("click",()=>closeOptions());
    menu.append(download);
    const full = menuItem("button","Fullscreen video","fullscreen");
    full.lastElementChild.textContent = "Fullscreen";
    full.addEventListener("click",()=>{
      closeOptions();
      try {
        const result = document.fullscreenElement ? document.exitFullscreen?.() : focusReviewHost.requestFullscreen?.();
        Promise.resolve(result).catch(()=>{});
      } catch {}
    });
    menu.append(full);
    optionsWrap.append(options,menu);
    row.append(back,play,scrub.shell,clock,speed,optionsWrap);
    focusReviewHost.replaceChildren(picture,row);
    updateActivityColumns();
    update();
    status.textContent = "Loading video";
    const current = () => !destroyed && focusReview && generation === focusReviewGeneration;
    if(typeof client?.getEventDetail==="function" && event.id != null){
      void client.getEventDetail({camera_uidd:focusUid,event_id:String(event.id)}).then(result=>{
        if(current())scrub.setMarkers(result?.event?.smart_markers,event.start_ms);
      }).catch(()=>{});
    }
    const fail = async () => {
      if (!current() || focusReview.failed) return;
      focusReview.failed = true;
      clearTimeout(focusReview.startupTimer);
      try { focusReviewPlayer?.pause?.(); } catch {}
      try { focusReviewPlayer?.unload?.(); } catch {}
      try { focusReviewPlayer?.detachMediaElement?.(); } catch {}
      try { focusReviewPlayer?.destroy?.(); } catch {}
      focusReviewPlayer = null;
      if (!retried && client?.getEvents) {
        try {
          const result = await client.getEvents({
            camera_uidds: [focusUid], start_ms: Math.max(0,event.start_ms - 1000),
            end_ms: Math.max(event.end_ms || 0,event.start_ms + 1000) + 1000, limit: FOCUS_ACTIVITY_LIMIT
          });
          if (!current()) return;
          const fresh = result?.events?.find(row => row.id === event.id && safeRecordingUrl(row.clip_url));
          if (fresh) { void openFocusReview(fresh, opener, {retried:true}); return; }
        } catch {}
      }
      if (current()) status.textContent = "Playback unavailable. Tap play to retry";
    };
    video.addEventListener("playing", () => {
      if (!current()) return;
      clearTimeout(focusReview.startupTimer);
      status.textContent = "";
    });
    video.addEventListener("error", fail, {once:true});
    try {
      const lib = await loadRecordingDecoder(clip);
      if (!focusReview || generation !== focusReviewGeneration || destroyed) return;
      const player = createRecordingPlayer(lib, clip);
      focusReviewPlayer = player;
      player.attachMediaElement(video);
      player.on(lib.Events?.ERROR || "error", fail);
      focusReview.startupTimer = setTimeout(fail, 20000);
      player.load();
      await Promise.resolve(player.play()).catch(error => {
        if (!current()) return;
        if (error?.name === "NotAllowedError") {
          clearTimeout(focusReview.startupTimer);
          status.textContent = "Tap play to start";
        } else if (error?.name !== "AbortError") void fail();
      });
    } catch { void fail(); }
  }

  function cancelActivity() {
    closeFocusReview({restore:false,resume:false});
    focusActivitySeq += 1;
    focusActivityUid = null;
    focusActivity.hidden = true;
    delete focus.dataset.activity;
    focusActivityGrid.replaceChildren();
    focusActivityCount.textContent = "";
  }

  async function loadActivity(camera) {
    const uidd = camera.uidd;
    const seq = ++focusActivitySeq;
    focusActivityUid = uidd;
    focusActivity.hidden = true;
    delete focus.dataset.activity;
    focusActivityGrid.replaceChildren();
    focusActivityCount.textContent = "";
    if (!client || typeof client.getEvents !== "function") return;
    try {
      const result = await client.getEvents({
        camera_uidds: [uidd],
        limit: FOCUS_ACTIVITY_LIMIT,
      });
      if (destroyed || seq !== focusActivitySeq || focusUid !== uidd) return;
      let events = Array.isArray(result && result.events)
        ? result.events.filter(validEvent)
        : [];
      events.sort((a, b) => b.start_ms - a.start_ms);
      events = events.slice(0, FOCUS_ACTIVITY_LIMIT);
      if (!events.length) {
        focusActivity.hidden = true;
        return;
      }
      const cards = events.map((event) => buildActivityCard(event, camera, seq));
      focusActivityGrid.replaceChildren(...cards);
      focusActivityCount.textContent = `${events.length} recent`;
      focusActivity.hidden = false;
      focus.dataset.activity = "true";
    } catch {
      if (seq === focusActivitySeq) {
        focusActivity.hidden = true;
        delete focus.dataset.activity;
      }
    }
  }

  /* Fullscreen / presentation -------------------------------------------- */
  function isFullscreenElement(element) {
    const fs = document.fullscreenElement;
    if (!fs || !element) return false;
    if (fs === element) return true;
    try {
      const root = element.getRootNode?.();
      if (root && root.host) return fs === root.host;
    } catch {
      // Ignore shadow root lookup failures.
    }
    return false;
  }

  function showToast(message, kind) {
    if (ctx && typeof ctx.showToast === "function") {
      try {
        ctx.showToast(message, kind);
      } catch {
        // Toasts are optional.
      }
    }
  }

  function wakePresentChrome() {
    if (!presenting) return;
    presentIdle = false;
    element.dataset.chrome = "shown";
    clearTimeout(presentTimer);
    presentTimer = setTimeout(() => {
      if (!presenting || destroyed) return;
      presentIdle = true;
      element.dataset.chrome = "idle";
    }, 3000);
  }

  async function startPresenting() {
    if (presenting || destroyed) return;
    presenting = true;
    element.dataset.presenting = "true";
    presentExit.hidden = false;
    wakePresentChrome();
    try {
      if (!isFullscreenElement(element)) {
        if (document.fullscreenElement) await document.exitFullscreen();
        await element.requestFullscreen?.();
      }
    } catch {
      // Presentation still fills the window without the Fullscreen API.
    }
  }

  function stopPresenting() {
    if (!presenting) return;
    presenting = false;
    presentIdle = false;
    delete element.dataset.presenting;
    delete element.dataset.chrome;
    presentExit.hidden = true;
    clearTimeout(presentTimer);
    presentTimer = null;
    if (isFullscreenElement(element)) {
      try {
        const result = document.exitFullscreen?.();
        if (result && typeof result.catch === "function") result.catch(() => {});
      } catch {
        // Ignore.
      }
    }
  }

  async function toggleWallFullscreen() {
    if (destroyed) return;
    try {
      if (isFullscreenElement(element)) {
        await document.exitFullscreen();
      } else {
        if (document.fullscreenElement) await document.exitFullscreen();
        await element.requestFullscreen();
      }
    } catch {
      showToast("Fullscreen is not available in this browser.", "error");
    }
  }

  function updateFullscreenButton() {
    if (!focusFullscreen) return;
    const isFull = isFullscreenElement(focus);
    fullscreenFocus = isFull;
    focusFullscreen.replaceChildren(
      createExtraIcon(isFull ? "contract" : "expand", 18),
    );
    const name = focusTitle.textContent || "camera";
    focusFullscreen.setAttribute(
      "aria-label",
      isFull ? "Exit fullscreen video" : `Fullscreen video for ${name}`,
    );
    focusFullscreen.title = isFull ? "Exit fullscreen" : "Full screen";
    focusFullscreen.setAttribute("aria-pressed", isFull ? "true" : "false");
  }

  async function toggleFocusFullscreen() {
    if (!focusUid || destroyed) return;
    try {
      if (isFullscreenElement(focus)) {
        await document.exitFullscreen();
      } else {
        if (document.fullscreenElement) await document.exitFullscreen();
        await focus.requestFullscreen();
      }
    } catch {
      showToast("Fullscreen is not available in this browser.", "error");
    }
  }

  /* Camera helpers -------------------------------------------------------- */
  function getState() {
    return typeof ctx?.getState === "function" ? ctx.getState() : null;
  }

  function selectedCamerasFor(cameras) {
    if (selection === null) return cameras.slice();
    const wanted = new Set(selection);
    return cameras.filter((camera) => wanted.has(camera.uidd));
  }

  function cameraByUid(uidd) {
    return camerasFromState(getState()).find((camera) => camera.uidd === uidd) || null;
  }

  /* Camera order (persisted browser-local) -------------------------------- */
  function orderedCameras(cameras) {
    if (!Array.isArray(cameras) || !orderIds.length) return cameras.slice();
    const index = new Map();
    orderIds.forEach((uidd, position) => {
      if (!index.has(uidd)) index.set(uidd, position);
    });
    return cameras
      .map((camera, original) => ({ camera, original }))
      .sort((a, b) => {
        const ai = index.has(a.camera.uidd) ? index.get(a.camera.uidd) : Infinity;
        const bi = index.has(b.camera.uidd) ? index.get(b.camera.uidd) : Infinity;
        if (ai !== bi) return ai - bi;
        return a.original - b.original;
      })
      .map((entry) => entry.camera);
  }

  function persistOrder(ids) {
    orderIds = ids.slice();
    safeWriteStorage(ORDER_STORAGE_KEY, JSON.stringify(orderIds));
  }

  function announce(message) {
    if (!message) return;
    announcer.textContent = "";
    announcer.textContent = message;
  }

  function setDropTarget(uidd) {
    dropTargetUid = uidd || null;
    for (const session of sessions.values()) {
      if (dropTargetUid === session.uidd) {
        session.card.dataset.dropTarget = "true";
      } else {
        delete session.card.dataset.dropTarget;
      }
    }
  }

  function swapOrderUids(sourceUid, targetUid) {
    if (!sourceUid || !targetUid || sourceUid === targetUid) return null;
    const all = orderedCameras(camerasFromState(getState()));
    const ids = all.map((camera) => camera.uidd);
    const from = ids.indexOf(sourceUid);
    const to = ids.indexOf(targetUid);
    if (from < 0 || to < 0 || from === to) return null;
    [ids[from], ids[to]] = [ids[to], ids[from]];
    persistOrder(ids);
    return { ids, from, to };
  }

  function reorderCameras(sourceUid, targetUid) {
    if (destroyed) return;
    const result = swapOrderUids(sourceUid, targetUid);
    if (!result) return;
    const moved = cameraByUid(targetUid) || cameraByUid(sourceUid);
    const position = result.to + 1;
    render();
    if (moved) {
      announce(`${cameraName(moved)} moved to position ${position} of ${result.ids.length}.`);
    }
  }

  function moveSessionTile(uidd, delta) {
    if (destroyed || !uidd) return;
    const list = renderState.list || [];
    const index = list.findIndex((session) => session.uidd === uidd);
    const other = list[index + delta];
    if (index < 0 || !other) return;
    const session = sessions.get(uidd);
    const result = swapOrderUids(uidd, other.uidd);
    if (!result) return;
    const newIndex = index + delta;
    const shape = renderState.shape;
    if (wideWall && shape && shape.capacity) {
      wallPage = pageOf(Math.max(0, newIndex), shape);
    }
    render();
    if (session) {
      const moved = session.camera;
      announce(
        `${cameraName(moved)} moved to position ${newIndex + 1} of ${list.length}.`,
      );
      requestAnimationFrame(() => {
        if (destroyed) return;
        const card = session.card;
        const selector = `[data-move="${delta < 0 ? "earlier" : "later"}"]:not(:disabled)`;
        const target =
          card.querySelector(selector) ||
          card.querySelector("[data-move]:not(:disabled)");
        if (target) {
          try {
            target.focus({ preventScroll: true });
          } catch {
            target.focus?.();
          }
        }
        if (card.isConnected && typeof card.scrollIntoView === "function") {
          try {
            card.scrollIntoView({ block: "nearest" });
          } catch {
            // Ignore scroll failures.
          }
        }
      });
    }
  }

  function cancelTouchDrag() {
    if (!touchDrag) return;
    clearTimeout(touchDrag.timer);
    const card = touchDrag.uidd ? sessions.get(touchDrag.uidd)?.card : null;
    if (card) {
      delete card.dataset.lifted;
      card.style.transform = "";
    }
    window.removeEventListener("pointermove", onTouchDragMove);
    window.removeEventListener("pointerup", onTouchDragEnd);
    window.removeEventListener("pointercancel", onTouchDragEnd);
    touchDrag = null;
    setDropTarget(null);
  }

  function liftTouchDrag() {
    if (!touchDrag) return;
    touchDrag.lifted = true;
    const card = sessions.get(touchDrag.uidd)?.card;
    if (card) card.dataset.lifted = "true";
    try {
      navigator.vibrate?.(10);
    } catch {
      // Haptics are optional.
    }
  }

  function pointTargetUid(x, y) {
    let root = null;
    try {
      root = element.getRootNode();
    } catch {
      root = null;
    }
    let el = null;
    try {
      if (root && typeof root.elementFromPoint === "function") {
        el = root.elementFromPoint(x, y);
      } else if (typeof document.elementFromPoint === "function") {
        el = document.elementFromPoint(x, y);
      }
    } catch {
      el = null;
    }
    const cardEl =
      el && typeof el.closest === "function"
        ? el.closest('[data-testid="live-tile"]')
        : null;
    if (cardEl && element.contains(cardEl)) {
      const uid = cardEl.dataset.uidd;
      return uid && uid !== touchDrag?.uidd ? uid : null;
    }
    // Shadow DOM fallback: find the card whose rect contains the point.
    for (const session of sessions.values()) {
      if (!session.card.isConnected) continue;
      const rect = session.card.getBoundingClientRect();
      if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
        return session.uidd !== touchDrag?.uidd ? session.uidd : null;
      }
    }
    return null;
  }

  function onTouchDragMove(event) {
    if (!touchDrag || event.pointerId !== touchDrag.id) return;
    if (!touchDrag.lifted) {
      if (Math.hypot(event.clientX - touchDrag.x, event.clientY - touchDrag.y) > 8) {
        cancelTouchDrag();
      }
      return;
    }
    event.preventDefault();
    const card = sessions.get(touchDrag.uidd)?.card;
    if (card) {
      card.style.transform = `translate(${event.clientX - touchDrag.x}px, ${event.clientY - touchDrag.y}px) scale(1.04)`;
    }
    setDropTarget(pointTargetUid(event.clientX, event.clientY));
  }

  function onTouchDragEnd(event) {
    if (!touchDrag || event.pointerId !== touchDrag.id) return;
    const state = touchDrag;
    const card = sessions.get(state.uidd)?.card;
    if (card) {
      delete card.dataset.lifted;
      card.style.transform = "";
    }
    clearTimeout(state.timer);
    window.removeEventListener("pointermove", onTouchDragMove);
    window.removeEventListener("pointerup", onTouchDragEnd);
    window.removeEventListener("pointercancel", onTouchDragEnd);
    touchDrag = null;
    setDropTarget(null);
    if (!state.lifted) return;
    swallowGridClick = true;
    setTimeout(() => {
      swallowGridClick = false;
    }, 400);
    if (event.type === "pointercancel") return;
    const target = pointTargetUid(event.clientX, event.clientY);
    if (target && target !== state.uidd) reorderCameras(state.uidd, target);
  }

  /* Thumbnails ------------------------------------------------------------ */
  function clearThumbTimer(session) {
    if (session.thumb.timer) {
      clearTimeout(session.thumb.timer);
      session.thumb.timer = null;
    }
  }

  function scheduleThumbExpiry(session) {
    clearThumbTimer(session);
    if (destroyed || !active || document.hidden) return;
    if (session.thumb.error) return;
    const expiresAt = session.thumb.expiresAt;
    if (!expiresAt) return;
    const delay = Math.max(
      1500,
      expiresAt * 1000 - Date.now() - THUMB_REFRESH_MARGIN_MS,
    );
    session.thumb.timer = setTimeout(() => {
      session.thumb.timer = null;
      if (destroyed || !active || document.hidden) return;
      if (sessions.get(session.uidd) !== session) return;
      void refreshThumbnail(session, "expiry");
    }, Math.min(delay, MAX_TIMEOUT_MS));
  }

  function scheduleThumbRetry(session) {
    clearThumbTimer(session);
    if (destroyed || !active || document.hidden) return;
    const retryIndex = Math.min(session.thumb.retryCount, 3);
    const delay = Math.min(
      THUMB_RETRY_MAX_MS,
      THUMB_RETRY_BASE_MS * Math.pow(2, retryIndex),
    );
    session.thumb.retryCount = Math.min(session.thumb.retryCount + 1, 4);
    session.thumb.timer = setTimeout(() => {
      session.thumb.timer = null;
      if (destroyed || !active || document.hidden) return;
      if (sessions.get(session.uidd) !== session) return;
      void refreshThumbnail(session, "retry");
    }, Math.min(delay, MAX_TIMEOUT_MS));
  }

  function applyThumbnailSource(session, { force = false } = {}) {
    if (destroyed || !active || document.hidden) return;
    const url = session.thumb.url;
    if (!url) {
      session.img.hidden = true;
      session.placeholder.hidden = false;
      return;
    }
    if (!force && session.img.getAttribute("src") === url) {
      scheduleThumbExpiry(session);
      return;
    }
    if (force && session.img.getAttribute("src") === url) {
      try {
        session.img.removeAttribute("src");
      } catch {
        // Ignore image reset errors.
      }
    }
    session.img.hidden = true;
    session.placeholder.hidden = false;
    session.img.setAttribute("src", url);
    scheduleThumbExpiry(session);
  }

  function handleThumbError(session) {
    if (destroyed || sessions.get(session.uidd) !== session) return;
    session.thumb.error = true;
    session.img.hidden = true;
    session.placeholder.hidden = false;
    if (session.thumb.refreshing) return;
    const now = Date.now();
    if (
      session.thumb.lastErrorAt &&
      now - session.thumb.lastErrorAt < THUMB_ERROR_THROTTLE_MS
    ) {
      scheduleThumbRetry(session);
      return;
    }
    session.thumb.lastErrorAt = now;
    void refreshThumbnail(session, "error");
  }

  async function refreshThumbnail(session, reason) {
    if (destroyed || session.thumb.refreshing || session.thumb.disposed) return;
    if (!client || typeof client.mediaToken !== "function") {
      scheduleThumbRetry(session);
      return;
    }
    session.thumb.refreshing = true;
    try {
      const result = await client.mediaToken({
        kind: "thumbnail",
        camera_uidd: session.uidd,
      });
      if (destroyed || sessions.get(session.uidd) !== session) return;
      if (!result || typeof result.url !== "string" || !result.url) {
        throw new Error("No thumbnail URL was returned.");
      }
      const expiresAt = parseExpiry(result.expires_at);
      const changed = result.url !== session.thumb.url;
      session.thumb.url = result.url;
      session.thumb.expiresAt = expiresAt;
      session.thumb.error = false;
      session.thumb.retryCount = 0;
      if (changed || reason === "error") {
        applyThumbnailSource(session, { force: true });
      } else {
        scheduleThumbExpiry(session);
      }
    } catch {
      if (destroyed || sessions.get(session.uidd) !== session) return;
      session.thumb.error = true;
      session.img.hidden = true;
      session.placeholder.hidden = false;
      scheduleThumbRetry(session);
    } finally {
      session.thumb.refreshing = false;
    }
  }

  function suspendThumbnails() {
    for (const session of sessions.values()) clearThumbTimer(session);
  }

  function resumeThumbnails() {
    if (destroyed || !active || document.hidden) return;
    for (const session of sessions.values()) {
      if (session.thumb.error) {
        void refreshThumbnail(session, "retry");
      } else {
        applyThumbnailSource(session);
      }
    }
  }

  /* Live sessions --------------------------------------------------------- */
  function clearHeartbeat(session) {
    if (session.heartbeatTimer) {
      clearInterval(session.heartbeatTimer);
      session.heartbeatTimer = null;
    }
  }

  function clearOutTimer(session) {
    if (session.outTimer) {
      clearTimeout(session.outTimer);
      session.outTimer = null;
    }
  }

  function stopLease(session, viewerId) {
    if (!viewerId || !client || typeof client.liveStop !== "function") return;
    try {
      const result = client.liveStop(session.uidd, viewerId);
      if (result && typeof result.catch === "function") result.catch(() => {});
    } catch {
      // Stopping is best effort; never surface transport details.
    }
  }

  function terminateSession(
    session,
    nextState,
    message,
    { silent = false } = {},
  ) {
    const viewerId = session.viewerId;
    session.startToken += 1;
    clearHeartbeat(session);
    clearOutTimer(session);
    clearTimeout(session.liveRetryTimer);
    session.liveRetryTimer = null;
    if (nextState !== "starting") session.liveRetryCount = 0;
    const player = session.player;
    session.player = null;
    if (player) {
      try {
        player.stop();
      } catch {
        // Ignore player teardown failures.
      }
    }
    session.viewerId = null;
    session.heartbeatFailures = 0;
    session.state = nextState;
    session.protocol = null;
    session.message = message || "";
    if (viewerId) stopLease(session, viewerId);
    if (!silent) {
      updateSessionUi(session);
      updateFocusUi();
    }
  }

  function sessionIsBusy(session) {
    return (
      session.state === "starting" ||
      session.state === "live" ||
      Boolean(session.player) ||
      Boolean(session.viewerId)
    );
  }

  function stopAllLive() {
    for (const session of sessions.values()) {
      if (sessionIsBusy(session)) {
        terminateSession(session, "idle", "", { silent: true });
      }
    }
    for (const session of sessions.values()) updateSessionUi(session);
    updateFocusUi();
  }

  function stopNonFocused(keepUid) {
    for (const session of sessions.values()) {
      if (session.uidd === keepUid) continue;
      if (sessionIsBusy(session)) {
        terminateSession(session, "idle", "", { silent: true });
      }
      clearOutTimer(session);
    }
  }

  function startHeartbeat(session, token) {
    clearHeartbeat(session);
    session.heartbeatTimer = setInterval(() => {
      void heartbeatTick(session, token);
    }, HEARTBEAT_MS);
  }

  async function heartbeatTick(session, token) {
    if (destroyed || !active || document.hidden) return;
    if (token !== session.startToken) return;
    if (session.state !== "starting" && session.state !== "live") return;
    const viewerId = session.viewerId;
    if (!viewerId || !client || typeof client.liveHeartbeat !== "function") {
      return;
    }
    try {
      const result = await client.liveHeartbeat(session.uidd, viewerId);
      if (destroyed || token !== session.startToken) return;
      if (!result || result.ok === false) {
        reconnectSession(session, token);
        return;
      }
      session.heartbeatFailures = 0;
    } catch {
      if (destroyed || token !== session.startToken) return;
      session.heartbeatFailures += 1;
      if (session.heartbeatFailures >= 2) {
        reconnectSession(session, token);
      }
    }
  }

  function reconnectSession(session, token) {
    if (destroyed || token !== session.startToken) return;
    const shouldRetry = () => !destroyed && active && !document.hidden && !focusReview &&
      !session.paused && !isExplicitlyOffline(session) &&
      sessions.get(session.uidd) === session &&
      (focusUid ? focusUid === session.uidd : session.inGrid && session.intersecting);
    if (!shouldRetry()) {
      terminateSession(session, "idle", "");
      return;
    }
    // Preserve one quiet Connecting state while backing off. No stream lease,
    // decoder, or upstream keepalive lives through the retry wait.
    terminateSession(session, "starting", "");
    const delay = LIVE_RETRY_DELAYS[Math.min(session.liveRetryCount++, LIVE_RETRY_DELAYS.length-1)];
    session.liveRetryTimer = setTimeout(() => {
      session.liveRetryTimer = null;
      if (!shouldRetry()) { terminateSession(session, "idle", ""); return; }
      session.state = "idle";
      void startSession(session);
    }, delay);
  }

  async function startSession(session) {
    if (destroyed || !active || document.hidden || focusReview) return;
    if (session.state === "starting" || session.state === "live") return;
    if (!client || typeof client.liveStart !== "function") {
      reconnectSession(session, session.startToken);
      return;
    }
    if (session.player) {
      try {
        session.player.stop();
      } catch {
        // Ignore stray player cleanup.
      }
      session.player = null;
    }
    const token = ++session.startToken;
    const viewerId = newViewerId();
    session.viewerId = viewerId;
    session.protocol = null;
    session.message = "";
    session.state = "starting";
    session.heartbeatFailures = 0;
    updateSessionUi(session);
    updateFocusUi();

    const isCurrent = () =>
      !destroyed &&
      token === session.startToken &&
      sessions.get(session.uidd) === session;
    const stopStaleLease = () => {
      if (!client || typeof client.liveStop !== "function") return;
      try {
        const result = client.liveStop(session.uidd, viewerId);
        if (result && typeof result.catch === "function") result.catch(() => {});
      } catch {
        // Best effort only.
      }
    };

    try {
      const info = await client.liveStart(session.uidd, viewerId, "webrtc", streamQuality);
      if (!isCurrent()) {
        stopStaleLease();
        return;
      }
      if (!info || typeof info !== "object" || info.state !== "active") {
        reconnectSession(session, token);
        return;
      }
      const webrtcUrl =
        typeof info.webrtc_url === "string" && info.webrtc_url
          ? info.webrtc_url
          : null;
      const hlsUrl =
        typeof info.hls_url === "string" && info.hls_url ? info.hls_url : null;
      if (!webrtcUrl && !hlsUrl) {
        reconnectSession(session, token);
        return;
      }
      const prefer = info.protocol_preference === "hls" ? "hls" : "webrtc";
      let player = null;
      player = createLivePlayer(session.video, {
        webrtcUrl,
        hlsUrl,
        prefer,
        onState: (detail) => {
          if (destroyed || sessions.get(session.uidd) !== session) return;
          if (
            detail &&
            detail.state === "error" &&
            session.player === player &&
            token === session.startToken &&
            session.state === "live"
          ) {
            reconnectSession(session, token);
          }
        },
      });
      session.player = player;
      startHeartbeat(session, token);
      const played = await player.play();
      if (!isCurrent()) {
        try {
          player.stop();
        } catch {
          // Ignore cleanup failure.
        }
        if (session.player === player) session.player = null;
        stopStaleLease();
        return;
      }
      if (!played || (played.protocol !== "webrtc" && played.protocol !== "hls")) {
        throw new Error("Live video did not start.");
      }
      session.protocol = played.protocol;
      session.liveRetryCount = 0;
      session.state = "live";
      session.message = "";
      updateSessionUi(session);
      updateFocusUi();
    } catch (error) {
      if (!isCurrent()) {
        stopStaleLease();
        return;
      }
      reconnectSession(session, token);
    }
  }

  function userPause(session) {
    session.paused = true;
    if (sessionIsBusy(session)) {
      terminateSession(session, "idle", "");
    } else {
      updateSessionUi(session);
      updateFocusUi();
    }
  }

  function retrySession(session) {
    if (destroyed || !active || document.hidden || focusReview) return;
    if (session.state === "starting" || session.state === "live") return;
    session.paused = false;
    void startSession(session);
  }

  function isExplicitlyOffline(session) {
    return cameraStatus(session.camera) === "offline";
  }

  function maybeAutoStart(session) {
    if (destroyed || !active || document.hidden || focusReview) return false;
    if (session.uidd !== focusUid && focusUid) return false;
    if (session.state !== "idle" || session.paused) return false;
    if (isExplicitlyOffline(session)) return false;
    const focused = session.uidd === focusUid;
    if (!focused) {
      if (!session.inGrid || !session.intersecting) return false;
    }
    void startSession(session);
    return true;
  }

  function evaluateAutoLive() {
    if (destroyed || !active || document.hidden) return;
    for (const session of sessions.values()) maybeAutoStart(session);
  }

  function scheduleOutStop(session) {
    clearOutTimer(session);
    if (!sessionIsBusy(session)) return;
    session.outTimer = setTimeout(() => {
      session.outTimer = null;
      if (destroyed) return;
      if (session.intersecting) return;
      if (session.uidd === focusUid) return;
      if (sessionIsBusy(session)) {
        terminateSession(session, "idle", "");
      }
    }, OUT_OF_VIEW_RELEASE_MS);
  }

  function applyIntersection(session, isIntersecting) {
    if (!session || sessions.get(session.uidd) !== session) return;
    session.intersecting = isIntersecting;
    if (isIntersecting) {
      clearOutTimer(session);
      if (!focusUid) maybeAutoStart(session);
    } else {
      if (session.uidd === focusUid) return;
      if (sessionIsBusy(session)) scheduleOutStop(session);
    }
  }

  function refreshVisibilityFromLayout() {
    if (destroyed || !active) return;
    let vw = 0;
    let vh = 0;
    try {
      vw = window.innerWidth || 0;
      vh = window.innerHeight || 0;
    } catch {
      vw = 0;
      vh = 0;
    }
    for (const session of sessions.values()) {
      if (session.uidd === focusUid) {
        session.intersecting = true;
        continue;
      }
      if (!session.inGrid || !session.card.isConnected) {
        session.intersecting = false;
        continue;
      }
      let rect = null;
      try {
        rect = session.card.getBoundingClientRect();
      } catch {
        rect = null;
      }
      if (!rect || (rect.width === 0 && rect.height === 0)) {
        session.intersecting = false;
        continue;
      }
      const near =
        rect.bottom >= -160 &&
        rect.top <= vh + 160 &&
        rect.right >= 0 &&
        rect.left <= vw;
      session.intersecting = near;
      if (!near && sessionIsBusy(session)) {
        scheduleOutStop(session);
      }
    }
  }

  /* Session DOM ----------------------------------------------------------- */
  function updateSnapshotButton(session) {
    const live = session.state === "live";
    const ready = Boolean(session.video.videoWidth && session.video.videoHeight);
    session.snapshotBtn.disabled = !(live && ready);
  }

  function takeSnapshot(session) {
    const video = session.video;
    if (!video || !video.videoWidth || !video.videoHeight) return;
    try {
      const canvas = document.createElement("canvas");
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const context = canvas.getContext("2d");
      if (!context) return;
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      canvas.toBlob((blob) => {
        if (!blob) return;
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        const stamp = new Date().toISOString().replace(/[:.]/g, "-");
        anchor.href = url;
        anchor.download = `${cameraName(session.camera).replace(/\W+/g, "-")}-${stamp}.jpg`;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }, "image/jpeg", 0.95);
    } catch {
      // Snapshot capture can fail on protected media; nothing is faked.
    }
  }

  function updateSessionUi(session) {
    const camera = session.camera;
    const name = cameraName(camera);
    const status = cameraStatus(camera);
    const offline = status === "offline";
    const focused = focusUid === session.uidd;
    const liveProtocol = session.state === "live" ? session.protocol : null;
    const effectiveState =
      session.state === "idle" && offline && !session.paused
        ? "unavailable"
        : session.state;

    session.card.classList.toggle("is-focused", focused);
    session.card.dataset.state = effectiveState;
    session.card.dataset.paused = session.paused ? "true" : "false";
    session.surface.dataset.state = effectiveState;
    if (effectiveState === "live" && liveProtocol) {
      session.surface.dataset.source = liveProtocol;
    } else {
      delete session.surface.dataset.source;
    }

    session.nameEl.textContent = name;
    session.nameEl.hidden = !(namesShown && !focused);
    session.caption.dataset.pillOnly =
      !namesShown || focused ? "true" : "false";
    session.caption.hidden =
      effectiveState === "live" && (!namesShown || focused);

    const paused = session.state === "idle" && session.paused;
    const showMessage =
      effectiveState === "error" || effectiveState === "unavailable" || paused;
    const showLoading = effectiveState === "starting";
    session.statusPill.hidden = !(showMessage || showLoading);
    session.statusPill.dataset.kind =
      effectiveState === "error"
        ? "error"
        : effectiveState === "unavailable"
          ? offline && session.state === "idle"
            ? "offline"
            : "unavailable"
          : paused
            ? "paused"
            : "loading";
    session.loading.hidden = !showLoading;
    session.messageBox.hidden = !showMessage;

    if (showMessage) {
      let message;
      if (paused) {
        message = "Paused";
        session.messageBox.title = "Live video paused.";
      } else if (offline && session.state === "idle") {
        message = "Offline";
        session.messageBox.title = "This camera is offline.";
      } else {
        message =
          session.message ||
          (effectiveState === "unavailable"
            ? "Live stream unavailable."
            : "Live video could not start.");
        session.messageBox.title = message;
      }
      session.messageText.textContent = message;
      session.retryBtn.hidden = paused;
      session.messageBox.setAttribute(
        "role",
        effectiveState === "error" ? "alert" : "status",
      );
      session.retryBtn.setAttribute("aria-label", `Retry live video for ${name}`);
      session.retryBtn.title = `Retry live video for ${name}`;
    } else {
      session.messageBox.removeAttribute("role");
      session.retryBtn.hidden = false;
    }

    const canControl =
      effectiveState === "starting" ||
      effectiveState === "live" ||
      paused;
    session.actionBtn.hidden = !canControl;
    if (canControl) {
      const pausing = effectiveState === "starting" || effectiveState === "live";
      session.actionBtn.dataset.mode = pausing ? "pause" : "play";
      session.actionBtn.setAttribute(
        "data-testid",
        pausing ? "live-pause" : "live-play",
      );
      const label = pausing
        ? `Pause live video for ${name}`
        : `Resume live video for ${name}`;
      session.actionBtn.setAttribute("aria-label", label);
      session.actionBtn.title = pausing ? "Pause live" : "Resume live";
      const icon = pausing
        ? createExtraIcon("pause", 20)
        : createIcon("play", 20);
      session.actionBtn.replaceChildren(icon);
    }

    const actionParent = focused ? session.toolsControls : session.surface;
    if (session.actionBtn.parentNode !== actionParent) {
      if (focused) {
        session.toolsControls.insertBefore(session.actionBtn, session.snapshotBtn);
      } else {
        session.surface.appendChild(session.actionBtn);
      }
    }

    session.snapshotBtn.setAttribute("aria-label", `Save snapshot ${name}`);
    session.snapshotBtn.title = "Save snapshot";
    updateSnapshotButton(session);

    session.surface.setAttribute(
      "role",
      focused ? "group" : "button",
    );
    session.surface.setAttribute(
      "aria-label",
      focused
        ? `Live picture for ${name}`
        : `Open focused view for ${name}`,
    );

    // Tile status text (kept for status/error hooks even when hidden while live)
    const playback = playbackLabel(effectiveState, liveProtocol);
    if (!showMessage) {
      session.messageText.textContent = playback;
    }

    session.focusStatus.textContent = playback;
    session.focusStatus.dataset.state = effectiveState;
    if (effectiveState === "live" && liveProtocol) {
      session.focusStatus.dataset.source = liveProtocol;
    } else {
      delete session.focusStatus.dataset.source;
    }
    session.focusStatus.hidden = false;

    const resolution =
      typeof camera.resolution === "string" && camera.resolution.trim()
        ? camera.resolution.trim()
        : "";
    session.resolution.textContent = resolution;
    session.resolution.hidden = !resolution;
    session.cachedStatus.textContent = statusLabel(status);

    if (focused) {
      session.focusStatus.setAttribute("data-testid", "live-focus-status");
      session.resolution.setAttribute("data-testid", "live-resolution");
      session.cachedStatus.setAttribute("data-testid", "live-camera-status");
    } else {
      session.focusStatus.removeAttribute("data-testid");
      session.resolution.removeAttribute("data-testid");
      session.cachedStatus.removeAttribute("data-testid");
    }

    session.video.hidden = effectiveState !== "live";
    session.snapshotBtn.hidden = !focused;
  }

  function updateFocusUi() {
    const focusSession = focusUid ? sessions.get(focusUid) : null;
    if (!focusSession) {
      if (isFullscreenElement(focus)) {
        try {
          const result = document.exitFullscreen?.();
          if (result && typeof result.catch === "function") result.catch(() => {});
        } catch {
          // Ignore.
        }
      }
      focus.hidden = true;
      focus.dataset.state = "idle";
      element.dataset.view = "grid";
      if (focusFullscreen && focusFullscreen.parentNode !== focusEnd) {
        focusEnd.appendChild(focusFullscreen);
      }
      updateFullscreenButton();
      return;
    }
    const cameras = orderedCameras(camerasFromState(getState()));
    const camera = focusSession.camera;
    const name = cameraName(camera);
    const status = cameraStatus(camera);
    const offline = status === "offline";
    const effectiveState =
      focusSession.state === "idle" && offline && !focusSession.paused
        ? "unavailable"
        : focusSession.state;
    focus.hidden = false;
    focus.dataset.state = effectiveState;
    focusTitle.textContent = name;
    focusPicker.setAttribute("aria-label", `Camera: ${name}`);
    focusPicker.title = "Switch camera";
    const index = cameras.findIndex((item) => item.uidd === focusUid);
    const total = cameras.length;
    focusPagerLabel.textContent =
      index >= 0 && total > 0 ? `${index + 1} of ${total}` : "";
    focusPager.hidden = total <= 1;
    if (focusFullscreen && focusFullscreen.parentNode !== focusSession.toolsControls) {
      focusSession.toolsControls.appendChild(focusFullscreen);
    }
    updateFullscreenButton();
    element.dataset.view = "focus";
  }

  function createSession(camera) {
    const uidd = camera.uidd;
    const card = document.createElement("article");
    card.className = "vl-card";
    card.setAttribute("data-testid", "live-tile");
    card.setAttribute("data-uidd", uidd);
    card.dataset.state = "idle";

    const surface = document.createElement("div");
    surface.className = "vl-surface";
    surface.setAttribute("data-testid", "live-surface");
    surface.setAttribute("role", "button");
    surface.setAttribute("tabindex", "0");
    surface.dataset.state = "idle";

    const placeholder = document.createElement("div");
    placeholder.className = "vl-thumb-placeholder";
    placeholder.setAttribute("aria-hidden", "true");
    placeholder.appendChild(createIcon("camera", 28));

    const img = document.createElement("img");
    img.className = "vl-thumb";
    img.alt = "";
    img.decoding = "async";
    img.hidden = true;
    img.setAttribute("data-testid", "live-thumbnail");
    img.setAttribute("referrerpolicy", "no-referrer");

    const video = document.createElement("video");
    video.className = "vl-video";
    video.muted = true;
    video.playsInline = true;
    video.preload = "none";
    video.controls = false;
    video.setAttribute("playsinline", "");
    video.setAttribute("muted", "");
    video.hidden = true;

    const actionBtn = document.createElement("button");
    actionBtn.type = "button";
    actionBtn.className = "vl-action-btn";
    actionBtn.hidden = true;
    actionBtn.dataset.mode = "play";
    actionBtn.appendChild(createIcon("play", 24));

    // Overlay placeholder play button retained for contract hooks while paused;
    // the visible primary control is actionBtn.
    const playBtn = actionBtn;

    surface.append(placeholder, img, video, actionBtn);

    const caption = document.createElement("div");
    caption.className = "vl-card-meta vl-card-caption";
    caption.dataset.pillOnly = "false";
    const nameEl = document.createElement("button");
    nameEl.type = "button";
    nameEl.className = "vl-card-name vl-camera-title";
    nameEl.setAttribute("data-testid", "live-open-camera");
    nameEl.addEventListener("click", (event) => {
      event.stopPropagation();
      if (!focusUid) openFocused(uidd);
    });
    const statusPill = document.createElement("div");
    statusPill.className = "vl-tile-down";
    statusPill.setAttribute("role", "status");
    statusPill.hidden = true;
    const loading = document.createElement("span");
    loading.className = "vl-tile-down__loading";
    loading.setAttribute("data-testid", "live-loading");
    loading.hidden = true;
    const spinner = document.createElement("span");
    spinner.className = "vl-tile-down__dot";
    spinner.setAttribute("aria-hidden", "true");
    const loadingText = document.createElement("span");
    loadingText.textContent = "Connecting…";
    loading.append(spinner, loadingText);
    const messageBox = document.createElement("span");
    messageBox.className = "vl-tile-message";
    messageBox.setAttribute("data-testid", "live-message");
    messageBox.hidden = true;
    const messageText = document.createElement("span");
    messageText.className = "vl-tile-message-text";
    messageText.setAttribute("data-testid", "live-tile-status");
    const retryBtn = document.createElement("button");
    retryBtn.type = "button";
    retryBtn.className = "vl-tile-retry";
    retryBtn.setAttribute("data-testid", "live-retry");
    retryBtn.textContent = "Retry";
    messageBox.append(messageText, retryBtn);
    statusPill.append(loading, messageBox);
    caption.append(nameEl, statusPill);

    const tools = document.createElement("div");
    tools.className = "vl-camera-tools";
    tools.setAttribute("aria-label", `Controls for ${cameraName(camera)}`);
    const toolsInfo = document.createElement("div");
    toolsInfo.className = "vl-camera-tools-info";
    const focusStatus = document.createElement("span");
    focusStatus.className = "vl-camera-tools__live";
    focusStatus.setAttribute("role", "status");
    focusStatus.setAttribute("aria-live", "polite");
    const resolution = document.createElement("span");
    resolution.className = "vl-stream-info";
    resolution.hidden = true;
    const cachedStatus = document.createElement("span");
    cachedStatus.className = "vl-sr-only";
    toolsInfo.append(focusStatus, resolution, cachedStatus);
    const toolsControls = document.createElement("div");
    toolsControls.className = "vl-camera-tools-controls";
    const snapshotBtn = document.createElement("button");
    snapshotBtn.type = "button";
    snapshotBtn.className = "vl-tool-btn vl-snapshot-btn";
    snapshotBtn.setAttribute("data-testid", "live-snapshot");
    snapshotBtn.disabled = true;
    snapshotBtn.appendChild(createExtraIcon("snapshot", 20));
    toolsControls.appendChild(snapshotBtn);
    const columnsBtn = document.createElement("button");
    columnsBtn.type = "button";
    columnsBtn.className = "vl-tool-btn vl-activity-columns";
    columnsBtn.addEventListener("click", toggleActivityColumns);
    toolsControls.appendChild(columnsBtn);
    columnsBtn.appendChild(createLayoutGlyph({cols:columnsForScreen(), rows:2}));
    columnsBtn.setAttribute("aria-label",`Event layout: ${columnsForScreen()} columns`);
    tools.append(toolsInfo, toolsControls);

    const arrangeOverlay = document.createElement("div");
    arrangeOverlay.className = "vl-slot-arrange";
    arrangeOverlay.setAttribute("role", "group");
    arrangeOverlay.setAttribute("aria-label", `Arrange ${cameraName(camera)}`);
    arrangeOverlay.hidden = true;
    const arrangeEarlier = document.createElement("button");
    arrangeEarlier.type = "button";
    arrangeEarlier.setAttribute("data-move", "earlier");
    arrangeEarlier.setAttribute("aria-label", `Move ${cameraName(camera)} earlier`);
    const arrangePos = document.createElement("span");
    arrangePos.className = "vl-slot-arrange-pos";
    arrangePos.setAttribute("aria-hidden", "true");
    const arrangeLater = document.createElement("button");
    arrangeLater.type = "button";
    arrangeLater.setAttribute("data-move", "later");
    arrangeLater.setAttribute("aria-label", `Move ${cameraName(camera)} later`);
    arrangeEarlier.addEventListener("click", (event) => {
      event.stopPropagation();
      moveSessionTile(uidd, -1);
    });
    arrangeLater.addEventListener("click", (event) => {
      event.stopPropagation();
      moveSessionTile(uidd, 1);
    });
    arrangeOverlay.append(arrangeEarlier, arrangePos, arrangeLater);

    card.append(surface, caption, tools, arrangeOverlay);

    const session = {
      uidd,
      camera,
      card,
      surface,
      placeholder,
      img,
      video,
      actionBtn,
      playBtn,
      caption,
      nameEl,
      statusPill,
      loading,
      messageBox,
      messageText,
      retryBtn,
      tools,
      toolsControls,
      focusStatus,
      resolution,
      cachedStatus,
      snapshotBtn,
      arrangeOverlay,
      arrangeEarlier,
      arrangePos,
      arrangeLater,
      thumb: {
        url: null,
        expiresAt: null,
        timer: null,
        refreshing: false,
        retryCount: 0,
        lastErrorAt: 0,
        error: false,
        disposed: false,
      },
      state: "idle",
      protocol: null,
      message: "",
      viewerId: null,
      player: null,
      heartbeatTimer: null,
      heartbeatFailures: 0,
      liveRetryTimer: null,
      liveRetryCount: 0,
      startToken: 0,
      paused: false,
      intersecting: false,
      inGrid: false,
      outTimer: null,
    };

    actionBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      if (session.state === "starting" || session.state === "live") {
        userPause(session);
      } else if (session.state === "idle") {
        retrySession(session);
      }
    });
    retryBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      retrySession(session);
    });
    snapshotBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      takeSnapshot(session);
    });
    surface.addEventListener("click", (event) => {
      if (
        event.target &&
        typeof event.target.closest === "function" &&
        event.target.closest("button")
      ) {
        return;
      }
      if (!focusUid) openFocused(uidd);
    });
    surface.addEventListener("keydown", (event) => {
      if (focusUid) return;
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        openFocused(uidd);
      }
    });
    video.addEventListener("loadedmetadata", () => updateSnapshotButton(session));
    video.addEventListener("playing", () => updateSnapshotButton(session));

    card.addEventListener("dragstart", (event) => {
      if (!card.draggable) {
        event.preventDefault();
        return;
      }
      dragSourceUid = uidd;
      closeMenus();
      try {
        if (event.dataTransfer) {
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("text/plain", uidd);
        }
      } catch {
        // Synthetic events may not expose dataTransfer.
      }
    });
    card.addEventListener("dragover", (event) => {
      if (!dragSourceUid || dragSourceUid === uidd) return;
      const types = event.dataTransfer && event.dataTransfer.types;
      if (types && !Array.from(types).includes("text/plain")) return;
      event.preventDefault();
      try {
        if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
      } catch {
        // Ignore synthetic dataTransfer failures.
      }
      if (dropTargetUid !== uidd) setDropTarget(uidd);
    });
    card.addEventListener("dragleave", (event) => {
      if (event.relatedTarget && card.contains(event.relatedTarget)) return;
      if (dropTargetUid === uidd) setDropTarget(null);
    });
    card.addEventListener("drop", (event) => {
      event.preventDefault();
      let source = dragSourceUid;
      try {
        const transferred = event.dataTransfer && event.dataTransfer.getData("text/plain");
        if (transferred) source = transferred;
      } catch {
        // Ignore synthetic dataTransfer failures.
      }
      setDropTarget(null);
      dragSourceUid = null;
      if (source && source !== uidd) reorderCameras(source, uidd);
    });
    card.addEventListener("dragend", () => {
      setDropTarget(null);
      dragSourceUid = null;
    });

    card.addEventListener("pointerdown", (event) => {
      if (!card.dataset.touchReorder || event.pointerType === "mouse" || !event.isPrimary) {
        return;
      }
      if (
        event.target &&
        typeof event.target.closest === "function" &&
        event.target.closest("button, a, input, select, textarea")
      ) {
        return;
      }
      cancelTouchDrag();
      touchDrag = {
        uidd,
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        lifted: false,
        timer: setTimeout(() => liftTouchDrag(), 450),
      };
      window.addEventListener("pointermove", onTouchDragMove);
      window.addEventListener("pointerup", onTouchDragEnd);
      window.addEventListener("pointercancel", onTouchDragEnd);
    });

    img.addEventListener("load", () => {
      if (destroyed || sessions.get(uidd) !== session) return;
      img.hidden = false;
      placeholder.hidden = true;
      session.thumb.error = false;
      session.thumb.retryCount = 0;
    });
    img.addEventListener("error", () => {
      if (destroyed || sessions.get(uidd) !== session) return;
      handleThumbError(session);
    });

    session.thumb.url = safeImageUrl(camera.thumbnail_url);
    session.thumb.expiresAt = parseExpiry(camera.thumbnail_expires_at);
    sessions.set(uidd, session);
    updateSessionUi(session);
    if (active && !document.hidden) applyThumbnailSource(session);
    if (intersectionObserver) intersectionObserver.observe(card);
    return session;
  }

  function removeSession(session) {
    sessions.delete(session.uidd);
    if (touchDrag && touchDrag.uidd === session.uidd) cancelTouchDrag();
    if (dropTargetUid === session.uidd) dropTargetUid = null;
    if (focusUid === session.uidd) {
      focusUid = null;
      cancelActivity();
    }
    clearOutTimer(session);
    clearThumbTimer(session);
    session.thumb.disposed = true;
    terminateSession(session, "idle", "", { silent: true });
    if (intersectionObserver) {
      try {
        intersectionObserver.unobserve(session.card);
      } catch {
        // Ignore unobserve failures.
      }
    }
    if (session.card.parentNode) session.card.remove();
    dismissFocusMenuIfEmpty();
  }

  function dismissFocusMenuIfEmpty() {
    if (focusMenuOpen && focusMenu.hidden === false && !focusUid) closeMenus();
  }

  function syncSessions() {
    if (destroyed) return;
    const cameras = camerasFromState(getState());
    const cameraMap = new Map();
    for (const camera of cameras) cameraMap.set(camera.uidd, camera);
    if (focusUid && !cameraMap.has(focusUid)) {
      focusUid = null;
      cancelActivity();
    }

    const selected = selectedCamerasFor(cameras);
    const counts = { all: selected.length, online: 0, offline: 0 };
    for (const camera of selected) {
      const status = cameraStatus(camera);
      if (status === "online") counts.online += 1;
      else if (status === "offline") counts.offline += 1;
    }
    if (
      statusFilter !== "all" &&
      !counts[statusFilter] &&
      !(focusUid && cameraMap.has(focusUid))
    ) {
      statusFilter = "all";
    }

    const desired = new Map();
    for (const camera of selected) {
      if (
        camera.uidd !== focusUid &&
        statusFilter !== "all" &&
        cameraStatus(camera) !== statusFilter
      ) {
        continue;
      }
      desired.set(camera.uidd, camera);
    }
    if (focusUid && cameraMap.has(focusUid) && !desired.has(focusUid)) {
      desired.set(focusUid, cameraMap.get(focusUid));
    }

    for (const session of [...sessions.values()]) {
      if (!desired.has(session.uidd)) removeSession(session);
    }
    for (const [uidd, camera] of desired) {
      const existing = sessions.get(uidd);
      if (existing) updateSessionCamera(existing, camera);
      else createSession(camera);
    }
  }

  function updateSessionCamera(session, camera) {
    session.camera = camera;
    const nextUrl = safeImageUrl(camera.thumbnail_url);
    const nextExpires = parseExpiry(camera.thumbnail_expires_at);
    let thumbnailChanged = false;
    const currentExpires = session.thumb.expiresAt;
    if (
      nextUrl &&
      (!session.thumb.url ||
        (nextUrl !== session.thumb.url &&
          (!nextExpires || !currentExpires || nextExpires >= currentExpires)))
    ) {
      session.thumb.url = nextUrl;
      session.thumb.expiresAt = nextExpires;
      session.thumb.error = false;
      thumbnailChanged = true;
    } else if (
      nextUrl &&
      nextUrl === session.thumb.url &&
      nextExpires &&
      nextExpires !== session.thumb.expiresAt
    ) {
      session.thumb.expiresAt = nextExpires;
      session.thumb.error = false;
      scheduleThumbExpiry(session);
    }
    if (thumbnailChanged) applyThumbnailSource(session);
    updateSessionUi(session);
  }

  function updateToolbarUi(cameras, selected, totalPages, page) {
    const counts = { all: selected.length, online: 0, offline: 0 };
    for (const camera of selected) {
      const status = cameraStatus(camera);
      if (status === "online") counts.online += 1;
      else if (status === "offline") counts.offline += 1;
    }
    const showStatus = statusFilter !== "all" || counts.offline > 0;
    statusWrap.hidden = !showStatus;
    statusChipDot.dataset.status =
      statusFilter === "all" ? "offline" : statusFilter;
    if (statusFilter === "all") {
      statusChipLabel.textContent = `${counts.offline} offline`;
      statusChipCount.textContent = "";
      statusChip.setAttribute("data-active", "false");
      statusChip.setAttribute(
        "aria-label",
        `Show: All, ${counts.all} cameras, ${counts.offline} offline`,
      );
    } else {
      const label = statusLabel(statusFilter);
      statusChipLabel.textContent = label;
      statusChipCount.textContent = `· ${counts[statusFilter]}`;
      statusChip.setAttribute("data-active", "true");
      statusChip.setAttribute(
        "aria-label",
        `Show: ${label}, ${counts[statusFilter]} cameras`,
      );
    }
    if (statusFilter === "all") statusChip.removeAttribute("data-active");
    else statusChip.setAttribute("data-active", "true");

    cameraChip.hidden = cameras.length <= 1;
    let cameraText = "All cameras";
    if (selection !== null) {
      cameraText = `${selected.length} of ${cameras.length} cameras`;
    }
    cameraChipText.textContent = cameraText;
    cameraChip.setAttribute("aria-label", `Cameras: ${cameraText}`);

    pager.hidden = !(totalPages > 1);
    pageLabel.textContent = `${page + 1} of ${totalPages}`;
    pagePrev.disabled = page <= 0;
    pageNext.disabled = page >= totalPages - 1;

    srTitle.textContent = `Live, ${selected.length === 1 ? "1 camera" : `${selected.length} cameras`}`;

    const camerasNow = cameras.length;
    if (!layoutId || !LAYOUTS.some((layout) => layout.id === layoutId)) {
      layoutId = "auto";
    }
    const visibleCount = selected.filter(
      (camera) => statusFilter === "all" || cameraStatus(camera) === statusFilter,
    ).length;
    const current = resolveLayout(layoutId, visibleCount, stageSize);
    viewGlyphWrap.replaceChildren(createLayoutGlyph(current));
    const chosen = LAYOUTS.find((layout) => layout.id === layoutId) || LAYOUTS[0];
    const layoutText = chosen.id === "auto" ? "Auto" : chosen.label;
    viewButton.setAttribute("aria-label", `View: ${layoutText}`);
    void camerasNow;
  }

  function render() {
    if (destroyed) return;
    const cameras = orderedCameras(camerasFromState(getState()));
    const selected = selectedCamerasFor(cameras);
    if (focusUid && !cameras.some((camera) => camera.uidd === focusUid)) {
      focusUid = null;
      cancelActivity();
    }
    if (arranging && (focusUid || selected.length <= 1)) arranging = false;
    syncSessions();
    const focusSession = focusUid ? sessions.get(focusUid) : null;

    let list = [];
    for (const camera of selected) {
      if (
        statusFilter !== "all" &&
        cameraStatus(camera) !== statusFilter &&
        camera.uidd !== focusUid
      ) {
        continue;
      }
      const session = sessions.get(camera.uidd);
      if (!session) continue;
      if (focusSession && session === focusSession) continue;
      list.push(session);
    }

    let shape = { cols: 1, rows: 1, hero: 0, capacity: 1 };
    let totalPages = 1;
    let page = 0;
    let pageSessions = list;
    if (!focusSession) {
      if (wideWall) {
        shape = resolveLayout(layoutId, list.length, stageSize);
        totalPages = pageCount(list.length, shape);
        page = Math.min(Math.max(0, wallPage), totalPages - 1);
        wallPage = page;
        pageSessions = list.slice(
          page * shape.capacity,
          (page + 1) * shape.capacity,
        );
      } else {
        pageSessions = list;
      }
    }
    renderState = { list, pageSessions, page, totalPages, shape, focusSession };

    element.dataset.arranging = arranging ? "true" : "false";
    element.dataset.view = focusSession ? "focus" : "grid";
    arrangeHint.hidden = !arranging;
    toolbarFilters.hidden = arranging;
    viewWrap.hidden = arranging;
    arrangeDone.hidden = !arranging;

    const canDrag = wideWall && !focusSession && !arranging && list.length > 1;
    const canTouchReorder = !focusSession && !arranging && list.length > 1;
    for (const session of sessions.values()) {
      session.card.draggable = canDrag;
      if (canDrag) session.card.dataset.draggable = "true";
      else delete session.card.dataset.draggable;
      if (canTouchReorder) session.card.dataset.touchReorder = "true";
      else delete session.card.dataset.touchReorder;
    }

    for (const session of sessions.values()) session.inGrid = false;
    const pageSet = new Set(pageSessions.map((session) => session.uidd));
    for (const session of sessions.values()) {
      const isFocus = session === focusSession;
      if (isFocus) continue;
      if (!pageSet.has(session.uidd)) {
        if (sessionIsBusy(session)) {
          terminateSession(session, "idle", "", { silent: true });
        }
        if (session.card.parentNode) session.card.remove();
      }
    }

    for (const session of pageSessions) {
      session.inGrid = true;
      if (session.card.parentNode !== grid) grid.appendChild(session.card);
    }
    for (let i = 0; i < pageSessions.length; i += 1) {
      const card = pageSessions[i].card;
      if (grid.children[i] !== card) {
        grid.insertBefore(card, grid.children[i] || null);
      }
    }

    if (focusSession) {
      if (focusSession.card.parentNode !== focusStage) {
        focusStage.appendChild(focusSession.card);
      }
      focusSession.inGrid = false;
      focusSession.intersecting = true;
      closeMenus();
    } else if (focusStage.firstChild) {
      for (const child of [...focusStage.children]) {
        const owner = sessions.get(child.dataset.uidd);
        if (owner) grid.appendChild(child);
        else child.remove();
      }
    }

    grid.dataset.count = String(pageSessions.length);
    grid.dataset.layout = focusSession ? "single" : "wall";
    grid.dataset.cols = String(shape.cols || 1);
    grid.style.setProperty("--wall-cols", String(shape.cols || 1));
    grid.style.setProperty("--wall-rows", String(shape.rows || 1));
    grid.style.setProperty("--wall-hero", String(shape.hero || 1));
    grid.classList.toggle("wall-fit", wideWall && !focusSession && pageSessions.length > 0);
    grid.classList.toggle("wall-hero", Boolean(shape.hero));
    grid.hidden = Boolean(focusSession) || pageSessions.length === 0;

    const noCameras = cameras.length === 0;
    const noSelected = cameras.length > 0 && selected.length === 0;
    const showEmpty = !focusSession && pageSessions.length === 0;
    empty.hidden = !showEmpty;
    if (showEmpty) {
      if (noCameras) {
        emptyTitle.textContent = "No cameras to show";
        emptyHint.textContent =
          "This Videoloft account did not report any cameras.";
      } else if (noSelected) {
        emptyTitle.textContent = "No cameras to show";
        emptyHint.textContent = "Choose cameras in the camera sidebar.";
      } else {
        emptyTitle.textContent = "No cameras to show";
        emptyHint.textContent = "No cameras match the current filter.";
      }
    }

    updateToolbarUi(cameras, selected, totalPages, page);
    for (const session of sessions.values()) updateSessionUi(session);

    for (let index = 0; index < pageSessions.length; index += 1) {
      const session = pageSessions[index];
      if (!arranging || focusSession) {
        session.arrangeOverlay.hidden = true;
        continue;
      }
      session.arrangeOverlay.hidden = false;
      session.arrangeOverlay.setAttribute(
        "aria-label",
        `Arrange ${cameraName(session.camera)}`,
      );
      session.arrangePos.textContent = String(index + 1);
      session.arrangeEarlier.setAttribute(
        "aria-label",
        `Move ${cameraName(session.camera)} earlier`,
      );
      session.arrangeLater.setAttribute(
        "aria-label",
        `Move ${cameraName(session.camera)} later`,
      );
      session.arrangeEarlier.disabled = index === 0;
      session.arrangeLater.disabled = index === pageSessions.length - 1;
      session.arrangeEarlier.replaceChildren(
        wideWall ? createIcon("chevronLeft", 18) : createExtraIcon("chevronUp", 18),
      );
      session.arrangeLater.replaceChildren(
        wideWall ? createIcon("chevronRight", 18) : createIcon("chevronDown", 18),
      );
    }
    for (const session of sessions.values()) {
      if (pageSessions.includes(session)) continue;
      session.arrangeOverlay.hidden = true;
    }

    updateFocusUi();

    if (focusSession) {
      if (focusActivityUid !== focusSession.uidd) {
        void loadActivity(focusSession.camera);
      }
    } else if (focusActivityUid !== null) {
      cancelActivity();
    }

    evaluateAutoLive();
  }

  /* Focus navigation ------------------------------------------------------ */
  function focusList() {
    const cameras = orderedCameras(camerasFromState(getState()));
    const selected = selectedCamerasFor(cameras);
    const list = selected.slice();
    if (focusUid && !list.some((camera) => camera.uidd === focusUid)) {
      const current = cameras.find((camera) => camera.uidd === focusUid);
      if (current) list.unshift(current);
    }
    return list.length ? list : cameras;
  }

  function stepFocus(delta, { wrap = true } = {}) {
    if (!focusUid) return;
    const list = focusList();
    if (list.length <= 1) return;
    const index = list.findIndex((camera) => camera.uidd === focusUid);
    if (index < 0) return;
    let next = index + delta;
    if (wrap) next = (next + list.length) % list.length;
    if (next < 0 || next >= list.length) return;
    openFocused(list[next].uidd);
  }

  function openFocused(uidd) {
    if (destroyed || typeof uidd !== "string" || !uidd) return false;
    if (arranging) arranging = false;
    const cameras = camerasFromState(getState());
    if (!cameras.some((camera) => camera.uidd === uidd)) return false;
    if (focusUid === uidd) {
      render();
      return true;
    }
    closeFocusReview({restore:false,resume:false});
    closeMenus();
    stopNonFocused(uidd);
    focusUid = uidd;
    syncSessions();
    render();
    try {
      backBtn.focus({ preventScroll: true });
    } catch {
      backBtn.focus?.();
    }
    return true;
  }

  function closeFocused({ restoreFocus = true } = {}) {
    const previousUid = focusUid;
    if (!previousUid) return;
    const session = sessions.get(previousUid);
    if (session && sessionIsBusy(session)) {
      terminateSession(session, "idle", "", { silent: true });
    }
    if (document.fullscreenElement === focus) {
      try {
        const result = document.exitFullscreen?.();
        if (result && typeof result.catch === "function") result.catch(() => {});
      } catch {
        // Ignore.
      }
    }
    focusUid = null;
    cancelActivity();
    closeMenus();
    render();
    requestAnimationFrame(() => {
      if (destroyed || focusUid) return;
      refreshVisibilityFromLayout();
      evaluateAutoLive();
      if (restoreFocus) {
        const previous = sessions.get(previousUid);
        if (previous && previous.surface.isConnected) {
          try {
            previous.surface.focus({ preventScroll: true });
          } catch {
            previous.surface.focus?.();
          }
        }
      }
    });
  }

  /* Pointer / focus gestures --------------------------------------------- */
  let dragState = null;
  let swallowClick = false;

  function focusCard() {
    return focusUid ? sessions.get(focusUid)?.card || null : null;
  }

  function finishDrag(event) {
    if (!dragState || (event && event.pointerId !== dragState.id && event.type !== "pointercancel")) {
      return;
    }
    const state = dragState;
    dragState = null;
    const card = focusCard();
    if (card) {
      card.style.transform = "";
      card.style.animation = "";
      delete card.dataset.viewerDragging;
    }
    window.removeEventListener("pointermove", onDragMove);
    window.removeEventListener("pointerup", finishDrag);
    window.removeEventListener("pointercancel", finishDrag);
    if (!state.active || !event) return;
    if (event.type === "pointercancel") return;
    const width = state.width || 390;
    const dx = event.clientX - state.x;
    const threshold = Math.min(90, width * 0.18);
    if (Math.abs(dx) < threshold) return;
    swallowClick = true;
    setTimeout(() => {
      swallowClick = false;
    }, 60);
    stepFocus(dx < 0 ? 1 : -1, { wrap: true });
  }

  function onDragMove(event) {
    if (!dragState || event.pointerId !== dragState.id) return;
    const dx = event.clientX - dragState.x;
    const dy = event.clientY - dragState.y;
    if (!dragState.active) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      if (Math.abs(dy) > Math.abs(dx)) {
        dragState = null;
        window.removeEventListener("pointermove", onDragMove);
        window.removeEventListener("pointerup", finishDrag);
        window.removeEventListener("pointercancel", finishDrag);
        return;
      }
      dragState.active = true;
      const card = focusCard();
      if (card) {
        card.dataset.viewerDragging = "true";
        card.style.animation = "none";
      }
    }
    const card = focusCard();
    if (!card) return;
    const list = focusList();
    const index = list.findIndex((camera) => camera.uidd === focusUid);
    const atStart = index <= 0 && dx > 0;
    const atEnd = index >= list.length - 1 && dx < 0;
    const offset = atStart || atEnd ? dx * 0.25 : dx;
    card.style.transform = offset ? `translateX(${offset}px)` : "";
  }

  focusStage.addEventListener("pointerdown", (event) => {
    if (!focusUid) return;
    if (!event.isPrimary || event.button > 0) return;
    if (
      event.target &&
      typeof event.target.closest === "function" &&
      event.target.closest("button, a, input, select, textarea")
    ) {
      return;
    }
    if (dragState) finishDrag();
    const card = focusCard();
    if (!card) return;
    dragState = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      active: false,
      width: card.getBoundingClientRect().width || 390,
    };
    window.addEventListener("pointermove", onDragMove);
    window.addEventListener("pointerup", finishDrag);
    window.addEventListener("pointercancel", finishDrag);
  });

  focusStage.addEventListener(
    "click",
    (event) => {
      if (!swallowClick) return;
      event.preventDefault();
      event.stopPropagation();
      swallowClick = false;
    },
    true,
  );

  /* Events ---------------------------------------------------------------- */
  function closeSidebarToggleClick() {
    closeMenus();
    const root = (() => {
      try {
        return element.getRootNode();
      } catch {
        return document;
      }
    })();
    const host = root && typeof root.querySelector === "function" ? root : document;
    const toggle = host.querySelector('[data-testid="camera-sidebar-toggle"]');
    if (toggle && typeof toggle.click === "function") toggle.click();
  }

  function originalEventTarget(event) {
    if (event && typeof event.composedPath === "function") {
      const path = event.composedPath();
      if (path && path.length) return path[0];
    }
    return event ? event.target : null;
  }

  function handleDocumentPointerDown(event) {
    const target = originalEventTarget(event);
    if (focusReview?.optionsWrap && !focusReview.optionsWrap.contains(target)) focusReview.closeOptions?.();
    const path =
      event && typeof event.composedPath === "function" ? event.composedPath() : [];
    for (const entry of menuEntries) {
      if (entry.menu.hidden) continue;
      if (
        path.includes(entry.wrap) ||
        path.includes(entry.menu) ||
        entry.wrap.contains(target) ||
        entry.menu.contains(target)
      ) {
        continue;
      }
      closeMenus();
      break;
    }
  }

  function handleScrollClose(event) {
    if (menuEntries.every((entry) => entry.menu.hidden)) return;
    const target = event.target;
    if (target && typeof target.closest === "function" && target.closest(".vl-menu")) {
      return;
    }
    closeMenus();
  }

  function handleResizeClose() {
    updateActivityColumns();
    if (menuEntries.some((entry) => !entry.menu.hidden)) closeMenus();
  }

  function handleVisibility() {
    if (destroyed) return;
    if (document.hidden) {
      closeFocusReview({restore:false,resume:false});
      stopAllLive();
      suspendThumbnails();
      closeMenus();
    } else if (active) {
      resumeThumbnails();
      refreshVisibilityFromLayout();
      evaluateAutoLive();
    }
  }

  function handlePageHide() {
    if (destroyed) return;
    closeFocusReview({restore:false,resume:false});
    stopAllLive();
    suspendThumbnails();
  }

  function handleFullscreenChange() {
    if (destroyed) return;
    updateFullscreenButton();
    if (presenting && !isFullscreenElement(element)) {
      stopPresenting();
    }
    if (!isFullscreenElement(focus) && fullscreenFocus) {
      fullscreenFocus = false;
      updateFullscreenButton();
    }
  }

  function handleKeydown(event) {
    if (destroyed) return;
    if (presenting) {
      if (event.key === "Escape" && !event.defaultPrevented) {
        stopPresenting();
        return;
      }
      wakePresentChrome();
      return;
    }
    if (event.key === "Escape") {
      if (focusReview) {
        if (document.fullscreenElement === focusReviewHost) return;
        event.preventDefault();
        if (!focusReview.closeOptions?.(true)) closeFocusReview();
        return;
      }
      if (!focusMenuOpen && menuEntries.some((entry) => !entry.menu.hidden)) {
        closeMenus();
        return;
      }
      if (event.defaultPrevented) return;
      if (arranging && !focusUid) {
        event.preventDefault();
        arranging = false;
        render();
        return;
      }
      if (focusUid) {
        if (document.fullscreenElement) return;
        const target = originalEventTarget(event);
        if (
          target &&
          typeof target.closest === "function" &&
          target.closest("input, select, textarea, [contenteditable], dialog")
        ) {
          return;
        }
        closeFocused();
      }
      return;
    }
    if (!active || !focusUid) {
      if (
        active &&
        !focusUid &&
        (event.key === "PageDown" || event.key === "PageUp") &&
        wideWall &&
        pager &&
        !pager.hidden
      ) {
        const target = originalEventTarget(event);
        if (
          target &&
          typeof target.closest === "function" &&
          target.closest("input, select, textarea, button, dialog, [contenteditable]")
        ) {
          return;
        }
        event.preventDefault();
        const next = wallPage + (event.key === "PageDown" ? 1 : -1);
        if (next < 0) return;
        const cameras = camerasFromState(getState());
        const selected = selectedCamerasFor(cameras);
        const visible = selected.filter(
          (camera) => statusFilter === "all" || cameraStatus(camera) === statusFilter,
        );
        const shape = resolveLayout(layoutId, visible.length, stageSize);
        const pages = pageCount(visible.length, shape);
        if (next >= pages) return;
        wallPage = next;
        render();
      }
      return;
    }
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      const target = originalEventTarget(event);
      if (
        target &&
        typeof target.closest === "function" &&
        target.closest("input, select, textarea, button, dialog, [contenteditable]")
      ) {
        return;
      }
      if (event.defaultPrevented) return;
      event.preventDefault();
      stepFocus(event.key === "ArrowRight" ? 1 : -1, { wrap: true });
    }
  }

  function handlePresentPointer() {
    if (presenting) wakePresentChrome();
  }

  // Controls wiring.
  camerasToggle.addEventListener("click", (event) => {
    event.stopPropagation();
    closeMenus();
    closeSidebarToggleClick();
  });
  cameraChip.addEventListener("click", (event) => {
    event.stopPropagation();
    closeMenus();
    closeSidebarToggleClick();
  });
  statusChip.addEventListener("click", (event) => event.stopPropagation());
  viewButton.addEventListener("click", (event) => event.stopPropagation());
  pagePrev.addEventListener("click", () => {
    closeMenus();
    if (wallPage <= 0) return;
    wallPage -= 1;
    render();
  });
  pageNext.addEventListener("click", () => {
    closeMenus();
    const cameras = camerasFromState(getState());
    const selected = selectedCamerasFor(cameras);
    const visible = selected.filter(
      (camera) => statusFilter === "all" || cameraStatus(camera) === statusFilter,
    );
    const shape = resolveLayout(layoutId, visible.length, stageSize);
    const pages = pageCount(visible.length, shape);
    if (wallPage >= pages - 1) return;
    wallPage += 1;
    render();
  });
  wallFullscreen.addEventListener("click", () => {
    closeMenus();
    void toggleWallFullscreen();
  });
  backBtn.addEventListener("click", () => closeFocused());
  focusPrev.addEventListener("click", () => stepFocus(-1, { wrap: true }));
  focusNext.addEventListener("click", () => stepFocus(1, { wrap: true }));
  focusFullscreen.addEventListener("click", () => {
    closeMenus();
    void toggleFocusFullscreen();
  });
  presentExit.addEventListener("click", stopPresenting);
  arrangeDone.addEventListener("click", () => {
    arranging = false;
    render();
  });
  grid.addEventListener(
    "click",
    (event) => {
      if (!swallowGridClick) return;
      event.preventDefault();
      event.stopPropagation();
      swallowGridClick = false;
    },
    true,
  );
  focusTitle.addEventListener("dblclick", (event) => event.preventDefault());

  const eventRoot = (() => {
    try {
      const rootNode = element.getRootNode();
      if (rootNode && typeof rootNode.addEventListener === "function") return rootNode;
    } catch {
      // Fall back to the document.
    }
    return document;
  })();

  eventRoot.addEventListener("pointerdown", handleDocumentPointerDown, true);
  if (eventRoot !== document) {
    document.addEventListener("pointerdown", handleDocumentPointerDown, true);
  }
  eventRoot.addEventListener("scroll", handleScrollClose, true);
  window.addEventListener("resize", handleResizeClose);
  document.addEventListener("keydown", handleKeydown);
  document.addEventListener("fullscreenchange", handleFullscreenChange);
  document.addEventListener("visibilitychange", handleVisibility);
  document.addEventListener("pointermove", handlePresentPointer);
  document.addEventListener("pointerdown", handlePresentPointer);
  window.addEventListener("pagehide", handlePageHide);

  if (typeof IntersectionObserver === "function") {
    intersectionObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const card = entry.target;
          const uidd = card && card.dataset ? card.dataset.uidd : null;
          const session = uidd ? sessions.get(uidd) : null;
          if (!session || session.card !== card) continue;
          applyIntersection(session, entry.isIntersecting);
        }
      },
      { root: null, rootMargin: OBSERVER_MARGIN, threshold: 0.01 },
    );
  }

  if (typeof ResizeObserver === "function") {
    resizeObserver = new ResizeObserver((entries) => {
      if (destroyed) return;
      const entry = entries[0];
      if (!entry) return;
      const rect = entry.contentRect;
      if (!rect || (!rect.width && !rect.height)) return;
      const next = {
        width: Math.round(rect.width / 20) * 20,
        height: Math.round(rect.height / 20) * 20,
      };
      if (
        !stageSize ||
        stageSize.width !== next.width ||
        stageSize.height !== next.height
      ) {
        stageSize = next;
        if (wideWall) render();
      }
    });
    resizeObserver.observe(stage);
  }

  if (typeof matchMedia === "function") {
    mediaQuery = matchMedia("(min-width: 700px)");
    const onWideChange = (event) => {
      if (destroyed) return;
      wideWall = event.matches;
      wallPage = 0;
      render();
    };
    if (typeof mediaQuery.addEventListener === "function") {
      mediaQuery.addEventListener("change", onWideChange);
    } else if (typeof mediaQuery.addListener === "function") {
      mediaQuery.addListener(onWideChange);
    }
    mediaQuery._vlListener = onWideChange;
  }

  /* View interface -------------------------------------------------------- */
  function setSelection(next) {
    if (destroyed) return;
    const normalized = normalizeSelection(next);
    if (sameSelection(selection, normalized)) return;
    selection = normalized;
    if (focusUid && selection !== null && !selection.includes(focusUid)) {
      closeFocused({ restoreFocus: false });
      return;
    }
    wallPage = 0;
    render();
  }

  function refresh() {
    if (destroyed) return;
    selection = normalizeSelection(ctx?.getSelectedCameras?.());
    syncSessions();
    render();
    if (active && !document.hidden) resumeThumbnails();
  }

  function activate() {
    if (destroyed) return;
    active = true;
    selection = normalizeSelection(ctx?.getSelectedCameras?.());
    syncSessions();
    render();
    resumeThumbnails();
    requestAnimationFrame(() => {
      if (destroyed || !active) return;
      refreshVisibilityFromLayout();
      evaluateAutoLive();
    });
  }

  function deactivate() {
    if (destroyed) return;
    active = false;
    closeFocusReview({restore:false,resume:false});
    closeMenus();
    cancelTouchDrag();
    setDropTarget(null);
    stopPresenting();
    stopAllLive();
    suspendThumbnails();
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    active = false;
    cancelActivity();
    cancelTouchDrag();
    stopPresenting();
    closeMenus();
    eventRoot.removeEventListener("pointerdown", handleDocumentPointerDown, true);
    if (eventRoot !== document) {
      document.removeEventListener("pointerdown", handleDocumentPointerDown, true);
    }
    eventRoot.removeEventListener("scroll", handleScrollClose, true);
    window.removeEventListener("resize", handleResizeClose);
    document.removeEventListener("keydown", handleKeydown);
    document.removeEventListener("fullscreenchange", handleFullscreenChange);
    document.removeEventListener("visibilitychange", handleVisibility);
    document.removeEventListener("pointermove", handlePresentPointer);
    document.removeEventListener("pointerdown", handlePresentPointer);
    window.removeEventListener("pagehide", handlePageHide);
    window.removeEventListener("pointermove", onDragMove);
    window.removeEventListener("pointerup", finishDrag);
    window.removeEventListener("pointercancel", finishDrag);
    if (intersectionObserver) {
      try {
        intersectionObserver.disconnect();
      } catch {
        // Ignore.
      }
      intersectionObserver = null;
    }
    if (resizeObserver) {
      try {
        resizeObserver.disconnect();
      } catch {
        // Ignore.
      }
      resizeObserver = null;
    }
    if (mediaQuery) {
      const listener = mediaQuery._vlListener;
      if (listener) {
        if (typeof mediaQuery.removeEventListener === "function") {
          mediaQuery.removeEventListener("change", listener);
        } else if (typeof mediaQuery.removeListener === "function") {
          mediaQuery.removeListener(listener);
        }
      }
      mediaQuery = null;
    }
    if (typeof unsubscribe === "function") {
      try {
        unsubscribe();
      } catch {
        // Ignore listener cleanup.
      }
    }
    unsubscribe = null;
    for (const session of [...sessions.values()]) {
      sessions.delete(session.uidd);
      clearOutTimer(session);
      clearThumbTimer(session);
      session.thumb.disposed = true;
      terminateSession(session, "idle", "", { silent: true });
      session.card.remove();
    }
    sessions.clear();
    element.remove();
  }

  if (typeof ctx?.onCamerasChanged === "function") {
    try {
      const result = ctx.onCamerasChanged((nextSelection) => {
        if (destroyed) return;
        if (nextSelection === null || Array.isArray(nextSelection)) {
          setSelection(nextSelection);
        } else {
          refresh();
        }
      });
      if (typeof result === "function") unsubscribe = result;
    } catch {
      // The optional subscription is not required for operation.
    }
  }

  syncSessions();
  render();

  return {
    element,
    activate,
    deactivate,
    setSelection,
    refresh,
    destroy,
    openCamera: openFocused,
    showWall: () => closeFocused({ restoreFocus: false }),
    getNamesShown: () => namesShown,
    setNamesShown,
  };
}
