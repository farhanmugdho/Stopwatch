# ChronoTab

ChronoTab is a Manifest V3 browser extension (Chrome/Edge) that tracks the lifecycle of your browser tabs and shows a live **tab age** timer.

It records when tabs are opened, actively used, left unused, closed, and reopened (as new sessions), then presents the data in a small floating stopwatch overlay and a popup dashboard.

## Features

- **Live floating timer (HH:MM:SS)** on every page showing how long the current tab has been open (tab age).
- **Click-to-expand panel** with:
  - Current tab age, active time, and unused time
  - List of all currently open tracked tabs with per-tab durations
  - Closed-tab history (recent sessions)
  - Domain-level time aggregates
  - Recent activity intervals (active/unused) for the current tab
- **Popup dashboard** (click the extension icon) with the same summary.
- **Event-driven tracking** using Chrome extension APIs:
  - `tabs.onCreated`, `tabs.onActivated`, `tabs.onUpdated`, `tabs.onRemoved`
  - `windows.onFocusChanged`
  - `idle.onStateChanged` (60s idle detection interval)
- **Local persistence** via `chrome.storage.local` (no external server).
- **Service worker restart reconciliation** using alarms and tab queries.

## How time is measured

- **Tab age (Open)**: time since the tab was opened (keeps counting while the tab is in the background).
- **Active**: time while the tab was the focused active tab and the user was not idle/locked.
- **Unused**: time while the tab was open but not actively focused (or the system was idle/locked).

> Note: "Active" is an estimate based on browser focus and idle signals, not actual human attention.

## Project structure

```text
.
├── manifest.json      # Extension manifest (MV3)
├── background.js      # Service worker: tracking engine + storage
├── content.js         # Floating timer overlay + expandable panel (Shadow DOM)
├── popup.html         # Popup UI
├── popup.css          # Popup styles
├── popup.js           # Popup logic
└── icons/
    ├── icon16.png
    ├── icon48.png
    └── icon128.png
```

## Install (Chrome / Edge)

1. Download or clone this repository.
2. Open `chrome://extensions/` (Chrome) or `edge://extensions/` (Edge).
3. Enable **Developer mode**.
4. Click **Load unpacked**.
5. Select the project folder (the folder containing `manifest.json`).
6. Open any website — the ChronoTab timer pill will appear in the bottom-right corner.

## Usage

- **Floating pill**: shows the current tab's age (`HH:MM:SS`).
- **Click the pill**: opens a panel with open tabs, history, and domain aggregates.
- **Extension popup**: click the ChronoTab icon in the toolbar for a quick dashboard.
- **Clear history**: use the "Clear history" button in the panel to remove closed-session records.

## Privacy

- All tracking data is stored **locally** in your browser (`chrome.storage.local`).
- The extension does **not** collect page content, keystrokes, or form data.
- No data is sent to any server.

## Limitations / notes

- Browser-internal pages (like `chrome://` or the Edge extensions page) may not allow content script overlays; the popup still works.
- If the browser shuts down abruptly, the exact close time of open tabs may be unknown. ChronoTab marks such sessions as *closed (estimated)* during reconciliation.
- Active/unused time is based on focus and idle signals.

## MVP alignment with proposal

This MVP implements the core proposal:
- tab open/activate/update/close tracking
- active vs. unused duration based on focus + idle
- live HH:MM:SS tab-age overlay
- click-to-expand details for open tabs and closed history
- local timestamp-based persistence

## License

MIT (add a LICENSE file if you want to specify terms explicitly).
