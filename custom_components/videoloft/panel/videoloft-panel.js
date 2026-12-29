/**
 * Native Home Assistant custom element for the Videoloft panel shell.
 *
 * Owns the header, centred primary tabs (floating mobile dock), camera picker
 * sidebar with search/status filters and browser-local saved views, refresh/
 * loading/error/empty states, toast surface, appearance studio and the shared
 * view context, adapted to Videoloft + Home Assistant.
 */

import { VideoloftClient } from "./api.js?v=7";
import { createLiveView } from "./live.js?v=8";
import { createEventsView } from "./events.js?v=9";
import { createDashboardView } from "./dashboard.js?v=10";
import { createSettingsView } from "./settings.js?v=10";
import { createPlaybackView } from "./playback.js?v=9";
import {
  APPEARANCE_SCHEMES,
  APPEARANCE_THEMES,
  CONTRAST_RANGE,
  DEFAULT_APPEARANCE,
  FONT_CHOICES_EXPORT,
  GLASS_RANGE,
  ICON_SET_CHOICES_EXPORT,
  SEED_KEYS,
  applyAppearance,
  colourHex,
  createIcon,
  customId,
  ensurePanelStyles,
  exportTheme,
  loadAppearance,
  refreshIcons,
  resolveAppearance,
  saveAppearance,
  selectedTheme,
  themesOf,
  validateTheme,
} from "./styles.js?v=11";

const PANEL_TAG = "videoloft-panel";
const DEFAULT_TITLE = "Videoloft";
const TOAST_INFO_MS = 4500;
const TOAST_ERROR_MS = 7000;
const SHOWN_THEME_COUNT = 7;
const VIEWS_STORAGE_KEY = "videoloft-panel-views";
const MAX_SAVED_VIEWS = 20;
const LIVE_LAYOUT_KEY = "videoloft-live-layout";
const LIVE_ORDER_KEY = "videoloft-live-order";
const LIVE_LAYOUTS = Object.freeze([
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
const APPEARANCE_SCHEME_OPTIONS = [
  { id: "system", label: "System", icon: "system" },
  { id: "light", label: "Light", icon: "sun" },
  { id: "dark", label: "Dark", icon: "moon" },
];
const SEED_LABELS = {
  canvas: "Background",
  surface: "Panels",
  sidebar: "Sidebar",
  text: "Text",
  textMuted: "Muted text",
  border: "Borders",
  accent: "Accent",
};
const STATUS_FILTERS = [
  ["all", "All"],
  ["online", "Online"],
  ["offline", "Offline"],
];
const FONT_LABELS = { geist: "Geist", system: "System" };
const ICON_SET_LABELS = { phosphor: "Phosphor", classic: "Classic" };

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

function cameraName(camera) {
  if (camera && typeof camera.name === "string" && camera.name.trim()) return camera.name.trim();
  if (camera && typeof camera.uidd === "string" && camera.uidd) return camera.uidd;
  return "Camera";
}

function cameraStatus(camera) {
  const status = camera && camera.status;
  if (status === "online" || status === "offline" || status === "unknown") return status;
  if (camera && camera.online === true) return "online";
  if (camera && camera.online === false) return "offline";
  return "unknown";
}

function statusLabel(status) {
  if (status === "online") return "Online";
  if (status === "offline") return "Offline";
  return "Unknown";
}

function sanitizeMessage(value, fallback = "") {
  if (typeof value !== "string") return fallback;
  const cleaned = value
    .replace(/(?:https?:\/\/|\/api\/videoloft\/media\/)[^\s"'<>]+/gi, "[link]")
    .replace(/[\r\n\t]+/g, " ")
    .trim()
    .slice(0, 300);
  return cleaned || fallback;
}

function deepActiveElement() {
  let active = typeof document !== "undefined" ? document.activeElement : null;
  while (active && active.shadowRoot && active.shadowRoot.activeElement) {
    active = active.shadowRoot.activeElement;
  }
  return active;
}

function focusElement(node) {
  if (!node || !node.isConnected || typeof node.focus !== "function") return false;
  try {
    node.focus({ preventScroll: true });
  } catch {
    try {
      node.focus();
    } catch {
      return false;
    }
  }
  return true;
}

function isVisibleNode(node) {
  if (!node || node.closest("[hidden]")) return false;
  if (node.closest("details:not([open])")) return false;
  return node.getClientRects().length > 0;
}

function newViewId() {
  try {
    if (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") {
      return globalThis.crypto.randomUUID();
    }
  } catch {
    // Fall through to a simple unique id.
  }
  return `vl-view-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function makeIconButton(className, testId, label, iconName, iconSize = 20) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  if (testId) button.setAttribute("data-testid", testId);
  button.setAttribute("aria-label", label);
  button.title = label;
  button.appendChild(createIcon(iconName, iconSize));
  return button;
}

/** Compact .v from Videoloft's public wordmark, with a static recording dot. */
function createBrandMark() {
  const mark = document.createElement("span");
  mark.className = "vl-brand-mark";
  mark.setAttribute("aria-hidden", "true");
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 64 64");
  const tile = document.createElementNS(ns, "rect");
  for (const [k,v] of Object.entries({width:"64",height:"64",rx:"15",fill:"#171729"})) tile.setAttribute(k,v);
  const glyph = document.createElementNS(ns, "g");
  glyph.setAttribute("transform", "translate(10.5 -0.5) scale(.90)");
  const v = document.createElementNS(ns, "path");
  v.setAttribute("d", "m18.679 17.82 8.47 21.88 8.54-21.88h11.58l-15.78 34.83h-8.83l-15.56-34.83z");
  v.setAttribute("fill", "#fff");
  const dot = document.createElementNS(ns, "circle");
  for (const [k,value] of Object.entries({cx:"6.4387",cy:"46.465",r:"6.185",fill:"#ed2144"})) dot.setAttribute(k,value);
  glyph.append(v, dot);
  svg.append(tile, glyph);
  mark.appendChild(svg);
  return mark;
}

export class VideoloftPanel extends HTMLElement {
  constructor() {
    super();
    this._hass = null;
    this._narrow = false;
    this._route = null;
    this._panel = null;
    this._client = null;
    this._ctx = null;
    this._shellBuilt = false;
    this._stylesRequested = false;
    this._started = false;
    this._state = null;
    this._entries = [];
    this._activeEntryId = null;
    this._activeTab = "live";
    this._selectedCameras = null;
    this._sidebarOpen = false;
    this._sidebarQuery = "";
    this._sidebarStatusFilter = "all";
    this._sidebarSiteFilter = "";
    this._sidebarPrevFocus = null;
    this._loading = false;
    this._error = null;
    this._errorCode = null;
    this._connectionError = null;
    this._loadSeq = 0;
    this._views = {};
    this._panels = {};
    this._viewsEntryId = null;
    this._viewsCreated = false;
    this._activeViewId = null;
    this._cameraChangeCallbacks = new Set();
    this._toastTimer = null;
    this._tabsKey = "";
    this._entryOptionsKey = "";
    this._appearance = loadAppearance();
    this._appearanceOpen = false;
    this._appearancePrevFocus = null;
    this._appearanceMedia = null;
    this._boundSidebarKeydown = (event) => this._onSidebarKeydown(event);
    this._boundAppearanceKeydown = (event) => this._onAppearanceKeydown(event);
    this._boundAppearanceMedia = () => this._applyAppearance();
    this._appearanceInputs = new Map();
    this._appearanceRows = new Map();
    this._appearanceRowsOrder = [];
    this._appearancePicks = new Map();
    this._appearanceSwatches = new Map();
    this._appearanceControls = {};
    this._themeEditor = null;
    this._openThemeMenu = null;
    this._savedViews = [];
    this._savedViewsEntryId = null;
    this._viewsOpenState = null;
    this._liveToolbar = null;
    this._liveViewMenu = null;
    this._liveViewMenuOpen = false;
    this._liveObserver = null;
    this._liveSyncFrame = 0;
    this._liveSyncing = false;
    this._liveArranging = false;
    this._liveLayoutId = "auto";
    this._liveOrder = [];
    this._liveBoundDocPointer = (event) => this._onLiveDocPointer(event);
    this._loadLivePrefs();
  }

  connectedCallback() {
    this._ensureShell();
    if (!this._stylesRequested) {
      this._stylesRequested = true;
      void ensurePanelStyles(this);
    }
    this._attachAppearanceMedia();
    this._applyAppearance();
    this._startIfReady();
    if (this._viewsCreated) this._syncActiveView();
  }

  disconnectedCallback() {
    this._closeLiveViewMenu();
    if (this._liveObserver) {
      this._liveObserver.disconnect();
      this._liveObserver = null;
    }
    if (this._liveSyncFrame) {
      cancelAnimationFrame(this._liveSyncFrame);
      this._liveSyncFrame = 0;
    }
    this._closeThemeMenus();
    this._closeAppearance({ restoreFocus: false });
    this._detachAppearanceMedia();
    this._closeSidebar({ restoreFocus: false });
    if (this._activeViewId && this._views[this._activeViewId]) {
      try {
        this._views[this._activeViewId].deactivate?.();
      } catch {
        // Ignore view teardown failures on detach.
      }
      this._activeViewId = null;
    }
  }

  set hass(value) {
    this._hass = value || null;
    if (this._client) this._client.hass = this._hass;
    if (!this._hass) return;
    if (!this._client) {
      this._client = new VideoloftClient(this._hass);
      this._client.setActiveEntry(this._activeEntryId);
      this._ctx = this._buildContext();
      this._ensureShell();
      this._startIfReady();
    }
  }

  get hass() {
    return this._hass;
  }

  set narrow(value) {
    this._narrow = Boolean(value);
    if (this._app) this._app.dataset.narrow = this._narrow ? "true" : "false";
  }

  get narrow() {
    return this._narrow;
  }

  set route(value) {
    this._route = value;
  }

  get route() {
    return this._route;
  }

  set panel(value) {
    this._panel = value;
    this._syncSafeArea();
  }

  _syncSafeArea() {
    if (!this._app) return;
    // HA 2026.12+ pads its native wrapper when handle_safe_area is false.
    // Older HA and standalone views rely on our non-scrolling safe-area box.
    this._app.dataset.safeArea =
      this._panel?.config?._panel_custom?.handle_safe_area === false ? "ha" : "self";
  }

  get panel() {
    return this._panel;
  }

  _startIfReady() {
    if (this._started || !this._hass || !this._client || !this.isConnected) return;
    this._started = true;
    void this._loadState({ mode: "initial" });
  }

  _buildContext() {
    const panel = this;
    return {
      get hass() {
        return panel._hass;
      },
      get client() {
        return panel._client;
      },
      getState: () => panel._state,
      getSelectedCameras: () => panel.getSelectedCameras(),
      onCamerasChanged: (callback) => panel._onCamerasChanged(callback),
      openUrl: (url) => panel._openUrl(url),
      showToast: (message, kind) => panel._showToast(message, kind),
      openCamera: (uidd) => panel._openCamera(uidd),
      openSidebar: () => panel._openSidebar(),
      selectEntry: (entryId) => panel._selectEntry(entryId),
      openSettings: () => panel._setTab("settings"),
      openHaMenu: () => panel._toggleHaMenu(),
      openAppearance: () => panel._openAppearance(),
      refresh: () => panel._refresh(),
      isAdmin: () => panel._isAdmin(),
    };
  }

  _isAdmin() {
    if (this._state && this._state.user && typeof this._state.user.is_admin === "boolean") {
      return this._state.user.is_admin;
    }
    return Boolean(this._hass && this._hass.user && this._hass.user.is_admin);
  }

  _ensureShell() {
    if (this._shellBuilt) return;
    this._shellBuilt = true;

    const app = document.createElement("div");
    app.className = "vl-app";
    app.setAttribute("data-testid", "videoloft-panel");
    app.dataset.narrow = this._narrow ? "true" : "false";
    this._app = app;
    this._syncSafeArea();

    const header = document.createElement("header");
    header.className = "vl-header";
    this._header = header;

    const left = document.createElement("div");
    left.className = "vl-header-left";
    const menuBtn = makeIconButton("vl-icon-btn vl-menu-toggle", "menu-toggle", "Open navigation menu", "menu", 20);
    menuBtn.addEventListener("click", () => this._toggleHaMenu());
    this._menuBtn = menuBtn;
    const brand = createBrandMark();
    this._brandMark = brand;
    const title = document.createElement("h1");
    title.className = "vl-title";
    title.setAttribute("data-testid", "panel-title");
    title.textContent = DEFAULT_TITLE;
    this._titleEl = title;
    const brandHome = document.createElement("button");
    brandHome.type = "button";
    brandHome.className = "vl-brand-home";
    brandHome.setAttribute("data-testid", "brand-home");
    brandHome.setAttribute("aria-label", "Back to Live");
    brandHome.title = "Back to Live";
    brandHome.appendChild(brand);
    brandHome.addEventListener("click", () => {
      this._setTab("live");
      this._views?.live?.showWall?.();
    });
    left.append(menuBtn, brandHome, title);

    const tabs = document.createElement("nav");
    tabs.className = "vl-primary-tabs";
    tabs.setAttribute("data-testid", "primary-tabs");
    tabs.setAttribute("role", "tablist");
    tabs.setAttribute("aria-label", "Videoloft sections");
    tabs.addEventListener("keydown", (event) => this._onTabKeydown(event));
    this._tabsNav = tabs;

    const actions = document.createElement("div");
    actions.className = "vl-header-actions";
    const entryWrap = document.createElement("div");
    entryWrap.className = "vl-entry-wrap";
    entryWrap.hidden = true;
    const entrySelect = document.createElement("select");
    entrySelect.className = "vl-entry-select";
    entrySelect.setAttribute("data-testid", "entry-select");
    entrySelect.setAttribute("aria-label", "Videoloft account");
    entrySelect.addEventListener("change", () => this._selectEntry(entrySelect.value));
    entryWrap.appendChild(entrySelect);
    this._entryWrap = entryWrap;
    this._entrySelect = entrySelect;

    const appearanceBtn = makeIconButton("vl-icon-btn", "appearance-button", "Appearance", "palette", 20);
    appearanceBtn.setAttribute("aria-haspopup", "dialog");
    appearanceBtn.setAttribute("aria-controls", "vl-appearance-dialog");
    appearanceBtn.setAttribute("aria-expanded", "false");
    appearanceBtn.addEventListener("click", () => {
      if (this._appearanceOpen) this._closeAppearance();
      else this._openAppearance();
    });
    this._appearanceBtn = appearanceBtn;

    const sidebarToggle = document.createElement("button");
    sidebarToggle.type = "button";
    sidebarToggle.className = "vl-icon-btn vl-camera-toggle";
    sidebarToggle.setAttribute("data-testid", "camera-sidebar-toggle");
    sidebarToggle.setAttribute("aria-label", "Select cameras");
    sidebarToggle.setAttribute("aria-controls", "vl-camera-sidebar");
    sidebarToggle.setAttribute("aria-expanded", "false");
    sidebarToggle.setAttribute("aria-haspopup", "dialog");
    sidebarToggle.title = "Select cameras";
    sidebarToggle.appendChild(createIcon("camera", 20));
    sidebarToggle.addEventListener("click", () => {
      if (this._sidebarOpen) this._closeSidebar();
      else this._openSidebar();
    });
    this._sidebarToggle = sidebarToggle;

    const refreshBtn = makeIconButton("vl-icon-btn", "refresh-button", "Refresh Videoloft", "refresh", 20);
    refreshBtn.addEventListener("click", () => this._refresh());
    this._refreshBtn = refreshBtn;
    this._headerActions = actions;
    // Shell actions live in Settings now; keep the nodes detached for state
    // updates and remove duplicate test hooks from the DOM.
    appearanceBtn.removeAttribute("data-testid");
    sidebarToggle.removeAttribute("data-testid");
    refreshBtn.removeAttribute("data-testid");
    actions.append(entryWrap);

    header.append(left, tabs, actions);

    const main = document.createElement("main");
    main.className = "vl-main";
    main.id = "vl-main";
    this._main = main;

    const banner = document.createElement("div");
    banner.className = "vl-connection-banner";
    banner.setAttribute("data-testid", "connection-banner");
    banner.setAttribute("role", "status");
    banner.hidden = true;
    const bannerText = document.createElement("span");
    bannerText.className = "vl-connection-banner-text";
    const bannerRetry = document.createElement("button");
    bannerRetry.type = "button";
    bannerRetry.className = "vl-btn vl-btn-small";
    bannerRetry.setAttribute("data-testid", "connection-retry");
    bannerRetry.textContent = "Retry";
    bannerRetry.addEventListener("click", () => this._refresh());
    banner.append(bannerText, bannerRetry);
    this._banner = banner;
    this._bannerText = bannerText;

    const loadingState = document.createElement("div");
    loadingState.className = "vl-state vl-loading-state";
    loadingState.setAttribute("data-testid", "loading-state");
    loadingState.setAttribute("role", "status");
    loadingState.setAttribute("aria-live", "polite");
    loadingState.hidden = true;
    const skeleton = document.createElement("div");
    skeleton.className = "vl-skeleton-grid";
    skeleton.setAttribute("aria-hidden", "true");
    for (let index = 0; index < 6; index += 1) {
      const card = document.createElement("div");
      card.className = "vl-skeleton-card";
      const thumb = document.createElement("span");
      thumb.className = "vl-skeleton-thumb";
      const line = document.createElement("span");
      line.className = "vl-skeleton-line";
      card.append(thumb, line);
      skeleton.appendChild(card);
    }
    const loadingText = document.createElement("p");
    loadingText.className = "vl-state-text";
    loadingText.textContent = "Loading cameras…";
    loadingState.append(skeleton, loadingText);
    this._loadingState = loadingState;

    const errorState = document.createElement("div");
    errorState.className = "vl-state";
    errorState.setAttribute("data-testid", "error-state");
    errorState.setAttribute("role", "alert");
    errorState.hidden = true;
    const errorIcon = document.createElement("span");
    errorIcon.className = "vl-state-icon";
    errorIcon.setAttribute("aria-hidden", "true");
    errorIcon.appendChild(createIcon("alert", 28));
    const errorTitle = document.createElement("h2");
    errorTitle.className = "vl-state-title";
    errorTitle.textContent = "Couldn't load Videoloft";
    const errorMessage = document.createElement("p");
    errorMessage.className = "vl-state-text";
    errorMessage.setAttribute("data-testid", "error-message");
    const errorRetry = document.createElement("button");
    errorRetry.type = "button";
    errorRetry.className = "vl-btn vl-btn-primary";
    errorRetry.setAttribute("data-testid", "error-retry");
    errorRetry.textContent = "Try again";
    errorRetry.addEventListener("click", () => this._refresh());
    errorState.append(errorIcon, errorTitle, errorMessage, errorRetry);
    this._errorState = errorState;
    this._errorMessage = errorMessage;

    const notConfigured = document.createElement("div");
    notConfigured.className = "vl-state";
    notConfigured.setAttribute("data-testid", "not-configured");
    notConfigured.hidden = true;
    const ncIcon = document.createElement("span");
    ncIcon.className = "vl-state-icon";
    ncIcon.setAttribute("aria-hidden", "true");
    ncIcon.appendChild(createIcon("info", 28));
    const ncTitle = document.createElement("h2");
    ncTitle.className = "vl-state-title";
    ncTitle.textContent = "Videoloft isn't set up yet";
    const ncText = document.createElement("p");
    ncText.className = "vl-state-text";
    ncText.textContent =
      "Add the Videoloft integration in Home Assistant settings to see your cameras here.";
    const ncLink = document.createElement("a");
    ncLink.className = "vl-btn vl-btn-primary";
    ncLink.href = "/config/integrations/integration/videoloft";
    ncLink.textContent = "Open integrations";
    notConfigured.append(ncIcon, ncTitle, ncText, ncLink);
    this._notConfiguredState = notConfigured;

    const emptyState = document.createElement("div");
    emptyState.className = "vl-state";
    emptyState.setAttribute("data-testid", "empty-state");
    emptyState.hidden = true;
    const emptyIcon = document.createElement("span");
    emptyIcon.className = "vl-state-icon";
    emptyIcon.setAttribute("aria-hidden", "true");
    emptyIcon.appendChild(createIcon("videoOff", 28));
    const emptyTitle = document.createElement("h2");
    emptyTitle.className = "vl-state-title";
    emptyTitle.textContent = "No cameras found";
    const emptyText = document.createElement("p");
    emptyText.className = "vl-state-text";
    emptyText.textContent = "This Videoloft account did not report any cameras.";
    const emptyRefresh = document.createElement("button");
    emptyRefresh.type = "button";
    emptyRefresh.className = "vl-btn vl-btn-primary";
    emptyRefresh.setAttribute("data-testid", "empty-refresh");
    emptyRefresh.textContent = "Refresh";
    emptyRefresh.addEventListener("click", () => this._refresh());
    emptyState.append(emptyIcon, emptyTitle, emptyText, emptyRefresh);
    this._emptyState = emptyState;

    const viewsHost = document.createElement("div");
    viewsHost.className = "vl-views";
    viewsHost.setAttribute("data-testid", "views-host");
    this._viewsHost = viewsHost;
    // Keep the base tabpanels present from the first render so every tab's
    // aria-controls target exists during loading and error states too.
    for (const id of ["live", "events", "dashboard", "settings"]) {
      this._getOrCreatePanel(id);
    }

    main.append(banner, loadingState, errorState, notConfigured, emptyState, viewsHost);

    const backdrop = document.createElement("div");
    backdrop.className = "vl-sidebar-backdrop";
    backdrop.setAttribute("data-testid", "camera-sidebar-backdrop");
    backdrop.setAttribute("aria-hidden", "true");
    backdrop.hidden = true;
    backdrop.addEventListener("click", () => this._closeSidebar());
    this._backdrop = backdrop;

    const sidebar = this._createSidebar();
    this._sidebar = sidebar;

    const toastHost = document.createElement("div");
    toastHost.className = "vl-toast-host";
    const toast = document.createElement("div");
    toast.className = "vl-toast";
    toast.setAttribute("data-testid", "toast");
    toast.setAttribute("role", "status");
    toast.setAttribute("aria-live", "polite");
    toast.setAttribute("aria-atomic", "true");
    toast.hidden = true;
    const toastMessage = document.createElement("span");
    toastMessage.className = "vl-toast-message";
    const toastDismiss = makeIconButton("vl-icon-btn vl-toast-dismiss", "toast-dismiss", "Dismiss notification", "close", 16);
    toastDismiss.addEventListener("click", () => {
      if (this._toastTimer) {
        clearTimeout(this._toastTimer);
        this._toastTimer = null;
      }
      toast.hidden = true;
    });
    toast.append(toastMessage, toastDismiss);
    toastHost.appendChild(toast);
    this._toastHost = toastHost;
    this._toast = toast;
    this._toastMessage = toastMessage;

    const appearanceBackdrop = document.createElement("div");
    appearanceBackdrop.className = "vl-appearance-backdrop";
    appearanceBackdrop.setAttribute("data-testid", "appearance-backdrop");
    appearanceBackdrop.setAttribute("aria-hidden", "true");
    appearanceBackdrop.hidden = true;
    appearanceBackdrop.addEventListener("click", () => this._closeAppearance());
    this._appearanceBackdrop = appearanceBackdrop;

    const appearanceDialog = this._createAppearanceDialog();
    this._appearanceDialog = appearanceDialog;

    const shellSrTitle = document.createElement("h1");
    shellSrTitle.className = "vl-visually-hidden";
    shellSrTitle.textContent = DEFAULT_TITLE;
    const filterCount = document.createElement("span");
    filterCount.className = "vl-visually-hidden";
    filterCount.setAttribute("data-testid", "camera-filter-count");
    this._filterBadge = filterCount;
    app.append(
      shellSrTitle,
      filterCount,
      header,
      main,
      backdrop,
      sidebar,
      appearanceBackdrop,
      appearanceDialog,
      toastHost,
    );
    this.appendChild(app);
    this._applyAppearance();
  }

  /* Browser-local live layout and camera order --------------------------- */

  _loadLivePrefs() {
    try {
      const layout = localStorage.getItem(LIVE_LAYOUT_KEY);
      if (layout && LIVE_LAYOUTS.some((item) => item.id === layout)) this._liveLayoutId = layout;
    } catch {
      this._liveLayoutId = "auto";
    }
    try {
      const raw = localStorage.getItem(LIVE_ORDER_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      this._liveOrder = Array.isArray(parsed)
        ? parsed.filter((item) => typeof item === "string" && item)
        : [];
    } catch {
      this._liveOrder = [];
    }
  }

  _saveLiveLayout(id) {
    if (!LIVE_LAYOUTS.some((item) => item.id === id)) return;
    this._liveLayoutId = id;
    try {
      localStorage.setItem(LIVE_LAYOUT_KEY, id);
    } catch {
      // Browser storage can be unavailable; the choice still applies in memory.
    }
  }

  _saveLiveOrder(order) {
    this._liveOrder = [...order];
    try {
      localStorage.setItem(LIVE_ORDER_KEY, JSON.stringify(this._liveOrder));
    } catch {
      // Browser storage can be unavailable; the choice still applies in memory.
    }
  }

  _liveCapacity(layout) {
    if (!layout || !layout.cols) return 16;
    const hero = layout.hero || 1;
    return layout.cols * layout.rows - hero * hero + 1;
  }

  _resolveLiveLayout(id, count) {
    const wanted = LIVE_LAYOUTS.find((item) => item.id === id) || LIVE_LAYOUTS[0];
    if (wanted.cols) {
      if (count > this._liveCapacity(wanted)) return this._resolveLiveLayout("auto", count);
      return { ...wanted, capacity: this._liveCapacity(wanted) };
    }
    const [cap, cols, rows] = AUTO_STEPS.find(([max]) => count <= max) || AUTO_STEPS[AUTO_STEPS.length - 1];
    return { ...wanted, cols, rows, capacity: cap };
  }

  _createLayoutGlyph(layout, count) {
    const resolved = this._resolveLiveLayout(layout.id, count);
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", "18");
    svg.setAttribute("height", "18");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.3");
    svg.setAttribute("stroke-linejoin", "round");
    const addRect = (x, y, width, height, radius = 0.8) => {
      const rect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
      rect.setAttribute("x", String(x));
      rect.setAttribute("y", String(y));
      rect.setAttribute("width", String(Math.max(0.5, width)));
      rect.setAttribute("height", String(Math.max(0.5, height)));
      rect.setAttribute("rx", String(radius));
      svg.appendChild(rect);
    };
    if (!resolved.cols) {
      addRect(3, 6, 18, 12, 1.5);
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", "M8 12h8M12 9.5v5");
      svg.appendChild(path);
      return svg;
    }
    const cols = resolved.cols;
    const rows = resolved.rows;
    const hero = resolved.hero || 0;
    const w = 18 / cols;
    const h = 12 / rows;
    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        if (hero && r < hero && c < hero) continue;
        addRect(3 + c * w, 6 + r * h, w - 1, h - 1, 0.6);
      }
    }
    if (hero) addRect(3, 6, hero * w - 1, hero * h - 1, 0.8);
    return svg;
  }

  _ensureLiveToolbar() {
    const panel = this._panels && this._panels.live;
    if (!panel || !this._headerActions) return;
    const target = this._headerActions;
    if (this._liveToolbar && this._liveToolbar.parentNode !== target) {
      this._liveToolbar = null;
      this._liveToolbarStart = null;
      this._liveToolbarEnd = null;
      this._liveFilters = null;
      this._liveViewButton = null;
      this._liveViewMenu = null;
      this._liveViewGlyph = null;
      this._liveCameraToggle = null;
      this._liveArrangeHint = null;
      this._liveArrangeDone = null;
    }
    if (!this._liveToolbar) {
      this._liveToolbar = this._buildLiveToolbar();
    }
    if (target.lastChild !== this._liveToolbar) {
      target.appendChild(this._liveToolbar);
    }
    this._mergeLiveToolbar(panel);
  }

  _mergeLiveToolbar(panel) {
    if (!panel || !this._liveToolbar) return;
    const internal = panel.querySelector(".vl-live > .vl-live-toolbar:not(.vl-shell-toolbar)");
    if (!internal || !this._liveToolbarStart || !this._liveToolbarEnd) return;
    const internalFilters = internal.querySelector(".vl-live-toolbar-filters");
    if (internalFilters && internalFilters.parentNode !== this._liveToolbarStart) {
      const anchor = this._liveCameraToggle ? this._liveCameraToggle.nextSibling : this._liveToolbarStart.firstChild;
      this._liveToolbarStart.insertBefore(internalFilters, anchor || null);
    }
    const internalPager = internal.querySelector(".vl-live-pager");
    if (internalPager && internalPager.parentNode !== this._liveToolbarEnd) {
      this._liveToolbarEnd.insertBefore(internalPager, this._liveToolbarEnd.firstChild || null);
    }
  }

  _buildLiveToolbar() {
    const toolbar = document.createElement("header");
    toolbar.className = "vl-live-toolbar vl-shell-toolbar";
    toolbar.setAttribute("data-testid", "live-toolbar");
    toolbar.setAttribute("aria-label", "Live controls");

    const start = document.createElement("div");
    start.className = "vl-live-toolbar-start";
    const cameraToggle = document.createElement("button");
    cameraToggle.type = "button";
    cameraToggle.className = "vl-live-tool vl-panel-toggle vl-shell-camera-toggle";
    cameraToggle.setAttribute("data-testid", "live-camera-toggle");
    cameraToggle.setAttribute("aria-label", "Show camera list");
    cameraToggle.setAttribute("aria-pressed", "false");
    cameraToggle.title = "Show camera list";
    const cameraToggleLabel = document.createElement("span");
    cameraToggleLabel.className = "vl-live-tool-label";
    cameraToggleLabel.textContent = "Cameras";
    cameraToggle.append(createIcon("camera", 18), cameraToggleLabel);
    cameraToggle.addEventListener("click", () => {
      if (this._sidebarOpen) this._closeSidebar();
      else this._openSidebar();
    });
    this._liveCameraToggle = cameraToggle;

    const filters = document.createElement("div");
    filters.className = "vl-live-filters";
    filters.setAttribute("role", "group");
    filters.setAttribute("aria-label", "Live filters");

    const viewBtn = document.createElement("button");
    viewBtn.type = "button";
    viewBtn.className = "vl-chip vl-chip-menu vl-view-button";
    viewBtn.setAttribute("data-testid", "live-view-button");
    viewBtn.setAttribute("aria-haspopup", "menu");
    viewBtn.setAttribute("aria-expanded", "false");
    viewBtn.title = "View: views, groups, layout, names";
    const glyph = document.createElement("span");
    glyph.className = "vl-layout-glyph";
    glyph.setAttribute("aria-hidden", "true");
    viewBtn.append(glyph);
    viewBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      this._toggleLiveViewMenu();
    });
    this._liveViewGlyph = glyph;
    this._liveViewButton = viewBtn;
    filters.appendChild(viewBtn);

    const hint = document.createElement("p");
    hint.className = "vl-live-arrange-hint";
    hint.hidden = true;
    hint.textContent = "Move cameras into order";
    this._liveArrangeHint = hint;
    start.appendChild(hint);

    const menu = document.createElement("div");
    menu.className = "vl-live-menu vl-view-menu";
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "View");
    menu.hidden = true;
    menu.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        this._closeLiveViewMenu();
        if (this._liveViewButton) this._liveViewButton.focus();
        return;
      }
      const items = [...menu.querySelectorAll("button:not(:disabled)")].filter(isVisibleNode);
      if (!items.length) return;
      const index = items.indexOf(deepActiveElement());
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
    this._liveViewMenu = menu;
    filters.appendChild(menu);
    start.appendChild(cameraToggle);
    this._liveToolbarStart = start;
    this._liveFilters = filters;

    const end = document.createElement("div");
    end.className = "vl-live-toolbar-end";
    this._liveToolbarEnd = end;
    const doneBtn = document.createElement("button");
    doneBtn.type = "button";
    doneBtn.className = "vl-live-tool vl-arrange-done";
    doneBtn.setAttribute("data-testid", "live-arrange-done");
    doneBtn.textContent = "Done";
    doneBtn.hidden = true;
    doneBtn.addEventListener("click", () => this._setLiveArranging(false));
    const fullscreen = document.createElement("button");
    fullscreen.type = "button";
    fullscreen.className = "vl-live-tool vl-live-wall-fullscreen";
    fullscreen.setAttribute("data-testid", "live-fullscreen");
    fullscreen.setAttribute("aria-label", "Full screen wall");
    fullscreen.title = "Full screen";
    fullscreen.appendChild(createIcon("expand", 18));
    fullscreen.addEventListener("click", () => {
      const target = this._panels && this._panels.live ? this._panels.live.querySelector(".vl-live") : null;
      if (!target) return;
      try {
        if (document.fullscreenElement) document.exitFullscreen();
        else target.requestFullscreen?.();
      } catch {
        // Fullscreen is optional; ignore unsupported environments.
      }
    });
    end.append(filters, doneBtn, fullscreen);
    this._liveArrangeDone = doneBtn;
    toolbar.append(start, end);
    return toolbar;
  }

  _renderLiveViewMenu() {
    const menu = this._liveViewMenu;
    if (!menu) return;
    const cameras = this._state && Array.isArray(this._state.cameras) ? this._state.cameras : [];
    const selected = this.getSelectedCameras();
    const visibleCount = selected === null ? cameras.length : selected.filter((uidd) => cameras.some((camera) => camera.uidd === uidd)).length;
    const count = Math.max(1, visibleCount);
    const chosen = this._resolveLiveLayout(this._liveLayoutId, count);
    menu.replaceChildren();

    const section = (title) => {
      const wrap = document.createElement("div");
      wrap.className = "vl-menu-section";
      wrap.setAttribute("role", "group");
      wrap.setAttribute("aria-label", title);
      const heading = document.createElement("h3");
      heading.setAttribute("aria-hidden", "true");
      heading.textContent = title;
      wrap.appendChild(heading);
      return wrap;
    };

    const layoutSection = section("Layout");
    layoutSection.classList.add("vl-view-layout-section");
    for (const layout of LIVE_LAYOUTS) {
      const resolved = this._resolveLiveLayout(layout.id, count);
      const item = document.createElement("button");
      item.type = "button";
      item.setAttribute("role", "menuitemradio");
      item.setAttribute("aria-checked", layout.id === this._liveLayoutId ? "true" : "false");
      const fit = layout.id === "auto" || this._liveCapacity(layout) >= count;
      item.disabled = !fit;
      item.append(this._createLayoutGlyph(layout, count));
      const label = document.createElement("span");
      label.textContent = layout.label;
      item.appendChild(label);
      if (layout.id === "auto") {
        const small = document.createElement("small");
        small.textContent = `Fits ${resolved.capacity}`;
        item.appendChild(small);
      }
      if (layout.id === this._liveLayoutId) item.appendChild(createIcon("check", 16, "vl-menu-check"));
      item.addEventListener("click", () => {
        this._saveLiveLayout(layout.id);
        this._closeLiveViewMenu();
        this._syncLiveDom();
        this._renderLiveToolbar();
      });
      layoutSection.appendChild(item);
    }

    const viewsSection = section("Views");
    for (const view of this._savedViews) {
      const item = document.createElement("button");
      item.type = "button";
      item.setAttribute("role", "menuitemradio");
      const active = this._looksLikeSavedViewSelection(view);
      item.setAttribute("aria-checked", active ? "true" : "false");
      const label = document.createElement("span");
      label.textContent = view.name;
      item.appendChild(label);
      const small = document.createElement("small");
      small.textContent = String(view.uidds === null ? cameras.length : view.uidds.length);
      item.appendChild(small);
      if (active) item.appendChild(createIcon("check", 16, "vl-menu-check"));
      item.addEventListener("click", () => {
        this._closeLiveViewMenu();
        this._applySavedView(view);
        this._renderLiveToolbar();
      });
      viewsSection.appendChild(item);
    }
    const editViews = document.createElement("button");
    editViews.type = "button";
    editViews.setAttribute("role", "menuitem");
    const editLabel = document.createElement("span");
    editLabel.textContent = "Save or edit views…";
    editViews.appendChild(editLabel);
    editViews.addEventListener("click", () => {
      this._closeLiveViewMenu();
      this._openSidebar();
    });
    viewsSection.appendChild(editViews);
    menu.appendChild(viewsSection);
    menu.appendChild(layoutSection);

    const rule = document.createElement("hr");
    rule.className = "vl-menu-rule";
    menu.appendChild(rule);

    const liveView = this._views?.live;
    if (typeof liveView?.getNamesShown === "function" && typeof liveView?.setNamesShown === "function") {
      const namesShown = liveView.getNamesShown();
      const names = document.createElement("button");
      names.type = "button";
      names.setAttribute("role", "menuitemcheckbox");
      names.setAttribute("aria-checked", String(namesShown));
      names.setAttribute("data-testid", "live-view-camera-names");
      const label = document.createElement("span");
      label.textContent = "Camera names";
      names.appendChild(label);
      if (namesShown) names.appendChild(createIcon("check", 16, "vl-menu-check"));
      names.addEventListener("click", () => {
        this._closeLiveViewMenu();
        liveView.setNamesShown(!namesShown);
      });
      menu.appendChild(names);
    }

    const arrange = document.createElement("button");
    arrange.type = "button";
    arrange.setAttribute("role", "menuitem");
    const arrangeLabel = document.createElement("span");
    arrangeLabel.textContent = this._liveArranging ? "Done arranging" : "Arrange cameras…";
    arrange.appendChild(arrangeLabel);
    arrange.addEventListener("click", () => {
      this._closeLiveViewMenu();
      this._setLiveArranging(!this._liveArranging);
    });
    menu.appendChild(arrange);
    this._liveMenuResolved = chosen;
  }

  _renderLiveToolbar() {
    if (!this._liveToolbar) return;
    const cameras = this._state && Array.isArray(this._state.cameras) ? this._state.cameras : [];
    const selected = this.getSelectedCameras();
    const visibleCount = selected === null ? cameras.length : selected.filter((uidd) => cameras.some((camera) => camera.uidd === uidd)).length;
    const count = Math.max(1, visibleCount);
    if (this._liveViewGlyph) {
      this._liveViewGlyph.replaceChildren(this._createLayoutGlyph({ id: this._liveLayoutId }, count));
    }
    if (this._liveViewButton) {
      this._liveViewButton.setAttribute("aria-expanded", this._liveViewMenuOpen ? "true" : "false");
      const chosenView = this._resolveLiveLayout(this._liveLayoutId, count);
      const layoutLabel = this._liveLayoutId === "auto" ? "Auto" : chosenView.label;
      this._liveViewButton.setAttribute("aria-label", `View: ${layoutLabel}`);
      this._liveViewButton.title = `View: ${layoutLabel}`;
    }
    if (this._liveCameraToggle) {
      const label = this._sidebarOpen ? "Hide camera list" : "Show camera list";
      this._liveCameraToggle.setAttribute("aria-label", label);
      this._liveCameraToggle.title = label;
      this._liveCameraToggle.setAttribute("aria-pressed", this._sidebarOpen ? "true" : "false");
      this._liveCameraToggle.setAttribute("aria-expanded", this._sidebarOpen ? "true" : "false");
      this._liveCameraToggle.classList.toggle("is-label-hidden", Boolean(this._liveArranging));
    }
    if (this._liveArrangeHint) this._liveArrangeHint.hidden = !this._liveArranging;
    if (this._liveArrangeDone) this._liveArrangeDone.hidden = !this._liveArranging;
    if (this._liveViewMenu && this._liveViewMenuOpen) this._renderLiveViewMenu();
  }

  _toggleLiveViewMenu() {
    if (this._liveViewMenuOpen) {
      this._closeLiveViewMenu();
      return;
    }
    this._renderLiveViewMenu();
    if (!this._liveViewMenu) return;
    this._liveViewMenuOpen = true;
    this._liveViewMenu.hidden = false;
    if (this._liveViewButton) this._liveViewButton.setAttribute("aria-expanded", "true");
    document.addEventListener("pointerdown", this._liveBoundDocPointer, true);
    const first = [...this._liveViewMenu.querySelectorAll("button:not(:disabled)")].find(isVisibleNode);
    if (first) {
      try {
        first.focus({ preventScroll: true });
      } catch {
        first.focus?.();
      }
    }
  }

  _closeLiveViewMenu() {
    if (!this._liveViewMenuOpen) return;
    this._liveViewMenuOpen = false;
    if (this._liveViewMenu) this._liveViewMenu.hidden = true;
    if (this._liveViewButton) this._liveViewButton.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", this._liveBoundDocPointer, true);
  }

  _onLiveDocPointer(event) {
    const path = typeof event.composedPath === "function" ? event.composedPath() : [];
    const target = path[0] || event.target;
    if (this._liveToolbar && target && typeof target.closest === "function" && this._liveToolbar.contains(target)) {
      if (target.closest(".vl-view-button") || target.closest(".vl-view-menu")) return;
    }
    this._closeLiveViewMenu();
  }

  _ensureLiveObserver() {
    const panel = this._panels && this._panels.live;
    if (!panel || this._liveObserver || typeof MutationObserver === "undefined") return;
    this._liveObserver = new MutationObserver(() => {
      if (this._liveSyncing) return;
      if (this._liveSyncFrame) return;
      this._liveSyncFrame = requestAnimationFrame(() => {
        this._liveSyncFrame = 0;
        this._syncLiveDom();
      });
    });
    this._liveObserver.observe(panel, { childList: true, subtree: true });
  }

  _liveTiles(grid) {
    if (!grid) return [];
    return [...grid.children].filter(
      (child) => child.nodeType === 1 && child.matches && child.matches('[data-testid="live-tile"]'),
    );
  }

  _applyLiveOrder(grid) {
    if (!grid) return false;
    const tiles = this._liveTiles(grid);
    if (!tiles.length) return false;
    const byUidd = new Map(tiles.map((tile) => [tile.getAttribute("data-uidd"), tile]));
    const existing = tiles.map((tile) => tile.getAttribute("data-uidd")).filter(Boolean);
    const stored = this._liveOrder.filter((uidd) => byUidd.has(uidd));
    const desired = [...stored, ...existing.filter((uidd) => !stored.includes(uidd))];
    const current = existing;
    const same = desired.length === current.length && desired.every((uidd, index) => uidd === current[index]);
    if (same) return false;
    const node = document.createDocumentFragment();
    for (const uidd of desired) {
      const tile = byUidd.get(uidd);
      if (tile) node.appendChild(tile);
    }
    const firstNonTile = [...grid.children].find((child) => !tiles.includes(child));
    grid.insertBefore(node, firstNonTile || null);
    return true;
  }

  _applyLiveLayout(liveEl, grid) {
    if (!liveEl || !grid) return;
    const count = Math.max(1, this._liveTiles(grid).length);
    const requested = this._liveLayoutId;
    const resolved = this._resolveLiveLayout(requested, count);
    const isAuto = this._liveLayoutId === "auto" || resolved.id === "auto";
    const desktop = typeof window !== "undefined" && window.innerWidth >= 700;
    if (isAuto || !desktop) {
      liveEl.dataset.vlLayout = isAuto ? "auto" : this._liveLayoutId;
      if (!desktop) liveEl.dataset.vlLayout = "auto";
      grid.removeAttribute("data-vl-fixed");
      grid.style.removeProperty("--vl-fixed-cols");
      grid.style.removeProperty("--vl-fixed-rows");
      grid.style.removeProperty("--vl-fixed-ratio");
      return;
    }
    liveEl.dataset.vlLayout = requested;
    grid.setAttribute("data-vl-fixed", "true");
    grid.style.setProperty("--vl-fixed-cols", String(resolved.cols));
    grid.style.setProperty("--vl-fixed-rows", String(resolved.rows));
    grid.style.setProperty("--vl-fixed-ratio", String((resolved.cols * 16) / (resolved.rows * 9)));
    grid.style.setProperty("--vl-fixed-gap", resolved.cols >= 3 ? "4px" : "6px");
  }

  _renderLiveArrangeControls(grid) {
    if (!grid) return;
    const tiles = this._liveTiles(grid);
    for (const tile of tiles) {
      let controls = tile.querySelector(":scope > .vl-arrange-controls");
      if (!this._liveArranging) {
        tile.removeAttribute("draggable");
        tile.classList.remove("vl-arranging");
        if (controls) controls.remove();
        continue;
      }
      tile.setAttribute("draggable", "true");
      tile.classList.add("vl-arranging");
      if (!controls) {
        controls = document.createElement("div");
        controls.className = "vl-arrange-controls";
        controls.setAttribute("role", "group");
        const earlier = document.createElement("button");
        earlier.type = "button";
        earlier.className = "vl-arrange-btn";
        earlier.setAttribute("data-action", "earlier");
        earlier.appendChild(createIcon("chevronLeft", 16));
        const later = document.createElement("button");
        later.type = "button";
        later.className = "vl-arrange-btn";
        later.setAttribute("data-action", "later");
        later.appendChild(createIcon("chevronRight", 16));
        controls.append(earlier, later);
        tile.appendChild(controls);
        tile.addEventListener("dragstart", (event) => {
          if (!this._liveArranging) return;
          tile.classList.add("is-dragging");
          try {
            event.dataTransfer?.setData("text/plain", tile.getAttribute("data-uidd") || "");
            if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
          } catch {
            // Drag data can be unavailable in some synthetic environments.
          }
        });
        tile.addEventListener("dragend", () => {
          tile.classList.remove("is-dragging");
          for (const other of this._liveTiles(grid)) other.classList.remove("is-drop-target");
        });
        tile.addEventListener("dragover", (event) => {
          if (!this._liveArranging) return;
          event.preventDefault();
          tile.classList.add("is-drop-target");
        });
        tile.addEventListener("dragleave", () => tile.classList.remove("is-drop-target"));
        tile.addEventListener("drop", (event) => {
          if (!this._liveArranging) return;
          event.preventDefault();
          tile.classList.remove("is-drop-target");
          let from = "";
          try {
            from = event.dataTransfer?.getData("text/plain") || "";
          } catch {
            from = "";
          }
          const to = tile.getAttribute("data-uidd") || "";
          if (from && to && from !== to) this._moveLiveCamera(from, to);
        });
      }
      const uidd = tile.getAttribute("data-uidd") || "";
      const index = tiles.indexOf(tile);
      const name = cameraName((this._state?.cameras || []).find((camera) => camera.uidd === uidd) || { uidd });
      const earlier = controls.querySelector('[data-action="earlier"]');
      const later = controls.querySelector('[data-action="later"]');
      if (earlier) {
        earlier.setAttribute("aria-label", `Move ${name} earlier`);
        earlier.title = `Move ${name} earlier`;
        earlier.disabled = index <= 0;
        earlier.onclick = (event) => {
          event.stopPropagation();
          if (index > 0) this._moveLiveCamera(uidd, tiles[index - 1].getAttribute("data-uidd"));
        };
      }
      if (later) {
        later.setAttribute("aria-label", `Move ${name} later`);
        later.title = `Move ${name} later`;
        later.disabled = index >= tiles.length - 1;
        later.onclick = (event) => {
          event.stopPropagation();
          if (index < tiles.length - 1) this._moveLiveCamera(uidd, tiles[index + 1].getAttribute("data-uidd"));
        };
      }
      controls.dataset.position = String(index + 1);
    }
  }

  _moveLiveCamera(fromUidd, toUidd) {
    const grid = this._panels?.live?.querySelector(".vl-live .vl-grid");
    if (!grid) return;
    const order = this._liveTiles(grid).map((tile) => tile.getAttribute("data-uidd")).filter(Boolean);
    const from = order.indexOf(fromUidd);
    const to = order.indexOf(toUidd);
    if (from < 0 || to < 0 || from === to) return;
    order.splice(to, 0, ...order.splice(from, 1));
    this._saveLiveOrder(order);
    this._syncLiveDom();
  }

  _setLiveArranging(active) {
    this._liveArranging = Boolean(active);
    const liveEl = this._panels?.live?.querySelector(".vl-live");
    if (liveEl) liveEl.dataset.vlArranging = this._liveArranging ? "true" : "false";
    const grid = liveEl?.querySelector(".vl-grid");
    this._renderLiveArrangeControls(grid);
    this._renderLiveToolbar();
  }

  _syncLiveDom() {
    const panel = this._panels && this._panels.live;
    if (!panel) return;
    const liveEl = panel.querySelector(".vl-live");
    if (!liveEl) return;
    if (!this._liveToolbar || this._liveToolbar.parentNode !== this._headerActions) {
      this._ensureLiveToolbar();
    } else {
      this._mergeLiveToolbar(panel);
    }
    const grid = liveEl.querySelector(".vl-grid");
    if (!grid) return;
    const observer = this._liveObserver;
    if (observer) observer.disconnect();
    this._liveSyncing = true;
    try {
      this._applyLiveOrder(grid);
      this._applyLiveLayout(liveEl, grid);
      if (this._liveArranging) {
        liveEl.dataset.vlArranging = "true";
        this._renderLiveArrangeControls(grid);
      } else if (liveEl.dataset.vlArranging === "true") {
        liveEl.dataset.vlArranging = "false";
        this._renderLiveArrangeControls(grid);
      }
    } finally {
      this._liveSyncing = false;
      if (observer) observer.observe(panel, { childList: true, subtree: true });
    }
  }

  _createSidebar() {
    const sidebar = document.createElement("aside");
    sidebar.className = "vl-sidebar";
    sidebar.id = "vl-camera-sidebar";
    sidebar.setAttribute("data-testid", "camera-sidebar");
    sidebar.setAttribute("role", "dialog");
    sidebar.setAttribute("aria-modal", "true");
    sidebar.setAttribute("aria-labelledby", "vl-sidebar-title");
    sidebar.hidden = true;

    const sidebarHead = document.createElement("div");
    sidebarHead.className = "vl-sidebar-head";
    const sidebarTitle = document.createElement("h2");
    sidebarTitle.className = "vl-sidebar-title";
    sidebarTitle.id = "vl-sidebar-title";
    sidebarTitle.textContent = "Cameras";
    const sidebarClose = makeIconButton("vl-icon-btn", "camera-sidebar-close", "Close camera list", "close", 20);
    sidebarClose.addEventListener("click", () => this._closeSidebar());
    sidebarHead.append(sidebarTitle, sidebarClose);
    this._sidebarClose = sidebarClose;

    const searchWrap = document.createElement("div");
    searchWrap.className = "vl-sidebar-search";
    const searchIcon = document.createElement("span");
    searchIcon.className = "vl-sidebar-search-icon";
    searchIcon.setAttribute("aria-hidden", "true");
    searchIcon.appendChild(createIcon("search", 16));
    const searchInput = document.createElement("input");
    searchInput.type = "search";
    searchInput.className = "vl-sidebar-search-input";
    searchInput.setAttribute("data-testid", "camera-search");
    searchInput.setAttribute("aria-label", "Find a camera");
    searchInput.placeholder = "Find a camera";
    searchInput.autocomplete = "off";
    searchInput.spellcheck = false;
    searchInput.value = this._sidebarQuery;
    searchInput.addEventListener("input", () => {
      this._sidebarQuery = searchInput.value;
      this._renderSidebarList();
    });
    searchWrap.append(searchIcon, searchInput);
    this._sidebarSearchInput = searchInput;

    const filters = document.createElement("div");
    filters.className = "vl-sidebar-filters";
    filters.setAttribute("role", "group");
    filters.setAttribute("aria-label", "Status");
    this._sidebarFilters = filters;
    const siteWrap = document.createElement("div");
    siteWrap.className = "vl-sidebar-site";
    siteWrap.hidden = true;
    const siteSelect = document.createElement("select");
    siteSelect.setAttribute("aria-label", "Filter by site");
    siteSelect.setAttribute("data-testid", "camera-site-filter");
    siteSelect.addEventListener("change", () => {
      this._sidebarSiteFilter = siteSelect.value;
      this._renderSidebarList();
    });
    siteWrap.append(siteSelect);
    this._sidebarSiteWrap = siteWrap;
    this._sidebarSiteSelect = siteSelect;

    const views = document.createElement("section");
    views.className = "vl-sidebar-views";
    views.setAttribute("aria-label", "Views");
    views.setAttribute("data-testid", "saved-views");
    const viewsHead = document.createElement("div");
    viewsHead.className = "vl-sidebar-views-head";
    const viewsTitle = document.createElement("h3");
    viewsTitle.textContent = "Views";
    const viewsNote = document.createElement("span");
    viewsNote.textContent = "Saved in this browser";
    viewsHead.append(viewsTitle, viewsNote);
    const viewsList = document.createElement("div");
    viewsList.className = "vl-saved-views-list";
    viewsList.setAttribute("data-testid", "saved-views-list");
    const viewForm = document.createElement("form");
    viewForm.className = "vl-saved-view-form";
    viewForm.setAttribute("data-testid", "saved-view-form");
    const viewInput = document.createElement("input");
    viewInput.type = "text";
    viewInput.className = "vl-saved-view-input";
    viewInput.setAttribute("data-testid", "saved-view-name");
    viewInput.setAttribute("aria-label", "View name");
    viewInput.placeholder = "Save current view";
    viewInput.maxLength = 40;
    viewInput.autocomplete = "off";
    const viewSave = document.createElement("button");
    viewSave.type = "submit";
    viewSave.className = "vl-btn vl-btn-small";
    viewSave.setAttribute("data-testid", "saved-view-save");
    viewSave.textContent = "Save";
    viewForm.append(viewInput, viewSave);
    viewForm.addEventListener("submit", (event) => {
      event.preventDefault();
      this._saveCurrentView(viewInput.value);
    });
    views.append(viewsHead, viewsList, viewForm);
    this._savedViewsSection = views;
    this._savedViewsList = viewsList;
    this._savedViewInput = viewInput;

    const chips = document.createElement("div");
    chips.className = "vl-sidebar-chips";
    chips.setAttribute("data-testid", "camera-selection-chips");
    chips.setAttribute("role", "group");
    chips.setAttribute("aria-label", "Selected cameras");
    chips.hidden = true;
    this._sidebarChips = chips;

    const list = document.createElement("div");
    list.className = "vl-sidebar-list";
    list.setAttribute("data-testid", "camera-sidebar-list");
    list.setAttribute("role", "group");
    list.setAttribute("aria-label", "Camera selection");
    this._sidebarList = list;
    sidebar.append(sidebarHead, searchWrap, siteWrap, filters, views, chips, list);
    return sidebar;
  }

  /* Appearance studio ----------------------------------------------------- */

  _createAppearanceDialog() {
    const dialog = document.createElement("section");
    dialog.className = "vl-appearance-dialog";
    dialog.id = "vl-appearance-dialog";
    dialog.setAttribute("data-testid", "appearance-dialog");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "vl-appearance-title");
    dialog.hidden = true;
    dialog.addEventListener("pointerdown", (event) => {
      const target = event.target;
      if (target && typeof target.closest === "function") {
        if (target.closest(".vl-theme-menu") || target.closest(".vl-theme-actions-btn")) return;
      }
      this._closeThemeMenus();
    });

    const head = document.createElement("div");
    head.className = "vl-appearance-head";
    const heading = document.createElement("div");
    heading.className = "vl-appearance-heading";
    const title = document.createElement("h2");
    title.className = "vl-appearance-title";
    title.id = "vl-appearance-title";
    title.textContent = "Appearance";
    const subtitle = document.createElement("p");
    subtitle.className = "vl-appearance-subtitle";
    subtitle.textContent = "Colours and light or dark mode for this browser.";
    this._appearanceSubtitle = subtitle;
    heading.append(title, subtitle);
    const close = makeIconButton(
      "vl-icon-btn vl-appearance-close",
      "appearance-close",
      "Close appearance settings",
      "close",
      20,
    );
    close.addEventListener("click", () => this._closeAppearance());
    head.append(heading, close);
    this._appearanceClose = close;

    const body = document.createElement("div");
    body.className = "vl-appearance-body";

    // Colour scheme ---------------------------------------------------------
    const schemeSection = document.createElement("section");
    schemeSection.className = "vl-section vl-appearance-section";
    schemeSection.setAttribute("aria-labelledby", "vl-appearance-scheme-label");
    const schemeLabel = document.createElement("h3");
    schemeLabel.className = "vl-section-title vl-appearance-label";
    schemeLabel.id = "vl-appearance-scheme-label";
    schemeLabel.textContent = "Color scheme";
    const schemeGroup = document.createElement("div");
    schemeGroup.className = "vl-schemes";
    schemeGroup.setAttribute("role", "radiogroup");
    schemeGroup.setAttribute("aria-label", "Color scheme");
    for (const option of APPEARANCE_SCHEME_OPTIONS) {
      const label = document.createElement("label");
      label.className = "vl-mode";
      const input = document.createElement("input");
      input.type = "radio";
      input.name = "vl-appearance-scheme";
      input.value = option.id;
      input.setAttribute("data-testid", `appearance-scheme-${option.id}`);
      input.addEventListener("change", () => {
        if (input.checked) this._setAppearance({ scheme: option.id });
      });
      const iconWrap = document.createElement("span");
      iconWrap.className = "vl-mode-icon";
      iconWrap.setAttribute("aria-hidden", "true");
      iconWrap.appendChild(createIcon(option.icon, 17));
      const text = document.createElement("span");
      text.textContent = option.label;
      label.append(input, iconWrap, text);
      schemeGroup.appendChild(label);
      this._appearanceInputs.set(option.id, input);
    }
    schemeSection.append(schemeLabel, schemeGroup);
    this._appearanceSchemeSection = schemeSection;

    const haNote = document.createElement("p");
    haNote.className = "vl-appearance-ha-note";
    haNote.setAttribute("data-testid", "appearance-ha-note");
    haNote.textContent =
      "Home Assistant controls the colours and light or dark mode for this theme.";
    this._appearanceHaNote = haNote;

    // Themes ----------------------------------------------------------------
    const themeSection = document.createElement("section");
    themeSection.className = "vl-section vl-appearance-section";
    themeSection.setAttribute("aria-labelledby", "vl-appearance-theme-label");
    const themeLabel = document.createElement("h3");
    themeLabel.className = "vl-section-title vl-appearance-label";
    themeLabel.id = "vl-appearance-theme-label";
    themeLabel.textContent = "Themes";
    const themesMain = document.createElement("div");
    themesMain.className = "vl-themes";
    themesMain.setAttribute("role", "group");
    themesMain.setAttribute("aria-labelledby", "vl-appearance-theme-label");
    const themesMore = document.createElement("div");
    themesMore.className = "vl-themes";
    themesMore.setAttribute("role", "group");
    themesMore.setAttribute("aria-label", "More themes");

    const advanced = document.createElement("details");
    advanced.className = "vl-advanced";
    const summary = document.createElement("summary");
    const summaryIcon = document.createElement("span");
    summaryIcon.className = "vl-advanced-caret";
    summaryIcon.setAttribute("aria-hidden", "true");
    summaryIcon.appendChild(createIcon("chevronRight", 16));
    const summaryText = document.createElement("span");
    summaryText.textContent = "More themes & custom";
    summary.append(summaryIcon, summaryText);
    const advancedBody = document.createElement("div");
    advancedBody.className = "vl-advanced-body";
    const headActions = document.createElement("div");
    headActions.className = "vl-head-actions";
    const createBtn = document.createElement("button");
    createBtn.type = "button";
    createBtn.className = "vl-btn";
    createBtn.setAttribute("data-testid", "appearance-create-theme");
    createBtn.append(createIcon("plus", 16), this._textNode("Create theme"));
    createBtn.addEventListener("click", () => this._openThemeEditorNew());
    const importBtn = document.createElement("button");
    importBtn.type = "button";
    importBtn.className = "vl-btn";
    importBtn.append(createIcon("import", 16), this._textNode("Import theme"));
    const fileInput = document.createElement("input");
    fileInput.type = "file";
    fileInput.accept = "application/json,.json";
    fileInput.hidden = true;
    fileInput.setAttribute("aria-label", "Import theme");
    fileInput.addEventListener("change", (event) => this._importThemeFile(event));
    importBtn.addEventListener("click", () => fileInput.click());
    headActions.append(createBtn, importBtn, fileInput);
    const importError = document.createElement("p");
    importError.className = "vl-error-note";
    importError.setAttribute("role", "alert");
    importError.hidden = true;
    this._themeImportError = importError;
    advancedBody.append(headActions, importError, themesMore);
    advanced.append(summary, advancedBody);
    themeSection.append(themeLabel, themesMain, advanced);
    this._themesMain = themesMain;
    this._themesMore = themesMore;
    this._advancedThemes = advanced;

    const editorHost = document.createElement("div");
    editorHost.className = "vl-theme-editor-host";
    editorHost.hidden = true;
    this._themeEditorHost = editorHost;

    // Interface -------------------------------------------------------------
    const interfaceSection = document.createElement("section");
    interfaceSection.className = "vl-section vl-appearance-section";
    interfaceSection.setAttribute("aria-labelledby", "vl-appearance-interface-label");
    const interfaceLabel = document.createElement("h3");
    interfaceLabel.className = "vl-section-title vl-appearance-label";
    interfaceLabel.id = "vl-appearance-interface-label";
    interfaceLabel.textContent = "Interface";
    const cards = document.createElement("div");
    cards.className = "vl-card vl-appearance-card";

    cards.append(
      this._createSliderRow({
        key: "contrast",
        title: "Contrast",
        description: "Text, colours and borders.",
        range: CONTRAST_RANGE,
        value: 1,
        step: 5,
        onChange: (value) => this._setAppearance({ contrast: value }),
        onReset: () => this._setAppearance({ contrast: 1 }),
      }),
      this._createSliderRow({
        key: "glass",
        title: "Glass opacity",
        description: "Higher is more solid.",
        range: GLASS_RANGE,
        value: 0.9,
        step: 5,
        onChange: (value) => this._setAppearance({ glass: value }),
        onReset: () => this._setAppearance({ glass: 0.9 }),
      }),
      this._createSelectRow({
        key: "font",
        title: "Font",
        label: "Font",
        options: FONT_CHOICES_EXPORT.map((id) => ({ value: id, label: FONT_LABELS[id] || id })),
        onChange: (value) => this._setAppearance({ font: value }),
      }),
      this._createSelectRow({
        key: "iconSet",
        title: "Icons",
        label: "Icon set",
        options: ICON_SET_CHOICES_EXPORT.map((id) => ({ value: id, label: ICON_SET_LABELS[id] || id })),
        onChange: (value) => this._setAppearance({ iconSet: value }),
      }),
    );
    interfaceSection.append(interfaceLabel, cards);

    const footnote = document.createElement("p");
    footnote.className = "vl-appearance-footnote";
    footnote.textContent = "Appearance is saved in this browser only.";

    body.append(schemeSection, haNote, themeSection, editorHost, interfaceSection, footnote);
    dialog.append(head, body);

    this._buildThemeRows();
    return dialog;
  }

  _textNode(text) {
    const span = document.createElement("span");
    span.textContent = text;
    return span;
  }

  _createSliderRow({ key, title, description, range, value, step, onChange, onReset }) {
    const id = `vl-appearance-${key}`;
    const row = document.createElement("div");
    row.className = "vl-row vl-slider";
    const copy = document.createElement("span");
    copy.className = "vl-row-copy";
    const strong = document.createElement("strong");
    const label = document.createElement("label");
    label.htmlFor = id;
    label.textContent = title;
    strong.appendChild(label);
    const resetBtn = document.createElement("button");
    resetBtn.type = "button";
    resetBtn.className = "vl-reset";
    resetBtn.setAttribute("aria-label", `Reset ${title.toLowerCase()}`);
    resetBtn.title = `Reset ${title.toLowerCase()}`;
    resetBtn.appendChild(createIcon("reset", 14));
    resetBtn.hidden = true;
    resetBtn.addEventListener("click", onReset);
    strong.appendChild(resetBtn);
    const small = document.createElement("small");
    small.textContent = description;
    copy.append(strong, small);

    const control = document.createElement("span");
    control.className = "vl-row-control";
    const output = document.createElement("output");
    output.className = "vl-slider-value";
    output.htmlFor = id;
    const input = document.createElement("input");
    input.type = "range";
    input.id = id;
    input.min = String(range[0] * 100);
    input.max = String(range[1] * 100);
    input.step = String(step);
    input.value = String(Math.round(value * 100));
    input.addEventListener("input", () => {
      const next = Number(input.value) / 100;
      this._updateSliderVisual(key, next, range, output, resetBtn);
      onChange(next);
    });
    control.append(output, input);
    row.append(copy, control);
    this._appearanceControls[key] = { input, output, resetBtn, range, defaultValue: value, kind: "slider" };
    this._updateSliderVisual(key, value, range, output, resetBtn);
    return row;
  }

  _updateSliderVisual(key, value, range, output, resetBtn) {
    const percent = Math.round(value * 100);
    output.textContent = `${percent}%`;
    const control = this._appearanceControls[key];
    if (control && control.input) {
      const fill = ((value - range[0]) / (range[1] - range[0])) * 100;
      control.input.style.setProperty("--fill", `${fill}%`);
      if (document.activeElement !== control.input) control.input.value = String(percent);
    }
    if (resetBtn) resetBtn.hidden = Math.abs(value - (control ? control.defaultValue : value)) < 0.001;
  }

  _createSelectRow({ key, title, label, options, onChange }) {
    const row = document.createElement("div");
    row.className = "vl-row";
    const copy = document.createElement("span");
    copy.className = "vl-row-copy";
    const strong = document.createElement("strong");
    strong.textContent = title;
    copy.appendChild(strong);
    const control = document.createElement("span");
    control.className = "vl-row-control";
    const select = document.createElement("select");
    select.className = "vl-select";
    select.setAttribute("aria-label", label);
    for (const option of options) {
      const el = document.createElement("option");
      el.value = option.value;
      el.textContent = option.label;
      select.appendChild(el);
    }
    select.addEventListener("change", () => onChange(select.value));
    control.appendChild(select);
    row.append(copy, control);
    this._appearanceControls[key] = { select, kind: "select" };
    return row;
  }

  _buildThemeRows() {
    for (const container of [this._themesMain, this._themesMore]) {
      if (container) container.replaceChildren();
    }
    this._appearanceRows = new Map();
    this._appearancePicks = new Map();
    this._appearanceSwatches = new Map();
    this._appearanceRowsOrder = [];
    const themes = themesOf(this._appearance);
    for (const item of themes) {
      const row = document.createElement("div");
      row.className = "vl-theme";
      row.dataset.themeId = item.id;
      row.dataset.builtIn = item.ha || item.builtIn ? "true" : "false";
      if (item.ha) row.classList.add("vl-theme--ha");

      const pick = document.createElement("button");
      pick.type = "button";
      pick.className = "vl-theme-pick";
      pick.setAttribute("data-testid", `appearance-theme-${item.id}`);
      pick.setAttribute("aria-pressed", "false");
      pick.title = `Use ${item.name}`;
      const name = document.createElement("span");
      name.className = "vl-theme-name";
      name.textContent = item.name;
      const selected = document.createElement("span");
      selected.className = "vl-theme-selected";
      selected.hidden = true;
      selected.append(createIcon("check", 12), this._textNode("Selected"));
      pick.append(name, selected);
      if (item.ha) {
        const note = document.createElement("span");
        note.className = "vl-theme-note";
        note.textContent = "Follows Home Assistant";
        pick.appendChild(note);
      }
      pick.addEventListener("click", () => {
        if (item.ha) this._setAppearance({ theme: "home-assistant", scheme: "system" });
        else this._setAppearance({ theme: item.id });
      });
      row.appendChild(pick);
      this._appearancePicks.set(item.id, pick);

      if (item.ha) {
        const swatch = this._createHaSwatch("home-assistant-auto", "Use Home Assistant theme");
        swatch.addEventListener("click", () =>
          this._setAppearance({ theme: "home-assistant", scheme: "system" }),
        );
        row.appendChild(swatch);
      } else {
        for (const mode of ["light", "dark"]) {
          const swatch = this._createThemeSwatch(item, mode);
          row.appendChild(swatch);
        }
      }

      if (!item.ha) {
        const moreWrap = document.createElement("div");
        moreWrap.className = "vl-theme-actions";
        const moreBtn = document.createElement("button");
        moreBtn.type = "button";
        moreBtn.className = "vl-theme-actions-btn";
        moreBtn.setAttribute("aria-label", `Options for ${item.name}`);
        moreBtn.setAttribute("aria-haspopup", "menu");
        moreBtn.setAttribute("aria-expanded", "false");
        moreBtn.title = `Options for ${item.name}`;
        moreBtn.appendChild(createIcon("more", 18));
        const menu = document.createElement("div");
        menu.className = "vl-theme-menu";
        menu.setAttribute("role", "menu");
        menu.setAttribute("aria-label", `${item.name} options`);
        menu.hidden = true;
        const menuAction = (icon, label, run) => {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.setAttribute("role", "menuitem");
          btn.append(createIcon(icon, 16), this._textNode(label));
          btn.addEventListener("click", () => {
            this._closeThemeMenus();
            run();
          });
          return btn;
        };
        menu.appendChild(menuAction("copy", "Duplicate", () => this._duplicateTheme(item)));
        if (!item.builtIn) {
          menu.appendChild(menuAction("edit", "Edit", () => this._editTheme(item)));
          menu.appendChild(menuAction("export", "Export", () => this._downloadTheme(item)));
          menu.appendChild(menuAction("trash", "Delete", () => this._deleteTheme(item)));
        }
        moreBtn.addEventListener("click", (event) => {
          event.stopPropagation();
          const wasOpen = !menu.hidden;
          this._closeThemeMenus();
          if (wasOpen) return;
          menu.hidden = false;
          moreBtn.setAttribute("aria-expanded", "true");
          this._openThemeMenu = { menu, button: moreBtn };
        });
        moreWrap.append(moreBtn, menu);
        row.appendChild(moreWrap);
      } else {
        const spacer = document.createElement("span");
        spacer.className = "vl-theme-actions-spacer";
        row.appendChild(spacer);
      }

      this._appearanceRows.set(item.id, row);
      this._appearanceRowsOrder.push(item.id);
    }
  }

  _createSwatchSample(variant) {
    const sample = document.createElement("span");
    sample.className = "vl-swatch-sample";
    sample.setAttribute("aria-hidden", "true");
    if (variant) {
      sample.style.setProperty("--p-canvas", variant.canvas);
      sample.style.setProperty("--p-sidebar", variant.sidebar);
      sample.style.setProperty("--p-surface", variant.surface);
      sample.style.setProperty("--p-text", variant.text);
      sample.style.setProperty("--p-border", variant.border);
      sample.style.setProperty("--p-accent", variant.accent);
    }
    const rail = document.createElement("span");
    rail.className = "vl-swatch-rail";
    const railAccent = document.createElement("i");
    const railLine = document.createElement("i");
    rail.append(railAccent, railLine);
    const body = document.createElement("span");
    body.className = "vl-swatch-body";
    const card = document.createElement("b");
    card.textContent = "Aa";
    const line = document.createElement("i");
    body.append(card, line);
    sample.append(rail, body);
    return sample;
  }

  _createHaSwatch(testId, label) {
    const swatch = document.createElement("button");
    swatch.type = "button";
    swatch.className = "vl-theme-swatch vl-theme-swatch--ha";
    swatch.setAttribute("data-testid", testId);
    swatch.setAttribute("aria-label", label);
    swatch.setAttribute("aria-pressed", "false");
    swatch.title = label;
    swatch.appendChild(this._createSwatchSample(null));
    const mode = document.createElement("span");
    mode.className = "vl-swatch-mode";
    mode.setAttribute("aria-hidden", "true");
    mode.appendChild(createIcon("system", 12));
    swatch.appendChild(mode);
    this._appearanceSwatches.set("home-assistant-auto", swatch);
    return swatch;
  }

  _createThemeSwatch(item, mode) {
    const variant = item[mode];
    const label = `${item.name} ${mode}`;
    const swatch = document.createElement("button");
    swatch.type = "button";
    swatch.className = "vl-theme-swatch";
    swatch.setAttribute("data-testid", `appearance-theme-${item.id}-${mode}`);
    swatch.setAttribute("aria-label", label);
    swatch.setAttribute("aria-pressed", "false");
    swatch.title = label;
    swatch.appendChild(this._createSwatchSample(variant));
    const modeGlyph = document.createElement("span");
    modeGlyph.className = "vl-swatch-mode";
    modeGlyph.setAttribute("aria-hidden", "true");
    modeGlyph.appendChild(createIcon(mode === "dark" ? "moon" : "sun", 12));
    swatch.appendChild(modeGlyph);
    swatch.addEventListener("click", () => {
      this._setAppearance({ theme: item.id, scheme: mode });
    });
    this._appearanceSwatches.set(`${item.id}-${mode}`, swatch);
    return swatch;
  }

  _closeThemeMenus() {
    if (!this._openThemeMenu) return;
    const { menu, button } = this._openThemeMenu;
    this._openThemeMenu = null;
    if (menu) menu.hidden = true;
    if (button) button.setAttribute("aria-expanded", "false");
  }

  _layoutThemeRows(resolved) {
    const customs = this._appearance.customs || [];
    const customIds = new Set(customs.map((item) => item.id));
    let moreCount = 0;
    this._appearanceRowsOrder.forEach((id, index) => {
      const row = this._appearanceRows.get(id);
      if (!row) return;
      const item = id === "home-assistant"
        ? { id, ha: true, builtIn: true }
        : [...APPEARANCE_THEMES, ...customs].find((entry) => entry.id === id);
      const builtIn = item ? Boolean(item.builtIn || item.ha) : !customIds.has(id);
      const inMain = index < SHOWN_THEME_COUNT || !builtIn || id === resolved.id;
      const target = inMain ? this._themesMain : this._themesMore;
      if (target && row.parentElement !== target) target.appendChild(row);
      if (!inMain) moreCount += 1;
    });
    if (this._advancedThemes) this._advancedThemes.hidden = moreCount === 0 ? true : false;
  }

  _applyThemeRowState(resolved) {
    for (const [id, row] of this._appearanceRows.entries()) {
      const pick = this._appearancePicks.get(id);
      const selected = id === resolved.id;
      row.dataset.picked = selected ? "true" : "false";
      if (pick) {
        pick.setAttribute("aria-pressed", selected ? "true" : "false");
        const mark = pick.querySelector(".vl-theme-selected");
        if (mark) mark.hidden = !selected;
      }
    }
    for (const [key, swatch] of this._appearanceSwatches.entries()) {
      if (key === "home-assistant-auto") {
        swatch.setAttribute("aria-pressed", resolved.ha ? "true" : "false");
        continue;
      }
      const separator = key.lastIndexOf("-");
      const themeId = key.slice(0, separator);
      const mode = key.slice(separator + 1);
      const pressed = !resolved.ha && resolved.id === themeId && resolved.mode === mode;
      swatch.setAttribute("aria-pressed", pressed ? "true" : "false");
    }
  }

  /* Theme actions / editor ------------------------------------------------ */

  _duplicateTheme(theme) {
    const taken = new Set(themesOf(this._appearance).map((item) => item.id));
    const name = `${theme.name} copy`.slice(0, 40);
    try {
      const copy = validateTheme(exportTheme(theme));
      copy.id = customId(name, taken);
      copy.name = name;
      copy.builtIn = false;
      const customs = [...(this._appearance.customs || []), copy];
      this._setAppearance({ customs, theme: copy.id });
      this._rebuildThemeRows();
      this._openThemeEditor(copy, false);
    } catch (error) {
      this._showToast(error && error.message ? error.message : "Could not duplicate theme.", "error");
    }
  }

  _editTheme(theme) {
    this._openThemeEditor(theme, false);
  }

  _downloadTheme(theme) {
    try {
      const url = URL.createObjectURL(new Blob([JSON.stringify(exportTheme(theme), null, 2)], { type: "application/json" }));
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `${theme.id}.json`;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      this._showToast("Could not export this theme.", "error");
    }
  }

  _deleteTheme(theme) {
    if (!theme || theme.builtIn) return;
    const customs = (this._appearance.customs || []).filter((item) => item.id !== theme.id);
    const next = { customs, theme: this._appearance.theme === theme.id ? "home-assistant" : this._appearance.theme };
    this._themeEditor = null;
    this._renderThemeEditor();
    this._setAppearance(next);
    this._rebuildThemeRows();
    this._showToast(`Deleted ${theme.name}`, "info");
  }

  _openThemeEditorNew() {
    try {
      const current = selectedTheme(this._appearance);
      if (!current || current.ha) {
        this._showToast("Choose a built-in theme before creating a new one.", "info");
        return;
      }
      const taken = new Set(themesOf(this._appearance).map((item) => item.id));
      const name = "My theme";
      const base = validateTheme(exportTheme(current));
      const theme = { ...base, name, id: customId(name, taken), builtIn: false };
      this._openThemeEditor(theme, true);
    } catch (error) {
      this._showToast(error && error.message ? error.message : "Could not create a theme.", "error");
    }
  }

  _openThemeEditor(theme, isNew) {
    const resolved = resolveAppearance(this._appearance, this._prefersDark());
    const shown = resolved.ha ? "light" : resolved.mode;
    this._themeEditor = {
      id: theme.id,
      name: theme.name,
      editing: shown,
      light: Object.fromEntries(SEED_KEYS.map((key) => [key, theme.light[key]])),
      dark: Object.fromEntries(SEED_KEYS.map((key) => [key, theme.dark[key]])),
      base: theme,
      isNew,
      error: "",
    };
    this._renderThemeEditor();
  }

  _renderThemeEditor() {
    const host = this._themeEditorHost;
    if (!host) return;
    const editor = this._themeEditor;
    host.replaceChildren();
    if (!editor) {
      host.hidden = true;
      return;
    }
    host.hidden = false;
    const section = document.createElement("section");
    section.className = "vl-section vl-theme-editor";
    section.setAttribute("aria-label", "Theme editor");
    const error = document.createElement("p");
    error.className = "vl-error-note";
    error.setAttribute("role", "alert");
    error.hidden = !editor.error;
    error.textContent = editor.error || "";
    const card = document.createElement("div");
    card.className = "vl-card";
    const nameRow = document.createElement("label");
    nameRow.className = "vl-row";
    const nameCopy = document.createElement("span");
    nameCopy.className = "vl-row-copy";
    const nameStrong = document.createElement("strong");
    nameStrong.textContent = "Theme name";
    nameCopy.appendChild(nameStrong);
    const nameControl = document.createElement("span");
    nameControl.className = "vl-row-control";
    const nameInput = document.createElement("input");
    nameInput.className = "vl-input";
    nameInput.maxLength = 40;
    nameInput.value = editor.name;
    nameInput.addEventListener("input", () => {
      editor.name = nameInput.value;
    });
    nameControl.appendChild(nameInput);
    nameRow.append(nameCopy, nameControl);

    const variantRow = document.createElement("div");
    variantRow.className = "vl-row";
    const variantCopy = document.createElement("span");
    variantCopy.className = "vl-row-copy";
    const variantStrong = document.createElement("strong");
    variantStrong.textContent = "Variant";
    const variantSmall = document.createElement("small");
    variantSmall.textContent = "Each theme has a light and a dark version.";
    variantCopy.append(variantStrong, variantSmall);
    const variantControl = document.createElement("span");
    variantControl.className = "vl-row-control vl-segment";
    variantControl.setAttribute("role", "radiogroup");
    variantControl.setAttribute("aria-label", "Variant to edit");
    const variantButtons = [];
    for (const mode of ["light", "dark"]) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.setAttribute("role", "radio");
      btn.textContent = mode === "light" ? "Light" : "Dark";
      btn.addEventListener("click", () => {
        editor.editing = mode;
        for (const item of variantButtons) item.setAttribute("aria-checked", item === btn ? "true" : "false");
        renderSeeds();
      });
      variantButtons.push(btn);
      variantControl.appendChild(btn);
    }
    variantRow.append(variantCopy, variantControl);

    const seeds = document.createElement("div");
    seeds.className = "vl-seeds";
    const renderSeeds = () => {
      for (const btn of variantButtons) {
        const mode = btn.textContent === "Light" ? "light" : "dark";
        btn.setAttribute("aria-checked", editor.editing === mode ? "true" : "false");
      }
      for (const input of seeds.querySelectorAll('input[type="color"]')) {
        const key = input.getAttribute("data-seed");
        input.value = colourHex(editor[editor.editing][key]);
      }
    };
    for (const key of SEED_KEYS) {
      const label = document.createElement("label");
      label.className = "vl-seed";
      const input = document.createElement("input");
      input.type = "color";
      input.setAttribute("data-seed", key);
      input.setAttribute("aria-label", `${SEED_LABELS[key]} colour`);
      input.value = colourHex(editor[editor.editing][key]);
      input.addEventListener("input", () => {
        editor[editor.editing][key] = input.value;
      });
      const span = document.createElement("span");
      span.textContent = SEED_LABELS[key];
      label.append(input, span);
      seeds.appendChild(label);
    }
    renderSeeds();

    const foot = document.createElement("div");
    foot.className = "vl-editor-foot";
    const footNote = document.createElement("small");
    footNote.textContent = "Hover, selection and border shades follow these colours. Text is checked for readable contrast.";
    const footActions = document.createElement("span");
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "vl-btn";
    cancel.textContent = "Cancel";
    cancel.addEventListener("click", () => {
      this._themeEditor = null;
      this._renderThemeEditor();
    });
    const save = document.createElement("button");
    save.type = "button";
    save.className = "vl-btn vl-btn-primary";
    save.textContent = "Save theme";
    save.addEventListener("click", () => this._saveThemeEditor());
    footActions.append(cancel, save);
    foot.append(footNote, footActions);

    card.append(nameRow, variantRow, seeds, foot);
    section.append(error, card);
    host.appendChild(section);
  }

  _saveThemeEditor() {
    const editor = this._themeEditor;
    if (!editor) return;
    try {
      const variantFor = (mode) => {
        const changed = SEED_KEYS.some((key) => editor[mode][key] !== editor.base[mode][key]);
        return changed ? { ...editor[mode] } : editor.base[mode];
      };
      const validated = validateTheme({
        version: 1,
        id: editor.id,
        name: editor.name,
        light: variantFor("light"),
        dark: variantFor("dark"),
      });
      const theme = { ...validated, id: editor.id, builtIn: false };
      const customs = editor.isNew
        ? [...(this._appearance.customs || []), theme]
        : (this._appearance.customs || []).map((item) => (item.id === theme.id ? theme : item));
      this._themeEditor = null;
      this._renderThemeEditor();
      this._setAppearance({ customs, theme: theme.id });
      this._rebuildThemeRows();
    } catch (error) {
      if (this._themeEditor) {
        this._themeEditor.error = error && error.message ? error.message : "Invalid theme.";
        this._renderThemeEditor();
      }
    }
  }

  async _importThemeFile(event) {
    const input = event.target;
    const file = input.files && input.files[0];
    input.value = "";
    if (!file) return;
    if (this._themeImportError) this._themeImportError.hidden = true;
    try {
      if (file.size > 16000) throw Error("Theme files must be smaller than 16 KB.");
      const parsed = validateTheme(JSON.parse(await file.text()));
      const taken = new Set(themesOf(this._appearance).map((item) => item.id));
      const theme = { ...parsed, id: customId(parsed.name, taken), builtIn: false };
      const customs = [...(this._appearance.customs || []), theme].slice(-20);
      this._rebuildThemeRows();
      this._setAppearance({ customs, theme: theme.id });
    } catch (error) {
      const message =
        error instanceof SyntaxError
          ? "That file is not valid JSON."
          : (error && error.message) || "Invalid theme file.";
      if (this._themeImportError) {
        this._themeImportError.textContent = message;
        this._themeImportError.hidden = false;
      }
    }
  }

  _rebuildThemeRows() {
    this._closeThemeMenus();
    this._buildThemeRows();
    this._syncAppearanceDialog();
  }

  _prefersDark() {
    try {
      return Boolean(
        typeof window !== "undefined" &&
          typeof window.matchMedia === "function" &&
          window.matchMedia("(prefers-color-scheme: dark)").matches,
      );
    } catch {
      return true;
    }
  }

  _attachAppearanceMedia() {
    if (this._appearanceMedia || typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    try {
      const query = window.matchMedia("(prefers-color-scheme: dark)");
      this._appearanceMedia = query;
      if (typeof query.addEventListener === "function") {
        query.addEventListener("change", this._boundAppearanceMedia);
      } else if (typeof query.addListener === "function") {
        query.addListener(this._boundAppearanceMedia);
      }
    } catch {
      this._appearanceMedia = null;
    }
  }

  _detachAppearanceMedia() {
    const query = this._appearanceMedia;
    if (!query) return;
    this._appearanceMedia = null;
    try {
      if (typeof query.removeEventListener === "function") {
        query.removeEventListener("change", this._boundAppearanceMedia);
      } else if (typeof query.removeListener === "function") {
        query.removeListener(this._boundAppearanceMedia);
      }
    } catch {
      // Ignore listener cleanup failures.
    }
  }

  _applyAppearance() {
    if (!this._app) return;
    const resolved = applyAppearance(this._app, this._appearance, this._prefersDark());
    refreshIcons(this._app);
    if (this._appearanceBtn) {
      const title = `Appearance: ${resolved.name}`;
      this._appearanceBtn.title = title;
      this._appearanceBtn.setAttribute("aria-label", "Appearance");
      this._appearanceBtn.setAttribute("aria-expanded", this._appearanceOpen ? "true" : "false");
    }
    this._syncAppearanceDialog();
  }

  _setAppearance(patch) {
    this._appearance = saveAppearance({ ...this._appearance, ...patch });
    this._applyAppearance();
  }

  _syncAppearanceDialog() {
    if (!this._appearanceDialog || !this._appearanceDialog.firstChild) return;
    const resolved = resolveAppearance(this._appearance, this._prefersDark());
    if (!this._appearanceRows.size) this._buildThemeRows();
    for (const option of APPEARANCE_SCHEME_OPTIONS) {
      const input = this._appearanceInputs.get(option.id);
      if (input) input.checked = resolved.scheme === option.id;
    }
    if (this._appearanceSchemeSection) {
      this._appearanceSchemeSection.hidden = Boolean(resolved.ha);
    }
    if (this._appearanceHaNote) {
      this._appearanceHaNote.hidden = !resolved.ha;
    }
    this._layoutThemeRows(resolved);
    this._applyThemeRowState(resolved);
    if (this._appearanceSubtitle) {
      this._appearanceSubtitle.textContent = resolved.ha
        ? "Following your Home Assistant theme."
        : `${resolved.name} · ${resolved.mode === "dark" ? "Dark" : "Light"}`;
    }
    const contrast = this._appearance.contrast;
    const glass = this._appearance.glass;
    const sliders = [
      ["contrast", contrast],
      ["glass", glass],
    ];
    for (const [key, value] of sliders) {
      const control = this._appearanceControls[key];
      if (!control) continue;
      this._updateSliderVisual(key, value, control.range, control.output, control.resetBtn);
    }
    const font = this._appearanceControls.font;
    if (font && font.select) font.select.value = this._appearance.font;
    const iconSet = this._appearanceControls.iconSet;
    if (iconSet && iconSet.select) iconSet.select.value = this._appearance.iconSet;
  }

  _openAppearance() {
    if (this._appearanceOpen || !this._appearanceDialog) return;
    if (this._sidebarOpen) this._closeSidebar({ restoreFocus: false });
    this._appearanceOpen = true;
    this._appearancePrevFocus = deepActiveElement();
    this._syncAppearanceDialog();
    this._appearanceDialog.hidden = false;
    this._appearanceBackdrop.hidden = false;
    this._syncAppearanceTriggers();
    if (this._header) this._header.inert = true;
    if (this._main) this._main.inert = true;
    if (this._sidebar) this._sidebar.inert = true;
    document.addEventListener("keydown", this._boundAppearanceKeydown, true);
    focusElement(this._appearanceClose);
  }

  _closeAppearance({ restoreFocus = true } = {}) {
    if (!this._appearanceOpen) return;
    this._appearanceOpen = false;
    this._closeThemeMenus();
    this._themeEditor = null;
    this._renderThemeEditor();
    document.removeEventListener("keydown", this._boundAppearanceKeydown, true);
    if (this._appearanceDialog) this._appearanceDialog.hidden = true;
    if (this._appearanceBackdrop) this._appearanceBackdrop.hidden = true;
    this._syncAppearanceTriggers();
    if (this._header) this._header.inert = false;
    if (this._main) this._main.inert = false;
    if (this._sidebar) this._sidebar.inert = false;
    if (restoreFocus) {
      const previous = this._appearancePrevFocus;
      if (!focusElement(previous)) focusElement(this._appearanceBtn);
    }
    this._appearancePrevFocus = null;
  }

  _onAppearanceKeydown(event) {
    if (!this._appearanceOpen) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (this._openThemeMenu) this._closeThemeMenus();
      else this._closeAppearance();
      return;
    }
    if (event.key !== "Tab" || !this._appearanceDialog) return;
    const focusables = [
      ...this._appearanceDialog.querySelectorAll(
        'button:not(:disabled), input:not(:disabled), [href], select:not(:disabled), textarea:not(:disabled), summary, [tabindex]:not([tabindex="-1"])',
      ),
    ].filter((node) => isVisibleNode(node));
    if (!focusables.length) {
      event.preventDefault();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = deepActiveElement();
    if (event.shiftKey) {
      if (active === first || !this._appearanceDialog.contains(active)) {
        event.preventDefault();
        last.focus();
      }
    } else if (active === last || !this._appearanceDialog.contains(active)) {
      event.preventDefault();
      first.focus();
    }
  }

  _tabsForState() {
    const tabs = [
      { id: "live", label: "Live", icon: "camera", testid: "tab-live" },
      { id: "events", label: "Events", icon: "events", testid: "tab-events" },
    ];
    if (this._state && this._state.capabilities && this._state.capabilities.playback === true) {
      tabs.push({ id: "timeline", label: "Timeline", icon: "history", testid: "tab-timeline" });
    }
    tabs.push(
      { id: "dashboard", label: "Dashboard", icon: "grid", testid: "tab-dashboard" },
      { id: "settings", label: "Settings", icon: "settings", testid: "tab-settings" },
    );
    return tabs;
  }

  _toggleHaMenu() {
    this.dispatchEvent(new Event("hass-toggle-menu", { bubbles: true, composed: true }));
  }

  _refresh() {
    if (this._loading || !this._client) return;
    void this._loadState({ mode: this._state ? "refresh" : "initial" });
  }

  async _loadState({ mode = "initial" } = {}) {
    if (!this._client) return;
    const seq = ++this._loadSeq;
    const refreshing = mode === "refresh" && Boolean(this._state);
    this._loading = true;
    if (!refreshing) {
      this._error = null;
      this._errorCode = null;
    }
    this._render();
    let result;
    try {
      result = refreshing ? await this._client.refresh() : await this._client.getState();
    } catch (error) {
      if (seq !== this._loadSeq) return;
      this._loading = false;
      const message = sanitizeMessage(
        error && typeof error.message === "string" ? error.message : "",
        "Could not load Videoloft.",
      );
      if (this._state && refreshing) {
        this._connectionError = message;
        this._render();
        this._showToast(message, "error");
      } else {
        this._error = message;
        this._errorCode =
          error && typeof error.code === "string" ? error.code : null;
        this._render();
      }
      return;
    }
    if (seq !== this._loadSeq) return;
    this._loading = false;
    this._connectionError = null;
    this._error = null;
    this._errorCode = null;
    this._applyState(result);
  }

  _applyState(state) {
    if (!state || typeof state !== "object") {
      this._error = "Videoloft returned an unexpected response.";
      this._errorCode = null;
      this._render();
      return;
    }
    const cameras = Array.isArray(state.cameras)
      ? state.cameras.filter(
          (camera) =>
            camera && typeof camera === "object" && typeof camera.uidd === "string" && camera.uidd,
        )
      : [];
    const entries = Array.isArray(state.entries)
      ? state.entries.filter(
          (entry) =>
            entry && typeof entry === "object" && typeof entry.entry_id === "string" && entry.entry_id,
        )
      : [];
    const capabilities =
      state.capabilities && typeof state.capabilities === "object" ? state.capabilities : {};
    const user = state.user && typeof state.user === "object" ? state.user : {};
    const entryId =
      typeof state.entry_id === "string" && state.entry_id
        ? state.entry_id
        : this._client.activeEntryId || this._activeEntryId || "";
    const previousEntry = this._viewsEntryId;

    this._state = { ...state, cameras, entries, capabilities, user, entry_id: entryId };
    if (entryId) {
      this._activeEntryId = entryId;
      this._client.setActiveEntry(entryId);
    }
    this._entries = entries;
    this._loadSavedViews();

    let selectionChanged = false;
    if (this._selectedCameras !== null) {
      const existingIds = new Set(cameras.map((camera) => camera.uidd));
      const original = this._selectedCameras;
      let next = original.filter((uidd) => existingIds.has(uidd));
      if (next.length === 0 && original.length > 0) next = null;
      else if (cameras.length > 0 && next.length === cameras.length) next = null;
      if (
        (next === null) !== (original === null) ||
        (next !== null && (next.length !== original.length || next.some((id, i) => id !== original[i])))
      ) {
        this._selectedCameras = next;
        selectionChanged = true;
      }
    }

    const tabs = this._tabsForState();
    if (!tabs.some((tab) => tab.id === this._activeTab)) this._activeTab = "live";

    const needsRecreate =
      !this._viewsCreated || previousEntry === null || previousEntry !== entryId;
    if (needsRecreate) {
      this._destroyViews();
      this._createViews();
    } else {
      this._refreshViews();
    }
    if (selectionChanged) {
      const selection = this.getSelectedCameras();
      for (const view of Object.values(this._views)) {
        try {
          view.setSelection?.(selection === null ? null : [...selection]);
        } catch {
          // A view failure must not break the shell.
        }
      }
    }
    this._render();
  }

  _createFallbackView(id) {
    const element = document.createElement("div");
    element.className = "vl-state";
    element.setAttribute("data-testid", `${id}-unavailable`);
    const title = document.createElement("h2");
    title.className = "vl-state-title";
    title.textContent = "This section could not be loaded";
    const text = document.createElement("p");
    text.className = "vl-state-text";
    text.textContent = "Refresh the page to try again.";
    element.append(title, text);
    return {
      element,
      activate() {},
      deactivate() {},
      setSelection() {},
      refresh() {},
      destroy() {
        element.remove();
      },
    };
  }

  _getOrCreatePanel(id) {
    let panel = this._panels[id];
    if (!panel) {
      panel = document.createElement("section");
      panel.className = "vl-view-panel";
      panel.id = `vl-panel-${id}`;
      panel.setAttribute("role", "tabpanel");
      panel.setAttribute("aria-labelledby", `vl-tab-${id}`);
      panel.setAttribute("data-testid", `panel-${id}`);
      panel.hidden = true;
      this._panels[id] = panel;
    }
    if (panel.parentNode !== this._viewsHost) this._viewsHost.appendChild(panel);
    return panel;
  }

  _createViews() {
    this._views = {};
    this._activeViewId = null;
    this._viewsEntryId = this._state ? this._state.entry_id : null;

    const definitions = [
      { id: "live", create: () => createLiveView(this._client, this._ctx) },
      { id: "events", create: () => createEventsView(this._client, this._ctx) },
      { id: "dashboard", create: () => createDashboardView(this._client, this._ctx) },
      { id: "settings", create: () => createSettingsView(this._client, this._ctx) },
    ];
    if (this._state && this._state.capabilities && this._state.capabilities.playback === true) {
      definitions.push({ id: "timeline", create: () => createPlaybackView(this._client, this._ctx) });
    }
    const wanted = new Set(definitions.map((definition) => definition.id));
    for (const id of Object.keys(this._panels)) {
      if (wanted.has(id)) continue;
      this._panels[id].remove();
      delete this._panels[id];
    }
    for (const definition of definitions) {
      let view = null;
      try {
        view = definition.create();
      } catch {
        view = null;
      }
      if (!view || !view.element) view = this._createFallbackView(definition.id);
      this._views[definition.id] = view;
      const panel = this._getOrCreatePanel(definition.id);
      panel.replaceChildren(view.element);
      panel.hidden = true;
    }
    this._viewsCreated = true;
    this._ensureLiveToolbar();
    this._ensureLiveObserver();
    this._syncLiveDom();
  }

  _refreshViews() {
    for (const view of Object.values(this._views)) {
      try {
        view.refresh?.();
      } catch {
        // Keep the shell usable if a view refresh fails.
      }
    }
  }

  _destroyViews() {
    for (const view of Object.values(this._views)) {
      try {
        view.destroy?.();
      } catch {
        // Ignore view teardown failures.
      }
    }
    for (const [id, panel] of Object.entries(this._panels)) {
      panel.replaceChildren();
      panel.hidden = true;
      if (!["live", "events", "dashboard", "settings"].includes(id)) {
        panel.remove();
        delete this._panels[id];
      }
    }
    this._views = {};
    this._viewsCreated = false;
    this._activeViewId = null;
    this._viewsEntryId = null;
  }

  _setTab(tabId) {
    if (!this._tabsForState().some((tab) => tab.id === tabId)) return;
    if (this._activeTab === tabId && this._activeViewId === tabId) {
      this._renderTabs();
      return;
    }
    this._activeTab = tabId;
    this._renderTabs();
    this._syncActiveView();
  }

  _syncActiveView() {
    if (!this._viewsCreated) return;
    const showViews = Boolean(this._state && this._state.cameras && this._state.cameras.length > 0);
    if (!showViews) {
      if (this._activeViewId && this._views[this._activeViewId]) {
        try {
          this._views[this._activeViewId].deactivate?.();
        } catch {
          // Ignore deactivation errors.
        }
      }
      this._activeViewId = null;
      this._renderPanels();
      return;
    }
    if (!this._views[this._activeTab]) return;
    if (this._activeViewId !== this._activeTab) {
      if (this._activeViewId && this._views[this._activeViewId]) {
        try {
          this._views[this._activeViewId].deactivate?.();
        } catch {
          // Ignore deactivation errors.
        }
      }
      this._activeViewId = this._activeTab;
      this._renderPanels();
      // These two pages share the shell scrollport. A previous tab's
      // offset must not open a new overview/detail halfway down the page.
      if (this._main && ["dashboard", "settings"].includes(this._activeTab)) {
        this._main.scrollTop = 0;
      }
      try {
        this._views[this._activeTab].activate?.();
      } catch {
        // Keep the rest of the shell alive if a view activation fails.
      }
    } else {
      this._renderPanels();
    }
  }

  _renderPanels() {
    for (const [id, panel] of Object.entries(this._panels)) {
      panel.hidden = id !== this._activeTab || id !== this._activeViewId;
    }
  }

  _onTabKeydown(event) {
    const target = event.target && event.target.closest ? event.target.closest('[role="tab"]') : null;
    if (!target) return;
    const buttons = [...this._tabsNav.querySelectorAll('[role="tab"]')];
    const current = buttons.indexOf(target);
    if (current < 0) return;
    let nextIndex = current;
    if (event.key === "ArrowRight") nextIndex = (current + 1) % buttons.length;
    else if (event.key === "ArrowLeft") nextIndex = (current - 1 + buttons.length) % buttons.length;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = buttons.length - 1;
    else return;
    event.preventDefault();
    const next = buttons[nextIndex];
    if (!next) return;
    next.focus();
    const id = next.getAttribute("data-tab");
    if (id) this._setTab(id);
  }

  _renderTabs() {
    const tabs = this._tabsForState();
    const key = tabs.map((tab) => tab.id).join("|");
    if (this._tabsKey !== key) {
      this._tabsKey = key;
      this._tabsNav.replaceChildren();
      const indicator = document.createElement("span");
      indicator.className = "vl-tabs-indicator";
      indicator.setAttribute("aria-hidden", "true");
      this._tabsNav.appendChild(indicator);
      for (const tab of tabs) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "vl-tab";
        button.id = `vl-tab-${tab.id}`;
        button.setAttribute("role", "tab");
        button.setAttribute("data-tab", tab.id);
        button.setAttribute("data-testid", tab.testid);
        button.setAttribute("aria-label", tab.label);
        button.title = tab.label;
        button.setAttribute("aria-controls", `vl-panel-${tab.id}`);
        const label = document.createElement("span");
        label.className = "vl-tab-label";
        label.textContent = tab.label;
        button.append(createIcon(tab.icon, 20), label);
        button.addEventListener("click", () => this._setTab(tab.id));
        this._tabsNav.appendChild(button);
      }
    }
    const active = tabs.some((tab) => tab.id === this._activeTab) ? this._activeTab : "live";
    let activeIndex = 0;
    for (const button of this._tabsNav.querySelectorAll('[role="tab"]')) {
      const selected = button.getAttribute("data-tab") === active;
      if (selected) activeIndex = Math.max(0, tabs.findIndex((tab) => tab.id === active));
      button.setAttribute("aria-selected", selected ? "true" : "false");
      button.tabIndex = selected ? 0 : -1;
    }
    this._tabsNav.style.setProperty("--vl-tab-count", String(Math.max(1, tabs.length)));
    this._tabsNav.style.setProperty("--vl-tab-index", String(activeIndex));
    if (this._app) this._app.dataset.tab = active;
    if (this._main) {
      if (active === "live" || active === "timeline") this._main.removeAttribute("data-nav-overlay");
      else this._main.setAttribute("data-nav-overlay", "");
    }
  }

  _titleForState() {
    const entries = this._entries;
    const wanted = this._activeEntryId || (this._state && this._state.entry_id);
    const match = entries.find((entry) => entry.entry_id === wanted) || entries[0];
    if (match && typeof match.title === "string" && match.title.trim()) return match.title.trim();
    return DEFAULT_TITLE;
  }

  _renderHeader() {
    this._titleEl.textContent = this._titleForState();

    const entries = this._entries;
    const entryKeys = entries.map((entry) => entry.entry_id).join("|");
    if (this._entryOptionsKey !== entryKeys) {
      this._entryOptionsKey = entryKeys;
      this._entrySelect.replaceChildren();
      for (const entry of entries) {
        const option = document.createElement("option");
        option.value = entry.entry_id;
        option.textContent =
          typeof entry.title === "string" && entry.title.trim() ? entry.title.trim() : DEFAULT_TITLE;
        this._entrySelect.appendChild(option);
      }
    }
    const showEntry = entries.length > 1;
    this._entryWrap.hidden = !showEntry;
    this._entrySelect.hidden = !showEntry;
    if (showEntry) {
      const selected = this._activeEntryId || (this._state && this._state.entry_id) || "";
      if (selected && this._entrySelect.value !== selected) this._entrySelect.value = selected;
      this._entrySelect.disabled = this._loading;
    }

    this._refreshBtn.disabled = this._loading || !this._client;
    this._refreshBtn.dataset.loading = this._loading ? "true" : "false";
    this._refreshBtn.setAttribute("aria-busy", this._loading ? "true" : "false");
    this._refreshBtn.setAttribute(
      "aria-label",
      this._loading ? "Refreshing Videoloft" : "Refresh Videoloft",
    );
    this._refreshBtn.title = this._loading ? "Refreshing Videoloft" : "Refresh Videoloft";
    this._sidebarToggle.disabled = !this._state;
    if (!this._sidebarOpen) this._sidebarToggle.setAttribute("aria-expanded", "false");
  }

  /* Camera sidebar / picker ----------------------------------------------- */

  _loadSavedViews() {
    const entryId = this._activeEntryId || "";
    const cameras = this._state && Array.isArray(this._state.cameras) ? this._state.cameras : [];
    const existing = new Set(cameras.map((camera) => camera.uidd));
    if (this._savedViewsEntryId !== entryId) {
      this._savedViewsEntryId = entryId;
      let stored = [];
      try {
        const raw = localStorage.getItem(VIEWS_STORAGE_KEY);
        const parsed = raw ? JSON.parse(raw) : null;
        if (Array.isArray(parsed)) stored = parsed;
        else if (parsed && Array.isArray(parsed.views)) stored = parsed.views;
      } catch {
        stored = [];
      }
      const views = [];
      for (const item of stored.slice(0, MAX_SAVED_VIEWS)) {
        if (!item || typeof item.name !== "string" || !item.name.trim()) continue;
        if (entryId && item.entry_id && item.entry_id !== entryId) continue;
        const uidds = item.uidds === null ? null : normalizeSelection(item.uidds);
        if (uidds === null && !("uidds" in item)) continue;
        views.push({
          id: typeof item.id === "string" && item.id ? item.id : newViewId(),
          entry_id: entryId || item.entry_id || "",
          name: item.name.trim().slice(0, 40),
          uidds,
        });
      }
      this._savedViews = views;
    } else if (cameras.length) {
      let changed = false;
      this._savedViews = this._savedViews
        .map((view) => {
          if (view.uidds === null) return view;
          const next = view.uidds.filter((uidd) => existing.has(uidd));
          if (next.length !== view.uidds.length) changed = true;
          if (!next.length && view.uidds.length) return null;
          if (next.length !== view.uidds.length) return { ...view, uidds: next };
          return view;
        })
        .filter(Boolean);
      if (changed) this._writeSavedViews();
    }
  }

  _writeSavedViews() {
    try {
      let otherEntries = [];
      try {
        const raw = localStorage.getItem(VIEWS_STORAGE_KEY);
        const parsed = raw ? JSON.parse(raw) : null;
        const all = Array.isArray(parsed) ? parsed : parsed && Array.isArray(parsed.views) ? parsed.views : [];
        otherEntries = all.filter(
          (item) => item && item.entry_id && item.entry_id !== (this._activeEntryId || ""),
        );
      } catch {
        otherEntries = [];
      }
      const payload = [...otherEntries, ...this._savedViews];
      localStorage.setItem(VIEWS_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Browser storage can be unavailable; views stay in memory for this session.
    }
  }

  _saveCurrentView(rawName) {
    const name = typeof rawName === "string" ? rawName.trim().slice(0, 40) : "";
    if (!name) {
      this._showToast("Enter a name for this view.", "error");
      return;
    }
    const cameras = this._state && Array.isArray(this._state.cameras) ? this._state.cameras : [];
    const allIds = cameras.map((camera) => camera.uidd);
    const selection = this.getSelectedCameras();
    const uidds = selection === null ? null : selection.filter((uidd) => allIds.includes(uidd));
    const existingIndex = this._savedViews.findIndex((view) => view.name.toLowerCase() === name.toLowerCase());
    const view = {
      id: existingIndex >= 0 ? this._savedViews[existingIndex].id : newViewId(),
      entry_id: this._activeEntryId || "",
      name,
      uidds,
    };
    if (existingIndex >= 0) this._savedViews[existingIndex] = view;
    else this._savedViews = [...this._savedViews, view].slice(-MAX_SAVED_VIEWS);
    this._writeSavedViews();
    if (this._savedViewInput) this._savedViewInput.value = "";
    this._renderSavedViews();
    this._showToast(`Saved “${name}”.`, "success");
  }

  _applySavedView(view) {
    if (!view) return;
    if (view.uidds === null) this._setSelection(null);
    else this._setSelection(view.uidds.slice());
  }

  _deleteSavedView(viewId) {
    const view = this._savedViews.find((item) => item.id === viewId);
    if (!view) return;
    this._savedViews = this._savedViews.filter((item) => item.id !== viewId);
    this._writeSavedViews();
    this._renderSavedViews();
    this._showToast(`Deleted “${view.name}”.`, "info");
  }

  _renderSavedViews() {
    if (!this._savedViewsList) return;
    const cameras = this._state && Array.isArray(this._state.cameras) ? this._state.cameras : [];
    const selection = this._selectedCameras;
    const fragment = document.createDocumentFragment();
    for (const view of this._savedViews) {
      const row = document.createElement("div");
      row.className = "vl-saved-view-row";
      row.dataset.viewId = view.id;
      const active =
        view.uidds === null
          ? selection === null
          : selection !== null &&
            selection.length === view.uidds.length &&
            view.uidds.every((uidd) => selection.includes(uidd));
      const apply = document.createElement("button");
      apply.type = "button";
      apply.className = "vl-sidebar-row vl-saved-view-apply";
      apply.setAttribute("data-testid", "saved-view-apply");
      apply.setAttribute("aria-current", active ? "true" : "false");
      apply.title = view.name;
      apply.append(createIcon("views", 15));
      const nameEl = document.createElement("span");
      nameEl.className = "vl-sidebar-name";
      nameEl.textContent = view.name;
      const count = document.createElement("span");
      count.className = "vl-saved-view-count";
      count.textContent = String(view.uidds === null ? cameras.length : view.uidds.length);
      apply.append(nameEl, count);
      apply.addEventListener("click", () => this._applySavedView(view));
      const remove = makeIconButton(
        "vl-icon-btn vl-saved-view-delete",
        "saved-view-delete",
        `Delete view ${view.name}`,
        "close",
        14,
      );
      remove.addEventListener("click", () => this._deleteSavedView(view.id));
      row.append(apply, remove);
      fragment.appendChild(row);
    }
    if (!this._savedViews.length) {
      const empty = document.createElement("p");
      empty.className = "vl-saved-views-empty";
      empty.textContent = "No saved views yet.";
      fragment.appendChild(empty);
    }
    this._savedViewsList.replaceChildren(fragment);
    if (this._liveViewMenuOpen) this._renderLiveViewMenu();
    if (this._liveToolbar) this._renderLiveToolbar();
  }

  _renderSidebarFilters(cameras) {
    if (!this._sidebarFilters) return;
    const counts = { all: cameras.length, online: 0, offline: 0 };
    for (const camera of cameras) {
      const status = cameraStatus(camera);
      if (status === "online") counts.online += 1;
      else if (status === "offline") counts.offline += 1;
    }
    const fragment = document.createDocumentFragment();
    for (const [id, label] of STATUS_FILTERS) {
      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("data-testid", `camera-filter-${id}`);
      button.setAttribute("aria-pressed", this._sidebarStatusFilter === id ? "true" : "false");
      button.append(this._textNode(label));
      const count = document.createElement("span");
      count.textContent = String(counts[id]);
      button.appendChild(count);
      button.addEventListener("click", () => {
        this._sidebarStatusFilter = id;
        this._renderSidebarList();
      });
      fragment.appendChild(button);
    }
    this._sidebarFilters.replaceChildren(fragment);
  }

  _looksLikeSavedViewSelection(view) {
    const selection = this._selectedCameras;
    if (view.uidds === null) return selection === null;
    if (selection === null) return false;
    return selection.length === view.uidds.length && view.uidds.every((uidd) => selection.includes(uidd));
  }

  _renderSidebarList() {
    if (!this._sidebarList) return;
    const stateCameras = this._state && Array.isArray(this._state.cameras) ? this._state.cameras : [];
    const sites = new Map();
    for (const camera of stateCameras) {
      if (camera.site_id && camera.site_name) sites.set(String(camera.site_id), String(camera.site_name));
    }
    if (!sites.has(this._sidebarSiteFilter)) this._sidebarSiteFilter = "";
    const siteFilter = this._sidebarSiteFilter;
    if (this._sidebarSiteSelect) {
      const siteNames = [...sites.values()];
      const duplicateNames = new Set(siteNames.filter((name, index) => siteNames.indexOf(name) !== index));
      const siteOptions = Array.from(sites).sort((a,b) => a[1].localeCompare(b[1]) || a[0].localeCompare(b[0]));
      const nameOccurrences = new Map();
      const options = [["", "All sites"], ...siteOptions.map(([id, name]) => {
        if (!duplicateNames.has(name)) return [id, name];
        const occurrence = (nameOccurrences.get(name) || 0) + 1;
        nameOccurrences.set(name, occurrence);
        const count = stateCameras.filter(camera => String(camera.site_id) === id).length;
        return [id, `${name} · ${occurrence} (${count} cams)`];
      })];
      const existing = Array.from(this._sidebarSiteSelect.options).map(option => [option.value, option.textContent]);
      if (JSON.stringify(existing) !== JSON.stringify(options)) {
        this._sidebarSiteSelect.replaceChildren(...options.map(([value,label]) => {
          const option = document.createElement("option");
          option.value = value;
          option.textContent = label;
          return option;
        }));
      }
      this._sidebarSiteSelect.value = siteFilter;
      this._sidebarSiteWrap.hidden = sites.size === 0;
    }
    const siteCameras = siteFilter ? stateCameras.filter(camera => String(camera.site_id) === siteFilter) : stateCameras;
    this._renderSidebarFilters(siteCameras);
    this._renderSavedViews();
    const query = this._sidebarQuery.trim().toLowerCase();
    const statusFilter = this._sidebarStatusFilter;
    const filtered = siteCameras.filter((camera) => {
      if (statusFilter !== "all" && cameraStatus(camera) !== statusFilter) return false;
      if (query && !cameraName(camera).toLowerCase().includes(query)) return false;
      return true;
    });
    const fragment = document.createDocumentFragment();

    const allButton = document.createElement("button");
    allButton.type = "button";
    allButton.className = "vl-sidebar-row vl-sidebar-all";
    allButton.setAttribute("data-testid", "camera-all");
    allButton.setAttribute("aria-pressed", this._selectedCameras === null ? "true" : "false");
    const allCheck = document.createElement("span");
    allCheck.className = "vl-sidebar-check vl-sidebar-check-static";
    allCheck.setAttribute("aria-hidden", "true");
    allCheck.appendChild(createIcon("check", 12));
    const allLabel = document.createElement("span");
    allLabel.className = "vl-sidebar-name";
    allLabel.textContent = siteFilter ? "All cameras at site" : "All cameras";
    const allCount = document.createElement("span");
    allCount.className = "vl-sidebar-status";
    allCount.textContent = String(siteCameras.length);
    allButton.append(allCheck, allLabel, allCount);
    allButton.addEventListener("click", () => this._setSelection(siteFilter ? siteCameras.map(camera => camera.uidd) : null));
    this._allButton = allButton;
    fragment.appendChild(allButton);

    if (filtered.length === 0) {
      const empty = document.createElement("div");
      empty.className = "vl-sidebar-empty";
      const text = document.createElement("p");
      if (stateCameras.length === 0) text.textContent = "No cameras available.";
      else if (query || statusFilter !== "all")
        text.textContent = `No ${statusFilter === "all" ? "cameras" : `${statusFilter} cameras`} match${query ? ` “${this._sidebarQuery.trim()}”.` : "."}`;
      else text.textContent = "No cameras match.";
      if (stateCameras.length > 0 && (query || statusFilter !== "all") && !text.textContent.includes("No cameras match.")) {
        // Keep the stable empty-match copy from the browser contract visible.
        if (query) text.textContent = "No cameras match.";
      }
      empty.appendChild(text);
      if (stateCameras.length > 0 && (query || statusFilter !== "all")) {
        const clear = document.createElement("button");
        clear.type = "button";
        clear.setAttribute("data-testid", "camera-clear-filters");
        clear.textContent = "Clear filters";
        clear.addEventListener("click", () => {
          this._sidebarQuery = "";
          this._sidebarStatusFilter = "all";
          this._sidebarSiteFilter = "";
          if (this._sidebarSearchInput) this._sidebarSearchInput.value = "";
          this._renderSidebarList();
        });
        empty.appendChild(clear);
      }
      fragment.appendChild(empty);
    } else {
      for (const camera of filtered) {
        const uidd = camera.uidd;
        const name = cameraName(camera);
        const status = cameraStatus(camera);
        const row = document.createElement("label");
        row.className = "vl-sidebar-row";
        const input = document.createElement("input");
        input.type = "checkbox";
        input.className = "vl-sidebar-input";
        input.setAttribute("data-testid", "camera-checkbox");
        input.setAttribute("data-uidd", uidd);
        input.checked = this._selectedCameras === null || this._selectedCameras.includes(uidd);
        input.addEventListener("change", () => {
          this._handleCameraToggle(uidd, input.checked);
        });
        const check = document.createElement("span");
        check.className = "vl-sidebar-check";
        check.setAttribute("aria-hidden", "true");
        check.appendChild(createIcon("check", 12));
        const dot = document.createElement("span");
        dot.className = "vl-status-dot";
        dot.dataset.status = status;
        dot.setAttribute("aria-hidden", "true");
        const nameEl = document.createElement("span");
        nameEl.className = "vl-sidebar-name";
        nameEl.textContent = name;
        const statusEl = document.createElement("span");
        statusEl.className = "vl-sidebar-status";
        statusEl.dataset.status = status;
        statusEl.textContent = statusLabel(status);
        row.append(input, check, dot, nameEl, statusEl);
        fragment.appendChild(row);
      }
    }
    this._sidebarList.replaceChildren(fragment);
    this._updateSidebarSelection();
  }

  _updateSidebarSelection() {
    const allSelected = this._selectedCameras === null;
    const selected = new Set(this._selectedCameras || []);
    if (this._allButton) {
      const siteId = this._sidebarSiteFilter;
      const cameras = this._state?.cameras || [];
      const siteIds = cameras.filter(c => String(c.site_id) === siteId).map(c => c.uidd);
      const siteSelected = !allSelected && selected.size === siteIds.length && siteIds.every(id => selected.has(id));
      this._allButton.setAttribute("aria-pressed", (siteId ? siteSelected : allSelected) ? "true" : "false");
    }
    if (this._sidebarList) {
      for (const input of this._sidebarList.querySelectorAll(
        '[data-testid="camera-checkbox"]',
      )) {
        const uidd = input.getAttribute("data-uidd");
        input.checked = allSelected || selected.has(uidd);
      }
    }
    this._renderSidebarChips(allSelected ? new Set() : selected);
    this._renderSavedViews();
    const count = allSelected ? null : selected.size;
    this._updateSidebarBadge(count);
  }

  _renderSidebarChips(selected) {
    if (!this._sidebarChips) return;
    const cameras = this._state && Array.isArray(this._state.cameras) ? this._state.cameras : [];
    const selectedSet = selected instanceof Set ? selected : new Set(selected || []);
    const selectedCameraList = cameras.filter((camera) => selectedSet.has(camera.uidd));
    if (selectedCameraList.length === 0) {
      this._sidebarChips.hidden = true;
      this._sidebarChips.replaceChildren();
      return;
    }
    const fragment = document.createDocumentFragment();
    for (const camera of selectedCameraList) {
      const name = cameraName(camera);
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "vl-sidebar-chip";
      chip.setAttribute("data-testid", "camera-selection-chip");
      chip.setAttribute("data-uidd", camera.uidd);
      chip.setAttribute("aria-label", `Remove ${name} from selection`);
      chip.title = `Remove ${name} from selection`;
      const label = document.createElement("span");
      label.textContent = name;
      chip.append(label, createIcon("close", 12));
      chip.addEventListener("click", () => this._handleCameraToggle(camera.uidd, false));
      fragment.appendChild(chip);
    }
    this._sidebarChips.replaceChildren(fragment);
    this._sidebarChips.hidden = false;
  }

  _updateSidebarBadge(count) {
    const filtered = count !== null;
    if (this._sidebarToggle) {
      this._sidebarToggle.dataset.filtered = filtered ? "true" : "false";
      const label = filtered ? `Select cameras, ${count} selected` : "Select cameras";
      this._sidebarToggle.setAttribute("aria-label", label);
      this._sidebarToggle.title = label;
    }
    if (this._liveCameraToggle) {
      this._liveCameraToggle.dataset.filtered = filtered ? "true" : "false";
      const label = filtered ? `Show camera list, ${count} selected` : "Show camera list";
      this._liveCameraToggle.setAttribute("aria-label", label);
      this._liveCameraToggle.title = label;
    }
    if (this._filterBadge) {
      this._filterBadge.textContent = filtered ? String(count) : "";
    }
  }

  _handleCameraToggle(uidd, checked) {
    const cameras = this._state && Array.isArray(this._state.cameras) ? this._state.cameras : [];
    const allIds = cameras.map((camera) => camera.uidd);
    let current =
      this._selectedCameras === null ? allIds.slice() : this._selectedCameras.slice();
    if (checked) {
      if (!current.includes(uidd)) current.push(uidd);
    } else {
      current = current.filter((id) => id !== uidd);
    }
    if (allIds.length > 0 && current.length === allIds.length) {
      current = null;
    } else if (current.length > 0 && allIds.length > 0) {
      const order = new Map(allIds.map((id, index) => [id, index]));
      current.sort((left, right) => (order.get(left) ?? 0) - (order.get(right) ?? 0));
    }
    this._setSelection(current);
  }

  _onCamerasChanged(callback) {
    if (typeof callback !== "function") return () => {};
    this._cameraChangeCallbacks.add(callback);
    return () => this._cameraChangeCallbacks.delete(callback);
  }

  getSelectedCameras() {
    if (this._selectedCameras === null) return null;
    return [...this._selectedCameras];
  }

  _setSelection(next) {
    const normalized = next === null ? null : normalizeSelection(next);
    this._selectedCameras = normalized;
    this._updateSidebarSelection();
    const selection = this.getSelectedCameras();
    for (const view of Object.values(this._views)) {
      try {
        view.setSelection?.(selection === null ? null : [...selection]);
      } catch {
        // Ignore view selection errors.
      }
    }
    for (const callback of [...this._cameraChangeCallbacks]) {
      try {
        callback(selection === null ? null : [...selection]);
      } catch {
        // Ignore listener errors.
      }
    }
  }

  _syncSidebarTriggers() {
    const expanded = this._sidebarOpen ? "true" : "false";
    if (this._sidebarToggle) this._sidebarToggle.setAttribute("aria-expanded", expanded);
    if (this._liveCameraToggle) this._liveCameraToggle.setAttribute("aria-expanded", expanded);
    try {
      for (const node of this.querySelectorAll('[data-testid="camera-sidebar-toggle"]')) {
        node.setAttribute("aria-expanded", expanded);
      }
    } catch {
      /* ignore query failures before mount */
    }
  }

  _syncAppearanceTriggers() {
    const expanded = this._appearanceOpen ? "true" : "false";
    if (this._appearanceBtn) this._appearanceBtn.setAttribute("aria-expanded", expanded);
    try {
      for (const node of this.querySelectorAll('[data-testid="appearance-button"]')) {
        node.setAttribute("aria-expanded", expanded);
      }
    } catch {
      /* ignore query failures before mount */
    }
  }

  _openSidebar() {
    if (this._sidebarOpen || !this._sidebar) return;
    if (this._appearanceOpen) this._closeAppearance({ restoreFocus: false });
    this._sidebarOpen = true;
    this._sidebarPrevFocus = deepActiveElement();
    this._renderSidebarList();
    this._sidebar.hidden = false;
    this._backdrop.hidden = false;
    this._syncSidebarTriggers();
    if (this._header) this._header.inert = true;
    if (this._main) this._main.inert = true;
    if (this._appearanceDialog) this._appearanceDialog.inert = true;
    document.addEventListener("keydown", this._boundSidebarKeydown, true);
    focusElement(this._sidebarClose);
    this._renderLiveToolbar();
  }

  _closeSidebar({ restoreFocus = true } = {}) {
    if (!this._sidebarOpen) return;
    this._sidebarOpen = false;
    document.removeEventListener("keydown", this._boundSidebarKeydown, true);
    if (this._sidebar) this._sidebar.hidden = true;
    if (this._backdrop) this._backdrop.hidden = true;
    this._syncSidebarTriggers();
    if (this._header) this._header.inert = false;
    if (this._main) this._main.inert = false;
    if (this._appearanceDialog) this._appearanceDialog.inert = false;
    if (restoreFocus) {
      const previous = this._sidebarPrevFocus;
      if (!focusElement(previous)) focusElement(this._sidebarToggle);
    }
    this._sidebarPrevFocus = null;
    this._renderLiveToolbar();
  }

  _onSidebarKeydown(event) {
    if (!this._sidebarOpen) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      this._closeSidebar();
      return;
    }
    if (event.key !== "Tab" || !this._sidebar) return;
    const focusables = [
      ...this._sidebar.querySelectorAll(
        'button:not(:disabled), input:not(:disabled), [href], select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
      ),
    ].filter((node) => isVisibleNode(node));
    if (!focusables.length) {
      event.preventDefault();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = deepActiveElement();
    if (event.shiftKey) {
      if (active === first || !this._sidebar.contains(active)) {
        event.preventDefault();
        last.focus();
      }
    } else if (active === last || !this._sidebar.contains(active)) {
      event.preventDefault();
      first.focus();
    }
  }

  _selectEntry(entryId) {
    if (!entryId || !this._client) return;
    if (entryId === this._activeEntryId && this._state && this._state.entry_id === entryId) {
      return;
    }
    this._activeEntryId = entryId;
    this._client.setActiveEntry(entryId);
    this._closeAppearance({ restoreFocus: false });
    this._closeSidebar({ restoreFocus: false });
    this._destroyViews();
    this._state = null;
    this._selectedCameras = null;
    this._savedViews = [];
    this._savedViewsEntryId = null;
    this._connectionError = null;
    this._error = null;
    this._errorCode = null;
    this._loading = true;
    this._render();
    void this._loadState({ mode: "initial" });
  }

  _openUrl(url) {
    if (typeof url !== "string" || !url.trim()) return false;
    let parsed;
    try {
      parsed = new URL(url, window.location.href);
    } catch {
      return false;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    try {
      const anchor = document.createElement("a");
      anchor.href = parsed.href;
      anchor.target = "_blank";
      anchor.rel = "noopener noreferrer";
      anchor.style.display = "none";
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      return true;
    } catch {
      return false;
    }
  }

  _openCamera(uidd) {
    if (typeof uidd !== "string" || !uidd) return false;
    const cameras = this._state && Array.isArray(this._state.cameras) ? this._state.cameras : [];
    if (!cameras.some((camera) => camera.uidd === uidd)) {
      this._showToast("Camera not found.", "error");
      return false;
    }
    this._setTab("live");
    const live = this._views && this._views.live;
    if (live && typeof live.openCamera === "function") {
      return Boolean(live.openCamera(uidd));
    }
    if (live && typeof live.focusCamera === "function") {
      return Boolean(live.focusCamera(uidd));
    }
    return false;
  }

  _showToast(message, kind = "info") {
    if (!this._toast || !this._toastMessage) return;
    const text = sanitizeMessage(message);
    if (!text) return;
    if (this._toastTimer) {
      clearTimeout(this._toastTimer);
      this._toastTimer = null;
    }
    const tone = kind === "error" ? "error" : kind === "success" ? "success" : "info";
    this._toast.dataset.kind = tone;
    this._toast.setAttribute("role", tone === "error" ? "alert" : "status");
    this._toast.setAttribute("aria-live", tone === "error" ? "assertive" : "polite");
    this._toastMessage.textContent = text;
    this._toast.hidden = false;
    this._toastTimer = setTimeout(() => {
      this._toastTimer = null;
      if (this._toast) this._toast.hidden = true;
    }, tone === "error" ? TOAST_ERROR_MS : TOAST_INFO_MS);
  }

  _render() {
    if (!this._shellBuilt) return;
    this._renderHeader();
    this._renderTabs();

    const state = this._state;
    const hasState = Boolean(state);
    const cameras = state && Array.isArray(state.cameras) ? state.cameras : [];
    const showLoading = this._loading && !hasState;
    const showNotConfigured =
      !this._loading && !hasState && this._errorCode === "not_configured";
    const showError = !this._loading && !hasState && Boolean(this._error) && !showNotConfigured;
    const showEmpty = hasState && cameras.length === 0;
    const showViews = hasState && cameras.length > 0;

    this._loadingState.hidden = !showLoading;
    this._notConfiguredState.hidden = !showNotConfigured;
    this._errorState.hidden = !showError;
    if (showError) this._errorMessage.textContent = this._error || "Could not load Videoloft.";
    this._emptyState.hidden = !showEmpty;
    this._viewsHost.hidden = !showViews;

    const showBanner = Boolean(this._connectionError) && hasState;
    this._banner.hidden = !showBanner;
    if (showBanner) this._bannerText.textContent = this._connectionError;

    this._renderSidebarList();
    this._syncActiveView();
    this._renderPanels();
    this._ensureLiveToolbar();
    this._renderLiveToolbar();
    this._syncLiveDom();
  }
}

if (typeof customElements !== "undefined" && !customElements.get(PANEL_TAG)) {
  customElements.define(PANEL_TAG, VideoloftPanel);
}
