# Vendored browser media libraries

- `mpegts.min.js` — mpegts.js 1.8.2 (Apache-2.0, see LICENSE-mpegts.txt).
  Used only for browser playback of Videoloft's MPEG-TS event clips.
- `hls.light.min.js` — hls.js 1.7.5 light build (Apache-2.0, see LICENSE-hls.txt).
  Used only as a local HLS fallback when native HLS is unavailable.

Both libraries are served from the integration's static panel asset path on the
local Home Assistant origin (public static assets, like Home Assistant's own
frontend files); no CDN or external host is used at runtime.
