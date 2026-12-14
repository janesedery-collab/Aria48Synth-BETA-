/**
 * FamiStudioBridge.ts
 * Web Audio NES 2A03 + Expansion Audio synthesizer & live sequencer engine
 * compatible with FamiStudio projects (.fms & .txt).
 * Reference architecture: https://github.com/BleuBleu/FamiStudio
 */

import { Channel } from '../types';
import { MasterAudioRouter } from './MasterAudioRouter';
import {
  FamiStudioChannel,
  FamiStudioChannelType,
  FamiStudioExpansion,
  FamiStudioInstrument,
  FamiStudioProject,
  FamiStudioSong,
  buildExpansionChannels,
  createDefaultFamiStudioProject,
  exportFamiStudioText,
  exportFamiStudioNsf,
  exportFamiStudioVgm,
  exportFamiToneMusicAsm,
  exportFamiToneSfxAsm,
  parseFamiStudioBinary,
  parseFamiStudioText,
  parseFamiTrackerTextToFamiStudio,
  parseFamiTrackerBinaryToFamiStudio,
  parseFamiTrackerInstrumentFile,
  parseMidiToFamiStudioProject,
  parseNsfToFamiStudioProject,
  isFamiStudioTextContent,
  isFamiTrackerTextContent,
} from './famistudioParser';

export const FAMISTUDIO_ENGINE_ID = 'famistudio-nes-engine';

export interface FamiStudioChannelNoteState {
  channelIndex: number;
  type: FamiStudioChannelType;
  label: string;
  midiNote: number;
  active: boolean;
  muted: boolean;
}

export interface FamiStudioStateSnapshot {
  engineEnabled: boolean;
  isLoaded: boolean;
  isPlaying: boolean;
  projectName: string;
  author: string;
  sourceFormat: 'fms' | 'txt' | 'ftm' | 'fti' | 'mid' | 'nsf' | 'nsfe' | 'default';
  pal: boolean;
  bpm: number;
  songIndex: number;
  songCount: number;
  songName: string;
  expansions: FamiStudioExpansion[];
  channelCount: number;
  instrumentCount: number;
  dpcmCount: number;
  currentPattern: number;
  currentRow: number;
  totalRows: number;
  progressRatio: number;
  activeNotes: number[];
}

function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

class FamiStudioBridgeEngine {
  public readonly engineId = FAMISTUDIO_ENGINE_ID;
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private engineEnabled = true;
  private project: FamiStudioProject = createDefaultFamiStudioProject();
  private songIndex = 0;
  private isLoaded = false;
  private isPlaying = false;
  private currentRow = 0;
  private playbackTimer: ReturnType<typeof setInterval> | null = null;
  private activeNotesByCh: number[] = [];
  private noiseBuffer: AudioBuffer | null = null;
  private dutyWaves: PeriodicWave[] = [];
  private triWave: PeriodicWave | null = null;
  private listeners = new Set<(snap: FamiStudioStateSnapshot) => void>();

  private notify() {
    const snap = this.getState();
    this.listeners.forEach((cb) => {
      try { cb(snap); } catch {}
    });
  }

  public subscribe(listener: (snap: FamiStudioStateSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public setHostAudioContext(ctx: AudioContext) {
    if (this.ctx === ctx && this.masterGain) return;
    this.ctx = ctx;
    if (!this.masterGain) {
      this.masterGain = ctx.createGain();
      this.masterGain.gain.setValueAtTime(this.engineEnabled ? 0.65 : 0, ctx.currentTime);
      const bus = MasterAudioRouter.getEngineInput('FAMISTUDIO');
      this.masterGain.connect(bus || ctx.destination);
    }
    this.buildPeriodicWaves(ctx);
    this.buildNoiseBuffer(ctx);
  }

  private buildPeriodicWaves(ctx: AudioContext) {
    this.dutyWaves = [];
    const duties = [0.125, 0.25, 0.5, 0.75];
    const harmonics = 32;
    for (const d of duties) {
      const real = new Float32Array(harmonics + 1);
      const imag = new Float32Array(harmonics + 1);
      for (let n = 1; n <= harmonics; n++) {
        imag[n] = (2 / (n * Math.PI)) * (1 - Math.cos(2 * Math.PI * n * d));
        real[n] = (2 / (n * Math.PI)) * Math.sin(2 * Math.PI * n * d);
      }
      this.dutyWaves.push(ctx.createPeriodicWave(real, imag));
    }

    // NES 4-bit stepped triangle wave approximation
    const triReal = new Float32Array(harmonics + 1);
    const triImag = new Float32Array(harmonics + 1);
    for (let n = 1; n <= harmonics; n += 2) {
      triImag[n] = (8 / (Math.PI * Math.PI * n * n)) * (((n - 1) / 2) % 2 === 0 ? 1 : -1);
    }
    this.triWave = ctx.createPeriodicWave(triReal, triImag);
  }

  private buildNoiseBuffer(ctx: AudioContext) {
    const len = ctx.sampleRate;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    // 15-bit NES LFSR white noise
    let lfsr = 1;
    for (let i = 0; i < len; i++) {
      if (i % 2 === 0) {
        const bit = ((lfsr >> 0) ^ (lfsr >> 1)) & 1;
        lfsr = (lfsr >> 1) | (bit << 14);
      }
      data[i] = (lfsr & 1) ? 0.45 : -0.45;
    }
    this.noiseBuffer = buf;
  }

  public setEngineEnabled(enabled: boolean) {
    if (this.engineEnabled === enabled) return;
    this.engineEnabled = enabled;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setValueAtTime(enabled ? 0.65 : 0, this.ctx.currentTime);
    }
    MasterAudioRouter.setEngineEnabled('FAMISTUDIO', enabled);
    if (!enabled) this.pause();
    this.notify();
  }

  public isEngineEnabled(): boolean {
    return this.engineEnabled;
  }

  public getProject(): FamiStudioProject {
    return this.project;
  }

  public getActiveSong(): FamiStudioSong {
    return this.project.songs[this.songIndex] || this.project.songs[0];
  }

  public getTotalRows(): number {
    const song = this.getActiveSong();
    if (!song) return 32;
    return Math.max(1, song.length * song.patternLength);
  }

  public getState(): FamiStudioStateSnapshot {
    const song = this.getActiveSong();
    const totalRows = this.getTotalRows();
    const patLen = Math.max(1, song?.patternLength || 32);
    return {
      engineEnabled: this.engineEnabled,
      isLoaded: this.isLoaded,
      isPlaying: this.isPlaying,
      projectName: this.project.name,
      author: this.project.author,
      sourceFormat: this.project.sourceFormat,
      pal: this.project.pal,
      bpm: song?.bpm || 140,
      songIndex: this.songIndex,
      songCount: this.project.songs.length,
      songName: song?.name || 'Untitled',
      expansions: [...this.project.expansions],
      channelCount: song?.channels.length || 0,
      instrumentCount: this.project.instruments.length,
      dpcmCount: this.project.dpcmSamples.length,
      currentPattern: Math.floor(this.currentRow / patLen),
      currentRow: this.currentRow % patLen,
      totalRows,
      progressRatio: totalRows > 0 ? Math.max(0, Math.min(1, this.currentRow / totalRows)) : 0,
      activeNotes: [...this.activeNotesByCh],
    };
  }

  public loadProject(project: FamiStudioProject) {
    this.stop();
    this.project = project;
    this.songIndex = 0;
    this.isLoaded = true;
    this.currentRow = 0;
    this.activeNotesByCh = new Array(this.getActiveSong()?.channels.length || 5).fill(-1);
    this.notify();
  }

  public async loadFromBuffer(buffer: ArrayBuffer, fileName: string): Promise<FamiStudioProject> {
    const lower = fileName.toLowerCase();
    let project: FamiStudioProject;
    if (lower.endsWith('.fti')) {
      const inst = parseFamiTrackerInstrumentFile(buffer, fileName);
      this.project.instruments = [...this.project.instruments, inst];
      this.project.sourceFormat = 'fti';
      this.notify();
      return this.project;
    } else if (lower.endsWith('.ftm')) {
      project = parseFamiTrackerBinaryToFamiStudio(buffer, fileName);
    } else if (lower.endsWith('.mid') || lower.endsWith('.midi')) {
      project = parseMidiToFamiStudioProject(buffer, fileName);
    } else if (lower.endsWith('.nsf') || lower.endsWith('.nsfe')) {
      project = parseNsfToFamiStudioProject(buffer, fileName);
    } else if (lower.endsWith('.txt')) {
      const text = new TextDecoder('utf-8', { fatal: false }).decode(buffer);
      if (isFamiStudioTextContent(text)) {
        project = parseFamiStudioText(text, fileName);
      } else if (isFamiTrackerTextContent(text)) {
        project = parseFamiTrackerTextToFamiStudio(text, fileName);
      } else {
        project = await parseFamiStudioBinary(buffer, fileName);
      }
    } else {
      project = await parseFamiStudioBinary(buffer, fileName);
    }
    this.loadProject(project);
    return project;
  }

  public exportProjectText(): string {
    return exportFamiStudioText(this.project);
  }

  public exportNsf(): Uint8Array {
    return exportFamiStudioNsf(this.project);
  }

  public exportVgm(): Uint8Array {
    return exportFamiStudioVgm(this.project, this.songIndex);
  }

  public exportFamiToneMusic(): string {
    return exportFamiToneMusicAsm(this.project, this.songIndex);
  }

  public exportFamiToneSfx(): string {
    return exportFamiToneSfxAsm(this.project);
  }

  public setSongIndex(idx: number) {
    if (idx < 0 || idx >= this.project.songs.length) return;
    const wasPlaying = this.isPlaying;
    this.stop();
    this.songIndex = idx;
    this.currentRow = 0;
    this.activeNotesByCh = new Array(this.getActiveSong()?.channels.length || 5).fill(-1);
    this.notify();
    if (wasPlaying) this.play();
  }

  public setPal(pal: boolean) {
    this.project.pal = pal;
    if (this.isPlaying) {
      this.restartScheduler();
    }
    this.notify();
  }

  public setBpm(bpm: number) {
    const song = this.getActiveSong();
    if (!song) return;
    song.bpm = Math.max(40, Math.min(300, Math.round(bpm)));
    if (this.isPlaying) {
      this.restartScheduler();
    }
    this.notify();
  }

  public toggleExpansion(exp: FamiStudioExpansion) {
    const has = this.project.expansions.includes(exp);
    this.project.expansions = has
      ? this.project.expansions.filter((e) => e !== exp)
      : [...this.project.expansions, exp];
    const song = this.getActiveSong();
    if (song) {
      const desired = buildExpansionChannels(this.project.expansions, this.project.numN163Channels);
      // Keep existing channels that remain desired, add missing ones
      const kept = song.channels.filter((c) => desired.includes(c.type));
      for (const type of desired) {
        if (!kept.some((c) => c.type === type)) {
          kept.push({
            type,
            label: type,
            expansion: exp,
            patterns: {},
            order: [],
            mute: false,
            solo: false,
            volume: 100,
          });
        }
      }
      song.channels = kept;
      this.activeNotesByCh = new Array(song.channels.length).fill(-1);
    }
    this.notify();
  }

  public setChannelMute(chIdx: number, mute: boolean) {
    const ch = this.getActiveSong()?.channels[chIdx];
    if (!ch) return;
    ch.mute = mute;
    if (mute) this.activeNotesByCh[chIdx] = -1;
    this.notify();
  }

  public setChannelSolo(chIdx: number, solo: boolean) {
    const ch = this.getActiveSong()?.channels[chIdx];
    if (!ch) return;
    ch.solo = solo;
    this.notify();
  }

  public setChannelVolume(chIdx: number, volume: number) {
    const ch = this.getActiveSong()?.channels[chIdx];
    if (!ch) return;
    ch.volume = Math.max(0, Math.min(100, Math.round(volume)));
    this.notify();
  }

  public updateInstrument(instIdx: number, patch: Partial<FamiStudioInstrument>) {
    const inst = this.project.instruments[instIdx];
    if (!inst) return;
    this.project.instruments[instIdx] = { ...inst, ...patch };
    this.notify();
  }

  public syncChannelStates(channels: Channel[]) {
    const song = this.getActiveSong();
    if (!song) return;
    const anySolo = channels.some((c) => c.enabled && c.solo);
    for (let i = 0; i < song.channels.length && i < channels.length; i++) {
      const c = channels[i];
      song.channels[i].mute = !c.enabled || c.mute || (anySolo && !c.solo);
      song.channels[i].solo = c.solo;
    }
  }

  public getChannelNoteStates(): FamiStudioChannelNoteState[] {
    const song = this.getActiveSong();
    if (!song) return [];
    const anySolo = song.channels.some((c) => c.solo);
    return song.channels.map((ch, idx) => {
      const muted = ch.mute || (anySolo && !ch.solo);
      const midi = this.activeNotesByCh[idx] ?? -1;
      return {
        channelIndex: idx,
        type: ch.type,
        label: ch.label,
        midiNote: midi,
        active: !muted && midi >= 0,
        muted,
      };
    });
  }

  public auditionNote(channelIndex: number, midiNote: number, durationSec = 0.28, instIndex = 0) {
    if (!this.ctx || !this.masterGain) return;
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    const ch = this.getActiveSong()?.channels[channelIndex];
    const chType: FamiStudioChannelType = ch?.type || 'Square1';
    const inst = this.project.instruments[instIndex];
    this.triggerVoice(chType, midiNote, 14, durationSec, (ch?.volume ?? 100) / 100, inst);
  }

  public auditionDpcmSample(sampleIndex = 0) {
    if (!this.ctx || !this.masterGain) return;
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    const sample = this.project.dpcmSamples[sampleIndex];
    const isSnare = (sample?.name || '').toLowerCase().includes('snare');
    this.triggerVoice('DPCM', isSnare ? 38 : 36, 15, 0.22, 0.9);
  }

  private triggerVoice(
    type: FamiStudioChannelType,
    midiNote: number,
    vol15: number,
    durSec: number,
    chVolNorm = 1,
    inst?: FamiStudioInstrument
  ) {
    const ctx = this.ctx;
    const out = this.masterGain;
    if (!ctx || !out || !this.engineEnabled) return;
    const now = ctx.currentTime;
    const amp = Math.max(0.001, (vol15 / 15) * chVolNorm * 0.22);
    const freq = midiToHz(midiNote);
    const safeDur = Math.max(0.05, Math.min(2.0, durSec));

    if (type === 'Noise') {
      if (!this.noiseBuffer) this.buildNoiseBuffer(ctx);
      if (!this.noiseBuffer) return;
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      src.loop = true;
      src.playbackRate.setValueAtTime(Math.max(0.1, Math.min(4, freq / 440)), now);
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(amp * 0.85, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + Math.min(safeDur, 0.16));
      src.connect(gain);
      gain.connect(out);
      src.start(now);
      src.stop(now + Math.min(safeDur, 0.18));
      return;
    }

    if (type === 'DPCM') {
      // Punchy 7-bit NES DPCM kick/snare synthesizer
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = midiNote >= 38 ? 'triangle' : 'sine';
      const startF = midiNote >= 38 ? 220 : 155;
      osc.frequency.setValueAtTime(startF, now);
      osc.frequency.exponentialRampToValueAtTime(42, now + 0.12);
      gain.gain.setValueAtTime(amp * 1.4, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.16);
      osc.connect(gain);
      gain.connect(out);
      osc.start(now);
      osc.stop(now + 0.18);
      return;
    }

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const dutyIdx = Math.max(0, Math.min(3, inst?.dutyCycle ?? 1));

    if (type === 'Triangle' && this.triWave) {
      osc.setPeriodicWave(this.triWave);
    } else if (type === 'VRC6Saw') {
      osc.type = 'sawtooth';
    } else if (type === 'FDSWave' || type.startsWith('N163')) {
      osc.type = 'triangle';
    } else if (type.startsWith('VRC7') || type.startsWith('EPSMFM')) {
      // Simple 2-op FM timbre
      osc.type = 'sine';
      const mod = ctx.createOscillator();
      const modGain = ctx.createGain();
      mod.frequency.setValueAtTime(freq * 2, now);
      modGain.gain.setValueAtTime(freq * 1.1, now);
      modGain.gain.exponentialRampToValueAtTime(freq * 0.08, now + safeDur);
      mod.connect(modGain);
      modGain.connect(osc.frequency);
      mod.start(now);
      mod.stop(now + safeDur + 0.03);
    } else if (this.dutyWaves[dutyIdx]) {
      osc.setPeriodicWave(this.dutyWaves[dutyIdx]);
    } else {
      osc.type = 'square';
    }

    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(amp, now + 0.005);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0001, amp * 0.55), now + Math.min(0.08, safeDur * 0.4));
    gain.gain.exponentialRampToValueAtTime(0.0001, now + safeDur);

    osc.connect(gain);
    gain.connect(out);
    osc.start(now);
    osc.stop(now + safeDur + 0.03);
  }

  private stepSequencer() {
    const song = this.getActiveSong();
    if (!song || !this.isPlaying) return;
    const patLen = Math.max(1, song.patternLength || 32);
    const totalRows = this.getTotalRows();
    const rowIdx = this.currentRow % totalRows;
    const barIdx = Math.floor(rowIdx / patLen);
    const inPatRow = rowIdx % patLen;
    const anySolo = song.channels.some((c) => c.solo);
    const rowSec = 60 / Math.max(40, song.bpm) / Math.max(1, song.beatLength || 4);

    song.channels.forEach((ch: FamiStudioChannel, chIdx: number) => {
      const muted = ch.mute || (anySolo && !ch.solo);
      const ord = ch.order.find((o) => o.time === barIdx);
      const pat = ord ? ch.patterns[ord.pattern] : undefined;
      if (!pat) return;
      const ev = pat.notes.find((n) => n.time === inPatRow);
      if (!ev) return;

      if (ev.midiNote < 0) {
        this.activeNotesByCh[chIdx] = -1;
        return;
      }
      this.activeNotesByCh[chIdx] = ev.midiNote;
      if (!muted) {
        const inst = ev.instrument
          ? this.project.instruments.find((i) => i.name === ev.instrument)
          : undefined;
        const durSec = Math.max(0.07, ev.duration * rowSec * 0.92);
        this.triggerVoice(ch.type, ev.midiNote, ev.volume, durSec, ch.volume / 100, inst);
      }
    });

    this.currentRow++;
    if (this.currentRow >= totalRows) {
      this.currentRow = Math.max(0, song.loopPoint * patLen);
    }
    this.notify();
  }

  private restartScheduler() {
    if (this.playbackTimer) {
      clearInterval(this.playbackTimer);
      this.playbackTimer = null;
    }
    const song = this.getActiveSong();
    const bpm = Math.max(40, song?.bpm || 140);
    const beatLen = Math.max(1, song?.beatLength || 4);
    const palScale = this.project.pal ? 60 / 50 : 1;
    const rowMs = Math.max(35, Math.round((60000 / bpm / beatLen) * palScale));
    this.playbackTimer = setInterval(() => this.stepSequencer(), rowMs);
  }

  public play(ctx?: AudioContext) {
    if (ctx) this.setHostAudioContext(ctx);
    if (this.ctx?.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    if (!this.isLoaded) this.isLoaded = true;
    this.isPlaying = true;
    this.stepSequencer();
    this.restartScheduler();
    this.notify();
  }

  public pause() {
    this.isPlaying = false;
    if (this.playbackTimer) {
      clearInterval(this.playbackTimer);
      this.playbackTimer = null;
    }
    this.notify();
  }

  public stop() {
    this.pause();
    this.currentRow = 0;
    this.activeNotesByCh = new Array(this.getActiveSong()?.channels.length || 5).fill(-1);
    this.notify();
  }

  public seekRatio(ratio0to1: number) {
    const total = this.getTotalRows();
    this.currentRow = Math.max(0, Math.min(total - 1, Math.floor(ratio0to1 * total)));
    this.notify();
  }
}

export const FamiStudioBridge = new FamiStudioBridgeEngine();
