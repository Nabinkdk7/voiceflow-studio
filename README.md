# VoiceFlow Studio (NKfyVoice)

Real-time voice presets and background-noise cleanup for browser calls. VoiceFlow
Studio intercepts the page's microphone stream, routes it through a Web Audio
graph, and hands the processed audio back to the calling app — without asking you
to reconnect the call.

- **Manifest V3**, plain modern JavaScript, **no build step**
- Live preset switching, pitch, noise cleanup, gains, mute and bypass
- Built-in mic test with level meter (monitoring is opt-in and off by default)
- Settings persist in `chrome.storage.local` and update active calls instantly
- Audio never leaves the device; nothing is recorded or uploaded

---

## 1. Load it unpacked (Chrome / Edge)

1. Open `chrome://extensions` (Chrome) or `edge://extensions` (Edge).
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked**.
4. Select this folder: `voiceflow-studio/`.
5. Pin **VoiceFlow Studio** to the toolbar.
6. **Reload any call tab that was already open** before testing.

Requires **Chrome/Edge 111 or newer** because the microphone interceptor is
injected with `"world": "MAIN"` at `document_start`.

> If you load the extension for the first time while a call tab is open, the
> page must be reloaded so the interceptor is installed before
> `getUserMedia()` is called.

---

## 2. Test in 60 seconds

### A. Local mic test (no call needed)

1. Click the VoiceFlow Studio icon.
2. Scroll to **Mic & Voice Test** → **Start mic test**.
3. Chrome opens the test in a full tab, because toolbar popups cannot show the
   microphone permission prompt. Click **Start mic test** there and allow
   microphone access.
4. Speak and watch the level meter.
5. Change presets, pitch, noise sensitivity, input/output gain, mute and bypass
   in the popup. The test tab updates live.
6. **Local monitor** is off by default. Turn it on only with headphones —
   monitoring through speakers can create feedback. Live call tabs never enable
   monitoring; only this explicit test toggle does.

### B. WebRTC mic test page

1. Open a test page, for example:
   - https://webrtc.github.io/samples/src/content/getusermedia/gum/
   - https://www.webcammictest.com/microphone-test/
   - https://mictests.com/
2. Start the microphone test on the page.
3. Open the popup. The status pill should show **Live** and the current preset.
4. Change the preset or pitch. The page's input level should change without
   stopping the stream.

### C. Messenger call

1. Open https://www.messenger.com and start a voice or video call.
2. Open the popup, confirm **Live**, then change the preset.
3. Use **Bypass** to A/B the effect against the raw mic.

Instagram web calls (`https://www.instagram.com`) and most WebRTC-based calling
sites use the same `navigator.mediaDevices.getUserMedia` API and work the same
way.

---

## 3. Presets

| Preset | What it does |
| --- | --- |
| **Clean Natural** | High-pass rumble removal, gentle presence EQ, smooth gate. |
| **Deep / Baritone** | −4 semitones and a warm low-mid lift. |
| **High / Chipmunk** | +5 semitones with extra brightness. |
| **Robot / Vocoder** | Ring modulation plus band shaping while keeping speech readable. |
| **Radio / Walkie-Talkie** | Telephone band-pass, drive and tight compression. |
| **Studio / Podcast** | Presence boost, controlled dynamics and a very low noise floor. |
| **Echo / Hall** | Short controlled delay/feedback mixed under the dry voice. |

The pitch slider (−12…+12 semitones) overrides the preset's default pitch.
Changing preset resets the slider to that preset's designed pitch.

### Adding a preset

Edit `presets.js` and append an object to `PRESETS`:

```js
{
  id: 'my-voice',
  name: 'My Voice',
  description: 'What it sounds like.',
  params: params({
    defaultPitch: -2,
    lowShelfDb: 2,
    midPeakDb: 1.5,
    midPeakFreq: 2400,
    robot: { wet: 0.25, modHz: 60 },
    echo: { wet: 0.12, delayMs: 140, feedback: 0.2 }
  })
}
```

Every field is optional; missing values fall back to `BASE_PARAMS`. Reload the
extension in `chrome://extensions` and reopen the popup.

---

## 4. Architecture

```text
voiceflow-studio/
├── manifest.json          MV3 manifest (MAIN-world content script + bridge)
├── inject.js              patches getUserMedia, creates processed streams
├── bridge.js              isolated-world message relay (popup ↔ page)
├── background.js          settings storage, broadcast, badge
├── audio-engine.js        shared AudioContext, per-stream channel graph
├── worklet.js             AudioWorklet: noise gate + phase-vocoder pitch shift
├── worklets.js            worklet loader (extension URL → Blob → fallback)
├── noise-processor.js     NoiseProcessor interface + ScriptProcessor fallback
├── pitch-shifter.js       pitch worklet factory / graceful bypass
├── presets.js             central preset registry + defaults + sanitizer
├── popup.html/css/js      settings UI, status, live sync
├── test.html/css/js       full-tab mic test (permission prompt + meter)
├── icons/                 generated icon set
└── tools/make-icons.ps1   regenerates the icons
```

### Audio graph per intercepted stream

```text
raw mic track
  → input gain
  → high-pass (rumble / fan / AC)
  → noise gate (AudioWorklet, smooth attack/release/hold)
  → compressor (even speaking level)
  → low-shelf / mid-peak / high-shelf EQ
  → robot ring-mod (wet/dry)
  → radio band-pass + drive (wet/dry)
  → echo delay + controlled feedback (wet/dry)
  → phase-vocoder pitch shift
  → limiter
  → output gain
  → MediaStreamAudioDestinationNode → processed track(s)

output gain ──(silent by default)──→ speakers (popup test only)
```

Original **video tracks are preserved**. Camera-only and `audio: false` calls
are returned untouched.

### Live updates

The popup sends a settings patch to the service worker. The worker persists it
and broadcasts it to every tab. `bridge.js` forwards it to `inject.js`, which
updates AudioParams on existing channels with `setTargetAtTime` smoothing — the
active stream is never torn down.

### Failure / fallback behaviour

- If processing throws for any reason, the **original raw stream** is returned,
  so the call keeps working.
- If `AudioWorklet` is blocked by a site's CSP, the gate falls back to a
  `ScriptProcessorNode` and pitch shifting cleanly bypasses. The popup shows
  `compat DSP` instead of `worklet DSP`.
- If the AudioContext starts suspended, it is resumed on the next user gesture,
  on visibility change, and when a stream is processed.
- Track `ended` events, and calls to the processed track's `stop()`, dispose the
  graph and stop the paired raw track so the browser's microphone indicator
  clears when a call ends.

---

## 5. Stronger noise suppression (RNNoise hook)

The built-in layer is deliberately modular. To plug in RNNoise (WASM) or another
model, register a factory before streams are processed — for example from a
small MAIN-world script loaded after `noise-processor.js`.

`inject.js` runs in the page's MAIN world, where `chrome.runtime` is not
available, so the worklet URL has to come from the isolated-world bridge. Add
`rnnoise-worklet.js` to `web_accessible_resources` in `manifest.json`, then relay
its URL:

```js
// bridge.js (isolated world) — chrome.* APIs are available here.
window.postMessage({
  __voiceflow: 'voiceflow-studio',
  source: 'bridge',
  type: 'RNNOISE_URL',
  url: chrome.runtime.getURL('rnnoise-worklet.js')
}, '*');
```

```js
// MAIN-world script loaded after noise-processor.js.
window.addEventListener('message', (event) => {
  if (event.source !== window) return;
  const data = event.data;
  if (!data || data.__voiceflow !== 'voiceflow-studio' || data.type !== 'RNNOISE_URL') return;

  VoiceFlowNoiseProcessor.registerExternal(async (ctx, options) => {
    await ctx.audioWorklet.addModule(data.url);

    const node = new AudioWorkletNode(ctx, 'rnnoise', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1]
    });

    node.setOptions = (next) => {
      node.port.postMessage({ type: 'options', options: next });
    };

    return node;
  });
});
```

The returned node may be any `AudioNode`. If it exposes `setOptions(...)`, the
engine calls it whenever the user changes noise settings. If the factory throws
or returns an invalid node, VoiceFlow silently falls back to the built-in gate.
If the page's CSP blocks extension URLs, fetch the module source in the bridge
and create a Blob URL in the MAIN world instead (the same pattern used by
`worklets.js`).

---

## 6. Settings model

Stored under `chrome.storage.local` key `voiceflowSettings`:

```js
{
  enabled: true,
  preset: 'clean-natural',
  pitch: 0,                 // −12…+12 semitones
  noiseCleanup: true,
  noiseSensitivity: 55,     // 0…100
  inputGain: 1,             // 0…2
  outputGain: 1,            // 0…2
  masterGain: 1,            // alias for outputGain
  bypass: false,
  mute: false,
  monitor: false            // popup test only; ignored by live call tabs
}
```

`presets.js` exports `VoiceFlowPresets.sanitize()` and is the single source of
truth for defaults, so malformed storage values can never break the audio graph.

---

## 7. Known limitations

- **Native desktop/mobile apps cannot be intercepted.** The Messenger desktop
  app, Instagram desktop app, WhatsApp desktop, Zoom, Teams, Discord and similar
  apps do not use the browser's `getUserMedia`. Use the web versions in
  Chrome/Edge.
- **Mobile browsers do not support Chrome extensions.** This is desktop
  Chrome/Edge only.
- **Chrome/Edge 111+** is required for `world: "MAIN"` content scripts.
- **Iframes:** `all_frames` is `false` in `manifest.json`. Calls embedded in a
  cross-origin iframe (some support widgets) won't be intercepted unless you set
  it to `true`; the popup status then reflects the top frame only. Top-level
  Messenger, Instagram and standard WebRTC test pages work as-is.
- **Site noise suppression / echo cancellation may still be active.** VoiceFlow
  adds its own cleanup on top of whatever the site requested. If the site's
  built-in processing fights a preset, disable the site's "noise suppression"
  setting where available, or use Bypass for comparison.
- **CSP:** a small number of sites may block both extension-URL and Blob
  AudioWorklet modules. VoiceFlow keeps working with the ScriptProcessor gate,
  but pitch shift is bypassed on those sites. The popup shows `compat DSP`.
- **Latency:** the phase-vocoder adds roughly 35–45 ms of algorithmic latency
  (about 40 ms at 48 kHz) in addition to the browser/WebRTC buffers. That is
  normal for a live pitch shifter. At the default 0 semitones the pitch stage is
  a true bypass with no added latency; use Clean/Studio/Radio or set pitch to 0
  for the lowest delay.
- **Permissions:** the extension requests microphone access through the page's
  own prompt. If permission is denied or the device disappears, VoiceFlow passes
  the original stream through and never mutes the call.

---

## 8. Troubleshooting

| Symptom | Fix |
| --- | --- |
| Status says **Unavailable** | Reload the call tab after installing. Check that the URL is a normal `http(s)` page (not `chrome://`, the Web Store, or a PDF viewer). |
| Status says **Waiting for mic** | The page has not called `getUserMedia` yet. Start/join the call. |
| No effect in Messenger | Confirm the call is the web version, reload the tab once, and check the popup says **Live**. |
| Echo/feedback during test | Turn off **Local monitor** or use headphones. Live call tabs never monitor. |
| Robot/echo sounds too strong | Lower the preset mix by editing `presets.js`, or use Bypass. |
| Pitch does nothing | The page CSP probably blocked AudioWorklet; check that the popup shows `worklet DSP`. |
| Microphone indicator stuck on | Stop the call/test; `ended` handlers release both tracks automatically. Reloading the tab also resets everything. |

Uninstall/reinstall while debugging: `chrome://extensions` → VoiceFlow Studio →
**Reload**. Then reload the call tab.

---

## 9. Privacy

All processing happens locally in the browser with the Web Audio API. The
extension has no network code, no analytics, no remote endpoints, and does not
record, store, or transmit microphone audio. It only persists the UI settings
listed above in `chrome.storage.local`.
