import React, { Suspense, useState, useEffect, useRef, useMemo } from 'react';
import { 
  Play, Square, Settings, Cpu, AlertTriangle, 
  Download, Upload, Music, Radio, Monitor, Cable, Activity,
  Save, FileAudio, Car, Share2, Users, Sliders, RefreshCw, X, Box
} from 'lucide-react';

import { Channel, MAX_CHANNELS, OscilloscopeConfig } from './types';
import { INITIAL_PATTERNS } from './initialPatterns';
import Header from './components/Header';
import TimeBar from './components/TimeBar';
import TrackerEditor from './components/TrackerEditor';
import { EngineChoiceModalHost, requestModuleEngineChoice } from './components/EngineChoiceModal';
import { ArchivePickerModalHost, resolveArchiveIntake } from './components/ArchivePickerModal';

function lazyWithRetry<T extends React.ComponentType<any>>(
  factory: () => Promise<{ default: T }>
): React.LazyExoticComponent<T> {
  return React.lazy(async () => {
    try {
      const mod = await factory();
      try {
        sessionStorage.removeItem('aria48_chunk_retry_v1');
      } catch {}
      return mod;
    } catch (err) {
      try {
        if ('serviceWorker' in navigator) {
          const regs = await navigator.serviceWorker.getRegistrations();
          await Promise.all(regs.map((r) => r.unregister().catch(() => false)));
        }
        if (typeof caches !== 'undefined') {
          const keys = await caches.keys();
          await Promise.all(keys.map((k) => caches.delete(k).catch(() => false)));
        }
      } catch {}

      try {
        const guardKey = 'aria48_chunk_retry_v1';
        if (!sessionStorage.getItem(guardKey)) {
          sessionStorage.setItem(guardKey, '1');
          return await factory();
        }
      } catch {}
      throw err;
    }
  });
}

class TabErrorBoundary extends React.Component<
  { resetKey: string; onReturnToTracker?: () => void; children: React.ReactNode },
  { hasError: boolean; message: string }
> {
  declare state: { hasError: boolean; message: string };
  declare props: { resetKey: string; onReturnToTracker?: () => void; children: React.ReactNode };
  declare setState: (next: { hasError: boolean; message: string }) => void;

  constructor(props: { resetKey: string; onReturnToTracker?: () => void; children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, message: error?.message || 'Unexpected view error' };
  }

  componentDidUpdate(prevProps: { resetKey: string }) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.hasError) {
      this.setState({ hasError: false, message: '' });
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="max-w-lg mx-auto my-12 bg-zinc-900/90 border border-red-800/60 rounded-xl p-6 text-zinc-200 flex flex-col gap-3 font-mono">
          <div className="flex items-center gap-2 text-red-400 font-bold text-sm">
            <AlertTriangle size={18} />
            <span>View Failed to Load</span>
          </div>
          <p className="text-xs text-zinc-400 font-sans break-words">
            {this.state.message}
          </p>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => this.setState({ hasError: false, message: '' })}
              className="px-3.5 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-bold cursor-pointer"
            >
              Retry View
            </button>
            <button
              type="button"
              onClick={() => {
                if (typeof window !== 'undefined') window.location.reload();
              }}
              className="px-3.5 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-100 text-xs font-bold cursor-pointer"
            >
              Reload App
            </button>
            {this.props.onReturnToTracker && (
              <button
                type="button"
                onClick={() => {
                  this.setState({ hasError: false, message: '' });
                  this.props.onReturnToTracker?.();
                }}
                className="px-3.5 py-2 rounded-lg bg-zinc-950 hover:bg-zinc-800 border border-zinc-700 text-zinc-300 text-xs font-bold cursor-pointer"
              >
                Back to Tracker
              </button>
            )}
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

const ChipConfigurator = lazyWithRetry(() => import('./components/ChipConfigurator'));
const TinySynthConfigurator = lazyWithRetry(() => import('./components/TinySynthConfigurator'));
const FurnaceControlDeck = lazyWithRetry(() => import('./components/FurnaceControlDeck'));
const FamiStudioDeck = lazyWithRetry(() => import('./components/FamiStudioDeck'));
const MixerEQ = lazyWithRetry(() => import('./components/MixerEQ'));
const FileConverterUI = lazyWithRetry(() => import('./components/FileConverterUI'));
const HardwareConnectionScript = lazyWithRetry(() => import('./components/HardwareConnectionScript'));
const ChiptuneRevolutionsHub = lazyWithRetry(() => import('./components/ChiptuneRevolutionsHub'));
const ShareApkModal = lazyWithRetry(() => import('./components/ShareApkModal'));
const PianoView = lazyWithRetry(() => import('./components/PianoView'));
const InstrumentViewer3D = lazyWithRetry(() => import('./components/InstrumentViewer3D'));
import { 
  playNote, 
  stopChannelSound,
  playDirectAudio, 
  stopDirectAudio,
  getDirectAudioProgress,
  playMidiBuffer, 
  stopMidiPlayback,
  seekMidiPlayback,
  getMidiPlaybackProgress,
  playSidBuffer,
  pauseSidPlayback,
  seekSidPlayback,
  getSidPlaybackProgress,
  playSunVoxBuffer,
  pauseSunVoxPlayback,
  seekSunVoxPlayback,
  getSunVoxPlaybackProgress,
  playItBuffer,
  pauseItPlayback,
  seekItPlayback,
  pauseFurnacePlayback,
  SunVoxBridge,
  TinyRsidBridge,
  FurnaceBridge,
  ImpulseTrackerBridge,
  FamiStudioBridge,
  MasterAudioRouter,
  setSoundEnginesConfig,
  syncChannelMuteSolo,
  stopAllChannelsSound,
  getAudioContext,
  unlockAudioContextSync,
  setAudioPlaybackRate,
  setMidiTempoBpm,
  syncInitialMidiInstruments,
  restoreSavedSoundFontsFromCookies,
  SoundFontLoadingState,
  onSoundFontLoadingChange,
  loadSoundFontIntoCoreAndLib,
  isSoundFontFileName
} from './components/AudioEngine';
import { getSavedSelectedSoundFont } from './utils/recentSongsManager';
import { getSavedAmplifier, saveAmplifier, getSavedSampleSize, saveSampleSize, getSavedOscConfig, saveOscConfig } from './utils/cookieStorage';
import { setLiveTrackerState, setLivePlayhead } from './utils/liveRecorderState';
import { WorkletSynthBridge } from './engines/workletSynthBridge';
import { SidHeaderMetadata } from './utils/hvscManager';
import { isFamiTrackerFileName, parseFamiTrackerBinary } from './lib/chips/nes/famitrackerParser';
import type { FamiTrackerModule } from './lib/chips/nes/types';
import { extractMidiSubtitles } from './utils/midiSubtitles';
import {
  PackageUpdateState,
  applyDownloadedPackageUpdateNow,
  dismissPackageUpdateBanner,
  getPackageUpdateState,
  initPackageAutoUpdater,
  saveUpdatedStandalonePackage,
  subscribePackageUpdate,
} from './utils/packageAutoUpdater';
import { registerGamepadController } from './utils/gamepadController';

function formatDuration(seconds: number): string {
  const rounded = Math.round(seconds);
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

function parseDurationStringSec(dur?: string | null): number | null {
  if (!dur) return null;
  const parts = dur.trim().split(':');
  if (parts.length !== 2) return null;
  const mins = parseInt(parts[0], 10);
  const secs = parseFloat(parts[1]);
  if (isNaN(mins) || isNaN(secs)) return null;
  return Math.max(1, mins * 60 + secs);
}

// --- MAIN APPLICATION ---
export default function App() {
  const [activeTab, setActiveTab] = useState('tracker');
  const [isPlaying, setIsPlaying] = useState(false);
  const [bpm, setBpm] = useState(125);
  const [baseSongBpm, setBaseSongBpm] = useState<number>(125);
  const [activeRow, setActiveRow] = useState(0);
  const [isShareApkOpen, setIsShareApkOpen] = useState(false);
  const [packageUpdate, setPackageUpdate] = useState<PackageUpdateState>(() => getPackageUpdateState());
  const [savingUpdatedPkg, setSavingUpdatedPkg] = useState(false);

  // WebUSB / Physical Chip connection state
  const [hardwareConnected, setHardwareConnected] = useState(false);
  
  // Real-time pitch tracking per channel
  const [channelPitches, setChannelPitches] = useState<{ [key: number]: string }>({});

  // Customizable Oscilloscope preferences (persisted in browser cookies)
  const [oscConfig, setOscConfig] = useState<OscilloscopeConfig>(() => {
    const savedAmp = getSavedAmplifier();
    const savedSampleSize = getSavedSampleSize();
    const savedConfig = getSavedOscConfig();
    return {
      preset: 'protracker',
      drawType: 'solid',
      scanlines: true,
      glowBloom: true,
      gridDividers: true,
      noiseFloor: 2,
      size: 'medium',
      phaseSync: true,
      ...savedConfig,
      amplifier: savedAmp,
      sampleSize: savedConfig.sampleSize ?? savedSampleSize
    };
  });

  const handleSetOscConfig = (updater: React.SetStateAction<OscilloscopeConfig>) => {
    setOscConfig(prev => {
      const next = typeof updater === 'function' ? updater(prev) : updater;
      if (next.amplifier !== undefined) {
        saveAmplifier(next.amplifier);
      }
      if (next.sampleSize !== undefined) {
        saveSampleSize(next.sampleSize);
      }
      saveOscConfig(next);
      return next;
    });
  };

  // Channels State (1-48)
  const [channels, setChannels] = useState<Channel[]>(
    Array.from({ length: MAX_CHANNELS }, (_, i) => ({
      id: i + 1,
      enabled: i < 8, // Enable first 8 by default
      chip: i === 5 ? 'Virtual DAC' : i === 2 ? 'MOS6581 (C64 SID)' : i % 2 === 0 ? 'YMF262 (OPL3 FM)' : 'YM2612 (Sega FM)',
      volume: 80,
      pan: 50,
      freqLow: 0,
      freqMid: 0,
      freqHigh: 0,
      mute: false,
      solo: false,
      soundFontPreset: i === 0 ? 'gm_piano' : i === 1 ? 'gm_epiano' : undefined
    }))
  );

  const [patterns, setPatterns] = useState<any[]>(INITIAL_PATTERNS);
  const [songPatterns, setSongPatterns] = useState<any[][]>([INITIAL_PATTERNS]);
  const [currentPatternIndex, setCurrentPatternIndex] = useState<number>(0);
  const [playMode, setPlayMode] = useState<'song' | 'pattern'>('song');
  const playModeRef = useRef<'song' | 'pattern'>(playMode);
  playModeRef.current = playMode;
  const lockedPatternIndexRef = useRef<number>(currentPatternIndex);
  const songPatternsRef = useRef<any[][]>(songPatterns);
  songPatternsRef.current = songPatterns;
  const lastPatternLoopSeekMsRef = useRef<number>(0);
  const [loadedAudioBuffer, setLoadedAudioBuffer] = useState<AudioBuffer | null>(null);
  const [loadedMidiBuffer, setLoadedMidiBuffer] = useState<ArrayBuffer | null>(null);
  const [loadedMidiFileName, setLoadedMidiFileName] = useState<string>('sequence.mid');
  const [loadedSidBuffer, setLoadedSidBuffer] = useState<ArrayBuffer | null>(null);
  const [loadedSidFileName, setLoadedSidFileName] = useState<string>('tune.sid');
  const [sidRuntime, setSidRuntime] = useState(() => TinyRsidBridge.getState());
  const [loadedSunVoxBuffer, setLoadedSunVoxBuffer] = useState<ArrayBuffer | null>(null);
  const [loadedSunVoxFileName, setLoadedSunVoxFileName] = useState<string>('project.sunvox');
  const [sunvoxRuntime, setSunvoxRuntime] = useState(() => SunVoxBridge.getState());
  const [loadedFurBuffer, setLoadedFurBuffer] = useState<ArrayBuffer | null>(null);
  const [loadedFurExportBuffer, setLoadedFurExportBuffer] = useState<ArrayBuffer | null>(null);
  const [loadedFurFileName, setLoadedFurFileName] = useState<string>('module.fur');
  const [loadedFtmDiverted, setLoadedFtmDiverted] = useState<boolean>(false);
  const [furnaceLiveTotalSec, setFurnaceLiveTotalSec] = useState<number | null>(null);
  const furWasActiveRef = useRef<boolean>(false);
  const livePlayheadRef = useRef({ currentPatternIndex: 0, activeRow: 0, isPlaying: false });
  livePlayheadRef.current = { currentPatternIndex, activeRow, isPlaying };
  const [loadedItBuffer, setLoadedItBuffer] = useState<ArrayBuffer | null>(null);
  const [loadedItFileName, setLoadedItFileName] = useState<string>('module.it');
  const [loadedItMessage, setLoadedItMessage] = useState<string | null>(null);
  const [itLiveTotalSec, setItLiveTotalSec] = useState<number | null>(null);
  const itWasActiveRef = useRef<boolean>(false);
  const [loadedFamiStudioBuffer, setLoadedFamiStudioBuffer] = useState<ArrayBuffer | null>(null);
  const [loadedFamiStudioFileName, setLoadedFamiStudioFileName] = useState<string>('project.fms');
  const lastSequencerStepRef = useRef<string>('');

  const handleSetPlayMode = (nextModeOrUpdater: React.SetStateAction<'song' | 'pattern'>) => {
    const nextMode =
      typeof nextModeOrUpdater === 'function'
        ? nextModeOrUpdater(playModeRef.current)
        : nextModeOrUpdater;
    if (nextMode === 'pattern') {
      lockedPatternIndexRef.current = currentPatternIndex;
    }
    lastPatternLoopSeekMsRef.current = performance.now();
    setPlayMode(nextMode);
    ImpulseTrackerBridge.setPatternLoop(
      nextMode === 'pattern',
      nextMode === 'pattern' ? currentPatternIndex : undefined
    );
  };

  const handleUserSelectPatternIndex = (nextIdx: number, seekAudioEngine = false) => {
    const pats = songPatternsRef.current;
    const totalPats = Math.max(1, pats.length);
    const clampedIdx = Math.max(0, Math.min(totalPats - 1, Math.floor(nextIdx)));
    lockedPatternIndexRef.current = clampedIdx;
    lastPatternLoopSeekMsRef.current = performance.now();
    setCurrentPatternIndex(clampedIdx);
    if (pats[clampedIdx]) {
      setPatterns(pats[clampedIdx]);
    }
    if (playModeRef.current === 'pattern') {
      ImpulseTrackerBridge.setPatternLoop(true, clampedIdx);
    }
    if (seekAudioEngine) {
      const ratio = clampedIdx / totalPats;
      pendingSeekRatioRef.current = ratio;
      setActiveRow(0);
      if (loadedFurBuffer || loadedFtmDiverted) {
        FurnaceBridge.seekToOrderRow(clampedIdx, 0, totalPats);
      } else if (loadedItBuffer) {
        seekItPlayback(ratio);
      } else if (loadedSidBuffer) {
        const dur = TinyRsidBridge.getState().durationSeconds || 135;
        setLiveElapsedSec(ratio * dur);
        void seekSidPlayback(ratio * dur);
      } else if (loadedSunVoxBuffer) {
        const dur = SunVoxBridge.getState().durationSeconds || 180;
        setLiveElapsedSec(ratio * dur);
        seekSunVoxPlayback(ratio * dur);
      } else if (loadedMidiBuffer) {
        if (isPlayingRef.current) {
          seekMidiPlayback(ratio, bpm, baseSongBpm);
        } else {
          stopAllChannelsSound();
        }
      } else if (loadedAudioBuffer) {
        const offsetSec = Math.max(0, Math.min(loadedAudioBuffer.duration - 0.05, ratio * loadedAudioBuffer.duration));
        setLiveElapsedSec(offsetSec / Math.max(0.25, bpm / (baseSongBpm || 125)));
        if (isPlayingRef.current) {
          const onEnded = () => {
            if (playModeRef.current === 'pattern') {
              const tp = Math.max(1, songPatternsRef.current.length);
              const lo = Math.max(0, Math.min(tp - 1, lockedPatternIndexRef.current));
              const sr = lo / tp;
              pendingSeekRatioRef.current = sr;
              setCurrentPatternIndex(lo);
              setActiveRow(0);
              playDirectAudio(loadedAudioBuffer, Math.max(0, Math.min(loadedAudioBuffer.duration - 0.05, sr * loadedAudioBuffer.duration)), onEnded);
              setAudioPlaybackRate(bpm / (baseSongBpm || 125));
              return;
            }
            pendingSeekRatioRef.current = 0;
            setLiveElapsedSec(0);
            setCurrentPatternIndex(0);
            setActiveRow(0);
            setIsPlaying(false);
          };
          playDirectAudio(loadedAudioBuffer, offsetSec, onEnded);
          setAudioPlaybackRate(bpm / (baseSongBpm || 125));
        } else {
          stopAllChannelsSound();
        }
      } else {
        stopAllChannelsSound();
      }
    }
  };
  const midiSubtitles = useMemo(() => {
    if (loadedMidiBuffer) {
      return extractMidiSubtitles(loadedMidiBuffer, loadedMidiFileName);
    }
    if (loadedItBuffer && loadedItMessage && loadedItMessage.trim().length > 0) {
      const rawLines = loadedItMessage.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      if (rawLines.length > 0) {
        const dur = Math.max(10, itLiveTotalSec || 60);
        const step = dur / rawLines.length;
        const lines = rawLines.map((text, idx) => {
          const start = idx * step;
          const end = Math.min(dur, (idx + 1) * step);
          const cue = {
            id: `it_msg_${idx}`,
            tick: idx * 64,
            timeSec: start,
            endTimeSec: end,
            text,
            rawText: text,
            type: 'marker' as const,
            lineIndex: idx,
            isLineBreakStart: true,
          };
          return {
            lineIndex: idx,
            startTimeSec: start,
            endTimeSec: end,
            fullText: text,
            cues: [cue],
          };
        });
        return {
          hasSubtitles: true,
          sourceType: 'marker' as const,
          lines,
          cues: lines.map((l) => l.cues[0]),
          totalDurationSec: dur,
          metadataTags: ['Impulse Tracker Song Message'],
        };
      }
    }
    return null;
  }, [loadedMidiBuffer, loadedMidiFileName, loadedItBuffer, loadedItMessage, itLiveTotalSec]);

  // Loaded Track Metadata for exact duration and song length tracking
  const [trackTitle, setTrackTitle] = useState<string | null>(null);
  const [trackDuration, setTrackDuration] = useState<string | null>(null);
  const [trackChipType, setTrackChipType] = useState<string | null>(null);
  const [trackOctaveRange, setTrackOctaveRange] = useState<string | null>(null);
  const [trackChannelsCount, setTrackChannelsCount] = useState<number | null>(null);
  const [chiptuneMode, setChiptuneMode] = useState<string>('mod');

  // Switch chiptune mode and format profiles
  const handleSwitchChiptuneMode = (mode: string) => {
    setChiptuneMode(mode);
    if (mode === 'mod') {
      setChannels(prev => prev.map((ch, idx) => ({
        ...ch,
        enabled: idx < 4,
        chip: 'PAULA (Amiga PCM)',
        soundFontPreset: 'mod_inst_01'
      })));
    } else if (mode === 'xm') {
      setChannels(prev => prev.map((ch, idx) => ({
        ...ch,
        enabled: idx < 8,
        chip: 'YM2612 (Sega FM)',
        soundFontPreset: undefined
      })));
    } else if (mode === 's3m') {
      setChannels(prev => prev.map((ch, idx) => ({
        ...ch,
        enabled: idx < 16,
        chip: idx < 8 ? 'PAULA (Amiga PCM)' : 'YMF262 (OPL3 FM)',
        soundFontPreset: undefined
      })));
    } else if (mode === 'mid') {
      const midiFallbackPresets = [
        'gm_piano', 'gm_epiano', 'gm_bass', 'gm_guitar',
        'gm_strings', 'gm_brass', 'gm_flute', 'gm_lead',
        'gm_warm_pad', 'gm_drums', 'gm_cello', 'gm_organ',
        'gm_alto_sax', 'gm_vibraphone', 'gm_synth_bass1', 'gm_crystal'
      ];
      setChannels(prev => prev.map((ch, idx) => ({
        ...ch,
        enabled: idx < 16,
        chip: 'General MIDI (SoundFont)',
        soundFontPreset: idx === 9 ? 'gm_drums' : midiFallbackPresets[idx % midiFallbackPresets.length]
      })));
    } else if (mode === 'it') {
      setChannels(prev => prev.map((ch, idx) => ({
        ...ch,
        enabled: idx < 16,
        chip: 'Impulse Tracker (IT Mixer)',
        soundFontPreset: undefined
      })));
    } else if (mode === 'fur') {
      setChannels(prev => prev.map((ch, idx) => ({
        ...ch,
        enabled: idx < 8,
        chip: idx < 4 ? 'YM2151 (OPM)' : 'SN76489 (PSG)',
        soundFontPreset: undefined
      })));
    }
  };

  // WebUSB Auto-Detection
  useEffect(() => {
    try {
      const nav = navigator as any;
      if (typeof navigator !== 'undefined' && 'usb' in navigator && nav.usb) {
        nav.usb.getDevices().then((devices: any[]) => {
          if (devices.length > 0) {
            setHardwareConnected(true);
          }
        }).catch((err: any) => {
          if (err?.name !== 'SecurityError') {
            console.log('WebUSB pairing query bypassed:', err);
          }
        });

        const onConnect = () => setHardwareConnected(true);
        const onDisconnect = () => {
          nav.usb.getDevices().then((devices: any[]) => {
            if (devices.length === 0) setHardwareConnected(false);
          }).catch(() => setHardwareConnected(false));
        };

        nav.usb.addEventListener('connect', onConnect);
        nav.usb.addEventListener('disconnect', onDisconnect);
        return () => {
          try {
            nav.usb.removeEventListener('connect', onConnect);
            nav.usb.removeEventListener('disconnect', onDisconnect);
          } catch(e) {}
        };
      }
    } catch (e: any) {
      console.log("WebUSB policy blocked, skipping detection");
    }
  }, []);

  // Restore saved soundfont preset preference & pre-warm Furnace WASM DSP bundle
  useEffect(() => {
    void FurnaceBridge.ensureWasmLoaded();
    void restoreSavedSoundFontsFromCookies();
    const savedSf = getSavedSelectedSoundFont();
    if (savedSf && savedSf !== 'gm_piano') {
      setChannels(prev => prev.map((ch, idx) => {
        if (ch.chip.includes('SoundFont') || ch.chip.includes('MIDI')) {
          return {
            ...ch,
            soundFontPreset: idx === 9 ? 'gm_drums' : savedSf
          };
        }
        return ch;
      }));
    }
  }, []);

  // Background OTA auto-updater when running inside packaged Windows EXE or Android APK
  useEffect(() => {
    const unsub = subscribePackageUpdate((nextState) => {
      setPackageUpdate(nextState);
    });
    const stopUpdater = initPackageAutoUpdater();
    return () => {
      unsub();
      stopUpdater();
    };
  }, []);

  useEffect(() => {
    if (
      packageUpdate.isPackaged &&
      packageUpdate.status === 'ready' &&
      !packageUpdate.dismissed &&
      !isPlaying
    ) {
      const timer = setTimeout(() => {
        if (!isPlayingRef.current) {
          applyDownloadedPackageUpdateNow();
        }
      }, 2500);
      return () => clearTimeout(timer);
    }
  }, [packageUpdate.isPackaged, packageUpdate.status, packageUpdate.dismissed, isPlaying]);

  // Auto-routing when hardware status updates to active
  useEffect(() => {
    if (hardwareConnected) {
      setChannels(prev => prev.map(ch => {
        if (ch.id === 7 || ch.id === 8) {
          return { ...ch, enabled: true, chip: 'Physical Chip (USB)' };
        }
        return ch;
      }));
    } else {
      setChannels(prev => prev.map(ch => {
        if (ch.chip === 'Physical Chip (USB)') {
          return { ...ch, chip: ch.id === 7 ? 'YM2612 (Sega)' : 'Virtual DAC' };
        }
        return ch;
      }));
    }
  }, [hardwareConnected]);

  // Safety State (Android Auto / CarPlay Standard)
  const [driveMode, setDriveMode] = useState(false);
  const [showDriveWarning, setShowDriveWarning] = useState(true);

  const pendingSeekRatioRef = useRef<number>(0);
  const [midiLiveTotalSec, setMidiLiveTotalSec] = useState<number | null>(null);
  const [liveElapsedSec, setLiveElapsedSec] = useState<number | null>(null);

  const [soundFontLoading, setSoundFontLoading] = useState<SoundFontLoadingState>({
    isLoading: false,
    soundFontName: '',
    progress: 0,
    elapsedMs: 0,
    durationMs: 3000
  });
  const isPlayingRef = useRef(isPlaying);
  isPlayingRef.current = isPlaying;
  const wasPlayingBeforeSfSwapRef = useRef(false);
  const prevSfLoadingRef = useRef(false);

  // Pause active playback during 3-second SoundFont swap loading screen and auto-resume cleanly afterwards
  useEffect(() => {
    const unsub = onSoundFontLoadingChange((next) => {
      setSoundFontLoading(next);
      if (next.isLoading && !prevSfLoadingRef.current) {
        prevSfLoadingRef.current = true;
        wasPlayingBeforeSfSwapRef.current = isPlayingRef.current;
        if (isPlayingRef.current) {
          setIsPlaying(false);
        }
      } else if (!next.isLoading && prevSfLoadingRef.current) {
        prevSfLoadingRef.current = false;
        if (wasPlayingBeforeSfSwapRef.current) {
          wasPlayingBeforeSfSwapRef.current = false;
          setIsPlaying(true);
        }
      }
    });
    return () => unsub();
  }, []);

  // Keep TinyRSid runtime & HVSC duration synchronized cleanly
  useEffect(() => {
    const unsubSid = TinyRsidBridge.subscribe((nextSid) => {
      setSidRuntime(nextSid);
      if (nextSid.hasSidLoaded && nextSid.durationSeconds > 0) {
        setTrackDuration(formatDuration(nextSid.durationSeconds));
      }
    });
    return () => unsubSid();
  }, []);

  const sunvoxChannelsSigRef = useRef<string>('');
  const sunvoxBpmLoadedRef = useRef<string>('');

  // Keep SunVox WASM runtime metadata (real song name, initial BPM, duration, active module channels) synchronized cleanly
  useEffect(() => {
    const unsubSv = SunVoxBridge.subscribe((nextSv) => {
      setSunvoxRuntime(nextSv);
      if (nextSv.hasSunVoxLoaded && nextSv.isReady) {
        if (nextSv.songName) setTrackTitle(nextSv.songName);
        if (nextSv.durationSeconds > 0) setTrackDuration(formatDuration(nextSv.durationSeconds));
        if (nextSv.bpm >= 30 && nextSv.bpm <= 320 && sunvoxBpmLoadedRef.current !== nextSv.fileName) {
          sunvoxBpmLoadedRef.current = nextSv.fileName;
          setBpm(nextSv.bpm);
          setBaseSongBpm(nextSv.bpm);
        }

        const mappedMods = SunVoxBridge.getChannelMappedModules();
        const sig = `${nextSv.fileName}:${mappedMods.map((m) => m.id).join(',')}`;
        if (mappedMods.length > 0 && sig !== sunvoxChannelsSigRef.current) {
          sunvoxChannelsSigRef.current = sig;
          const targetChCount = Math.min(MAX_CHANNELS, Math.max(8, mappedMods.length));
          setTrackChannelsCount(targetChCount);
          setChannels((prev) =>
            prev.map((ch, idx) => {
              const svMod = idx < mappedMods.length ? mappedMods[idx] : null;
              return {
                ...ch,
                enabled: idx < targetChCount,
                chip: 'Virtual DAC (SunVox 2.1.4 WASM)',
                soundFontPreset: undefined,
                label: svMod ? `#${svMod.id.toString().padStart(2, '0')} ${svMod.name}` : undefined,
              };
            })
          );
        }
      } else if (!nextSv.hasSunVoxLoaded) {
        sunvoxChannelsSigRef.current = '';
        sunvoxBpmLoadedRef.current = '';
      }
    });
    return () => unsubSv();
  }, []);

  // Sync full 48-channel extracted SunVox patterns into Aria48 tracker grid & PianoView
  useEffect(() => {
    if (!loadedSunVoxBuffer || sunvoxRuntime.timelineRevision <= 0) return;
    const svPatterns = SunVoxBridge.getExtractedAriaPatterns();
    if (svPatterns && svPatterns.length > 0) {
      setSongPatterns(svPatterns);
      const clampedOrd = Math.max(0, Math.min(svPatterns.length - 1, currentPatternIndex));
      setCurrentPatternIndex(clampedOrd);
      setPatterns(svPatterns[clampedOrd] || svPatterns[0]);
    }
  }, [loadedSunVoxBuffer, sunvoxRuntime.timelineRevision]);

  // Universal USB / Bluetooth Gaming Controller (Xbox / PlayStation / Switch / Steam Deck / 8BitDo / Generic HID)
  const gamepadHandlersRef = useRef({
    onTogglePlay: () => {},
    onStop: () => {},
    onTogglePlayMode: () => {},
    onCycleTab: (_dir: 1 | -1) => {},
    onAdjustBpm: (_delta: number) => {},
    onSelectPatternOffset: (_delta: number) => {},
    onEscape: () => {},
  });
  gamepadHandlersRef.current = {
    onTogglePlay: () => {
      unlockAudioContextSync();
      setIsPlaying((p) => !p);
    },
    onStop: () => {
      setIsPlaying(false);
      setActiveRow(0);
      pendingSeekRatioRef.current = 0;
      setLiveElapsedSec(0);
      stopAllChannelsSound();
    },
    onTogglePlayMode: () => {
      handleSetPlayMode((m) => (m === 'pattern' ? 'song' : 'pattern'));
    },
    onCycleTab: (direction: 1 | -1) => {
      if (driveMode) return;
      const tabs = ['tracker', 'instruments', 'piano', 'mixer', 'chips', 'tinysynth', 'furnace', 'famistudio', 'convert', 'hardware', 'community'];
      setActiveTab((prev) => {
        const idx = tabs.indexOf(prev);
        const curIdx = idx >= 0 ? idx : 0;
        return tabs[(curIdx + direction + tabs.length) % tabs.length];
      });
    },
    onAdjustBpm: (delta: number) => {
      setBpm((prev) => Math.max(30, Math.min(320, prev + delta)));
    },
    onSelectPatternOffset: (delta: number) => {
      handleUserSelectPatternIndex(currentPatternIndex + delta, true);
    },
    onEscape: () => {
      if (isShareApkOpen) {
        setIsShareApkOpen(false);
        return;
      }
      if (showDriveWarning) {
        setShowDriveWarning(false);
        return;
      }
      const modalClose = document.querySelector<HTMLElement>(
        '.fixed.inset-0 button[aria-label="Close"], .fixed.inset-0 [data-close-modal="true"]'
      );
      if (modalClose) {
        modalClose.click();
        return;
      }
      setIsPlaying(false);
      stopAllChannelsSound();
    },
  };

  useEffect(() => {
    return registerGamepadController({
      onTogglePlay: () => gamepadHandlersRef.current.onTogglePlay(),
      onStop: () => gamepadHandlersRef.current.onStop(),
      onTogglePlayMode: () => gamepadHandlersRef.current.onTogglePlayMode(),
      onCycleTab: (dir) => gamepadHandlersRef.current.onCycleTab(dir),
      onAdjustBpm: (delta) => gamepadHandlersRef.current.onAdjustBpm(delta),
      onSelectPatternOffset: (delta) => gamepadHandlersRef.current.onSelectPatternOffset(delta),
      onEscape: () => gamepadHandlersRef.current.onEscape(),
    });
  }, []);

  // Sync channel mute/solo/enable state post-render (avoids cross-component setState during render)
  useEffect(() => {
    syncChannelMuteSolo(channels);
  }, [channels]);

  // Sync real tracker state + offline snapshot buffers into internal VideoRecorder
  useEffect(() => {
    const rate = Math.max(0.25, Math.min(4.0, bpm / (baseSongBpm || 125)));
    let knownDurationSeconds: number | null = null;
    if (loadedSidBuffer) {
      knownDurationSeconds = Math.max(1, sidRuntime.durationSeconds || 135);
    } else if (loadedSunVoxBuffer) {
      knownDurationSeconds = Math.max(1, sunvoxRuntime.durationSeconds || 180);
    } else if (loadedFurBuffer || loadedFtmDiverted) {
      knownDurationSeconds =
        furnaceLiveTotalSec && furnaceLiveTotalSec > 0
          ? furnaceLiveTotalSec
          : parseDurationStringSec(trackDuration);
    } else if (loadedItBuffer) {
      knownDurationSeconds =
        itLiveTotalSec && itLiveTotalSec > 0
          ? itLiveTotalSec / rate
          : parseDurationStringSec(trackDuration);
    } else if (loadedAudioBuffer) {
      knownDurationSeconds = loadedAudioBuffer.duration / rate;
    } else if (loadedMidiBuffer) {
      knownDurationSeconds =
        midiLiveTotalSec && midiLiveTotalSec > 0
          ? midiLiveTotalSec
          : (() => {
              const parsedDur = parseDurationStringSec(trackDuration);
              return parsedDur ? parsedDur / rate : null;
            })();
    } else {
      knownDurationSeconds = parseDurationStringSec(trackDuration);
    }

    setLiveTrackerState({
      songPatterns,
      currentPatternIndex: livePlayheadRef.current.currentPatternIndex,
      activeRow: livePlayheadRef.current.activeRow,
      channels,
      bpm,
      baseSongBpm,
      trackTitle,
      knownDurationSeconds,
      isPlaying: livePlayheadRef.current.isPlaying,
      loadedAudioBuffer,
      loadedMidiBuffer,
      loadedFurBuffer: loadedFurExportBuffer,
      loadedFurFileName,
      loadedFtmDiverted,
      loadedItBuffer,
      loadedItFileName,
      loadedSidBuffer,
      loadedSidFileName,
      sidSubtune: sidRuntime.currentSubtune,
      sidChipOverride: sidRuntime.chipModelOverride,
      sidClockOverride: sidRuntime.clockOverride,
      loadedSunVoxBuffer,
      loadedSunVoxFileName,
      loadedFamiStudioBuffer,
      loadedFamiStudioFileName,
      oscPreset: oscConfig.preset,
      oscAmplifier: oscConfig.amplifier
    });
  }, [
    songPatterns,
    channels,
    bpm,
    baseSongBpm,
    trackTitle,
    trackDuration,
    sidRuntime.durationSeconds,
    sidRuntime.currentSubtune,
    sidRuntime.chipModelOverride,
    sidRuntime.clockOverride,
    sunvoxRuntime.durationSeconds,
    furnaceLiveTotalSec,
    itLiveTotalSec,
    midiLiveTotalSec,
    loadedSidBuffer,
    loadedSidFileName,
    loadedSunVoxBuffer,
    loadedSunVoxFileName,
    loadedFurBuffer,
    loadedFurExportBuffer,
    loadedFurFileName,
    loadedFtmDiverted,
    loadedItBuffer,
    loadedItFileName,
    loadedAudioBuffer,
    loadedMidiBuffer,
    oscConfig.preset,
    oscConfig.amplifier
  ]);

  useEffect(() => {
    setLivePlayhead(currentPatternIndex, activeRow, isPlaying);
  }, [currentPatternIndex, activeRow, isPlaying]);

  // Synchronous Audio Playback Lifecycle (only triggers on play/pause or buffer swap)
  useEffect(() => {
    if (isPlaying) {
      if (loadedSidBuffer) {
        const sidStateSnap = TinyRsidBridge.getState();
        const sidDur = sidStateSnap.durationSeconds || 135;
        const seekSec = pendingSeekRatioRef.current * sidDur;
        const handleSidEnded = () => {
          if (playModeRef.current === 'pattern') {
            const totalPats = Math.max(1, songPatternsRef.current.length);
            const lockedOrd = Math.max(0, Math.min(totalPats - 1, lockedPatternIndexRef.current));
            const startRatio = lockedOrd / totalPats;
            lastPatternLoopSeekMsRef.current = performance.now();
            pendingSeekRatioRef.current = startRatio;
            setCurrentPatternIndex(lockedOrd);
            setActiveRow(0);
            setLiveElapsedSec(startRatio * sidDur);
            void playSidBuffer(loadedSidBuffer, loadedSidFileName, {
              subtune1Based: TinyRsidBridge.getState().currentSubtune,
              seekSeconds: startRatio * sidDur,
              channels,
              onSongEnded: handleSidEnded
            });
            return;
          }
          pendingSeekRatioRef.current = 0;
          setLiveElapsedSec(0);
          setCurrentPatternIndex(0);
          setActiveRow(0);
          setIsPlaying(false);
        };
        void playSidBuffer(loadedSidBuffer, loadedSidFileName, {
          subtune1Based: sidStateSnap.currentSubtune,
          seekSeconds: seekSec,
          channels,
          onSongEnded: handleSidEnded
        });
      } else if (loadedSunVoxBuffer) {
        const svDur = SunVoxBridge.getState().durationSeconds || 180;
        const handleSvEnded = () => {
          if (playModeRef.current === 'pattern') {
            const totalPats = Math.max(1, songPatternsRef.current.length);
            const lockedOrd = Math.max(0, Math.min(totalPats - 1, lockedPatternIndexRef.current));
            const startRatio = lockedOrd / totalPats;
            lastPatternLoopSeekMsRef.current = performance.now();
            pendingSeekRatioRef.current = startRatio;
            setCurrentPatternIndex(lockedOrd);
            setActiveRow(0);
            setLiveElapsedSec(startRatio * svDur);
            void playSunVoxBuffer(loadedSunVoxBuffer, loadedSunVoxFileName, {
              seekRatio: startRatio,
              onSongEnded: handleSvEnded
            });
            return;
          }
          pendingSeekRatioRef.current = 0;
          setLiveElapsedSec(0);
          setCurrentPatternIndex(0);
          setActiveRow(0);
          setIsPlaying(false);
        };
        void playSunVoxBuffer(loadedSunVoxBuffer, loadedSunVoxFileName, {
          seekRatio: pendingSeekRatioRef.current,
          onSongEnded: handleSvEnded
        });
      } else if (loadedFurBuffer || loadedFtmDiverted) {
        furWasActiveRef.current = false;
        let cancelled = false;
        const ctx = unlockAudioContextSync();
        const startFurnace = async () => {
          if (ctx) {
            const furBus = MasterAudioRouter.getEngineInput('FURNACE') || ctx.destination;
            await FurnaceBridge.attachToMasterRouter(ctx, furBus);
            if (cancelled) return;
          }
          await FurnaceBridge.waitForPendingSongLoad();
          if (cancelled) return;
          await FurnaceBridge.ensureWasmLoaded();
          if (cancelled) return;
          FurnaceBridge.setTempoScale(bpm / (baseSongBpm || 150));
          const totalPats = Math.max(1, songPatternsRef.current.length);
          if (playModeRef.current === 'pattern') {
            const lockedOrd = Math.max(0, Math.min(totalPats - 1, lockedPatternIndexRef.current));
            const patStartRatio = lockedOrd / totalPats;
            const patEndRatio = (lockedOrd + 1) / totalPats;
            const curR = pendingSeekRatioRef.current;
            if (curR < patStartRatio || curR >= patEndRatio) {
              FurnaceBridge.seekToOrderRow(lockedOrd, 0, totalPats);
            } else {
              FurnaceBridge.seekToRatio(curR);
            }
          } else {
            FurnaceBridge.seekToRatio(pendingSeekRatioRef.current);
          }
          FurnaceBridge.play();
        };
        void startFurnace();
        return () => {
          cancelled = true;
        };
      } else if (loadedItBuffer) {
        itWasActiveRef.current = false;
        let cancelled = false;
        unlockAudioContextSync();
        const rate = Math.max(0.25, Math.min(4.0, bpm / (baseSongBpm || 125)));
        const startIt = async () => {
          const itState = ImpulseTrackerBridge.getState();
          const totalPats = Math.max(1, songPatternsRef.current.length);
          const lockedOrd = Math.max(0, Math.min(totalPats - 1, lockedPatternIndexRef.current));
          ImpulseTrackerBridge.setPatternLoop(playModeRef.current === 'pattern', lockedOrd);
          let startRatio = pendingSeekRatioRef.current;
          if (playModeRef.current === 'pattern') {
            const patStart = lockedOrd / totalPats;
            const patEnd = (lockedOrd + 1) / totalPats;
            if (startRatio < patStart || startRatio >= patEnd) {
              startRatio = patStart;
              pendingSeekRatioRef.current = patStart;
            }
          }
          if (itState.isLoaded && ImpulseTrackerBridge.getParsedModule()) {
            ImpulseTrackerBridge.setTempoScale(rate);
            if (startRatio > 0 || playModeRef.current === 'pattern') {
              ImpulseTrackerBridge.seekToRatio(startRatio);
            }
            ImpulseTrackerBridge.syncChannelStates(channels);
            await ImpulseTrackerBridge.resume();
          } else {
            await playItBuffer(loadedItBuffer, loadedItFileName, {
              tempoScale: rate,
              startOffsetSeconds: startRatio * (itLiveTotalSec || itState.totalSeconds || 0)
            });
            if (!cancelled) {
              ImpulseTrackerBridge.setPatternLoop(playModeRef.current === 'pattern', lockedOrd);
              ImpulseTrackerBridge.syncChannelStates(channels);
            }
          }
        };
        void startIt();
        return () => {
          cancelled = true;
        };
      } else if (loadedMidiBuffer) {
        const handleMidiEnded = () => {
          if (playModeRef.current === 'pattern') {
            const totalPats = Math.max(1, songPatternsRef.current.length);
            const lockedOrd = Math.max(0, Math.min(totalPats - 1, lockedPatternIndexRef.current));
            const startRatio = lockedOrd / totalPats;
            lastPatternLoopSeekMsRef.current = performance.now();
            pendingSeekRatioRef.current = startRatio;
            setCurrentPatternIndex(lockedOrd);
            setActiveRow(0);
            playMidiBuffer(
              loadedMidiBuffer,
              handleMidiEnded,
              bpm,
              baseSongBpm,
              startRatio,
              loadedMidiFileName
            );
            return;
          }
          pendingSeekRatioRef.current = 0;
          setLiveElapsedSec(0);
          setCurrentPatternIndex(0);
          setActiveRow(0);
          setIsPlaying(false);
        };
        playMidiBuffer(
          loadedMidiBuffer,
          handleMidiEnded,
          bpm,
          baseSongBpm,
          pendingSeekRatioRef.current,
          loadedMidiFileName
        );
        const prog = getMidiPlaybackProgress(bpm, baseSongBpm);
        setMidiLiveTotalSec(prog.totalSeconds);
      } else if (loadedFamiStudioBuffer) {
        const ctx = unlockAudioContextSync();
        if (ctx) FamiStudioBridge.setHostAudioContext(ctx);
        FamiStudioBridge.play(ctx || undefined);
      } else if (loadedAudioBuffer) {
        const startOffset = Math.max(
          0,
          Math.min(loadedAudioBuffer.duration - 0.05, pendingSeekRatioRef.current * loadedAudioBuffer.duration)
        );
        const handleAudioEnded = () => {
          if (playModeRef.current === 'pattern') {
            const totalPats = Math.max(1, songPatternsRef.current.length);
            const lockedOrd = Math.max(0, Math.min(totalPats - 1, lockedPatternIndexRef.current));
            const startRatio = lockedOrd / totalPats;
            const nextOffset = Math.max(0, Math.min(loadedAudioBuffer.duration - 0.05, startRatio * loadedAudioBuffer.duration));
            lastPatternLoopSeekMsRef.current = performance.now();
            pendingSeekRatioRef.current = startRatio;
            setCurrentPatternIndex(lockedOrd);
            setActiveRow(0);
            playDirectAudio(loadedAudioBuffer, nextOffset, handleAudioEnded);
            setAudioPlaybackRate(bpm / (baseSongBpm || 125));
            return;
          }
          pendingSeekRatioRef.current = 0;
          setLiveElapsedSec(0);
          setCurrentPatternIndex(0);
          setActiveRow(0);
          setIsPlaying(false);
        };
        playDirectAudio(loadedAudioBuffer, startOffset, handleAudioEnded);
        const rate = bpm / (baseSongBpm || 125);
        setAudioPlaybackRate(rate);
      }
    } else {
      furWasActiveRef.current = false;
      itWasActiveRef.current = false;
      pauseSidPlayback();
      pauseSunVoxPlayback();
      pauseFurnacePlayback();
      pauseItPlayback();
      FamiStudioBridge.pause();
      stopDirectAudio();
      stopMidiPlayback();
      stopAllChannelsSound();
    }
  }, [isPlaying, loadedAudioBuffer, loadedMidiBuffer, loadedSidBuffer, loadedSunVoxBuffer, loadedFurBuffer, loadedFtmDiverted, loadedItBuffer, loadedFamiStudioBuffer]);

  // Dynamic Audio Playback Rate / Tempo Scaling on BPM changes (does NOT restart the song!)
  useEffect(() => {
    if (loadedAudioBuffer) {
      const rate = bpm / (baseSongBpm || 125);
      setAudioPlaybackRate(rate);
    }
    if (loadedMidiBuffer) {
      setMidiTempoBpm(bpm, baseSongBpm);
      const prog = getMidiPlaybackProgress(bpm, baseSongBpm);
      setMidiLiveTotalSec(prog.totalSeconds);
    }
    if (loadedFurBuffer || loadedFtmDiverted) {
      const rate = bpm / (baseSongBpm || 150);
      FurnaceBridge.setTempoScale(rate);
    }
    if (loadedItBuffer) {
      const rate = bpm / (baseSongBpm || 125);
      ImpulseTrackerBridge.setTempoScale(rate);
    }
    if (loadedFamiStudioBuffer) {
      FamiStudioBridge.setBpm(bpm);
    }
  }, [bpm, baseSongBpm, isPlaying, loadedAudioBuffer, loadedMidiBuffer, loadedFurBuffer, loadedFtmDiverted, loadedItBuffer, loadedFamiStudioBuffer]);

  // Clock-Locked Tracker Row & Pattern Synchronization (SID / SunVox / MIDI / AudioBuffer / Pattern Sequencer)
  useEffect(() => {
    if (!isPlaying) return;

    if (loadedSidBuffer || loadedSunVoxBuffer || loadedFurBuffer || loadedFtmDiverted || loadedItBuffer || loadedFamiStudioBuffer || loadedMidiBuffer || loadedAudioBuffer) {
      const syncTimer = setInterval(() => {
        const pats = songPatterns;
        const rowsPerPat = Math.max(1, pats[0]?.length || 64);
        const totalRows = Math.max(1, pats.length * rowsPerPat);

        let ratio = 0;
        let elapsed = 0;
        if (loadedSidBuffer) {
          const prog = getSidPlaybackProgress();
          ratio = prog.ratio;
          elapsed = prog.elapsedSeconds;
        } else if (loadedSunVoxBuffer) {
          const prog = getSunVoxPlaybackProgress();
          ratio = prog.ratio;
          elapsed = prog.elapsedSeconds;
        } else if (loadedFamiStudioBuffer) {
          const prog = FamiStudioBridge.getPlaybackProgress();
          ratio = prog.ratio;
          elapsed = prog.elapsedSeconds;
          pendingSeekRatioRef.current = ratio;
          setLiveElapsedSec(elapsed);
          const targetPat = Math.max(0, Math.min(pats.length - 1, prog.currentPattern % Math.max(1, pats.length)));
          const patRows = pats[targetPat];
          const targetRow = Math.max(0, Math.min((patRows?.length || rowsPerPat) - 1, prog.currentRow));
          setCurrentPatternIndex((prevPat) => (prevPat !== targetPat ? targetPat : prevPat));
          if (patRows) {
            setPatterns((prevRows) => (prevRows === patRows ? prevRows : patRows));
          }
          setActiveRow(targetRow);
          return;
        } else if (loadedItBuffer) {
          const prog = ImpulseTrackerBridge.getPlaybackProgress();
          if (prog.isPlaying) {
            itWasActiveRef.current = true;
          }
          if (prog.totalSeconds > 0) {
            setItLiveTotalSec(prog.totalSeconds);
          }
          const rate = Math.max(0.25, Math.min(4.0, bpm / (baseSongBpm || 125)));
          pendingSeekRatioRef.current = prog.ratio;
          setLiveElapsedSec(prog.elapsedSeconds / rate);
          const uiPos = ImpulseTrackerBridge.getUiPatternAndRow(prog.orderIdx, prog.rowIdx);
          const targetPat = Math.max(0, Math.min(pats.length - 1, uiPos.patIdx));
          const patRows = pats[targetPat];
          const targetRow = Math.max(0, Math.min((patRows?.length || rowsPerPat) - 1, uiPos.rowIdx));
          if (playModeRef.current === 'pattern' && itWasActiveRef.current && !prog.isPlaying) {
            const lockedOrd = Math.max(0, Math.min(pats.length - 1, lockedPatternIndexRef.current));
            const startRatio = lockedOrd / Math.max(1, pats.length);
            lastPatternLoopSeekMsRef.current = performance.now();
            itWasActiveRef.current = false;
            pendingSeekRatioRef.current = startRatio;
            ImpulseTrackerBridge.setPatternLoop(true, lockedOrd);
            ImpulseTrackerBridge.seekToRatio(startRatio);
            void ImpulseTrackerBridge.resume();
            setCurrentPatternIndex((prevPat) => (prevPat !== lockedOrd ? lockedOrd : prevPat));
            if (pats[lockedOrd]) {
              setPatterns((prevRows) => (prevRows === pats[lockedOrd] ? prevRows : pats[lockedOrd]));
            }
            setActiveRow(0);
            return;
          }
          setCurrentPatternIndex((prevPat) => (prevPat !== targetPat ? targetPat : prevPat));
          if (patRows) {
            setPatterns((prevRows) => (prevRows === patRows ? prevRows : patRows));
          }
          setActiveRow(targetRow);
          if (itWasActiveRef.current && !prog.isPlaying) {
            pendingSeekRatioRef.current = 0;
            setLiveElapsedSec(0);
            setIsPlaying(false);
          }
          return;
        } else if (loadedFurBuffer || loadedFtmDiverted) {
          const prog = FurnaceBridge.getPlaybackProgress();
          if (prog.isPlaying) {
            furWasActiveRef.current = true;
          }
          if (prog.totalSeconds > 0 || prog.elapsedSeconds > 0) {
            setFurnaceLiveTotalSec(Math.max(prog.totalSeconds, prog.elapsedSeconds));
          }
          pendingSeekRatioRef.current = prog.ratio;
          setLiveElapsedSec(prog.elapsedSeconds);
          if (playModeRef.current === 'pattern') {
            const lockedOrd = Math.max(0, Math.min(pats.length - 1, lockedPatternIndexRef.current));
            const nowMs = performance.now();
            if (prog.orderIdx !== lockedOrd || (furWasActiveRef.current && !prog.isPlaying)) {
              if (nowMs - lastPatternLoopSeekMsRef.current > 240) {
                lastPatternLoopSeekMsRef.current = nowMs;
                FurnaceBridge.seekToOrderRow(lockedOrd, 0, pats.length);
                if (!prog.isPlaying) {
                  furWasActiveRef.current = false;
                  FurnaceBridge.play();
                }
              }
            }
            const lockedPatRows = pats[lockedOrd];
            const lockedRow = prog.orderIdx === lockedOrd
              ? Math.max(0, Math.min((lockedPatRows?.length || rowsPerPat) - 1, prog.rowIdx))
              : 0;
            setCurrentPatternIndex((prevPat) => (prevPat !== lockedOrd ? lockedOrd : prevPat));
            if (lockedPatRows) {
              setPatterns((prevRows) => (prevRows === lockedPatRows ? prevRows : lockedPatRows));
            }
            setActiveRow(lockedRow);
            return;
          }
          const targetOrd = Math.max(0, Math.min(pats.length - 1, prog.orderIdx));
          const patRows = pats[targetOrd];
          const targetRow = Math.max(0, Math.min((patRows?.length || rowsPerPat) - 1, prog.rowIdx));
          setCurrentPatternIndex((prevPat) => (prevPat !== targetOrd ? targetOrd : prevPat));
          if (patRows) {
            setPatterns((prevRows) => (prevRows === patRows ? prevRows : patRows));
          }
          setActiveRow(targetRow);
          if (furWasActiveRef.current && !prog.isPlaying) {
            pendingSeekRatioRef.current = 0;
            setLiveElapsedSec(0);
            setIsPlaying(false);
          }
          return;
        } else if (loadedMidiBuffer) {
          const prog = getMidiPlaybackProgress(bpm, baseSongBpm);
          ratio = prog.ratio;
          elapsed = prog.elapsedSeconds;
          setMidiLiveTotalSec(prog.totalSeconds);
        } else if (loadedAudioBuffer) {
          const prog = getDirectAudioProgress();
          ratio = prog.ratio;
          const rate = Math.max(0.25, Math.min(4.0, bpm / (baseSongBpm || 125)));
          elapsed = prog.currentTime / rate;
        }

        if (playModeRef.current === 'pattern') {
          const totalPats = Math.max(1, pats.length);
          const lockedOrd = Math.max(0, Math.min(totalPats - 1, lockedPatternIndexRef.current));
          const startRatio = lockedOrd / totalPats;
          const endRatio = (lockedOrd + 1) / totalPats;
          const nowMs = performance.now();
          const minCooldown = loadedSidBuffer ? 600 : 220;
          if (
            (ratio >= endRatio - 0.0025 || (lockedOrd > 0 && ratio < startRatio - 0.015)) &&
            nowMs - lastPatternLoopSeekMsRef.current > minCooldown
          ) {
            lastPatternLoopSeekMsRef.current = nowMs;
            pendingSeekRatioRef.current = startRatio;
            if (loadedSidBuffer) {
              const sidDur = Math.max(1, sidRuntime.durationSeconds || 135);
              setLiveElapsedSec(startRatio * sidDur);
              void seekSidPlayback(startRatio * sidDur);
            } else if (loadedSunVoxBuffer) {
              const svDur = Math.max(1, sunvoxRuntime.durationSeconds || 180);
              setLiveElapsedSec(startRatio * svDur);
              seekSunVoxPlayback(startRatio * svDur);
            } else if (loadedMidiBuffer) {
              seekMidiPlayback(startRatio, bpm, baseSongBpm);
            } else if (loadedAudioBuffer) {
              const nextOffset = Math.max(0, Math.min(loadedAudioBuffer.duration - 0.05, startRatio * loadedAudioBuffer.duration));
              const onEnded = () => {
                if (playModeRef.current === 'pattern') {
                  const tp = Math.max(1, songPatternsRef.current.length);
                  const lo = Math.max(0, Math.min(tp - 1, lockedPatternIndexRef.current));
                  const sr = lo / tp;
                  pendingSeekRatioRef.current = sr;
                  setCurrentPatternIndex(lo);
                  setActiveRow(0);
                  playDirectAudio(loadedAudioBuffer, Math.max(0, Math.min(loadedAudioBuffer.duration - 0.05, sr * loadedAudioBuffer.duration)), onEnded);
                  setAudioPlaybackRate(bpm / (baseSongBpm || 125));
                  return;
                }
                pendingSeekRatioRef.current = 0;
                setLiveElapsedSec(0);
                setCurrentPatternIndex(0);
                setActiveRow(0);
                setIsPlaying(false);
              };
              playDirectAudio(loadedAudioBuffer, nextOffset, onEnded);
              setAudioPlaybackRate(bpm / (baseSongBpm || 125));
            }
            setCurrentPatternIndex((prevPat) => (prevPat !== lockedOrd ? lockedOrd : prevPat));
            if (pats[lockedOrd]) {
              setPatterns((prevRows) => (prevRows === pats[lockedOrd] ? prevRows : pats[lockedOrd]));
            }
            setActiveRow(0);
            return;
          }
        }

        pendingSeekRatioRef.current = ratio;
        setLiveElapsedSec(elapsed);

        const globalRow = Math.max(0, Math.min(totalRows - 1, Math.floor(ratio * totalRows)));
        const patIdx = Math.floor(globalRow / rowsPerPat);
        const rowIdx = globalRow % rowsPerPat;

        setCurrentPatternIndex((prevPat) => (prevPat !== patIdx ? patIdx : prevPat));
        if (pats[patIdx]) {
          setPatterns((prevRows) => (prevRows === pats[patIdx] ? prevRows : pats[patIdx]));
        }
        setActiveRow(rowIdx);
      }, 50);

      return () => clearInterval(syncTimer);
    }

    // Pattern Sequencer mode (manual pattern editing without loaded audio/MIDI/SID/SunVox/Furnace/FTM/IT)
    const maxRowIndex = Math.max(0, (patterns?.length || 64) - 1);
    const msPerRow = Math.max(15, (60 / Math.max(30, bpm) / 4) * 1000);
    const timer = setInterval(() => {
      setActiveRow((prevRow) => {
        if (prevRow >= maxRowIndex) {
          if (playMode === 'song') {
            setCurrentPatternIndex((prevIdx) => {
              const nextIdx = (prevIdx + 1) % Math.max(1, songPatterns.length);
              if (songPatterns[nextIdx]) {
                setPatterns(songPatterns[nextIdx]);
              }
              return nextIdx;
            });
          }
          return 0;
        }
        return prevRow + 1;
      });
    }, msPerRow);

    return () => {
      clearInterval(timer);
    };
  }, [isPlaying, bpm, baseSongBpm, playMode, songPatterns, loadedMidiBuffer, loadedAudioBuffer, loadedSidBuffer, loadedSunVoxBuffer, loadedFurBuffer, loadedFtmDiverted, loadedItBuffer, loadedFamiStudioBuffer]);

  // Real-time Note Triggering for manual pattern sequencer only
  useEffect(() => {
    if (!isPlaying) {
      lastSequencerStepRef.current = '';
      return;
    }
    if (!loadedAudioBuffer && !loadedMidiBuffer && !loadedSidBuffer && !loadedSunVoxBuffer && !loadedFurBuffer && !loadedFtmDiverted && !loadedItBuffer && !loadedFamiStudioBuffer) {
      const stepKey = `${currentPatternIndex}:${activeRow}`;
      if (lastSequencerStepRef.current === stepKey) return;
      lastSequencerStepRef.current = stepKey;

      const activePat = (songPatterns && songPatterns[currentPatternIndex]) || patterns;
      const rowData = activePat?.[activeRow];
      if (rowData) {
        const stepSec = Math.max(0.05, 60 / Math.max(30, bpm) / 4);
        const anySolo = channels.some(c => c.enabled && c.solo);
        for (let chId = 1; chId <= MAX_CHANNELS; chId++) {
          const cell = rowData[chId];
          const ch = channels.find(c => c.id === chId);
          if (ch && ch.enabled && !ch.mute && (!anySolo || ch.solo) && cell) {
            if (Array.isArray(cell.fx)) {
              for (const fxTok of cell.fx) {
                if (fxTok && fxTok !== '....') {
                  MasterAudioRouter.routeEffect(chId, fxTok, 'FURNACE');
                }
              }
            }
            if (cell.note && cell.note !== '---') {
              if (cell.note === '===' || cell.note === 'OFF') {
                stopChannelSound(chId);
              } else {
                let sustainRows = 1;
                for (let r = activeRow + 1; r < 64 && sustainRows < 16; r++) {
                  const nextNote = activePat[r]?.[chId]?.note;
                  if (nextNote && nextNote !== '---') break;
                  sustainRows++;
                }
                const noteDuration = Math.max(0.24, Math.min(3.5, stepSec * sustainRows));
                const vol =
                  cell.vol && cell.vol !== '..'
                    ? Math.min(100, /^[0-9]+$/.test(cell.vol) ? parseInt(cell.vol, 10) : parseInt(cell.vol, 16))
                    : ch.volume;
                const parsedInst = cell.inst && cell.inst !== '..' ? parseInt(cell.inst, 16) : undefined;
                playNote(
                  chId,
                  ch.chip,
                  cell.note,
                  noteDuration,
                  vol,
                  ch.pan,
                  ch.soundFontPreset,
                  parsedInst !== undefined && !Number.isNaN(parsedInst) ? parsedInst : undefined
                );
              }
            }
          }
        }
      }
    }
  }, [activeRow, isPlaying, loadedAudioBuffer, loadedMidiBuffer, loadedSidBuffer, loadedSunVoxBuffer, loadedFurBuffer, loadedFtmDiverted, loadedItBuffer, loadedFamiStudioBuffer, currentPatternIndex, songPatterns, patterns, channels, bpm]);

  const handleLoadTrack = (tracksJson: string, trackBpm: number) => {
    try {
      setLoadedFtmDiverted(false);
      setLoadedFurBuffer(null);
      setFurnaceLiveTotalSec(null);
      FurnaceBridge.clearLoadedSong();
      setLoadedItBuffer(null);
      setLoadedItMessage(null);
      setItLiveTotalSec(null);
      ImpulseTrackerBridge.clearLoadedSong();
      if (!tracksJson || tracksJson === '{}') {
        setChannels(prev => prev.map((ch, idx) => ({
          ...ch,
          enabled: idx < 6,
          chip: idx === 0 ? 'YM2612 (Sega)' : idx === 4 ? 'Virtual DAC' : 'MOS6581 (SID)',
          volume: 85
        })));
        setBpm(trackBpm);
        setActiveTab('tracker');
        return;
      }

      const parsedChannels = JSON.parse(tracksJson);
      if (Array.isArray(parsedChannels)) {
        setChannels(prev => prev.map(ch => {
          const match = parsedChannels.find(p => p.id === ch.id);
          return match ? { ...ch, ...match } : ch;
        }));
        setBpm(trackBpm);
        setActiveTab('tracker');
      }
    } catch (e) {
      console.log("Error loading track parameters:", e);
    }
  };

  const handleImportMasterSequence = (
    importedPatterns: any[], 
    importedBpm?: number, 
    duration?: string, 
    title?: string, 
    chipType?: string, 
    octaveRange?: string, 
    channelsCount?: number,
    allPatterns?: any[][],
    audioBuffer?: AudioBuffer,
    channelSoundFonts?: { [channelId: number]: string },
    rawMidiBuffer?: ArrayBuffer,
    fileName?: string,
    rawSidBuffer?: ArrayBuffer,
    sidMetadata?: SidHeaderMetadata,
    rawSunVoxBuffer?: ArrayBuffer,
    rawFurnaceBuffer?: ArrayBuffer,
    rawItBuffer?: ArrayBuffer,
    itSongMessage?: string,
    rawFamiStudioBuffer?: ArrayBuffer
  ) => {
    const finalAllPatterns = (allPatterns && allPatterns.length > 0) ? allPatterns : [importedPatterns];
    const resolvedName =
      fileName ||
      (title
        ? `${title}.${rawSidBuffer ? 'sid' : rawSunVoxBuffer ? 'sunvox' : rawFurnaceBuffer ? 'fur' : rawItBuffer ? 'it' : rawFamiStudioBuffer ? 'nsf' : 'mid'}`
        : 'sequence.mid');
    const isFamiTrackerDiverted = Boolean(rawFurnaceBuffer && isFamiTrackerFileName(resolvedName));
    const isFurNative = Boolean(rawFurnaceBuffer && !isFamiTrackerDiverted);
    pendingSeekRatioRef.current = 0;
    lockedPatternIndexRef.current = 0;
    lastPatternLoopSeekMsRef.current = 0;
    setMidiLiveTotalSec(null);
    setFurnaceLiveTotalSec(null);
    setItLiveTotalSec(null);
    setLiveElapsedSec(0);
    setActiveRow(0);
    setSongPatterns(finalAllPatterns);
    setPatterns(importedPatterns || finalAllPatterns[0]);
    setCurrentPatternIndex(0);
    const hasNativeEngine = Boolean(rawSidBuffer || rawSunVoxBuffer || rawFurnaceBuffer || rawItBuffer || rawFamiStudioBuffer);
    setLoadedAudioBuffer(hasNativeEngine ? null : (audioBuffer || null));
    setLoadedMidiBuffer(hasNativeEngine ? null : (rawMidiBuffer || null));
    setLoadedSidBuffer(rawSidBuffer || null);
    setLoadedSunVoxBuffer(rawSunVoxBuffer || null);
    setLoadedFurBuffer(isFurNative ? rawFurnaceBuffer! : null);
    setLoadedFurExportBuffer(rawFurnaceBuffer || null);
    setLoadedFurFileName(rawFurnaceBuffer ? resolvedName : 'module.fur');
    setLoadedFtmDiverted(isFamiTrackerDiverted);
    setLoadedItBuffer(rawItBuffer || null);
    setLoadedItFileName(resolvedName);
    setLoadedItMessage(itSongMessage || null);
    setLoadedFamiStudioBuffer(rawFamiStudioBuffer || null);
    setLoadedFamiStudioFileName(rawFamiStudioBuffer ? resolvedName : 'project.fms');

    let loadedFtMod: FamiTrackerModule | null = null;
    if (rawFamiStudioBuffer) {
      const ctx = unlockAudioContextSync();
      if (ctx) FamiStudioBridge.setHostAudioContext(ctx);
      SunVoxBridge.clearLoadedSunVox();
      TinyRsidBridge.clearLoadedSid();
      FurnaceBridge.clearLoadedSong();
      ImpulseTrackerBridge.clearLoadedSong();
      WorkletSynthBridge.clearCurrentSequence();
      setSoundEnginesConfig({ famiStudio: true });
      if (!FamiStudioBridge.getState().isLoaded) {
        void FamiStudioBridge.loadFromBuffer(rawFamiStudioBuffer, resolvedName);
      }
    } else if (rawItBuffer) {
      unlockAudioContextSync();
      setChiptuneMode('it');
      FamiStudioBridge.clearLoadedSong();
      SunVoxBridge.clearLoadedSunVox();
      TinyRsidBridge.clearLoadedSid();
      FurnaceBridge.clearLoadedSong();
      WorkletSynthBridge.clearCurrentSequence();
      setSoundEnginesConfig({ impulseTracker: true });
      void ImpulseTrackerBridge.loadItBuffer(rawItBuffer, resolvedName).then((loadedMod) => {
        if (loadedMod.durationSeconds > 0) {
          setItLiveTotalSec(loadedMod.durationSeconds);
        }
        if (loadedMod.songMessage && !itSongMessage) {
          setLoadedItMessage(loadedMod.songMessage);
        }
      });
    } else if (rawFurnaceBuffer) {
      setChiptuneMode('fur');
      const ctx = unlockAudioContextSync();
      if (ctx) {
        const furBus = MasterAudioRouter.getEngineInput('FURNACE') || ctx.destination;
        void FurnaceBridge.attachToMasterRouter(ctx, furBus);
      }
      FamiStudioBridge.clearLoadedSong();
      SunVoxBridge.clearLoadedSunVox();
      TinyRsidBridge.clearLoadedSid();
      ImpulseTrackerBridge.clearLoadedSong();
      WorkletSynthBridge.clearCurrentSequence();
      setSoundEnginesConfig({ furnace: true });
      if (isFamiTrackerDiverted) {
        try {
          loadedFtMod = parseFamiTrackerBinary(rawFurnaceBuffer, resolvedName);
          FurnaceBridge.loadFamiTrackerBuffer(rawFurnaceBuffer, resolvedName, loadedFtMod);
        } catch (err) {
          console.warn('FurnaceBridge FamiTracker pre-scan note:', err);
        }
        void FurnaceBridge.loadSongBuffer(rawFurnaceBuffer, resolvedName).then((loadedMeta) => {
          if (loadedFtMod) return;
          const furState = FurnaceBridge.getState();
          const furSystems = furState.systems;
          const totalFurCh = Math.min(
            MAX_CHANNELS,
            Math.max(loadedMeta.channelsCount || 0, furSystems.reduce((s, sys) => s + sys.channels, 0) || 0)
          );
          if (totalFurCh <= 0) return;
          const flatSlots: { label: string; chip: string }[] = [];
          furSystems.forEach((sys) => {
            for (let sub = 0; sub < sys.channels; sub++) {
              flatSlots.push({
                label: `${sys.code} CH ${sub + 1}`,
                chip: sys.name || `${sys.code} (Furnace)`,
              });
            }
          });
          setTrackChannelsCount(totalFurCh);
          setChannels((prev) =>
            prev.map((ch, idx) => ({
              ...ch,
              enabled: idx < totalFurCh,
              chip: flatSlots[idx]?.chip || ch.chip,
              soundFontPreset: undefined,
              label: flatSlots[idx]?.label || ch.label,
            }))
          );
        });
      } else {
        void FurnaceBridge.loadFurBuffer(rawFurnaceBuffer, resolvedName).then((loadedMeta) => {
          const furState = FurnaceBridge.getState();
          if (!furState.loadedSongName || furState.loadedSongName !== loadedMeta.title) return;
          const furSystems = furState.systems;
          const totalFurCh = Math.min(
            MAX_CHANNELS,
            Math.max(loadedMeta.channelsCount || 0, furSystems.reduce((s, sys) => s + sys.channels, 0) || 0)
          );
          if (totalFurCh <= 0) return;
          const flatSlots: { label: string; chip: string }[] = [];
          furSystems.forEach((sys) => {
            for (let sub = 0; sub < sys.channels; sub++) {
              flatSlots.push({
                label: `${sys.code} CH ${sub + 1}`,
                chip: sys.name || `${sys.code} (Furnace)`,
              });
            }
          });
          setTrackChannelsCount(totalFurCh);
          setChannels((prev) =>
            prev.map((ch, idx) => ({
              ...ch,
              enabled: idx < totalFurCh,
              chip: flatSlots[idx]?.chip || ch.chip,
              soundFontPreset: undefined,
              label: flatSlots[idx]?.label || ch.label,
            }))
          );
        });
      }
    } else if (rawSunVoxBuffer) {
      const ctx = unlockAudioContextSync();
      if (ctx) SunVoxBridge.setHostAudioContext(ctx);
      sunvoxBpmLoadedRef.current = '';
      sunvoxChannelsSigRef.current = '';
      setLoadedSunVoxFileName(resolvedName);
      FamiStudioBridge.clearLoadedSong();
      FurnaceBridge.clearLoadedSong();
      TinyRsidBridge.clearLoadedSid();
      ImpulseTrackerBridge.clearLoadedSong();
      WorkletSynthBridge.clearCurrentSequence();
      setSoundEnginesConfig({ sunvox: true });
      const registeredSv = SunVoxBridge.registerSunVoxFile(rawSunVoxBuffer, resolvedName);
      setSunvoxRuntime(registeredSv);
    } else if (rawSidBuffer) {
      FamiStudioBridge.clearLoadedSong();
      SunVoxBridge.clearLoadedSunVox();
      FurnaceBridge.clearLoadedSong();
      ImpulseTrackerBridge.clearLoadedSong();
      setLoadedSidFileName(resolvedName);
      WorkletSynthBridge.clearCurrentSequence();
      const registered = TinyRsidBridge.registerSidFile(rawSidBuffer, resolvedName, sidMetadata?.startSong);
      setSidRuntime(registered);
    } else {
      FamiStudioBridge.clearLoadedSong();
      SunVoxBridge.clearLoadedSunVox();
      TinyRsidBridge.clearLoadedSid();
      FurnaceBridge.clearLoadedSong();
      ImpulseTrackerBridge.clearLoadedSong();
      if (rawMidiBuffer) {
        setLoadedMidiFileName(resolvedName);
        WorkletSynthBridge.registerLoadedSequence(
          rawMidiBuffer,
          resolvedName,
          finalAllPatterns.length,
          finalAllPatterns.length * 64
        );
        syncInitialMidiInstruments(rawMidiBuffer, resolvedName);
      } else {
        WorkletSynthBridge.clearCurrentSequence();
      }
    }

    if (importedBpm) {
      setBpm(importedBpm);
      setBaseSongBpm(importedBpm);
    }
    if (duration) setTrackDuration(duration);
    if (title) setTrackTitle(title);
    if (chipType) setTrackChipType(chipType);
    if (octaveRange) setTrackOctaveRange(octaveRange);

    const furStateSnap = isFurNative ? FurnaceBridge.getState() : null;
    const furFlatSlots: { label: string; chip: string }[] = [];
    if (furStateSnap && furStateSnap.systems.length > 0) {
      furStateSnap.systems.forEach((sys) => {
        for (let sub = 0; sub < sys.channels; sub++) {
          furFlatSlots.push({
            label: `${sys.code} CH ${sub + 1}`,
            chip: sys.name || `${sys.code} (Furnace)`,
          });
        }
      });
    }

    const targetChCount = rawSidBuffer
      ? ((sidMetadata?.chipCount || 1) * 3)
      : loadedFtMod
        ? Math.min(MAX_CHANNELS, loadedFtMod.channels.length)
        : isFurNative
          ? Math.min(MAX_CHANNELS, Math.max(channelsCount || 0, furStateSnap?.totalChannels || 8))
          : (channelsCount || 8);
    setTrackChannelsCount(targetChCount);

    setChannels(prev => {
      const next = prev.map((ch, idx) => {
        const isEnabled = idx < targetChCount;
        let assignedChip = ch.chip;
        let assignedPreset = ch.soundFontPreset;
        let assignedPan = ch.pan;
        let assignedLabel: string | undefined = undefined;

        if (loadedFtMod) {
          const ftCh = idx < loadedFtMod.channels.length ? loadedFtMod.channels[idx] : null;
          assignedPreset = undefined;
          if (ftCh) {
            assignedLabel = ftCh.name;
            if (ftCh.chip === 'VRC6') assignedChip = 'VRC6 (Furnace)';
            else if (ftCh.chip === 'VRC7') assignedChip = 'VRC7 (OPLL FM)';
            else if (ftCh.chip === 'FDS') assignedChip = 'FDS (Famicom Disk)';
            else if (ftCh.chip === 'N163') assignedChip = 'Namco 163';
            else if (ftCh.chip === 'Sunsoft 5B') assignedChip = 'Sunsoft 5B (Furnace)';
            else assignedChip = 'RP2A03 (NES APU)';
          } else {
            assignedChip = 'RP2A03 (NES APU)';
          }
        } else if (isFurNative && furFlatSlots[idx]) {
          assignedPreset = undefined;
          assignedChip = furFlatSlots[idx].chip;
          assignedLabel = furFlatSlots[idx].label;
        } else if (rawSidBuffer) {
          const chipCount = sidMetadata?.chipCount || 1;
          const sidChipIdx = Math.floor(idx / 3);
          const voiceNum = (idx % 3) + 1;
          const sidModelForChip =
            sidChipIdx === 0
              ? sidMetadata?.chipModel
              : sidChipIdx === 1
                ? sidMetadata?.sid2Model
                : sidMetadata?.sid3Model;
          const is8580 = sidModelForChip === 'MOS 8580' || (!sidModelForChip && !sidMetadata?.defaultIs6581);
          assignedChip = is8580 ? 'MOS8580 (C64 SID)' : 'MOS6581 (C64 SID)';
          assignedPreset = undefined;

          if (isEnabled) {
            let panTag = 'C';
            if (chipCount === 1) {
              assignedPan = [50, 35, 65][idx % 3];
              panTag = assignedPan < 45 ? 'L' : assignedPan > 55 ? 'R' : 'C';
            } else if (chipCount === 2) {
              assignedPan = sidChipIdx === 0 ? 25 : 75;
              panTag = sidChipIdx === 0 ? 'L' : 'R';
            } else {
              assignedPan = sidChipIdx === 0 ? 18 : sidChipIdx === 1 ? 50 : 82;
              panTag = sidChipIdx === 0 ? 'L' : sidChipIdx === 1 ? 'C' : 'R';
            }
            assignedLabel = `SID${sidChipIdx + 1} V${voiceNum} · ${panTag}`;
          }
        } else if (rawItBuffer || chipType?.includes('Impulse Tracker')) {
          assignedChip = 'Impulse Tracker (IT Mixer)';
          assignedPreset = undefined;
          if (isEnabled) {
            assignedLabel = `IT Ch ${idx + 1}`;
          }
        } else if (rawSunVoxBuffer || chipType?.includes('SunVox')) {
          assignedChip = 'Virtual DAC (SunVox 2.1.4 WASM)';
          assignedPreset = undefined;
        } else if (channelSoundFonts && channelSoundFonts[ch.id]) {
          assignedPreset = channelSoundFonts[ch.id];
          assignedChip = 'General MIDI (SoundFont)';
        } else if (chipType) {
          if (chipType.includes('MOS8580')) {
            assignedChip = 'MOS8580 (C64 SID)';
            assignedPreset = undefined;
          } else if (chipType.includes('SID') || chipType.includes('MOS6581')) {
            assignedChip = 'MOS6581 (C64 SID)';
            assignedPreset = undefined;
          } else if (chipType.includes('Amiga') || chipType.includes('PAULA')) {
            assignedChip = 'PAULA (Amiga PCM)';
            assignedPreset = `mod_inst_01`;
          } else if (chipType.includes('NES') || chipType.includes('RP2A03')) {
            assignedChip = 'RP2A03 (NES APU)';
            assignedPreset = undefined;
            if (isEnabled && idx < 5) {
              assignedLabel = ['Pulse 1', 'Pulse 2', 'Triangle', 'Noise', 'DPCM'][idx];
            }
          } else if (chipType.includes('Game Boy') || chipType.includes('DMG')) {
            assignedChip = 'DMG-01 (Game Boy)';
            assignedPreset = undefined;
          } else if (chipType.includes('SPC') || chipType.includes('SNES')) {
            assignedChip = 'SPC700 (SNES DSP)';
            assignedPreset = undefined;
          } else if (chipType.includes('MIDI') || chipType.includes('SoundFont')) {
            const midiFallbackPresets = [
              'gm_piano', 'gm_epiano', 'gm_bass', 'gm_guitar',
              'gm_strings', 'gm_brass', 'gm_flute', 'gm_lead',
              'gm_warm_pad', 'gm_drums', 'gm_cello', 'gm_organ',
              'gm_alto_sax', 'gm_vibraphone', 'gm_synth_bass1', 'gm_crystal'
            ];
            assignedChip = 'General MIDI (SoundFont)';
            assignedPreset = idx === 9 ? 'gm_drums' : midiFallbackPresets[idx % midiFallbackPresets.length];
          } else if (chipType.includes('OPL3') || chipType.includes('YMF262')) {
            assignedChip = 'YMF262 (OPL3 FM)';
            assignedPreset = undefined;
          } else {
            assignedChip = 'YM2612 (Sega FM)';
            assignedPreset = undefined;
          }
        }

        return {
          ...ch,
          enabled: isEnabled,
          chip: assignedChip,
          pan: assignedPan,
          soundFontPreset: assignedPreset,
          label: assignedLabel,
          mute: false,
          solo: false
        };
      });
      return next;
    });

    setActiveTab('tracker');
    unlockAudioContextSync();
    setIsPlaying(true);
  };

  const handleGlobalDrop = (e: React.DragEvent<HTMLDivElement>) => {
    // Let dedicated inner dropzones (like Convert tab) handle drops inside themselves unless fallback
    if (activeTab === 'convert') return;
    const dropped = e.dataTransfer?.files?.[0];
    if (!dropped) return;
    e.preventDefault();
    unlockAudioContextSync();
    const reader = new FileReader();
    reader.onload = async (ev) => {
      const rawBuf = ev.target?.result;
      if (!(rawBuf instanceof ArrayBuffer)) return;
      const intake = await resolveArchiveIntake(dropped.name, rawBuf);
      if (!intake) return;
      const targetName = intake.fileName;
      const buf = intake.buffer;
      const lowerName = targetName.toLowerCase();
      if (isSoundFontFileName(targetName)) {
        try {
          await loadSoundFontIntoCoreAndLib(buf, targetName);
        } catch (err) {
          console.warn('Global SoundFont drop error:', err);
        }
        return;
      }
      if (
        lowerName.endsWith('.fui') ||
        lowerName.endsWith('.fuw') ||
        lowerName.endsWith('.dmp') ||
        lowerName.endsWith('.opm') ||
        lowerName.endsWith('.dmc') ||
        lowerName.endsWith('.brr')
      ) {
        try {
          const { FurnaceBridge } = await import('./engines/FurnaceBridge');
          if (lowerName.endsWith('.fui')) {
            FurnaceBridge.importFUI(buf, targetName);
          } else if (lowerName.endsWith('.dmp')) {
            FurnaceBridge.importDMP(buf, targetName);
          } else if (lowerName.endsWith('.opm')) {
            FurnaceBridge.importOPM(new TextDecoder().decode(buf), targetName);
          } else if (lowerName.endsWith('.fuw')) {
            FurnaceBridge.importFUW(buf, targetName);
          } else if (lowerName.endsWith('.dmc') || lowerName.endsWith('.brr')) {
            FurnaceBridge.importSampleFile(buf, targetName);
          }
          setActiveTab('furnace');
        } catch (err) {
          console.warn('Global Furnace resource drop error:', err);
        }
        return;
      }
      try {
        const engineChoice = await requestModuleEngineChoice(targetName);
        if (engineChoice === null) return;
        const { parseChiptuneFileAsync } = await import('./utils/chiptuneParsers');
        const res = await parseChiptuneFileAsync(targetName, buf, engineChoice);
        handleImportMasterSequence(
          res.patterns,
          res.bpm,
          res.duration,
          res.title,
          res.chipType,
          res.octaveRange,
          res.channelsCount,
          res.allPatterns,
          res.audioBuffer,
          res.channelSoundFonts,
          res.rawMidiBuffer,
          res.fileName || targetName,
          res.rawSidBuffer,
          res.sidMetadata,
          res.rawSunVoxBuffer,
          res.rawFurnaceBuffer,
          res.rawItBuffer,
          res.itSongMessage
        );
      } catch (err) {
        console.warn('Global song drop parse error:', err);
      }
    };
    reader.readAsArrayBuffer(dropped);
  };

  return (
    <div
      onDragOver={(e) => {
        if (activeTab !== 'convert') e.preventDefault();
      }}
      onDrop={handleGlobalDrop}
      className="min-h-screen w-full max-w-full overflow-x-hidden flex flex-col font-sans text-xs bg-zinc-950 text-zinc-350 selection:bg-cyan-500/30 selection:text-cyan-200"
    >
      
      {/* HEADER / TOOLBAR */}
      <Header 
        isPlaying={isPlaying} 
        setIsPlaying={setIsPlaying} 
        bpm={bpm} 
        setBpm={setBpm}
        activeRow={activeRow}
        driveMode={driveMode}
        setDriveMode={setDriveMode}
        showDriveWarning={showDriveWarning}
        setShowDriveWarning={setShowDriveWarning}
        hardwareConnected={hardwareConnected}
        setHardwareConnected={setHardwareConnected}
        onImportSequence={handleImportMasterSequence}
        onLoadTrack={handleLoadTrack}
        trackTitle={trackTitle}
        trackDuration={trackDuration}
        trackChipType={trackChipType}
        trackOctaveRange={trackOctaveRange}
        trackChannelsCount={trackChannelsCount}
        channels={channels}
        setChannels={setChannels}
        patterns={patterns}
        songPatterns={songPatterns}
        onSwitchChiptuneMode={handleSwitchChiptuneMode}
        currentChiptuneMode={chiptuneMode}
      />

      {/* GLOBAL SYNCHRONIZED TIME BAR & SCRUBBER */}
      <TimeBar
        isPlaying={isPlaying}
        setIsPlaying={setIsPlaying}
        bpm={bpm}
        activeRow={activeRow}
        setActiveRow={setActiveRow}
        currentPatternIndex={currentPatternIndex}
        setCurrentPatternIndex={(idx) => handleUserSelectPatternIndex(idx, false)}
        playMode={playMode}
        setPlayMode={handleSetPlayMode}
        songPatterns={songPatterns}
        setPatterns={setPatterns}
        trackDuration={trackDuration}
        trackTitle={trackTitle}
        loadedAudioBuffer={loadedAudioBuffer}
        actualTotalSeconds={(() => {
          const liveCur = liveElapsedSec ?? 0;
          if (loadedSidBuffer) {
            return Math.max(1, sidRuntime.durationSeconds || 135, liveCur);
          }
          if (loadedSunVoxBuffer) {
            return Math.max(1, sunvoxRuntime.durationSeconds || 180, liveCur);
          }
          if (loadedFurBuffer || loadedFtmDiverted) {
            if (furnaceLiveTotalSec && furnaceLiveTotalSec > 0) return Math.max(furnaceLiveTotalSec, liveCur);
          }
          const rate = Math.max(0.25, Math.min(4.0, bpm / (baseSongBpm || 125)));
          if (loadedItBuffer) {
            const itTotal = itLiveTotalSec || ImpulseTrackerBridge.getState().totalSeconds;
            if (itTotal && itTotal > 0) return Math.max(itTotal / rate, liveCur);
          }
          if (loadedFamiStudioBuffer) {
            return Math.max(FamiStudioBridge.getPlaybackProgress().totalSeconds, liveCur);
          }
          if (loadedAudioBuffer) {
            return Math.max(loadedAudioBuffer.duration / rate, liveCur);
          }
          if (loadedMidiBuffer) {
            if (midiLiveTotalSec && midiLiveTotalSec > 0) return Math.max(midiLiveTotalSec, liveCur);
            const parsedDur = parseDurationStringSec(trackDuration);
            if (parsedDur) return Math.max(parsedDur / rate, liveCur);
          }
          return null;
        })()}
        actualElapsedSeconds={loadedAudioBuffer || loadedMidiBuffer || loadedSidBuffer || loadedSunVoxBuffer || loadedFurBuffer || loadedFtmDiverted || loadedItBuffer || loadedFamiStudioBuffer ? liveElapsedSec : null}
        midiSubtitles={midiSubtitles}
        hasMidiLoaded={Boolean(loadedMidiBuffer || (loadedItBuffer && loadedItMessage))}
        midiSongTimeSec={
          loadedMidiBuffer || loadedItBuffer
            ? (liveElapsedSec ?? 0) * Math.max(0.25, Math.min(4.0, bpm / (baseSongBpm || 125)))
            : null
        }
        onSeekPosition={(targetSeconds, ratio) => {
          pendingSeekRatioRef.current = ratio;
          const totalPats = Math.max(1, songPatternsRef.current.length);
          const scrubbedOrd = Math.max(0, Math.min(totalPats - 1, Math.floor(ratio * totalPats)));
          lockedPatternIndexRef.current = scrubbedOrd;
          lastPatternLoopSeekMsRef.current = performance.now();
          if (playModeRef.current === 'pattern') {
            ImpulseTrackerBridge.setPatternLoop(true, scrubbedOrd);
          }
          setLiveElapsedSec(targetSeconds);
          if (loadedSidBuffer) {
            void seekSidPlayback(targetSeconds);
          } else if (loadedSunVoxBuffer) {
            seekSunVoxPlayback(targetSeconds);
          } else if (loadedItBuffer) {
            seekItPlayback(ratio);
          } else if (loadedFamiStudioBuffer) {
            FamiStudioBridge.seekRatio(ratio);
          } else if (loadedFurBuffer || loadedFtmDiverted) {
            FurnaceBridge.seekToRatio(ratio);
          } else if (loadedMidiBuffer) {
            if (isPlaying) {
              seekMidiPlayback(ratio, bpm, baseSongBpm);
            } else {
              stopAllChannelsSound();
            }
          } else if (loadedAudioBuffer) {
            if (isPlaying) {
              const audioOffset = Math.max(
                0,
                Math.min(loadedAudioBuffer.duration - 0.05, ratio * loadedAudioBuffer.duration)
              );
              const onEnded = () => {
                if (playModeRef.current === 'pattern') {
                  const tp = Math.max(1, songPatternsRef.current.length);
                  const lo = Math.max(0, Math.min(tp - 1, lockedPatternIndexRef.current));
                  const sr = lo / tp;
                  pendingSeekRatioRef.current = sr;
                  setCurrentPatternIndex(lo);
                  setActiveRow(0);
                  playDirectAudio(loadedAudioBuffer, Math.max(0, Math.min(loadedAudioBuffer.duration - 0.05, sr * loadedAudioBuffer.duration)), onEnded);
                  setAudioPlaybackRate(bpm / (baseSongBpm || 125));
                  return;
                }
                pendingSeekRatioRef.current = 0;
                setLiveElapsedSec(0);
                setCurrentPatternIndex(0);
                setActiveRow(0);
                setIsPlaying(false);
              };
              playDirectAudio(loadedAudioBuffer, audioOffset, onEnded);
              const rate = bpm / (baseSongBpm || 125);
              setAudioPlaybackRate(rate);
            } else {
              stopAllChannelsSound();
            }
          } else {
            // Pattern Sequencer mode: hard-silence any sustaining notes from the previous timestamp before the new row triggers
            stopAllChannelsSound();
          }
        }}
      />

      {/* MAIN CONTAINER LAYOUT */}
      <div className="flex flex-1 min-w-0 overflow-hidden">
        
        {/* SIDE BAR NAVIGATION MODULE */}
        <nav className="w-16 bg-zinc-950 border-r border-zinc-900 flex flex-col items-center py-4 justify-between flex-shrink-0">
          <div className="flex flex-col items-center gap-3 w-full">
            <NavBtn 
              icon={<Monitor />} 
              tab="tracker" 
              active={activeTab} 
              setTab={setActiveTab} 
              label="Tracker" 
              disabled={driveMode} 
            />
            <NavBtn 
              icon={<Box />} 
              tab="instruments" 
              active={activeTab} 
              setTab={setActiveTab} 
              label="Instrument Viewer" 
              disabled={driveMode} 
            />
            <NavBtn 
              icon={<PianoIcon />} 
              tab="piano" 
              active={activeTab} 
              setTab={setActiveTab} 
              label="Piano View" 
              disabled={driveMode} 
            />
            <NavBtn 
              icon={<Settings />} 
              tab="mixer" 
              active={activeTab} 
              setTab={setActiveTab} 
              label="EQ & FX" 
            />
            <NavBtn 
              icon={<Cpu />} 
              tab="chips" 
              active={activeTab} 
              setTab={setActiveTab} 
              label="Chips" 
              disabled={driveMode} 
            />
            <NavBtn 
              icon={<Radio />} 
              tab="tinysynth" 
              active={activeTab} 
              setTab={setActiveTab} 
              label="TinySynth" 
              disabled={driveMode} 
            />
            <NavBtn 
              icon={<Sliders />} 
              tab="furnace" 
              active={activeTab} 
              setTab={setActiveTab} 
              label="Furnace" 
              disabled={driveMode} 
            />
            <NavBtn 
              icon={<Music />} 
              tab="famistudio" 
              active={activeTab} 
              setTab={setActiveTab} 
              label="FamiStudio" 
              disabled={driveMode} 
            />
            <NavBtn 
              icon={<FileAudio />} 
              tab="convert" 
              active={activeTab} 
              setTab={setActiveTab} 
              label="Convert" 
              disabled={driveMode} 
            />
            <NavBtn 
              icon={<Cable />} 
              tab="hardware" 
              active={activeTab} 
              setTab={setActiveTab} 
              label="Hardware" 
              glow={hardwareConnected}
            />
            <NavBtn 
              icon={<Users />} 
              tab="community" 
              active={activeTab} 
              setTab={setActiveTab} 
              label="CR Hub" 
              disabled={driveMode} 
            />
          </div>

          {/* DEDICATED BOTTOM LEFT CORNER SHARE / ANDROID APK SECTION */}
          <div className="flex flex-col items-center gap-1.5 w-full pt-3 border-t border-zinc-900">
            <button
              id="bottom-left-share-apk-btn"
              onClick={() => setIsShareApkOpen(true)}
              className="p-2 rounded-xl w-14 h-14 flex flex-col items-center justify-center gap-0.5 transition-all cursor-pointer relative bg-emerald-950/40 text-emerald-400 hover:text-white hover:bg-emerald-600/30 border border-emerald-500/40 hover:border-emerald-400 shadow-[0_0_15px_rgba(16,185,129,0.25)] group"
              title="Share Workstation & Download Android APK (.apk)"
            >
              <Share2 size={16} className="text-emerald-400 group-hover:scale-110 transition-transform" />
              <span className="text-[7.5px] uppercase tracking-wider font-black text-center leading-tight">Share/APK</span>
              <span className="absolute -top-1 -right-1 flex h-2 w-2">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
              </span>
            </button>
          </div>
        </nav>

        {/* ACTIVE MAIN VIEWPORT CONTAINER */}
        <main className="flex-1 min-w-0 overflow-y-auto overflow-x-hidden p-2 sm:p-4 relative bg-[radial-gradient(ellipse_at_center,_var(--tw-gradient-stops))] from-zinc-900/10 via-zinc-950/40 to-black">
          {driveMode && activeTab !== 'mixer' ? (
            <div className="flex items-center justify-center h-full text-zinc-500 flex-col gap-4 text-center">
               <AlertTriangle size={48} className="text-red-500/70 animate-pulse" />
               <div>
                  <p className="text-sm font-bold text-white uppercase tracking-wider">Features Locked While Driving</p>
                  <p className="text-[10.5px] text-zinc-550 max-w-sm mt-1 font-sans leading-relaxed">
                     Manual sequenced operations and converters are restricted for physical road safety. Use the tactile Mixer panel below to play, tweak sound envelopes, or rotate filters.
                  </p>
               </div>
               <button 
                  onClick={() => setActiveTab('mixer')} 
                  className="px-4 py-2 bg-red-950/20 text-red-400 hover:text-white hover:bg-red-600/30 rounded border border-red-500/35 transition cursor-pointer font-bold text-[10.5px] tracking-wider uppercase"
               >
                  Go to Simplified Mixer
               </button>
            </div>
          ) : (
            <>
              {activeTab === 'tracker' && (
                <TrackerEditor 
                  channels={channels} 
                  setChannels={setChannels} 
                  theme="furnace" 
                  activeRow={activeRow} 
                  setActiveRow={setActiveRow}
                  isPlaying={isPlaying}
                  patterns={patterns}
                  setPatterns={setPatterns}
                  songPatterns={songPatterns}
                  setSongPatterns={setSongPatterns}
                  currentPatternIndex={currentPatternIndex}
                  setCurrentPatternIndex={(idx) => handleUserSelectPatternIndex(idx, true)}
                  playMode={playMode}
                  setPlayMode={handleSetPlayMode}
                  bpm={bpm}
                  setBpm={setBpm}
                  setIsPlaying={setIsPlaying}
                  trackTitle={trackTitle}
                  onSwitchChiptuneMode={handleSwitchChiptuneMode}
                  currentChiptuneMode={chiptuneMode}
                  onSelectSidSubtune={async (sub) => {
                    pendingSeekRatioRef.current = 0;
                    lockedPatternIndexRef.current = 0;
                    lastPatternLoopSeekMsRef.current = 0;
                    setLiveElapsedSec(0);
                    setActiveRow(0);
                    setCurrentPatternIndex(0);
                    const ctx = getAudioContext();
                    await TinyRsidBridge.setSubtune(sub, ctx || undefined);
                    const updated = TinyRsidBridge.getState();
                    setSidRuntime(updated);
                    setTrackDuration(formatDuration(updated.durationSeconds));
                  }}
                  onImportTrack={(duration, title, chipType, importedBpm, octaveRange, channelsCount, allPatterns, audioBuffer, channelSoundFonts, rawMidiBuffer, fileName, rawSidBuffer, sidMetadata, rawSunVoxBuffer, rawFurnaceBuffer, rawItBuffer, itSongMessage) => {
                    handleImportMasterSequence(
                      allPatterns?.[0] || patterns,
                      importedBpm,
                      duration,
                      title,
                      chipType,
                      octaveRange,
                      channelsCount,
                      allPatterns,
                      audioBuffer,
                      channelSoundFonts,
                      rawMidiBuffer,
                      fileName,
                      rawSidBuffer,
                      sidMetadata,
                      rawSunVoxBuffer,
                      rawFurnaceBuffer,
                      rawItBuffer,
                      itSongMessage
                    );
                  }}
                />
              )}
              <TabErrorBoundary resetKey={activeTab} onReturnToTracker={() => setActiveTab('tracker')}>
                <Suspense
                  fallback={
                    <div className="flex items-center justify-center py-16 gap-2 text-xs text-zinc-400">
                      <RefreshCw size={14} className="animate-spin text-cyan-400" />
                      <span>Loading view...</span>
                    </div>
                  }
                >
                  {activeTab === 'instruments' && (
                    <InstrumentViewer3D
                      isPlaying={isPlaying}
                      setIsPlaying={setIsPlaying}
                      bpm={bpm}
                      baseSongBpm={baseSongBpm}
                      songPatterns={songPatterns}
                      currentPatternIndex={currentPatternIndex}
                      activeRow={activeRow}
                      channels={channels}
                      channelPitches={channelPitches}
                      trackTitle={trackTitle}
                      loadedMidiBuffer={loadedMidiBuffer}
                      loadedMidiFileName={loadedMidiFileName}
                      loadedFurBuffer={loadedFurBuffer}
                      loadedFtmDiverted={loadedFtmDiverted}
                      loadedItBuffer={loadedItBuffer}
                      loadedSidBuffer={loadedSidBuffer}
                      loadedSidFileName={loadedSidFileName}
                      loadedSunVoxBuffer={loadedSunVoxBuffer}
                      liveElapsedSec={liveElapsedSec ?? 0}
                      seekRatio={pendingSeekRatioRef.current}
                    />
                  )}
                  {activeTab === 'piano' && (
                    <PianoView
                      isPlaying={isPlaying}
                      setIsPlaying={setIsPlaying}
                      playMode={playMode}
                      setPlayMode={handleSetPlayMode}
                      bpm={bpm}
                      baseSongBpm={baseSongBpm}
                      songPatterns={songPatterns}
                      currentPatternIndex={currentPatternIndex}
                      activeRow={activeRow}
                      channels={channels}
                      setChannels={setChannels}
                      trackTitle={trackTitle}
                      trackChipType={trackChipType}
                      loadedMidiBuffer={loadedMidiBuffer}
                      loadedMidiFileName={loadedMidiFileName}
                      loadedFurBuffer={loadedFurBuffer}
                      loadedFtmDiverted={loadedFtmDiverted}
                      loadedItBuffer={loadedItBuffer}
                      loadedSidBuffer={loadedSidBuffer}
                      loadedSidFileName={loadedSidFileName}
                      loadedSunVoxBuffer={loadedSunVoxBuffer}
                      loadedSunVoxFileName={loadedSunVoxFileName}
                      liveElapsedSec={liveElapsedSec ?? 0}
                      seekRatio={pendingSeekRatioRef.current}
                    />
                  )}
                  {activeTab === 'chips' && (
                    <ChipConfigurator 
                      channels={channels} 
                      setChannels={setChannels} 
                      hardwareConnected={hardwareConnected} 
                    />
                  )}
                  {activeTab === 'tinysynth' && (
                    <TinySynthConfigurator channels={channels} />
                  )}
                  {activeTab === 'furnace' && (
                    <FurnaceControlDeck />
                  )}
                  {activeTab === 'famistudio' && (
                    <FamiStudioDeck
                      onSyncPatterns={(syncedPatterns, _title, nextBpm) => {
                        const keys = Object.keys(syncedPatterns).sort();
                        const list = keys.map((k) => syncedPatterns[k]);
                        if (list.length > 0) {
                          setSongPatterns(list);
                          setCurrentPatternIndex(0);
                          setPatterns(list[0]);
                        }
                        if (nextBpm > 0) {
                          setBpm(nextBpm);
                          setBaseSongBpm(nextBpm);
                        }
                      }}
                    />
                  )}
                  {activeTab === 'mixer' && (
                    <MixerEQ 
                      channels={channels} 
                      setChannels={setChannels}
                      isPlaying={isPlaying} 
                      driveMode={driveMode} 
                      channelPitches={channelPitches}
                      bpm={bpm}
                      oscConfig={oscConfig}
                      setOscConfig={handleSetOscConfig}
                    />
                  )}
                  {activeTab === 'convert' && (
                    <FileConverterUI 
                      onImportSequence={handleImportMasterSequence} 
                    />
                  )}
                  {activeTab === 'hardware' && (
                    <HardwareConnectionScript 
                      hardwareConnected={hardwareConnected} 
                      setHardwareConnected={setHardwareConnected} 
                    />
                  )}
                  {activeTab === 'community' && (
                    <ChiptuneRevolutionsHub />
                  )}
                </Suspense>
              </TabErrorBoundary>
            </>
          )}
        </main>
      </div>

      {/* ANDROID APK & SHARE MODAL */}
      {isShareApkOpen && (
        <TabErrorBoundary resetKey="share-modal">
          <Suspense fallback={null}>
            <ShareApkModal
              isOpen={isShareApkOpen}
              onClose={() => setIsShareApkOpen(false)}
              trackTitle={trackTitle}
            />
          </Suspense>
        </TabErrorBoundary>
      )}

      {/* PACKAGED EXE/APK AUTOMATIC OTA UPDATE TOAST */}
      {packageUpdate.isPackaged &&
        !packageUpdate.dismissed &&
        (packageUpdate.status === 'downloading' || packageUpdate.status === 'ready') && (
          <div
            id="package-ota-update-banner"
            className="fixed bottom-4 right-4 z-[9990] max-w-sm w-[calc(100vw-2rem)] bg-zinc-950/95 border border-cyan-500/45 rounded-xl shadow-[0_12px_36px_rgba(0,0,0,0.7)] p-3.5 text-zinc-100 backdrop-blur-md font-sans"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-bold text-cyan-300 font-mono">
                <RefreshCw
                  size={14}
                  className={packageUpdate.status === 'downloading' ? 'animate-spin' : ''}
                />
                <span>
                  {packageUpdate.status === 'downloading'
                    ? `Updating to v${packageUpdate.availableVersion || ''}...`
                    : `Aria48 v${packageUpdate.availableVersion || ''} Ready`}
                </span>
              </div>
              <button
                onClick={dismissPackageUpdateBanner}
                aria-label="Dismiss update notification"
                className="p-1 text-zinc-400 hover:text-white rounded-md transition cursor-pointer"
              >
                <X size={14} />
              </button>
            </div>

            {packageUpdate.status === 'downloading' ? (
              <div className="mt-2 flex flex-col gap-1.5">
                <div className="w-full h-1.5 bg-zinc-900 rounded-md overflow-hidden">
                  <div
                    className="h-full bg-cyan-400 transition-[width] duration-150"
                    style={{
                      width: `${
                        packageUpdate.progressTotal > 0
                          ? Math.round((packageUpdate.progressDone / packageUpdate.progressTotal) * 100)
                          : 0
                      }%`,
                    }}
                  />
                </div>
                <div className="text-[11px] text-zinc-400 font-mono tabular-nums">
                  Syncing offline assets ({packageUpdate.progressDone}/{packageUpdate.progressTotal})
                </div>
              </div>
            ) : (
              <div className="mt-2.5 flex flex-col gap-2">
                <p className="text-[11px] text-zinc-300 leading-snug">
                  {isPlaying
                    ? 'Update cached offline. Restart when ready without interrupting your song.'
                    : 'Applying new version automatically for this offline app...'}
                </p>
                <div className="flex items-center gap-2">
                  <button
                    onClick={applyDownloadedPackageUpdateNow}
                    className="flex-1 py-1.5 px-3 bg-cyan-600 hover:bg-cyan-500 text-white font-bold rounded-lg text-[11px] transition cursor-pointer whitespace-nowrap"
                  >
                    Apply &amp; Restart
                  </button>
                  <button
                    disabled={savingUpdatedPkg}
                    onClick={async () => {
                      setSavingUpdatedPkg(true);
                      try {
                        await saveUpdatedStandalonePackage();
                      } finally {
                        setSavingUpdatedPkg(false);
                      }
                    }}
                    className="py-1.5 px-2.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-semibold rounded-lg text-[11px] transition cursor-pointer whitespace-nowrap disabled:opacity-60"
                  >
                    {savingUpdatedPkg
                      ? 'Building...'
                      : packageUpdate.platform === 'windows-exe'
                        ? 'Save .EXE'
                        : 'Save .APK'}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

      {/* 3-SECOND SOUNDFONT SWAP LOADING SCREEN */}
      {soundFontLoading.isLoading && (
        <div
          id="soundfont-loading-overlay"
          className="fixed inset-0 z-[9999] bg-black/85 backdrop-blur-md flex items-center justify-center p-4"
        >
          <div className="w-full max-w-md bg-zinc-950 border border-cyan-500/45 rounded-2xl shadow-[0_0_50px_rgba(34,211,238,0.22)] p-6 flex flex-col items-center gap-4">
            <div className="text-[16px] font-black font-mono uppercase tracking-[0.22em] text-cyan-300 text-center">
              LOADING SOUNDFONT
            </div>
            <div className="text-[11px] font-mono text-zinc-400 truncate max-w-full text-center">
              {soundFontLoading.soundFontName || 'SoundFont Bank'}
            </div>

            <div className="w-full h-4 bg-zinc-900 border border-zinc-700/80 rounded-full overflow-hidden p-0.5">
              <div
                className="h-full rounded-full bg-gradient-to-r from-cyan-500 via-sky-400 to-emerald-400 transition-[width] duration-75"
                style={{ width: `${Math.max(0, Math.min(100, soundFontLoading.progress))}%` }}
              />
            </div>

            <div className="w-full flex items-center justify-between text-[12px] font-mono font-bold tabular-nums text-zinc-200 px-1">
              <span className="text-cyan-400">{soundFontLoading.progress}%</span>
              <span className="text-zinc-400">
                {(soundFontLoading.elapsedMs / 1000).toFixed(1)}s / {(soundFontLoading.durationMs / 1000).toFixed(1)}s
              </span>
              <span className="text-amber-300">
                {Math.max(0, (soundFontLoading.durationMs - soundFontLoading.elapsedMs) / 1000).toFixed(1)}s
              </span>
            </div>
          </div>
        </div>
      )}
      <EngineChoiceModalHost />
      <ArchivePickerModalHost />
    </div>
  );
}

// Side Nav button helper for visual precision
interface NavBtnProps {
  icon: React.ReactNode;
  tab: string;
  active: string;
  setTab: (tab: string) => void;
  label: string;
  disabled?: boolean;
  glow?: boolean;
}

function NavBtn({ icon, tab, active, setTab, label, disabled = false, glow = false }: NavBtnProps) {
  return (
    <button 
      id={`nav-btn-${tab}`}
      onClick={() => !disabled && setTab(tab)}
      disabled={disabled}
      className={`p-2.5 rounded-xl w-14 h-14 flex flex-col items-center justify-center gap-1 transition-all cursor-pointer relative ${
        disabled 
          ? 'opacity-15 cursor-not-allowed border border-transparent' 
          : active === tab 
            ? 'bg-cyan-500/15 text-cyan-400 border border-cyan-500/30 shadow-[0_0_12px_rgba(34,211,238,0.2)] font-black animate-none' 
            : glow
              ? 'bg-amber-500/10 text-amber-300 border border-amber-500/35 animate-pulse font-bold shadow-[0_0_15px_rgba(245,158,11,0.2)]'
              : 'text-zinc-500 hover:text-zinc-300 hover:bg-zinc-900/40 border border-transparent'
      }`}
      title={label}
    >
      {React.cloneElement(icon as React.ReactElement<{ size?: number }>, { size: 16 })}
      <span
        className={`uppercase font-semibold text-center ${
          label.length > 12
            ? 'text-[6.5px] tracking-tight max-w-[54px] leading-[1.08] whitespace-normal'
            : label.length > 8
              ? 'text-[7px] tracking-tight max-w-[54px] leading-tight whitespace-nowrap'
              : 'text-[8px] tracking-wider truncate max-w-[50px] leading-tight whitespace-nowrap'
        }`}
      >
        {label}
      </span>
      {glow && (
        <span className="absolute -top-0.5 -right-0.5 flex h-1.5 w-1.5">
          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-amber-400 opacity-75"></span>
          <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-amber-500"></span>
        </span>
      )}
    </button>
  );
}

function PianoIcon({ size = 16 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.85}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="2" y="4" width="20" height="16" rx="2" />
      <path d="M7 14v6" />
      <path d="M12 14v6" />
      <path d="M17 14v6" />
      <path d="M5.5 4v10h3V4" fill="currentColor" stroke="none" />
      <path d="M10.5 4v10h3V4" fill="currentColor" stroke="none" />
      <path d="M15.5 4v10h3V4" fill="currentColor" stroke="none" />
    </svg>
  );
}
