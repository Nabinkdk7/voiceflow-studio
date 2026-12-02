/*
 * VoiceFlow Studio — MAIN-world microphone interceptor.
 *
 * Runs at document_start in the page's own JavaScript world so it can safely
 * wrap navigator.mediaDevices.getUserMedia. The isolated-world bridge relays
 * settings from chrome.storage and reports status back to the popup.
 */
(function () {
  'use strict';

  const NAMESPACE = 'voiceflow-studio';
  const DEFAULTS = window.VoiceFlowPresets.defaults();

  let engine = null;
  let settings = null;
  let statusTimer = null;
  let readyResolve = null;

  const ready = new Promise((resolve) => {
    readyResolve = resolve;
  });

  // Never hold up a call forever if the bridge is missing (for example on a
  // page where extension content scripts were blocked).
  const readyTimeout = setTimeout(() => {
    if (!settings) settings = Object.assign({}, DEFAULTS);
    readyResolve();
  }, 1500);

  function post(message) {
    try {
      window.postMessage(
        Object.assign({ __voiceflow: NAMESPACE, source: 'inject' }, message),
        '*'
      );
    } catch (error) {
      /* ignore */
    }
  }

  function getEngine() {
    if (!engine) engine = new window.VoiceFlowAudioEngine();
    return engine;
  }

  function reportStatus() {
    if (!engine) return;
    try {
      post({ type: 'STATUS', status: engine.getStatus(settings || DEFAULTS) });
    } catch (error) {
      /* ignore */
    }
  }

  function startStatusLoop() {
    if (statusTimer) return;
    statusTimer = setInterval(() => {
      if (document.hidden) return;
      reportStatus();
    }, 2000);
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.__voiceflow !== NAMESPACE || data.source !== 'bridge') return;

    if (data.type === 'SETTINGS' && data.settings) {
      settings = window.VoiceFlowPresets.sanitize(data.settings);
      const workletInfo = {
        workletUrl: data.workletUrl || null,
        workletSource: data.workletSource || null
      };
      getEngine().setWorkletInfo(workletInfo);
      // Live calls must never monitor the mic through speakers. Monitoring is
      // reserved for the popup's explicit local test mode.
      getEngine().setSettings(Object.assign({}, settings, { monitor: false }));
      clearTimeout(readyTimeout);
      if (readyResolve) readyResolve();
      reportStatus();
    } else if (data.type === 'PING') {
      reportStatus();
    }
  });

  async function processInterceptedStream(stream) {
    if (!stream || typeof stream.getAudioTracks !== 'function') return stream;
    if (stream.getAudioTracks().length === 0) return stream;

    await ready;

    try {
      const activeSettings = Object.assign({}, settings || DEFAULTS, { monitor: false });
      const result = await getEngine().processStream(stream, activeSettings);
      startStatusLoop();
      reportStatus();
      return result.stream;
    } catch (error) {
      // Never break the call because an effect failed. The original stream is
      // still live and can be returned safely.
      console.warn('[VoiceFlow] Processing failed; using original microphone stream', error);
      return stream;
    }
  }

  function install() {
    const mediaDevices = navigator.mediaDevices;
    if (!mediaDevices || typeof mediaDevices.getUserMedia !== 'function') return false;
    if (mediaDevices.__voiceflowStudioPatched) return true;

    const original = mediaDevices.getUserMedia;

    const patched = async function (constraints) {
      const stream = await original.apply(this || mediaDevices, arguments);

      // Non-audio calls (for example camera-only or screen capture) are left
      // completely untouched.
      if (constraints && constraints.audio === false) return stream;

      return processInterceptedStream(stream);
    };

    try {
      Object.defineProperty(patched, 'name', { value: 'getUserMedia' });
    } catch (error) {
      /* not critical */
    }

    let patchedInstance = false;
    try {
      Object.defineProperty(mediaDevices, 'getUserMedia', {
        value: patched,
        writable: true,
        configurable: true,
        enumerable: false
      });
      patchedInstance = true;
    } catch (error) {
      console.warn('[VoiceFlow] Could not replace getUserMedia on the instance', error);
    }

    if (!patchedInstance) {
      try {
        const prototype = Object.getPrototypeOf(mediaDevices);
        Object.defineProperty(prototype, 'getUserMedia', {
          value: patched,
          writable: true,
          configurable: true
        });
        patchedInstance = true;
      } catch (error) {
        console.warn('[VoiceFlow] Could not replace getUserMedia on the prototype', error);
      }
    }

    if (!patchedInstance) return false;

    try {
      Object.defineProperty(mediaDevices, '__voiceflowStudioPatched', {
        value: true,
        configurable: true
      });
    } catch (error) {
      /* ignore */
    }

    // Compatibility for old pages that still call the callback API. This only
    // bridges to the patched promise API; it does not replace native behaviour
    // on modern browsers.
    const legacy = navigator.webkitGetUserMedia;
    if (typeof legacy === 'function' && !legacy.__voiceflowStudioPatched) {
      const legacyWrapper = function (constraints, success, failure) {
        if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
          navigator.mediaDevices.getUserMedia(constraints).then(success, failure);
          return;
        }
        return legacy.call(navigator, constraints, success, failure);
      };
      try {
        Object.defineProperty(legacyWrapper, '__voiceflowStudioPatched', { value: true });
        navigator.webkitGetUserMedia = legacyWrapper;
      } catch (error) {
        /* ignore */
      }
    }

    post({ type: 'REQUEST_SETTINGS' });
    return true;
  }

  // navigator.mediaDevices can appear slightly later on some pages.
  if (!install()) {
    const retry = setInterval(() => {
      if (install()) {
        clearInterval(retry);
      }
    }, 250);
    setTimeout(() => clearInterval(retry), 15000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener(
      'DOMContentLoaded',
      () => {
        install();
        post({ type: 'REQUEST_SETTINGS' });
      },
      { once: true }
    );
  } else {
    post({ type: 'REQUEST_SETTINGS' });
  }

  // AudioContexts can start suspended. Resume on the first user gesture.
  const resumeOnGesture = () => {
    if (engine) engine.resume();
  };
  window.addEventListener('pointerdown', resumeOnGesture, { capture: true, passive: true });
  window.addEventListener('keydown', resumeOnGesture, { capture: true, passive: true });
  window.addEventListener('touchstart', resumeOnGesture, { capture: true, passive: true });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && engine) engine.resume();
  });

  window.addEventListener('pagehide', () => {
    if (statusTimer) clearInterval(statusTimer);
  });
})();
