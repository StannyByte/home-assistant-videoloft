/**
 * On-demand live video player for the Videoloft panel.
 *
 * WebRTC uses a single-shot WHEP negotiation: a recvonly transceiver, one
 * offer with gathered ICE candidates (bounded wait), POST of the SDP to the
 * Home Assistant-proxied WHEP URL, then the SDP answer. HLS falls back to
 * native playback when the browser supports it (or to a bundled Hls.js
 * constructor supplied by the host). No CDN script is ever loaded here.
 */

const DEFAULT_ICE_GATHERING_TIMEOUT_MS = 1500;
const DEFAULT_TRACK_TIMEOUT_MS = 8000;
const DEFAULT_REQUEST_TIMEOUT_MS = 10000;
const DEFAULT_HLS_TIMEOUT_MS = 18000;

export class LivePlayerError extends Error {
  /**
   * @param {string} message
   * @param {string} [code]
   */
  constructor(message, code = "failed") {
    super(message);
    this.name = "LivePlayerError";
    this.code = code;
  }
}

function stoppedError() {
  return new LivePlayerError("Live playback was stopped.", "stopped");
}

/**
 * @param {HTMLVideoElement | null | undefined} videoEl
 * @returns {boolean}
 */
export function supportsNativeHls(videoEl) {
  if (!videoEl || typeof videoEl.canPlayType !== "function") return false;
  try {
    return Boolean(
      videoEl.canPlayType("application/vnd.apple.mpegurl") ||
        videoEl.canPlayType("application/x-mpegURL"),
    );
  } catch {
    return false;
  }
}

function prepareVideoElement(videoEl, opts) {
  videoEl.muted = opts.muted !== false;
  videoEl.autoplay = true;
  videoEl.playsInline = true;
  try {
    videoEl.controls = false;
  } catch {
    // Ignore read-only mock elements.
  }
  try {
    videoEl.setAttribute("playsinline", "");
  } catch {
    // Ignore read-only mock elements.
  }
}

function releaseVideo(videoEl) {
  if (!videoEl) return;
  try {
    videoEl.pause?.();
  } catch {
    // Ignore pause failures while tearing down.
  }
  const stream = videoEl.srcObject;
  if (stream && typeof stream.getTracks === "function") {
    for (const track of stream.getTracks()) {
      try {
        track.stop();
      } catch {
        // Track may already be stopped.
      }
    }
  }
  try {
    videoEl.srcObject = null;
  } catch {
    // srcObject may be read-only on a mock.
  }
  try {
    if (typeof videoEl.getAttribute === "function" && videoEl.getAttribute("src") !== null) {
      videoEl.removeAttribute("src");
      videoEl.load?.();
    }
  } catch {
    // Ignore cleanup failures.
  }
}

function teardownPeer(peer) {
  if (!peer) return;
  try {
    peer.getSenders?.().forEach((sender) => sender.track?.stop?.());
  } catch {
    // Best effort.
  }
  try {
    peer.getReceivers?.().forEach((receiver) => receiver.track?.stop?.());
  } catch {
    // Best effort.
  }
  try {
    peer.close?.();
  } catch {
    // Ignore close errors.
  }
}

function ensureCandidateLines(sdp, candidates) {
  let out = String(sdp || "");
  if (!out) return out;
  if (!out.endsWith("\n")) out += "\r\n";
  for (const candidate of candidates) {
    if (!candidate) continue;
    const line = `a=${candidate}`;
    if (out.includes(line)) continue;
    out += `${line}\r\n`;
  }
  return out;
}

async function fetchWithTimeout(url, init, timeoutMs, stopSignal) {
  const controller = new AbortController();
  let timedOut = false;
  const onStop = () => {
    try {
      controller.abort();
    } catch {
      // Ignore abort errors.
    }
  };
  if (stopSignal.aborted) throw stoppedError();
  stopSignal.addEventListener("abort", onStop, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      controller.abort();
    } catch {
      // Ignore abort errors.
    }
  }, Math.max(1, timeoutMs));
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch {
    if (stopSignal.aborted) throw stoppedError();
    if (timedOut) {
      throw new LivePlayerError("Live video connection timed out.", "timeout");
    }
    throw new LivePlayerError("Could not reach the live video service.", "network");
  } finally {
    clearTimeout(timer);
    stopSignal.removeEventListener("abort", onStop);
  }
}

function waitForIceGathering(peer, timeoutMs, stopSignal) {
  if (peer.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      peer.removeEventListener("icegatheringstatechange", onStateChange);
      stopSignal.removeEventListener("abort", finish);
      resolve();
    };
    const onStateChange = () => {
      if (peer.iceGatheringState === "complete") finish();
    };
    const timer = setTimeout(finish, Math.max(0, timeoutMs));
    peer.addEventListener("icegatheringstatechange", onStateChange);
    stopSignal.addEventListener("abort", finish, { once: true });
    onStateChange();
  });
}

function waitForTrack(peer, videoEl, stopSignal, timeoutMs) {
  return new Promise((resolve, reject) => {
    let done = false;
    const cleanup = () => {
      clearTimeout(timer);
      peer.removeEventListener("track", onTrack);
      peer.removeEventListener("connectionstatechange", onConnection);
      stopSignal.removeEventListener("abort", onAbort);
    };
    const finish = (error) => {
      if (done) return;
      done = true;
      cleanup();
      if (error) reject(error);
      else resolve();
    };
    const onTrack = (event) => {
      if (!event || !event.track || event.track.kind !== "video") return;
      let stream = event.streams && event.streams[0];
      if (!stream && typeof MediaStream !== "undefined") {
        stream = new MediaStream([event.track]);
      }
      if (!stream) {
        finish(new LivePlayerError("Live video did not provide a playable stream.", "webrtc_failed"));
        return;
      }
      try {
        videoEl.srcObject = stream;
      } catch {
        finish(new LivePlayerError("Live video could not be attached.", "webrtc_failed"));
        return;
      }
      finish();
    };
    const onConnection = () => {
      if (peer.connectionState === "failed" || peer.connectionState === "closed") {
        finish(new LivePlayerError("WebRTC connection failed.", "webrtc_failed"));
      }
    };
    const onAbort = () => finish(stoppedError());
    const timer = setTimeout(() => {
      finish(new LivePlayerError("Live video timed out while connecting.", "timeout"));
    }, Math.max(1, timeoutMs));
    peer.addEventListener("track", onTrack);
    peer.addEventListener("connectionstatechange", onConnection);
    stopSignal.addEventListener("abort", onAbort, { once: true });
    if (stopSignal.aborted) onAbort();
  });
}

function waitForPlayback(videoEl, stopSignal, timeoutMs, kind = "hls") {
  return new Promise((resolve, reject) => {
    let done = false;
    const cleanup = () => {
      clearTimeout(timer);
      videoEl.removeEventListener("playing", onPlaying);
      videoEl.removeEventListener("error", onError);
      stopSignal.removeEventListener("abort", onAbort);
    };
    const finish = (error) => {
      if (done) return;
      done = true;
      cleanup();
      if (error) reject(error);
      else resolve();
    };
    const onPlaying = () => finish();
    const onError = () => finish(new LivePlayerError("Live playback failed.", `${kind}_failed`));
    const onAbort = () => finish(stoppedError());
    const timer = setTimeout(() => {
      finish(new LivePlayerError("Live playback timed out.", "timeout"));
    }, Math.max(1, timeoutMs));
    videoEl.addEventListener("playing", onPlaying);
    videoEl.addEventListener("error", onError);
    stopSignal.addEventListener("abort", onAbort, { once: true });
    if (stopSignal.aborted) {
      onAbort();
      return;
    }
    let playback;
    try {
      playback = videoEl.play?.();
    } catch {
      finish(new LivePlayerError("Live playback could not start.", `${kind}_failed`));
      return;
    }
    if (playback && typeof playback.then === "function") {
      playback.then(
        () => finish(),
        (error) => {
          const message =
            error && error.name === "NotAllowedError"
              ? "Playback was blocked by the browser."
              : "Live playback could not start.";
          finish(new LivePlayerError(message, `${kind}_failed`));
        },
      );
    }
  });
}

function combinedErrorMessage(errors) {
  const meaningful = errors.filter((error) => error && error.code !== "hls_unsupported");
  if (errors.some((error) => error && error.code === "hls_unsupported")) {
    const detail = meaningful.length
      ? `${meaningful[meaningful.length - 1].message} `
      : "";
    return `${detail}HLS playback is not supported in this browser.`.trim();
  }
  if (meaningful.length) return meaningful[meaningful.length - 1].message;
  return "Live video could not start.";
}

/**
 * Create a live player bound to one video element. Call `play()` to start,
 * and always call `stop()`/`cleanup()` when the viewer closes or pauses.
 *
 * @param {HTMLVideoElement} videoEl
 * @param {{
 *   webrtcUrl?: string | null,
 *   hlsUrl?: string | null,
 *   prefer?: "webrtc" | "hls",
 *   iceGatheringTimeoutMs?: number,
 *   timeoutMs?: number,
 *   trackTimeoutMs?: number,
 *   requestTimeoutMs?: number,
 *   hlsTimeoutMs?: number,
 *   rtcConfig?: RTCConfiguration,
 *   pcConfig?: RTCConfiguration,
 *   muted?: boolean,
 *   Hls?: any,
 *   onState?: (detail: {state: string, protocol: string | null, error: string | null}) => void,
 * }} [opts]
 */
export function createLivePlayer(videoEl, opts = {}) {
  if (!videoEl) throw new Error("A video element is required.");

  let state = "idle";
  let protocol = null;
  let attempt = 0;
  let stopRequested = false;
  let activePromise = null;
  let currentController = null;
  let currentPeer = null;
  let currentHls = null;

  function notify(detail) {
    if (typeof opts.onState !== "function") return;
    try {
      opts.onState(detail);
    } catch {
      // A UI callback must never break stream cleanup.
    }
  }

  function setState(next, extra = {}) {
    state = next;
    if (next === "live") protocol = extra.protocol || protocol;
    else if (next !== "connecting") protocol = null;
    notify({ state, protocol: next === "live" ? protocol : null, error: extra.error || null });
  }

  function releaseCurrent() {
    const controller = currentController;
    currentController = null;
    if (controller && !controller.signal.aborted) {
      try {
        controller.abort();
      } catch {
        // Ignore abort errors.
      }
    }
    const peer = currentPeer;
    currentPeer = null;
    if (peer) {
      peer.ontrack = null;
      peer.onconnectionstatechange = null;
      peer.onicecandidate = null;
      teardownPeer(peer);
    }
    const hls = currentHls;
    currentHls = null;
    if (hls) {
      try {
        hls.destroy?.();
      } catch {
        // Ignore hls.js teardown errors.
      }
    }
    releaseVideo(videoEl);
  }

  function isCurrent(runId) {
    return runId === attempt && !stopRequested;
  }

  async function attemptWebrtc(runId) {
    if (typeof RTCPeerConnection === "undefined") {
      throw new LivePlayerError("WebRTC is not supported in this browser.", "webrtc_unsupported");
    }
    const controller = new AbortController();
    currentController = controller;
    const peer = new RTCPeerConnection(opts.rtcConfig || opts.pcConfig || { iceServers: [] });
    currentPeer = peer;
    const cleanups = [];
    try {
      peer.addTransceiver("video", { direction: "recvonly" });
      const candidates = [];
      const onIceCandidate = (event) => {
        if (event && event.candidate && event.candidate.candidate) {
          candidates.push(event.candidate.candidate);
        }
      };
      peer.addEventListener("icecandidate", onIceCandidate);
      cleanups.push(() => peer.removeEventListener("icecandidate", onIceCandidate));

      const offer = await peer.createOffer();
      if (!isCurrent(runId)) throw stoppedError();
      await peer.setLocalDescription(offer);
      if (!isCurrent(runId)) throw stoppedError();

      const iceTimeout = opts.iceGatheringTimeoutMs ?? opts.timeoutMs ?? DEFAULT_ICE_GATHERING_TIMEOUT_MS;
      await waitForIceGathering(peer, iceTimeout, controller.signal);
      if (controller.signal.aborted || !isCurrent(runId)) throw stoppedError();

      let sdp =
        (peer.localDescription && peer.localDescription.sdp) || (offer && offer.sdp) || "";
      sdp = ensureCandidateLines(sdp, candidates);
      if (!sdp) {
        throw new LivePlayerError("The WebRTC offer could not be created.", "webrtc_failed");
      }

      const response = await fetchWithTimeout(
        opts.webrtcUrl,
        {
          method: "POST",
          headers: { "Content-Type": "application/sdp", Accept: "application/sdp" },
          body: sdp,
          credentials: "same-origin",
          cache: "no-store",
        },
        opts.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
        controller.signal,
      );
      if (!isCurrent(runId)) throw stoppedError();
      if (!response || !response.ok) {
        const status = response ? response.status : 0;
        const code =
          status === 401 || status === 403 ? "webrtc_unauthorized" : "webrtc_failed";
        throw new LivePlayerError(
          status ? `Live video negotiation failed (${status}).` : "Live video negotiation failed.",
          code,
        );
      }
      const answer = await response.text();
      if (!answer || !answer.trim()) {
        throw new LivePlayerError("Live video negotiation returned no answer.", "webrtc_failed");
      }
      if (!isCurrent(runId)) throw stoppedError();

      const trackPromise = waitForTrack(
        peer,
        videoEl,
        controller.signal,
        opts.trackTimeoutMs ?? DEFAULT_TRACK_TIMEOUT_MS,
      );
      await Promise.all([peer.setRemoteDescription({ type: "answer", sdp: answer }), trackPromise]);
      if (!isCurrent(runId)) throw stoppedError();
      // An accepted remote track is not proof of decoded video. Keep the
      // Connecting state until video.play() actually resolves/playing fires;
      // if it doesn't, try HLS instead of claiming a black video is Live.
      await waitForPlayback(videoEl, controller.signal, opts.trackTimeoutMs ?? DEFAULT_TRACK_TIMEOUT_MS, "webrtc");
      if (!isCurrent(runId)) throw stoppedError();

      peer.onconnectionstatechange = () => {
        if (currentPeer !== peer || state !== "live") return;
        if (peer.connectionState === "failed" || peer.connectionState === "closed") {
          const message = "Live video connection was lost.";
          releaseCurrent();
          setState("error", { error: message });
        }
      };
      return { protocol: "webrtc" };
    } finally {
      for (const cleanup of cleanups) cleanup();
    }
  }

  async function loadHlsCtor() {
    let HlsCtor =
      opts.Hls || (typeof globalThis !== "undefined" ? globalThis.Hls : null);
    if (HlsCtor) return HlsCtor;
    try {
      await import("/videoloft_panel/vendor/hls.light.min.js");
    } catch {
      // Vendor asset may not be loaded in isolated tests; fall back honestly.
    }
    return opts.Hls || (typeof globalThis !== "undefined" ? globalThis.Hls : null);
  }

  async function attemptHls(runId) {
    const HlsCtor = await loadHlsCtor();
    const controller = new AbortController();
    currentController = controller;

    if (
      HlsCtor &&
      typeof HlsCtor.isSupported === "function" &&
      HlsCtor.isSupported()
    ) {
      const hls = new HlsCtor({ enableWorker: true });
      currentHls = hls;
      const events = HlsCtor.Events || {};
      await new Promise((resolve, reject) => {
        let done = false;
        const cleanup = () => {
          clearTimeout(timer);
          controller.signal.removeEventListener("abort", onAbort);
          hls.off?.(events.ERROR, onError);
          hls.off?.(events.MANIFEST_PARSED, onParsed);
        };
        const finish = (error) => {
          if (done) return;
          done = true;
          cleanup();
          if (error) reject(error);
          else resolve();
        };
        const onParsed = () => finish();
        const onError = (_event, data) => {
          if (!data || data.fatal !== false) {
            finish(new LivePlayerError("HLS playback failed.", "hls_failed"));
          }
        };
        const onAbort = () => finish(stoppedError());
        const timer = setTimeout(() => {
          finish(new LivePlayerError("HLS playback timed out.", "timeout"));
        }, Math.max(1, opts.hlsTimeoutMs ?? DEFAULT_HLS_TIMEOUT_MS));
        hls.on?.(events.ERROR, onError);
        hls.on?.(events.MANIFEST_PARSED, onParsed);
        controller.signal.addEventListener("abort", onAbort, { once: true });
        if (controller.signal.aborted) {
          onAbort();
          return;
        }
        try {
          hls.loadSource(opts.hlsUrl);
          hls.attachMedia(videoEl);
        } catch {
          finish(new LivePlayerError("HLS playback could not start.", "hls_failed"));
        }
      });
      if (!isCurrent(runId)) throw stoppedError();
      await waitForPlayback(
        videoEl,
        controller.signal,
        opts.hlsTimeoutMs ?? DEFAULT_HLS_TIMEOUT_MS,
      );
      if (!isCurrent(runId)) throw stoppedError();
      hls.on?.(events.ERROR, (_event, data) => {
        if (data?.fatal && currentHls === hls && isCurrent(runId) && state === "live") {
          releaseCurrent();
          setState("error", { error: "Live video connection was lost." });
        }
      });
      return { protocol: "hls" };
    }

    if (!supportsNativeHls(videoEl)) {
      throw new LivePlayerError("HLS playback is not supported in this browser.", "hls_unsupported");
    }
    try {
      if (!isCurrent(runId)) throw stoppedError();
      videoEl.src = opts.hlsUrl;
      videoEl.load?.();
      await waitForPlayback(
        videoEl,
        controller.signal,
        opts.hlsTimeoutMs ?? DEFAULT_HLS_TIMEOUT_MS,
      );
      if (!isCurrent(runId)) throw stoppedError();
      return { protocol: "hls" };
    } catch (error) {
      if (error instanceof LivePlayerError) throw error;
      if (controller.signal.aborted) throw stoppedError();
      throw new LivePlayerError("HLS playback could not start.", "hls_failed");
    }
  }

  async function runPlay(runId) {
    const order = [];
    const webrtcUrl = opts.webrtcUrl || null;
    const hlsUrl = opts.hlsUrl || null;
    if (opts.prefer === "hls") {
      if (hlsUrl) order.push("hls");
      if (webrtcUrl) order.push("webrtc");
    } else {
      if (webrtcUrl) order.push("webrtc");
      if (hlsUrl) order.push("hls");
    }
    if (!order.length) {
      const error = new LivePlayerError("No playable live stream was provided.", "unavailable");
      setState("error", { error: error.message });
      throw error;
    }
    const errors = [];
    for (const kind of order) {
      if (!isCurrent(runId)) throw stoppedError();
      try {
        if (kind === "webrtc") {
          await attemptWebrtc(runId);
        } else {
          await attemptHls(runId);
        }
        if (!isCurrent(runId)) throw stoppedError();
        protocol = kind;
        setState("live", { protocol: kind });
        return { protocol: kind, source: kind };
      } catch (error) {
        if (!isCurrent(runId)) throw stoppedError();
        if (error instanceof LivePlayerError && error.code === "stopped") {
          releaseCurrent();
          throw error;
        }
        const wrapped =
          error instanceof LivePlayerError
            ? error
            : new LivePlayerError("Live video could not start.", "failed");
        errors.push(wrapped);
        releaseCurrent();
      }
    }
    const finalError = new LivePlayerError(combinedErrorMessage(errors), "failed");
    setState("error", { error: finalError.message });
    throw finalError;
  }

  function play() {
    if (state === "live") {
      return Promise.resolve({ protocol: protocol || "webrtc", source: protocol || "webrtc" });
    }
    if (state === "connecting" && activePromise) return activePromise;
    stopRequested = false;
    const runId = ++attempt;
    releaseCurrent();
    prepareVideoElement(videoEl, opts);
    setState("connecting", { protocol: null });
    const promise = runPlay(runId);
    activePromise = promise;
    promise.then(
      () => {
        if (activePromise === promise) activePromise = null;
      },
      () => {
        if (activePromise === promise) activePromise = null;
      },
    );
    return promise;
  }

  function stop() {
    stopRequested = true;
    attempt += 1;
    releaseCurrent();
    setState("stopped");
  }

  return {
    play,
    stop,
    cleanup: stop,
    destroy: stop,
    get protocol() {
      return protocol;
    },
    get state() {
      return state;
    },
  };
}

/**
 * @param {ReturnType<typeof createLivePlayer> | null | undefined} player
 */
export function stopLivePlayer(player) {
  if (player && typeof player.stop === "function") player.stop();
}

/**
 * @param {ReturnType<typeof createLivePlayer> | null | undefined} player
 */
export function cleanupLivePlayer(player) {
  if (player && typeof player.cleanup === "function") player.cleanup();
  else if (player && typeof player.stop === "function") player.stop();
}
