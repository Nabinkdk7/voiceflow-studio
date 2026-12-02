# VoiceFlow Studio

**VoiceFlow Studio** is a no-build Manifest V3 Chrome/Edge extension that adds live voice presets, pitch control, and local noise cleanup to browser calls and WebRTC microphone streams.

- **Extension source:** [`extension/`](extension/)
- **One-click download:** [`voiceflow-studio.zip`](voiceflow-studio.zip) — download this single ZIP, extract it, and load `extension/` in Chrome/Edge.
- **Full extension docs:** [`extension/README.md`](extension/README.md)

No build step, no npm install, and no remote scripts are required.

---

## Download and install the extension

### Option A — use the committed ZIP

1. Open this repository page.
2. Click **[`voiceflow-studio.zip`](voiceflow-studio.zip)**.
3. Click **Download**.
4. Extract `voiceflow-studio.zip`.
5. The extracted folder contains `extension/`; use that `extension` folder below.

### Option B — clone the repository

```bash
git clone https://github.com/Nabinkdk7/voiceflow-studio.git
cd voiceflow-studio
```

Use `voiceflow-studio/extension/` as the unpacked extension folder. No `npm install` or build command is needed.

### Load unpacked in Chrome

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Click **Load unpacked**.
4. Select the `extension` folder that contains `manifest.json`.
5. Reload any call tab that was already open before testing.
6. Click **VoiceFlow Studio** in the toolbar.

### Load unpacked in Edge

1. Open `edge://extensions`.
2. Enable **Developer mode**.
3. Click **Load unpacked**.
4. Select the `extension` folder that contains `manifest.json`.
5. Reload any call tab that was already open before testing.

Requires **Chrome/Edge 111 or newer** because the extension injects a `document_start` MAIN-world content script.

### Microphone permission

1. On a normal `http(s)` page or the extension test page, click **Start mic test** or start your call.
2. Allow microphone access when Chrome/Edge asks.
3. For a standalone test, click **Start mic test**; VoiceFlow opens `extension/test.html` in a full tab because toolbar popups cannot reliably show the microphone prompt.
4. Use **Bypass** for A/B comparison. Local monitoring is off by default; use headphones if you enable it to avoid feedback.

---

## Google Sheet setup

**VoiceFlow Studio does not currently read from or write to a Google Sheet.** No Google Sheet URL, Google account connection, Google Apps Script project, or Google Sheets API key is required. Voice settings persist locally in `chrome.storage.local` under `voiceflowSettings`.

If you need Google Sheet sync, that is a separate integration; this extension has no hidden Google Sheet connection to connect.

---

## What the extension does

- Intercepts `navigator.mediaDevices.getUserMedia`.
- Preserves video and non-audio tracks.
- Falls back to the original microphone stream if processing fails.
- Applies live preset/pitch/noise/gain/mute/bypass updates without dropping streams.
- Runs locally; audio is not recorded, uploaded, or sent to any server.

See [`extension/README.md`](extension/README.md) for presets, architecture, fallbacks, privacy, RNNoise hook details, WebRTC testing, and known limitations.