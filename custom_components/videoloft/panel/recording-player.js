/* Same-origin recording decoder, shared by all three views. */
let mpegtsPromise = null;

export function safeRecordingUrl(value) {
  if (typeof value !== "string" || !value || value.startsWith("//")) return null;
  try {
    const base = globalThis.location?.origin;
    if (!base) return null;
    const url = new URL(value, base);
    if (url.origin !== base || !/^\/api\/videoloft\/media\/[^/]+\/clip\.(mp4|ts)$/.test(url.pathname)) return null;
    return url.pathname + url.search;
  } catch { return null; }
}

export function recordingExtension(url) {
  return safeRecordingUrl(url)?.split("?")[0].endsWith(".mp4") ? "mp4" : "ts";
}

// A native video element already handles MP4 demux, buffering and Range
// seeking. Match the small lifecycle interface used by the legacy TS player.
const nativeRecording = {
  Events: { ERROR: "error" },
  createPlayer({ url }) {
    let video = null;
    const listeners = new Set();
    const fail = () => { for (const listener of listeners) listener(); };
    function detach() {
      if (!video) return;
      video.removeEventListener("error", fail);
      video.pause();
      video.removeAttribute("src");
      video.load();
      video = null;
    }
    return {
      on(type, listener) { if (type === "error") listeners.add(listener); },
      attachMediaElement(element) {
        detach();
        video = element;
        video.addEventListener("error", fail);
      },
      load() {
        if (!video) throw new Error("Video not attached.");
        video.src = url;
        video.load();
      },
      play() { return video?.play(); },
      pause() { video?.pause(); },
      unload() {
        if (!video) return;
        video.pause();
        video.removeAttribute("src");
        video.load();
      },
      detachMediaElement: detach,
      destroy() { detach(); listeners.clear(); },
    };
  },
};

export function loadRecordingDecoder(url, root) {
  const safe = safeRecordingUrl(url);
  if (!safe) return Promise.reject(new Error("Recording unavailable."));
  if (recordingExtension(safe) === "mp4") return Promise.resolve(nativeRecording);
  const existing = typeof globalThis !== "undefined" ? globalThis.mpegts : null;
  if (existing && typeof existing.createPlayer === "function") {
    return Promise.resolve(existing);
  }
  if (mpegtsPromise) return mpegtsPromise;
  mpegtsPromise = new Promise((resolve, reject) => {
    if (typeof document === "undefined") {
      reject(new Error("Video decoder is not available."));
      return;
    }
    const script = document.createElement("script");
    script.src = new URL("./vendor/mpegts.min.js", import.meta.url).href;
    script.async = true;
    script.dataset.vlMpegts = "1";
    let settled = false;
    const cleanup = () => {
      script.removeEventListener("load", onLoad);
      script.removeEventListener("error", onError);
    };
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanup();
      if (error) {
        script.remove();
        reject(error);
        return;
      }
      const lib = typeof globalThis !== "undefined" ? globalThis.mpegts : null;
      if (lib && typeof lib.createPlayer === "function") resolve(lib);
      else { script.remove(); reject(new Error("Video decoder is not available.")); }
    };
    const onLoad = () => finish();
    const onError = () => finish(new Error("Video decoder could not be loaded."));
    const timer = setTimeout(() => finish(new Error("Video decoder timed out.")), 8000);
    script.addEventListener("load", onLoad);
    script.addEventListener("error", onError);
    const host =
      (typeof document !== "undefined" && (document.head || document.documentElement)) ||
      root ||
      null;
    if (!host) {
      finish(new Error("Video decoder is not available."));
      return;
    }
    host.appendChild(script);
  }).catch((error) => {
    mpegtsPromise = null;
    throw error;
  });
  return mpegtsPromise;
}


export function createRecordingPlayer(lib, url) {
  url = safeRecordingUrl(url);
  if (!url) throw new Error("Recording unavailable.");
  // Let the transport stream declare its actual tracks, including silent clips.
  return lib.createPlayer(
    { type: "mpegts", url, isLive: false, cors: false },
    { enableWorker: false, enableStashBuffer: false, lazyLoad: false, autoCleanupSourceBuffer: true }
  );
}
