/**
 * Shared panel styling loader, inline SVG icon set and appearance themes.
 *
 * Theme token values, colour maths, icon paths and appearance rules are
 * self-contained; all data and actions remain Videoloft + Home Assistant
 * native.
 *
 * The stylesheet lives beside the panel module and is served by Home
 * Assistant's static panel asset path. It is loaded once into the panel's
 * root (Home Assistant's shadow root when present, otherwise document head).
 */

export const PANEL_STYLESHEET_URL = new URL("./videoloft-panel.css?v=11", import.meta.url).href;

const STYLE_ELEMENT_ID = "vl-panel-styles";
const STYLE_LINK_ID = "vl-panel-styles-link";
const FONT_LINK_ID = "vl-panel-fonts";
const FONT_STYLESHEET_URL = new URL("./vendor/fonts/fonts.css", import.meta.url).href;
const stylesPromises = new WeakMap();

function styleContainer(mount) {
  let root = null;
  try {
    if (mount && typeof mount.getRootNode === "function") root = mount.getRootNode();
  } catch {
    root = null;
  }
  if (root && root.nodeType === 9) {
    return root.head || root.documentElement || null;
  }
  if (root && typeof root.appendChild === "function") {
    return root;
  }
  if (typeof document !== "undefined") {
    return document.head || document.documentElement || null;
  }
  return null;
}

function findStyle(container) {
  try {
    return container && typeof container.querySelector === "function"
      ? container.querySelector(`#${STYLE_ELEMENT_ID}, #${STYLE_LINK_ID}`)
      : null;
  } catch {
    return null;
  }
}

/**
 * Add the panel stylesheet once to the tree that hosts the panel element.
 * Home Assistant renders native custom panels inside a shadow root, so styles
 * injected into document.head would never match; the stylesheet is injected
 * into the panel's own root instead.
 *
 * @param {Node} [mount] panel host element (or any node in its tree)
 * @returns {Promise<void>}
 */
export function ensurePanelStyles(mount) {
  if (typeof document === "undefined") return Promise.resolve();
  // Font faces are document-scoped: loading a stylesheet in the HA shadow
  // root alone is not reliable across browser engines. The names are unique
  // and the face-only stylesheet does not style the Home Assistant host.
  if (!document.getElementById(FONT_LINK_ID)) {
    const fonts = document.createElement("link");
    fonts.id = FONT_LINK_ID;
    fonts.rel = "stylesheet";
    fonts.href = FONT_STYLESHEET_URL;
    (document.head || document.documentElement).appendChild(fonts);
  }
  const container = styleContainer(mount);
  if (!container) return Promise.resolve();
  const cached = stylesPromises.get(container);
  if (cached) return cached;
  const promise = new Promise((resolve) => {
    if (findStyle(container)) {
      resolve();
      return;
    }
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const loadLink = () => {
      if (findStyle(container)) {
        finish();
        return;
      }
      const link = document.createElement("link");
      link.id = STYLE_LINK_ID;
      link.rel = "stylesheet";
      link.href = PANEL_STYLESHEET_URL;
      link.addEventListener("load", finish, { once: true });
      link.addEventListener("error", finish, { once: true });
      if (container.firstChild) container.insertBefore(link, container.firstChild);
      else container.appendChild(link);
      setTimeout(finish, 2000);
    };
    if (typeof fetch !== "function") {
      loadLink();
      return;
    }
    const controller =
      typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = setTimeout(() => {
      try {
        controller?.abort();
      } catch {
        // Ignore abort failures.
      }
      loadLink();
    }, 2500);
    fetch(PANEL_STYLESHEET_URL, {
      credentials: "same-origin",
      cache: "no-cache",
      signal: controller ? controller.signal : undefined,
    })
      .then((response) => {
        if (!response || !response.ok) throw new Error("style request failed");
        return response.text();
      })
      .then((css) => {
        clearTimeout(timer);
        if (!css || !css.trim()) throw new Error("empty stylesheet");
        if (findStyle(container)) {
          finish();
          return;
        }
        const style = document.createElement("style");
        style.id = STYLE_ELEMENT_ID;
        style.textContent = css;
        if (container.firstChild) container.insertBefore(style, container.firstChild);
        else container.appendChild(style);
        finish();
      })
      .catch(() => {
        clearTimeout(timer);
        loadLink();
      });
  });
  stylesPromises.set(container, promise);
  return promise;
}

/* Appearance themes ------------------------------------------------------- */

export const APPEARANCE_STORAGE_KEY = "videoloft-panel-appearance";
export const APPEARANCE_SCHEMES = Object.freeze(["system", "light", "dark"]);
export const DEFAULT_APPEARANCE = Object.freeze({
  version: 1,
  theme: "home-assistant",
  scheme: "system",
});

/* Colour maths and theme generation ported from the reference appearance
   module. Tokens are colour data only; no CSS or URLs are ever imported. */

const OKLCH = /^oklch\(([0-9.]+) ([0-9.]+) ([0-9.]+)\)$/;
const HEX = /^#[0-9a-f]{6}$/i;
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const round = (x, n = 4) => Number(x.toFixed(n));

export function toOklch(value) {
  if (typeof value !== "string") throw Error("Invalid colour");
  const m = OKLCH.exec(value);
  if (m) {
    const [L, C, H] = m.slice(1).map(Number);
    if (![L, C, H].every(Number.isFinite) || L < 0 || L > 1 || C < 0 || C > 0.5 || H < 0 || H > 360)
      throw Error("Invalid OKLCH colour");
    return [L, C, H];
  }
  if (!HEX.test(value)) throw Error("Use a hex or OKLCH colour");
  const [r, g, b] = value
    .slice(1)
    .match(/../g)
    .map((x) => parseInt(x, 16) / 255)
    .map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m2 = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m2 - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m2 + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m2 - 0.808675766 * s;
  const C = Math.hypot(A, B);
  const H = C < 1e-4 ? 0 : ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360;
  return [clamp(L, 0, 1), C, H];
}

const oklch = (L, C, H) =>
  `oklch(${round(clamp(L, 0, 1))} ${round(clamp(C, 0, 0.37))} ${round(((H % 360) + 360) % 360, 2)})`;

function shift(value, dL, chroma) {
  const [L, C, H] = toOklch(value);
  return oklch(L + dL, chroma ?? C, H);
}

export function colourRgb(value) {
  const [L, C, H] = toOklch(value);
  const a = C * Math.cos((H * Math.PI) / 180);
  const b = C * Math.sin((H * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const mm = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const ss = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * mm + 0.2309699292 * ss,
    -1.2684380046 * l + 2.6097574011 * mm - 0.3413193965 * ss,
    -0.0041960863 * l - 0.7034186147 * mm + 1.707614701 * ss,
  ].map((x) => clamp(x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055, 0, 1));
}

export function colourHex(value) {
  return (
    "#" +
    colourRgb(value)
      .map((x) => Math.round(x * 255).toString(16).padStart(2, "0"))
      .join("")
  );
}

export function contrast(a, b) {
  const lum = (c) => {
    const v = colourRgb(c).map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
    return v[0] * 0.2126 + v[1] * 0.7152 + v[2] * 0.0722;
  };
  const x = lum(a);
  const y = lum(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

function legible(colour, against, ratio) {
  const backgrounds = Array.isArray(against) ? against : [against];
  const passes = (c) => backgrounds.every((bg) => contrast(c, bg) >= ratio);
  if (passes(colour)) return colour;
  const [L, C, H] = toOklch(colour);
  const up = toOklch(backgrounds[0])[0] < 0.6;
  for (const direction of up ? [1, -1] : [-1, 1]) {
    for (let step = 1; step <= 50; step++) {
      const next = oklch(L + direction * step * 0.02, C, H);
      if (passes(next)) return next;
    }
  }
  const white = Math.min(...backgrounds.map((bg) => contrast("oklch(1 0 0)", bg)));
  const black = Math.min(...backgrounds.map((bg) => contrast("oklch(0 0 0)", bg)));
  return white >= black ? "oklch(1 0 0)" : "oklch(0 0 0)";
}

const onColour = (fill, dark, light) =>
  contrast(fill, dark) >= contrast(fill, light) ? dark : light;

const STATUS = {
  dark: {
    error: "oklch(0.723 0.159 10.3)",
    errorForeground: "oklch(0.805 0.11 10)",
    errorSurface: "oklch(0.24 0.052 10)",
    warning: "oklch(0.784 0.106 75.4)",
    warningForeground: "oklch(0.86 0.11 80)",
    warningSurface: "oklch(0.255 0.042 70)",
    searchMatchBackground: "oklch(0.48 0.09 72)",
    searchMatchForeground: "oklch(0.975 0.008 80)",
    searchMatchActiveBackground: "oklch(0.78 0.135 52)",
    searchMatchActiveForeground: "oklch(0.195 0.03 50)",
  },
  light: {
    error: "oklch(0.6378 0.2373 25.44)",
    errorForeground: "oklch(0.5095 0.2086 28.51)",
    errorSurface: "oklch(0.9538 0.0185 13.38)",
    warning: "oklch(0.7724 0.1728 65.37)",
    warningForeground: "oklch(0.557 0.1583 45.36)",
    warningSurface: "oklch(0.9701 0.0181 78.24)",
    searchMatchBackground: "oklch(0.9104 0.1085 88.53)",
    searchMatchForeground: "oklch(0.2162 0.0283 77.42)",
    searchMatchActiveBackground: "oklch(0.7742 0.1519 74.33)",
    searchMatchActiveForeground: "oklch(0.2162 0.0283 77.42)",
  },
};

function generateVariant(mode, s) {
  const [, , accentHue] = toOklch(s.accent);
  const dark = mode === "dark";
  const d = dark ? 1 : -1;
  const accentFg = onColour(s.accent, s.canvas, dark ? "oklch(0.15 0 0)" : "oklch(1 0 0)");
  const [sL] = toOklch(s.surface);
  return {
    canvas: s.canvas,
    chrome: s.canvas,
    toolbar: s.canvas,
    toolbarForeground: s.text,
    toolbarBorder: shift(s.border, -0.03 * d),
    toolbarControl: dark ? shift(s.border, -0.05) : s.surface,
    toolbarControlForeground: s.text,
    toolbarControlHover: dark ? shift(s.border, -0.006) : shift(s.surface, -0.033),
    surface: s.surface,
    surfaceRaised: shift(s.surface, dark ? 0.02 : -0.009),
    surfaceOverlay: shift(s.surface, dark ? 0.042 : 0),
    text: s.text,
    textMuted: s.textMuted,
    border: s.border,
    input: shift(s.border, 0.05 * d),
    focus: s.accent,
    accent: s.accent,
    accentForeground: accentFg,
    secondary: dark ? shift(s.border, -0.03) : s.sidebar,
    secondaryForeground: s.text,
    muted: dark ? shift(s.surface, 0.018) : s.sidebar,
    mutedForeground: shift(s.textMuted, -0.03 * d),
    placeholder: shift(s.textMuted, dark ? -0.135 : 0),
    secondaryLabel: shift(s.textMuted, dark ? -0.055 : 0),
    iconMuted: shift(s.textMuted, dark ? -0.075 : 0),
    ...STATUS[mode],
    update: s.accent,
    updateForeground: shift(s.accent, 0.11 * d),
    updateSurface: oklch(dark ? 0.255 : 0.925, dark ? 0.052 : 0.024, accentHue),
    accentSurface: oklch(sL + (dark ? 0.1 : -0.045), dark ? 0.044 : 0.02, accentHue),
    accentSurfaceForeground: s.text,
    messageSurface: oklch(sL + (dark ? 0.085 : -0.033), dark ? 0.046 : 0.012, accentHue),
    messageForeground: s.text,
    messageAction: s.accent,
    messageActionForeground: accentFg,
    messageActionHover: shift(s.accent, 0.06 * d),
    codeBackground: shift(s.surface, dark ? -0.008 : 0),
    codeForeground: s.text,
    sidebar: s.sidebar,
    sidebarForeground: shift(s.text, -0.07 * d),
    sidebarMutedForeground: shift(s.textMuted, dark ? -0.065 : 0),
    sidebarControlSurface: shift(s.sidebar, dark ? 0.059 : -0.018),
    sidebarRowHover: shift(s.sidebar, dark ? 0.055 : 0.006),
    sidebarRowActive: dark ? shift(s.sidebar, 0.083) : s.surface,
    sidebarRowSelected: dark ? oklch(toOklch(s.sidebar)[0] + 0.131, 0.048, accentHue) : s.surface,
    sidebarBorder: shift(s.border, -0.056 * d),
    terminalBackground: s.canvas,
    terminalForeground: s.text,
    terminalCursor: s.accent,
    terminalSelection: oklch(sL + (dark ? 0.155 : -0.13), dark ? 0.07 : 0.012, accentHue),
    terminalScrollbar: s.border,
    terminalScrollbarHover: shift(s.border, 0.13 * d),
  };
}

function neutral(mode, hue, c, accent) {
  const o = (L, k, dh = 0) => oklch(L, c * k, hue + dh);
  return mode === "dark"
    ? {
        canvas: o(0.15, 1),
        surface: o(0.18, 1.15),
        sidebar: o(0.131, 0.9),
        text: o(0.935, 0.6, -15),
        textMuted: o(0.735, 1.5, -13),
        border: o(0.268, 1.3),
        accent,
      }
    : {
        canvas: o(0.991, 0.3),
        surface: "oklch(1 0 0)",
        sidebar: o(0.982, 0.45),
        text: o(0.274, 0.6),
        textMuted: o(0.53, 0.9),
        border: o(0.915, 0.5),
        accent,
      };
}

export const SEED_KEYS = Object.freeze(["canvas", "surface", "sidebar", "text", "textMuted", "border", "accent"]);
export const TOKEN_KEYS = Object.freeze([
  "canvas", "chrome", "toolbar", "toolbarForeground", "toolbarBorder", "toolbarControl",
  "toolbarControlForeground", "toolbarControlHover", "surface", "surfaceRaised",
  "surfaceOverlay", "text", "textMuted", "border", "input", "focus", "accent",
  "accentForeground", "secondary", "secondaryForeground", "muted", "mutedForeground",
  "placeholder", "secondaryLabel", "iconMuted", "error", "errorForeground", "errorSurface",
  "warning", "warningForeground", "warningSurface", "update", "updateForeground",
  "updateSurface", "accentSurface", "accentSurfaceForeground", "messageSurface",
  "messageForeground", "messageAction", "messageActionForeground", "messageActionHover",
  "codeBackground", "codeForeground", "searchMatchBackground", "searchMatchForeground",
  "searchMatchActiveBackground", "searchMatchActiveForeground", "sidebar",
  "sidebarForeground", "sidebarMutedForeground", "sidebarControlSurface", "sidebarRowHover",
  "sidebarRowActive", "sidebarRowSelected", "sidebarBorder", "terminalBackground",
  "terminalForeground", "terminalCursor", "terminalSelection", "terminalScrollbar",
  "terminalScrollbarHover",
]);
const TOKEN_SET = new Set(TOKEN_KEYS);

function seedsOf(tokens) {
  return Object.fromEntries(SEED_KEYS.map((key) => [key, tokens[key]]));
}

const variantOf = (file) => ({ ...file });
const built = (id, name, light, dark) =>
  Object.freeze({ version: 1, id, name, builtIn: true, light: Object.freeze(light), dark: Object.freeze(dark) });
const tinted = (id, name, hue, c, darkAccent, lightAccent) =>
  built(
    id,
    name,
    generateVariant("light", neutral("light", hue, c, lightAccent)),
    generateVariant("dark", neutral("dark", hue, c, darkAccent)),
  );
const seeded = (id, name, light, dark) =>
  built(id, name, generateVariant("light", light), generateVariant("dark", dark));

const THEME_FILES = Object.freeze({
  ashLight: {"canvas":"oklch(0.973146 0 0)","chrome":"oklch(0.973146 0 0)","toolbar":"oklch(0.973146 0 0)","toolbarForeground":"oklch(0.273936 0.005477 286.033)","toolbarBorder":"oklch(0.907562 0.004045 286.319)","toolbarControl":"oklch(0.988087 0 0)","toolbarControlForeground":"oklch(0.273936 0.005477 286.033)","toolbarControlHover":"oklch(0.946388 0.001333 286.374)","surface":"oklch(0.988087 0 0)","surfaceRaised":"oklch(0.979129 0 0)","surfaceOverlay":"oklch(0.988087 0 0)","text":"oklch(0.273936 0.005477 286.033)","textMuted":"oklch(0.524253 0.015552 285.851)","border":"oklch(0.907562 0.004045 286.319)","input":"oklch(0.858774 0.005471 286.284)","focus":"oklch(0.487701 0.217531 264.105)","accent":"oklch(0.487701 0.217531 264.105)","accentForeground":"oklch(1 0 0)","secondary":"oklch(0.964154 0 0)","secondaryForeground":"oklch(0.273936 0.005477 286.033)","muted":"oklch(0.964154 0 0)","mutedForeground":"oklch(0.524253 0.015552 285.851)","placeholder":"oklch(0.524253 0.015552 285.851)","secondaryLabel":"oklch(0.524253 0.015552 285.851)","iconMuted":"oklch(0.524253 0.015552 285.851)","error":"oklch(0.637823 0.237287 25.436)","errorForeground":"oklch(0.509494 0.208583 28.513)","errorSurface":"oklch(0.938765 0.018602 13.388)","warning":"oklch(0.772406 0.172798 65.367)","warningForeground":"oklch(0.544718 0.153926 45.693)","warningSurface":"oklch(0.954856 0.019286 80.118)","update":"oklch(0.487701 0.217531 264.105)","updateForeground":"oklch(0.487701 0.217531 264.105)","updateSurface":"oklch(0.910256 0.024049 270.329)","accentSurface":"oklch(0.946388 0.001333 286.374)","accentSurfaceForeground":"oklch(0.210331 0.00586 285.885)","messageSurface":"oklch(0.946388 0.001333 286.374)","messageForeground":"oklch(0.273936 0.005477 286.033)","messageAction":"oklch(0.487701 0.217531 264.105)","messageActionForeground":"oklch(1 0 0)","messageActionHover":"oklch(0.531018 0.195488 264.655)","codeBackground":"oklch(0.988087 0 0)","codeForeground":"oklch(0.273936 0.005477 286.033)","searchMatchBackground":"oklch(0.915 0.11 85)","searchMatchForeground":"oklch(0.216164 0.028283 77.423)","searchMatchActiveBackground":"oklch(0.774202 0.151946 74.331)","searchMatchActiveForeground":"oklch(0.216164 0.028283 77.423)","sidebar":"oklch(0.952131 0 0)","sidebarForeground":"oklch(0.273936 0.005477 286.033)","sidebarMutedForeground":"oklch(0.517254 0.015606 285.842)","sidebarControlSurface":"oklch(0.928255 0.00134 286.373)","sidebarRowHover":"oklch(0.934309 0.001338 286.374)","sidebarRowActive":"oklch(0.979129 0 0)","sidebarRowSelected":"oklch(0.979129 0 0)","sidebarBorder":"oklch(0.907562 0.004045 286.319)","terminalBackground":"oklch(0.973146 0 0)","terminalForeground":"oklch(0.273936 0.005477 286.033)","terminalCursor":"oklch(0.335595 0.045603 253.947)","terminalSelection":"oklch(0.858121 0.011708 252.101)","terminalScrollbar":"oklch(0.860694 0 0)","terminalScrollbarHover":"oklch(0.782604 0 0)"},
  ashDark: {"canvas":"oklch(0.191251 0 0)","chrome":"oklch(0.191251 0 0)","toolbar":"oklch(0.191251 0 0)","toolbarForeground":"oklch(0.970151 0 0)","toolbarBorder":"oklch(0.260325 0 0)","toolbarControl":"oklch(0.222129 0 0)","toolbarControlForeground":"oklch(0.970151 0 0)","toolbarControlHover":"oklch(0.235031 0 0)","surface":"oklch(0.222129 0 0)","surfaceRaised":"oklch(0.222129 0 0)","surfaceOverlay":"oklch(0.222129 0 0)","text":"oklch(0.970151 0 0)","textMuted":"oklch(0.646727 0 0)","border":"oklch(0.260325 0 0)","input":"oklch(0.285017 0 0)","focus":"oklch(0.570912 0.210134 263.99)","accent":"oklch(0.570912 0.210134 263.99)","accentForeground":"oklch(1 0 0)","secondary":"oklch(0.222129 0 0)","secondaryForeground":"oklch(0.970151 0 0)","muted":"oklch(0.222129 0 0)","mutedForeground":"oklch(0.646727 0 0)","placeholder":"oklch(0.646727 0 0)","secondaryLabel":"oklch(0.646727 0 0)","iconMuted":"oklch(0.646727 0 0)","error":"oklch(0.655108 0.221148 23.473)","errorForeground":"oklch(0.702184 0.189226 22.228)","errorSurface":"oklch(0.264404 0.050519 17.197)","warning":"oklch(0.772406 0.172798 65.367)","warningForeground":"oklch(0.829017 0.171221 81.038)","warningSurface":"oklch(0.298932 0.045968 74.96)","update":"oklch(0.570912 0.210134 263.99)","updateForeground":"oklch(0.704 0.158272 253.627)","updateSurface":"oklch(0.267169 0.053934 269.072)","accentSurface":"oklch(0.235031 0 0)","accentSurfaceForeground":"oklch(0.970151 0 0)","messageSurface":"oklch(0.235031 0 0)","messageForeground":"oklch(0.970151 0 0)","messageAction":"oklch(0.570912 0.210134 263.99)","messageActionForeground":"oklch(1 0 0)","messageActionHover":"oklch(0.531035 0.191939 264.104)","codeBackground":"oklch(0.222129 0 0)","codeForeground":"oklch(0.970151 0 0)","searchMatchBackground":"oklch(0.55 0.1 85)","searchMatchForeground":"oklch(0.970151 0 0)","searchMatchActiveBackground":"oklch(0.774202 0.151946 74.331)","searchMatchActiveForeground":"oklch(0.216164 0.028283 77.423)","sidebar":"oklch(0.22645 0 0)","sidebarForeground":"oklch(0.963768 0.005758 264.532)","sidebarMutedForeground":"oklch(0.715474 0 0)","sidebarControlSurface":"oklch(0.26448 0 0)","sidebarRowHover":"oklch(0.293128 0 0)","sidebarRowActive":"oklch(0.325037 0 0)","sidebarRowSelected":"oklch(0.285017 0 0)","sidebarBorder":"oklch(0.28908 0 0)","terminalBackground":"oklch(0.191251 0 0)","terminalForeground":"oklch(0.970151 0 0)","terminalCursor":"oklch(0.842909 0.077305 266.14)","terminalSelection":"oklch(0.386711 0.02514 266.92)","terminalScrollbar":"oklch(0.301184 0 0)","terminalScrollbarHover":"oklch(0.379094 0 0)"},
  auroraLight: {"searchMatchBackground":"#ffde8b","searchMatchForeground":"#21180a","searchMatchActiveBackground":"#eea52b","searchMatchActiveForeground":"#21180a","canvas":"#fcfcfc","chrome":"#fcfcfc","toolbar":"#fcfcfc","toolbarForeground":"#27272a","toolbarBorder":"#e4e4e7","toolbarControl":"#ffffff","toolbarControlForeground":"#27272a","toolbarControlHover":"#f4f4f5","surface":"#ffffff","surfaceRaised":"#fcfcfc","surfaceOverlay":"#ffffff","text":"#27272a","textMuted":"#71717b","border":"#e4e4e7","input":"#d4d4d8","focus":"#1b4ed8","accent":"#1b4ed8","accentForeground":"#ffffff","secondary":"#fafafa","secondaryForeground":"#27272a","muted":"#fafafa","mutedForeground":"#71717b","placeholder":"#71717b","secondaryLabel":"#71717b","iconMuted":"#71717b","error":"#fb2c36","errorForeground":"#c10007","errorSurface":"#fcebec","warning":"#fe9a00","warningForeground":"#bb4d00","warningSurface":"#fcf4e8","update":"#1b4ed8","updateForeground":"#1b4ed8","updateSurface":"#e0e6f7","accentSurface":"#f4f4f5","accentSurfaceForeground":"#18181b","messageSurface":"#f4f4f5","messageForeground":"#27272a","messageAction":"#1b4ed8","messageActionForeground":"#ffffff","messageActionHover":"#3160db","codeBackground":"#ffffff","codeForeground":"#27272a","sidebar":"#fafafa","sidebarForeground":"#27272a","sidebarMutedForeground":"#71717b","sidebarControlSurface":"#f4f4f5","sidebarRowHover":"#fcfcfc","sidebarRowActive":"#ffffff","sidebarRowSelected":"#ffffff","sidebarBorder":"#e4e4e7","terminalBackground":"#fcfcfc","terminalForeground":"#27272a","terminalCursor":"#26384e","terminalSelection":"#d0d6dd","terminalScrollbar":"#d6d6d6","terminalScrollbarHover":"#bdbdbd"},
  auroraDark: {"searchMatchBackground":"#8c6c1f","searchMatchForeground":"#f5f5f5","searchMatchActiveBackground":"#eea52b","searchMatchActiveForeground":"#21180a","canvas":"#000000","chrome":"#000000","toolbar":"#000000","toolbarForeground":"#f5f5f5","toolbarBorder":"#000000","toolbarControl":"#100e16","toolbarControlForeground":"#f5f5f5","toolbarControlHover":"#17141f","surface":"#0e0c14","surfaceRaised":"#100e16","surfaceOverlay":"#0d0b13","text":"#ececec","textMuted":"#8f8f8f","border":"#1c1a24","input":"#26232f","focus":"#7c6cff","accent":"#5b4bb8","accentForeground":"#ffffff","secondary":"#0e0c14","secondaryForeground":"#f5f5f5","muted":"#0e0c14","mutedForeground":"#8f8f8f","placeholder":"#6f6f6f","secondaryLabel":"#8f8f8f","iconMuted":"#7a7a7a","error":"#fb414a","errorForeground":"#ff6467","errorSurface":"#301214","warning":"#fe9a00","warningForeground":"#ffb900","warningSurface":"#312108","update":"#6a5ad0","updateForeground":"#a99bf0","updateSurface":"#15111f","accentSurface":"#15111f","accentSurfaceForeground":"#f5f5f5","messageSurface":"#15111f","messageForeground":"#f5f5f5","messageAction":"#5b4bb8","messageActionForeground":"#ffffff","messageActionHover":"#6a5ad0","codeBackground":"#07060a","codeForeground":"#f5f5f5","sidebar":"#07060a","sidebarForeground":"#e8e8e8","sidebarMutedForeground":"#8f8f8f","sidebarControlSurface":"#0b0a0f","sidebarRowHover":"#0e0c14","sidebarRowActive":"#15111f","sidebarRowSelected":"#15111f","sidebarBorder":"#07060a","terminalBackground":"#07060a","terminalForeground":"#f5f5f5","terminalCursor":"#b4cbff","terminalSelection":"#2a2540","terminalScrollbar":"#222222","terminalScrollbarHover":"#363636"},
  carbonLight: {"canvas":"oklch(0.991069 0 0)","chrome":"oklch(0.991069 0 0)","toolbar":"oklch(0.991069 0 0)","toolbarForeground":"oklch(0.273936 0.005477 286.033)","toolbarBorder":"oklch(0.919729 0.004032 286.32)","toolbarControl":"oklch(1 0 0)","toolbarControlForeground":"oklch(0.273936 0.005477 286.033)","toolbarControlHover":"oklch(0.967434 0.001326 286.375)","surface":"oklch(1 0 0)","surfaceRaised":"oklch(0.991069 0 0)","surfaceOverlay":"oklch(1 0 0)","text":"oklch(0.273936 0.005477 286.033)","textMuted":"oklch(0.552018 0.015347 285.886)","border":"oklch(0.919729 0.004032 286.32)","input":"oklch(0.871108 0.005451 286.286)","focus":"oklch(0.487701 0.217531 264.105)","accent":"oklch(0.487701 0.217531 264.105)","accentForeground":"oklch(1 0 0)","secondary":"oklch(0.985104 0 0)","secondaryForeground":"oklch(0.273936 0.005477 286.033)","muted":"oklch(0.985104 0 0)","mutedForeground":"oklch(0.552018 0.015347 285.886)","placeholder":"oklch(0.552018 0.015347 285.886)","secondaryLabel":"oklch(0.552018 0.015347 285.886)","iconMuted":"oklch(0.552018 0.015347 285.886)","error":"oklch(0.637823 0.237287 25.436)","errorForeground":"oklch(0.509494 0.208583 28.513)","errorSurface":"oklch(0.953832 0.018524 13.379)","warning":"oklch(0.772406 0.172798 65.367)","warningForeground":"oklch(0.557046 0.158291 45.359)","warningSurface":"oklch(0.970123 0.018056 78.243)","update":"oklch(0.487701 0.217531 264.105)","updateForeground":"oklch(0.487701 0.217531 264.105)","updateSurface":"oklch(0.92544 0.023947 270.334)","accentSurface":"oklch(0.967434 0.001326 286.375)","accentSurfaceForeground":"oklch(0.210331 0.00586 285.885)","messageSurface":"oklch(0.967434 0.001326 286.375)","messageForeground":"oklch(0.273936 0.005477 286.033)","messageAction":"oklch(0.487701 0.217531 264.105)","messageActionForeground":"oklch(1 0 0)","messageActionHover":"oklch(0.531018 0.195488 264.655)","codeBackground":"oklch(1 0 0)","codeForeground":"oklch(0.273936 0.005477 286.033)","searchMatchBackground":"oklch(0.910441 0.108498 88.529)","searchMatchForeground":"oklch(0.216164 0.028283 77.423)","searchMatchActiveBackground":"oklch(0.774202 0.151946 74.331)","searchMatchActiveForeground":"oklch(0.216164 0.028283 77.423)","sidebar":"oklch(0.985104 0 0)","sidebarForeground":"oklch(0.273936 0.005477 286.033)","sidebarMutedForeground":"oklch(0.552018 0.015347 285.886)","sidebarControlSurface":"oklch(0.967434 0.001326 286.375)","sidebarRowHover":"oklch(0.991069 0 0)","sidebarRowActive":"oklch(1 0 0)","sidebarRowSelected":"oklch(1 0 0)","sidebarBorder":"oklch(0.919729 0.004032 286.32)","terminalBackground":"oklch(0.991069 0 0)","terminalForeground":"oklch(0.273936 0.005477 286.033)","terminalCursor":"oklch(0.335595 0.045603 253.947)","terminalSelection":"oklch(0.873532 0.011656 252.099)","terminalScrollbar":"oklch(0.876096 0 0)","terminalScrollbarHover":"oklch(0.798372 0 0)"},
  carbonDark: {"canvas":"oklch(0 0 0)","chrome":"oklch(0.144788 0 0)","toolbar":"oklch(0.144788 0 0)","toolbarForeground":"oklch(0.970151 0 0)","toolbarBorder":"oklch(0.213423 0 0)","toolbarControl":"oklch(0.177638 0 0)","toolbarControlForeground":"oklch(0.970151 0 0)","toolbarControlHover":"oklch(0.191251 0 0)","surface":"oklch(0.177638 0 0)","surfaceRaised":"oklch(0.177638 0 0)","surfaceOverlay":"oklch(0.177638 0 0)","text":"oklch(0.970151 0 0)","textMuted":"oklch(0.603247 0 0)","border":"oklch(0.213423 0 0)","input":"oklch(0.235031 0 0)","focus":"oklch(0.570912 0.210134 263.99)","accent":"oklch(0.570912 0.210134 263.99)","accentForeground":"oklch(1 0 0)","secondary":"oklch(0.177638 0 0)","secondaryForeground":"oklch(0.970151 0 0)","muted":"oklch(0.177638 0 0)","mutedForeground":"oklch(0.603247 0 0)","placeholder":"oklch(0.603247 0 0)","secondaryLabel":"oklch(0.603247 0 0)","iconMuted":"oklch(0.603247 0 0)","error":"oklch(0.655108 0.221148 23.473)","errorForeground":"oklch(0.702184 0.189226 22.228)","errorSurface":"oklch(0.22916 0.048994 17.612)","warning":"oklch(0.772406 0.172798 65.367)","warningForeground":"oklch(0.829017 0.171221 81.038)","warningSurface":"oklch(0.261724 0.045129 75.465)","update":"oklch(0.570912 0.210134 263.99)","updateForeground":"oklch(0.704 0.158272 253.627)","updateSurface":"oklch(0.228194 0.050378 267.415)","accentSurface":"oklch(0.191251 0 0)","accentSurfaceForeground":"oklch(0.970151 0 0)","messageSurface":"oklch(0.191251 0 0)","messageForeground":"oklch(0.970151 0 0)","messageAction":"oklch(0.570912 0.210134 263.99)","messageActionForeground":"oklch(1 0 0)","messageActionHover":"oklch(0.531035 0.191939 264.104)","codeBackground":"oklch(0.177638 0 0)","codeForeground":"oklch(0.970151 0 0)","searchMatchBackground":"oklch(0.549168 0.09987 84.95)","searchMatchForeground":"oklch(0.970151 0 0)","searchMatchActiveBackground":"oklch(0.774202 0.151946 74.331)","searchMatchActiveForeground":"oklch(0.216164 0.028283 77.423)","sidebar":"oklch(0 0 0)","sidebarForeground":"oklch(0.963768 0.005758 264.532)","sidebarMutedForeground":"oklch(0.715474 0 0)","sidebarControlSurface":"oklch(0.144788 0 0)","sidebarRowHover":"oklch(0.186741 0 0)","sidebarRowActive":"oklch(0.221039 0.001537 197.045)","sidebarRowSelected":"oklch(0.177638 0 0)","sidebarBorder":"oklch(0.191251 0 0)","terminalBackground":"oklch(0.144788 0 0)","terminalForeground":"oklch(0.970151 0 0)","terminalCursor":"oklch(0.842909 0.077305 266.14)","terminalSelection":"oklch(0.348185 0.024175 265.624)","terminalScrollbar":"oklch(0.251965 0 0)","terminalScrollbarHover":"oklch(0.33289 0 0)"},
  orchidDark: {"canvas":"oklch(0.22813 0.020366 307.469)","chrome":"oklch(0.22813 0.020366 307.469)","toolbar":"oklch(0.22813 0.020366 307.469)","toolbarForeground":"oklch(0.980735 0.004092 301.426)","toolbarBorder":"oklch(0.266943 0.015262 302.425)","toolbarControl":"oklch(0.313674 0.030572 310.061)","toolbarControlForeground":"oklch(0.848252 0.038248 307.961)","toolbarControlHover":"oklch(0.364912 0.050794 308.491)","surface":"oklch(0.267101 0.02016 311.799)","surfaceRaised":"oklch(0.279864 0.021572 309.532)","surfaceOverlay":"oklch(0.154761 0.01316 338.901)","text":"oklch(0.980735 0.004092 301.426)","textMuted":"oklch(0.880303 0.03077 342.696)","border":"oklch(0.266943 0.015262 302.425)","input":"oklch(0.266817 0.02897 344.461)","focus":"oklch(0.591646 0.217985 0.584)","accent":"oklch(0.460685 0.185347 4.099)","accentForeground":"oklch(0.901233 0.057189 343.694)","secondary":"oklch(0.313674 0.030572 310.061)","secondaryForeground":"oklch(0.848252 0.038248 307.961)","muted":"oklch(0.360924 0.021469 316.83)","mutedForeground":"oklch(0.880303 0.03077 342.696)","placeholder":"oklch(0.657087 0.028226 307.985)","secondaryLabel":"oklch(0.880303 0.03077 342.696)","iconMuted":"oklch(0.848252 0.038248 307.961)","error":"oklch(0.458704 0.169677 3.815)","errorForeground":"oklch(0.901233 0.057189 343.694)","errorSurface":"oklch(0.259022 0.04799 340.062)","warning":"oklch(0.76859 0.164659 70.08)","warningForeground":"oklch(0.836861 0.164422 84.429)","warningSurface":"oklch(0.321706 0.036256 60.806)","update":"oklch(0.460685 0.185347 4.099)","updateForeground":"oklch(0.901233 0.057189 343.694)","updateSurface":"oklch(0.256077 0.063004 342.914)","accentSurface":"oklch(0.364912 0.050794 308.491)","accentSurfaceForeground":"oklch(0.964695 0.009139 341.803)","messageSurface":"oklch(0.273791 0.025541 309.079)","messageForeground":"oklch(0.949872 0.021269 306.838)","messageAction":"oklch(0.460685 0.185347 4.099)","messageActionForeground":"oklch(0.901233 0.057189 343.694)","messageActionHover":"oklch(0.458754 0.184639 3.857)","codeBackground":"oklch(0.22813 0.020366 307.469)","codeForeground":"oklch(0.848703 0.064239 306.645)","searchMatchBackground":"oklch(0.55 0.1 85)","searchMatchForeground":"oklch(0.970151 0 0)","searchMatchActiveBackground":"oklch(0.774202 0.151946 74.331)","searchMatchActiveForeground":"oklch(0.216164 0.028283 77.423)","sidebar":"oklch(0.185778 0.019368 322.159)","sidebarForeground":"oklch(0.967434 0.001326 286.375)","sidebarMutedForeground":"oklch(0.880303 0.03077 342.696)","sidebarControlSurface":"oklch(0.23366 0.026081 338.196)","sidebarRowHover":"oklch(0.23366 0.026081 338.196)","sidebarRowActive":"oklch(0.23366 0.026081 338.196)","sidebarRowSelected":"oklch(0.23366 0.026081 338.196)","sidebarBorder":"oklch(0.269132 0.030766 351.067)","terminalBackground":"oklch(0.22813 0.020366 307.469)","terminalForeground":"oklch(0.980735 0.004092 301.426)","terminalCursor":"oklch(0.591646 0.217985 0.584)","terminalSelection":"oklch(0.313674 0.030572 310.061)","terminalScrollbar":"oklch(0.266817 0.02897 344.461)","terminalScrollbarHover":"oklch(0.360924 0.021469 316.83)"},
  darkPurps: {"canvas":"oklch(0.15 0.019 295)","chrome":"oklch(0.15 0.019 295)","toolbar":"oklch(0.15 0.019 295)","toolbarForeground":"oklch(0.935 0.012 280)","toolbarBorder":"oklch(0.238 0.021 295)","toolbarControl":"oklch(0.218 0.021 295)","toolbarControlForeground":"oklch(0.9 0.016 280)","toolbarControlHover":"oklch(0.262 0.026 295)","surface":"oklch(0.18 0.022 295)","surfaceRaised":"oklch(0.2 0.025 295)","surfaceOverlay":"oklch(0.222 0.027 295)","text":"oklch(0.935 0.012 280)","textMuted":"oklch(0.735 0.03 282)","border":"oklch(0.268 0.025 295)","input":"oklch(0.318 0.029 295)","focus":"oklch(0.719 0.132 264.2)","accent":"oklch(0.719 0.132 264.2)","accentForeground":"oklch(0.15 0.019 295)","secondary":"oklch(0.238 0.024 295)","secondaryForeground":"oklch(0.945 0.011 280)","muted":"oklch(0.198 0.019 295)","mutedForeground":"oklch(0.705 0.028 282)","placeholder":"oklch(0.6 0.024 284)","secondaryLabel":"oklch(0.68 0.028 284)","iconMuted":"oklch(0.66 0.026 284)","error":"oklch(0.723 0.159 10.3)","errorForeground":"oklch(0.805 0.11 10)","errorSurface":"oklch(0.24 0.052 10)","warning":"oklch(0.784 0.106 75.4)","warningForeground":"oklch(0.86 0.11 80)","warningSurface":"oklch(0.255 0.042 70)","update":"oklch(0.719 0.132 264.2)","updateForeground":"oklch(0.83 0.072 264)","updateSurface":"oklch(0.255 0.052 266)","accentSurface":"oklch(0.282 0.044 282)","accentSurfaceForeground":"oklch(0.955 0.012 275)","messageSurface":"oklch(0.265 0.046 292)","messageForeground":"oklch(0.955 0.011 280)","messageAction":"oklch(0.719 0.132 264.2)","messageActionForeground":"oklch(0.15 0.019 295)","messageActionHover":"oklch(0.78 0.11 266)","codeBackground":"oklch(0.172 0.021 295)","codeForeground":"oklch(0.92 0.014 280)","searchMatchBackground":"oklch(0.48 0.09 72)","searchMatchForeground":"oklch(0.975 0.008 80)","searchMatchActiveBackground":"oklch(0.78 0.135 52)","searchMatchActiveForeground":"oklch(0.195 0.03 50)","sidebar":"oklch(0.131 0.017 295)","sidebarForeground":"oklch(0.865 0.018 280)","sidebarMutedForeground":"oklch(0.67 0.026 284)","sidebarControlSurface":"oklch(0.19 0.019 295)","sidebarRowHover":"oklch(0.186 0.021 295)","sidebarRowActive":"oklch(0.214 0.03 288)","sidebarRowSelected":"oklch(0.262 0.048 272)","sidebarBorder":"oklch(0.212 0.019 295)","terminalBackground":"oklch(0.15 0.019 295)","terminalForeground":"oklch(0.92 0.014 280)","terminalCursor":"oklch(0.719 0.132 264.2)","terminalSelection":"oklch(0.335 0.07 270)","terminalScrollbar":"oklch(0.272 0.02 295)","terminalScrollbarHover":"oklch(0.4 0.024 295)"},
});

const PRESETS = Object.freeze([
  built("carbon", "Carbon", variantOf(THEME_FILES.carbonLight), variantOf(THEME_FILES.carbonDark)),
  built("ash", "Ash", variantOf(THEME_FILES.ashLight), variantOf(THEME_FILES.ashDark)),
  built("aurora", "Aurora", variantOf(THEME_FILES.auroraLight), variantOf(THEME_FILES.auroraDark)),
  built(
    "orchid",
    "Orchid",
    generateVariant("light", neutral("light", 320, 0.03, "oklch(0.52 0.19 358)")),
    variantOf(THEME_FILES.orchidDark),
  ),
  built(
    "dark-purps",
    "Dark Purps",
    generateVariant("light", neutral("light", 295, 0.025, "oklch(0.5 0.17 272)")),
    variantOf(THEME_FILES.darkPurps),
  ),
  tinted("grove", "Grove", 165, 0.02, "oklch(0.8 0.13 158)", "oklch(0.5 0.12 158)"),
  tinted("ocean", "Ocean", 230, 0.022, "oklch(0.8 0.11 225)", "oklch(0.52 0.13 238)"),
  tinted("ember", "Ember", 50, 0.016, "oklch(0.76 0.14 52)", "oklch(0.58 0.16 45)"),
  tinted("iris", "Iris", 300, 0.026, "oklch(0.78 0.13 305)", "oklch(0.52 0.19 300)"),
  tinted("orchid-night", "Orchid Night", 298, 0.028, "oklch(0.76 0.15 340)", "oklch(0.53 0.2 345)"),
  tinted("graphite", "Graphite", 0, 0, "oklch(0.93 0 0)", "oklch(0.27 0 0)"),
  seeded(
    "tokyo-night",
    "Tokyo Night",
    { canvas: "#e1e2e7", surface: "#e9e9ed", sidebar: "#d0d5e3", text: "#3760bf", textMuted: "#6172b0", border: "#c4c8da", accent: "#2e7de9" },
    { canvas: "#1a1b26", surface: "#1f2335", sidebar: "#16161e", text: "#c0caf5", textMuted: "#a9b1d6", border: "#292e42", accent: "#7aa2f7" },
  ),
  seeded(
    "dracula",
    "Dracula",
    { canvas: "#fffbeb", surface: "#fffdf5", sidebar: "#f5f0dc", text: "#1f1f1f", textMuted: "#6c664b", border: "#dedccf", accent: "#644ac9" },
    { canvas: "#282a36", surface: "#2e303e", sidebar: "#21222c", text: "#f8f8f2", textMuted: "#a4abc9", border: "#44475a", accent: "#bd93f9" },
  ),
  seeded(
    "catppuccin",
    "Catppuccin",
    { canvas: "#eff1f5", surface: "#f5f6f9", sidebar: "#e6e9ef", text: "#4c4f69", textMuted: "#6c6f85", border: "#ccd0da", accent: "#8839ef" },
    { canvas: "#1e1e2e", surface: "#24273a", sidebar: "#181825", text: "#cdd6f4", textMuted: "#a6adc8", border: "#45475a", accent: "#cba6f7" },
  ),
]);

/**
 * Built-in appearance families. "Home Assistant" is the default and has no
 * palette of its own: it follows the active Home Assistant theme. The other
 * families provide built-in light/dark token sets.
 */
export const APPEARANCE_THEMES = Object.freeze([
  Object.freeze({ id: "home-assistant", name: "Home Assistant", ha: true }),
  ...PRESETS,
]);

const BUILTIN_BY_ID = new Map(APPEARANCE_THEMES.map((item) => [item.id, item]));
const MAX_CUSTOM = 20;
const FONT_CHOICES = Object.freeze(["geist", "system"]);
const ICON_SET_CHOICES = Object.freeze(["phosphor", "classic"]);
export const CONTRAST_RANGE = Object.freeze([0.5, 1.5]);
export const GLASS_RANGE = Object.freeze([0.6, 1]);
export const FONT_CHOICES_EXPORT = FONT_CHOICES;
export const ICON_SET_CHOICES_EXPORT = ICON_SET_CHOICES;

const pick = (list, value, fallback) => (list.includes(value) ? value : fallback);
const within = ([lo, hi], value, fallback) =>
  Number.isFinite(value) ? clamp(value, lo, hi) : fallback;

function cleanVariant(colours) {
  const out = {};
  for (const [key, value] of Object.entries(colours || {})) {
    if (!TOKEN_SET.has(key)) continue;
    toOklch(value);
    out[key] = value.toLowerCase();
  }
  return out;
}

function completeVariant(mode, partial) {
  const missing = SEED_KEYS.filter((key) => !partial[key]);
  if (missing.length) throw Error(`The ${mode} variant needs ${missing.join(", ")} colours.`);
  return { ...generateVariant(mode, seedsOf(partial)), ...partial };
}

function checkReadable(mode, v) {
  for (const bg of ["canvas", "surface"]) {
    if (contrast(v[bg], v.text) < 4.5)
      throw Error(`${mode}: text needs at least 4.5:1 contrast against ${bg}.`);
    if (contrast(v[bg], v.textMuted) < 3)
      throw Error(`${mode}: muted text needs at least 3:1 contrast against ${bg}.`);
  }
}

const slug = (name) =>
  name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 32) || "theme";

function counterpart(mode, tokens) {
  const [, c, hue] = toOklch(tokens.canvas);
  const [, , surfaceHue] = toOklch(tokens.surface);
  const [aL, aC, aH] = toOklch(tokens.accent);
  const accent = oklch(mode === "dark" ? Math.max(aL, 0.7) : Math.min(aL, 0.55), aC, aH);
  return generateVariant(mode, neutral(mode, c > 0.004 ? hue : surfaceHue, clamp(c, 0.004, 0.03), accent));
}

/** Validate a v1 theme file ({appearance, colors}) or a {light, dark} family. */
export function validateTheme(input) {
  if (!input || input.version !== 1 || typeof input.name !== "string" || !input.name.trim() || input.name.length > 40)
    throw Error("Use a version 1 theme with a name of up to 40 characters.");
  const name = input.name.trim();
  const variants = {};
  if (input.colors && (input.appearance === "light" || input.appearance === "dark")) {
    variants[input.appearance] = cleanVariant(input.colors);
  } else {
    for (const mode of ["light", "dark"]) {
      const raw = input[mode]?.colors || input[mode];
      if (!raw) continue;
      variants[mode] = cleanVariant(raw);
    }
  }
  if (!variants.light && !variants.dark) throw Error("The theme has no light or dark colours.");
  for (const mode of ["light", "dark"]) {
    if (variants[mode]) variants[mode] = completeVariant(mode, variants[mode]);
  }
  for (const mode of ["light", "dark"]) {
    if (!variants[mode]) variants[mode] = counterpart(mode, variants[mode === "dark" ? "light" : "dark"]);
  }
  for (const mode of ["light", "dark"]) checkReadable(mode, variants[mode]);
  const id = typeof input.id === "string" && /^[a-z0-9-]{1,40}$/.test(input.id) ? input.id : slug(name);
  return { version: 1, id, name, light: variants.light, dark: variants.dark };
}

function customId(name, taken) {
  const base = `custom-${slug(name)}`;
  let id = base;
  for (let n = 2; taken.has(id); n += 1) id = `${base}-${n}`;
  return id;
}

export function exportTheme(theme) {
  return { version: 1, id: theme.id, name: theme.name, light: { ...theme.light }, dark: { ...theme.dark } };
}

function storageOrNull(storage) {
  if (storage) return storage;
  try {
    if (typeof localStorage !== "undefined") return localStorage;
  } catch {
    // Storage can be blocked in privacy modes; appearance stays in memory.
  }
  return null;
}

function normalizeCustoms(list) {
  const customs = [];
  const taken = new Set(APPEARANCE_THEMES.map((item) => item.id));
  for (const source of (Array.isArray(list) ? list : []).slice(0, MAX_CUSTOM)) {
    try {
      const theme = validateTheme(source);
      if (taken.has(theme.id)) continue;
      taken.add(theme.id);
      customs.push({ ...theme, builtIn: false });
    } catch {
      // Skip invalid local entries.
    }
  }
  return customs;
}

/**
 * @param {{version?:number, theme?:string, scheme?:string, contrast?:number,
 *   glass?:number, font?:string, iconSet?:string, customs?:Array}} value
 */
export function normalizeAppearance(value) {
  if (!value || typeof value !== "object") {
    return {
      version: 1,
      theme: "home-assistant",
      scheme: "system",
      contrast: 1,
      glass: 0.9,
      font: "geist",
      iconSet: "phosphor",
      customs: [],
    };
  }
  const customs = normalizeCustoms(value.customs);
  const wanted = value.theme;
  const known = BUILTIN_BY_ID.has(wanted) || customs.some((item) => item.id === wanted);
  const theme = known ? wanted : "home-assistant";
  const scheme = APPEARANCE_SCHEMES.includes(value.scheme) ? value.scheme : "system";
  return {
    version: 1,
    theme,
    scheme,
    contrast: round(within(CONTRAST_RANGE, value.contrast, 1), 2),
    glass: round(within(GLASS_RANGE, value.glass, 0.9), 2),
    font: pick(FONT_CHOICES, value.font, "geist"),
    iconSet: pick(ICON_SET_CHOICES, value.iconSet, "phosphor"),
    customs,
  };
}

export function loadAppearance(storage) {
  const store = storageOrNull(storage);
  if (!store) return normalizeAppearance(DEFAULT_APPEARANCE);
  try {
    const raw = store.getItem(APPEARANCE_STORAGE_KEY);
    if (!raw) return normalizeAppearance(DEFAULT_APPEARANCE);
    return normalizeAppearance(JSON.parse(raw));
  } catch {
    return normalizeAppearance(DEFAULT_APPEARANCE);
  }
}

export function saveAppearance(value, storage) {
  const normalized = normalizeAppearance({ ...DEFAULT_APPEARANCE, ...value });
  const store = storageOrNull(storage);
  if (store) {
    try {
      store.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify(normalized));
    } catch {
      // Ignore quota/privacy failures; the in-memory choice still applies.
    }
  }
  return normalized;
}

function themesFor(appearance) {
  return [...APPEARANCE_THEMES, ...(appearance.customs || [])];
}

function selectedThemeFor(appearance) {
  const all = themesFor(appearance);
  return all.find((theme) => theme.id === appearance.theme) || BUILTIN_BY_ID.get("home-assistant");
}

function resolveVariant(theme, mode, amount = 1) {
  const v = { ...theme[mode] };
  if (amount !== 1) {
    const [textL] = toOklch(v.text);
    const [canvasL] = toOklch(v.canvas);
    const keys = [
      "border", "input", "toolbarBorder", "sidebarBorder", "textMuted", "mutedForeground",
      "placeholder", "secondaryLabel", "iconMuted", "sidebarMutedForeground",
    ];
    for (const key of keys) {
      if (!v[key]) continue;
      const [L, C, H] = toOklch(v[key]);
      const target = amount > 1 ? textL : canvasL;
      v[key] = oklch(L + (target - L) * Math.abs(amount - 1) * 0.5, C, H);
    }
  }
  const accentText = legible(v.accent, v.surface, 4.5);
  const errorForeground = legible(v.errorForeground, [v.surface, v.errorSurface], 4.5);
  const warningForeground = legible(v.warningForeground, [v.surface, v.warningSurface], 4.5);
  const resolved = {
    ...v,
    accentText,
    accentTextForeground: onColour(accentText, "oklch(0.15 0 0)", "oklch(1 0 0)"),
    errorForeground,
    warningForeground,
  };
  return {
    ...resolved,
    // Convenience aliases kept for component code.
    bg: resolved.canvas,
    muted: resolved.textMuted,
    strong: resolved.input,
    accent: resolved.accentText,
    onAccent: resolved.accentTextForeground,
  };
}

/**
 * @param {{theme?:string, scheme?:string, contrast?:number, glass?:number}} value
 * @param {boolean} prefersDark
 */
export function resolveAppearance(value, prefersDark) {
  const normalized = normalizeAppearance(value);
  const item = selectedThemeFor(normalized);
  if (!item || item.ha) {
    return {
      id: "home-assistant",
      name: "Home Assistant",
      ha: true,
      mode: null,
      variant: null,
      tokens: null,
      scheme: normalized.scheme,
      appearance: normalized,
    };
  }
  const mode =
    normalized.scheme === "light" || normalized.scheme === "dark"
      ? normalized.scheme
      : prefersDark
        ? "dark"
        : "light";
  const tokens = resolveVariant(item, mode, normalized.contrast);
  return {
    id: item.id,
    name: item.name,
    ha: false,
    mode,
    variant: tokens,
    tokens,
    scheme: normalized.scheme,
    appearance: normalized,
  };
}

/** Custom properties cleared when returning to the Home Assistant theme. */
const THEME_PROPERTIES = Object.freeze([
  "--vl-bg",
  "--vl-surface",
  "--vl-surface-2",
  "--vl-surface-3",
  "--vl-float-solid",
  "--vl-float",
  "--vl-sidebar",
  "--vl-sidebar-line",
  "--vl-sidebar-hover",
  "--vl-sidebar-selected",
  "--vl-text",
  "--vl-text-2",
  "--vl-text-3",
  "--vl-line",
  "--vl-line-soft",
  "--vl-line-strong",
  "--vl-hover",
  "--vl-press",
  "--vl-select",
  "--vl-accent",
  "--vl-accent-soft",
  "--vl-on-accent",
  "--vl-input",
  "--vl-scrim",
  "--vl-success",
  "--vl-warning",
  "--vl-warning-text",
  "--vl-warning-surface",
  "--vl-error",
  "--vl-error-text",
  "--vl-error-surface",
  "--vl-live",
  "--vl-live-surface",
  "--vl-glass",
  "--vl-success-surface",
  "--primary-background-color",
  "--secondary-background-color",
  "--card-background-color",
  "--ha-card-background",
  "--primary-text-color",
  "--secondary-text-color",
  "--disabled-text-color",
  "--divider-color",
  "--ha-card-border-color",
  "--primary-color",
  "--accent-color",
  "--text-primary-color",
  "--error-color",
  "--warning-color",
  "--success-color",
  "--dialog-backdrop-color",
  "--code-editor-background-color",
  "--ha-card-box-shadow",
]);

/**
 * Apply an appearance choice to the panel root. For the Home Assistant theme
 * every override is removed and the data attribute is reset so HA CSS variables
 * cascade normally; for built-in themes the full token set is written and
 * bridged onto HA variable names for the Events/Automations/Live views.
 */
export function applyAppearance(root, value, prefersDark = false) {
  if (!root || !root.style) return resolveAppearance(value, prefersDark);
  const resolved = resolveAppearance(value, prefersDark);
  const appearance = resolved.appearance;
  setIconSet(appearance.iconSet);
  root.dataset.vlIconSet = appearance.iconSet;
  root.dataset.vlFont = appearance.font;
  if (resolved.ha) {
    for (const property of THEME_PROPERTIES) root.style.removeProperty(property);
    root.style.removeProperty("color-scheme");
    root.dataset.vlTheme = "home-assistant";
    delete root.dataset.vlMode;
    return resolved;
  }
  const v = resolved.tokens;
  const light = resolved.mode === "light";
  const props = {
    "--vl-bg": v.canvas,
    "--vl-surface": v.surface,
    "--vl-surface-2": `color-mix(in oklab, ${v.surface} ${light ? "96.5" : "96"}%, ${v.text})`,
    "--vl-surface-3": `color-mix(in oklab, ${v.surface} ${light ? "92" : "91"}%, ${v.text})`,
    "--vl-float-solid": v.surfaceOverlay,
    "--vl-float": `color-mix(in oklab, ${v.surfaceOverlay} calc(var(--vl-glass, ${appearance.glass}) * 100%), transparent)`,
    "--vl-sidebar": v.sidebar,
    "--vl-sidebar-line": v.sidebarBorder,
    "--vl-sidebar-hover": v.sidebarRowHover,
    "--vl-sidebar-selected": v.sidebarRowSelected,
    "--vl-text": v.text,
    "--vl-text-2": v.textMuted,
    "--vl-text-3": v.placeholder,
    "--vl-line": v.border,
    "--vl-line-strong": v.input,
    "--vl-accent": v.accentText,
    "--vl-on-accent": v.accentTextForeground,
    "--vl-accent-soft": `color-mix(in oklab, ${v.accentText} 16%, transparent)`,
    "--vl-input": light ? v.surface : `color-mix(in oklab, ${v.canvas} 97.5%, ${v.text})`,
    "--vl-scrim": light ? "rgb(10 12 18 / 38%)" : "rgb(0 0 0 / 62%)",
    "--vl-warning": v.warning,
    "--vl-warning-text": v.warningForeground,
    "--vl-warning-surface": v.warningSurface,
    "--vl-error": v.error,
    "--vl-error-text": v.errorForeground,
    "--vl-error-surface": v.errorSurface,
    "--vl-success": `color-mix(in oklab, oklch(0.74 0.18 152) 76%, ${v.text})`,
    "--vl-success-surface": `color-mix(in oklab, ${v.success || "oklch(0.74 0.18 152)"} 16%, transparent)`,
    "--vl-glass": String(appearance.glass),
    "--primary-background-color": "var(--vl-bg)",
    "--secondary-background-color": "var(--vl-surface-2)",
    "--card-background-color": "var(--vl-surface)",
    "--ha-card-background": "var(--vl-surface)",
    "--primary-text-color": "var(--vl-text)",
    "--secondary-text-color": "var(--vl-text-2)",
    "--disabled-text-color": "var(--vl-text-3)",
    "--divider-color": "var(--vl-line)",
    "--ha-card-border-color": "var(--vl-line)",
    "--primary-color": "var(--vl-accent)",
    "--accent-color": "var(--vl-accent)",
    "--text-primary-color": "var(--vl-on-accent)",
    "--error-color": "var(--vl-error)",
    "--warning-color": "var(--vl-warning)",
    "--success-color": "var(--vl-success)",
    "--dialog-backdrop-color": "var(--vl-scrim)",
    "--code-editor-background-color": "var(--vl-surface-2)",
    "--ha-card-box-shadow": "var(--vl-shadow)",
  };
  for (const [property, propertyValue] of Object.entries(props)) {
    root.style.setProperty(property, propertyValue);
  }
  root.style.colorScheme = resolved.mode;
  root.dataset.vlTheme = resolved.id;
  root.dataset.vlMode = resolved.mode;
  return resolved;
}

export function themesOf(appearance) {
  return themesFor(normalizeAppearance(appearance));
}

export function selectedTheme(appearance) {
  const normalized = normalizeAppearance(appearance);
  return selectedThemeFor(normalized);
}

export { customId, slug };

/* Inline SVG icons -------------------------------------------------------- */

const SVG_NS = "http://www.w3.org/2000/svg";
let activeIconSet = "phosphor";

export function setIconSet(name) {
  activeIconSet = name === "classic" ? "classic" : "phosphor";
}

export function getIconSet() {
  return activeIconSet;
}

// Phosphor Icons (MIT), regular weight, inner markup only. See
// THIRD_PARTY_NOTICES.md for the licence notice; no external assets are fetched.
const PHOSPHOR_ICONS = {
  "menu": "<path d=\"M216,40H40A16,16,0,0,0,24,56V200a16,16,0,0,0,16,16H216a16,16,0,0,0,16-16V56A16,16,0,0,0,216,40ZM40,56H80V200H40ZM216,200H96V56H216V200Z\"/>",
  "sidebar": "<path d=\"M216,40H40A16,16,0,0,0,24,56V200a16,16,0,0,0,16,16H216a16,16,0,0,0,16-16V56A16,16,0,0,0,216,40ZM40,56H80V200H40ZM216,200H96V56H216V200Z\"/>",
  "list": "<path d=\"M224,128a8,8,0,0,1-8,8H40a8,8,0,0,1,0-16H216A8,8,0,0,1,224,128ZM40,72H216a8,8,0,0,0,0-16H40a8,8,0,0,0,0,16ZM216,184H40a8,8,0,0,0,0,16H216a8,8,0,0,0,0-16Z\"/>",
  "refresh": "<path d=\"M224,48V96a8,8,0,0,1-8,8H168a8,8,0,0,1,0-16h28.69L182.06,73.37a79.56,79.56,0,0,0-56.13-23.43h-.45A79.52,79.52,0,0,0,69.59,72.71,8,8,0,0,1,58.41,61.27a96,96,0,0,1,135,.79L208,76.69V48a8,8,0,0,1,16,0ZM186.41,183.29a80,80,0,0,1-112.47-.66L59.31,168H88a8,8,0,0,0,0-16H40a8,8,0,0,0-8,8v48a8,8,0,0,0,16,0V179.31l14.63,14.63A95.43,95.43,0,0,0,130,222.06h.53a95.36,95.36,0,0,0,67.07-27.33,8,8,0,0,0-11.18-11.44Z\"/>",
  "retry": "<path d=\"M240,56v48a8,8,0,0,1-8,8H184a8,8,0,0,1,0-16H211.4L184.81,71.64l-.25-.24a80,80,0,1,0-1.67,114.78,8,8,0,0,1,11,11.63A95.44,95.44,0,0,1,128,224h-1.32A96,96,0,1,1,195.75,60L224,85.8V56a8,8,0,1,1,16,0Z\"/>",
  "reset": "<path d=\"M224,128a96,96,0,0,1-94.71,96H128A95.38,95.38,0,0,1,62.1,197.8a8,8,0,0,1,11-11.63A80,80,0,1,0,71.43,71.39a3.07,3.07,0,0,1-.26.25L44.59,96H72a8,8,0,0,1,0,16H24a8,8,0,0,1-8-8V56a8,8,0,0,1,16,0V85.8L60.25,60A96,96,0,0,1,224,128Z\"/>",
  "close": "<path d=\"M205.66,194.34a8,8,0,0,1-11.32,11.32L128,139.31,61.66,205.66a8,8,0,0,1-11.32-11.32L116.69,128,50.34,61.66A8,8,0,0,1,61.66,50.34L128,116.69l66.34-66.35a8,8,0,0,1,11.32,11.32L139.31,128Z\"/>",
  "search": "<path d=\"M229.66,218.34l-50.07-50.06a88.11,88.11,0,1,0-11.31,11.31l50.06,50.07a8,8,0,0,0,11.32-11.32ZM40,112a72,72,0,1,1,72,72A72.08,72.08,0,0,1,40,112Z\"/>",
  "check": "<path d=\"M229.66,77.66l-128,128a8,8,0,0,1-11.32,0l-56-56a8,8,0,0,1,11.32-11.32L96,188.69,218.34,66.34a8,8,0,0,1,11.32,11.32Z\"/>",
  "chevronLeft": "<path d=\"M165.66,202.34a8,8,0,0,1-11.32,11.32l-80-80a8,8,0,0,1,0-11.32l80-80a8,8,0,0,1,11.32,11.32L91.31,128Z\"/>",
  "chevronRight": "<path d=\"M181.66,133.66l-80,80a8,8,0,0,1-11.32-11.32L164.69,128,90.34,53.66a8,8,0,0,1,11.32-11.32l80,80A8,8,0,0,1,181.66,133.66Z\"/>",
  "chevronDown": "<path d=\"M213.66,101.66l-80,80a8,8,0,0,1-11.32,0l-80-80A8,8,0,0,1,53.66,90.34L128,164.69l74.34-74.35a8,8,0,0,1,11.32,11.32Z\"/>",
  "play": "<path d=\"M232.4,114.49,88.32,26.35a16,16,0,0,0-16.2-.3A15.86,15.86,0,0,0,64,39.87V216.13A15.94,15.94,0,0,0,80,232a16.07,16.07,0,0,0,8.36-2.35L232.4,141.51a15.81,15.81,0,0,0,0-27ZM80,215.94V40l143.83,88Z\"/>",
  "pause": "<path d=\"M200,32H160a16,16,0,0,0-16,16V208a16,16,0,0,0,16,16h40a16,16,0,0,0,16-16V48A16,16,0,0,0,200,32Zm0,176H160V48h40ZM96,32H56A16,16,0,0,0,40,48V208a16,16,0,0,0,16,16H96a16,16,0,0,0,16-16V48A16,16,0,0,0,96,32Zm0,176H56V48H96Z\"/>",
  "grid": "<path d=\"M104,40H56A16,16,0,0,0,40,56v48a16,16,0,0,0,16,16h48a16,16,0,0,0,16-16V56A16,16,0,0,0,104,40Zm0,64H56V56h48v48Zm96-64H152a16,16,0,0,0-16,16v48a16,16,0,0,0,16,16h48a16,16,0,0,0,16-16V56A16,16,0,0,0,200,40Zm0,64H152V56h48v48Zm-96,32H56a16,16,0,0,0-16,16v48a16,16,0,0,0,16,16h48a16,16,0,0,0,16-16V152A16,16,0,0,0,104,136Zm0,64H56V152h48v48Zm96-64H152a16,16,0,0,0-16,16v48a16,16,0,0,0,16,16h48a16,16,0,0,0,16-16V152A16,16,0,0,0,200,136Zm0,64H152V152h48v48Z\"/>",
  "live": "<path d=\"M251.77,73a8,8,0,0,0-8.21.39L208,97.05V72a16,16,0,0,0-16-16H32A16,16,0,0,0,16,72V184a16,16,0,0,0,16,16H192a16,16,0,0,0,16-16V159l35.56,23.71A8,8,0,0,0,248,184a8,8,0,0,0,8-8V80A8,8,0,0,0,251.77,73ZM192,184H32V72H192V184Zm48-22.95-32-21.33V116.28L240,95Z\"/>",
  "camera": "<path d=\"M251.77,73a8,8,0,0,0-8.21.39L208,97.05V72a16,16,0,0,0-16-16H32A16,16,0,0,0,16,72V184a16,16,0,0,0,16,16H192a16,16,0,0,0,16-16V159l35.56,23.71A8,8,0,0,0,248,184a8,8,0,0,0,8-8V80A8,8,0,0,0,251.77,73ZM192,184H32V72H192V184Zm48-22.95-32-21.33V116.28L240,95Z\"/>",
  "cameras": "<path d=\"M251.77,73a8,8,0,0,0-8.21.39L208,97.05V72a16,16,0,0,0-16-16H32A16,16,0,0,0,16,72V184a16,16,0,0,0,16,16H192a16,16,0,0,0,16-16V159l35.56,23.71A8,8,0,0,0,248,184a8,8,0,0,0,8-8V80A8,8,0,0,0,251.77,73ZM192,184H32V72H192V184Zm48-22.95-32-21.33V116.28L240,95Z\"/>",
  "videoOff": "<path d=\"M251.77,73a8,8,0,0,0-8.21.39L208,97.05V72a16,16,0,0,0-16-16H113.06a8,8,0,0,0,0,16H192v87.63a8,8,0,0,0,16,0V159l35.56,23.71A8,8,0,0,0,248,184a8,8,0,0,0,8-8V80A8,8,0,0,0,251.77,73ZM240,161.05l-32-21.33V116.28L240,95ZM53.92,34.62A8,8,0,1,0,42.08,45.38L51.73,56H32A16,16,0,0,0,16,72V184a16,16,0,0,0,16,16H182.64l19.44,21.38a8,8,0,1,0,11.84-10.76ZM32,184V72H66.28L168.1,184Z\"/>",
  "events": "<path d=\"M80,64a8,8,0,0,1,8-8H216a8,8,0,0,1,0,16H88A8,8,0,0,1,80,64Zm136,56H88a8,8,0,0,0,0,16H216a8,8,0,0,0,0-16Zm0,64H88a8,8,0,0,0,0,16H216a8,8,0,0,0,0-16ZM44,52A12,12,0,1,0,56,64,12,12,0,0,0,44,52Zm0,64a12,12,0,1,0,12,12A12,12,0,0,0,44,116Zm0,64a12,12,0,1,0,12,12A12,12,0,0,0,44,180Z\"/>",
  "automations": "<path d=\"M215.79,118.17a8,8,0,0,0-5-5.66L153.18,90.9l14.66-73.33a8,8,0,0,0-13.69-7l-112,120a8,8,0,0,0,3,13l57.63,21.61L88.16,238.43a8,8,0,0,0,13.69,7l112-120A8,8,0,0,0,215.79,118.17ZM109.37,214l10.47-52.38a8,8,0,0,0-5-9.06L62,132.71l84.62-90.66L136.16,94.43a8,8,0,0,0,5,9.06l52.8,19.8Z\"/>",
  "timeline": "<path d=\"M136,80v43.47l36.12,21.67a8,8,0,0,1-8.24,13.72l-40-24A8,8,0,0,1,120,128V80a8,8,0,0,1,16,0Zm-8-48A95.44,95.44,0,0,0,60.08,60.15C52.81,67.51,46.35,74.59,40,82V64a8,8,0,0,0-16,0v40a8,8,0,0,0,8,8H72a8,8,0,0,0,0-16H49c7.15-8.42,14.27-16.35,22.39-24.57a80,80,0,1,1,1.66,114.75,8,8,0,1,0-11,11.64A96,96,0,1,0,128,32Z\"/>",
  "history": "<path d=\"M136,80v43.47l36.12,21.67a8,8,0,0,1-8.24,13.72l-40-24A8,8,0,0,1,120,128V80a8,8,0,0,1,16,0Zm-8-48A95.44,95.44,0,0,0,60.08,60.15C52.81,67.51,46.35,74.59,40,82V64a8,8,0,0,0-16,0v40a8,8,0,0,0,8,8H72a8,8,0,0,0,0-16H49c7.15-8.42,14.27-16.35,22.39-24.57a80,80,0,1,1,1.66,114.75,8,8,0,1,0-11,11.64A96,96,0,1,0,128,32Z\"/>",
  "info": "<path d=\"M128,24A104,104,0,1,0,232,128,104.11,104.11,0,0,0,128,24Zm0,192a88,88,0,1,1,88-88A88.1,88.1,0,0,1,128,216Zm16-40a8,8,0,0,1-8,8,16,16,0,0,1-16-16V128a8,8,0,0,1,0-16,16,16,0,0,1,16,16v40A8,8,0,0,1,144,176ZM112,84a12,12,0,1,1,12,12A12,12,0,0,1,112,84Z\"/>",
  "alert": "<path d=\"M236.8,188.09,149.35,36.22h0a24.76,24.76,0,0,0-42.7,0L19.2,188.09a23.51,23.51,0,0,0,0,23.72A24.35,24.35,0,0,0,40.55,224h174.9a24.35,24.35,0,0,0,21.33-12.19A23.51,23.51,0,0,0,236.8,188.09ZM222.93,203.8a8.5,8.5,0,0,1-7.48,4.2H40.55a8.5,8.5,0,0,1-7.48-4.2,7.59,7.59,0,0,1,0-7.72L120.52,44.21a8.75,8.75,0,0,1,15,0l87.45,151.87A7.59,7.59,0,0,1,222.93,203.8ZM120,144V104a8,8,0,0,1,16,0v40a8,8,0,0,1-16,0Zm20,36a12,12,0,1,1-12-12A12,12,0,0,1,140,180Z\"/>",
  "palette": "<path d=\"M200.77,53.89A103.27,103.27,0,0,0,128,24h-1.07A104,104,0,0,0,24,128c0,43,26.58,79.06,69.36,94.17A32,32,0,0,0,136,192a16,16,0,0,1,16-16h46.21a31.81,31.81,0,0,0,31.2-24.88,104.43,104.43,0,0,0,2.59-24A103.28,103.28,0,0,0,200.77,53.89Zm13,93.71A15.89,15.89,0,0,1,198.21,160H152a32,32,0,0,0-32,32,16,16,0,0,1-21.31,15.07C62.49,194.3,40,164,40,128a88,88,0,0,1,87.09-88h.9a88.35,88.35,0,0,1,88,87.25A88.86,88.86,0,0,1,213.81,147.6ZM140,76a12,12,0,1,1-12-12A12,12,0,0,1,140,76ZM96,100A12,12,0,1,1,84,88,12,12,0,0,1,96,100Zm0,56a12,12,0,1,1-12-12A12,12,0,0,1,96,156Zm88-56a12,12,0,1,1-12-12A12,12,0,0,1,184,100Z\"/>",
  "sun": "<path d=\"M120,40V16a8,8,0,0,1,16,0V40a8,8,0,0,1-16,0Zm72,88a64,64,0,1,1-64-64A64.07,64.07,0,0,1,192,128Zm-16,0a48,48,0,1,0-48,48A48.05,48.05,0,0,0,176,128ZM58.34,69.66A8,8,0,0,0,69.66,58.34l-16-16A8,8,0,0,0,42.34,53.66Zm0,116.68-16,16a8,8,0,0,0,11.32,11.32l16-16a8,8,0,0,0-11.32-11.32ZM192,72a8,8,0,0,0,5.66-2.34l16-16a8,8,0,0,0-11.32-11.32l-16,16A8,8,0,0,0,192,72Zm5.66,114.34a8,8,0,0,0-11.32,11.32l16,16a8,8,0,0,0,11.32-11.32ZM48,128a8,8,0,0,0-8-8H16a8,8,0,0,0,0,16H40A8,8,0,0,0,48,128Zm80,80a8,8,0,0,0-8,8v24a8,8,0,0,0,16,0V216A8,8,0,0,0,128,208Zm112-88H216a8,8,0,0,0,0,16h24a8,8,0,0,0,0-16Z\"/>",
  "moon": "<path d=\"M233.54,142.23a8,8,0,0,0-8-2,88.08,88.08,0,0,1-109.8-109.8,8,8,0,0,0-10-10,104.84,104.84,0,0,0-52.91,37A104,104,0,0,0,136,224a103.09,103.09,0,0,0,62.52-20.88,104.84,104.84,0,0,0,37-52.91A8,8,0,0,0,233.54,142.23ZM188.9,190.34A88,88,0,0,1,65.66,67.11a89,89,0,0,1,31.4-26A106,106,0,0,0,96,56,104.11,104.11,0,0,0,200,160a106,106,0,0,0,14.92-1.06A89,89,0,0,1,188.9,190.34Z\"/>",
  "system": "<path d=\"M208,40H48A24,24,0,0,0,24,64V176a24,24,0,0,0,24,24h72v16H96a8,8,0,0,0,0,16h64a8,8,0,0,0,0-16H136V200h72a24,24,0,0,0,24-24V64A24,24,0,0,0,208,40ZM48,56H208a8,8,0,0,1,8,8v80H40V64A8,8,0,0,1,48,56ZM208,184H48a8,8,0,0,1-8-8V160H216v16A8,8,0,0,1,208,184Z\"/>",
  "device": "<path d=\"M176,16H80A24,24,0,0,0,56,40V216a24,24,0,0,0,24,24h96a24,24,0,0,0,24-24V40A24,24,0,0,0,176,16ZM72,64H184V192H72Zm8-32h96a8,8,0,0,1,8,8v8H72V40A8,8,0,0,1,80,32Zm96,192H80a8,8,0,0,1-8-8v-8H184v8A8,8,0,0,1,176,224Z\"/>",
  "more": "<path d=\"M140,128a12,12,0,1,1-12-12A12,12,0,0,1,140,128ZM128,72a12,12,0,1,0-12-12A12,12,0,0,0,128,72Zm0,112a12,12,0,1,0,12,12A12,12,0,0,0,128,184Z\"/>",
  "plus": "<path d=\"M224,128a8,8,0,0,1-8,8H136v80a8,8,0,0,1-16,0V136H40a8,8,0,0,1,0-16h80V40a8,8,0,0,1,16,0v80h80A8,8,0,0,1,224,128Z\"/>",
  "minus": "<path d=\"M224,128a8,8,0,0,1-8,8H40a8,8,0,0,1,0-16H216A8,8,0,0,1,224,128Z\"/>",
  "trash": "<path d=\"M216,48H176V40a24,24,0,0,0-24-24H104A24,24,0,0,0,80,40v8H40a8,8,0,0,0,0,16h8V208a16,16,0,0,0,16,16H192a16,16,0,0,0,16-16V64h8a8,8,0,0,0,0-16ZM96,40a8,8,0,0,1,8-8h48a8,8,0,0,1,8,8v8H96Zm96,168H64V64H192ZM112,104v64a8,8,0,0,1-16,0V104a8,8,0,0,1,16,0Zm48,0v64a8,8,0,0,1-16,0V104a8,8,0,0,1,16,0Z\"/>",
  "copy": "<path d=\"M216,32H88a8,8,0,0,0-8,8V80H40a8,8,0,0,0-8,8V216a8,8,0,0,0,8,8H168a8,8,0,0,0,8-8V176h40a8,8,0,0,0,8-8V40A8,8,0,0,0,216,32ZM160,208H48V96H160Zm48-48H176V88a8,8,0,0,0-8-8H96V48H208Z\"/>",
  "edit": "<path d=\"M227.31,73.37,182.63,28.68a16,16,0,0,0-22.63,0L36.69,152A15.86,15.86,0,0,0,32,163.31V208a16,16,0,0,0,16,16H92.69A15.86,15.86,0,0,0,104,219.31L227.31,96a16,16,0,0,0,0-22.63ZM92.69,208H48V163.31l88-88L180.69,120ZM192,108.68,147.31,64l24-24L216,84.68Z\"/>",
  "export": "<path d=\"M216,112v96a16,16,0,0,1-16,16H56a16,16,0,0,1-16-16V112A16,16,0,0,1,56,96H80a8,8,0,0,1,0,16H56v96H200V112H176a8,8,0,0,1,0-16h24A16,16,0,0,1,216,112ZM93.66,69.66,120,43.31V136a8,8,0,0,0,16,0V43.31l26.34,26.35a8,8,0,0,0,11.32-11.32l-40-40a8,8,0,0,0-11.32,0l-40,40A8,8,0,0,0,93.66,69.66Z\"/>",
  "import": "<path d=\"M224,144v64a8,8,0,0,1-8,8H40a8,8,0,0,1-8-8V144a8,8,0,0,1,16,0v56H208V144a8,8,0,0,1,16,0ZM93.66,77.66,120,51.31V144a8,8,0,0,0,16,0V51.31l26.34,26.35a8,8,0,0,0,11.32-11.32l-40-40a8,8,0,0,0-11.32,0l-40,40A8,8,0,0,0,93.66,77.66Z\"/>",
  "download": "<path d=\"M224,144v64a8,8,0,0,1-8,8H40a8,8,0,0,1-8-8V144a8,8,0,0,1,16,0v56H208V144a8,8,0,0,1,16,0Zm-101.66,5.66a8,8,0,0,0,11.32,0l40-40a8,8,0,0,0-11.32-11.32L136,124.69V32a8,8,0,0,0-16,0v92.69L93.66,98.34a8,8,0,0,0-11.32,11.32Z\"/>",
  "share": "<path d=\"M176,160a39.89,39.89,0,0,0-28.62,12.09l-46.1-29.63a39.8,39.8,0,0,0,0-28.92l46.1-29.63a40,40,0,1,0-8.66-13.45l-46.1,29.63a40,40,0,1,0,0,55.82l46.1,29.63A40,40,0,1,0,176,160Zm0-128a24,24,0,1,1-24,24A24,24,0,0,1,176,32ZM64,152a24,24,0,1,1,24-24A24,24,0,0,1,64,152Zm112,72a24,24,0,1,1,24-24A24,24,0,0,1,176,224Z\"/>",
  "open": "<path d=\"M224,104a8,8,0,0,1-16,0V59.32l-66.33,66.34a8,8,0,0,1-11.32-11.32L196.68,48H152a8,8,0,0,1,0-16h64a8,8,0,0,1,8,8Zm-40,24a8,8,0,0,0-8,8v72H48V80h72a8,8,0,0,0,0-16H48A16,16,0,0,0,32,80V208a16,16,0,0,0,16,16H176a16,16,0,0,0,16-16V136A8,8,0,0,0,184,128Z\"/>",
  "back": "<path d=\"M224,128a8,8,0,0,1-8,8H59.31l58.35,58.34a8,8,0,0,1-11.32,11.32l-72-72a8,8,0,0,1,0-11.32l72-72a8,8,0,0,1,11.32,11.32L59.31,120H216A8,8,0,0,1,224,128Z\"/>",
  "next": "<path d=\"M181.66,133.66l-80,80a8,8,0,0,1-11.32-11.32L164.69,128,90.34,53.66a8,8,0,0,1,11.32-11.32l80,80A8,8,0,0,1,181.66,133.66Z\"/>",
  "older": "<path d=\"M181.66,133.66l-80,80a8,8,0,0,1-11.32-11.32L164.69,128,90.34,53.66a8,8,0,0,1,11.32-11.32l80,80A8,8,0,0,1,181.66,133.66Z\"/>",
  "newer": "<path d=\"M165.66,202.34a8,8,0,0,1-11.32,11.32l-80-80a8,8,0,0,1,0-11.32l80-80a8,8,0,0,1,11.32,11.32L91.31,128Z\"/>",
  "settings": "<path d=\"M128,80a48,48,0,1,0,48,48A48.05,48.05,0,0,0,128,80Zm0,80a32,32,0,1,1,32-32A32,32,0,0,1,128,160Zm88-29.84q.06-2.16,0-4.32l14.92-18.64a8,8,0,0,0,1.48-7.06,107.21,107.21,0,0,0-10.88-26.25,8,8,0,0,0-6-3.93l-23.72-2.64q-1.48-1.56-3-3L186,40.54a8,8,0,0,0-3.94-6,107.71,107.71,0,0,0-26.25-10.87,8,8,0,0,0-7.06,1.49L130.16,40Q128,40,125.84,40L107.2,25.11a8,8,0,0,0-7.06-1.48A107.6,107.6,0,0,0,73.89,34.51a8,8,0,0,0-3.93,6L67.32,64.27q-1.56,1.49-3,3L40.54,70a8,8,0,0,0-6,3.94,107.71,107.71,0,0,0-10.87,26.25,8,8,0,0,0,1.49,7.06L40,125.84Q40,128,40,130.16L25.11,148.8a8,8,0,0,0-1.48,7.06,107.21,107.21,0,0,0,10.88,26.25,8,8,0,0,0,6,3.93l23.72,2.64q1.49,1.56,3,3L70,215.46a8,8,0,0,0,3.94,6,107.71,107.71,0,0,0,26.25,10.87,8,8,0,0,0,7.06-1.49L125.84,216q2.16.06,4.32,0l18.64,14.92a8,8,0,0,0,7.06,1.48,107.21,107.21,0,0,0,26.25-10.88,8,8,0,0,0,3.93-6l2.64-23.72q1.56-1.48,3-3L215.46,186a8,8,0,0,0,6-3.94,107.71,107.71,0,0,0,10.87-26.25,8,8,0,0,0-1.49-7.06Zm-16.1-6.5a73.93,73.93,0,0,1,0,8.68,8,8,0,0,0,1.74,5.48l14.19,17.73a91.57,91.57,0,0,1-6.23,15L187,173.11a8,8,0,0,0-5.1,2.64,74.11,74.11,0,0,1-6.14,6.14,8,8,0,0,0-2.64,5.1l-2.51,22.58a91.32,91.32,0,0,1-15,6.23l-17.74-14.19a8,8,0,0,0-5-1.75h-.48a73.93,73.93,0,0,1-8.68,0,8,8,0,0,0-5.48,1.74L100.45,215.8a91.57,91.57,0,0,1-15-6.23L82.89,187a8,8,0,0,0-2.64-5.1,74.11,74.11,0,0,1-6.14-6.14,8,8,0,0,0-5.1-2.64L46.43,170.6a91.32,91.32,0,0,1-6.23-15l14.19-17.74a8,8,0,0,0,1.74-5.48,73.93,73.93,0,0,1,0-8.68,8,8,0,0,0-1.74-5.48L40.2,100.45a91.57,91.57,0,0,1,6.23-15L69,82.89a8,8,0,0,0,5.1-2.64,74.11,74.11,0,0,1,6.14-6.14A8,8,0,0,0,82.89,69L85.4,46.43a91.32,91.32,0,0,1,15-6.23l17.74,14.19a8,8,0,0,0,5.48,1.74,73.93,73.93,0,0,1,8.68,0,8,8,0,0,0,5.48-1.74L155.55,40.2a91.57,91.57,0,0,1,15,6.23L173.11,69a8,8,0,0,0,2.64,5.1,74.11,74.11,0,0,1,6.14,6.14,8,8,0,0,0,5.1,2.64l22.58,2.51a91.32,91.32,0,0,1,6.23,15l-14.19,17.74A8,8,0,0,0,199.87,123.66Z\"/>",
  "general": "<path d=\"M40,88H73a32,32,0,0,0,62,0h81a8,8,0,0,0,0-16H135a32,32,0,0,0-62,0H40a8,8,0,0,0,0,16Zm64-24A16,16,0,1,1,88,80,16,16,0,0,1,104,64ZM216,168H199a32,32,0,0,0-62,0H40a8,8,0,0,0,0,16h97a32,32,0,0,0,62,0h17a8,8,0,0,0,0-16Zm-48,24a16,16,0,1,1,16-16A16,16,0,0,1,168,192Z\"/>",
  "users": "<path d=\"M117.25,157.92a60,60,0,1,0-66.5,0A95.83,95.83,0,0,0,3.53,195.63a8,8,0,1,0,13.4,8.74,80,80,0,0,1,134.14,0,8,8,0,0,0,13.4-8.74A95.83,95.83,0,0,0,117.25,157.92ZM40,108a44,44,0,1,1,44,44A44.05,44.05,0,0,1,40,108Zm210.14,98.7a8,8,0,0,1-11.07-2.33A79.83,79.83,0,0,0,172,168a8,8,0,0,1,0-16,44,44,0,1,0-16.34-84.87,8,8,0,1,1-5.94-14.85,60,60,0,0,1,55.53,105.64,95.83,95.83,0,0,1,47.22,37.71A8,8,0,0,1,250.14,206.7Z\"/>",
  "groups": "<path d=\"M230.91,172A8,8,0,0,1,228,182.91l-96,56a8,8,0,0,1-8.06,0l-96-56A8,8,0,0,1,36,169.09l92,53.65,92-53.65A8,8,0,0,1,230.91,172ZM220,121.09l-92,53.65L36,121.09A8,8,0,0,0,28,134.91l96,56a8,8,0,0,0,8.06,0l96-56A8,8,0,1,0,220,121.09ZM24,80a8,8,0,0,1,4-6.91l96-56a8,8,0,0,1,8.06,0l96,56a8,8,0,0,1,0,13.82l-96,56a8,8,0,0,1-8.06,0l-96-56A8,8,0,0,1,24,80Zm23.88,0L128,126.74,208.12,80,128,33.26Z\"/>",
  "views": "<path d=\"M216,40H40A16,16,0,0,0,24,56V200a16,16,0,0,0,16,16H216a16,16,0,0,0,16-16V56A16,16,0,0,0,216,40Zm0,16V96H40V56ZM40,112H96v88H40Zm176,88H112V112H216v88Z\"/>",
  "recording": "<path d=\"M128,24C74.17,24,32,48.6,32,80v96c0,31.4,42.17,56,96,56s96-24.6,96-56V80C224,48.6,181.83,24,128,24Zm80,104c0,9.62-7.88,19.43-21.61,26.92C170.93,163.35,150.19,168,128,168s-42.93-4.65-58.39-13.08C55.88,147.43,48,137.62,48,128V111.36c17.06,15,46.23,24.64,80,24.64s62.94-9.68,80-24.64ZM69.61,53.08C85.07,44.65,105.81,40,128,40s42.93,4.65,58.39,13.08C200.12,60.57,208,70.38,208,80s-7.88,19.43-21.61,26.92C170.93,115.35,150.19,120,128,120s-42.93-4.65-58.39-13.08C55.88,99.43,48,89.62,48,80S55.88,60.57,69.61,53.08ZM186.39,202.92C170.93,211.35,150.19,216,128,216s-42.93-4.65-58.39-13.08C55.88,195.43,48,185.62,48,176V159.36c17.06,15,46.23,24.64,80,24.64s62.94-9.68,80-24.64V176C208,185.62,200.12,195.43,186.39,202.92Z\"/>",
  "server": "<path d=\"M208,136H48a16,16,0,0,0-16,16v48a16,16,0,0,0,16,16H208a16,16,0,0,0,16-16V152A16,16,0,0,0,208,136Zm0,64H48V152H208v48Zm0-160H48A16,16,0,0,0,32,56v48a16,16,0,0,0,16,16H208a16,16,0,0,0,16-16V56A16,16,0,0,0,208,40Zm0,64H48V56H208v48ZM192,80a12,12,0,1,1-12-12A12,12,0,0,1,192,80Zm0,96a12,12,0,1,1-12-12A12,12,0,0,1,192,176Z\"/>",
  "privacy": "<path d=\"M208,40H48A16,16,0,0,0,32,56v56c0,52.72,25.52,84.67,46.93,102.19,23.06,18.86,46,25.26,47,25.53a8,8,0,0,0,4.2,0c1-.27,23.91-6.67,47-25.53C198.48,196.67,224,164.72,224,112V56A16,16,0,0,0,208,40Zm0,72c0,37.07-13.66,67.16-40.6,89.42A129.3,129.3,0,0,1,128,223.62a128.25,128.25,0,0,1-38.92-21.81C61.82,179.51,48,149.3,48,112l0-56,160,0ZM82.34,141.66a8,8,0,0,1,11.32-11.32L112,148.69l50.34-50.35a8,8,0,0,1,11.32,11.32l-56,56a8,8,0,0,1-11.32,0Z\"/>",
  "cloud": "<path d=\"M178.34,165.66,160,147.31V208a8,8,0,0,1-16,0V147.31l-18.34,18.35a8,8,0,0,1-11.32-11.32l32-32a8,8,0,0,1,11.32,0l32,32a8,8,0,0,1-11.32,11.32ZM160,40A88.08,88.08,0,0,0,81.29,88.68,64,64,0,1,0,72,216h40a8,8,0,0,0,0-16H72a48,48,0,0,1,0-96c1.1,0,2.2,0,3.29.12A88,88,0,0,0,72,128a8,8,0,0,0,16,0,72,72,0,1,1,100.8,66,8,8,0,0,0,3.2,15.34,7.9,7.9,0,0,0,3.2-.68A88,88,0,0,0,160,40Z\"/>",
  "app": "<path d=\"M176,16H80A24,24,0,0,0,56,40V216a24,24,0,0,0,24,24h96a24,24,0,0,0,24-24V40A24,24,0,0,0,176,16ZM72,64H184V192H72Zm8-32h96a8,8,0,0,1,8,8v8H72V40A8,8,0,0,1,80,32Zm96,192H80a8,8,0,0,1-8-8v-8H184v8A8,8,0,0,1,176,224Z\"/>",
  "bookmark": "<path d=\"M184,32H72A16,16,0,0,0,56,48V224a8,8,0,0,0,12.24,6.78L128,193.43l59.77,37.35A8,8,0,0,0,200,224V48A16,16,0,0,0,184,32Zm0,16V161.57l-51.77-32.35a8,8,0,0,0-8.48,0L72,161.56V48ZM132.23,177.22a8,8,0,0,0-8.48,0L72,209.57V180.43l56-35,56,35v29.14Z\"/>",
  "bookmarked": "<path d=\"M184,32H72A16,16,0,0,0,56,48V224a8,8,0,0,0,12.24,6.78L128,193.43l59.77,37.35A8,8,0,0,0,200,224V48A16,16,0,0,0,184,32Zm0,177.57-51.77-32.35a8,8,0,0,0-8.48,0L72,209.57V48H184Z\"/>",
  "star": "<path d=\"M239.18,97.26A16.38,16.38,0,0,0,224.92,86l-59-4.76L143.14,26.15a16.36,16.36,0,0,0-30.27,0L90.11,81.23,31.08,86a16.46,16.46,0,0,0-9.37,28.86l45,38.83L53,211.75a16.38,16.38,0,0,0,24.5,17.82L128,198.49l50.53,31.08A16.4,16.4,0,0,0,203,211.75l-13.76-58.07,45-38.83A16.43,16.43,0,0,0,239.18,97.26Zm-15.34,5.47-48.7,42a8,8,0,0,0-2.56,7.91l14.88,62.8a.37.37,0,0,1-.17.48c-.18.14-.23.11-.38,0l-54.72-33.65a8,8,0,0,0-8.38,0L69.09,215.94c-.15.09-.19.12-.38,0a.37.37,0,0,1-.17-.48l14.88-62.8a8,8,0,0,0-2.56-7.91l-48.7-42c-.12-.1-.23-.19-.13-.5s.18-.27.33-.29l63.92-5.16A8,8,0,0,0,103,91.86l24.62-59.61c.08-.17.11-.25.35-.25s.27.08.35.25L153,91.86a8,8,0,0,0,6.75,4.92l63.92,5.16c.15,0,.24,0,.33.29S224,102.63,223.84,102.73Z\"/>",
  "starred": "<path d=\"M239.18,97.26A16.38,16.38,0,0,0,224.92,86l-59-4.76L143.14,26.15a16.36,16.36,0,0,0-30.27,0L90.11,81.23,31.08,86a16.46,16.46,0,0,0-9.37,28.86l45,38.83L53,211.75a16.38,16.38,0,0,0,24.5,17.82L128,198.49l50.53,31.08A16.4,16.4,0,0,0,203,211.75l-13.76-58.07,45-38.83A16.43,16.43,0,0,0,239.18,97.26Zm-15.34,5.47-48.7,42a8,8,0,0,0-2.56,7.91l14.88,62.8a.37.37,0,0,1-.17.48c-.18.14-.23.11-.38,0l-54.72-33.65a8,8,0,0,0-8.38,0L69.09,215.94c-.15.09-.19.12-.38,0a.37.37,0,0,1-.17-.48l14.88-62.8a8,8,0,0,0-2.56-7.91l-48.7-42c-.12-.1-.23-.19-.13-.5s.18-.27.33-.29l63.92-5.16A8,8,0,0,0,103,91.86l24.62-59.61c.08-.17.11-.25.35-.25s.27.08.35.25L153,91.86a8,8,0,0,0,6.75,4.92l63.92,5.16c.15,0,.24,0,.33.29S224,102.63,223.84,102.73Z\"/>",
  "sparkle": "<path d=\"M197.58,129.06,146,110l-19-51.62a15.92,15.92,0,0,0-29.88,0L78,110l-51.62,19a15.92,15.92,0,0,0,0,29.88L78,178l19,51.62a15.92,15.92,0,0,0,29.88,0L146,178l51.62-19a15.92,15.92,0,0,0,0-29.88ZM137,164.22a8,8,0,0,0-4.74,4.74L112,223.85,91.78,169A8,8,0,0,0,87,164.22L32.15,144,87,123.78A8,8,0,0,0,91.78,119L112,64.15,132.22,119a8,8,0,0,0,4.74,4.74L191.85,144ZM144,40a8,8,0,0,1,8-8h16V16a8,8,0,0,1,16,0V32h16a8,8,0,0,1,0,16H184V64a8,8,0,0,1-16,0V48H152A8,8,0,0,1,144,40ZM248,88a8,8,0,0,1-8,8h-8v8a8,8,0,0,1-16,0V96h-8a8,8,0,0,1,0-16h8V72a8,8,0,0,1,16,0v8h8A8,8,0,0,1,248,88Z\"/>",
  "similar": "<path d=\"M216,40H72A16,16,0,0,0,56,56V72H40A16,16,0,0,0,24,88V200a16,16,0,0,0,16,16H184a16,16,0,0,0,16-16V184h16a16,16,0,0,0,16-16V56A16,16,0,0,0,216,40ZM72,56H216v62.75l-10.07-10.06a16,16,0,0,0-22.63,0l-20,20-44-44a16,16,0,0,0-22.62,0L72,109.37ZM184,200H40V88H56v80a16,16,0,0,0,16,16H184Zm32-32H72V132l36-36,49.66,49.66a8,8,0,0,0,11.31,0L194.63,120,216,141.38V168ZM160,84a12,12,0,1,1,12,12A12,12,0,0,1,160,84Z\"/>",
  "expand": "<path d=\"M216,48V96a8,8,0,0,1-16,0V67.31l-42.34,42.35a8,8,0,0,1-11.32-11.32L188.69,56H160a8,8,0,0,1,0-16h48A8,8,0,0,1,216,48ZM98.34,146.34,56,188.69V160a8,8,0,0,0-16,0v48a8,8,0,0,0,8,8H96a8,8,0,0,0,0-16H67.31l42.35-42.34a8,8,0,0,0-11.32-11.32ZM208,152a8,8,0,0,0-8,8v28.69l-42.34-42.35a8,8,0,0,0-11.32,11.32L188.69,200H160a8,8,0,0,0,0,16h48a8,8,0,0,0,8-8V160A8,8,0,0,0,208,152ZM67.31,56H96a8,8,0,0,0,0-16H48a8,8,0,0,0-8,8V96a8,8,0,0,0,16,0V67.31l42.34,42.35a8,8,0,0,0,11.32-11.32Z\"/>",
  "contract": "<path d=\"M144,104V64a8,8,0,0,1,16,0V84.69l42.34-42.35a8,8,0,0,1,11.32,11.32L171.31,96H192a8,8,0,0,1,0,16H152A8,8,0,0,1,144,104Zm-40,40H64a8,8,0,0,0,0,16H84.69L42.34,202.34a8,8,0,0,0,11.32,11.32L96,171.31V192a8,8,0,0,0,16,0V152A8,8,0,0,0,104,144Zm67.31,16H192a8,8,0,0,0,0-16H152a8,8,0,0,0-8,8v40a8,8,0,0,0,16,0V171.31l42.34,42.35a8,8,0,0,0,11.32-11.32ZM104,56a8,8,0,0,0-8,8V84.69L53.66,42.34A8,8,0,0,0,42.34,53.66L84.69,96H64a8,8,0,0,0,0,16h40a8,8,0,0,0,8-8V64A8,8,0,0,0,104,56Z\"/>",
  "sound": "<path d=\"M155.51,24.81a8,8,0,0,0-8.42.88L77.25,80H32A16,16,0,0,0,16,96v64a16,16,0,0,0,16,16H77.25l69.84,54.31A8,8,0,0,0,160,224V32A8,8,0,0,0,155.51,24.81ZM32,96H72v64H32ZM144,207.64,88,164.09V91.91l56-43.55Zm54-106.08a40,40,0,0,1,0,52.88,8,8,0,0,1-12-10.58,24,24,0,0,0,0-31.72,8,8,0,0,1,12-10.58ZM248,128a79.9,79.9,0,0,1-20.37,53.34,8,8,0,0,1-11.92-10.67,64,64,0,0,0,0-85.33,8,8,0,1,1,11.92-10.67A79.83,79.83,0,0,1,248,128Z\"/>",
  "mute": "<path d=\"M53.92,34.62A8,8,0,1,0,42.08,45.38L73.55,80H32A16,16,0,0,0,16,96v64a16,16,0,0,0,16,16H77.25l69.84,54.31A8,8,0,0,0,160,224V175.09l42.08,46.29a8,8,0,1,0,11.84-10.76ZM32,96H72v64H32ZM144,207.64,88,164.09V95.89l56,61.6Zm42-63.77a24,24,0,0,0,0-31.72,8,8,0,1,1,12-10.57,40,40,0,0,1,0,52.88,8,8,0,0,1-12-10.59Zm-80.16-76a8,8,0,0,1,1.4-11.23l39.85-31A8,8,0,0,1,160,32v74.83a8,8,0,0,1-16,0V48.36l-26.94,21A8,8,0,0,1,105.84,67.91ZM248,128a79.9,79.9,0,0,1-20.37,53.34,8,8,0,0,1-11.92-10.67,64,64,0,0,0,0-85.33,8,8,0,1,1,11.92-10.67A79.83,79.83,0,0,1,248,128Z\"/>",
  "microphone": "<path d=\"M128,176a48.05,48.05,0,0,0,48-48V64a48,48,0,0,0-96,0v64A48.05,48.05,0,0,0,128,176ZM96,64a32,32,0,0,1,64,0v64a32,32,0,0,1-64,0Zm40,143.6V240a8,8,0,0,1-16,0V207.6A80.11,80.11,0,0,1,48,128a8,8,0,0,1,16,0,64,64,0,0,0,128,0,8,8,0,0,1,16,0A80.11,80.11,0,0,1,136,207.6Z\"/>",
  "ptz": "<path d=\"M90.34,61.66a8,8,0,0,1,0-11.32l32-32a8,8,0,0,1,11.32,0l32,32a8,8,0,0,1-11.32,11.32L136,43.31V96a8,8,0,0,1-16,0V43.31L101.66,61.66A8,8,0,0,1,90.34,61.66Zm64,132.68L136,212.69V160a8,8,0,0,0-16,0v52.69l-18.34-18.35a8,8,0,0,0-11.32,11.32l32,32a8,8,0,0,0,11.32,0l32-32a8,8,0,0,0-11.32-11.32Zm83.32-72-32-32a8,8,0,0,0-11.32,11.32L212.69,120H160a8,8,0,0,0,0,16h52.69l-18.35,18.34a8,8,0,0,0,11.32,11.32l32-32A8,8,0,0,0,237.66,122.34ZM43.31,136H96a8,8,0,0,0,0-16H43.31l18.35-18.34A8,8,0,0,0,50.34,90.34l-32,32a8,8,0,0,0,0,11.32l32,32a8,8,0,0,0,11.32-11.32Z\"/>",
  "snapshot": "<path d=\"M208,56H180.28L166.65,35.56A8,8,0,0,0,160,32H96a8,8,0,0,0-6.65,3.56L75.71,56H48A24,24,0,0,0,24,80V192a24,24,0,0,0,24,24H208a24,24,0,0,0,24-24V80A24,24,0,0,0,208,56Zm8,136a8,8,0,0,1-8,8H48a8,8,0,0,1-8-8V80a8,8,0,0,1,8-8H80a8,8,0,0,0,6.66-3.56L100.28,48h55.43l13.63,20.44A8,8,0,0,0,176,72h32a8,8,0,0,1,8,8ZM128,88a44,44,0,1,0,44,44A44.05,44.05,0,0,0,128,88Zm0,72a28,28,0,1,1,28-28A28,28,0,0,1,128,160Z\"/>",
  "overview": "<path d=\"M224,200h-8V40a8,8,0,0,0-8-8H152a8,8,0,0,0-8,8V80H96a8,8,0,0,0-8,8v40H48a8,8,0,0,0-8,8v64H32a8,8,0,0,0,0,16H224a8,8,0,0,0,0-16ZM160,48h40V200H160ZM104,96h40V200H104ZM56,144H88v56H56Z\"/>",
  "analytics": "<path d=\"M232,208a8,8,0,0,1-8,8H32a8,8,0,0,1-8-8V48a8,8,0,0,1,16,0V156.69l50.34-50.35a8,8,0,0,1,11.32,0L128,132.69,180.69,80H160a8,8,0,0,1,0-16h40a8,8,0,0,1,8,8v40a8,8,0,0,1-16,0V91.31l-58.34,58.35a8,8,0,0,1-11.32,0L96,123.31l-56,56V200H224A8,8,0,0,1,232,208Z\"/>",
  "checklist": "<path d=\"M80,64a8,8,0,0,1,8-8H216a8,8,0,0,1,0,16H88A8,8,0,0,1,80,64Zm136,56H88a8,8,0,0,0,0,16H216a8,8,0,0,0,0-16Zm0,64H88a8,8,0,0,0,0,16H216a8,8,0,0,0,0-16ZM44,52A12,12,0,1,0,56,64,12,12,0,0,0,44,52Zm0,64a12,12,0,1,0,12,12A12,12,0,0,0,44,116Zm0,64a12,12,0,1,0,12,12A12,12,0,0,0,44,180Z\"/>",
  "record": "<path d=\"M128,24A104,104,0,1,0,232,128,104.11,104.11,0,0,0,128,24Zm0,192a88,88,0,1,1,88-88A88.1,88.1,0,0,1,128,216Zm0-160a72,72,0,1,0,72,72A72.08,72.08,0,0,0,128,56Zm0,128a56,56,0,1,1,56-56A56.06,56.06,0,0,1,128,184Z\"/>",
  "calendar": "<path d=\"M208,32H184V24a8,8,0,0,0-16,0v8H88V24a8,8,0,0,0-16,0v8H48A16,16,0,0,0,32,48V208a16,16,0,0,0,16,16H208a16,16,0,0,0,16-16V48A16,16,0,0,0,208,32ZM72,48v8a8,8,0,0,0,16,0V48h80v8a8,8,0,0,0,16,0V48h24V80H48V48ZM208,208H48V96H208V208Zm-96-88v64a8,8,0,0,1-16,0V132.94l-4.42,2.22a8,8,0,0,1-7.16-14.32l16-8A8,8,0,0,1,112,120Zm59.16,30.45L152,176h16a8,8,0,0,1,0,16H136a8,8,0,0,1-6.4-12.8l28.78-38.37A8,8,0,1,0,145.07,132a8,8,0,1,1-13.85-8A24,24,0,0,1,176,136,23.76,23.76,0,0,1,171.16,150.45Z\"/>",
  "filter": "<path d=\"M230.6,49.53A15.81,15.81,0,0,0,216,40H40A16,16,0,0,0,28.19,66.76l.08.09L96,139.17V216a16,16,0,0,0,24.87,13.32l32-21.34A16,16,0,0,0,160,194.66V139.17l67.74-72.32.08-.09A15.8,15.8,0,0,0,230.6,49.53ZM40,56h0Zm106.18,74.58A8,8,0,0,0,144,136v58.66L112,216V136a8,8,0,0,0-2.16-5.47L40,56H216Z\"/>",
  "columns": "<path d=\"M104,32H64A16,16,0,0,0,48,48V208a16,16,0,0,0,16,16h40a16,16,0,0,0,16-16V48A16,16,0,0,0,104,32Zm0,176H64V48h40ZM192,32H152a16,16,0,0,0-16,16V208a16,16,0,0,0,16,16h40a16,16,0,0,0,16-16V48A16,16,0,0,0,192,32Zm0,176H152V48h40Z\"/>",
  "broadcast": "<path d=\"M128,88a40,40,0,1,0,40,40A40,40,0,0,0,128,88Zm0,64a24,24,0,1,1,24-24A24,24,0,0,1,128,152Zm73.71,7.14a80,80,0,0,1-14.08,22.2,8,8,0,0,1-11.92-10.67,63.95,63.95,0,0,0,0-85.33,8,8,0,1,1,11.92-10.67,80.08,80.08,0,0,1,14.08,84.47ZM69,103.09a64,64,0,0,0,11.26,67.58,8,8,0,0,1-11.92,10.67,79.93,79.93,0,0,1,0-106.67A8,8,0,1,1,80.29,85.34,63.77,63.77,0,0,0,69,103.09ZM248,128a119.58,119.58,0,0,1-34.29,84,8,8,0,1,1-11.42-11.2,103.9,103.9,0,0,0,0-145.56A8,8,0,1,1,213.71,44,119.58,119.58,0,0,1,248,128ZM53.71,200.78A8,8,0,1,1,42.29,212a119.87,119.87,0,0,1,0-168,8,8,0,1,1,11.42,11.2,103.9,103.9,0,0,0,0,145.56Z\"/>",
  "clock": "<path d=\"M128,24A104,104,0,1,0,232,128,104.11,104.11,0,0,0,128,24Zm0,192a88,88,0,1,1,88-88A88.1,88.1,0,0,1,128,216Zm64-88a8,8,0,0,1-8,8H128a8,8,0,0,1-8-8V72a8,8,0,0,1,16,0v48h48A8,8,0,0,1,192,128Z\"/>",
  "panel": "<path d=\"M216,40H40A16,16,0,0,0,24,56V200a16,16,0,0,0,16,16H216a16,16,0,0,0,16-16V56A16,16,0,0,0,216,40ZM40,56H80V200H40ZM216,200H96V56H216V200Z\"/>"
};

const CLASSIC_ICON_DEFS = Object.freeze({
  menu: { paths: ["M4 7h16", "M4 12h16", "M4 17h16"] },
  sidebar: { paths: ["M4 4.5h16v15H4z", "M9 4.5v15"] },
  panel: { paths: ["M4 4.5h16v15H4z", "M9 4.5v15"] },
  list: { paths: ["M8 6h12", "M8 12h12", "M8 18h12", "M4 6h.01", "M4 12h.01", "M4 18h.01"] },
  refresh: {
    paths: [
      "M20 11a8 8 0 0 0-14.4-4.8L4 8",
      "M4 4v4h4",
      "M4 13a8 8 0 0 0 14.4 4.8L20 16",
      "M20 20v-4h-4",
    ],
  },
  retry: { paths: ["M20 8a9 9 0 1 0 1 8", "M20 3v6h-6"] },
  reset: { paths: ["M4 9h11a5 5 0 0 1 0 10H9", "M4 9l4-4", "M4 9l4 4"] },
  close: { paths: ["M6 6l12 12", "M18 6L6 18"] },
  search: { paths: ["M10.5 4a6.5 6.5 0 1 0 0 13a6.5 6.5 0 0 0 0-13z", "M15.5 15.5L20 20"] },
  check: { paths: ["M5 12.5l4.5 4.5L19 7.5"] },
  chevronLeft: { paths: ["M14.5 6l-6 6 6 6"] },
  chevronRight: { paths: ["M9.5 6l6 6-6 6"] },
  chevronDown: { paths: ["M7 10l5 5 5-5"] },
  play: { fill: true, paths: ["M8 5.5v13l11-6.5z"] },
  pause: { fill: true, paths: ["M8 5h3v14H8z", "M13 5h3v14h-3z"] },
  grid: { paths: ["M4 4h6.5v6.5H4z", "M13.5 4H20v6.5h-6.5z", "M4 13.5h6.5V20H4z", "M13.5 13.5H20V20h-6.5z"] },
  live: { paths: ["M3 6.5h13a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2z", "M18 10l4-2.5v9L18 14"] },
  camera: { paths: ["M3 6.5h13a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2z", "M18 10l4-2.5v9L18 14"] },
  cameras: { paths: ["M3 6.5h13a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2z", "M18 10l4-2.5v9L18 14"] },
  videoOff: { paths: ["M3 6.5h13a2 2 0 0 1 2 2v1.5", "M18 14v1.5a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2", "M18 10l4-2.5v9L18 14", "M3 3l18 18"] },
  events: {
    paths: ["M4 5h16", "M4 12h16", "M4 19h10", "M2.5 5h.01", "M2.5 12h.01", "M2.5 19h.01"],
  },
  automations: { paths: ["M13 2 4 14h7l-1 8 9-12h-7z"] },
  timeline: { paths: ["M3 11a9 9 0 1 1 2.65 6.36", "M3 5v6h6", "M12 7v5l3 2"] },
  history: { paths: ["M3 11a9 9 0 1 1 2.65 6.36", "M3 5v6h6", "M12 7v5l3 2"] },
  info: { paths: ["M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18z", "M12 11v5", "M12 8h.01"] },
  alert: { paths: ["M12 4l8.5 15h-17z", "M12 9.5v4", "M12 16.5h.01"] },
  palette: {
    paths: [
      "M12 3a9 9 0 1 0 0 18h1.2a1.8 1.8 0 0 0 1.2-3.1 1.8 1.8 0 0 1 1.2-3.1H18a3 3 0 0 0 3-3c0-4.9-4-8.8-9-8.8z",
      "M7.5 11h.01",
      "M10 7.5h.01",
      "M14.5 7.5h.01",
    ],
  },
  sun: {
    paths: [
      "M12 8a4 4 0 1 0 0 8a4 4 0 0 0 0-8z",
      "M12 2.5v2",
      "M12 19.5v2",
      "M2.5 12h2",
      "M19.5 12h2",
      "M5.2 5.2l1.4 1.4",
      "M17.4 17.4l1.4 1.4",
      "M5.2 18.8l1.4-1.4",
      "M17.4 6.6l1.4-1.4",
    ],
  },
  moon: { paths: ["M20.5 14.6A8.2 8.2 0 1 1 9.4 3.5a6.6 6.6 0 0 0 11.1 11.1z"] },
  system: { paths: ["M3.5 4.5h17v12h-17z", "M8.5 20.5h7", "M12 16.5v4"] },
  device: { paths: ["M7 3.5h10a1.5 1.5 0 0 1 1.5 1.5v14a1.5 1.5 0 0 1-1.5 1.5H7A1.5 1.5 0 0 1 5.5 19V5A1.5 1.5 0 0 1 7 3.5z", "M10.5 17.5h3"] },
  more: { fill: true, paths: ["M12 5h.01", "M12 12h.01", "M12 19h.01"] },
  plus: { paths: ["M12 5v14", "M5 12h14"] },
  minus: { paths: ["M5 12h14"] },
  trash: { paths: ["M5 7h14", "M10 7V4h4v3", "M7 7l1 13h8l1-13"] },
  copy: { paths: ["M8 8h11v11H8z", "M5 16V5h11"] },
  edit: { paths: ["M4 20h4L19 9l-4-4L4 16z", "M13.5 6.5l4 4"] },
  export: { paths: ["M12 15V4", "M12 4L7.5 8.5", "M12 4l4.5 4.5", "M5 14v6h14v-6"] },
  import: { paths: ["M12 4v11", "M12 15l-4.5-4.5", "M12 15l4.5-4.5", "M5 14v6h14v-6"] },
  download: { paths: ["M12 4v11", "M12 15l-4.5-4.5", "M12 15l4.5-4.5", "M5 20h14"] },
  share: { paths: ["M6 12a2.5 2.5 0 1 0 5 0a2.5 2.5 0 0 0-5 0", "M14 5.5a2.5 2.5 0 1 0 5 0a2.5 2.5 0 0 0-5 0", "M14 18.5a2.5 2.5 0 1 0 5 0a2.5 2.5 0 0 0-5 0", "M8.2 10.8l6.6-4", "M8.2 13.2l6.6 4"] },
  open: { paths: ["M14 4h6v6", "M20 4l-9 9", "M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"] },
  back: { paths: ["M15 18l-6-6 6-6", "M9 12h11"] },
  next: { paths: ["M4 12h16", "M14 6l6 6-6 6"] },
  older: { paths: ["M9.5 6l6 6-6 6"] },
  newer: { paths: ["M14.5 6l-6 6 6 6"] },
  settings: { paths: ["M12 9a3 3 0 1 0 0 6a3 3 0 0 0 0-6z", "M12 2v2", "M12 20v2", "M4.9 4.9l1.4 1.4", "M17.7 17.7l1.4 1.4", "M2 12h2", "M20 12h2", "M4.9 19.1l1.4-1.4", "M17.7 6.3l1.4-1.4", "M12 6a6 6 0 1 0 0 12a6 6 0 0 0 0-12z"] },
  general: { paths: ["M4 6h16", "M4 12h16", "M4 18h16", "M9 4v4", "M15 10v4", "M8 16v4"] },
  users: { paths: ["M9 5a3 3 0 1 0 0 6a3 3 0 0 0 0-6z", "M3.5 19a5.5 5.5 0 0 1 11 0", "M15.5 5.2a3 3 0 0 1 0 5.6", "M17 14.2a5.5 5.5 0 0 1 3.5 4.8"] },
  groups: { paths: ["M12 3l9 5-9 5-9-5 9-5z", "M3 12.5l9 5 9-5", "M3 17l9 5 9-5"] },
  views: { paths: ["M3 3h8v8H3z", "M13 3h8v5h-8z", "M13 10h8v11h-8z", "M3 13h8v8H3z"] },
  recording: { paths: ["M4 19V5", "M4 19h16", "M8 16v-5", "M12 16V7", "M16 16V9", "M20 16v-3"] },
  server: { paths: ["M3 4h18v7H3z", "M3 13h18v7H3z", "M7 7.5h.01", "M7 16.5h.01"] },
  privacy: { paths: ["M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11z", "M9 12l2 2 4-4"] },
  cloud: { paths: ["M7 18a4 4 0 0 1-.8-7.9 6 6 0 0 1 11.5 1.5A3.5 3.5 0 0 1 17.5 18", "M12 20v-9", "M8 15l4-4 4 4"] },
  app: { paths: ["M6 2.5h12a2.5 2.5 0 0 1 2.5 2.5v14a2.5 2.5 0 0 1-2.5 2.5H6A2.5 2.5 0 0 1 3.5 19V5A2.5 2.5 0 0 1 6 2.5z", "M10 18.5h4"] },
  bookmark: { paths: ["M6 4h12v16l-6-4-6 4z"] },
  bookmarked: { fill: true, paths: ["M6 4h12v16l-6-4-6 4z"] },
  star: { paths: ["M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"] },
  starred: { fill: true, paths: ["M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"] },
  sparkle: { paths: ["M10 4c.6 4.2 2.8 6.4 7 7-4.2.6-6.4 2.8-7 7-.6-4.2-2.8-6.4-7-7 4.2-.6 6.4-2.8 7-7z", "M19 3v4", "M17 5h4"] },
  similar: { paths: ["M3 6h13v13H3z", "M8 3h11a2 2 0 0 1 2 2v11"] },
  expand: { paths: ["M8 3H3v5", "M16 3h5v5", "M3 16v5h5", "M21 16v5h-5"] },
  contract: { paths: ["M3 8h5V3", "M21 8h-5V3", "M3 16h5v5", "M21 16h-5v5"] },
  sound: { paths: ["M11 4l-6 5H2v6h3l6 5z", "M16 8a6 6 0 0 1 0 8", "M19 5a10 10 0 0 1 0 14"] },
  mute: { paths: ["M11 4l-6 5H2v6h3l6 5z", "M16 9l6 6", "M22 9l-6 6"] },
  microphone: { paths: ["M9 3h6a3 3 0 0 1 3 3v5a6 6 0 0 1-12 0V6a3 3 0 0 1 3-3z", "M5 11a7 7 0 0 0 14 0", "M12 18v3", "M8 21h8"] },
  ptz: { paths: ["M12 3v18", "M3 12h18", "M9 6l3-3 3 3", "M9 18l3 3 3-3", "M6 9l-3 3 3 3", "M18 9l3 3-3 3"] },
  snapshot: { paths: ["M3 7h4l2-3h6l2 3h4v13H3z", "M12 9a4 4 0 1 0 0 8a4 4 0 0 0 0-8z"] },
  overview: { paths: ["M5 20v-8", "M12 20V4", "M19 20v-5"] },
  analytics: { paths: ["M4 20V4", "M4 20h16", "M8 16l4-6 3 3 5-8"] },
  checklist: { paths: ["M4 6l1.5 1.5L8 5", "M11 6h9", "M4 12l1.5 1.5L8 11", "M11 12h9", "M4 18l1.5 1.5L8 17", "M11 18h9"] },
  record: { paths: ["M12 4a8 8 0 1 0 0 16a8 8 0 0 0 0-16z", "M12 9a3 3 0 1 0 0 6a3 3 0 0 0 0-6z"] },
  calendar: { paths: ["M4 6h16v15H4z", "M4 10h16", "M8 3v4", "M16 3v4"] },
  filter: { paths: ["M4 5h16l-6 8v6l-4-2v-4z"] },
  columns: { paths: ["M4 5h16v14H4z", "M10 5v14", "M15 5v14"] },
  broadcast: { paths: ["M12 9a3 3 0 1 0 0 6a3 3 0 0 0 0-6z", "M6.3 6.3a8 8 0 0 0 0 11.4", "M17.7 6.3a8 8 0 0 1 0 11.4"] },
  clock: { paths: ["M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18z", "M12 7v5l3 2"] },
});

/**
 * Create a coherent inline SVG icon in the active icon set (Phosphor default,
 * classic stroke alternative). Icons are decorative (`aria-hidden`); the
 * surrounding control always carries an accessible name.
 *
 * @param {string} name
 * @param {number} [size]
 * @param {string} [className]
 * @returns {SVGSVGElement}
 */
export function createIcon(name, size = 20, className = "") {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  svg.setAttribute("data-vl-icon", String(name));
  svg.setAttribute("data-vl-icon-size", String(size));
  if (className) {
    svg.setAttribute("class", className);
    svg.setAttribute("data-vl-icon-class", String(className));
  }
  if (activeIconSet === "classic") {
    const definition = CLASSIC_ICON_DEFS[name] || CLASSIC_ICON_DEFS.camera;
    svg.setAttribute("viewBox", "0 0 24 24");
    if (definition.fill) {
      svg.setAttribute("fill", "currentColor");
      svg.setAttribute("stroke", "none");
    } else {
      svg.setAttribute("fill", "none");
      svg.setAttribute("stroke", "currentColor");
      svg.setAttribute("stroke-width", "1.7");
      svg.setAttribute("stroke-linecap", "round");
      svg.setAttribute("stroke-linejoin", "round");
    }
    for (const pathData of definition.paths) {
      const path = document.createElementNS(SVG_NS, "path");
      path.setAttribute("d", pathData);
      svg.appendChild(path);
    }
    return svg;
  }
  const markup = PHOSPHOR_ICONS[name] || PHOSPHOR_ICONS.camera;
  svg.setAttribute("viewBox", "0 0 256 256");
  svg.setAttribute("fill", "currentColor");
  svg.setAttribute("stroke", "none");
  svg.innerHTML = markup;
  return svg;
}

/**
 * Re-render every inline icon created by createIcon inside a subtree, used
 * when the appearance icon set switches between Phosphor and Classic.
 * @param {Node} root
 */
export function refreshIcons(root) {
  if (!root || typeof root.querySelectorAll !== "function") return;
  for (const svg of [...root.querySelectorAll("svg[data-vl-icon]")]) {
    const name = svg.getAttribute("data-vl-icon") || "camera";
    const size = Number(svg.getAttribute("data-vl-icon-size")) || 20;
    const className = svg.getAttribute("data-vl-icon-class") || "";
    const next = createIcon(name, size, className);
    if (svg.parentNode) svg.parentNode.replaceChild(next, svg);
  }
}
