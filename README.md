# Videoloft for Home Assistant

Your Videoloft cameras, recordings and smart detections in one native Home Assistant panel.

[![Install with HACS](https://my.home-assistant.io/badges/hacs_repository.svg)](https://my.home-assistant.io/redirect/hacs_repository/?owner=StannyByte&repository=home-assistant-videoloft&category=integration)

![Live camera wall](docs/screenshots/desktop-live.webp)

**Live · Events · Timeline · Dashboard · Settings**

<p align="center">
  <img src="docs/screenshots/mobile-live.webp" alt="Mobile live view" width="260">
  &nbsp;
  <img src="docs/screenshots/mobile-event.webp" alt="Mobile event playback" width="260">
</p>

<details>
<summary>More screenshots</summary>

![Events gallery](docs/screenshots/desktop-events.webp)

![Timeline](docs/screenshots/desktop-timeline.webp)

![Dashboard](docs/screenshots/desktop-dashboard.webp)

[Camera inventory](docs/screenshots/desktop-cameras.webp) · [Mobile events](docs/screenshots/mobile-events.webp) · [Mobile dashboard](docs/screenshots/mobile-dashboard.webp)

</details>

*Screenshots use generated CCTV imagery and example data.*

## Install

Requires Home Assistant **2026.2.0+** and a Videoloft account.

1. Open the HACS install button above, or add [this repository](https://github.com/StannyByte/home-assistant-videoloft) as a custom integration in HACS.
2. Install **Videoloft** and restart Home Assistant.
3. Go to **Settings → Devices & services → Add integration**.
4. Search for **Videoloft**, sign in and open the sidebar panel.

No YAML required. For a manual installation, copy `custom_components/videoloft` from the [latest release](https://github.com/StannyByte/home-assistant-videoloft/releases) into your Home Assistant configuration's `custom_components` directory and restart.

## Features

- On-demand live streams with WebRTC and HLS fallback.
- Cloud event playback, filtering, clip downloads and an event timeline.
- Camera health and supported Smart Motion, people counting and LPR data.
- Native camera entities, read-only sensors and detection events for Home Assistant automations.
- Responsive desktop and mobile layouts, with adjustable themes.

Features depend on your Videoloft account and camera capabilities. The timeline shows available cloud event clips; event automations are polled rather than instant.

## Automations

Use the `videoloft_event` event and its detection types, or the included [automation blueprints](custom_components/videoloft/blueprints/automation/videoloft/) for smart events and LPR matches.

## Support

[Report an issue](https://github.com/StannyByte/home-assistant-videoloft/issues) · [Release notes](https://github.com/StannyByte/home-assistant-videoloft/releases)

Independent community integration maintained by [StannyByte](https://github.com/StannyByte). [MIT licence](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md).
