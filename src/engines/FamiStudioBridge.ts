/**
 * FamiStudioBridge.ts
 * Web Audio NES 2A03 + Expansion Audio synthesizer & live sequencer engine
 * compatible with FamiStudio projects (.fms & .txt).
 * Reference architecture: https://github.com/BleuBleu/FamiStudio
 */

import { Channel } from '../types';
import { MasterAudioRouter } from './MasterAudioRouter';
import { NsfPlayer, NsfDpcmSlotInfo, parseNsfHeader } from './nsfPlayer';
import {
  DpcmNoteMapping,
  FamiStudioChannel,
  FamiStudioChannelType,
  FamiStudioExpansion,
  FamiStudioInstrument,
  FamiStudioProject,
  FamiStudioSong,
  buildExpansionChannels,
  convertSongNoiseToDpcm,
  createDefaultFamiStudioProject,
  exportFamiStudioText,
  exportFamiStudioNsf,
  exportFamiStudioVgm,
  exportFamiToneMusicAsm,
  exportFamiToneSfxAsm,
  midiToFamiStudioNote,
  parseFamiStudioBinary,
  parseFamiStudioText,
  parseFamiTrackerTextToFamiStudio,
  parseFamiTrackerBinaryToFamiStudio,
  parseFamiTrackerInstrumentFile,
  parseMidiToFamiStudioProject,
  parseNsfToFamiStudioProject,
  populateFamiStudioNsfSong,
  isFamiStudioTextContent,
  isFamiTrackerTextContent,
} from './famistudioParser';

export const FAMISTUDIO_ENGINE_ID = 'famistudio-nes-engine';

export const DMC_RATES_NTSC = [
  4182, 4710, 5264, 5593, 6258, 7046, 7919, 8363,
  9420, 11186, 12604, 13983, 16885, 21307, 24858, 33144,
] as const;

export const DMC_RATES_PAL = [
  4177, 4697, 5261, 5579, 6024, 7045, 7917, 8397,
  9447, 11234, 12596, 14090, 17319, 21315, 25191, 33252,
] as const;

export interface FamiStudioChannelNoteState {
  channelIndex: number;
  type: FamiStudioChannelType;
  label: string;
  midiNote: number;
  active: boolean;
  muted: boolean;
}

export interface SongNoiseDpcmNoteInfo {
  midiNote: number;
  label: string;
  noiseCount: number;
  dpcmCount: number;
  mapping: DpcmNoteMapping | null;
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
  nsfActive: boolean;
  nsfDpcmSlots: NsfDpcmSlotInfo[];
  nsfNoiseToDpcm: boolean;
  nsfMuteRawNoise: boolean;
  dpcmNoteMap: Record<number, DpcmNoteMapping>;
}

function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

const DPCM_COOKIE_PREFIX = 'aria48_dpcm_';
const DPCM_COOKIE_COUNT_KEY = 'aria48_dpcm_count';
const DPCM_LS_FALLBACK_KEY = 'aria48_dpcm_library_v1';
const DPCM_NOTE_MAP_LS_KEY = 'aria48_dpcm_note_map_v1';
const DPCM_COOKIE_CHUNK_SIZE = 2800;

interface StoredDpcmEntry {
  name: string;
  b64: string;
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToUint8(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function readCookieMap(): Map<string, string> {
  const map = new Map<string, string>();
  if (typeof document === 'undefined' || !document.cookie) return map;
  for (const part of document.cookie.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    map.set(k, v);
  }
  return map;
}

function saveDpcmLibraryToCookies(entries: Array<{ name: string; data: Uint8Array }>) {
  try {
    const payload: StoredDpcmEntry[] = entries.map((e) => ({
      name: e.name,
      b64: uint8ToBase64(e.data),
    }));
    const serialized = JSON.stringify(payload);
    const encoded = encodeURIComponent(serialized);

    if (typeof document !== 'undefined') {
      const oldCookies = readCookieMap();
      const oldCount = parseInt(oldCookies.get(DPCM_COOKIE_COUNT_KEY) || '0', 10) || 0;
      const maxChunks = 16; // Safe browser cookie header budget
      const totalChunks = Math.ceil(encoded.length / DPCM_COOKIE_CHUNK_SIZE);

      if (totalChunks <= maxChunks) {
        const attrs = 'path=/; max-age=31536000; SameSite=Lax';
        for (let i = 0; i < totalChunks; i++) {
          const slice = encoded.slice(i * DPCM_COOKIE_CHUNK_SIZE, (i + 1) * DPCM_COOKIE_CHUNK_SIZE);
          document.cookie = `${DPCM_COOKIE_PREFIX}${i}=${slice}; ${attrs}`;
        }
        document.cookie = `${DPCM_COOKIE_COUNT_KEY}=${totalChunks}; ${attrs}`;
        // Clear any leftover old chunks
        for (let i = totalChunks; i < oldCount; i++) {
          document.cookie = `${DPCM_COOKIE_PREFIX}${i}=; path=/; max-age=0; SameSite=Lax`;
        }
      }
    }

    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(DPCM_LS_FALLBACK_KEY, serialized);
    }
  } catch {
    // Ignore storage quota or cookie restrictions
  }
}

function loadDpcmLibraryFromCookies(): Array<{ name: string; data: Uint8Array }> {
  let rawJson: string | null = null;
  try {
    if (typeof document !== 'undefined') {
      const map = readCookieMap();
      const count = parseInt(map.get(DPCM_COOKIE_COUNT_KEY) || '0', 10) || 0;
      if (count > 0) {
        let joined = '';
        let complete = true;
        for (let i = 0; i < count; i++) {
          const chunk = map.get(`${DPCM_COOKIE_PREFIX}${i}`);
          if (chunk === undefined) {
            complete = false;
            break;
          }
          joined += chunk;
        }
        if (complete && joined) {
          rawJson = decodeURIComponent(joined);
        }
      }
    }
  } catch {
    rawJson = null;
  }

  if (!rawJson) {
    try {
      if (typeof localStorage !== 'undefined') {
        rawJson = localStorage.getItem(DPCM_LS_FALLBACK_KEY);
      }
    } catch {
      rawJson = null;
    }
  }

  if (!rawJson) return [];
  try {
    const parsed = JSON.parse(rawJson);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is StoredDpcmEntry => Boolean(item && typeof item.name === 'string' && typeof item.b64 === 'string'))
      .map((item) => ({
        name: item.name,
        data: base64ToUint8(item.b64),
      }));
  } catch {
    return [];
  }
}

function loadDpcmNoteMapFromStorage(): Record<number, DpcmNoteMapping> {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(DPCM_NOTE_MAP_LS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const clean: Record<number, DpcmNoteMapping> = {};
    for (const [k, v] of Object.entries(parsed)) {
      const midi = Number(k);
      const val = v as DpcmNoteMapping;
      if (Number.isFinite(midi) && midi >= 0 && midi <= 127 && val && typeof val.sampleName === 'string') {
        clean[midi] = {
          sampleName: val.sampleName,
          pitch: typeof val.pitch === 'number' ? Math.max(0, Math.min(15, val.pitch)) : 15,
          loop: Boolean(val.loop),
        };
      }
    }
    return clean;
  } catch {
    return {};
  }
}

function saveDpcmNoteMapToStorage(map: Record<number, DpcmNoteMapping>) {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(DPCM_NOTE_MAP_LS_KEY, JSON.stringify(map));
    }
  } catch {
    // Ignore storage errors
  }
}

class FamiStudioBridgeEngine {
  public readonly engineId = FAMISTUDIO_ENGINE_ID;
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private auditionGain: GainNode | null = null;
  private engineEnabled = true;
  private project: FamiStudioProject = createDefaultFamiStudioProject();
  private songIndex = 0;
  private baseBpm = 140;
  private isLoaded = false;
  private isPlaying = false;
  private currentRow = 0;
  private playbackTimer: ReturnType<typeof setInterval> | null = null;
  private activeNotesByCh: number[] = [];
  private noiseBuffer: AudioBuffer | null = null;
  private dutyWaves: PeriodicWave[] = [];
  private triWave: PeriodicWave | null = null;
  private nsfPlayer = new NsfPlayer();
  private nsfRawBuffer: ArrayBuffer | null = null;
  private nsfPollTimer: ReturnType<typeof setInterval> | null = null;
  private nsfNoiseToDpcm = false;
  private nsfMuteRawNoise = true;
  private savedUserDpcm: Array<{ name: string; data: Uint8Array }> = [];
  private savedUserNoteMap: Record<number, DpcmNoteMapping> = {};
  private listeners = new Set<(snap: FamiStudioStateSnapshot) => void>();

  constructor() {
    this.savedUserDpcm = loadDpcmLibraryFromCookies();
    this.savedUserNoteMap = loadDpcmNoteMapFromStorage();
    this.mergeSavedUserDpcmIntoProject();
    this.mergeSavedUserNoteMapIntoProject();
    this.syncNsfNoiseToDpcmConfig();
  }

  private mergeSavedUserDpcmIntoProject() {
    if (this.savedUserDpcm.length === 0) return;
    const existingNames = new Set(this.project.dpcmSamples.map((s) => s.name));
    const additions = this.savedUserDpcm
      .filter((u) => !existingNames.has(u.name))
      .map((u) => ({ name: u.name, data: new Uint8Array(u.data) }));
    if (additions.length > 0) {
      this.project.dpcmSamples = [...this.project.dpcmSamples, ...additions];
    }
  }

  private mergeSavedUserNoteMapIntoProject() {
    if (!this.project.dpcmNoteMap) this.project.dpcmNoteMap = {};
    for (const [k, mapping] of Object.entries(this.savedUserNoteMap)) {
      const midi = Number(k);
      if (!this.project.dpcmNoteMap[midi]) {
        this.project.dpcmNoteMap[midi] = { ...mapping };
      }
    }
  }

  private persistUserDpcm() {
    // Save all non-locked, non-module-original samples so user imports/renames survive reloads
    const userSamples = this.project.dpcmSamples
      .filter((s) => !s.locked && !s.originalData)
      .map((s) => ({ name: s.name, data: new Uint8Array(s.data) }));
    this.savedUserDpcm = userSamples;
    saveDpcmLibraryToCookies(userSamples);
  }

  private syncNsfNoiseToDpcmConfig() {
    this.nsfPlayer.setNoiseToDpcmConfig({
      enabled: this.nsfNoiseToDpcm,
      muteRawNoise: this.nsfMuteRawNoise,
      resolver: (midiNote: number) => {
        const mapped = this.project.dpcmNoteMap?.[midiNote];
        if (mapped) {
          const sample = this.project.dpcmSamples.find((s) => s.name === mapped.sampleName);
          if (sample && sample.data && sample.data.byteLength > 0) {
            return {
              data: sample.data,
              pitch: mapped.pitch ?? 15,
              loop: Boolean(mapped.loop),
            };
          }
        }
        // Smart default: map higher Noise pitches to snare and lower pitches to kick when unmapped
        const fallback =
          (midiNote >= 43
            ? this.project.dpcmSamples.find((s) => s.name.toLowerCase().includes('snare'))
            : this.project.dpcmSamples.find((s) => s.name.toLowerCase().includes('kick'))) ||
          this.project.dpcmSamples[0];
        if (fallback && fallback.data && fallback.data.byteLength > 0) {
          return { data: fallback.data, pitch: fallback.pitch ?? 15, loop: false };
        }
        return null;
      },
    });
  }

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
    if (this.ctx === ctx && this.masterGain && this.auditionGain) return;
    const ctxChanged = this.ctx !== ctx;
    this.ctx = ctx;
    const bus = MasterAudioRouter.getEngineInput('FAMISTUDIO');
    if (ctxChanged || !this.masterGain) {
      this.masterGain = ctx.createGain();
      this.masterGain.gain.setValueAtTime(this.engineEnabled ? 0.65 : 0, ctx.currentTime);
      this.masterGain.connect(bus || ctx.destination);
    }
    if (ctxChanged || !this.auditionGain) {
      this.auditionGain = ctx.createGain();
      this.auditionGain.gain.setValueAtTime(0.75, ctx.currentTime);
      this.auditionGain.connect(bus || ctx.destination);
    }
    if (this.nsfPlayer.isActive() && this.masterGain) {
      this.nsfPlayer.attachAudio(ctx, this.masterGain);
    }
    this.buildPeriodicWaves(ctx);
    this.buildNoiseBuffer(ctx);
  }

  private ensureAudioContext(): boolean {
    if (!this.ctx && typeof window !== 'undefined') {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        try {
          this.setHostAudioContext(new AudioCtx());
        } catch {
          return false;
        }
      }
    } else if (this.ctx && (!this.masterGain || !this.auditionGain)) {
      this.setHostAudioContext(this.ctx);
    }
    if (!this.ctx) return false;
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    return true;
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
    this.nsfPlayer.setMasterGain(enabled ? 0.85 : 0);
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
      nsfActive: this.nsfPlayer.isActive(),
      nsfDpcmSlots: this.nsfPlayer.getDpcmSlots(),
      nsfNoiseToDpcm: this.nsfNoiseToDpcm,
      nsfMuteRawNoise: this.nsfMuteRawNoise,
      dpcmNoteMap: { ...(this.project.dpcmNoteMap || {}) },
    };
  }

  public clearLoadedSong() {
    this.stop();
    this.nsfPlayer.clear();
    this.nsfRawBuffer = null;
    this.isLoaded = false;
    this.currentRow = 0;
    this.activeNotesByCh = [];
    this.notify();
  }

  public loadProject(project: FamiStudioProject) {
    this.stop();
    this.nsfPlayer.clear();
    this.nsfRawBuffer = null;
    this.project = project;
    this.mergeSavedUserDpcmIntoProject();
    this.mergeSavedUserNoteMapIntoProject();
    this.syncNsfNoiseToDpcmConfig();
    this.songIndex = 0;
    this.baseBpm = Math.max(40, project.songs[0]?.bpm || 140);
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
    } else if (lower.endsWith('.ftm') || lower.endsWith('.0cc')) {
      project = parseFamiTrackerBinaryToFamiStudio(buffer, fileName);
    } else if (lower.endsWith('.mid') || lower.endsWith('.midi')) {
      project = parseMidiToFamiStudioProject(buffer, fileName);
    } else if (lower.endsWith('.nsf') || lower.endsWith('.nsfe')) {
      const hdr = lower.endsWith('.nsf') ? parseNsfHeader(buffer) : null;
      const startIdx = hdr?.valid ? Math.max(0, hdr.startingSong - 1) : 0;
      project = parseNsfToFamiStudioProject(buffer, fileName, startIdx);
      this.loadProject(project);
      if (hdr?.valid) {
        this.nsfRawBuffer = buffer.slice(0);
        const loadedOk = this.nsfPlayer.load(buffer.slice(0), startIdx);
        if (loadedOk) {
          this.songIndex = Math.max(0, Math.min(project.songs.length - 1, startIdx));
          this.baseBpm = Math.max(40, this.getActiveSong()?.bpm || 150);
          this.nsfPlayer.setTempoScale(1.0);
          if (this.ctx && this.masterGain) {
            this.nsfPlayer.attachAudio(this.ctx, this.masterGain);
          }
          this.syncNsfChannels();
          this.notify();
        }
      }
      return project;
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

  private getNsfChannelSlot(ch: FamiStudioChannel, fallbackIdx: number): number {
    if (ch.type === 'Square1') return 0;
    if (ch.type === 'Square2') return 1;
    if (ch.type === 'Triangle') return 2;
    if (ch.type === 'Noise') return 3;
    if (ch.type === 'DPCM') return 4;
    if (ch.expansion === 'VRC6') return 5;
    if (ch.expansion === 'VRC7') return 6;
    if (ch.expansion === 'FDS') return 7;
    if (ch.expansion === 'MMC5') return 8;
    if (ch.expansion === 'N163') return 9;
    if (ch.expansion === 'S5B') return 10;
    if (ch.expansion === 'EPSM') return 11;
    return fallbackIdx;
  }

  private syncNsfChannels() {
    const song = this.getActiveSong();
    if (!song || !this.nsfPlayer.isActive()) return;
    const anySolo = song.channels.some((c) => c.solo);
    // Group expansion slots so an expansion chip mutes only when all of its channels are muted
    const slotMuted = new Array<boolean>(12).fill(true);
    const slotVol = new Array<number>(12).fill(0);
    const slotSeen = new Array<boolean>(12).fill(false);

    for (let i = 0; i < song.channels.length; i++) {
      const ch = song.channels[i];
      if (!ch) continue;
      const slot = this.getNsfChannelSlot(ch, i);
      if (slot < 0 || slot >= 12) continue;
      const isMuted = ch.mute || (anySolo && !ch.solo);
      slotSeen[slot] = true;
      if (!isMuted) {
        slotMuted[slot] = false;
        slotVol[slot] = Math.max(slotVol[slot], ch.volume / 100);
      }
    }

    for (let s = 0; s < 12; s++) {
      if (!slotSeen[s]) continue;
      this.nsfPlayer.setChannelMute(s, slotMuted[s]);
      this.nsfPlayer.setChannelVolume(s, slotMuted[s] ? 0 : slotVol[s]);
    }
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
    const song = this.project.songs[idx];
    if (this.nsfPlayer.isActive()) {
      if (this.nsfRawBuffer && song && song.channels.every((c) => c.order.length === 0)) {
        populateFamiStudioNsfSong(this.nsfRawBuffer, song, idx);
      }
      this.baseBpm = Math.max(40, song?.bpm || 150);
      this.nsfPlayer.setTempoScale(1.0);
      this.nsfPlayer.setSongIndex(idx);
      this.syncNsfChannels();
    } else {
      this.baseBpm = Math.max(40, song?.bpm || 140);
    }
    this.currentRow = 0;
    this.activeNotesByCh = new Array(this.getActiveSong()?.channels.length || 5).fill(-1);
    this.notify();
    if (wasPlaying) this.play();
  }

  public setPal(pal: boolean) {
    this.project.pal = pal;
    if (this.nsfPlayer.isActive()) {
      this.nsfPlayer.setPal(pal);
    }
    if (this.isPlaying && !this.nsfPlayer.isActive()) {
      this.restartScheduler();
    }
    this.notify();
  }

  public setBpm(bpm: number) {
    const song = this.getActiveSong();
    if (!song) return;
    const clamped = Math.max(40, Math.min(300, Math.round(bpm)));
    song.bpm = clamped;
    if (this.nsfPlayer.isActive()) {
      this.nsfPlayer.setTempoScale(clamped / Math.max(40, this.baseBpm || 140));
    } else if (this.isPlaying) {
      this.restartScheduler();
    }
    this.notify();
  }

  public getPlaybackProgress(): {
    ratio: number;
    elapsedSeconds: number;
    totalSeconds: number;
    currentPattern: number;
    currentRow: number;
    isPlaying: boolean;
    activeNotes: number[];
  } {
    const song = this.getActiveSong();
    const bpm = Math.max(40, song?.bpm || 140);
    const beatLen = Math.max(1, song?.beatLength || 4);
    const patLen = Math.max(1, song?.patternLength || 32);
    const totalRows = this.getTotalRows();
    const rowsPerSec = (bpm / 60) * beatLen;
    const estimatedTotal = Math.max(1, totalRows / Math.max(0.1, rowsPerSec));
    const elapsedSeconds = this.nsfPlayer.isActive()
      ? Math.max(0, this.nsfPlayer.getState().elapsedSec)
      : Math.max(0, this.currentRow / Math.max(0.1, rowsPerSec));
    // Remove hard duration clamp: if song continues past estimated duration, let timeline expand seamlessly
    const totalSeconds = Math.max(estimatedTotal, elapsedSeconds);
    const ratio = totalSeconds > 0 ? Math.max(0, Math.min(1, elapsedSeconds / totalSeconds)) : 0;
    const rowGlobal = this.nsfPlayer.isActive()
      ? Math.floor(elapsedSeconds * rowsPerSec) % totalRows
      : this.currentRow % totalRows;
    return {
      ratio,
      elapsedSeconds,
      totalSeconds,
      currentPattern: Math.floor(rowGlobal / patLen),
      currentRow: rowGlobal % patLen,
      isPlaying: this.isPlaying,
      activeNotes: [...this.activeNotesByCh],
    };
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
    this.syncNsfChannels();
    this.notify();
  }

  public setChannelSolo(chIdx: number, solo: boolean) {
    const ch = this.getActiveSong()?.channels[chIdx];
    if (!ch) return;
    ch.solo = solo;
    this.syncNsfChannels();
    this.notify();
  }

  public setChannelVolume(chIdx: number, volume: number) {
    const ch = this.getActiveSong()?.channels[chIdx];
    if (!ch) return;
    ch.volume = Math.max(0, Math.min(100, Math.round(volume)));
    this.syncNsfChannels();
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
    this.syncNsfChannels();
  }

  public getChannelScopeBuffer(channelIndex: number, target: Float32Array): boolean {
    if (!this.isPlaying || !this.nsfPlayer.isActive()) return false;
    const ch = this.getActiveSong()?.channels[channelIndex];
    if (!ch) return false;
    let scopeIdx = channelIndex;
    if (ch.type === 'Square1') scopeIdx = 0;
    else if (ch.type === 'Square2') scopeIdx = 1;
    else if (ch.type === 'Triangle') scopeIdx = 2;
    else if (ch.type === 'Noise') scopeIdx = 3;
    else if (ch.type === 'DPCM') scopeIdx = 4;
    else if (ch.expansion === 'VRC6') scopeIdx = 5;
    else if (ch.expansion === 'VRC7') scopeIdx = 6;
    else if (ch.expansion === 'FDS') scopeIdx = 7;
    else if (ch.expansion === 'MMC5') scopeIdx = 8;
    else if (ch.expansion === 'N163') scopeIdx = 9;
    else if (ch.expansion === 'S5B') scopeIdx = 10;
    else if (ch.expansion === 'EPSM') scopeIdx = 11;
    return this.nsfPlayer.getChannelScope(scopeIdx, target);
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
    if (!this.ensureAudioContext()) return;
    const ch = this.getActiveSong()?.channels[channelIndex];
    const chType: FamiStudioChannelType = ch?.type || 'Square1';
    const inst = this.project.instruments[instIndex];
    const mapped = chType === 'DPCM' ? this.project.dpcmNoteMap?.[midiNote] : undefined;
    this.triggerVoice(
      chType,
      midiNote,
      14,
      durationSec,
      Math.max(0.25, (ch?.volume ?? 100) / 100),
      inst,
      mapped
        ? { sampleName: mapped.sampleName, pitch: mapped.pitch, loop: mapped.loop }
        : undefined,
      true
    );
  }

  public async importDpcmSample(buffer: ArrayBuffer, fileName: string): Promise<{ name: string; bytes: number }> {
    const cleanName = fileName.replace(/\.[^/.]+$/, '').replace(/[^a-zA-Z0-9_-]+/g, '_') || 'dpcm_sample';
    const lower = fileName.toLowerCase();
    let dmcData: Uint8Array;

    if (lower.endsWith('.dmc') || lower.endsWith('.bin')) {
      const raw = new Uint8Array(buffer);
      // Pad to valid NES 16*n+1 byte length
      const targetLen = raw.length <= 1 ? 1 : Math.min(4081, Math.ceil((raw.length - 1) / 16) * 16 + 1);
      dmcData = new Uint8Array(targetLen);
      dmcData.set(raw.subarray(0, targetLen));
    } else {
      // Decode audio (.wav/.mp3/.ogg/.flac) and encode to 1-bit NES DPCM bitstream
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
        if (AudioCtx) this.setHostAudioContext(new AudioCtx());
      }
      if (!this.ctx) throw new Error('AudioContext unavailable for audio-to-DPCM conversion.');
      const decoded = await this.ctx.decodeAudioData(buffer.slice(0));
      const src = decoded.getChannelData(0);
      const dpcmRate = 33144; // NES NTSC DPCM rate 15 (highest quality)
      const ratio = Math.max(1, decoded.sampleRate / dpcmRate);
      const maxBits = Math.min(4081 * 8, Math.floor(src.length / ratio));
      const byteLen = Math.max(1, Math.min(4081, Math.ceil(maxBits / 128) * 16 + 1));
      dmcData = new Uint8Array(byteLen);
      let level = 64; // 7-bit midpoint (0..127)
      for (let bitIdx = 0; bitIdx < byteLen * 8; bitIdx++) {
        const sIdx = Math.min(src.length - 1, Math.floor(bitIdx * ratio));
        const target = Math.max(0, Math.min(127, Math.round((src[sIdx] * 0.5 + 0.5) * 127)));
        if (target >= level) {
          dmcData[bitIdx >> 3] |= 1 << (bitIdx & 7);
          level = Math.min(127, level + 2);
        } else {
          level = Math.max(0, level - 2);
        }
      }
    }

    this.project.dpcmSamples = [
      ...this.project.dpcmSamples,
      { name: cleanName, data: dmcData },
    ];
    this.persistUserDpcm();
    this.notify();
    return { name: cleanName, bytes: dmcData.byteLength };
  }

  public renameDpcmSample(sampleIndex: number, rawName: string): boolean {
    if (sampleIndex < 0 || sampleIndex >= this.project.dpcmSamples.length) return false;
    const cleanName = rawName.trim().slice(0, 48);
    if (!cleanName) return false;
    const target = this.project.dpcmSamples[sampleIndex];
    const oldName = target.name;
    if (oldName === cleanName) return true;

    this.project.dpcmSamples = this.project.dpcmSamples.map((s, idx) => {
      if (idx === sampleIndex) {
        return { ...s, name: cleanName };
      }
      if (s.overrideName === oldName) {
        return { ...s, overrideName: cleanName };
      }
      return s;
    });

    // Update any per-note mappings referencing the old sample name
    if (this.project.dpcmNoteMap) {
      let changedMap = false;
      for (const [k, m] of Object.entries(this.project.dpcmNoteMap)) {
        if (m.sampleName === oldName) {
          this.project.dpcmNoteMap[Number(k)] = { ...m, sampleName: cleanName };
          changedMap = true;
        }
      }
      if (changedMap) {
        this.savedUserNoteMap = { ...this.project.dpcmNoteMap };
        saveDpcmNoteMapToStorage(this.savedUserNoteMap);
      }
    }

    // Keep any active NSF override mapped under the renamed label
    for (const slot of this.nsfPlayer.getDpcmSlots()) {
      if (slot.overrideName === oldName) {
        this.nsfPlayer.setDpcmOverride(slot.addr, cleanName, target.data);
      }
    }

    this.persistUserDpcm();
    this.syncNsfNoiseToDpcmConfig();
    this.notify();
    return true;
  }

  public removeDpcmSample(sampleIndex: number) {
    if (sampleIndex < 0 || sampleIndex >= this.project.dpcmSamples.length) return;
    const removed = this.project.dpcmSamples[sampleIndex];
    if (removed?.locked) return;
    this.project.dpcmSamples = this.project.dpcmSamples.filter((_, idx) => idx !== sampleIndex);
    if (removed) {
      for (const slot of this.nsfPlayer.getDpcmSlots()) {
        if (slot.overrideName === removed.name) {
          this.nsfPlayer.clearDpcmOverride(slot.addr);
        }
      }
    }
    this.persistUserDpcm();
    this.notify();
  }

  public getNsfDpcmSlots(): NsfDpcmSlotInfo[] {
    return this.nsfPlayer.getDpcmSlots();
  }

  public overrideNsfDpcmSlot(addr: number, sampleIndex: number) {
    const sample = this.project.dpcmSamples[sampleIndex];
    if (!sample) {
      this.nsfPlayer.clearDpcmOverride(addr);
    } else {
      this.nsfPlayer.setDpcmOverride(addr, sample.name, sample.data);
    }
    this.notify();
  }

  public async importAndOverrideNsfDpcmSlot(
    addr: number,
    buffer: ArrayBuffer,
    fileName: string
  ): Promise<{ name: string; bytes: number }> {
    const res = await this.importDpcmSample(buffer, fileName);
    const sampleIndex = this.project.dpcmSamples.length - 1;
    if (sampleIndex >= 0) {
      this.overrideNsfDpcmSlot(addr, sampleIndex);
    }
    return res;
  }

  public clearNsfDpcmOverride(addr: number) {
    this.nsfPlayer.clearDpcmOverride(addr);
    this.notify();
  }

  public clearAllNsfDpcmOverrides() {
    this.nsfPlayer.clearAllDpcmOverrides();
    this.notify();
  }

  public swapProjectDpcmSample(targetIndex: number, sourceIndex: number) {
    const target = this.project.dpcmSamples[targetIndex];
    const source = this.project.dpcmSamples[sourceIndex];
    if (!target || !source || targetIndex === sourceIndex) return;
    const origBackup = target.originalData ? target.originalData : new Uint8Array(target.data);
    this.project.dpcmSamples = this.project.dpcmSamples.map((s, idx) =>
      idx === targetIndex
        ? {
            ...s,
            originalData: origBackup,
            data: new Uint8Array(source.data),
            overrideName: source.name,
          }
        : s
    );
    this.notify();
  }

  public async importAndSwapProjectDpcmSample(
    targetIndex: number,
    buffer: ArrayBuffer,
    fileName: string
  ): Promise<{ name: string; bytes: number }> {
    const res = await this.importDpcmSample(buffer, fileName);
    const sourceIndex = this.project.dpcmSamples.length - 1;
    if (sourceIndex >= 0 && targetIndex >= 0 && targetIndex < this.project.dpcmSamples.length) {
      this.swapProjectDpcmSample(targetIndex, sourceIndex);
    }
    return res;
  }

  public revertProjectDpcmSample(targetIndex: number) {
    const target = this.project.dpcmSamples[targetIndex];
    if (!target || !target.originalData) return;
    this.project.dpcmSamples = this.project.dpcmSamples.map((s, idx) =>
      idx === targetIndex
        ? {
            ...s,
            data: new Uint8Array(target.originalData!),
            overrideName: null,
          }
        : s
    );
    this.notify();
  }

  private playDpcmBytes(
    data: Uint8Array,
    rateIdx = 15,
    loop = false,
    gainLevel = 0.65,
    maxDurSec = 1.6,
    targetOut?: AudioNode | null
  ) {
    const outNode = targetOut || this.masterGain;
    if (!this.ctx || !outNode || !data || data.byteLength === 0) return;
    const rates = this.project.pal ? DMC_RATES_PAL : DMC_RATES_NTSC;
    const clampedRateIdx = Math.max(0, Math.min(15, Math.round(rateIdx)));
    const dpcmRate = rates[clampedRateIdx] || 33144;
    const numSamples = Math.max(8, data.byteLength * 8);
    const audioBuf = this.ctx.createBuffer(1, numSamples, dpcmRate);
    const out = audioBuf.getChannelData(0);
    let level = 64;
    for (let i = 0; i < numSamples; i++) {
      const bit = (data[i >> 3] >> (i & 7)) & 1;
      level = bit ? Math.min(127, level + 2) : Math.max(0, level - 2);
      out[i] = ((level / 63.5) - 1) * 0.72;
    }
    const src = this.ctx.createBufferSource();
    src.buffer = audioBuf;
    src.loop = Boolean(loop);
    const g = this.ctx.createGain();
    const now = this.ctx.currentTime;
    g.gain.setValueAtTime(Math.max(0.02, Math.min(1.2, gainLevel)), now);
    src.connect(g);
    g.connect(outNode);
    src.start(now);
    if (loop) {
      src.stop(now + Math.max(0.12, maxDurSec));
    }
  }

  public auditionDpcmSample(sampleIndex = 0, rateIdx = 15, loop = false) {
    if (!this.ensureAudioContext()) return;
    const sample = this.project.dpcmSamples[sampleIndex];
    if (sample && sample.data && sample.data.byteLength > 1) {
      this.playDpcmBytes(sample.data, rateIdx, loop, 0.75, 0.95, this.auditionGain);
      return;
    }
    const isSnare = (sample?.name || '').toLowerCase().includes('snare');
    this.triggerVoice('DPCM', isSnare ? 38 : 36, 15, 0.24, 0.95, undefined, undefined, true);
  }

  public auditionDpcmForNote(midiNote: number) {
    if (!this.ensureAudioContext()) return;
    const mapped = this.project.dpcmNoteMap?.[midiNote];
    if (mapped) {
      const sample = this.project.dpcmSamples.find((s) => s.name === mapped.sampleName);
      if (sample && sample.data && sample.data.byteLength > 1) {
        this.playDpcmBytes(sample.data, mapped.pitch ?? 15, Boolean(mapped.loop), 0.78, 0.9, this.auditionGain);
        return;
      }
    }
    this.triggerVoice('DPCM', midiNote, 15, 0.26, 0.95, undefined, undefined, true);
  }

  public setDpcmNoteAssignment(midiNote: number, mapping: DpcmNoteMapping | null) {
    if (midiNote < 0 || midiNote > 127) return;
    if (!this.project.dpcmNoteMap) this.project.dpcmNoteMap = {};
    if (!mapping || !mapping.sampleName) {
      delete this.project.dpcmNoteMap[midiNote];
      delete this.savedUserNoteMap[midiNote];
    } else {
      const normalized: DpcmNoteMapping = {
        sampleName: mapping.sampleName,
        pitch: mapping.pitch !== undefined ? Math.max(0, Math.min(15, Math.round(mapping.pitch))) : 15,
        loop: Boolean(mapping.loop),
      };
      this.project.dpcmNoteMap[midiNote] = normalized;
      this.savedUserNoteMap[midiNote] = normalized;
    }

    // Keep DPCM channel notes matching this midiNote synchronized with latest assignment
    const song = this.getActiveSong();
    const dpcmCh = song?.channels.find((c) => c.type === 'DPCM');
    if (dpcmCh) {
      const assigned = this.project.dpcmNoteMap[midiNote];
      for (const pat of Object.values(dpcmCh.patterns)) {
        for (const ev of pat.notes) {
          if (ev.midiNote === midiNote) {
            if (assigned) {
              ev.dpcmSample = assigned.sampleName;
              ev.dpcmPitch = assigned.pitch;
              ev.dpcmLoop = assigned.loop;
            } else {
              ev.dpcmSample = undefined;
              ev.dpcmPitch = undefined;
              ev.dpcmLoop = undefined;
            }
          }
        }
      }
    }

    saveDpcmNoteMapToStorage(this.savedUserNoteMap);
    this.syncNsfNoiseToDpcmConfig();
    this.notify();
  }

  public async importAndAssignDpcmToNote(
    midiNote: number,
    buffer: ArrayBuffer,
    fileName: string,
    pitch = 15,
    loop = false
  ): Promise<{ name: string; bytes: number }> {
    const res = await this.importDpcmSample(buffer, fileName);
    this.setDpcmNoteAssignment(midiNote, {
      sampleName: res.name,
      pitch,
      loop,
    });
    return res;
  }

  public clearAllDpcmNoteAssignments() {
    this.project.dpcmNoteMap = {};
    this.savedUserNoteMap = {};
    saveDpcmNoteMapToStorage({});
    this.syncNsfNoiseToDpcmConfig();
    this.notify();
  }

  public getSongNoiseAndDpcmNotes(songIdx = this.songIndex): SongNoiseDpcmNoteInfo[] {
    const song = this.project.songs[songIdx] || this.getActiveSong();
    const counts = new Map<number, { noiseCount: number; dpcmCount: number }>();
    const bump = (midi: number, field: 'noiseCount' | 'dpcmCount') => {
      if (midi < 0 || midi > 127) return;
      const cur = counts.get(midi) || { noiseCount: 0, dpcmCount: 0 };
      cur[field]++;
      counts.set(midi, cur);
    };

    if (song) {
      for (const ch of song.channels) {
        if (ch.type !== 'Noise' && ch.type !== 'DPCM') continue;
        const field = ch.type === 'Noise' ? 'noiseCount' : 'dpcmCount';
        for (const pat of Object.values(ch.patterns)) {
          for (const ev of pat.notes) {
            bump(ev.midiNote, field);
          }
        }
      }
    }

    if (this.project.dpcmNoteMap) {
      for (const k of Object.keys(this.project.dpcmNoteMap)) {
        const midi = Number(k);
        if (Number.isFinite(midi) && midi >= 0 && midi <= 127 && !counts.has(midi)) {
          counts.set(midi, { noiseCount: 0, dpcmCount: 0 });
        }
      }
    }

    return Array.from(counts.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([midiNote, c]) => ({
        midiNote,
        label: midiToFamiStudioNote(midiNote),
        noiseCount: c.noiseCount,
        dpcmCount: c.dpcmCount,
        mapping: this.project.dpcmNoteMap?.[midiNote] || null,
      }));
  }

  public convertNoiseToDpcm(
    mode: 'copy' | 'move' = 'copy',
    defaultSampleName?: string
  ): { convertedCount: number; createdDpcmChannel: boolean } {
    const res = convertSongNoiseToDpcm(this.project, this.songIndex, {
      mode,
      defaultSampleName,
      preserveExisting: false,
    });
    if (res.createdDpcmChannel) {
      this.activeNotesByCh = new Array(this.getActiveSong()?.channels.length || 5).fill(-1);
    }
    this.syncNsfNoiseToDpcmConfig();
    this.notify();
    return res;
  }

  public setNsfNoiseToDpcm(enabled: boolean, muteRawNoise?: boolean) {
    this.nsfNoiseToDpcm = Boolean(enabled);
    if (muteRawNoise !== undefined) {
      this.nsfMuteRawNoise = Boolean(muteRawNoise);
    }
    this.syncNsfNoiseToDpcmConfig();
    this.notify();
  }

  private triggerVoice(
    type: FamiStudioChannelType,
    midiNote: number,
    vol15: number,
    durSec: number,
    chVolNorm = 1,
    inst?: FamiStudioInstrument,
    dpcmMeta?: { sampleName?: string; pitch?: number; loop?: boolean },
    bypassEngineGate = false
  ) {
    const ctx = this.ctx;
    const out = bypassEngineGate ? (this.auditionGain || this.masterGain) : this.masterGain;
    if (!ctx || !out || (!bypassEngineGate && !this.engineEnabled)) return;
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
      const noteMapEntry = this.project.dpcmNoteMap?.[midiNote];
      const desiredName = dpcmMeta?.sampleName || noteMapEntry?.sampleName;
      const matchedSample =
        (desiredName
          ? this.project.dpcmSamples.find((s) => s.name === desiredName)
          : undefined) ||
        (midiNote >= 43
          ? this.project.dpcmSamples.find((s) => s.name.toLowerCase().includes('snare'))
          : this.project.dpcmSamples.find((s) => s.name.toLowerCase().includes('kick'))) ||
        this.project.dpcmSamples[0];

      if (matchedSample && matchedSample.data && matchedSample.data.byteLength > 1) {
        const rateIdx = dpcmMeta?.pitch ?? noteMapEntry?.pitch ?? matchedSample.pitch ?? 15;
        const shouldLoop = dpcmMeta?.loop ?? noteMapEntry?.loop ?? false;
        this.playDpcmBytes(matchedSample.data, rateIdx, shouldLoop, Math.max(0.2, chVolNorm * 0.72), safeDur, out);
        return;
      }

      // Fallback punchy 7-bit NES DPCM kick/snare synthesizer when sample has <= 1 byte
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
        this.triggerVoice(ch.type, ev.midiNote, ev.volume, durSec, ch.volume / 100, inst, {
          sampleName: ev.dpcmSample,
          pitch: ev.dpcmPitch,
          loop: ev.dpcmLoop,
        });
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
    if (this.nsfPlayer.isActive()) {
      this.syncNsfChannels();
      if (this.ctx && this.masterGain) {
        this.nsfPlayer.play(this.ctx, this.masterGain);
      } else {
        this.nsfPlayer.play();
      }
      if (this.nsfPollTimer) clearInterval(this.nsfPollTimer);
      this.nsfPollTimer = setInterval(() => {
        if (!this.isPlaying || !this.nsfPlayer.isActive()) return;
        const st = this.nsfPlayer.getState();
        const song = this.getActiveSong();
        const mappedNotes = (song?.channels || []).map((ch, idx) => {
          const slot = this.getNsfChannelSlot(ch, idx);
          return st.activeNotes[slot] ?? -1;
        });
        this.activeNotesByCh = mappedNotes;
        const rowsPerSec = (Math.max(40, song?.bpm || 140) / 60) * Math.max(1, song?.beatLength || 4);
        this.currentRow = Math.floor(st.elapsedSec * rowsPerSec) % this.getTotalRows();
        this.notify();
      }, 60);
    } else {
      this.stepSequencer();
      this.restartScheduler();
    }
    this.notify();
  }

  public pause() {
    this.isPlaying = false;
    if (this.playbackTimer) {
      clearInterval(this.playbackTimer);
      this.playbackTimer = null;
    }
    if (this.nsfPollTimer) {
      clearInterval(this.nsfPollTimer);
      this.nsfPollTimer = null;
    }
    if (this.nsfPlayer.isActive()) {
      this.nsfPlayer.pause();
    }
    this.notify();
  }

  public stop() {
    this.pause();
    this.currentRow = 0;
    this.activeNotesByCh = new Array(this.getActiveSong()?.channels.length || 5).fill(-1);
    if (this.nsfPlayer.isActive()) {
      this.nsfPlayer.stop();
    }
    this.notify();
  }

  public seekRatio(ratio0to1: number) {
    const clamped = Math.max(0, Math.min(1, ratio0to1));
    const song = this.getActiveSong();
    const total = this.getTotalRows();
    this.currentRow = Math.max(0, Math.min(total - 1, Math.floor(clamped * total)));
    if (this.nsfPlayer.isActive()) {
      const bpm = Math.max(40, song?.bpm || 140);
      const beatLen = Math.max(1, song?.beatLength || 4);
      const rowsPerSec = (bpm / 60) * beatLen;
      const estimatedTotal = Math.max(1, total / Math.max(0.1, rowsPerSec));
      const curElapsed = Math.max(0, this.nsfPlayer.getState().elapsedSec);
      const totalSeconds = Math.max(estimatedTotal, curElapsed);
      this.nsfPlayer.seekSeconds(clamped * totalSeconds);
      const st = this.nsfPlayer.getState();
      this.activeNotesByCh = (song?.channels || []).map((ch, idx) => {
        const slot = this.getNsfChannelSlot(ch, idx);
        return st.activeNotes[slot] ?? -1;
      });
    }
    this.notify();
  }

  public seekToFrame(frameIdx: number) {
    const song = this.getActiveSong();
    const patLen = Math.max(1, song?.patternLength || 32);
    const totalFrames = Math.max(1, song?.length || 1);
    const clampedFrame = Math.max(0, Math.min(totalFrames - 1, frameIdx));
    const targetRow = clampedFrame * patLen;
    this.currentRow = targetRow;
    if (this.nsfPlayer.isActive()) {
      const bpm = Math.max(40, song?.bpm || 140);
      const beatLen = Math.max(1, song?.beatLength || 4);
      const rowsPerSec = (bpm / 60) * beatLen;
      this.nsfPlayer.seekSeconds(targetRow / Math.max(0.1, rowsPerSec));
      const st = this.nsfPlayer.getState();
      this.activeNotesByCh = (song?.channels || []).map((ch, idx) => {
        const slot = this.getNsfChannelSlot(ch, idx);
        return st.activeNotes[slot] ?? -1;
      });
    }
    this.notify();
  }
}

export const FamiStudioBridge = new FamiStudioBridgeEngine();
