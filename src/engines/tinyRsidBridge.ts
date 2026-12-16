/**
 * tinyRsidBridge.ts
 * TypeScript Bridge for Jürgen Wothke's Official Bitbucket WebSID (Tiny'R'Sid)
 * WASM C64 Emulator & Companion WebAudio Player (`scriptprocessor_player.js` + `channelstreamer.js`).
 *
 * Features:
 * - Multi-SID support (1SID / 2SID / 3SID, up to 9 voices across $D400 + 2nd/3rd SID addresses)
 * - Live MOS 6581 / MOS 8580 chip filter switching (`setSID6581`)
 * - Live PAL 50Hz / NTSC 60Hz clock override (`setNTSC`)
 * - Multi-subtune switching (`emu_set_subsong`, 0-based index)
 * - Per-voice mute & solo wiring (`enableVoice(sidIdx, voice, on)`)
 * - Real-time per-voice trace buffers via `ChannelStreamer` -> 16-Channel Vector Oscilloscope Matrix
 * - Exact HVSC `Songlengths.md5` duration & `STIL.txt` integration with subtune auto-advance
 */

import { Channel } from '../types';
import { C64_BASIC_ROM_B64, C64_CHAR_ROM_B64, C64_KERNAL_ROM_B64 } from './c64Roms';
import {
  HvscLookupResult,
  SidHeaderMetadata,
  lookupHvscForSid,
  onHvscCacheChange,
  parseSidHeader,
  restoreHvscCachesFromIndexedDB
} from '../utils/hvscManager';
import {
  PianoChannelSummary,
  PianoFallNote,
  PianoTimelineData
} from '../utils/pianoRollExtractor';

export const TINYRSID_ENGINE_ID = 'websid-tinyrsid-wasm';

export type SidChipOverride = 'auto' | '6581' | '8580';
export type SidClockOverride = 'auto' | 'pal' | 'ntsc';

export interface SidVoiceNoteState {
  voice: number;
  sidIdx: number;
  voiceIdx: number;
  active: boolean;
  muted: boolean;
  midiNote: number;
  hz: number;
  ctrl: number;
}

export interface SidRuntimeState {
  hasSidLoaded: boolean;
  isPlaying: boolean;
  fileName: string;
  metadata: SidHeaderMetadata | null;
  hvsc: HvscLookupResult | null;
  currentSubtune: number; // 1-based
  totalSubtunes: number;
  chipModelOverride: SidChipOverride;
  clockOverride: SidClockOverride;
  activeChipModel: 'MOS 6581' | 'MOS 8580';
  activeClock: 'PAL 50Hz' | 'NTSC 60Hz';
  activeChipsCount: 1 | 2 | 3;
  activeSidBaseAddresses: number[];
  elapsedSeconds: number;
  durationSeconds: number;
  voiceMutes: boolean[]; // 9 voices (CH 01..09)
  engineEnabled: boolean;
}

const DEFAULT_FALLBACK_SID_DURATION_SEC = 135; // 2:15 fallback when Songlengths.md5 has no entry

declare global {
  interface Window {
    WASM_SEARCH_PATH?: string;
    _gPlayerAudioCtx?: AudioContext;
    ScriptNodePlayer?: any;
    ChannelStreamer?: any;
    SIDBackendAdapter?: any;
    spp_backend_state_SID?: any;
  }
}

function resolveGlobalSymbol(name: string): any {
  if (typeof window === 'undefined') return undefined;
  const direct = (window as any)[name];
  if (direct) return direct;
  try {
    return (0, eval)(`typeof ${name} !== "undefined" ? ${name} : undefined`);
  } catch {
    return undefined;
  }
}

function loadClassicScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[data-aria-websid-src="${src}"]`) as HTMLScriptElement | null;
    if (existing) {
      if ((existing as any).__loaded) {
        resolve();
        return;
      }
      if ((existing as any).__failed) {
        existing.remove();
      } else {
        existing.addEventListener('load', () => resolve(), { once: true });
        existing.addEventListener('error', () => reject(new Error(`Failed loading ${src}`)), { once: true });
        return;
      }
    }

    const script = document.createElement('script');
    script.src = src;
    script.async = false;
    script.setAttribute('data-aria-websid-src', src);
    script.onload = () => {
      (script as any).__loaded = true;
      resolve();
    };
    script.onerror = () => {
      (script as any).__failed = true;
      script.remove();
      reject(new Error(`Failed loading script ${src}`));
    };
    document.head.appendChild(script);
  });
}

class TinyRsidBridgeClass {
  private scriptsLoadPromise: Promise<void> | null = null;
  private backend: any = null;
  private streamer: any = null;
  private playerReady = false;
  private playerInitPromise: Promise<void> | null = null;
  private currentBuffer: ArrayBuffer | null = null;
  private loadedBufferSignature: string | null = null;
  private loadedVirtualPath: string | null = null;
  private loadedSubtune: number | null = null;
  private pendingSeekReload = false;
  private playGeneration = 0;
  private seekDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private seekBaseSeconds = 0;
  private playPollTimer: ReturnType<typeof setInterval> | null = null;
  private lastChannelsSnapshot: Channel[] = [];
  private onSongEndedCallback: (() => void) | null = null;
  private endedLock = false;
  private recordingDestinations = new Set<AudioNode>();
  private connectedGainNode: AudioNode | null = null;
  private listeners = new Set<(state: SidRuntimeState) => void>();
  private lastPlaytimeSample = -1;
  private lastPlaytimeChangeWallSec = 0;

  private state: SidRuntimeState = {
    hasSidLoaded: false,
    isPlaying: false,
    fileName: '',
    metadata: null,
    hvsc: null,
    currentSubtune: 1,
    totalSubtunes: 1,
    chipModelOverride: 'auto',
    clockOverride: 'auto',
    activeChipModel: 'MOS 6581',
    activeClock: 'PAL 50Hz',
    activeChipsCount: 1,
    activeSidBaseAddresses: [0xd400],
    elapsedSeconds: 0,
    durationSeconds: DEFAULT_FALLBACK_SID_DURATION_SEC,
    voiceMutes: Array(9).fill(false),
    engineEnabled: true
  };

  constructor() {
    if (typeof window !== 'undefined') {
      void restoreHvscCachesFromIndexedDB();
      onHvscCacheChange(() => {
        if (this.state.metadata) {
          const refreshed = lookupHvscForSid(this.state.metadata, this.state.currentSubtune);
          const nextDur = refreshed.activeSubtuneDurationSec ?? DEFAULT_FALLBACK_SID_DURATION_SEC;
          this.state = {
            ...this.state,
            hvsc: refreshed,
            durationSeconds: nextDur
          };
          this.notify();
        }
      });
    }
  }

  public getState(): SidRuntimeState {
    return {
      ...this.state,
      voiceMutes: [...this.state.voiceMutes],
      activeSidBaseAddresses: [...this.state.activeSidBaseAddresses]
    };
  }

  public subscribe(listener: (state: SidRuntimeState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify() {
    const snap = this.getState();
    this.listeners.forEach((cb) => {
      try { cb(snap); } catch {}
    });
  }

  public connectRecordingDestination(dest: AudioNode) {
    this.recordingDestinations.add(dest);
    const gainNode = window.ScriptNodePlayer?.getInstance?.()?._gainNode as AudioNode | undefined;
    if (gainNode) {
      this.connectedGainNode = gainNode;
      try {
        gainNode.connect(dest);
      } catch {}
    }
  }

  public disconnectRecordingDestination(dest: AudioNode) {
    this.recordingDestinations.delete(dest);
    const gainNode = (window.ScriptNodePlayer?.getInstance?.()?._gainNode as AudioNode | undefined) || this.connectedGainNode;
    if (gainNode) {
      try {
        gainNode.disconnect(dest);
      } catch {}
    }
  }

  private syncRecordingDestinationsOnGain(player: any) {
    const gainNode = player?._gainNode as AudioNode | undefined;
    if (!gainNode) return;
    if (this.connectedGainNode !== gainNode) {
      this.connectedGainNode = gainNode;
    }
    this.recordingDestinations.forEach((dest) => {
      try {
        gainNode.connect(dest);
      } catch {}
    });
  }

  private clearSeekDebounceTimer() {
    if (this.seekDebounceTimer !== null) {
      clearTimeout(this.seekDebounceTimer);
      this.seekDebounceTimer = null;
    }
  }

  private cleanupCachedVirtualFiles(keepVirtualPath?: string) {
    try {
      const cache = (window as any)._fileCache;
      const map = cache?._binaryFileMap;
      if (map && typeof map === 'object') {
        for (const key of Object.keys(map)) {
          if (key.startsWith('/tmp/aria_') && key !== keepVirtualPath) {
            delete map[key];
          }
        }
      }
    } catch {}
    try {
      const fs = this.backend?.Module;
      if (this.loadedVirtualPath && this.loadedVirtualPath !== keepVirtualPath) {
        if (fs?.FS_unlink) {
          try { fs.FS_unlink(this.loadedVirtualPath); } catch {}
        } else if (fs?.FS?.unlink) {
          try { fs.FS.unlink(this.loadedVirtualPath); } catch {}
        }
      }
    } catch {}
  }

  private async stepFramesCancellable(framesToStep: number, gen: number): Promise<boolean> {
    if (framesToStep <= 0 || !this.backend?.Module?.ccall) return true;
    const SLICE_BUDGET_MS = 8;
    let remaining = framesToStep;
    while (remaining > 0) {
      if (gen !== this.playGeneration) return false;
      const sliceStart = performance.now();
      let batch = 0;
      while (remaining > 0 && batch < 400) {
        this.backend.Module.ccall('emu_compute_audio_samples', 'number');
        remaining--;
        batch++;
        if (batch % 32 === 0 && performance.now() - sliceStart >= SLICE_BUDGET_MS) {
          break;
        }
      }
      if (remaining > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
    }
    return gen === this.playGeneration;
  }

  private async ensureScriptsLoaded(): Promise<void> {
    if (this.scriptsLoadPromise) return this.scriptsLoadPromise;
    this.scriptsLoadPromise = (async () => {
      try {
        window.WASM_SEARCH_PATH = '/websid/';
        await loadClassicScript('/websid/webaudio-player.js');
        await loadClassicScript('/websid/channelstreamer.js');
        await loadClassicScript('/websid/backend_websid.js');
      } catch (err) {
        this.scriptsLoadPromise = null;
        throw err;
      }
    })();
    return this.scriptsLoadPromise;
  }

  private async ensurePlayerInitialized(ctx: AudioContext): Promise<void> {
    if (typeof window === 'undefined') return;
    window._gPlayerAudioCtx = ctx;

    if (this.playerReady && this.backend && window.ScriptNodePlayer?.getInstance?.()) {
      return;
    }
    if (this.playerInitPromise) {
      return this.playerInitPromise;
    }

    this.playerInitPromise = (async () => {
      try {
        await this.ensureScriptsLoaded();
        window._gPlayerAudioCtx = ctx;

        const SIDAdapterCtor = resolveGlobalSymbol('SIDBackendAdapter');
        const ScriptPlayer = resolveGlobalSymbol('ScriptNodePlayer');
        const ChannelStreamerCtor = resolveGlobalSymbol('ChannelStreamer');

        if (!SIDAdapterCtor || !ScriptPlayer || !ChannelStreamerCtor) {
          throw new Error('WebSID scripts loaded without expected constructors');
        }

        if (!window.SIDBackendAdapter) window.SIDBackendAdapter = SIDAdapterCtor;
        if (!window.ScriptNodePlayer) window.ScriptNodePlayer = ScriptPlayer;
        if (!window.ChannelStreamer) window.ChannelStreamer = ChannelStreamerCtor;

        this.backend = new SIDAdapterCtor(
          C64_BASIC_ROM_B64,
          C64_CHAR_ROM_B64,
          C64_KERNAL_ROM_B64,
          undefined,
          true
        );
        this.backend.setProcessorBufSize(4096 << 1);
        this.streamer = new ChannelStreamerCtor(3, true);

        await ScriptPlayer.initialize(
          this.backend,
          () => this.handleNaturalTrackEnd(),
          [],
          false,
          this.streamer
        );

        const player = ScriptPlayer.getInstance();
        if (player) {
          player.setVolume(this.state.engineEnabled ? 0.9 : 0.001);
          this.syncRecordingDestinationsOnGain(player);
        }
        this.playerReady = true;
      } catch (err) {
        this.playerInitPromise = null;
        this.playerReady = false;
        throw err;
      }
    })();

    return this.playerInitPromise;
  }

  /**
   * Registers parsed SID metadata without necessarily starting audio yet (e.g. on import/convert preview).
   */
  public registerSidFile(arrayBuffer: ArrayBuffer, fileName: string, subtune1Based?: number): SidRuntimeState {
    const reuseExisting =
      this.currentBuffer === arrayBuffer &&
      this.state.fileName === fileName &&
      this.state.metadata !== null;

    const meta = reuseExisting ? this.state.metadata! : parseSidHeader(arrayBuffer, fileName);
    const isSameTune =
      this.state.hasSidLoaded &&
      this.state.metadata?.md5 === meta.md5 &&
      this.state.fileName === fileName;

    if (this.currentBuffer !== arrayBuffer) {
      this.currentBuffer = arrayBuffer.slice(0);
    }

    const sub = Math.max(
      1,
      Math.min(meta.songs, subtune1Based || (isSameTune ? this.state.currentSubtune : meta.startSong) || 1)
    );
    const hvsc = lookupHvscForSid(meta, sub);
    const durationSec = hvsc.activeSubtuneDurationSec ?? DEFAULT_FALLBACK_SID_DURATION_SEC;

    const addrs = [0xd400];
    if (meta.secondSIDAddress) addrs.push(meta.secondSIDAddress);
    if (meta.thirdSIDAddress) addrs.push(meta.thirdSIDAddress);

    const chipOverride = isSameTune ? this.state.chipModelOverride : 'auto';
    const clockOverride = isSameTune ? this.state.clockOverride : 'auto';
    const use6581 =
      chipOverride === '6581' ? true : chipOverride === '8580' ? false : meta.defaultIs6581;
    const useNtsc =
      clockOverride === 'ntsc' ? true : clockOverride === 'pal' ? false : meta.isNtscDefault;

    if (!isSameTune) {
      this.seekBaseSeconds = 0;
      this.loadedBufferSignature = null;
      this.loadedVirtualPath = null;
      this.loadedSubtune = null;
      this.pendingSeekReload = true;
    }

    this.state = {
      ...this.state,
      hasSidLoaded: true,
      fileName,
      metadata: meta,
      hvsc,
      currentSubtune: sub,
      totalSubtunes: meta.songs,
      chipModelOverride: chipOverride,
      clockOverride: clockOverride,
      activeChipModel: use6581 ? 'MOS 6581' : 'MOS 8580',
      activeClock: useNtsc ? 'NTSC 60Hz' : 'PAL 50Hz',
      activeChipsCount: meta.chipCount,
      activeSidBaseAddresses: addrs,
      elapsedSeconds: isSameTune ? this.state.elapsedSeconds : 0,
      durationSeconds: durationSec
    };
    this.notify();
    return this.getState();
  }

  public clearLoadedSid() {
    this.playGeneration++;
    this.clearSeekDebounceTimer();
    this.stop();
    this.cleanupCachedVirtualFiles();
    this.currentBuffer = null;
    this.loadedBufferSignature = null;
    this.loadedVirtualPath = null;
    this.loadedSubtune = null;
    this.pendingSeekReload = false;
    this.seekBaseSeconds = 0;
    this.state = {
      ...this.state,
      hasSidLoaded: false,
      isPlaying: false,
      fileName: '',
      metadata: null,
      hvsc: null,
      currentSubtune: 1,
      totalSubtunes: 1,
      chipModelOverride: 'auto',
      clockOverride: 'auto',
      activeChipModel: 'MOS 6581',
      activeClock: 'PAL 50Hz',
      activeChipsCount: 1,
      activeSidBaseAddresses: [0xd400],
      elapsedSeconds: 0,
      durationSeconds: DEFAULT_FALLBACK_SID_DURATION_SEC
    };
    this.notify();
  }

  public async playSid(
    ctx: AudioContext,
    arrayBuffer?: ArrayBuffer,
    fileName?: string,
    options?: {
      subtune1Based?: number;
      seekSeconds?: number;
      channels?: Channel[];
      onSongEnded?: () => void;
    }
  ): Promise<boolean> {
    this.clearSeekDebounceTimer();
    const gen = ++this.playGeneration;

    if (options?.onSongEnded) {
      this.onSongEndedCallback = options.onSongEnded;
    }
    if (options?.channels) {
      this.lastChannelsSnapshot = options.channels;
    }

    const nameToUse = fileName || this.state.fileName || 'tune.sid';
    if (arrayBuffer && arrayBuffer !== this.currentBuffer) {
      this.currentBuffer = arrayBuffer.slice(0);
    }
    const bufToUse = this.currentBuffer;
    if (!bufToUse) return false;

    const incomingMeta =
      this.state.metadata && this.state.fileName === nameToUse && (!arrayBuffer || arrayBuffer === this.currentBuffer)
        ? this.state.metadata
        : parseSidHeader(bufToUse, nameToUse);
    const incomingSig = `${incomingMeta.md5}:${bufToUse.byteLength}:${nameToUse}`;
    const isNewFile =
      !this.state.metadata ||
      this.state.metadata.md5 !== incomingMeta.md5 ||
      this.state.fileName !== nameToUse;

    if (isNewFile) {
      this.registerSidFile(bufToUse, nameToUse, options?.subtune1Based);
    } else if (options?.subtune1Based && options.subtune1Based !== this.state.currentSubtune) {
      return this.setSubtune(options.subtune1Based, ctx);
    }

    if (ctx.state === 'suspended') {
      try { await ctx.resume(); } catch {}
    }

    await this.ensurePlayerInitialized(ctx);
    if (gen !== this.playGeneration) return false;

    const ScriptPlayer = window.ScriptNodePlayer;
    const player = ScriptPlayer?.getInstance?.();
    if (!player || !this.backend) return false;
    this.syncRecordingDestinationsOnGain(player);

    this.endedLock = false;
    const meta = this.state.metadata!;
    const targetSub = Math.max(1, Math.min(meta.songs, options?.subtune1Based || this.state.currentSubtune || meta.startSong));
    const currentPausedElapsed = this.state.elapsedSeconds || this.seekBaseSeconds || 0;
    const targetSeek = Math.max(0, options?.seekSeconds ?? currentPausedElapsed);

    // Fast-path clean resume when the exact same SID file + subtune is already loaded and paused (without explicit seek jump)
    const canResumeInPlace =
      this.loadedBufferSignature === incomingSig &&
      this.loadedSubtune === targetSub &&
      !this.pendingSeekReload &&
      Math.abs(targetSeek - currentPausedElapsed) < 0.35 &&
      Boolean(player.getSongInfo?.());

    if (canResumeInPlace) {
      this.applyChipAndClockSettings();
      if (this.lastChannelsSnapshot.length > 0) {
        this.syncChannelStates(this.lastChannelsSnapshot);
      } else {
        this.applyVoiceMutesToBackend();
      }
      player.setVolume(this.state.engineEnabled ? 0.9 : 0.001);
      try {
        player.resume();
        if (player.isPaused?.()) {
          player.play();
        }
      } catch {}

      this.state = {
        ...this.state,
        isPlaying: true
      };
      this.startProgressPoll();
      this.notify();
      return true;
    }

    // Pause first cleanly before loading/seeking track
    try { player.pause(); } catch {}

    const safeFileName = nameToUse.split(/[/\\]/).pop() || 'tune.sid';
    const ext = (safeFileName.match(/\.(sid|mus|str)$/i)?.[0] || '.sid').toLowerCase();
    const virtualPath = `/tmp/aria_active_tune${ext}`;

    // Skip re-uploading identical bytes into MemFS & FileCache when seeking or changing subtune
    const alreadyCachedInMemFs =
      this.loadedBufferSignature === incomingSig &&
      this.loadedVirtualPath === virtualPath &&
      Boolean((window as any)._fileCache?.getFile?.(virtualPath));

    if (!alreadyCachedInMemFs) {
      this.cleanupCachedVirtualFiles(virtualPath);
      await ScriptPlayer.loadFileData([
        { xname: virtualPath, fileBuffer: bufToUse }
      ]);
      if (gen !== this.playGeneration) return false;
      this.loadedVirtualPath = virtualPath;
    }

    const hvsc = lookupHvscForSid(meta, targetSub);
    const durSec = hvsc.activeSubtuneDurationSec ?? DEFAULT_FALLBACK_SID_DURATION_SEC;

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error(`WebSID load timed out for ${safeFileName}`));
        }
      }, 10000);

      ScriptPlayer.loadMusicFromURL(
        virtualPath,
        {
          track: targetSub - 1, // WebSID emu_set_subsong uses 0-based index
          traceSID: true
        },
        (err: any) => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            reject(new Error(typeof err === 'string' ? err : `WebSID failed loading ${safeFileName}`));
          }
        }
      ).then(() => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve();
        }
      }, (err: any) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
      });
    });

    if (gen !== this.playGeneration) {
      try { player.pause(); } catch {}
      return false;
    }

    // Query detected SID count & base addresses from emulator
    const emuChips = Math.max(1, Math.min(3, this.backend.countSIDs?.() || meta.chipCount)) as 1 | 2 | 3;
    const addrs: number[] = [];
    for (let s = 0; s < emuChips; s++) {
      const base = this.backend.getSIDBaseAddr?.(s);
      if (base) addrs.push(base);
    }

    // Apply stereo panning across 1SID / 2SID / 3SID
    this.applyDefaultStereoPanning(emuChips);

    // Apply chip model & clock overrides (or header defaults)
    this.applyChipAndClockSettings();

    // Non-blocking cancellable frame-step if seeking > 0.2s
    if (targetSeek > 0.2) {
      player.setVolume(0.001);
      const nativeMaxMs = Number(this.backend.getMaxPlaybackPosition?.() || 0);
      if (nativeMaxMs > 0) {
        try {
          player.seekPlaybackPosition(Math.min(nativeMaxMs, Math.round(targetSeek * 1000)));
        } catch {}
      } else {
        const fps = this.state.activeClock === 'NTSC 60Hz' ? 60 : 50;
        const framesToStep = Math.min(18000, Math.round(targetSeek * fps));
        const completed = await this.stepFramesCancellable(framesToStep, gen);
        if (!completed) {
          try { player.pause(); } catch {}
          return false;
        }
      }
      this.seekBaseSeconds = targetSeek;
    } else {
      this.seekBaseSeconds = targetSeek;
    }

    // Re-apply mute/solo & pan masks across active voices
    if (this.lastChannelsSnapshot.length > 0) {
      this.syncChannelStates(this.lastChannelsSnapshot);
    } else {
      this.applyVoiceMutesToBackend();
    }

    this.loadedBufferSignature = incomingSig;
    this.loadedSubtune = targetSub;
    this.pendingSeekReload = false;

    this.syncRecordingDestinationsOnGain(player);
    player.setVolume(this.state.engineEnabled ? 0.9 : 0.001);
    player.play();
    this.lastPlaytimeSample = -1;
    this.lastPlaytimeChangeWallSec = performance.now() / 1000;

    this.state = {
      ...this.state,
      isPlaying: true,
      currentSubtune: targetSub,
      hvsc,
      activeChipsCount: emuChips,
      activeSidBaseAddresses: addrs.length > 0 ? addrs : this.state.activeSidBaseAddresses,
      elapsedSeconds: this.seekBaseSeconds,
      durationSeconds: durSec
    };
    this.startProgressPoll();
    this.notify();
    return true;
  }

  public pause() {
    this.playGeneration++;
    this.clearSeekDebounceTimer();
    let nextElapsed = this.state.elapsedSeconds;
    try {
      const player = window.ScriptNodePlayer?.getInstance();
      if (player) {
        const curPlaytime = Number(player.getCurrentPlaytime?.() || 0);
        if (this.state.isPlaying && isFinite(curPlaytime) && curPlaytime >= 0) {
          nextElapsed = Math.min(this.state.durationSeconds, this.seekBaseSeconds + curPlaytime);
        }
        player.pause();
      }
    } catch {}
    this.stopProgressPoll();
    this.lastPlaytimeSample = -1;
    if (this.state.isPlaying) {
      this.state = {
        ...this.state,
        isPlaying: false,
        elapsedSeconds: nextElapsed
      };
      this.notify();
    }
  }

  public async resume(ctx: AudioContext): Promise<void> {
    if (!this.currentBuffer) return;
    await this.playSid(ctx, undefined, this.state.fileName, {
      subtune1Based: this.state.currentSubtune,
      seekSeconds: this.pendingSeekReload ? this.seekBaseSeconds : undefined,
      channels: this.lastChannelsSnapshot
    });
  }

  public stop() {
    this.playGeneration++;
    this.clearSeekDebounceTimer();
    try {
      const player = window.ScriptNodePlayer?.getInstance();
      if (player) {
        player.pause();
      }
    } catch {}
    this.stopProgressPoll();
    this.seekBaseSeconds = 0;
    this.pendingSeekReload = true;
    if (this.state.isPlaying || this.state.elapsedSeconds !== 0) {
      this.state = {
        ...this.state,
        isPlaying: false,
        elapsedSeconds: 0
      };
      this.notify();
    }
  }

  public async seekSeconds(targetSeconds: number, ctx?: AudioContext): Promise<void> {
    const clamped = Math.max(0, Math.min(Math.max(1, this.state.durationSeconds - 0.1), targetSeconds));
    this.clearSeekDebounceTimer();
    // Cancel any in-flight seek/step immediately so timeline dragging stays at 60fps
    this.playGeneration++;
    this.seekBaseSeconds = clamped;
    this.lastPlaytimeSample = -1;
    this.lastPlaytimeChangeWallSec = performance.now() / 1000;
    this.pendingSeekReload = true;
    this.state = { ...this.state, elapsedSeconds: clamped };
    this.notify();

    if (this.state.isPlaying && this.currentBuffer && ctx) {
      this.seekDebounceTimer = setTimeout(() => {
        this.seekDebounceTimer = null;
        if (!this.state.isPlaying || !this.currentBuffer) return;
        void this.playSid(ctx, undefined, this.state.fileName, {
          subtune1Based: this.state.currentSubtune,
          seekSeconds: clamped,
          channels: this.lastChannelsSnapshot
        });
      }, 110);
    }
  }

  public async setSubtune(subtune1Based: number, ctx?: AudioContext): Promise<boolean> {
    if (!this.state.metadata) return false;
    this.clearSeekDebounceTimer();
    const clamped = Math.max(1, Math.min(this.state.metadata.songs, subtune1Based));
    const hvsc = lookupHvscForSid(this.state.metadata, clamped);
    const durSec = hvsc.activeSubtuneDurationSec ?? DEFAULT_FALLBACK_SID_DURATION_SEC;

    this.seekBaseSeconds = 0;
    this.pendingSeekReload = true;
    this.loadedSubtune = null;
    this.state = {
      ...this.state,
      currentSubtune: clamped,
      hvsc,
      elapsedSeconds: 0,
      durationSeconds: durSec
    };
    this.notify();

    if (this.currentBuffer && ctx) {
      if (this.state.isPlaying) {
        return this.playSid(ctx, undefined, this.state.fileName, {
          subtune1Based: clamped,
          seekSeconds: 0,
          channels: this.lastChannelsSnapshot
        });
      }
    }
    return true;
  }

  public setChipModelOverride(override: SidChipOverride) {
    const meta = this.state.metadata;
    const use6581 =
      override === '6581'
        ? true
        : override === '8580'
          ? false
          : meta
            ? meta.defaultIs6581
            : true;

    if (this.backend?.isAdapterReady?.()) {
      try {
        this.backend.setSID6581(use6581 ? 1 : 0);
      } catch {}
    }

    this.state = {
      ...this.state,
      chipModelOverride: override,
      activeChipModel: use6581 ? 'MOS 6581' : 'MOS 8580'
    };
    this.notify();
  }

  public setClockOverride(override: SidClockOverride) {
    const meta = this.state.metadata;
    const useNtsc =
      override === 'ntsc'
        ? true
        : override === 'pal'
          ? false
          : meta
            ? meta.isNtscDefault
            : false;

    if (this.backend?.isAdapterReady?.()) {
      try {
        this.backend.setNTSC(useNtsc ? 1 : 0);
      } catch {}
    }

    this.state = {
      ...this.state,
      clockOverride: override,
      activeClock: useNtsc ? 'NTSC 60Hz' : 'PAL 50Hz'
    };
    this.notify();
  }

  public setEngineEnabled(enabled: boolean) {
    this.state = { ...this.state, engineEnabled: enabled };
    try {
      const player = window.ScriptNodePlayer?.getInstance();
      if (player) {
        player.setVolume(enabled ? 0.9 : 0.001);
      }
    } catch {}
    this.notify();
  }

  /**
   * Sync Aria48 Channel mute/solo/enable/pan state (CH 01..09) into WebSID per-voice controls.
   */
  public syncChannelStates(channels: Channel[]) {
    this.lastChannelsSnapshot = channels;
    const relevant = channels.slice(0, 9);
    const anySolo = relevant.some((c) => c.enabled && c.solo);

    const nextMutes = relevant.map((ch) => {
      return !ch.enabled || ch.mute || (anySolo && !ch.solo);
    });

    this.state = {
      ...this.state,
      voiceMutes: nextMutes
    };
    this.applyVoiceMutesToBackend();

    if (this.backend?.isAdapterReady?.()) {
      for (let i = 0; i < relevant.length; i++) {
        const sidIdx = Math.floor(i / 3);
        const voiceIdx = i % 3;
        const panNorm = Math.max(0, Math.min(1, (relevant[i]?.pan ?? 50) / 100));
        try {
          this.backend.setPanning?.(sidIdx, voiceIdx, panNorm);
        } catch {}
      }
    }
    this.notify();
  }

  private applyVoiceMutesToBackend() {
    if (!this.backend?.isAdapterReady?.()) return;
    for (let i = 0; i < 9; i++) {
      const sidIdx = Math.floor(i / 3);
      const voiceIdx = i % 3;
      const on = this.state.voiceMutes[i] ? 0 : 1;
      try {
        this.backend.enableVoice?.(sidIdx, voiceIdx, on);
      } catch {}
    }
  }

  private applyChipAndClockSettings() {
    if (!this.backend?.isAdapterReady?.()) return;
    const meta = this.state.metadata;
    const use6581 =
      this.state.chipModelOverride === '6581'
        ? true
        : this.state.chipModelOverride === '8580'
          ? false
          : meta
            ? meta.defaultIs6581
            : true;

    const useNtsc =
      this.state.clockOverride === 'ntsc'
        ? true
        : this.state.clockOverride === 'pal'
          ? false
          : meta
            ? meta.isNtscDefault
            : false;

    try {
      this.backend.setSID6581?.(use6581 ? 1 : 0);
      this.backend.setNTSC?.(useNtsc ? 1 : 0);
    } catch {}

    this.state = {
      ...this.state,
      activeChipModel: use6581 ? 'MOS 6581' : 'MOS 8580',
      activeClock: useNtsc ? 'NTSC 60Hz' : 'PAL 50Hz'
    };
  }

  private applyDefaultStereoPanning(chipCount: number) {
    if (!this.backend?.isAdapterReady?.()) return;
    try {
      this.backend.setStereoLevel?.(24576);
      if (chipCount === 1) {
        this.backend.setPanning?.(0, 0, 0.5);
        this.backend.setPanning?.(0, 1, 0.35);
        this.backend.setPanning?.(0, 2, 0.65);
      } else if (chipCount === 2) {
        // 2SID stereo separation: SID1 Left, SID2 Right
        this.backend.setPanning?.(0, 0, 0.25);
        this.backend.setPanning?.(0, 1, 0.30);
        this.backend.setPanning?.(0, 2, 0.20);
        this.backend.setPanning?.(1, 0, 0.75);
        this.backend.setPanning?.(1, 1, 0.70);
        this.backend.setPanning?.(1, 2, 0.80);
      } else if (chipCount >= 3) {
        // 3SID L / C / R
        this.backend.setPanning?.(0, 0, 0.18);
        this.backend.setPanning?.(0, 1, 0.22);
        this.backend.setPanning?.(0, 2, 0.25);
        this.backend.setPanning?.(1, 0, 0.50);
        this.backend.setPanning?.(1, 1, 0.45);
        this.backend.setPanning?.(1, 2, 0.55);
        this.backend.setPanning?.(2, 0, 0.82);
        this.backend.setPanning?.(2, 1, 0.78);
        this.backend.setPanning?.(2, 2, 0.75);
      }
    } catch {}
  }

  /**
   * Reads real-time per-voice audio waveform samples from WebSID's ChannelStreamer
   * for channels CH 01..09 (mapped to SID1 V1..V3, SID2 V1..V3, SID3 V1..V3).
   */
  public getVoiceScopeSamples(channelIndex0Based: number, targetBuf: Float32Array): {
    hasData: boolean;
    peak: number;
    sumSq: number;
  } {
    if (
      !this.state.isPlaying ||
      !this.state.hasSidLoaded ||
      !this.state.engineEnabled ||
      !this.streamer ||
      channelIndex0Based < 0 ||
      channelIndex0Based >= 9
    ) {
      return { hasData: false, peak: 0, sumSq: 0 };
    }

    const activeVoicesMax = this.state.activeChipsCount * 3;
    if (channelIndex0Based >= activeVoicesMax || this.state.voiceMutes[channelIndex0Based]) {
      return { hasData: false, peak: 0, sumSq: 0 };
    }

    const sidIdx = Math.floor(channelIndex0Based / 3);
    const voiceIdx = channelIndex0Based % 3;
    // Adapter.cpp allocates 4 trace streams per SID chip (0=V1, 1=V2, 2=V3, 3=Digi)
    const traceStreamIdx = sidIdx * 4 + voiceIdx;

    try {
      const numStreams = Number(this.streamer.getNumStreams?.() || 0);
      if (traceStreamIdx >= numStreams) {
        return { hasData: false, peak: 0, sumSq: 0 };
      }

      const raw = this.streamer.getData?.(traceStreamIdx) as Float32Array | undefined;
      if (!raw || raw.length === 0) {
        return { hasData: false, peak: 0, sumSq: 0 };
      }

      const copyLen = Math.min(targetBuf.length, raw.length);
      let peak = 0;
      let sumSq = 0;
      const step = raw.length > targetBuf.length ? raw.length / targetBuf.length : 1;

      for (let i = 0; i < copyLen; i++) {
        const srcIdx = Math.min(raw.length - 1, Math.floor(i * step));
        const val = raw[srcIdx] || 0;
        targetBuf[i] = val;
        const abs = Math.abs(val);
        if (abs > peak) peak = abs;
        sumSq += abs * abs;
      }
      if (copyLen < targetBuf.length) {
        targetBuf.fill(0, copyLen);
      }

      return {
        hasData: peak > 0.0005,
        peak,
        sumSq
      };
    } catch {
      return { hasData: false, peak: 0, sumSq: 0 };
    }
  }

  /**
   * Reads live SID hardware frequency & gate registers for all active voices (CH 01..09)
   * synchronized with the WebSID ticker so PianoView keys track real-time pitch & slides.
   */
  public getVoiceNoteStates(): SidVoiceNoteState[] {
    if (!this.state.hasSidLoaded || !this.backend?.isAdapterReady?.()) {
      return [];
    }
    const chipCount = Math.max(1, Math.min(3, this.state.activeChipsCount || 1));
    const totalVoices = chipCount * 3;
    const clockHz = this.state.activeClock === 'NTSC 60Hz' ? 1022727 : 985248;
    const states: SidVoiceNoteState[] = [];

    for (let v = 0; v < totalVoices; v++) {
      const sidIdx = Math.floor(v / 3);
      const voiceIdx = v % 3;
      const muted = Boolean(this.state.voiceMutes[v]);
      const baseReg = voiceIdx * 7;
      let fLo = 0;
      let fHi = 0;
      let ctrl = 0;
      try {
        fLo = Number(this.backend.getSIDRegister?.(sidIdx, baseReg + 0) || 0) & 0xff;
        fHi = Number(this.backend.getSIDRegister?.(sidIdx, baseReg + 1) || 0) & 0xff;
        ctrl = Number(this.backend.getSIDRegister?.(sidIdx, baseReg + 4) || 0) & 0xff;
      } catch {}
      const gate = (ctrl & 0x01) !== 0;
      const freq16 = fLo | (fHi << 8);
      const hz = freq16 > 0 ? (freq16 * clockHz) / 16777216 : 0;
      const rawMidi = hz > 12 ? 69 + 12 * Math.log2(hz / 440) : 0;
      const midiNote = rawMidi >= 12 && rawMidi <= 120 ? rawMidi : 0;
      const active = gate && !muted && midiNote > 0;

      states.push({
        voice: v,
        sidIdx,
        voiceIdx,
        active,
        muted,
        midiNote,
        hz,
        ctrl
      });
    }
    return states;
  }

  public getProgress(): {
    playing: boolean;
    elapsedSeconds: number;
    durationSeconds: number;
    ratio: number;
  } {
    let elapsed = this.seekBaseSeconds;
    if (this.state.isPlaying) {
      try {
        const player = window.ScriptNodePlayer?.getInstance();
        const pt = Number(player?.getCurrentPlaytime?.() || 0);
        if (isFinite(pt) && pt >= 0) {
          const nowWallSec = performance.now() / 1000;
          if (this.lastPlaytimeSample < 0 || Math.abs(pt - this.lastPlaytimeSample) > 1e-4) {
            this.lastPlaytimeSample = pt;
            this.lastPlaytimeChangeWallSec = nowWallSec;
            elapsed = this.seekBaseSeconds + pt;
          } else {
            // ScriptNodePlayer updates getCurrentPlaytime() in 8192-sample chunks (~185.7ms);
            // extrapolate smoothly between callbacks so Piano View glides at 60fps.
            const subBufSec = Math.max(0, Math.min(0.21, nowWallSec - this.lastPlaytimeChangeWallSec));
            elapsed = this.seekBaseSeconds + pt + subBufSec;
          }
        }
      } catch {}
    }
    const dur = Math.max(1, this.state.durationSeconds || DEFAULT_FALLBACK_SID_DURATION_SEC);
    const safeElapsed = Math.max(0, elapsed);
    const effectiveDur = Math.max(dur, safeElapsed);
    return {
      playing: this.state.isPlaying,
      elapsedSeconds: safeElapsed,
      durationSeconds: effectiveDur,
      ratio: Math.max(0, Math.min(1, safeElapsed / effectiveDur))
    };
  }

  private startProgressPoll() {
    this.stopProgressPoll();
    this.playPollTimer = setInterval(() => {
      if (!this.state.isPlaying) return;
      const prog = this.getProgress();
      if (prog.elapsedSeconds >= prog.durationSeconds - 0.05) {
        this.handleNaturalTrackEnd();
      }
    }, 250);
  }

  private stopProgressPoll() {
    if (this.playPollTimer) {
      clearInterval(this.playPollTimer);
      this.playPollTimer = null;
    }
  }

  private handleNaturalTrackEnd() {
    if (this.endedLock || !this.state.isPlaying) return;
    this.endedLock = true;

    const total = this.state.totalSubtunes;
    const cur = this.state.currentSubtune;

    if (cur < total && this.currentBuffer && window._gPlayerAudioCtx) {
      const nextSub = cur + 1;
      void this.playSid(window._gPlayerAudioCtx, this.currentBuffer, this.state.fileName, {
        subtune1Based: nextSub,
        seekSeconds: 0,
        channels: this.lastChannelsSnapshot
      });
      return;
    }

    this.stop();
    this.onSongEndedCallback?.();
  }

  /**
   * Renders a Commodore 64 SID (.sid/.mus) tune completely offline using WebSID WASM
   * with full multi-SID (1SID/2SID/3SID), 6581/8580, PAL/NTSC, subtune, mute/solo,
   * and per-voice trace oscilloscope signals. Snapshot/restores any live SID state.
   */
  public async renderOfflineAudio(options: {
    buffer: ArrayBuffer;
    fileName?: string;
    subtune1Based?: number;
    chipOverride?: SidChipOverride;
    clockOverride?: SidClockOverride;
    tempoScale?: number;
    sampleRate?: number;
    targetDurationSeconds?: number;
    knownDurationSeconds?: number;
    channels?: Channel[];
    scopeStride?: number;
    audioContext?: AudioContext | null;
    onProgress?: (pct: number, stage: string) => void;
    signal?: AbortSignal;
  }): Promise<{
    left: Float32Array;
    right: Float32Array;
    sampleRate: number;
    durationSeconds: number;
    channelSignals: Float32Array[];
    channelSignalSampleRate: number;
    channelLabels: string[];
  }> {
    const fileName = options.fileName || 'tune.sid';
    const targetSr = Math.max(22050, Math.min(96000, Math.round(options.sampleRate || 44100)));
    const tempoScale = Math.max(0.25, Math.min(4.0, options.tempoScale || 1.0));
    const meta = parseSidHeader(options.buffer, fileName);
    const sub = Math.max(1, Math.min(meta.songs, options.subtune1Based || meta.startSong || 1));
    const hvsc = lookupHvscForSid(meta, sub);
    const baseDur =
      hvsc.activeSubtuneDurationSec ??
      (options.knownDurationSeconds && options.knownDurationSeconds > 0.5
        ? options.knownDurationSeconds
        : DEFAULT_FALLBACK_SID_DURATION_SEC);
    const fullSongDur = Math.max(1, baseDur / tempoScale);
    const finalDur =
      options.targetDurationSeconds && options.targetDurationSeconds > 0
        ? Math.max(0.5, options.targetDurationSeconds)
        : fullSongDur;

    const totalOutSamples = Math.max(1, Math.floor(finalDur * targetSr));
    const scopeStride = options.scopeStride && options.scopeStride > 0 ? Math.floor(options.scopeStride) : 0;
    const scopeRate = scopeStride > 0 ? targetSr / scopeStride : targetSr;
    const scopeSamples = scopeStride > 0 ? Math.max(1, Math.ceil(totalOutSamples / scopeStride)) : 0;

    let ctx = options.audioContext || window._gPlayerAudioCtx || null;
    let createdTempCtx = false;
    if (!ctx && typeof window !== 'undefined') {
      const CtxCtor = window.AudioContext || (window as any).webkitAudioContext;
      if (CtxCtor) {
        ctx = new CtxCtor();
        createdTempCtx = true;
      }
    }
    if (!ctx) {
      throw new Error('WebAudio context unavailable to initialize WebSID offline engine');
    }

    // Snapshot live state so offline export does not lose playback or settings
    this.playGeneration++;
    this.clearSeekDebounceTimer();
    const wasPlaying = this.state.isPlaying;
    const prevBuffer = this.currentBuffer;
    const prevFileName = this.state.fileName;
    const prevSubtune = this.state.currentSubtune;
    const prevElapsed = this.getProgress().elapsedSeconds;
    const prevChipOverride = this.state.chipModelOverride;
    const prevClockOverride = this.state.clockOverride;
    const prevChannels = [...this.lastChannelsSnapshot];
    const prevEngineEnabled = this.state.engineEnabled;

    if (wasPlaying) {
      this.pause();
    } else {
      this.stopProgressPoll();
    }

    await this.ensurePlayerInitialized(ctx);
    const ScriptPlayer = window.ScriptNodePlayer;
    const player = ScriptPlayer?.getInstance?.();
    if (!ScriptPlayer || !player || !this.backend?.Module) {
      if (createdTempCtx) {
        try { await ctx.close(); } catch {}
      }
      throw new Error('WebSID WASM runtime could not be initialized for offline export');
    }

    try { player.pause(); } catch {}
    try { player.setVolume(0); } catch {}

    const safeFileName = fileName.split(/[/\\]/).pop() || 'tune.sid';
    const ext = (safeFileName.match(/\.(sid|mus|str)$/i)?.[0] || '.sid').toLowerCase();
    const offlinePath = `/tmp/aria_offline_tune${ext}`;

    const loadIntoWebSid = async () => {
      await ScriptPlayer.loadFileData([{ xname: offlinePath, fileBuffer: options.buffer.slice(0) }]);
      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            reject(new Error(`WebSID offline load timed out for ${safeFileName}`));
          }
        }, 10000);
        ScriptPlayer.loadMusicFromURL(
          offlinePath,
          { track: sub - 1, traceSID: true },
          (err: any) => {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              reject(new Error(typeof err === 'string' ? err : `WebSID failed loading ${safeFileName}`));
            }
          }
        ).then(
          () => {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              resolve();
            }
          },
          (err: any) => {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              reject(err);
            }
          }
        );
      });

      const emuChips = Math.max(1, Math.min(3, this.backend.countSIDs?.() || meta.chipCount)) as 1 | 2 | 3;
      this.applyDefaultStereoPanning(emuChips);

      const chipOv = options.chipOverride || 'auto';
      const use6581 = chipOv === '6581' ? true : chipOv === '8580' ? false : meta.defaultIs6581;
      const clockOv = options.clockOverride || 'auto';
      const useNtsc = clockOv === 'ntsc' ? true : clockOv === 'pal' ? false : meta.isNtscDefault;
      try {
        this.backend.setSID6581?.(use6581 ? 1 : 0);
        this.backend.setNTSC?.(useNtsc ? 1 : 0);
      } catch {}

      const chList = options.channels || [];
      const relevant = chList.slice(0, 9);
      const anySolo = relevant.some((c) => c.enabled !== false && Boolean(c.solo));
      for (let i = 0; i < 9; i++) {
        const sidIdx = Math.floor(i / 3);
        const voiceIdx = i % 3;
        const ch = i < relevant.length ? relevant[i] : undefined;
        const muted = ch ? !ch.enabled || Boolean(ch.mute) || (anySolo && !ch.solo) : anySolo;
        try {
          this.backend.enableVoice?.(sidIdx, voiceIdx, muted ? 0 : 1);
          if (ch) {
            const panNorm = Math.max(0, Math.min(1, (ch.pan ?? 50) / 100));
            this.backend.setPanning?.(sidIdx, voiceIdx, panNorm);
          }
        } catch {}
      }
      return emuChips;
    };

    try {
      const emuChips = await loadIntoWebSid();
      const Mod = this.backend.Module;
      const inputSr = Math.max(22050, Math.min(192000, Number(Mod.ccall('emu_get_sample_rate', 'number') || 44100)));
      const stepRatio = (inputSr / targetSr) * tempoScale;

      const outL = new Float32Array(totalOutSamples);
      const outR = new Float32Array(totalOutSamples);
      const channelSignals = Array.from({ length: 16 }, () => new Float32Array(scopeSamples));
      const activeVoicesMax = Math.min(9, emuChips * 3);

      const channelLabels = Array.from({ length: 16 }, (_, idx) => {
        if (idx < activeVoicesMax) {
          const sidNum = Math.floor(idx / 3) + 1;
          const voiceNum = (idx % 3) + 1;
          return options.channels?.[idx]?.chip || `SID${sidNum} V${voiceNum}`;
        }
        return options.channels?.[idx]?.chip || `CH ${String(idx + 1).padStart(2, '0')}`;
      });

      const voiceMutedMask = new Uint8Array(9);
      if (options.channels && options.channels.length > 0) {
        const relevant = options.channels.slice(0, 9);
        const anySolo = relevant.some((c) => c.enabled !== false && Boolean(c.solo));
        for (let i = 0; i < 9; i++) {
          const ch = relevant[i];
          voiceMutedMask[i] = ch && (!ch.enabled || ch.mute || (anySolo && !ch.solo)) ? 1 : 0;
        }
      }

      // Compute chunks incrementally and linearly resample to targetSr * tempoScale
      let curL = new Float32Array(0);
      let curR = new Float32Array(0);
      const curVoices = Array.from({ length: 9 }, () => new Float32Array(0));
      let curLen = 0;
      let prevEndL = 0;
      let prevEndR = 0;
      const prevEndVoice = new Float32Array(9);
      let inCursor = 0;

      const pumpNextSidBlock = async (): Promise<boolean> => {
        if (curLen > 0) {
          prevEndL = curL[curLen - 1];
          prevEndR = curR[curLen - 1];
          for (let v = 0; v < activeVoicesMax; v++) {
            prevEndVoice[v] = curVoices[v][curLen - 1] || 0;
          }
        }
        const endedRc = Number(Mod.ccall('emu_compute_audio_samples', 'number') || 0);
        if (endedRc > 0) {
          await loadIntoWebSid();
          const rc2 = Number(Mod.ccall('emu_compute_audio_samples', 'number') || 0);
          if (rc2 > 0) return false;
        }
        const frames = Math.max(0, Number(Mod.ccall('emu_get_audio_buffer_length', 'number') || 0));
        const bufPtr = Number(Mod.ccall('emu_get_audio_buffer', 'number') || 0);
        if (frames <= 0 || !bufPtr || !Mod.HEAP16) return false;

        if (curL.length < frames) {
          curL = new Float32Array(frames);
          curR = new Float32Array(frames);
          for (let v = 0; v < 9; v++) {
            curVoices[v] = new Float32Array(frames);
          }
        }
        const heap16 = Mod.HEAP16 as Int16Array;
        const base16 = bufPtr >> 1;
        for (let f = 0; f < frames; f++) {
          curL[f] = heap16[base16 + f * 2] / 32768;
          curR[f] = heap16[base16 + f * 2 + 1] / 32768;
        }

        const numTraces = Number(Mod.ccall('emu_number_trace_streams', 'number') || 0);
        if (numTraces > 0 && scopeStride > 0 && Mod.HEAP32) {
          const traceArrPtr = Number(Mod.ccall('emu_get_trace_streams', 'number') || 0);
          if (traceArrPtr) {
            const ptrBase32 = traceArrPtr >> 2;
            for (let v = 0; v < activeVoicesMax; v++) {
              if (voiceMutedMask[v]) {
                curVoices[v].fill(0, 0, frames);
                continue;
              }
              const traceIdx = Math.floor(v / 3) * 4 + (v % 3);
              if (traceIdx < numTraces) {
                const tPtr16 = (Mod.HEAP32[ptrBase32 + traceIdx] || 0) >> 1;
                if (tPtr16 > 0) {
                  const dst = curVoices[v];
                  for (let f = 0; f < frames; f++) {
                    dst[f] = heap16[tPtr16 + f] / 32768;
                  }
                } else {
                  curVoices[v].fill(0, 0, frames);
                }
              }
            }
          }
        }

        curLen = frames;
        inCursor = 0;
        return true;
      };

      const okFirst = await pumpNextSidBlock();
      if (!okFirst) {
        throw new Error(`WebSID produced no audio samples for "${fileName}"`);
      }

      const chunkSamples = 22050;
      for (let outIdx = 0; outIdx < totalOutSamples; outIdx++) {
        if (outIdx > 0 && outIdx % chunkSamples === 0) {
          if (options.signal?.aborted) {
            throw new DOMException('Export cancelled', 'AbortError');
          }
          options.onProgress?.(
            Math.min(99, Math.round((outIdx / totalOutSamples) * 100)),
            'Synthesizing C64 SID WASM offline'
          );
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
        }

        while (inCursor >= curLen) {
          inCursor -= curLen;
          const got = await pumpNextSidBlock();
          if (!got) {
            inCursor = Math.max(0, curLen - 1);
            break;
          }
        }

        const i0 = Math.floor(inCursor);
        const frac = inCursor - i0;
        const i1 = i0 + 1;

        const l0 = curL[i0];
        const l1 = i1 < curLen ? curL[i1] : curL[curLen - 1];
        const r0 = curR[i0];
        const r1 = i1 < curLen ? curR[i1] : curR[curLen - 1];
        const sL = inCursor < 0 ? prevEndL + (inCursor + 1) * (curL[0] - prevEndL) : l0 + frac * (l1 - l0);
        const sR = inCursor < 0 ? prevEndR + (inCursor + 1) * (curR[0] - prevEndR) : r0 + frac * (r1 - r0);
        outL[outIdx] = sL;
        outR[outIdx] = sR;

        if (scopeStride > 0 && outIdx % scopeStride === 0) {
          const si = (outIdx / scopeStride) | 0;
          if (si < scopeSamples) {
            for (let v = 0; v < activeVoicesMax; v++) {
              if (voiceMutedMask[v]) continue;
              const vBuf = curVoices[v];
              const v0 = vBuf[i0] || 0;
              const v1 = i1 < curLen ? vBuf[i1] || 0 : vBuf[curLen - 1] || 0;
              const sv = inCursor < 0 ? prevEndVoice[v] + (inCursor + 1) * ((vBuf[0] || 0) - prevEndVoice[v]) : v0 + frac * (v1 - v0);
              channelSignals[v][si] = Math.max(-1, Math.min(1, sv));
            }
          }
        }

        inCursor += stepRatio;
      }

      for (let i = 0; i < totalOutSamples; i++) {
        const lv = outL[i];
        if (lv > 0.95 || lv < -0.95) outL[i] = Math.tanh(lv);
        const rv = outR[i];
        if (rv > 0.95 || rv < -0.95) outR[i] = Math.tanh(rv);
      }

      options.onProgress?.(100, 'Offline SID audio ready');
      return {
        left: outL,
        right: outR,
        sampleRate: targetSr,
        durationSeconds: finalDur,
        channelSignals,
        channelSignalSampleRate: scopeRate,
        channelLabels
      };
    } finally {
      try { player.pause(); } catch {}
      this.cleanupCachedVirtualFiles();
      this.loadedBufferSignature = null;
      this.loadedVirtualPath = null;
      this.loadedSubtune = null;
      this.pendingSeekReload = true;

      try { player.setVolume(prevEngineEnabled ? 0.9 : 0.001); } catch {}
      this.state = {
        ...this.state,
        chipModelOverride: prevChipOverride,
        clockOverride: prevClockOverride
      };
      this.applyChipAndClockSettings();

      if (prevBuffer && prevFileName) {
        this.currentBuffer = prevBuffer;
        if (wasPlaying) {
          void this.playSid(ctx, prevBuffer, prevFileName, {
            subtune1Based: prevSubtune,
            seekSeconds: prevElapsed,
            channels: prevChannels
          });
        } else {
          this.registerSidFile(prevBuffer, prevFileName, prevSubtune);
          this.seekBaseSeconds = prevElapsed;
          this.state = { ...this.state, elapsedSeconds: prevElapsed };
          this.notify();
        }
      }
      if (createdTempCtx) {
        try { await ctx.close(); } catch {}
      }
    }
  }
}

export const TinyRsidBridge = new TinyRsidBridgeClass();

const SID_TIMELINE_LRU = new Map<string, PianoTimelineData>();
const MAX_SID_TIMELINE_CACHE = 3;

function putSidTimelineCache(key: string, data: PianoTimelineData) {
  if (SID_TIMELINE_LRU.has(key)) {
    SID_TIMELINE_LRU.delete(key);
  }
  SID_TIMELINE_LRU.set(key, data);
  while (SID_TIMELINE_LRU.size > MAX_SID_TIMELINE_CACHE) {
    const oldest = SID_TIMELINE_LRU.keys().next().value;
    if (oldest !== undefined) SID_TIMELINE_LRU.delete(oldest);
    else break;
  }
}

const SID_PIANO_WORKER_SOURCE = `
self.onmessage = async function(ev) {
  const msg = ev.data;
  try {
    self.window = self;
    self.document = self.document || {};
    self.WASM_SEARCH_PATH = msg.origin + '/websid/';

    self.EmsHEAP16BackendAdapter = class EmsHEAP16BackendAdapter { constructor() {} };
    self.SimpleFileMapper = class SimpleFileMapper { constructor() {} };
    self.HEAP16ScopeProvider = class HEAP16ScopeProvider { constructor() {} };
    self.ScriptNodePlayer = {
      getWebAudioSampleRate: function() { return 44100; },
      getInstance: function() { return null; }
    };

    importScripts(msg.origin + '/websid/backend_websid.js');

    const stateObj = self.spp_backend_state_SID;
    if (stateObj && stateObj.notReady) {
      await new Promise(function(resolve, reject) {
        const timeout = setTimeout(function() {
          reject(new Error('WebSID WASM initialization timed out in worker'));
        }, 12000);
        const prevCb = stateObj.adapterCallback;
        stateObj.adapterCallback = function() {
          try { if (typeof prevCb === 'function') prevCb(); } catch (e) {}
          clearTimeout(timeout);
          resolve();
        };
        if (!stateObj.notReady) {
          clearTimeout(timeout);
          resolve();
        }
      });
    }

    const Mod = self.backend_SID && self.backend_SID.Module;
    if (!Mod) throw new Error('WebSID Module missing inside worker');

    function decodeRom(b64, expectedSize) {
      if (!b64) return null;
      const bin = atob(b64);
      if (bin.length !== expectedSize) return null;
      const out = new Uint8Array(expectedSize);
      for (let i = 0; i < expectedSize; i++) out[i] = bin.charCodeAt(i);
      return out;
    }

    const basicRom = decodeRom(msg.basicRomB64, 0x2000);
    const charRom = decodeRom(msg.charRomB64, 0x1000);
    const kernalRom = decodeRom(msg.kernalRomB64, 0x2000);

    let basicPtr = 0;
    let charPtr = 0;
    let kernalPtr = 0;
    if (basicRom) { basicPtr = Mod._malloc(0x2000); Mod.HEAPU8.set(basicRom, basicPtr); }
    if (charRom) { charPtr = Mod._malloc(0x1000); Mod.HEAPU8.set(charRom, charPtr); }
    if (kernalRom) { kernalPtr = Mod._malloc(0x2000); Mod.HEAPU8.set(kernalRom, kernalPtr); }

    const sidBytes = new Uint8Array(msg.sidBytes);
    const dataPtr = Mod._malloc(sidBytes.length);
    Mod.HEAPU8.set(sidBytes, dataPtr);

    const loadRc = Mod.ccall(
      'emu_load_file', 'number',
      ['string', 'number', 'number', 'number', 'number', 'number', 'number', 'number', 'number', 'number'],
      [msg.fileName || 'tune.sid', dataPtr, sidBytes.length, 44100, 256, 0, basicPtr, charPtr, kernalPtr, 0]
    );

    Mod._free(dataPtr);
    if (kernalPtr) Mod._free(kernalPtr);
    if (charPtr) Mod._free(charPtr);
    if (basicPtr) Mod._free(basicPtr);

    if (loadRc !== 0) {
      throw new Error('WebSID rejected SID binary (rc=' + loadRc + ')');
    }

    Mod.ccall('emu_set_subsong', 'number', ['number'], [msg.subtune0Based]);
    Mod.ccall('emu_set_6581', 'number', ['number'], [msg.use6581 ? 1 : 0]);
    Mod.ccall('emu_set_ntsc', 'number', ['number'], [msg.useNtsc ? 1 : 0]);

    const inputSr = Math.max(22050, Math.min(192000, Number(Mod.ccall('emu_get_sample_rate', 'number') || 44100)));
    const emuChips = Math.max(1, Math.min(3, Number(Mod.ccall('emu_sid_count', 'number') || msg.chipCount || 1)));
    const totalVoices = emuChips * 3;
    const clockHz = msg.useNtsc ? 1022727 : 985248;
    const durSec = Math.max(1, Number(msg.durationSec || 135));
    const safeBpm = Math.max(30, Math.min(320, Number(msg.bpm || 125)));
    const stepSec = 60 / safeBpm / 4; // 16th-note tracker grid synced to BPM

    const snapGrid = function(t) {
      const s = Math.round(t / stepSec) * stepSec;
      return s < 0 ? 0 : s;
    };

    const notes = [];
    const openNotes = new Array(totalVoices).fill(null);
    const prevEndSec = new Float64Array(totalVoices);
    const lastRawMidi = new Float64Array(totalVoices);
    const framesHeld = new Int32Array(totalVoices);
    const voiceCounts = new Int32Array(totalVoices);
    const voiceSlides = new Uint8Array(totalVoices);
    let nextId = 1;
    let hasAnySlides = false;

    const maxSteps = Math.min(24000, Math.ceil(durSec * 65) + 120);
    let accSec = 0;

    for (let step = 0; step < maxSteps && accSec < durSec; step++) {
      const ended = Number(Mod.ccall('emu_compute_audio_samples', 'number') || 0);
      if (ended > 0 && step > 10) {
        break;
      }
      const frameSamples = Math.max(
        1,
        Number(Mod.ccall('emu_get_audio_buffer_length', 'number') || Math.round(inputSr / (msg.useNtsc ? 60 : 50)))
      );
      const frameDur = frameSamples / inputSr;
      const tRaw = accSec;
      const bufIdx = step & 1;

      for (let v = 0; v < totalVoices; v++) {
        const sidIdx = (v / 3) | 0;
        const voiceIdx = v % 3;
        const baseReg = voiceIdx * 7;

        const fLo = Mod.ccall('emu_get_sid_register', 'number', ['number', 'number', 'number', 'number'], [sidIdx, baseReg + 0, bufIdx, 0]) & 0xff;
        const fHi = Mod.ccall('emu_get_sid_register', 'number', ['number', 'number', 'number', 'number'], [sidIdx, baseReg + 1, bufIdx, 0]) & 0xff;
        const ctrl = Mod.ccall('emu_get_sid_register', 'number', ['number', 'number', 'number', 'number'], [sidIdx, baseReg + 4, bufIdx, 0]) & 0xff;

        const gate = (ctrl & 0x01) !== 0;
        const freq16 = fLo | (fHi << 8);
        const hz = freq16 > 0 ? (freq16 * clockHz) / 16777216 : 0;
        const rawMidi = hz > 12 ? 69 + 12 * Math.log2(hz / 440) : 0;
        const validPitch = rawMidi >= 12 && rawMidi <= 120;

        let open = openNotes[v];
        if (gate && validPitch) {
          if (!open) {
            let startSec = snapGrid(tRaw);
            if (Math.abs(startSec - tRaw) > stepSec * 0.48) {
              startSec = tRaw;
            }
            if (startSec < prevEndSec[v]) {
              if (notes.length > 0) {
                for (let back = notes.length - 1; back >= 0; back--) {
                  if (notes[back].channel === v) {
                    if (startSec > notes[back].startSec + 0.03) {
                      notes[back].endSec = startSec;
                      prevEndSec[v] = startSec;
                    } else {
                      startSec = prevEndSec[v];
                    }
                    break;
                  }
                }
              } else {
                startSec = prevEndSec[v];
              }
            }
            if (startSec >= durSec) continue;

            const baseMidi = Math.max(12, Math.min(120, Math.round(rawMidi)));
            const initBend = rawMidi - baseMidi;
            open = {
              id: nextId++,
              channel: v,
              midiNote: baseMidi,
              velocity: 108,
              startSec: startSec,
              endSec: Math.min(durSec, Math.max(startSec + 0.05, tRaw + frameDur)),
              bends: [{ timeSec: startSec, bendSemitones: Math.abs(initBend) > 0.04 ? initBend : 0 }]
            };
            notes.push(open);
            openNotes[v] = open;
            lastRawMidi[v] = rawMidi;
            framesHeld[v] = 1;
            voiceCounts[v]++;
          } else {
            const jump = Math.abs(rawMidi - lastRawMidi[v]);
            // Split legato note jumps that aren't 50Hz/60Hz frame arpeggios onto BPM 16ths
            if (jump >= 1.8 && framesHeld[v] >= 4) {
              let startSec = snapGrid(tRaw);
              if (Math.abs(startSec - tRaw) > stepSec * 0.48) startSec = tRaw;
              if (startSec <= open.startSec + 0.03) startSec = Math.max(open.startSec + 0.04, tRaw);
              open.endSec = Math.min(durSec, startSec);
              prevEndSec[v] = open.endSec;

              const baseMidi = Math.max(12, Math.min(120, Math.round(rawMidi)));
              const initBend = rawMidi - baseMidi;
              open = {
                id: nextId++,
                channel: v,
                midiNote: baseMidi,
                velocity: 104,
                startSec: startSec,
                endSec: Math.min(durSec, Math.max(startSec + 0.05, tRaw + frameDur)),
                bends: [{ timeSec: startSec, bendSemitones: Math.abs(initBend) > 0.04 ? initBend : 0 }]
              };
              notes.push(open);
              openNotes[v] = open;
              lastRawMidi[v] = rawMidi;
              framesHeld[v] = 1;
              voiceCounts[v]++;
            } else {
              framesHeld[v]++;
              open.endSec = Math.min(durSec, Math.max(open.endSec, tRaw + frameDur));
              const bend = rawMidi - open.midiNote;
              const bends = open.bends;
              const lastBend = bends[bends.length - 1];
              if (Math.abs(bend - lastBend.bendSemitones) >= 0.06 && tRaw > lastBend.timeSec) {
                bends.push({ timeSec: tRaw, bendSemitones: bend });
                if (Math.abs(bend) > 0.08) {
                  voiceSlides[v] = 1;
                  hasAnySlides = true;
                }
              }
              lastRawMidi[v] = rawMidi;
            }
          }
        } else if (open) {
          const snappedEnd = snapGrid(tRaw);
          const endSec = (Math.abs(snappedEnd - tRaw) < stepSec * 0.3 && snappedEnd > open.startSec + 0.03)
            ? snappedEnd
            : Math.max(open.startSec + 0.04, tRaw);
          open.endSec = Math.min(durSec, endSec);
          prevEndSec[v] = open.endSec;
          openNotes[v] = null;
          framesHeld[v] = 0;
        }
      }

      accSec += frameDur;
    }

    for (let v = 0; v < totalVoices; v++) {
      const open = openNotes[v];
      if (open) {
        open.endSec = Math.min(durSec, Math.max(open.startSec + 0.05, open.endSec));
      }
    }

    try { Mod.ccall('emu_teardown', 'number'); } catch (e) {}

    notes.sort(function(a, b) { return a.startSec - b.startSec; });
    let maxNoteDurationSec = 0.5;
    for (let i = 0; i < notes.length; i++) {
      const d = notes[i].endSec - notes[i].startSec;
      if (d > maxNoteDurationSec) maxNoteDurationSec = d;
    }

    const activeChannels = [];
    for (let v = 0; v < totalVoices; v++) {
      const sidNum = ((v / 3) | 0) + 1;
      const vNum = (v % 3) + 1;
      activeChannels.push({
        channel: v,
        name: 'SID' + sidNum + ' V' + vNum,
        isDrum: false,
        noteCount: voiceCounts[v],
        hasSlides: Boolean(voiceSlides[v])
      });
    }

    const patDur = 64 * stepSec;
    const totalPats = Math.max(1, Math.min(256, Math.ceil(durSec / patDur)));
    const orderStartSec = [];
    for (let p = 0; p < totalPats; p++) {
      orderStartSec.push(p * patDur);
    }

    self.postMessage({
      ok: true,
      timeline: {
        notes: notes,
        durationSeconds: durSec,
        maxNoteDurationSec: maxNoteDurationSec,
        activeChannels: activeChannels,
        hasSlidingNotes: hasAnySlides,
        sourceKind: 'sid',
        orderStartSec: orderStartSec
      }
    });
  } catch (err) {
    self.postMessage({ ok: false, error: (err && err.message) ? err.message : String(err) });
  }
};
`;

/**
 * Extracts BPM-quantized note + pitch-slide timeline for a C64 .SID/.MUS file
 * in an ephemeral Web Worker using WebSID register snapshots (`bufIdx = step & 1, tick = 0`).
 */
export async function extractSidPianoTimelineAsync(
  sidBuffer: ArrayBuffer,
  fileName: string,
  options: {
    bpm: number;
    durationSec?: number;
    subtune1Based?: number;
    chipModelOverride?: SidChipOverride;
    clockOverride?: SidClockOverride;
    signal?: AbortSignal;
  }
): Promise<PianoTimelineData> {
  if (options.signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
  const meta = parseSidHeader(sidBuffer, fileName);
  const sub = Math.max(1, Math.min(meta.songs, options.subtune1Based || meta.startSong || 1));
  const hvsc = lookupHvscForSid(meta, sub);
  const durSec = Math.max(1, options.durationSec || hvsc.activeSubtuneDurationSec || DEFAULT_FALLBACK_SID_DURATION_SEC);
  const safeBpm = Math.max(30, Math.min(320, Math.round(options.bpm || (meta.isNtscDefault ? 144 : 125))));
  const chipOv = options.chipModelOverride || 'auto';
  const clockOv = options.clockOverride || 'auto';

  const use6581 = chipOv === '6581' ? true : chipOv === '8580' ? false : meta.defaultIs6581;
  const useNtsc = clockOv === 'ntsc' ? true : clockOv === 'pal' ? false : meta.isNtscDefault;

  const cacheKey = `${meta.md5}:${sidBuffer.byteLength}:${sub}:${safeBpm}:${chipOv}:${clockOv}:${Math.round(durSec * 10)}`;
  const cached = SID_TIMELINE_LRU.get(cacheKey);
  if (cached) {
    putSidTimelineCache(cacheKey, cached);
    return cached;
  }

  if (typeof Worker === 'undefined' || typeof window === 'undefined') {
    const channels: PianoChannelSummary[] = Array.from({ length: meta.chipCount * 3 }, (_, v) => ({
      channel: v,
      name: `SID${Math.floor(v / 3) + 1} V${(v % 3) + 1}`,
      isDrum: false,
      noteCount: 0,
      hasSlides: false
    }));
    return {
      notes: [],
      durationSeconds: durSec,
      maxNoteDurationSec: 0.5,
      activeChannels: channels,
      hasSlidingNotes: false,
      sourceKind: 'sid'
    };
  }

  const blobUrl = URL.createObjectURL(new Blob([SID_PIANO_WORKER_SOURCE], { type: 'application/javascript' }));
  const worker = new Worker(blobUrl);

  try {
    const timeline = await new Promise<PianoTimelineData>((resolve, reject) => {
      let settled = false;
      const cleanupAbort = () => {
        if (options.signal) {
          options.signal.removeEventListener('abort', onAbort);
        }
      };
      const onAbort = () => {
        if (!settled) {
          settled = true;
          cleanupAbort();
          try { worker.terminate(); } catch {}
          reject(new DOMException('Aborted', 'AbortError'));
        }
      };
      if (options.signal) {
        options.signal.addEventListener('abort', onAbort, { once: true });
      }

      worker.onmessage = (ev: MessageEvent) => {
        if (settled) return;
        settled = true;
        cleanupAbort();
        const data = ev.data;
        if (data?.ok && data.timeline) {
          resolve(data.timeline as PianoTimelineData);
        } else {
          reject(new Error(data?.error || 'SID piano worker failed'));
        }
      };
      worker.onerror = (err) => {
        if (settled) return;
        settled = true;
        cleanupAbort();
        reject(new Error(err?.message || 'SID piano worker error'));
      };

      const copy = sidBuffer.slice(0);
      worker.postMessage(
        {
          origin: window.location.origin,
          fileName,
          sidBytes: copy,
          basicRomB64: C64_BASIC_ROM_B64,
          charRomB64: C64_CHAR_ROM_B64,
          kernalRomB64: C64_KERNAL_ROM_B64,
          subtune0Based: sub - 1,
          durationSec: durSec,
          bpm: safeBpm,
          use6581,
          useNtsc,
          chipCount: meta.chipCount
        },
        [copy]
      );
    });

    putSidTimelineCache(cacheKey, timeline);
    return timeline;
  } finally {
    try { worker.terminate(); } catch {}
    try { URL.revokeObjectURL(blobUrl); } catch {}
  }
}
