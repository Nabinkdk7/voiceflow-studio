/*
 * VoiceFlow Studio — AudioWorklet DSP module.
 *
 * Loaded with AudioContext.audioWorklet.addModule(...). The file is also
 * fetched as text by the bridge/popup so it can be re-registered through a
 * Blob URL on sites whose CSP blocks chrome-extension:// module URLs.
 *
 * Processors:
 *   voiceflow-noise-gate  — smooth downward expander / noise gate
 *   voiceflow-pitch       — spectral-resampling phase vocoder (mono, 1024 FFT)
 */
(function (scope) {
  'use strict';

  if (typeof scope.registerProcessor !== 'function') {
    // This file was loaded as a normal script by mistake. Do nothing.
    return;
  }

  /* ----------------------------------------------------------------------- *
   * Noise gate / downward expander
   * ----------------------------------------------------------------------- */

  class VoiceFlowNoiseGate extends AudioWorkletProcessor {
    static get parameterDescriptors() {
      return [
        { name: 'enabled', defaultValue: 1, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
        { name: 'threshold', defaultValue: -45, minValue: -100, maxValue: 0, automationRate: 'k-rate' },
        { name: 'attack', defaultValue: 8, minValue: 0.5, maxValue: 300, automationRate: 'k-rate' },
        { name: 'release', defaultValue: 140, minValue: 5, maxValue: 2000, automationRate: 'k-rate' },
        { name: 'hold', defaultValue: 140, minValue: 0, maxValue: 2000, automationRate: 'k-rate' },
        { name: 'floor', defaultValue: 0.015, minValue: 0, maxValue: 1, automationRate: 'k-rate' }
      ];
    }

    constructor() {
      super();
      this.channels = 2;
      this.envelope = new Float32Array(this.channels);
      this.gain = new Float32Array(this.channels);
      this.holdSamples = new Float32Array(this.channels);
      this.gain.fill(1);
    }

    _ensureChannels(count) {
      if (count <= this.channels) return;
      const next = count;
      const envelope = new Float32Array(next);
      const gain = new Float32Array(next);
      const holdSamples = new Float32Array(next);
      envelope.set(this.envelope);
      gain.set(this.gain);
      holdSamples.set(this.holdSamples);
      this.envelope = envelope;
      this.gain = gain;
      this.holdSamples = holdSamples;
      this.channels = next;
    }

    process(inputs, outputs, parameters) {
      const input = inputs[0];
      const output = outputs[0];

      if (!output || output.length === 0) return true;

      const enabled = (parameters.enabled && parameters.enabled[0]) > 0.5;
      if (!enabled) {
        for (let channel = 0; channel < output.length; channel++) {
          const source = input && input.length ? input[Math.min(channel, input.length - 1)] : null;
          if (source) output[channel].set(source.subarray(0, output[channel].length));
          else output[channel].fill(0);
        }
        return true;
      }

      this._ensureChannels(output.length);

      const thresholdDb = parameters.threshold[0];
      const attackMs = Math.max(0.5, parameters.attack[0]);
      const releaseMs = Math.max(5, parameters.release[0]);
      const holdMs = Math.max(0, parameters.hold[0]);
      const floor = Math.min(1, Math.max(0, parameters.floor[0]));

      const attackCoef = Math.exp(-1 / ((attackMs * 0.001) * sampleRate));
      const releaseCoef = Math.exp(-1 / ((releaseMs * 0.001) * sampleRate));
      const holdTarget = (holdMs * 0.001) * sampleRate;
      const envelopeCoef = 1 - Math.exp(-1 / (0.005 * sampleRate)); // ~5 ms RMS follower

      for (let channel = 0; channel < output.length; channel++) {
        const source = input && input.length ? input[Math.min(channel, input.length - 1)] : null;
        const target = output[channel];

        if (!source) {
          target.fill(0);
          continue;
        }

        let envelope = this.envelope[channel];
        let gain = this.gain[channel];
        let hold = this.holdSamples[channel];

        for (let i = 0; i < target.length; i++) {
          const sample = source[i];
          const power = sample * sample;
          envelope += (power - envelope) * envelopeCoef;
          this.envelope[channel] = envelope;

          const db = 20 * Math.log10(Math.sqrt(envelope) + 1e-8);

          if (db > thresholdDb) {
            hold = holdTarget;
          } else if (hold > 0) {
            hold -= 1;
          }

          const isOpen = db > thresholdDb || hold > 0;
          const desired = isOpen ? 1 : floor;
          const coefficient = desired > gain ? attackCoef : releaseCoef;
          gain += (desired - gain) * (1 - coefficient);
          this.gain[channel] = gain;
          this.holdSamples[channel] = hold;

          target[i] = sample * gain;
        }
      }

      return true;
    }
  }

  /* ----------------------------------------------------------------------- *
   * Spectral-resampling phase-vocoder pitch shifter
   *
   * Each frame measures the true frequency of every analysis bin from the
   * phase difference between hops, then rebuilds the spectrum in the target
   * bin domain (source = target / ratio). Working from target to source avoids
   * the bin collisions and phase cancellation that forward nearest-bin
   * mapping produces, while the synthesis phase is advanced at ratio * f.
   * ----------------------------------------------------------------------- */

  const FFT_SIZE = 1024;
  const HOP_SIZE = 128;
  const HALF_SIZE = FFT_SIZE / 2;
  const OUT_CAPACITY = 4096;
  const OLA_NORM = 3; // sum of squared periodic Hann windows at 8x overlap

  function wrapPhase(angle) {
    return Math.atan2(Math.sin(angle), Math.cos(angle));
  }

  function fft(re, im, inverse) {
    const n = re.length;

    // Bit-reversal permutation.
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        let temp = re[i];
        re[i] = re[j];
        re[j] = temp;
        temp = im[i];
        im[i] = im[j];
        im[j] = temp;
      }
    }

    // Iterative Cooley-Tukey.
    for (let length = 2; length <= n; length <<= 1) {
      const angle = ((inverse ? 2 : -2) * Math.PI) / length;
      const wRe = Math.cos(angle);
      const wIm = Math.sin(angle);

      for (let start = 0; start < n; start += length) {
        let curRe = 1;
        let curIm = 0;
        const half = length >> 1;

        for (let k = 0; k < half; k++) {
          const evenRe = re[start + k];
          const evenIm = im[start + k];
          const oddRe = re[start + k + half];
          const oddIm = im[start + k + half];

          const vRe = oddRe * curRe - oddIm * curIm;
          const vIm = oddRe * curIm + oddIm * curRe;

          re[start + k] = evenRe + vRe;
          im[start + k] = evenIm + vIm;
          re[start + k + half] = evenRe - vRe;
          im[start + k + half] = evenIm - vIm;

          const nextRe = curRe * wRe - curIm * wIm;
          curIm = curRe * wIm + curIm * wRe;
          curRe = nextRe;
        }
      }
    }

    if (inverse) {
      for (let i = 0; i < n; i++) {
        re[i] /= n;
        im[i] /= n;
      }
    }
  }

  class VoiceFlowPitch extends AudioWorkletProcessor {
    static get parameterDescriptors() {
      return [
        { name: 'semitones', defaultValue: 0, minValue: -24, maxValue: 24, automationRate: 'k-rate' }
      ];
    }

    constructor() {
      super();

      this.window = new Float32Array(FFT_SIZE);
      for (let i = 0; i < FFT_SIZE; i++) {
        this.window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FFT_SIZE);
      }

      this.inputRing = new Float32Array(FFT_SIZE);
      this.inputWrite = 0;
      this.sinceFrame = 0;

      this.real = new Float32Array(FFT_SIZE);
      this.imag = new Float32Array(FFT_SIZE);
      this.magnitude = new Float32Array(HALF_SIZE + 1);
      this.trueBin = new Float32Array(HALF_SIZE + 1);
      this.prevPhase = new Float32Array(HALF_SIZE + 1);
      this.synthPhase = new Float32Array(HALF_SIZE + 1);
      this.initialized = false;

      // Output queue. Pre-filling with FFT_SIZE zeros provides the OLA
      // look-ahead latency without special-casing the first frames.
      this.outRing = new Float32Array(OUT_CAPACITY);
      this.outRead = 0;
      this.outWrite = FFT_SIZE % OUT_CAPACITY;
      this.outCount = FFT_SIZE;

      this.bypassing = false;
    }

    _resetPipeline() {
      this.inputRing.fill(0);
      this.inputWrite = 0;
      this.sinceFrame = 0;
      this.magnitude.fill(0);
      this.trueBin.fill(0);
      this.prevPhase.fill(0);
      this.synthPhase.fill(0);
      this.initialized = false;
      this.outRing.fill(0);
      this.outRead = 0;
      this.outWrite = FFT_SIZE % OUT_CAPACITY;
      this.outCount = FFT_SIZE;
    }

    _analyzeFrame(ratio) {
      const real = this.real;
      const imag = this.imag;
      const window = this.window;

      // Newest FFT_SIZE input samples in chronological order.
      for (let i = 0; i < FFT_SIZE; i++) {
        real[i] = this.inputRing[(this.inputWrite + i) % FFT_SIZE] * window[i];
        imag[i] = 0;
      }

      fft(real, imag, false);

      // Estimate each bin's true frequency from the inter-frame phase change.
      for (let bin = 0; bin <= HALF_SIZE; bin++) {
        const magnitude = Math.sqrt(real[bin] * real[bin] + imag[bin] * imag[bin]);
        const phase = Math.atan2(imag[bin], real[bin]);
        const expected = (2 * Math.PI * bin * HOP_SIZE) / FFT_SIZE;

        let deviation = 0;
        if (this.initialized) {
          deviation = wrapPhase(phase - this.prevPhase[bin] - expected);
        }
        this.prevPhase[bin] = phase;
        this.magnitude[bin] = magnitude;
        this.trueBin[bin] = bin + (deviation * FFT_SIZE) / (2 * Math.PI * HOP_SIZE);
      }

      this.initialized = true;

      // Rebuild the spectrum in the target-bin domain. For every output bin we
      // read the corresponding source bin (target / ratio) and advance the
      // synthesis phase at ratio * sourceFrequency.
      for (let bin = 0; bin <= HALF_SIZE; bin++) {
        const source = bin / ratio;
        let magnitude = 0;
        let frequency = 0;

        if (source <= HALF_SIZE) {
          const lower = Math.floor(source);
          const upper = lower + 1 <= HALF_SIZE ? lower + 1 : HALF_SIZE;
          const fraction = source - lower;
          magnitude =
            this.magnitude[lower] * (1 - fraction) + this.magnitude[upper] * fraction;
          frequency =
            this.trueBin[lower] * (1 - fraction) + this.trueBin[upper] * fraction;
        }

        let phase =
          this.synthPhase[bin] + (2 * Math.PI * ratio * frequency * HOP_SIZE) / FFT_SIZE;
        phase %= 2 * Math.PI;
        if (phase < 0) phase += 2 * Math.PI;
        this.synthPhase[bin] = phase;

        real[bin] = magnitude * Math.cos(phase);
        imag[bin] = magnitude * Math.sin(phase);

        if (bin > 0 && bin < HALF_SIZE) {
          real[FFT_SIZE - bin] = real[bin];
          imag[FFT_SIZE - bin] = -imag[bin];
        }
      }

      fft(real, imag, true);

      // Overlap-add the windowed IFFT frame into the output queue.
      for (let i = 0; i < FFT_SIZE; i++) {
        const index = (this.outWrite + i) % OUT_CAPACITY;
        this.outRing[index] += real[i] * window[i];
      }

      this.outWrite = (this.outWrite + HOP_SIZE) % OUT_CAPACITY;
      this.outCount += HOP_SIZE;
    }

    process(inputs, outputs, parameters) {
      const output = outputs[0];
      if (!output || output.length === 0) return true;

      const length = output[0].length;
      const input = inputs[0];
      const semitones = parameters.semitones ? parameters.semitones[0] : 0;

      if (Math.abs(semitones) < 0.05) {
        // True bypass for the common "no pitch change" case: zero added
        // latency and no phase-vocoder coloration. Reset so a later switch
        // back to a shifted voice starts from a clean pipeline.
        if (!this.bypassing) {
          this.bypassing = true;
          this._resetPipeline();
        }
        for (let channel = 0; channel < output.length; channel++) {
          const source = input && input.length ? input[Math.min(channel, input.length - 1)] : null;
          if (source) output[channel].set(source.subarray(0, length));
          else output[channel].fill(0);
        }
        return true;
      }

      this.bypassing = false;

      const ratio = Math.pow(2, semitones / 12);
      const channels = input && input.length ? input.length : 0;

      // Down-mix to mono for analysis. Voice mics are almost always mono.
      for (let i = 0; i < length; i++) {
        let sample = 0;
        for (let channel = 0; channel < channels; channel++) {
          const data = input[channel];
          if (data && i < data.length) sample += data[i];
        }
        if (channels > 0) sample /= channels;

        this.inputRing[this.inputWrite] = sample;
        this.inputWrite = (this.inputWrite + 1) % FFT_SIZE;
        this.sinceFrame += 1;

        if (this.sinceFrame >= HOP_SIZE) {
          this._analyzeFrame(ratio);
          this.sinceFrame = 0;
        }
      }

      // Drain the output queue into channel 0, then copy to any extra channels.
      const target = output[0];
      for (let i = 0; i < length; i++) {
        if (this.outCount > 0) {
          target[i] = this.outRing[this.outRead] / OLA_NORM;
          this.outRing[this.outRead] = 0;
          this.outRead = (this.outRead + 1) % OUT_CAPACITY;
          this.outCount -= 1;
        } else {
          target[i] = 0;
        }
      }

      for (let channel = 1; channel < output.length; channel++) {
        output[channel].set(target);
      }

      return true;
    }
  }

  scope.registerProcessor('voiceflow-noise-gate', VoiceFlowNoiseGate);
  scope.registerProcessor('voiceflow-pitch', VoiceFlowPitch);
})(typeof globalThis !== 'undefined' ? globalThis : self);
