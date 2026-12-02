/*
 * VoiceFlow Studio — full-tab mic test controller.
 *
 * A microphone permission prompt needs a real tab, so the popup opens this page
 * instead of calling getUserMedia itself. Settings are read from storage and
 * kept in sync with live tabs; the local monitor state is deliberately not
 * persisted and starts off.
 */
(function () {
  'use strict';

  const Presets = window.VoiceFlowPresets;
  const $ = (id) => document.getElementById(id);

  const els = {
    testBtn: $('testBtn'),
    meterFill: $('meterFill'),
    monitor: $('monitor'),
    monitorWarning: $('monitorWarning'),
    testStatus: $('testStatus'),
    presetBadge: $('presetBadge'),
    settingsLine: $('settingsLine'),
    engineLine: $('engineLine')
  };

  const workletInfo = {
    workletUrl: chrome.runtime.getURL('worklet.js'),
    workletSource: null
  };

  let settings = Presets.defaults();
  let engine = null;
  let channel = null;
  let stream = null;
  let analyser = null;
  let raf = null;
  let meterData = null;
  let running = false;

  function setText(element, text) {
    if (element) element.textContent = text;
  }

  function loadSettings() {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get('voiceflowSettings', (data) => {
          resolve(Presets.sanitize((data && data.voiceflowSettings) || {}));
        });
      } catch (error) {
        resolve(Presets.defaults());
      }
    });
  }

  async function loadWorkletSource() {
    if (workletInfo.workletSource) return;
    try {
      const response = await fetch(workletInfo.workletUrl);
      if (response.ok) workletInfo.workletSource = await response.text();
    } catch (error) {
      console.warn('[VoiceFlow] Could not prefetch worklet source for the test page', error);
    }
  }

  function renderSettings() {
    const preset = Presets.get(settings.preset);
    const pitch = Number(settings.pitch) || 0;
    setText(els.presetBadge, preset.name);
    setText(
      els.settingsLine,
      `Pitch ${pitch > 0 ? '+' : ''}${pitch} st · ` +
        `noise ${settings.noiseCleanup ? 'on' : 'off'} · ` +
        `input ${Math.round(settings.inputGain * 100)}% · ` +
        `output ${Math.round(settings.outputGain * 100)}%`
    );
  }

  function renderEngine() {
    if (!engine) {
      setText(els.engineLine, 'audio idle');
      return;
    }
    const status = engine.getStatus(Object.assign({}, settings, { monitor: false }));
    const dsp = status.worklet ? 'worklet DSP' : 'compat DSP';
    setText(els.engineLine, `${dsp} · ${status.contextState} · ${status.streams} stream(s)`);
  }

  function meterLoop() {
    if (!analyser || !meterData) return;

    analyser.getByteTimeDomainData(meterData);

    let sum = 0;
    for (let i = 0; i < meterData.length; i++) {
      const sample = (meterData[i] - 128) / 128;
      sum += sample * sample;
    }

    const rms = Math.sqrt(sum / meterData.length);
    const level = Math.min(1, rms * 3.2);
    els.meterFill.style.width = `${(level * 100).toFixed(1)}%`;
    raf = requestAnimationFrame(meterLoop);
  }

  async function start() {
    if (running) return;

    els.testBtn.disabled = true;
    setText(els.testStatus, 'Requesting microphone…');

    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error('Microphone API is not available in this browser.');
      }

      await loadWorkletSource();

      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false
        },
        video: false
      });

      engine = new window.VoiceFlowAudioEngine();
      engine.setWorkletInfo(workletInfo);

      const result = await engine.processStream(
        stream,
        Object.assign({}, settings, { monitor: false })
      );
      channel = result.channels && result.channels[0] ? result.channels[0] : null;
      if (!channel) throw new Error('Could not build the audio graph.');

      analyser = engine.context.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.72;
      meterData = new Uint8Array(analyser.fftSize);
      channel.outputGain.connect(analyser);

      channel.setMonitor(els.monitor.checked);
      running = true;
      els.testBtn.textContent = 'Stop mic test';
      setText(els.testStatus, 'Listening. Speak normally to check the meter.');
      renderSettings();
      renderEngine();
      meterLoop();
    } catch (error) {
      const message =
        error && error.name === 'NotAllowedError'
          ? 'Microphone permission was denied. Allow the microphone for this extension and try again.'
          : error && error.message
            ? error.message
            : 'Mic test failed.';
      setText(els.testStatus, message);
      stop(false);
    } finally {
      els.testBtn.disabled = false;
    }
  }

  function stop(clearMessage) {
    if (raf) {
      cancelAnimationFrame(raf);
      raf = null;
    }

    els.meterFill.style.width = '0%';

    if (analyser) {
      try {
        if (channel) channel.outputGain.disconnect(analyser);
        analyser.disconnect();
      } catch (error) {
        /* already disconnected */
      }
      analyser = null;
      meterData = null;
    }

    if (channel) {
      channel.dispose(false);
      channel = null;
    }

    if (stream) {
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch (error) {
          /* already stopped */
        }
      }
      stream = null;
    }

    if (engine && engine.context && typeof engine.context.close === 'function') {
      try {
        const closing = engine.context.close();
        if (closing && typeof closing.catch === 'function') closing.catch(() => {});
      } catch (error) {
        /* ignore */
      }
    }
    engine = null;

    running = false;
    els.testBtn.textContent = 'Start mic test';
    renderEngine();
    if (clearMessage !== false) setText(els.testStatus, 'Test stopped. The microphone is released.');
  }

  els.testBtn.addEventListener('click', () => {
    if (running || stream) stop();
    else start();
  });

  els.monitor.addEventListener('change', () => {
    els.monitorWarning.hidden = !els.monitor.checked;
    if (channel) channel.setMonitor(els.monitor.checked);
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.voiceflowSettings) return;
    settings = Presets.sanitize(changes.voiceflowSettings.newValue || {});
    renderSettings();
    if (channel) {
      channel.applySettings(Object.assign({}, settings, { monitor: els.monitor.checked }));
      renderEngine();
    }
  });

  window.addEventListener('pagehide', () => stop(false));
  window.addEventListener('beforeunload', () => stop(false));

  loadSettings().then((loaded) => {
    settings = loaded;
    renderSettings();
    renderEngine();
  });
})();
