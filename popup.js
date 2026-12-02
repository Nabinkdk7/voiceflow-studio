/*
 * VoiceFlow Studio — popup controller.
 *
 * Controls persisted settings, live sync to call tabs, status display, and the
 * built-in local mic test. No audio is ever recorded or uploaded.
 */
(function () {
  'use strict';

  const Presets = window.VoiceFlowPresets;
  const $ = (id) => document.getElementById(id);

  const els = {
    statusPill: $('statusPill'),
    statusText: $('statusText'),
    preset: $('preset'),
    presetDescription: $('presetDescription'),
    activePresetBadge: $('activePresetBadge'),
    pitch: $('pitch'),
    pitchOut: $('pitchOut'),
    noiseCleanup: $('noiseCleanup'),
    sensitivity: $('sensitivity'),
    sensitivityOut: $('sensitivityOut'),
    sensitivityField: $('sensitivityField'),
    inputGain: $('inputGain'),
    inputGainOut: $('inputGainOut'),
    outputGain: $('outputGain'),
    outputGainOut: $('outputGainOut'),
    muteBtn: $('muteBtn'),
    bypassBtn: $('bypassBtn'),
    engineState: $('engineState'),
    tabInfo: $('tabInfo'),
    testBtn: $('testBtn'),
    meterFill: $('meterFill'),
    monitor: $('monitor'),
    monitorWarning: $('monitorWarning'),
    testStatus: $('testStatus')
  };

  let settings = Presets.defaults();
  let activeTab = null;
  let statusTimer = null;

  let testEngine = null;
  let testChannel = null;
  let testStream = null;
  let testAnalyser = null;
  let testRaf = null;
  let testData = null;

  const workletInfo = {
    workletUrl: chrome.runtime.getURL('worklet.js'),
    workletSource: null
  };

  function send(message) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(message, (response) => {
          if (chrome.runtime.lastError) {
            resolve(null);
            return;
          }
          resolve(response);
        });
      } catch (error) {
        resolve(null);
      }
    });
  }

  function getCurrentTab() {
    return new Promise((resolve) => {
      try {
        if (!chrome.tabs || typeof chrome.tabs.getCurrent !== 'function') {
          resolve(null);
          return;
        }
        chrome.tabs.getCurrent((tab) => resolve(tab || null));
      } catch (error) {
        resolve(null);
      }
    });
  }

  async function loadWorkletSource() {
    if (workletInfo.workletSource) return;
    try {
      const response = await fetch(workletInfo.workletUrl);
      if (response.ok) workletInfo.workletSource = await response.text();
    } catch (error) {
      console.warn('[VoiceFlow] Could not load worklet source for the test page', error);
    }
  }

  function setText(element, text) {
    if (element) element.textContent = text;
  }

  function fillPresets() {
    els.preset.innerHTML = '';
    for (const preset of Presets.list) {
      const option = document.createElement('option');
      option.value = preset.id;
      option.textContent = preset.name;
      els.preset.appendChild(option);
    }
  }

  function render() {
    const preset = Presets.get(settings.preset);
    const pitch = Number(settings.pitch) || 0;

    els.preset.value = preset.id;
    els.presetDescription.textContent = preset.description;
    els.activePresetBadge.textContent = preset.name;
    els.pitch.value = String(pitch);
    els.pitchOut.textContent = `${pitch > 0 ? '+' : ''}${pitch} st`;

    els.noiseCleanup.checked = !!settings.noiseCleanup;
    els.sensitivity.value = String(settings.noiseSensitivity);
    els.sensitivityOut.textContent = String(settings.noiseSensitivity);
    els.sensitivity.disabled = !settings.noiseCleanup;
    els.sensitivityField.style.opacity = settings.noiseCleanup ? '1' : '0.55';

    els.inputGain.value = String(Math.round(settings.inputGain * 100));
    els.inputGainOut.textContent = `${Math.round(settings.inputGain * 100)}%`;
    els.outputGain.value = String(Math.round(settings.outputGain * 100));
    els.outputGainOut.textContent = `${Math.round(settings.outputGain * 100)}%`;

    els.muteBtn.setAttribute('aria-pressed', settings.mute ? 'true' : 'false');
    els.muteBtn.classList.toggle('is-on', !!settings.mute);
    els.bypassBtn.setAttribute('aria-pressed', settings.bypass ? 'true' : 'false');
    els.bypassBtn.classList.toggle('is-on', !!settings.bypass);

    els.monitor.checked = !!settings.monitor;
    els.monitorWarning.hidden = !settings.monitor;
  }

  async function patch(changes) {
    settings = Presets.sanitize(Object.assign({}, settings, changes));
    render();

    if (testChannel) {
      testChannel.applySettings(Object.assign({}, settings, { monitor: els.monitor.checked }));
    }

    const saved = await send({ type: 'VOICEFLOW_SETTINGS_PATCH', patch: changes });
    if (saved) {
      settings = Presets.sanitize(saved);
      render();
    }
  }

  function bindControls() {
    els.preset.addEventListener('change', () => {
      const preset = Presets.get(els.preset.value);
      patch({ preset: preset.id, pitch: preset.params.defaultPitch });
    });

    els.pitch.addEventListener('input', () => {
      patch({ pitch: Number(els.pitch.value) });
    });

    els.noiseCleanup.addEventListener('change', () => {
      patch({ noiseCleanup: els.noiseCleanup.checked });
    });

    els.sensitivity.addEventListener('input', () => {
      patch({ noiseSensitivity: Number(els.sensitivity.value) });
    });

    els.inputGain.addEventListener('input', () => {
      patch({ inputGain: Number(els.inputGain.value) / 100 });
    });

    els.outputGain.addEventListener('input', () => {
      const value = Number(els.outputGain.value) / 100;
      patch({ outputGain: value, masterGain: value });
    });

    els.muteBtn.addEventListener('click', () => {
      patch({ mute: !settings.mute });
    });

    els.bypassBtn.addEventListener('click', () => {
      patch({ bypass: !settings.bypass });
    });

    els.monitor.addEventListener('change', () => {
      els.monitorWarning.hidden = !els.monitor.checked;
      if (testChannel) testChannel.setMonitor(els.monitor.checked);
      patch({ monitor: els.monitor.checked });
    });

    els.testBtn.addEventListener('click', () => {
      if (testChannel || testStream) stopTest();
      else startTest();
    });
  }

  function friendlyHost(url) {
    try {
      const parsed = new URL(url);
      return parsed.hostname.replace(/^www\./, '') || parsed.protocol;
    } catch (error) {
      return 'this tab';
    }
  }

  function renderStatus(status) {
    const state = els.statusPill.dataset.state;
    if (!status) {
      els.statusPill.dataset.state = 'unsupported';
      setText(els.statusText, 'Unavailable');
      setText(els.engineState, 'open a call page');
      return;
    }

    if (status.mute) {
      els.statusPill.dataset.state = 'muted';
      setText(els.statusText, 'Muted');
    } else if (status.active) {
      els.statusPill.dataset.state = 'active';
      setText(els.statusText, 'Live');
    } else if (status.bypass) {
      els.statusPill.dataset.state = 'idle';
      setText(els.statusText, 'Bypass');
    } else if (status.streams > 0) {
      els.statusPill.dataset.state = 'idle';
      setText(els.statusText, 'Standby');
    } else {
      els.statusPill.dataset.state = 'idle';
      setText(els.statusText, 'Waiting for mic');
    }

    const dsp = status.worklet ? 'worklet DSP' : 'compat DSP';
    const contextState = status.contextState || 'none';
    setText(els.engineState, `${dsp} · ${contextState}`);

    if (state !== els.statusPill.dataset.state) {
      // Status pill animation restarts naturally when the attribute changes.
    }
  }

  async function refreshStatus() {
    try {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      activeTab = tabs && tabs[0] ? tabs[0] : null;
    } catch (error) {
      activeTab = null;
    }

    if (!activeTab || activeTab.id == null) {
      setText(els.tabInfo, 'No active tab');
      renderStatus(null);
      return;
    }

    const host = friendlyHost(activeTab.url || '');
    setText(els.tabInfo, host);

    let status = null;
    try {
      status = await chrome.tabs.sendMessage(activeTab.id, { type: 'VOICEFLOW_PING_PAGE' });
    } catch (error) {
      status = null;
    }

    if (!status) {
      status = await send({ type: 'VOICEFLOW_STATUS_GET', tabId: activeTab.id });
    }

    renderStatus(status);
  }

  async function startTest() {
    // Chrome cannot show the microphone permission prompt for a toolbar
    // popup. Open the dedicated full-tab test page instead; getUserMedia in a
    // popup is rejected as if the user had denied it.
    const currentTab = await getCurrentTab();
    if (!currentTab) {
      try {
        await chrome.tabs.create({ url: chrome.runtime.getURL('test.html') });
        setText(els.testStatus, 'Opened the mic test in a new tab.');
        window.close();
      } catch (error) {
        setText(els.testStatus, 'Could not open the mic test tab. Try again.');
      }
      return;
    }

    els.testBtn.disabled = true;
    setText(els.testStatus, 'Requesting microphone…');

    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error('Microphone API is not available in this browser.');
      }

      await loadWorkletSource();

      testStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false
        },
        video: false
      });

      testEngine = new window.VoiceFlowAudioEngine();
      testEngine.setWorkletInfo(workletInfo);

      const result = await testEngine.processStream(
        testStream,
        Object.assign({}, settings, { monitor: false })
      );

      testChannel = result.channels && result.channels[0] ? result.channels[0] : null;
      if (!testChannel) throw new Error('Could not create the processed audio channel.');

      testAnalyser = testEngine.context.createAnalyser();
      testAnalyser.fftSize = 1024;
      testAnalyser.smoothingTimeConstant = 0.72;
      testData = new Uint8Array(testAnalyser.fftSize);
      testChannel.outputGain.connect(testAnalyser);
      testChannel.setMonitor(els.monitor.checked);

      els.testBtn.dataset.running = 'true';
      els.testBtn.textContent = 'Stop mic test';
      setText(els.testStatus, 'Listening. Speak normally to check the meter.');
      meterLoop();
    } catch (error) {
      const message =
        error && error.name === 'NotAllowedError'
          ? 'Microphone permission was denied.'
          : error && error.message
            ? error.message
            : 'Mic test failed.';
      setText(els.testStatus, message);
      await stopTest(false);
    } finally {
      els.testBtn.disabled = false;
    }
  }

  async function stopTest(clearMessage) {
    if (testRaf) {
      cancelAnimationFrame(testRaf);
      testRaf = null;
    }

    els.meterFill.style.width = '0%';

    if (testAnalyser) {
      try {
        testChannel && testChannel.outputGain.disconnect(testAnalyser);
        testAnalyser.disconnect();
      } catch (error) {
        /* already disconnected */
      }
      testAnalyser = null;
      testData = null;
    }

    if (testChannel) {
      testChannel.dispose(false);
      testChannel = null;
    }

    if (testStream) {
      for (const track of testStream.getTracks()) {
        try {
          track.stop();
        } catch (error) {
          /* already stopped */
        }
      }
      testStream = null;
    }

    if (testEngine && testEngine.context && typeof testEngine.context.close === 'function') {
      try {
        await testEngine.context.close();
      } catch (error) {
        /* ignore */
      }
    }
    testEngine = null;

    els.testBtn.dataset.running = 'false';
    els.testBtn.textContent = 'Start mic test';
    if (clearMessage !== false) setText(els.testStatus, 'Test stopped.');
  }

  function meterLoop() {
    if (!testAnalyser || !testData) return;

    testAnalyser.getByteTimeDomainData(testData);

    let sum = 0;
    for (let i = 0; i < testData.length; i++) {
      const sample = (testData[i] - 128) / 128;
      sum += sample * sample;
    }

    const rms = Math.sqrt(sum / testData.length);
    const level = Math.min(1, rms * 3.2);
    els.meterFill.style.width = `${(level * 100).toFixed(1)}%`;

    testRaf = requestAnimationFrame(meterLoop);
  }

  async function init() {
    fillPresets();
    bindControls();

    const stored = await send({ type: 'VOICEFLOW_SETTINGS_GET' });
    settings = Presets.sanitize(stored || {});
    render();

    loadWorkletSource();
    await refreshStatus();
    statusTimer = setInterval(refreshStatus, 1800);

    chrome.tabs.onActivated.addListener(refreshStatus);
    chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
      if (activeTab && tabId === activeTab.id && changeInfo.status === 'complete') {
        refreshStatus();
      }
    });

    window.addEventListener('pagehide', () => {
      if (statusTimer) clearInterval(statusTimer);
      if (testChannel || testStream) {
        // Best-effort cleanup. The context is destroyed with the popup anyway.
        stopTest(false);
      }
    });
  }

  // Keep the local test in sync if another popup window changes the settings.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.voiceflowSettings) return;
    const next = changes.voiceflowSettings.newValue;
    if (!next) return;
    settings = Presets.sanitize(next);
    render();
  });

  init();
})();
