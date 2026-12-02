/*
 * VoiceFlow Studio — central preset registry.
 *
 * This file is intentionally dependency-free and is loaded in three places:
 *   1. The page's MAIN world (via the manifest content script).
 *   2. The popup / test page (normal extension page).
 *   3. The service worker (via importScripts) for default settings.
 *
 * Add a new voice by appending one object to PRESETS. Every parameter is
 * optional and is merged with BASE_PARAMS, so a preset can be as small as
 * { id, name, description, params: { defaultPitch: -4 } }.
 */
(function (root) {
  'use strict';

  const BASE_PARAMS = {
    // Clean-up / tone
    highpassHz: 90,
    lowShelfDb: 0,
    lowShelfFreq: 180,
    midPeakDb: 0,
    midPeakFreq: 1100,
    midQ: 1,
    highShelfDb: 0,
    highShelfFreq: 6500,

    // Dynamics
    compThreshold: -22,
    compKnee: 18,
    compRatio: 3,
    compAttack: 0.008,
    compRelease: 0.18,
    limiterThreshold: -4,
    limiterRatio: 12,
    limiterAttack: 0.003,
    limiterRelease: 0.12,

    // Noise gate (used when Clean Voice is enabled)
    gate: {
      thresholdDb: -45,
      attackMs: 8,
      releaseMs: 140,
      holdMs: 140,
      floor: 0.015
    },

    // Character effects. Wet values are 0..1 and are cross-faded.
    robot: { wet: 0, modHz: 55 },
    radio: { wet: 0, lowHz: 350, highHz: 3200, drive: 2 },
    echo: { wet: 0, delayMs: 180, feedback: 0.22 },

    // Pitch used when this preset is selected. The user can still override it
    // with the pitch slider; the popup resets the slider to this value when the
    // preset changes.
    defaultPitch: 0
  };

  function merge(base, extra) {
    const out = Array.isArray(base) ? base.slice() : Object.assign({}, base);
    if (!extra || typeof extra !== 'object') return out;
    for (const key of Object.keys(extra)) {
      const value = extra[key];
      if (
        value &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        base[key] &&
        typeof base[key] === 'object' &&
        !Array.isArray(base[key])
      ) {
        out[key] = merge(base[key], value);
      } else {
        out[key] = value;
      }
    }
    return out;
  }

  function params(extra) {
    return merge(BASE_PARAMS, extra);
  }

  const PRESETS = [
    {
      id: 'clean-natural',
      name: 'Clean Natural',
      description: 'Noise cleanup and gentle EQ. Sounds like you, just cleaner.',
      params: params({
        highpassHz: 100,
        lowShelfDb: -1,
        lowShelfFreq: 200,
        midPeakDb: 0.8,
        midPeakFreq: 2200,
        highShelfDb: 1,
        highShelfFreq: 7500,
        compThreshold: -24,
        compRatio: 2.5,
        gate: { thresholdDb: -48, attackMs: 10, releaseMs: 180, holdMs: 180 }
      })
    },
    {
      id: 'deep-baritone',
      name: 'Deep Baritone',
      description: 'Lower pitch with a warm low-mid body. Great for a calm, broadcast feel.',
      params: params({
        defaultPitch: -4,
        highpassHz: 80,
        lowShelfDb: 3,
        lowShelfFreq: 140,
        midPeakDb: 2,
        midPeakFreq: 260,
        midQ: 0.9,
        highShelfDb: -1,
        highShelfFreq: 6200,
        compThreshold: -20,
        compRatio: 3.2,
        gate: { thresholdDb: -50, attackMs: 8, releaseMs: 160, holdMs: 160 }
      })
    },
    {
      id: 'high-chipmunk',
      name: 'High / Chipmunk',
      description: 'Raised pitch and extra brightness for a playful, energetic voice.',
      params: params({
        defaultPitch: 5,
        highpassHz: 120,
        lowShelfDb: -2,
        lowShelfFreq: 220,
        midPeakDb: -1,
        midPeakFreq: 420,
        midQ: 0.8,
        highShelfDb: 3.5,
        highShelfFreq: 8000,
        compThreshold: -22,
        compRatio: 2.6
      })
    },
    {
      id: 'robot-vocoder',
      name: 'Robot / Vocoder',
      description: 'Metallic ring-modulation character while keeping speech intelligible.',
      params: params({
        highpassHz: 120,
        midPeakDb: 2,
        midPeakFreq: 1400,
        midQ: 1.4,
        highShelfDb: 2,
        highShelfFreq: 5600,
        compThreshold: -18,
        compRatio: 4,
        limiterThreshold: -3,
        robot: { wet: 0.58, modHz: 48 },
        gate: { thresholdDb: -46, attackMs: 5, releaseMs: 110, holdMs: 90 }
      })
    },
    {
      id: 'radio-walkie',
      name: 'Radio / Walkie-Talkie',
      description: 'Telephone band-pass, subtle drive and tight compression.',
      params: params({
        highpassHz: 220,
        lowShelfDb: -2,
        lowShelfFreq: 200,
        midPeakDb: 3,
        midPeakFreq: 1800,
        midQ: 1.2,
        highShelfDb: -3,
        highShelfFreq: 5200,
        compThreshold: -18,
        compKnee: 10,
        compRatio: 5,
        compAttack: 0.005,
        compRelease: 0.12,
        limiterThreshold: -3,
        radio: { wet: 1, lowHz: 300, highHz: 3400, drive: 3 },
        gate: { thresholdDb: -42, attackMs: 4, releaseMs: 90, holdMs: 70 }
      })
    },
    {
      id: 'studio-podcast',
      name: 'Studio / Podcast',
      description: 'Presence boost, tight dynamics and a very clean noise floor.',
      params: params({
        highpassHz: 80,
        lowShelfDb: 1,
        lowShelfFreq: 160,
        midPeakDb: 3,
        midPeakFreq: 3200,
        midQ: 1.1,
        highShelfDb: 2,
        highShelfFreq: 9000,
        compThreshold: -20,
        compKnee: 14,
        compRatio: 3.5,
        compAttack: 0.006,
        compRelease: 0.12,
        limiterThreshold: -3,
        gate: { thresholdDb: -52, attackMs: 6, releaseMs: 120, holdMs: 140 }
      })
    },
    {
      id: 'echo-hall',
      name: 'Echo / Hall',
      description: 'A controlled slap-back delay that adds space without ruining clarity.',
      params: params({
        highpassHz: 100,
        midPeakDb: 1,
        midPeakFreq: 1600,
        highShelfDb: 1,
        highShelfFreq: 7000,
        compThreshold: -22,
        compRatio: 3,
        echo: { wet: 0.22, delayMs: 190, feedback: 0.28 },
        gate: { thresholdDb: -48, attackMs: 10, releaseMs: 180, holdMs: 160 }
      })
    }
  ];

  const byId = new Map(PRESETS.map((preset) => [preset.id, preset]));

  const DEFAULT_SETTINGS = {
    enabled: true,
    preset: 'clean-natural',
    pitch: 0,
    noiseCleanup: true,
    noiseSensitivity: 55,
    inputGain: 1,
    outputGain: 1,
    // Alias kept for callers that prefer "master" terminology.
    masterGain: 1,
    bypass: false,
    mute: false,
    monitor: false
  };

  const api = {
    BASE_PARAMS,
    DEFAULT_SETTINGS,
    list: PRESETS,
    get(id) {
      return byId.get(id) || byId.get(DEFAULT_SETTINGS.preset);
    },
    paramsFor(id) {
      return this.get(id).params;
    },
    defaults() {
      return Object.assign({}, DEFAULT_SETTINGS);
    },
    sanitize(input) {
      const source = input || {};
      const out = Object.assign({}, DEFAULT_SETTINGS, source);
      out.preset = byId.has(out.preset) ? out.preset : DEFAULT_SETTINGS.preset;
      out.pitch = clampNumber(out.pitch, -12, 12, 0);
      out.noiseSensitivity = clampNumber(out.noiseSensitivity, 0, 100, 55);
      out.inputGain = clampNumber(out.inputGain, 0, 2, 1);
      // masterGain is an alias for outputGain. outputGain wins when both are
      // present, but a caller that only supplies masterGain still gets it.
      const master = source.outputGain != null ? source.outputGain : source.masterGain;
      out.outputGain = clampNumber(master, 0, 2, 1);
      out.masterGain = out.outputGain;
      out.enabled = out.enabled !== false;
      out.noiseCleanup = out.noiseCleanup !== false;
      out.bypass = !!out.bypass;
      out.mute = !!out.mute;
      out.monitor = !!out.monitor;
      return out;
    }
  };

  function clampNumber(value, min, max, fallback) {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.min(max, Math.max(min, number));
  }

  root.VoiceFlowPresets = api;
})(typeof window !== 'undefined' ? window : self);
