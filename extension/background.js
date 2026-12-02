/*
 * VoiceFlow Studio — MV3 service worker.
 *
 * Owns persisted settings, broadcasts live updates to every tab, and keeps the
 * action badge in sync with the latest status reported by each page.
 */
importScripts('presets.js');

const Presets = self.VoiceFlowPresets;
const STORAGE_KEY = 'voiceflowSettings';

let settings = Presets.defaults();
let loaded = null;
const statuses = new Map();

function ensureLoaded() {
  if (!loaded) {
    loaded = (async () => {
      try {
        const stored = await chrome.storage.local.get(STORAGE_KEY);
        settings = Presets.sanitize(stored[STORAGE_KEY] || {});
      } catch (error) {
        console.warn('[VoiceFlow] Could not read settings', error);
        settings = Presets.defaults();
      }
      try {
        await chrome.storage.local.set({ [STORAGE_KEY]: settings });
      } catch (error) {
        console.warn('[VoiceFlow] Could not persist settings', error);
      }
    })();
  }
  return loaded;
}

async function broadcast(nextSettings) {
  let tabs = [];
  try {
    tabs = await chrome.tabs.query({});
  } catch (error) {
    return;
  }

  await Promise.all(
    tabs.map(async (tab) => {
      if (tab.id == null) return;
      try {
        await chrome.tabs.sendMessage(tab.id, {
          type: 'VOICEFLOW_SETTINGS',
          settings: nextSettings
        });
      } catch (error) {
        // Most tabs do not have the extension's content scripts (chrome://,
        // the Web Store, PDF viewer, etc.). This is expected.
      }
    })
  );
}

async function applyPatch(patch) {
  await ensureLoaded();
  const source = Object.assign({}, patch || {});
  // Keep the masterGain alias in step with outputGain so a partial patch
  // cannot leave the engine reading a stale value.
  if (source.outputGain != null && source.masterGain == null) {
    source.masterGain = source.outputGain;
  } else if (source.masterGain != null && source.outputGain == null) {
    source.outputGain = source.masterGain;
  }
  settings = Presets.sanitize(Object.assign({}, settings, source));
  try {
    await chrome.storage.local.set({ [STORAGE_KEY]: settings });
  } catch (error) {
    console.warn('[VoiceFlow] Could not save settings', error);
  }
  await broadcast(settings);
  updateBadge();
  return settings;
}

function updateBadge() {
  let active = false;
  for (const status of statuses.values()) {
    if (status && status.active) {
      active = true;
      break;
    }
  }

  try {
    chrome.action.setBadgeText({ text: active ? 'ON' : '' });
    chrome.action.setBadgeBackgroundColor({ color: active ? '#22c55e' : '#64748b' });
    chrome.action.setTitle({
      title: active ? 'VoiceFlow Studio — processing this tab' : 'VoiceFlow Studio'
    });
  } catch (error) {
    /* action may not be ready during startup */
  }
}

chrome.runtime.onInstalled.addListener(() => {
  ensureLoaded().then(() => broadcast(settings));
});

chrome.runtime.onStartup.addListener(() => {
  ensureLoaded();
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== 'object') return undefined;

  (async () => {
    await ensureLoaded();

    switch (message.type) {
      case 'VOICEFLOW_SETTINGS_GET':
        sendResponse(settings);
        break;

      case 'VOICEFLOW_SETTINGS_PATCH':
        sendResponse(await applyPatch(message.patch));
        break;

      case 'VOICEFLOW_STATUS_PUSH': {
        const tabId = sender.tab && sender.tab.id;
        if (tabId != null) {
          statuses.set(tabId, message.status || null);
          updateBadge();
        }
        sendResponse({ ok: true });
        break;
      }

      case 'VOICEFLOW_STATUS_GET':
        sendResponse(statuses.get(message.tabId) || null);
        break;

      default:
        sendResponse({ ok: false, error: 'unknown-message' });
    }
  })();

  return true;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  statuses.delete(tabId);
  updateBadge();
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === 'loading') {
    statuses.delete(tabId);
    updateBadge();
  }
});

chrome.tabs.onActivated.addListener(() => {
  updateBadge();
});

ensureLoaded();
