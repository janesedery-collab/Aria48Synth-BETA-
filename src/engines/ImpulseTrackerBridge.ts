import { Channel, SoundFontInterpolationMode } from '../types';
import {
  buildSerializableItPayload,
  ParsedItModule,
  parseImpulseTrackerModule,
} from './impulseTrackerParser';
import { MasterAudioRouter } from './MasterAudioRouter';

export interface ImpulseTrackerState {
  isReady: boolean;
  engineEnabled: boolean;
  isLoaded: boolean;
  isPlaying: boolean;
  songTitle: string;
  orderIdx: number;
  rowIdx: number;
  patIdx: number;
  tempo: number;
  speed: number;
  elapsedSeconds: number;
  totalSeconds: number;
  ratio: number;
  channelsCount: number;
  hasFilter: boolean;
  isLinearSlides: boolean;
  isStereo: boolean;
  songMessage: string;
  activeNotes: Array<{ midiNote: number; freq: number; vel: number } | null>;
  error: string | null;
}

class ImpulseTrackerBridgeSingleton {
  private ctx: AudioContext | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private workletLoading: Promise<boolean> | null = null;
  private engineEnabled = true;
  private parsedMod: ParsedItModule | null = null;
  private interpolationMode: SoundFontInterpolationMode = 'linear';
  private channelMuted = new Uint8Array(64);
  private channelScopeBuffers: Float32Array[] = Array.from({ length: 16 }, () => new Float32Array(2048));
  private channelScopePeaks = new Float32Array(16);
  private patternLoopEnabled = false;
  private patternLoopUiIdx = 0;
  private currentTempoScale = 1.0;
  private lastWorkletStateWallMs = 0;
  private listeners = new Set<(st: ImpulseTrackerState) => void>();

  private state: ImpulseTrackerState = {
    isReady: false,
    engineEnabled: true,
    isLoaded: false,
    isPlaying: false,
    songTitle: '',
    orderIdx: 0,
    rowIdx: 0,
    patIdx: 0,
    tempo: 125,
    speed: 6,
    elapsedSeconds: 0,
    totalSeconds: 0,
    ratio: 0,
    channelsCount: 0,
    hasFilter: false,
    isLinearSlides: true,
    isStereo: true,
    songMessage: '',
    activeNotes: new Array(16).fill(null),
    error: null,
  };

  public subscribe(cb: (st: ImpulseTrackerState) => void): () => void {
    this.listeners.add(cb);
    cb({ ...this.state });
    return () => {
      this.listeners.delete(cb);
    };
  }

  private emit() {
    const snap = { ...this.state };
    this.listeners.forEach((cb) => cb(snap));
  }

  public getState(): ImpulseTrackerState {
    return { ...this.state };
  }

  public getParsedModule(): ParsedItModule | null {
    return this.parsedMod;
  }

  public setEngineEnabled(enabled: boolean) {
    this.engineEnabled = enabled;
    this.state.engineEnabled = enabled;
    if (!enabled) {
      this.clearScopeBuffers();
      if (this.state.isPlaying) {
        this.pause();
      }
    }
    this.emit();
  }

  private clearScopeBuffers() {
    for (let c = 0; c < 16; c++) {
      this.channelScopeBuffers[c].fill(0);
    }
    this.channelScopePeaks.fill(0);
  }

  public async ensureAudioNode(audioCtx?: AudioContext): Promise<boolean> {
    const router = MasterAudioRouter;
    const ctx = audioCtx || router.getAudioContext();
    if (!ctx) return false;

    if (this.workletNode && this.ctx === ctx) {
      return true;
    }

    if (this.workletLoading) {
      return this.workletLoading;
    }

    this.workletLoading = (async () => {
      try {
        this.ctx = ctx;
        if (!ctx.audioWorklet) {
          throw new Error('AudioWorklet not supported in this browser context');
        }
        await ctx.audioWorklet.addModule('/impulsetracker/it-worklet.js');

        const node = new AudioWorkletNode(ctx, 'aria48-it-mixer', {
          numberOfInputs: 0,
          numberOfOutputs: 1,
          outputChannelCount: [2],
        });

        node.port.onmessage = (e) => {
          const msg = e.data;
          if (!msg || msg.type !== 'state') return;
          if (msg.scopeData && typeof msg.scopeWidth === 'number' && msg.scopeWidth > 0) {
            const sw = msg.scopeWidth;
            const src = msg.scopeData as Float32Array;
            for (let c = 0; c < 16; c++) {
              const dst = this.channelScopeBuffers[c];
              if (dst.length !== sw) {
                this.channelScopeBuffers[c] = new Float32Array(sw);
              }
              const targetBuf = this.channelScopeBuffers[c];
              const off = c * sw;
              let pk = 0;
              if (off + sw <= src.length) {
                for (let k = 0; k < sw; k++) {
                  const v = src[off + k] || 0;
                  targetBuf[k] = v;
                  const av = Math.abs(v);
                  if (av > pk) pk = av;
                }
              }
              this.channelScopePeaks[c] = pk;
            }
          }
          this.lastWorkletStateWallMs = performance.now();
          this.state = {
            ...this.state,
            isPlaying: Boolean(msg.isPlaying),
            orderIdx: msg.orderIdx ?? 0,
            rowIdx: msg.rowIdx ?? 0,
            patIdx: msg.patIdx ?? 0,
            tempo: msg.tempo ?? this.state.tempo,
            speed: msg.speed ?? this.state.speed,
            elapsedSeconds: msg.elapsedSeconds ?? 0,
            totalSeconds: msg.totalSeconds ?? this.state.totalSeconds,
            ratio: msg.ratio ?? 0,
            activeNotes: Array.isArray(msg.activeNotes) ? msg.activeNotes : this.state.activeNotes,
          };
          this.emit();
        };

        const busInput = router.getEngineInput('IMPULSE');
        if (busInput) {
          node.connect(busInput);
        } else {
          node.connect(ctx.destination);
        }

        this.workletNode = node;
        this.state.isReady = true;
        this.state.error = null;

        node.port.postMessage({ type: 'setInterpolation', mode: this.interpolationMode });
        if (this.parsedMod) {
          node.port.postMessage({
            type: 'load',
            payload: buildSerializableItPayload(this.parsedMod),
          });
          this.pushPatternLoopToWorklet();
        }
        this.emit();
        return true;
      } catch (err: any) {
        console.warn('[ImpulseTrackerBridge] Worklet load failed:', err);
        this.state.error = err?.message || 'Could not start Impulse Tracker AudioWorklet';
        this.emit();
        return false;
      } finally {
        this.workletLoading = null;
      }
    })();

    return this.workletLoading;
  }

  public async loadItBuffer(buffer: ArrayBuffer, fileName?: string): Promise<ParsedItModule> {
    const mod = parseImpulseTrackerModule(buffer);
    this.parsedMod = mod;
    const hasFilter = mod.instruments.some((ins) => (ins.ifc & 0x80) !== 0 || ins.pitchEnv?.isFilter);

    this.state = {
      ...this.state,
      isLoaded: true,
      isPlaying: false,
      songTitle: mod.title || fileName || 'Impulse Tracker',
      orderIdx: 0,
      rowIdx: 0,
      patIdx: mod.orders[0] || 0,
      tempo: mod.initialTempo,
      speed: mod.initialSpeed,
      elapsedSeconds: 0,
      totalSeconds: mod.durationSeconds,
      ratio: 0,
      channelsCount: mod.usedChannels,
      hasFilter,
      isLinearSlides: (mod.flags & 0x08) !== 0,
      isStereo: (mod.flags & 0x01) !== 0,
      songMessage: mod.songMessage || '',
      activeNotes: new Array(16).fill(null),
      error: null,
    };

    const ok = await this.ensureAudioNode();
    if (ok && this.workletNode) {
      this.workletNode.port.postMessage({
        type: 'load',
        payload: buildSerializableItPayload(mod),
      });
      this.patternLoopUiIdx = 0;
      this.pushPatternLoopToWorklet();
    }
    this.emit();
    return mod;
  }

  public async playItBuffer(
    buffer: ArrayBuffer,
    fileName?: string,
    opts?: { tempoScale?: number; startOffsetSeconds?: number }
  ): Promise<boolean> {
    if (!this.engineEnabled) return false;
    await this.loadItBuffer(buffer, fileName);
    const ok = await this.ensureAudioNode();
    if (!ok || !this.workletNode) return false;
    if (this.ctx && this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
    if (opts?.tempoScale) {
      this.setTempoScale(opts.tempoScale);
    }
    if (opts?.startOffsetSeconds && this.state.totalSeconds > 0) {
      this.seekToRatio(opts.startOffsetSeconds / this.state.totalSeconds);
    }
    this.workletNode.port.postMessage({ type: 'play' });
    this.lastWorkletStateWallMs = performance.now();
    this.state.isPlaying = true;
    this.emit();
    return true;
  }

  public async resume(): Promise<void> {
    if (!this.engineEnabled || !this.state.isLoaded) return;
    await this.ensureAudioNode();
    if (this.ctx && this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
    this.workletNode?.port.postMessage({ type: 'play' });
    this.lastWorkletStateWallMs = performance.now();
    this.state.isPlaying = true;
    this.emit();
  }

  public pause(): void {
    this.workletNode?.port.postMessage({ type: 'pause' });
    this.state.isPlaying = false;
    this.lastWorkletStateWallMs = performance.now();
    this.state.activeNotes = new Array(16).fill(null);
    this.clearScopeBuffers();
    this.emit();
  }

  public stop(): void {
    this.workletNode?.port.postMessage({ type: 'stop' });
    this.state.isPlaying = false;
    this.lastWorkletStateWallMs = 0;
    this.state.elapsedSeconds = 0;
    this.state.ratio = 0;
    this.state.orderIdx = 0;
    this.state.rowIdx = 0;
    this.state.activeNotes = new Array(16).fill(null);
    this.clearScopeBuffers();
    this.emit();
  }

  public clearLoadedSong(): void {
    this.stop();
    this.parsedMod = null;
    this.clearScopeBuffers();
    this.state = {
      ...this.state,
      isLoaded: false,
      songTitle: '',
      totalSeconds: 0,
      channelsCount: 0,
      songMessage: '',
    };
    this.emit();
  }

  public seekToRatio(ratio: number): void {
    const clamped = Math.max(0, Math.min(0.999, ratio));
    this.workletNode?.port.postMessage({ type: 'seek', ratio: clamped });
    this.state.ratio = clamped;
    this.state.elapsedSeconds = clamped * this.state.totalSeconds;
    this.lastWorkletStateWallMs = performance.now();
    this.emit();
  }

  private resolveOrderSliceForUiPattern(uiPatternIdx: number): { orderIdx: number; rowStart: number; rowEnd: number } {
    if (!this.parsedMod) {
      return { orderIdx: Math.max(0, uiPatternIdx), rowStart: 0, rowEnd: 64 };
    }
    const mod = this.parsedMod;
    let uiPage = 0;
    let firstValidOrd = 0;
    let foundFirst = false;

    for (let o = 0; o < mod.orders.length; o++) {
      const patId = mod.orders[o];
      if (patId === 255) break;
      if (patId >= mod.patterns.length) continue;
      if (!foundFirst) {
        firstValidOrd = o;
        foundFirst = true;
      }
      const pat = mod.patterns[patId];
      const rows = pat?.rows || 64;
      for (let baseRow = 0; baseRow < rows; baseRow += 64) {
        if (uiPage === uiPatternIdx) {
          return {
            orderIdx: o,
            rowStart: baseRow,
            rowEnd: Math.min(rows, baseRow + 64),
          };
        }
        uiPage++;
        if (uiPage >= 64) break;
      }
      if (uiPage >= 64) break;
    }

    return { orderIdx: firstValidOrd, rowStart: 0, rowEnd: 64 };
  }

  public getUiPatternAndRow(orderIdx: number, rowIdx: number): { patIdx: number; rowIdx: number } {
    if (!this.parsedMod) {
      return { patIdx: Math.max(0, orderIdx), rowIdx: Math.max(0, rowIdx % 64) };
    }
    const mod = this.parsedMod;
    let uiPage = 0;
    for (let o = 0; o < mod.orders.length; o++) {
      const patId = mod.orders[o];
      if (patId === 255) break;
      if (patId >= mod.patterns.length) continue;
      const pat = mod.patterns[patId];
      const rows = pat?.rows || 64;
      for (let baseRow = 0; baseRow < rows; baseRow += 64) {
        const endRow = Math.min(rows, baseRow + 64);
        if (o === orderIdx && rowIdx >= baseRow && rowIdx < endRow) {
          return { patIdx: uiPage, rowIdx: rowIdx - baseRow };
        }
        uiPage++;
        if (uiPage >= 64) break;
      }
      if (uiPage >= 64) break;
    }
    return { patIdx: 0, rowIdx: Math.max(0, rowIdx % 64) };
  }

  private pushPatternLoopToWorklet(): void {
    if (!this.workletNode) return;
    const slice = this.resolveOrderSliceForUiPattern(this.patternLoopUiIdx);
    this.workletNode.port.postMessage({
      type: 'setPatternLoop',
      enabled: this.patternLoopEnabled,
      orderIdx: slice.orderIdx,
      rowStart: slice.rowStart,
      rowEnd: slice.rowEnd,
    });
  }

  public setPatternLoop(enabled: boolean, uiPatternIdx?: number): void {
    this.patternLoopEnabled = Boolean(enabled);
    if (typeof uiPatternIdx === 'number' && Number.isFinite(uiPatternIdx)) {
      this.patternLoopUiIdx = Math.max(0, Math.floor(uiPatternIdx));
    }
    this.pushPatternLoopToWorklet();
  }

  public setTempoScale(scale: number): void {
    this.currentTempoScale = Math.max(0.25, Math.min(3.0, Number(scale) || 1.0));
    this.workletNode?.port.postMessage({ type: 'setTempoScale', scale });
  }

  public setInterpolationMode(mode: SoundFontInterpolationMode): void {
    this.interpolationMode = mode;
    this.workletNode?.port.postMessage({ type: 'setInterpolation', mode });
  }

  public isChannelMuted(ch0: number): boolean {
    if (ch0 < 0 || ch0 >= 64) return false;
    return this.channelMuted[ch0] === 1;
  }

  public syncChannelStates(channels: Channel[]): void {
    const anySolo = channels.some((c) => c.enabled && c.solo);
    for (let i = 0; i < 64; i++) {
      const c = channels[i];
      if (!c) {
        this.channelMuted[i] = 0;
      } else {
        const effMute = !c.enabled || c.mute || (anySolo && !c.solo);
        this.channelMuted[i] = effMute ? 1 : 0;
      }
    }
    if (!this.workletNode) return;
    this.workletNode.port.postMessage({
      type: 'setChannelStates',
      channels: channels.map((c) => ({
        enabled: c.enabled,
        mute: c.mute,
        solo: c.solo,
        volume: c.volume,
        pan: c.pan,
      })),
    });
  }

  public noteOn(ch0: number, midiNote: number, velocity = 100, instIdx = 1): void {
    if (!this.engineEnabled) return;
    void this.ensureAudioNode().then((ok) => {
      if (!ok || !this.workletNode) return;
      this.workletNode.port.postMessage({
        type: 'noteOn',
        channel: ch0,
        midiNote,
        velocity,
        inst: instIdx,
      });
    });
  }

  public noteOff(ch0: number): void {
    this.workletNode?.port.postMessage({
      type: 'noteOff',
      channel: ch0,
    });
  }

  public sendEffect(ch0: number, fx: string): void {
    this.workletNode?.port.postMessage({
      type: 'sendEffect',
      channel: ch0,
      fx,
    });
  }

  public getPlaybackProgress(): {
    isPlaying: boolean;
    elapsedSeconds: number;
    totalSeconds: number;
    ratio: number;
    orderIdx: number;
    rowIdx: number;
    tempo: number;
  } {
    let elapsed = this.state.elapsedSeconds;
    const baseTotal = this.state.totalSeconds;
    if (this.state.isPlaying && this.lastWorkletStateWallMs > 0) {
      const dt = Math.max(0, Math.min(0.16, (performance.now() - this.lastWorkletStateWallMs) / 1000));
      elapsed = Math.max(0, elapsed + dt * this.currentTempoScale);
    }
    const effectiveTotal = Math.max(baseTotal, elapsed);
    const ratio = effectiveTotal > 0 ? Math.max(0, Math.min(1, elapsed / effectiveTotal)) : this.state.ratio;
    return {
      isPlaying: this.state.isPlaying,
      elapsedSeconds: elapsed,
      totalSeconds: effectiveTotal,
      ratio,
      orderIdx: this.state.orderIdx,
      rowIdx: this.state.rowIdx,
      tempo: this.state.tempo,
    };
  }

  public getChannelNoteStates(): Array<{ midiNote: number; freq: number; vel: number } | null> {
    return this.state.activeNotes;
  }

  public getChannelScopeSamples(
    channelIndex: number,
    target: Float32Array
  ): { hasData: boolean; peak: number; sumSq: number } {
    target.fill(0);
    if (!this.engineEnabled || channelIndex < 0 || channelIndex >= 16 || this.isChannelMuted(channelIndex)) {
      return { hasData: false, peak: 0, sumSq: 0 };
    }
    const src = this.channelScopeBuffers[channelIndex];
    const peakHint = this.channelScopePeaks[channelIndex] || 0;
    if (!src || src.length === 0 || peakHint <= 0.0005) {
      return { hasData: false, peak: 0, sumSq: 0 };
    }

    const srcLen = src.length;
    const dstLen = target.length;
    let peak = 0;
    let sumSq = 0;
    const ratio = srcLen / Math.max(1, dstLen);

    for (let i = 0; i < dstLen; i++) {
      const fPos = i * ratio;
      const idx0 = Math.min(srcLen - 1, Math.floor(fPos));
      const idx1 = Math.min(srcLen - 1, idx0 + 1);
      const frac = fPos - idx0;
      const sample = src[idx0] + (src[idx1] - src[idx0]) * frac;
      target[i] = sample;
      const av = Math.abs(sample);
      if (av > peak) peak = av;
      sumSq += av * av;
    }

    return { hasData: peak > 0.0005, peak, sumSq };
  }
}

export const ImpulseTrackerBridge = new ImpulseTrackerBridgeSingleton();
