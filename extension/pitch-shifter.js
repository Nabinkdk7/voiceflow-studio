/*
 * VoiceFlow Studio — pitch-shifter factory.
 *
 * Uses the phase-vocoder AudioWorklet when available, and degrades to a clean
 * pass-through gain when the page blocks AudioWorklet entirely. The engine
 * logs a single warning in that case; the rest of the preset still works.
 */
(function (root) {
  'use strict';

  root.VoiceFlowPitchShifter = {
    async create(context, allowWorklet) {
      if (allowWorklet !== false && root.AudioWorkletNode) {
        const loaded =
          root.VoiceFlowWorklets && (await root.VoiceFlowWorklets.register(context));
        if (loaded) {
          try {
            const node = new root.AudioWorkletNode(context, 'voiceflow-pitch', {
              numberOfInputs: 1,
              numberOfOutputs: 1,
              outputChannelCount: [1]
            });
            node.setSemitones = (semitones) => {
              const parameter = node.parameters.get('semitones');
              if (parameter) {
                parameter.setTargetAtTime(
                  Math.min(24, Math.max(-24, Number(semitones) || 0)),
                  context.currentTime,
                  0.05
                );
              }
            };
            return node;
          } catch (error) {
            console.warn('[VoiceFlow] Could not create pitch worklet', error);
          }
        }
      }

      const fallback = context.createGain();
      fallback.setSemitones = () => {};
      fallback.__voiceflowFallbackPitch = true;
      return fallback;
    }
  };
})(typeof window !== 'undefined' ? window : self);
