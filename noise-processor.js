/*
 * VoiceFlow Studio — Clean Voice / noise-reduction layer.
 *
 * Default implementation is a smooth noise gate worklet. It is intentionally
 * isolated behind a tiny interface so a stronger suppressor (RNNoise WASM,
 * DeepFilterNet, etc.) can be plugged in without touching the audio engine:
 *
 *   VoiceFlowNoiseProcessor.registerExternal(async (ctx, options) => {
 *     const node = ...;          // any AudioNode
 *     node.setOptions = (next) => { ... };
 *     return node;
 *   });
 *
 * The returned node must pass audio through and expose an optional
 * setOptions({ enabled, thresholdDb, attackMs, releaseMs, holdMs, floor }).
 */
(function (root) {
  'use strict';

  const DEFAULTS = {
    enabled: 1,
    thresholdDb: -45,
    attackMs: 8,
    releaseMs: 140,
    holdMs: 140,
    floor: 0.015
  };

  let externalFactory = null;

  function clamp(value, min, max, fallback) {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.min(max, Math.max(min, number));
  }

  function normalize(options) {
    const value = Object.assign({}, DEFAULTS, options || {});
    return {
      enabled: Number(value.enabled) > 0.5 ? 1 : 0,
      thresholdDb: clamp(value.thresholdDb, -100, 0, DEFAULTS.thresholdDb),
      attackMs: clamp(value.attackMs, 0.5, 300, DEFAULTS.attackMs),
      releaseMs: clamp(value.releaseMs, 5, 2000, DEFAULTS.releaseMs),
      holdMs: clamp(value.holdMs, 0, 2000, DEFAULTS.holdMs),
      floor: clamp(value.floor, 0, 1, DEFAULTS.floor)
    };
  }

  function createWorkletGate(context, options) {
    const node = new root.AudioWorkletNode(context, 'voiceflow-noise-gate', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1]
    });

    let current = normalize(options);

    node.setOptions = (next) => {
      current = normalize(Object.assign({}, current, next || {}));
      const now = context.currentTime;
      const set = (name, value) => {
        const parameter = node.parameters.get(name);
        if (parameter) parameter.setTargetAtTime(value, now, 0.02);
      };
      set('enabled', current.enabled);
      set('threshold', current.thresholdDb);
      set('attack', current.attackMs);
      set('release', current.releaseMs);
      set('hold', current.holdMs);
      set('floor', current.floor);
    };

    node.setOptions(current);
    return node;
  }

  function createScriptProcessorGate(context, options) {
    const createNode =
      typeof context.createScriptProcessor === 'function'
        ? context.createScriptProcessor.bind(context)
        : context.createJavaScriptNode
          ? context.createJavaScriptNode.bind(context)
          : null;

    if (!createNode) {
      // Last-resort pass-through.
      const gain = context.createGain();
      gain.setOptions = () => {};
      return gain;
    }

    const node = createNode(1024, 1, 1);
    let current = normalize(options);
    let envelope = 0;
    let gain = 1;
    let hold = 0;

    node.setOptions = (next) => {
      current = normalize(Object.assign({}, current, next || {}));
    };

    node.onaudioprocess = (event) => {
      const input = event.inputBuffer.getChannelData(0);
      const output = event.outputBuffer.getChannelData(0);

      if (!current.enabled) {
        output.set(input);
        envelope = 0;
        gain = 1;
        hold = 0;
        return;
      }

      const attackCoef = Math.exp(
        -1 / (Math.max(0.5, current.attackMs) * 0.001 * context.sampleRate)
      );
      const releaseCoef = Math.exp(
        -1 / (Math.max(5, current.releaseMs) * 0.001 * context.sampleRate)
      );
      const holdTarget = current.holdMs * 0.001 * context.sampleRate;
      const envelopeCoef = 1 - Math.exp(-1 / (0.005 * context.sampleRate));

      for (let i = 0; i < input.length; i++) {
        const sample = input[i];
        envelope += (sample * sample - envelope) * envelopeCoef;
        const db = 20 * Math.log10(Math.sqrt(envelope) + 1e-8);

        if (db > current.thresholdDb) hold = holdTarget;
        else if (hold > 0) hold -= 1;

        const desired = db > current.thresholdDb || hold > 0 ? 1 : current.floor;
        const coefficient = desired > gain ? attackCoef : releaseCoef;
        gain += (desired - gain) * (1 - coefficient);
        output[i] = sample * gain;
      }
    };

    return node;
  }

  class NoiseProcessor {
    static registerExternal(factory) {
      externalFactory = typeof factory === 'function' ? factory : null;
    }

    static clearExternal() {
      externalFactory = null;
    }

    static async create(context, options, allowWorklet) {
      const normalized = normalize(options);

      if (externalFactory) {
        try {
          const node = await externalFactory(context, normalized);
          if (node && typeof node.connect === 'function') {
            if (typeof node.setOptions !== 'function') node.setOptions = () => {};
            return node;
          }
          console.warn('[VoiceFlow] External noise processor returned an invalid node');
        } catch (error) {
          console.warn('[VoiceFlow] External noise processor failed; using built-in gate', error);
        }
      }

      if (allowWorklet !== false && root.AudioWorkletNode) {
        const loaded =
          root.VoiceFlowWorklets && (await root.VoiceFlowWorklets.register(context));
        if (loaded) {
          try {
            return createWorkletGate(context, normalized);
          } catch (error) {
            console.warn('[VoiceFlow] Could not create noise-gate worklet', error);
          }
        }
      }

      return createScriptProcessorGate(context, normalized);
    }
  }

  root.VoiceFlowNoiseProcessor = NoiseProcessor;
})(typeof window !== 'undefined' ? window : self);
