/**
 * TinySynthBridge.ts
 * Dedicated adapter preserving `webaudio-tinysynth`'s native Web Audio oscillators
 * for lightweight General MIDI playback, routed into MasterAudioRouter alongside WASM engines.
 * Provides full live DSP, tuning, reverb, noise-filter, routing mode, and 16-channel mixer control.
 */

// @ts-ignore
import WebAudioTinySynth from 'webaudio-tinysynth';

export const TINYSYNTH_ENGINE_ID = 'webaudio-tinysynth-gm';
const STORAGE_KEY_TINYSYNTH_CONFIG = 'aria48_tinysynth_config_v1';

export type TinySynthRoutingMode = 'auto' | 'always' | 'midi-only';

export interface TinySynthChannelConfig {
  channel: number; // 0..15
  program: number; // 0..127
  isDrum: boolean;
  volume: number;  // 0..127
  pan: number;     // 0..127 (64 = center)
  mute: boolean;
}

export interface TinySynthExportMeta {
  bankName: string;
  quality: 0 | 1;
  sampleRate: 22050 | 32000 | 44100;
  sizeBytes: number;
  exportedAt: number;
}

export interface TinySynthConfig {
  quality: 0 | 1; // 0 = Retro 8-bit, 1 = HQ FM
  voices: number; // 16..128
  masterVol: number; // 0..1
  reverbEnabled: boolean;
  reverbLev: number; // 0..1
  noiseFilterEnabled: boolean; // 3.8kHz HPF on noise buffer n0
  masterCoarseTune: number; // -24..+24 semitones
  masterFineTune: number; // -100..+100 cents
  releaseRatio: number; // 0.5..8.0
  routingMode: TinySynthRoutingMode;
  lastExportMeta: TinySynthExportMeta | null;
}

export const DEFAULT_TINYSYNTH_CONFIG: TinySynthConfig = {
  quality: 1,
  voices: 96,
  masterVol: 0.55,
  reverbEnabled: false,
  reverbLev: 0.25,
  noiseFilterEnabled: true,
  masterCoarseTune: 0,
  masterFineTune: 0,
  releaseRatio: 3.5,
  routingMode: 'auto',
  lastExportMeta: null,
};

function createDefaultChannelConfigs(): TinySynthChannelConfig[] {
  return Array.from({ length: 16 }, (_, ch) => ({
    channel: ch,
    program: ch === 9 ? 0 : ch % 8,
    isDrum: ch === 9,
    volume: 100,
    pan: 64,
    mute: false,
  }));
}

function loadPersistedConfig(): TinySynthConfig {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(STORAGE_KEY_TINYSYNTH_CONFIG);
      if (raw) {
        const parsed = JSON.parse(raw);
        return {
          quality: parsed.quality === 0 ? 0 : 1,
          voices: Math.max(16, Math.min(128, Number(parsed.voices) || DEFAULT_TINYSYNTH_CONFIG.voices)),
          masterVol: Math.max(0, Math.min(1, Number.isFinite(parsed.masterVol) ? Number(parsed.masterVol) : DEFAULT_TINYSYNTH_CONFIG.masterVol)),
          reverbEnabled: Boolean(parsed.reverbEnabled),
          reverbLev: Math.max(0, Math.min(1, Number.isFinite(parsed.reverbLev) ? Number(parsed.reverbLev) : DEFAULT_TINYSYNTH_CONFIG.reverbLev)),
          noiseFilterEnabled: typeof parsed.noiseFilterEnabled === 'boolean' ? parsed.noiseFilterEnabled : true,
          masterCoarseTune: Math.max(-24, Math.min(24, Math.round(Number(parsed.masterCoarseTune) || 0))),
          masterFineTune: Math.max(-100, Math.min(100, Math.round(Number(parsed.masterFineTune) || 0))),
          releaseRatio: Math.max(0.5, Math.min(8.0, Number(parsed.releaseRatio) || 3.5)),
          routingMode:
            parsed.routingMode === 'always' || parsed.routingMode === 'midi-only'
              ? parsed.routingMode
              : 'auto',
          lastExportMeta: parsed.lastExportMeta && typeof parsed.lastExportMeta === 'object'
            ? parsed.lastExportMeta
            : null,
        };
      }
    }
  } catch {}
  return { ...DEFAULT_TINYSYNTH_CONFIG };
}

class TinySynthBridgeEngine {
  public readonly engineId = TINYSYNTH_ENGINE_ID;
  private instance: any = null;
  private outputGain: GainNode | null = null;
  private enabled = true;
  private playbackMuted = true;
  private ctx: AudioContext | null = null;
  private config: TinySynthConfig = loadPersistedConfig();
  private channelConfigs: TinySynthChannelConfig[] = createDefaultChannelConfigs();
  private rawNoiseDataBackup: Float32Array | null = null;
  private rawSend: ((msg: number[]) => void) | null = null;
  private onAuditionGateChange: ((active: boolean) => void) | null = null;
  private auditionReleaseTimer: ReturnType<typeof setTimeout> | null = null;
  private listeners = new Set<() => void>();

  public setRawSend(fn: (msg: number[]) => void) {
    this.rawSend = fn;
  }

  public setAuditionGateHandler(fn: (active: boolean) => void) {
    this.onAuditionGateChange = fn;
  }

  private notifyListeners() {
    this.listeners.forEach((cb) => {
      try { cb(); } catch {}
    });
  }

  private persistConfig() {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(STORAGE_KEY_TINYSYNTH_CONFIG, JSON.stringify(this.config));
      }
    } catch {}
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public getConfig(): TinySynthConfig {
    return { ...this.config };
  }

  public getChannelConfigs(): TinySynthChannelConfig[] {
    return this.channelConfigs.map((c) => ({ ...c }));
  }

  public getRoutingMode(): TinySynthRoutingMode {
    return this.config.routingMode;
  }

  public getEffectiveGain(): number {
    return Math.max(0, Math.min(1, this.config.masterVol));
  }

  private updateGain() {
    const audible = this.enabled && !this.playbackMuted;
    const target = audible ? this.getEffectiveGain() : 0;
    if (this.outputGain && this.ctx) {
      this.outputGain.gain.setValueAtTime(target, this.ctx.currentTime);
    }
    if (!audible && this.instance) {
      try {
        this.instance.stopMIDI?.();
      } catch {}
      for (let ch = 0; ch < 16; ch++) {
        try {
          this.instance.setSustain?.(ch, 0);
          this.instance.allSoundOff?.(ch);
        } catch {}
      }
    }
  }

  public applyNoiseFilter(enabled: boolean) {
    const synth = this.instance;
    const n0: AudioBuffer | undefined = synth?.noiseBuf?.n0;
    if (!n0) return;

    const data = n0.getChannelData(0);
    if (!this.rawNoiseDataBackup || this.rawNoiseDataBackup.length !== data.length) {
      // Capture original raw white noise buffer once
      this.rawNoiseDataBackup = new Float32Array(data.length);
      if ((n0 as any).__ariaShaped) {
        for (let i = 0; i < data.length; i++) {
          this.rawNoiseDataBackup[i] = Math.random() * 2 - 1;
        }
      } else {
        this.rawNoiseDataBackup.set(data);
      }
    }

    if (!enabled) {
      data.set(this.rawNoiseDataBackup);
      (n0 as any).__ariaShaped = false;
      return;
    }

    // 2-pole Biquad High-Pass Filter (>3.8 kHz) strips raw static-shaker mud from TinySynth drums
    const sr = n0.sampleRate || this.ctx?.sampleRate || 44100;
    const w0 = (2 * Math.PI * Math.min(sr * 0.45, 3800)) / sr;
    const cosW0 = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * 0.85);
    const a0 = 1 + alpha;
    const nb0 = ((1 + cosW0) / 2) / a0;
    const nb1 = (-(1 + cosW0)) / a0;
    const nb2 = ((1 + cosW0) / 2) / a0;
    const na1 = (-2 * cosW0) / a0;
    const na2 = (1 - alpha) / a0;

    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    const src = this.rawNoiseDataBackup;
    for (let i = 0; i < data.length; i++) {
      const x0 = src[i];
      const y0 = nb0 * x0 + nb1 * x1 + nb2 * x2 - na1 * y1 - na2 * y2;
      x2 = x1; x1 = x0;
      y2 = y1; y1 = y0;
      data[i] = Math.max(-0.95, Math.min(0.95, y0 * 0.40));
    }
    (n0 as any).__ariaShaped = true;
  }

  public applyAllParameters() {
    const synth = this.instance;
    if (!synth) return;
    try {
      synth.setQuality?.(this.config.quality);
      synth.setVoices?.(this.config.voices);
      synth.setMasterVol?.(this.config.masterVol);
      synth.setReverbLev?.(this.config.reverbEnabled ? this.config.reverbLev : 0);
      synth.masterTuningC = this.config.masterCoarseTune;
      synth.masterTuningF = Math.round((this.config.masterFineTune / 100) * 8192);
      synth.releaseRatio = this.config.releaseRatio;
      this.applyNoiseFilter(this.config.noiseFilterEnabled);
    } catch {}
    this.updateGain();
  }

  public updateConfig(patch: Partial<TinySynthConfig>) {
    this.config = {
      ...this.config,
      ...patch,
      voices: Math.max(16, Math.min(128, Math.round(patch.voices ?? this.config.voices))),
      masterVol: Math.max(0, Math.min(1, patch.masterVol ?? this.config.masterVol)),
      reverbLev: Math.max(0, Math.min(1, patch.reverbLev ?? this.config.reverbLev)),
      masterCoarseTune: Math.max(-24, Math.min(24, Math.round(patch.masterCoarseTune ?? this.config.masterCoarseTune))),
      masterFineTune: Math.max(-100, Math.min(100, Math.round(patch.masterFineTune ?? this.config.masterFineTune))),
      releaseRatio: Math.max(0.5, Math.min(8.0, Number(patch.releaseRatio ?? this.config.releaseRatio))),
    };
    this.persistConfig();
    this.applyAllParameters();
    this.notifyListeners();
  }

  public resetConfigToDefaults() {
    this.config = {
      ...DEFAULT_TINYSYNTH_CONFIG,
      lastExportMeta: this.config.lastExportMeta,
    };
    this.persistConfig();
    this.applyAllParameters();
    this.notifyListeners();
  }

  public recordExportMeta(meta: TinySynthExportMeta) {
    this.config = { ...this.config, lastExportMeta: meta };
    this.persistConfig();
    this.notifyListeners();
  }

  public setChannelConfig(ch0to15: number, patch: Partial<TinySynthChannelConfig>) {
    const ch = Math.max(0, Math.min(15, ch0to15 | 0));
    const cur = this.channelConfigs[ch];
    if (!cur) return;
    const next: TinySynthChannelConfig = {
      ...cur,
      ...patch,
      channel: ch,
      program: Math.max(0, Math.min(127, Math.round(patch.program ?? cur.program))),
      volume: Math.max(0, Math.min(127, Math.round(patch.volume ?? cur.volume))),
      pan: Math.max(0, Math.min(127, Math.round(patch.pan ?? cur.pan))),
    };
    this.channelConfigs[ch] = next;

    if (this.instance) {
      try {
        if (this.instance.rhythm) {
          this.instance.rhythm[ch] = next.isDrum ? 1 : 0;
        }
        this.instance.setProgram?.(ch, next.program);
        this.instance.setChVol?.(ch, next.mute ? 0 : next.volume);
        this.instance.setPan?.(ch, next.pan);
        if (next.mute) {
          this.instance.allSoundOff?.(ch);
        }
      } catch {}
    }
    this.notifyListeners();
  }

  public resetAllChannels() {
    this.channelConfigs = createDefaultChannelConfigs();
    if (this.instance) {
      try {
        this.instance.reset?.();
      } catch {}
      this.applyAllParameters();
    }
    this.notifyListeners();
  }

  public panic() {
    if (this.instance) {
      for (let ch = 0; ch < 16; ch++) {
        try {
          this.instance.setSustain?.(ch, 0);
          this.instance.allSoundOff?.(ch);
        } catch {}
      }
    }
  }

  public init(ctx: AudioContext, destinationBus?: AudioNode): any {
    this.ctx = ctx;
    if (!this.outputGain) {
      this.outputGain = ctx.createGain();
      this.outputGain.gain.setValueAtTime(this.enabled && !this.playbackMuted ? this.getEffectiveGain() : 0, ctx.currentTime);
    }
    if (destinationBus) {
      try { this.outputGain.disconnect(); } catch {}
      this.outputGain.connect(destinationBus);
    } else {
      try { this.outputGain.disconnect(); } catch {}
      this.outputGain.connect(ctx.destination);
    }

    if (!this.instance && typeof WebAudioTinySynth !== 'undefined') {
      const w = window as any;
      const OrigAC = w.AudioContext;
      const OrigWAC = w.webkitAudioContext;
      const SharedAC = function () { return ctx; } as any;
      w.AudioContext = SharedAC;
      w.webkitAudioContext = SharedAC;
      try {
        // Always wire convolver node at creation time so reverb can be toggled live anytime
        this.instance = new WebAudioTinySynth({ quality: this.config.quality, useReverb: 1, internalcontext: 0 });
      } finally {
        w.AudioContext = OrigAC;
        w.webkitAudioContext = OrigWAC;
      }
    }

    if (this.instance && this.outputGain) {
      this.instance.setAudioContext?.(ctx, this.outputGain);
      this.rawNoiseDataBackup = null;
      this.applyAllParameters();
    }
    return this.instance;
  }

  public bindExisting(instance: any, outputGain: GainNode | null, ctx: AudioContext, destinationBus?: AudioNode) {
    this.ctx = ctx;
    if (instance) {
      if (instance !== this.instance) {
        this.rawNoiseDataBackup = null;
      }
      this.instance = instance;
    }
    if (outputGain) {
      this.outputGain = outputGain;
      if (destinationBus) {
        try { this.outputGain.disconnect(); } catch {}
        this.outputGain.connect(destinationBus);
      }
    }
    this.applyAllParameters();
  }

  public setEnabled(enabled: boolean) {
    if (this.enabled === enabled) {
      this.updateGain();
      return;
    }
    this.enabled = enabled;
    this.updateGain();
    this.notifyListeners();
  }

  public setPlaybackMuted(muted: boolean) {
    this.playbackMuted = muted;
    this.updateGain();
  }

  public isAudible(): boolean {
    return this.enabled && !this.playbackMuted;
  }

  public noteOn(channel16: number, midiNote: number, velocity: number, program?: number) {
    if (!this.enabled || this.playbackMuted || !this.instance) return;
    const ch = Math.max(0, Math.min(15, channel16));
    if (this.channelConfigs[ch]?.mute) return;
    if (program !== undefined) {
      this.instance.send([0xc0 | ch, program & 0x7f]);
    }
    this.instance.send([0x90 | ch, midiNote & 0x7f, velocity & 0x7f]);
  }

  public noteOff(channel16: number, midiNote: number) {
    if (!this.instance) return;
    const ch = Math.max(0, Math.min(15, channel16));
    this.instance.send([0x80 | ch, midiNote & 0x7f, 0]);
  }

  /**
   * Direct audition helper that unlocks TinySynth output gain AND MasterAudioRouter's
   * TINYSYNTH bus, sending directly to the unhooked WebAudioTinySynth dispatcher so
   * patches/drums always produce sound right inside the TinySynth Configuration panel.
   */
  public auditionNote(channel16: number, midiNote: number, velocity = 110, durationMs = 360, programOverride?: number) {
    if (!this.instance || !this.ctx) return;
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    const ch = Math.max(0, Math.min(15, channel16));
    const sendFn = this.rawSend || ((msg: number[]) => this.instance?.send?.(msg));

    if (this.auditionReleaseTimer) {
      clearTimeout(this.auditionReleaseTimer);
      this.auditionReleaseTimer = null;
    }

    // Unlock both AudioEngine's audition gate (MasterAudioRouter bus) and local outputGain
    this.onAuditionGateChange?.(true);
    if (this.outputGain) {
      this.outputGain.gain.setValueAtTime(Math.max(0.25, this.getEffectiveGain()), this.ctx.currentTime);
    }

    try {
      const chCfg = this.channelConfigs[ch];
      if (this.instance.rhythm) {
        this.instance.rhythm[ch] = chCfg?.isDrum ? 1 : 0;
      }
      if (!chCfg?.isDrum) {
        const prog = programOverride !== undefined ? programOverride : chCfg?.program ?? 0;
        this.instance.setProgram?.(ch, prog & 0x7f);
      }
      this.instance.setChVol?.(ch, chCfg?.volume ?? 100);
      this.instance.setPan?.(ch, chCfg?.pan ?? 64);
      sendFn([0x90 | ch, midiNote & 0x7f, velocity & 0x7f]);
    } catch {}

    const safeDurMs = Math.max(80, durationMs);
    setTimeout(() => {
      try {
        sendFn([0x80 | ch, midiNote & 0x7f, 0]);
      } catch {}
    }, safeDurMs);

    // Keep bus warm briefly for release tail, then restore muted gate if still idle
    this.auditionReleaseTimer = setTimeout(() => {
      this.auditionReleaseTimer = null;
      this.onAuditionGateChange?.(false);
      if (this.playbackMuted) {
        this.updateGain();
      }
    }, safeDurMs + 420);
  }

  public getProgramNames(): string[] {
    if (this.instance?.program && Array.isArray(this.instance.program)) {
      return this.instance.program.map((p: any, idx: number) => String(p?.name || `Program ${idx}`));
    }
    return Array.from({ length: 128 }, (_, i) => `Program ${i}`);
  }

  public getDrumNames(): string[] {
    if (this.instance?.drummap && Array.isArray(this.instance.drummap)) {
      return this.instance.drummap.map((d: any, idx: number) => String(d?.name || `Drum ${idx + 35}`));
    }
    return Array.from({ length: 47 }, (_, i) => `Drum ${i + 35}`);
  }

  public getInstance(): any {
    return this.instance;
  }

  public getOutputGain(): GainNode | null {
    return this.outputGain;
  }
}

export const TinySynthBridge = new TinySynthBridgeEngine();
