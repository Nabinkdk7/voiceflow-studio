/*
 * VoiceFlow Studio — real-time audio engine.
 *
 * One page-level AudioContext is shared by every intercepted getUserMedia()
 * call. Each call gets its own VoiceChannel:
 *
 *   raw track -> source -> input gain -> high-pass -> noise gate ->
 *   compressor -> tone EQ -> robot -> radio -> echo -> pitch shift ->
 *   limiter -> output gain -> MediaStreamDestination
 *
 * The monitor branch (output gain -> speakers) is muted by default and only
 * used by the explicit local test mode.
 */
(function (root) {
  'use strict';

  const Presets = root.VoiceFlowPresets;

  function clamp(value, min, max, fallback) {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.min(max, Math.max(min, number));
  }

  function setParam(parameter, value, context, timeConstant) {
    if (!parameter) return;
    const safe = Number.isFinite(Number(value)) ? Number(value) : 0;
    if (typeof parameter.setTargetAtTime === 'function') {
      parameter.setTargetAtTime(safe, context.currentTime, timeConstant || 0.03);
    } else {
      parameter.value = safe;
    }
  }

  function driveCurve(amount) {
    const samples = 1024;
    const curve = new Float32Array(samples);
    const drive = clamp(amount, 0.1, 10, 2);
    // Soft saturation with a bounded output. The previous formula multiplied
    // quiet input by roughly (1 + 12 * drive) before clamping, which made the
    // radio preset many times louder than every other voice. Normalising by
    // tanh(drive) keeps the curve musical and leaves headroom for the limiter.
    const norm = Math.tanh(drive) || 1;
    for (let i = 0; i < samples; i++) {
      const x = (i * 2) / samples - 1;
      curve[i] = (0.8 * Math.tanh(drive * x)) / norm;
    }
    return curve;
  }

  class VoiceChannel {
    constructor(context, rawTrack) {
      this.context = context;
      this.rawTrack = rawTrack;
      this.disposed = false;
      this.onDispose = null;

      this._onRawEnded = null;
      this._onProcessedEnded = null;

      this.source = context.createMediaStreamSource(new MediaStream([rawTrack]));

      this.inputGain = context.createGain();
      this.inputGain.gain.value = 1;

      this.highpass = context.createBiquadFilter();
      this.highpass.type = 'highpass';
      this.highpass.frequency.value = 90;
      this.highpass.Q.value = 0.707;

      this.compressor = context.createDynamicsCompressor();
      this.compressor.threshold.value = -22;
      this.compressor.knee.value = 18;
      this.compressor.ratio.value = 3;
      this.compressor.attack.value = 0.008;
      this.compressor.release.value = 0.18;

      this.lowShelf = context.createBiquadFilter();
      this.lowShelf.type = 'lowshelf';
      this.lowShelf.frequency.value = 180;
      this.lowShelf.gain.value = 0;

      this.midPeak = context.createBiquadFilter();
      this.midPeak.type = 'peaking';
      this.midPeak.frequency.value = 1100;
      this.midPeak.Q.value = 1;
      this.midPeak.gain.value = 0;

      this.highShelf = context.createBiquadFilter();
      this.highShelf.type = 'highshelf';
      this.highShelf.frequency.value = 6500;
      this.highShelf.gain.value = 0;

      // Robot / ring modulation
      this.robotDry = context.createGain();
      this.robotWet = context.createGain();
      this.robotDry.gain.value = 1;
      this.robotWet.gain.value = 0;
      this.robotWet.channelCountMode = 'max';

      this.ringGain = context.createGain();
      this.ringGain.gain.value = 0;

      this.robotOut = context.createGain();

      this.oscillator = context.createOscillator();
      this.oscillator.type = 'sine';
      this.oscillator.frequency.value = 55;

      this.oscillatorDepth = context.createGain();
      this.oscillatorDepth.gain.value = 0.5;

      // Radio / walkie-talkie
      this.radioDry = context.createGain();
      this.radioWet = context.createGain();
      this.radioDry.gain.value = 1;
      this.radioWet.gain.value = 0;

      this.radioFilter = context.createBiquadFilter();
      this.radioFilter.type = 'bandpass';
      this.radioFilter.frequency.value = 1800;
      this.radioFilter.Q.value = 0.9;

      this.radioShaper = context.createWaveShaper();
      this.radioShaper.curve = driveCurve(2);
      this.radioShaper.oversample = '2x';

      this.radioOut = context.createGain();

      // Echo / hall
      this.echoDry = context.createGain();
      this.echoWet = context.createGain();
      this.echoDry.gain.value = 1;
      this.echoWet.gain.value = 0;

      this.echoDelay = context.createDelay(1.5);
      this.echoDelay.delayTime.value = 0.18;

      this.echoFeedback = context.createGain();
      this.echoFeedback.gain.value = 0.2;

      this.echoOut = context.createGain();

      this.noise = null;
      this.pitch = null;

      this.limiter = context.createDynamicsCompressor();
      this.limiter.threshold.value = -4;
      this.limiter.knee.value = 0;
      this.limiter.ratio.value = 12;
      this.limiter.attack.value = 0.003;
      this.limiter.release.value = 0.12;

      this.outputGain = context.createGain();
      this.outputGain.gain.value = 1;

      this.monitorGain = context.createGain();
      this.monitorGain.gain.value = 0;

      this.destination = context.createMediaStreamDestination();
      this.processedTrack = this.destination.stream.getAudioTracks()[0] || null;

      this._connect();
    }

    _connect() {
      const ctx = this.context;

      this.source.connect(this.inputGain);
      this.inputGain.connect(this.highpass);
      this.highpass.connect(this.compressor);
      this.compressor.connect(this.lowShelf);
      this.lowShelf.connect(this.midPeak);
      this.midPeak.connect(this.highShelf);

      // Robot wet/dry
      this.highShelf.connect(this.robotDry);
      this.robotDry.connect(this.robotOut);
      this.highShelf.connect(this.ringGain);
      this.ringGain.connect(this.robotWet);
      this.robotWet.connect(this.robotOut);

      this.oscillator.connect(this.oscillatorDepth);
      this.oscillatorDepth.connect(this.ringGain.gain);
      this.oscillator.start();

      // Radio wet/dry
      this.robotOut.connect(this.radioDry);
      this.radioDry.connect(this.radioOut);
      this.robotOut.connect(this.radioFilter);
      this.radioFilter.connect(this.radioShaper);
      this.radioShaper.connect(this.radioWet);
      this.radioWet.connect(this.radioOut);

      // Echo wet/dry + controlled feedback
      this.radioOut.connect(this.echoDry);
      this.echoDry.connect(this.echoOut);
      this.radioOut.connect(this.echoDelay);
      this.echoDelay.connect(this.echoWet);
      this.echoWet.connect(this.echoOut);
      this.echoDelay.connect(this.echoFeedback);
      this.echoFeedback.connect(this.echoDelay);

      this.echoOut.connect(this.limiter);
      this.limiter.connect(this.outputGain);
      this.outputGain.connect(this.destination);

      // This branch is silent unless the user explicitly enables monitoring.
      this.outputGain.connect(this.monitorGain);
      this.monitorGain.connect(ctx.destination);
    }

    async build(settings, allowWorklet) {
      const ctx = this.context;
      const gateOptions = {
        enabled: settings.noiseCleanup && !settings.bypass ? 1 : 0,
        thresholdDb: -45,
        attackMs: 8,
        releaseMs: 140,
        holdMs: 140,
        floor: 0.015
      };

      this.noise = await root.VoiceFlowNoiseProcessor.create(ctx, gateOptions, allowWorklet);
      this.noise.connect(this.compressor);
      this.highpass.disconnect();
      this.highpass.connect(this.noise);

      try {
        this.pitch = await root.VoiceFlowPitchShifter.create(ctx, allowWorklet);
      } catch (error) {
        console.warn('[VoiceFlow] Pitch shifter unavailable; continuing without it', error);
        this.pitch = ctx.createGain();
        this.pitch.setSemitones = () => {};
        this.pitch.__voiceflowFallbackPitch = true;
      }

      this.echoOut.disconnect();
      this.echoOut.connect(this.pitch);
      this.pitch.connect(this.limiter);

      this.applySettings(settings);

      this._attachTrackLifecycle();
      return this;
    }

    _attachTrackLifecycle() {
      if (!this.processedTrack) return;

      // Pages normally stop the tracks on the stream they were handed. That
      // stream contains our MediaStreamDestination track, and per spec stop()
      // does not fire "ended", so the raw microphone track would otherwise keep
      // running (and leave the browser's mic indicator on). Forward stop() to
      // the raw track and tear the whole channel down.
      if (typeof this.processedTrack.stop === 'function') {
        const nativeStop = this.processedTrack.stop.bind(this.processedTrack);
        this.processedTrack.stop = () => {
          try {
            nativeStop();
          } catch (error) {
            /* already stopped */
          }
          this.dispose(true);
        };
      }

      this._onRawEnded = () => {
        if (this.disposed) return;
        this.dispose(false);
        try {
          this.processedTrack.stop();
        } catch (error) {
          /* already ended */
        }
      };

      this._onProcessedEnded = () => {
        if (this.disposed) return;
        this.dispose(true);
      };

      this.rawTrack.addEventListener('ended', this._onRawEnded);
      this.processedTrack.addEventListener('ended', this._onProcessedEnded);
    }

    applySettings(settings) {
      if (this.disposed) return;

      const ctx = this.context;
      const preset = Presets.get(settings.preset);
      const params = preset.params;
      const bypass = !!settings.bypass || settings.enabled === false;

      const inputGain = clamp(settings.inputGain, 0, 2, 1);
      const outputGain = clamp(
        settings.masterGain != null ? settings.masterGain : settings.outputGain,
        0,
        2,
        1
      );

      setParam(this.inputGain.gain, inputGain, ctx);
      setParam(this.outputGain.gain, settings.mute ? 0 : outputGain, ctx);

      // Clean-up path.
      setParam(this.highpass.frequency, bypass ? 20 : params.highpassHz, ctx, 0.05);

      const sensitivity = clamp(settings.noiseSensitivity, 0, 100, 55);
      const thresholdDb = clamp(
        params.gate.thresholdDb + (sensitivity - 55) * 0.25,
        -70,
        -20,
        params.gate.thresholdDb
      );

      if (this.noise && typeof this.noise.setOptions === 'function') {
        this.noise.setOptions({
          enabled: settings.noiseCleanup && !bypass ? 1 : 0,
          thresholdDb: bypass ? -90 : thresholdDb,
          attackMs: params.gate.attackMs,
          releaseMs: params.gate.releaseMs,
          holdMs: params.gate.holdMs,
          floor: params.gate.floor
        });
      }

      // Dynamics.
      setParam(this.compressor.threshold, bypass ? 0 : params.compThreshold, ctx);
      setParam(this.compressor.knee, bypass ? 0 : params.compKnee, ctx);
      setParam(this.compressor.ratio, bypass ? 1 : params.compRatio, ctx);
      setParam(this.compressor.attack, params.compAttack, ctx);
      setParam(this.compressor.release, params.compRelease, ctx);

      setParam(this.limiter.threshold, bypass ? 0 : params.limiterThreshold, ctx);
      setParam(this.limiter.ratio, bypass ? 1 : params.limiterRatio, ctx);
      setParam(this.limiter.attack, params.limiterAttack, ctx);
      setParam(this.limiter.release, params.limiterRelease, ctx);

      // Tone.
      setParam(this.lowShelf.gain, bypass ? 0 : params.lowShelfDb, ctx);
      setParam(this.lowShelf.frequency, params.lowShelfFreq, ctx, 0.05);
      setParam(this.midPeak.gain, bypass ? 0 : params.midPeakDb, ctx);
      setParam(this.midPeak.frequency, params.midPeakFreq, ctx, 0.05);
      setParam(this.midPeak.Q, params.midQ, ctx, 0.05);
      setParam(this.highShelf.gain, bypass ? 0 : params.highShelfDb, ctx);
      setParam(this.highShelf.frequency, params.highShelfFreq, ctx, 0.05);

      // Robot character.
      const robotWet = bypass ? 0 : clamp(params.robot.wet, 0, 1, 0);
      setParam(this.robotWet.gain, robotWet, ctx, 0.04);
      setParam(this.robotDry.gain, 1 - robotWet * 0.65, ctx, 0.04);
      setParam(this.oscillator.frequency, params.robot.modHz, ctx, 0.05);

      // Radio character.
      const radioWet = bypass ? 0 : clamp(params.radio.wet, 0, 1, 0);
      setParam(this.radioWet.gain, radioWet, ctx, 0.04);
      setParam(this.radioDry.gain, 1 - radioWet, ctx, 0.04);
      const low = clamp(params.radio.lowHz, 80, 2000, 350);
      const high = clamp(params.radio.highHz, low + 100, 12000, 3400);
      setParam(this.radioFilter.frequency, Math.sqrt(low * high), ctx, 0.05);
      this.radioFilter.Q.value = Math.sqrt(low * high) / (high - low);
      this.radioShaper.curve = driveCurve(params.radio.drive);

      // Echo character.
      const echoWet = bypass ? 0 : clamp(params.echo.wet, 0, 0.8, 0);
      setParam(this.echoWet.gain, echoWet, ctx, 0.05);
      setParam(this.echoDry.gain, bypass ? 1 : 1, ctx, 0.05);
      setParam(this.echoDelay.delayTime, clamp(params.echo.delayMs, 20, 1200, 180) / 1000, ctx, 0.1);
      setParam(this.echoFeedback.gain, bypass ? 0 : clamp(params.echo.feedback, 0, 0.55, 0.2), ctx, 0.05);

      // Pitch (user slider wins over the preset default).
      if (this.pitch && typeof this.pitch.setSemitones === 'function') {
        this.pitch.setSemitones(bypass ? 0 : clamp(settings.pitch, -12, 12, 0));
      }

      // Local monitoring is explicit and off by default.
      setParam(this.monitorGain.gain, settings.monitor ? 0.5 : 0, ctx, 0.05);
    }

    setMonitor(enabled) {
      setParam(this.monitorGain.gain, enabled ? 0.5 : 0, this.context, 0.05);
    }

    dispose(stopRaw) {
      if (this.disposed) return;
      this.disposed = true;

      const track = this.processedTrack;
      if (track) {
        if (this._onProcessedEnded) track.removeEventListener('ended', this._onProcessedEnded);
      }
      if (this.rawTrack && this._onRawEnded) {
        this.rawTrack.removeEventListener('ended', this._onRawEnded);
      }

      try {
        this.oscillator.stop();
      } catch (error) {
        /* already stopped */
      }

      const nodes = [
        this.source,
        this.inputGain,
        this.highpass,
        this.noise,
        this.compressor,
        this.lowShelf,
        this.midPeak,
        this.highShelf,
        this.robotDry,
        this.robotWet,
        this.ringGain,
        this.robotOut,
        this.oscillator,
        this.oscillatorDepth,
        this.radioDry,
        this.radioWet,
        this.radioFilter,
        this.radioShaper,
        this.radioOut,
        this.echoDry,
        this.echoWet,
        this.echoDelay,
        this.echoFeedback,
        this.echoOut,
        this.pitch,
        this.limiter,
        this.outputGain,
        this.monitorGain,
        this.destination
      ];

      for (const node of nodes) {
        if (!node || typeof node.disconnect !== 'function') continue;
        try {
          node.disconnect();
        } catch (error) {
          /* already disconnected */
        }
      }

      if (stopRaw && this.rawTrack) {
        try {
          this.rawTrack.stop();
        } catch (error) {
          /* already stopped */
        }
      }

      if (typeof this.onDispose === 'function') {
        this.onDispose(this);
      }
    }
  }

  class VoiceFlowAudioEngine {
    constructor() {
      this.context = null;
      this.channels = new Set();
      this.settings = Presets.defaults();
      this.workletInfo = null;
      this.workletsChecked = false;
      this.workletsReady = false;
      this.pitchFallback = false;
      this.processedStreams = new WeakSet();
      this._contextStateListener = null;
    }

    setWorkletInfo(info) {
      this.workletInfo = info || null;
      if (root.VoiceFlowWorklets) {
        root.VoiceFlowWorklets.setInfo(info);
      }
      this.workletsChecked = false;
      this.workletsReady = false;
    }

    async ensureContext() {
      if (!this.context) {
        const AudioContextClass = root.AudioContext || root.webkitAudioContext;
        if (!AudioContextClass) throw new Error('Web Audio API is not available');
        this.context = new AudioContextClass({ latencyHint: 'interactive' });
        this._contextStateListener = () => {
          if (!this.context) return;
          if (this.context.state === 'suspended') {
            // The next user gesture will resume it. Do not spam resume().
          }
        };
        this.context.addEventListener('statechange', this._contextStateListener);
      }

      if (!this.workletsChecked) {
        this.workletsChecked = true;
        try {
          this.workletsReady = await root.VoiceFlowWorklets.register(this.context);
        } catch (error) {
          this.workletsReady = false;
          console.warn('[VoiceFlow] AudioWorklet unavailable; using fallbacks', error);
        }
      }

      if (this.context.state === 'suspended') {
        try {
          await this.context.resume();
        } catch (error) {
          // A user gesture is required. The next intercepted call or pointer
          // event will try again.
        }
      }

      return this.context;
    }

    async resume() {
      if (this.context && this.context.state === 'suspended') {
        try {
          await this.context.resume();
        } catch (error) {
          /* handled on next gesture */
        }
      }
    }

    setSettings(settings) {
      this.settings = Presets.sanitize(settings);
      for (const channel of this.channels) {
        channel.applySettings(this.settings);
      }
      return this.settings;
    }

    async processStream(stream, settings) {
      if (!stream || typeof stream.getAudioTracks !== 'function') return { stream, channels: [] };
      if (this.processedStreams.has(stream)) {
        return { stream, channels: Array.from(this.channels) };
      }

      const audioTracks = stream.getAudioTracks();
      if (audioTracks.length === 0) return { stream, channels: [] };

      this.setSettings(settings || this.settings);

      const context = await this.ensureContext();
      this.setSettings(this.settings);

      const processedTracks = [];
      const channels = [];

      for (const rawTrack of audioTracks) {
        let channel = null;
        try {
          channel = new VoiceChannel(context, rawTrack);
          await channel.build(this.settings, this.workletsReady);
          channel.onDispose = (disposedChannel) => {
            this.channels.delete(disposedChannel);
          };
          this.channels.add(channel);
          channels.push(channel);
          if (channel.pitch && channel.pitch.__voiceflowFallbackPitch) {
            this.pitchFallback = true;
          }
          if (channel.processedTrack) processedTracks.push(channel.processedTrack);
          else processedTracks.push(rawTrack);
        } catch (error) {
          console.warn('[VoiceFlow] Could not process a microphone track; passing it through', error);
          if (channel) {
            try {
              channel.dispose(false);
            } catch (disposeError) {
              /* best effort */
            }
          }
          processedTracks.push(rawTrack);
        }
      }

      const nonAudio = stream.getTracks().filter((track) => track.kind !== 'audio');
      const output = new MediaStream(processedTracks.concat(nonAudio));
      this.processedStreams.add(output);

      return { stream: output, channels };
    }

    getStatus(settings) {
      const current = Presets.sanitize(settings || this.settings);
      const active =
        this.channels.size > 0 &&
        current.enabled !== false &&
        !current.bypass &&
        !current.mute;

      return {
        active,
        streams: this.channels.size,
        preset: current.preset,
        bypass: !!current.bypass || current.enabled === false,
        mute: !!current.mute,
        contextState: this.context ? this.context.state : 'none',
        worklet: this.context ? root.VoiceFlowWorklets.isReady(this.context) : false,
        pitchFallback: this.pitchFallback
      };
    }
  }

  root.VoiceFlowAudioEngine = VoiceFlowAudioEngine;
})(typeof window !== 'undefined' ? window : self);
