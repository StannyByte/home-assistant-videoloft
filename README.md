# Videoloft for Home Assistant

<p align="center">
  <a href="https://my.home-assistant.io/redirect/hacs_repository/?owner=StannyByte&repository=HomeAssistant-Videoloft&category=integration">
    <img src="https://img.shields.io/badge/HACS-Install-41BDF5.svg?style=for-the-badge" alt="Install via HACS">
  </a>
  <a href="https://github.com/StannyByte/HomeAssistant-Videoloft/releases">
    <img src="https://img.shields.io/github/v/release/StannyByte/HomeAssistant-Videoloft?style=for-the-badge" alt="Latest release">
  </a>
  <a href="LICENSE">
    <img src="https://img.shields.io/badge/License-MIT-yellow.svg?style=for-the-badge" alt="MIT License">
  </a>
</p>

A native **Videoloft integration for Home Assistant** with a built-in sidebar
panel for live viewing, cloud events, event-clip playback, an account dashboard
and settings, plus native entities and automation triggers for LPR and smart
cloud events.

## Features

- **Native sidebar panel** (`Videoloft`) registered through Home Assistant's
  authenticated custom-panel API, using your active Home Assistant theme plus
  optional built-in appearance themes.
- **Live view**: on-demand streams start automatically for the cameras you are
  viewing (WebRTC first, HLS fallback) and stop when no viewer is watching.
  Supports layouts, camera paging, focused mobile viewing, drag/drop ordering
  and a lower-bandwidth (SD) stream option when the camera provides one.
- **Events**: cloud events from your Videoloft cameras with thumbnails, labels,
  camera/date/type filters, saved views and a detail sheet with high-resolution
  stills where available.
- **Timeline / Playback**: event clips played in the browser from Videoloft's
  cloud clip endpoint (native MP4 via an authenticated proxy), with download and
  recording deep-links. Only real events are shown; continuous recording is not
  fabricated.
- **Dashboard**: camera health counts, recording/analytics/LPR summaries and
  live-session status from the integration runtime.
- **Settings**: camera details, LPR triggers, appearance and support links.
- **Entities and events**: camera, binary sensors, LPR matched-event sensor,
  last-event and per-camera event entities, and `videoloft_event` /
  `videoloft_lpr_matched` automation triggers.
- **Services**: `videoloft.refresh`, `videoloft.download_event` and
  `videoloft.snapshot`.
- **Blueprints**: ready-made automations for LPR matches, smart event triggers
  and camera-offline alerts.
- **UI setup**: config flow with reauthentication, options and diagnostics.
  No YAML is required.

## Requirements

- Home Assistant **2026.2.0** or newer.
- A Videoloft account with at least one camera.
- A Videoloft LPR subscription for license plate recognition features.

## Installation

### HACS (recommended)

[![Install via HACS](https://img.shields.io/badge/HACS-Install-41BDF5.svg?style=for-the-badge)](https://my.home-assistant.io/redirect/hacs_repository/?owner=StannyByte&repository=HomeAssistant-Videoloft&category=integration)

Or install manually through HACS:

1. Open **HACS**
2. Go to **Integrations**
3. Open the menu in the top right and select **Custom repositories**
4. Add this repository URL:

   `https://github.com/StannyByte/HomeAssistant-Videoloft`

5. Set the category to **Integration**
6. Install **Videoloft**
7. Restart Home Assistant

### Manual install

1. Download the [latest release](https://github.com/StannyByte/HomeAssistant-Videoloft/releases)
2. Copy the `custom_components/videoloft` folder into your Home Assistant `custom_components` directory
3. Restart Home Assistant

## Setup

1. In Home Assistant, go to **Settings > Devices & Services**
2. Click **Add Integration**
3. Search for **Videoloft**
4. Enter your Videoloft email and password
5. Once configured, open the **Videoloft** panel from the sidebar

The integration signs in with your Videoloft account and stores the session
token in memory. Credentials are stored in the Home Assistant config entry as
other integration credentials are; they are never logged.

## Panel

The sidebar panel has five views:

- **Live** — cameras stream automatically when visible; offline cameras do not
  start live sessions. Use the view menu for layouts, camera names, stream
  quality, presentation and camera arrangement.
- **Events** — browse, search and filter cloud events, open an event for labels,
  high-resolution still and recording link.
- **Timeline** — browse events on per-camera lanes for today or a selected
  range and play the actual event clip in the browser.
- **Dashboard** — account and integration health summary.
- **Settings** — cameras, LPR triggers, appearance and support links.

A camera selector in the sidebar (shared across views) filters the panel to
selected cameras. Selection, layouts, camera order, saved views and appearance
are stored in the browser only.

## Entities and automations

The integration creates native Home Assistant entities including:

- camera entity per Videoloft camera (thumbnail, stream source and WebRTC
  provider support)
- connectivity and status binary sensors
- `sensor.videoloft_lpr_matched_event` with legacy LPR attributes
  (`license_plate`, `make`, `model`, `color`, `alertid`, `recording_url`) plus
  `camera_name`, `direction`, `confidence` and short-lived `snapshot_url`
- last-event sensor and per-camera event entity for smart cloud events

Example automation using the LPR sensor:

```yaml
automation:
  - alias: Notify on Videoloft LPR match
    trigger:
      - platform: state
        entity_id: sensor.videoloft_lpr_matched_event
        not_from:
          - unknown
          - unavailable
    condition:
      - condition: template
        value_template: "{{ state_attr(trigger.entity_id, 'license_plate') not in (none, '') }}"
    action:
      - action: notify.mobile_app_phone
        data:
          title: Vehicle detected
          message: "{{ state_attr(trigger.entity_id, 'license_plate') }}"
```

The blueprints under `blueprints/automation/videoloft/` provide the same
patterns for LPR matches, smart events and camera-offline alerts.

### Services

| Service | Description |
| --- | --- |
| `videoloft.refresh` | Refresh the camera list from the Videoloft cloud API. |
| `videoloft.download_event` | Download an event clip (MP4) into `/media/videoloft/clips/`. |
| `videoloft.snapshot` | Save the latest camera thumbnail into `/media/videoloft/snapshots/` without starting live video. |

## Upgrading from v1

Upgrade through HACS or replace `custom_components/videoloft`, then restart Home
Assistant. Existing config entries, entity IDs, LPR sensor attributes and legacy
storage keys are preserved where possible. The integration no longer includes v1
AI event search; any stored v1 Gemini keys are left untouched but unused.

## Privacy and security

- All panel data goes through Home Assistant's authenticated WebSocket API.
- Media (thumbnails, live segments, event clips and stills) uses short-lived,
  scoped signed URLs served by Home Assistant; upstream credentials never leave
  the integration.
- Tokens, URLs containing tokens, passwords and license plates are not logged.
- Diagnostics are redacted.
- The panel treats all configured Videoloft accounts as visible to active Home
  Assistant users (normal single-household Home Assistant trust model). LPR
  trigger editing is admin-only.
- This integration is community-maintained and is not affiliated with or
  endorsed by Videoloft.

## Limitations

Verified against the public Videoloft web API contracts used by the integration:

- Continuous 24/7 cloud recording timelines and camera setting writes are not
  exposed; playback shows real event clips only, and camera/settings changes
  link to the Videoloft app.
- High-resolution stills, SD substreams, clip playback and event labels depend
  on your account/camera plan and firmware; the UI falls back honestly when an
  item is unavailable.
- AI natural-language event search is not included in v2.

## Troubleshooting

- **Reauthentication required**: Home Assistant raises a repair notification if
  the stored Videoloft credentials stop working. Reconfigure the integration
  and enter your current password.
- **Live does not start**: check the camera is online in the Videoloft app and
  that the Home Assistant host can reach Videoloft's cloud endpoints.
- **Events or clips missing**: refresh the panel; clip and label availability
  depends on your subscription and what Videoloft returns for the event.
- **Diagnostics**: download redacted diagnostics from the integration page
  (**Settings > Devices & Services > Videoloft > Download diagnostics**) when
  reporting an issue.

## Licence

MIT. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
