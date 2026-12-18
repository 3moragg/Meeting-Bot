# Meeting-Bot

Automated Discord voice-channel attendance tracking, warning strikes, role assignment, and Webhook Embed reporting bot built with Node.js and `discord.js`. Part of the **Gust** multi-bot suite managed via `run-bots.bat` alongside **Security-Bot** and **System-Bot**.

## Features

- **Voice Attendance Tracking:** Automatically records member joins, leaves, leaves-and-rejoins, and total active time inside designated meeting voice channels.
- **Warning Strikes:** Tracks absences, late entries, and early departures, with configurable strike escalation thresholds.
- **Role Assignment:** Grants or removes attendance, verified, or penalty roles automatically when thresholds or completion rules are met.
- **Webhook Embed Reports:** Dispatches structured end-of-meeting summaries (present members, durations, strikes, and role updates) via Discord Webhook.
- **Suite Compatibility:** Runs standalone on Windows PowerShell or alongside Security-Bot and System-Bot through `run-bots.bat`.

## Requirements

- **Node.js** (v18+ or v20+ LTS recommended; tested in local Windows development on Node.js v24.x)
- **npm**
- Discord Bot Token with **Guilds** and **Guild Voice States** intents enabled (plus **Guild Members** if syncing roles)
- Discord Webhook URL for meeting reports

## Setup

1. Navigate to the `Meeting-Bot` directory and install dependencies:
   ```bash
   npm install
