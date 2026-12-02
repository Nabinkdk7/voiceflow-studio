/*
 * AudioWorklet loader with a CSP-safe fallback.
 *
 * Primary path: load worklet.js from the extension URL (web_accessible).
 * Fallback path: build a Blob URL from the same source fetched by the bridge.
 * If both are blocked by the page CSP, callers fall back to ScriptProcessor.
 */
(function (root) {
  'use strict';

  const ready = new WeakSet();
  let cachedBlobUrl = null;

  const api = {
    info: null,

    setInfo(info) {
      this.info = info || null;
      cachedBlobUrl = null;
    },

    setUrl(url) {
      this.info = Object.assign({}, this.info || {}, { workletUrl: url });
      cachedBlobUrl = null;
    },

    setSource(source) {
      this.info = Object.assign({}, this.info || {}, { workletSource: source });
      cachedBlobUrl = null;
    },

    isReady(context) {
      return !!context && ready.has(context);
    },

    async register(context) {
      if (!context || !context.audioWorklet) return false;
      if (ready.has(context)) return true;

      const candidates = [];
      const info = this.info || {};

      if (info.workletUrl) candidates.push(info.workletUrl);

      if (info.workletSource) {
        try {
          if (!cachedBlobUrl) {
            cachedBlobUrl = URL.createObjectURL(
              new Blob([info.workletSource], { type: 'application/javascript' })
            );
          }
          candidates.push(cachedBlobUrl);
        } catch (error) {
          console.warn('[VoiceFlow] Could not create worklet Blob URL', error);
        }
      }

      for (const url of candidates) {
        try {
          await context.audioWorklet.addModule(url);
          ready.add(context);
          return true;
        } catch (error) {
          console.warn('[VoiceFlow] AudioWorklet module rejected:', url, error);
        }
      }

      return false;
    }
  };

  root.VoiceFlowWorklets = api;
})(typeof window !== 'undefined' ? window : self);
