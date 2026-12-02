/*
 * VoiceFlow Studio — isolated-world bridge.
 *
 * Content scripts run in an isolated world and cannot patch the page's
 * navigator.mediaDevices. This bridge is the only piece that talks to the
 * extension APIs; it relays plain, structured messages to inject.js in the
 * page's MAIN world.
 */
(function () {
  'use strict';

  const NAMESPACE = 'voiceflow-studio';
  const EMPTY_STATUS = {
    active: false,
    streams: 0,
    preset: 'clean-natural',
    bypass: false,
    mute: false,
    contextState: 'none',
    worklet: false
  };

  let lastStatus = EMPTY_STATUS;
  let pendingPing = null;
  let workletInfoPromise = null;

  function postToPage(message) {
    try {
      window.postMessage(
        Object.assign({ __voiceflow: NAMESPACE, source: 'bridge' }, message),
        '*'
      );
    } catch (error) {
      /* ignore */
    }
  }

  function loadWorkletInfo() {
    if (!workletInfoPromise) {
      workletInfoPromise = (async () => {
        const url = chrome.runtime.getURL('worklet.js');
        let source = null;
        try {
          const response = await fetch(url);
          if (response.ok) source = await response.text();
        } catch (error) {
          console.warn('[VoiceFlow] Could not prefetch worklet source', error);
        }
        return { workletUrl: url, workletSource: source };
      })();
    }
    return workletInfoPromise;
  }

  function requestSettings() {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ type: 'VOICEFLOW_SETTINGS_GET' }, (response) => {
          if (chrome.runtime.lastError) {
            resolve(null);
            return;
          }
          resolve(response || null);
        });
      } catch (error) {
        resolve(null);
      }
    });
  }

  async function pushSettings(settings) {
    if (!settings) return;
    const info = await loadWorkletInfo();
    postToPage({
      type: 'SETTINGS',
      settings,
      workletUrl: info.workletUrl,
      workletSource: info.workletSource
    });
  }

  // Page -> extension.
  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.__voiceflow !== NAMESPACE || data.source !== 'inject') return;

    if (data.type === 'STATUS' && data.status) {
      lastStatus = data.status;
      if (pendingPing) {
        const resolve = pendingPing;
        pendingPing = null;
        resolve(lastStatus);
      }
      try {
        chrome.runtime.sendMessage({ type: 'VOICEFLOW_STATUS_PUSH', status: data.status });
      } catch (error) {
        /* service worker may be restarting */
      }
    } else if (data.type === 'REQUEST_SETTINGS') {
      requestSettings().then(pushSettings);
    }
  });

  // Extension -> page.
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || typeof message !== 'object') return undefined;

    if (message.type === 'VOICEFLOW_SETTINGS') {
      pushSettings(message.settings).then(() => sendResponse({ ok: true }));
      return true;
    }

    if (message.type === 'VOICEFLOW_PING_PAGE') {
      if (pendingPing) {
        // Coalesce simultaneous popup pings.
        const previous = pendingPing;
        pendingPing = (status) => {
          previous(status);
          sendResponse(status || lastStatus);
        };
        postToPage({ type: 'PING' });
        return true;
      }

      let finished = false;
      const finish = (status) => {
        if (finished) return;
        finished = true;
        pendingPing = null;
        sendResponse(status || lastStatus);
      };

      const timer = setTimeout(() => finish(lastStatus), 450);
      pendingPing = (status) => {
        clearTimeout(timer);
        finish(status);
      };
      postToPage({ type: 'PING' });
      return true;
    }

    return undefined;
  });

  // Ask for settings as soon as the bridge is alive. inject.js also requests
  // them, which covers either script-injection order.
  requestSettings().then((settings) => {
    if (settings) pushSettings(settings);
  });
})();
