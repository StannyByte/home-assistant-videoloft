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

A custom **Videoloft integration for Home Assistant**.

This integration lets you bring **Videoloft cameras into Home Assistant** for **live streaming**, **LPR-based automations**, and **AI event search**.

## What it does

- View Videoloft camera streams inside Home Assistant
- Use Videoloft LPR events in Home Assistant automations
- Search Videoloft events using natural language with Google Gemini
- Access everything through a dedicated Home Assistant sidebar panel
- Set it up through the UI with no YAML required

## Features

### Live camera streaming
Watch your Videoloft cameras directly inside Home Assistant using the built-in panel.

### LPR automations
Expose license plate recognition events so you can trigger Home Assistant automations from matched vehicles.

### AI event search
Search recorded events using natural language via Google Gemini.

### UI setup
Configure the integration through Home Assistant’s standard integration flow.

## Requirements

- Home Assistant
- A Videoloft account with at least one camera
- A Videoloft LPR subscription for license plate recognition features
- A Google Gemini API key for AI search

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
4. Enter your Videoloft credentials
5. Once configured, open the **Videoloft Cams** panel from the sidebar

## Usage

### Live view
Open the sidebar panel to view available Videoloft cameras.

### LPR automations
Use the LPR sensor entity in your automations.

Example entity:

```yaml
sensor.videoloft_lpr_matched_event
