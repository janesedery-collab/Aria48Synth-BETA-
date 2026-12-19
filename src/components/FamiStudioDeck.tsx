import React, { useEffect, useRef, useState } from 'react';
import {
  Play,
  Pause,
  Square,
  Upload,
  Download,
  Volume2,
  VolumeX,
  Cpu,
  Music,
  Sliders,
  Disc,
  Radio,
  CheckCircle2,
  Trash2,
  Lock,
  Pencil,
  Check,
  X,
  ArrowRightLeft,
  Plus,
} from 'lucide-react';
import FrameOrderMatrix from './FrameOrderMatrix';
import {
  DMC_RATES_NTSC,
  DMC_RATES_PAL,
  FamiStudioBridge,
  FamiStudioStateSnapshot,
  FAMISTUDIO_ENGINE_ID,
} from '../engines/FamiStudioBridge';
import {
  ALL_FAMISTUDIO_EXPANSIONS,
  FamiStudioExpansion,
  famiStudioSongToAriaPatterns,
  midiToFamiStudioNote,
} from '../engines/famistudioParser';
import { PatternCellData } from '../types';
import {
  getSoundEnginesConfig,
  onSoundEnginesChange,
  setSoundEnginesConfig,
  unlockAudioContextSync,
} from './AudioEngine';

interface FamiStudioDeckProps {
  onSyncPatterns?: (patterns: Record<string, PatternCellData[][]>, title: string, bpm: number) => void;
}

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const BLACK_PITCH_CLASSES = new Set([1, 3, 6, 8, 10]);

const AUDITION_KEYS = Array.from({ length: 88 }, (_, idx) => {
  const note = 21 + idx; // A0 (21) through C8 (108)
  const pc = note % 12;
  const octave = Math.floor(note / 12) - 1;
  return {
    note,
    label: `${NOTE_NAMES[pc]}${octave}`,
    sharp: BLACK_PITCH_CLASSES.has(pc),
  };
});

const DUTY_LABELS = ['12.5%', '25%', '50%', '75%'];

export default function FamiStudioDeck({ onSyncPatterns }: FamiStudioDeckProps) {
  const [snap, setSnap] = useState<FamiStudioStateSnapshot>(() => FamiStudioBridge.getState());
  const [engineEnabled, setEngineEnabled] = useState<boolean>(
    () => getSoundEnginesConfig().famiStudio
  );
  const [selectedCh, setSelectedCh] = useState<number>(0);
  const [selectedInst, setSelectedInst] = useState<number>(0);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [editingDpcmIdx, setEditingDpcmIdx] = useState<number | null>(null);
  const [editingDpcmName, setEditingDpcmName] = useState<string>('');
  const [newMapMidi, setNewMapMidi] = useState<number>(36);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dpcmInputRef = useRef<HTMLInputElement>(null);
  const dpcmSlotInputRef = useRef<HTMLInputElement>(null);
  const dpcmNoteInputRef = useRef<HTMLInputElement>(null);
  const keyboardScrollRef = useRef<HTMLDivElement>(null);
  const targetDpcmAddrRef = useRef<number | null>(null);
  const targetProjDpcmIdxRef = useRef<number | null>(null);
  const targetNoteMidiRef = useRef<number | null>(null);

  useEffect(() => {
    const ctx = unlockAudioContextSync();
    if (ctx) FamiStudioBridge.setHostAudioContext(ctx);
    const unsub = FamiStudioBridge.subscribe((next) => setSnap(next));
    const unsubEng = onSoundEnginesChange((eng) => setEngineEnabled(eng.famiStudio));
    return () => {
      unsub();
      unsubEng();
    };
  }, []);

  const project = FamiStudioBridge.getProject();
  const activeSong = FamiStudioBridge.getActiveSong();
  const activeInst = project.instruments[selectedInst] || project.instruments[0];

  const handleToggleEngine = () => {
    unlockAudioContextSync();
    setSoundEnginesConfig({ famiStudio: !engineEnabled });
  };

  const handlePlayPause = () => {
    const ctx = unlockAudioContextSync();
    if (ctx) FamiStudioBridge.setHostAudioContext(ctx);
    if (snap.isPlaying) {
      FamiStudioBridge.pause();
    } else {
      FamiStudioBridge.play(ctx || undefined);
    }
  };

  const handleStop = () => {
    FamiStudioBridge.stop();
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const ctx = unlockAudioContextSync();
      if (ctx) FamiStudioBridge.setHostAudioContext(ctx);
      const buf = await file.arrayBuffer();
      const loaded = await FamiStudioBridge.loadFromBuffer(buf, file.name);
      const activeIdx = Math.max(0, Math.min(loaded.songs.length - 1, FamiStudioBridge.getState().songIndex || 0));
      const patterns = famiStudioSongToAriaPatterns(loaded, activeIdx);
      const firstSong = loaded.songs[activeIdx] || loaded.songs[0];
      if (onSyncPatterns && firstSong) {
        onSyncPatterns(patterns, loaded.name, firstSong.bpm);
      }
      setSelectedCh(0);
      setSelectedInst(0);
      setStatusMsg(`Loaded "${loaded.name}" (${loaded.sourceFormat.toUpperCase()} · ${loaded.songs.length} song(s), ${loaded.instruments.length} inst).`);
      setTimeout(() => setStatusMsg(null), 4000);
    } catch (err: any) {
      setStatusMsg(`Import failed: ${err?.message || 'Unsupported file'}`);
    }
  };

  const handleImportDpcm = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const ctx = unlockAudioContextSync();
      if (ctx) FamiStudioBridge.setHostAudioContext(ctx);
      const buf = await file.arrayBuffer();
      const res = await FamiStudioBridge.importDpcmSample(buf, file.name);
      setStatusMsg(`Imported DPCM sample "${res.name}" (${res.bytes} bytes). Click it to audition!`);
      setTimeout(() => setStatusMsg(null), 4000);
    } catch (err: any) {
      setStatusMsg(`DPCM import failed: ${err?.message || 'Unsupported sample'}`);
    }
  };

  const handleImportDpcmForSlot = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const targetAddr = targetDpcmAddrRef.current;
    const targetProjIdx = targetProjDpcmIdxRef.current;
    e.target.value = '';
    targetDpcmAddrRef.current = null;
    targetProjDpcmIdxRef.current = null;
    if (!file) return;
    try {
      const ctx = unlockAudioContextSync();
      if (ctx) FamiStudioBridge.setHostAudioContext(ctx);
      const buf = await file.arrayBuffer();
      if (targetAddr !== null) {
        const res = await FamiStudioBridge.importAndOverrideNsfDpcmSlot(targetAddr, buf, file.name);
        const hex = `$${targetAddr.toString(16).toUpperCase().padStart(4, '0')}`;
        setStatusMsg(`Swapped NSF DPCM slot ${hex} → "${res.name}" (${res.bytes} B).`);
        setTimeout(() => setStatusMsg(null), 4000);
      } else if (targetProjIdx !== null) {
        const res = await FamiStudioBridge.importAndSwapProjectDpcmSample(targetProjIdx, buf, file.name);
        setStatusMsg(`Swapped FTM/0CC DPCM sample #${targetProjIdx + 1} → "${res.name}" (${res.bytes} B).`);
        setTimeout(() => setStatusMsg(null), 4000);
      }
    } catch (err: any) {
      setStatusMsg(`DPCM swap failed: ${err?.message || 'Unsupported sample'}`);
    }
  };

  const handleImportDpcmForNote = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const midiNote = targetNoteMidiRef.current;
    e.target.value = '';
    targetNoteMidiRef.current = null;
    if (!file || midiNote === null) return;
    try {
      const ctx = unlockAudioContextSync();
      if (ctx) FamiStudioBridge.setHostAudioContext(ctx);
      const buf = await file.arrayBuffer();
      const existing = snap.dpcmNoteMap?.[midiNote];
      const res = await FamiStudioBridge.importAndAssignDpcmToNote(
        midiNote,
        buf,
        file.name,
        existing?.pitch ?? 15,
        existing?.loop ?? false
      );
      const noteLabel = midiToFamiStudioNote(midiNote);
      setStatusMsg(`Assigned "${res.name}" (${res.bytes} B) to note ${noteLabel} (MIDI ${midiNote}).`);
      setTimeout(() => setStatusMsg(null), 4000);
    } catch (err: any) {
      setStatusMsg(`Per-note DPCM upload failed: ${err?.message || 'Unsupported file'}`);
    }
  };

  const handleConvertNoiseToDpcm = (mode: 'copy' | 'move') => {
    const res = FamiStudioBridge.convertNoiseToDpcm(mode);
    const updatedPatterns = famiStudioSongToAriaPatterns(FamiStudioBridge.getProject(), snap.songIndex);
    onSyncPatterns?.(
      updatedPatterns,
      `${project.name} - ${activeSong?.name || 'Song'}`,
      snap.bpm
    );
    if (res.convertedCount > 0) {
      setStatusMsg(
        `${mode === 'move' ? 'Moved' : 'Copied'} ${res.convertedCount} Noise note(s) into DPCM channel${res.createdDpcmChannel ? ' (added DPCM track)' : ''}.`
      );
    } else {
      setStatusMsg('No active Noise notes found in current song to place into DPCM.');
    }
    setTimeout(() => setStatusMsg(null), 4000);
  };

  const getProjectSlug = () =>
    (project.name || 'famistudio-project').toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'famistudio-project';

  const triggerDownload = (blob: Blob, filename: string, msg: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatusMsg(msg);
    setTimeout(() => setStatusMsg(null), 3500);
  };

  const handleExportTxt = () => {
    const slug = getProjectSlug();
    const text = FamiStudioBridge.exportProjectText();
    triggerDownload(
      new Blob([text], { type: 'text/plain;charset=utf-8' }),
      `${slug}.txt`,
      `Exported "${slug}.txt" (FamiStudio Text).`
    );
  };

  const handleExportNsf = () => {
    const slug = getProjectSlug();
    const bytes = FamiStudioBridge.exportNsf();
    triggerDownload(
      new Blob([new Uint8Array(bytes)], { type: 'application/octet-stream' }),
      `${slug}.nsf`,
      `Exported "${slug}.nsf" (NES Sound Format).`
    );
  };

  const handleExportVgm = () => {
    const slug = getProjectSlug();
    const bytes = FamiStudioBridge.exportVgm();
    triggerDownload(
      new Blob([new Uint8Array(bytes)], { type: 'application/octet-stream' }),
      `${slug}.vgm`,
      `Exported "${slug}.vgm" (VGM 1.70 NES APU).`
    );
  };

  const handleExportFamiToneMusic = () => {
    const slug = getProjectSlug();
    const asm = FamiStudioBridge.exportFamiToneMusic();
    triggerDownload(
      new Blob([asm], { type: 'text/plain;charset=utf-8' }),
      `${slug}_music.s`,
      `Exported "${slug}_music.s" (FamiTone2 Music ASM).`
    );
  };

  const handleExportFamiToneSfx = () => {
    const slug = getProjectSlug();
    const asm = FamiStudioBridge.exportFamiToneSfx();
    triggerDownload(
      new Blob([asm], { type: 'text/plain;charset=utf-8' }),
      `${slug}_sfx.s`,
      `Exported "${slug}_sfx.s" (FamiTone2 SFX ASM).`
    );
  };

  const handleSyncToTracker = () => {
    const patterns = famiStudioSongToAriaPatterns(project, snap.songIndex);
    onSyncPatterns?.(patterns, `${project.name} - ${activeSong?.name || 'Song'}`, snap.bpm);
    setStatusMsg('Synced current FamiStudio song patterns to Tracker & Piano View.');
    setTimeout(() => setStatusMsg(null), 3000);
  };

  const ensureAudioReady = () => {
    const ctx = unlockAudioContextSync();
    if (ctx) FamiStudioBridge.setHostAudioContext(ctx);
  };

  const handleAudition = (midiNote: number) => {
    ensureAudioReady();
    FamiStudioBridge.auditionNote(selectedCh, midiNote, 0.28, selectedInst);
  };

  useEffect(() => {
    const el = keyboardScrollRef.current;
    if (!el) return;
    // Scroll near middle C (C4) on mount
    const whiteKeyW = 30;
    const c4WhiteIndex = 23; // A0, B0, then 3*7 = 21 white keys to C4
    el.scrollLeft = Math.max(0, c4WhiteIndex * whiteKeyW - el.clientWidth * 0.35);
  }, []);

  return (
    <div className="h-full w-full flex flex-col gap-4 overflow-y-auto font-mono text-zinc-200 pb-6">
      <input
        ref={fileInputRef}
        type="file"
        accept=".fms,.txt,.ftm,.0cc,.fti,.mid,.midi,.nsf,.nsfe"
        onChange={(e) => void handleImportFile(e)}
        className="hidden"
      />
      <input
        ref={dpcmInputRef}
        type="file"
        accept=".dmc,.bin,.wav,.mp3,.ogg,.flac"
        onChange={(e) => void handleImportDpcm(e)}
        className="hidden"
      />
      <input
        ref={dpcmSlotInputRef}
        type="file"
        accept=".dmc,.bin,.wav,.mp3,.ogg,.flac"
        onChange={(e) => void handleImportDpcmForSlot(e)}
        className="hidden"
      />
      <input
        ref={dpcmNoteInputRef}
        type="file"
        accept=".dmc,.bin,.wav,.mp3,.ogg,.flac"
        onChange={(e) => void handleImportDpcmForNote(e)}
        className="hidden"
      />

      {/* Header & Transport */}
      <div className="bg-zinc-950 border border-zinc-800 rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-lg bg-rose-950/50 border border-rose-500/40 flex items-center justify-center shrink-0">
            <Radio size={18} className="text-rose-400" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-sm font-bold text-white tracking-wide">
                FamiStudio Engine Deck
              </h2>
              <span className="text-[10px] text-zinc-500">{FAMISTUDIO_ENGINE_ID}</span>
            </div>
            <p className="text-[11px] text-zinc-400 font-sans truncate">
              {project.name} · NES 2A03{snap.expansions.length > 0 ? ` + ${snap.expansions.join(', ')}` : ''} · {snap.pal ? 'PAL 50Hz' : 'NTSC 60Hz'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={handleToggleEngine}
            className={`px-3 py-1.5 rounded-lg border text-[11px] font-bold transition cursor-pointer ${
              engineEnabled
                ? 'bg-emerald-950/60 border-emerald-500/60 text-emerald-300'
                : 'bg-zinc-900 border-zinc-700 text-zinc-400 hover:text-zinc-200'
            }`}
          >
            {engineEnabled ? 'Engine ON' : 'Engine OFF'}
          </button>
          <button
            type="button"
            onClick={handlePlayPause}
            className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-[11px] font-bold flex items-center gap-1.5 cursor-pointer"
          >
            {snap.isPlaying ? <Pause size={13} /> : <Play size={13} />}
            {snap.isPlaying ? 'Pause' : 'Play'}
          </button>
          <button
            type="button"
            onClick={handleStop}
            className="px-2.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-200 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
          >
            <Square size={12} />
            Stop
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-cyan-600/50 text-cyan-300 text-[11px] font-bold flex items-center gap-1.5 cursor-pointer"
            title="Import .fms, .txt, .ftm, .fti, .mid, .nsf, .nsfe"
          >
            <Upload size={13} />
            Import
          </button>
          <button
            type="button"
            onClick={handleExportTxt}
            className="px-2.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-200 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
            title="Export FamiStudio Text (.txt)"
          >
            <Download size={12} />
            .txt
          </button>
          <button
            type="button"
            onClick={handleExportNsf}
            className="px-2.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-amber-700/60 text-amber-300 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
            title="Export NES Sound Format (.nsf)"
          >
            <Download size={12} />
            .nsf
          </button>
          <button
            type="button"
            onClick={handleExportVgm}
            className="px-2.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-emerald-700/60 text-emerald-300 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
            title="Export VGM 1.70 NES APU (.vgm)"
          >
            <Download size={12} />
            .vgm
          </button>
          <button
            type="button"
            onClick={handleExportFamiToneMusic}
            className="px-2.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-rose-700/60 text-rose-300 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
            title="Export FamiTone2 Music Assembly (.s)"
          >
            <Download size={12} />
            Music .s
          </button>
          <button
            type="button"
            onClick={handleExportFamiToneSfx}
            className="px-2.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-indigo-700/60 text-indigo-300 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
            title="Export FamiTone2 Sound Effects Assembly (.s)"
          >
            <Download size={12} />
            SFX .s
          </button>
        </div>
      </div>

      {statusMsg && (
        <div className="bg-emerald-950/40 border border-emerald-700/50 rounded-lg px-3 py-2 text-[11px] text-emerald-300 flex items-center gap-2">
          <CheckCircle2 size={13} />
          <span>{statusMsg}</span>
        </div>
      )}

      {/* Playback Scrubber & Song Controls */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        <section className="bg-zinc-950 border border-zinc-800 rounded-xl p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2 border-b border-zinc-800/80 pb-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-zinc-100">
              Song & Timing
            </h3>
            <span className="text-[10px] text-zinc-400 tabular-nums">
              PAT {String(snap.currentPattern).padStart(2, '0')} · ROW {String(snap.currentRow).padStart(2, '0')}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
            <label className="flex flex-col gap-1 sm:col-span-2">
              <span className="text-[10px] uppercase tracking-wider text-zinc-400">Active Song</span>
              <select
                value={snap.songIndex}
                onChange={(e) => {
                  const nextIdx = Number(e.target.value);
                  FamiStudioBridge.setSongIndex(nextIdx);
                  const nextProj = FamiStudioBridge.getProject();
                  const nextSong = nextProj.songs[nextIdx];
                  if (onSyncPatterns && nextSong) {
                    const nextPatterns = famiStudioSongToAriaPatterns(nextProj, nextIdx);
                    onSyncPatterns(nextPatterns, `${nextProj.name} - ${nextSong.name}`, nextSong.bpm);
                  }
                }}
                className="bg-zinc-900 border border-zinc-700 rounded-lg px-2 py-1.5 text-zinc-100 text-xs focus:outline-none"
              >
                {project.songs.map((s, i) => (
                  <option key={i} value={i}>
                    {i + 1}. {s.name} ({s.bpm} BPM)
                  </option>
                ))}
              </select>
            </label>

            <div className="flex flex-col gap-1">
              <span className="text-[10px] uppercase tracking-wider text-zinc-400">Region</span>
              <div className="grid grid-cols-2 gap-1">
                <button
                  type="button"
                  onClick={() => FamiStudioBridge.setPal(false)}
                  className={`py-1.5 rounded-lg border text-[10px] font-bold cursor-pointer ${
                    !snap.pal
                      ? 'bg-cyan-950/60 border-cyan-500/60 text-cyan-300'
                      : 'bg-zinc-900 border-zinc-800 text-zinc-400'
                  }`}
                >
                  NTSC
                </button>
                <button
                  type="button"
                  onClick={() => FamiStudioBridge.setPal(true)}
                  className={`py-1.5 rounded-lg border text-[10px] font-bold cursor-pointer ${
                    snap.pal
                      ? 'bg-amber-950/60 border-amber-500/60 text-amber-300'
                      : 'bg-zinc-900 border-zinc-800 text-zinc-400'
                  }`}
                >
                  PAL
                </button>
              </div>
            </div>
          </div>

          <label className="flex flex-col gap-1">
            <div className="flex justify-between text-[10px] text-zinc-400">
              <span>Tempo (BPM)</span>
              <span className="tabular-nums text-zinc-100 font-bold">{snap.bpm} BPM</span>
            </div>
            <input
              type="range"
              min={40}
              max={280}
              value={snap.bpm}
              onChange={(e) => FamiStudioBridge.setBpm(Number(e.target.value))}
              className="accent-rose-400"
            />
          </label>

          <label className="flex flex-col gap-1">
            <div className="flex justify-between text-[10px] text-zinc-400">
              <span>Position</span>
              <span className="tabular-nums text-zinc-200">
                {Math.round(snap.progressRatio * 100)}%
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={1000}
              value={Math.round(snap.progressRatio * 1000)}
              onChange={(e) => FamiStudioBridge.seekRatio(Number(e.target.value) / 1000)}
              className="accent-cyan-400"
            />
          </label>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              onClick={handleSyncToTracker}
              className="px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-emerald-600/50 text-emerald-300 text-[11px] font-bold cursor-pointer"
            >
              Sync Song to Tracker & Piano View
            </button>
          </div>

          <FrameOrderMatrix
            frameCount={Math.max(1, activeSong?.length || 1)}
            currentFrame={snap.currentPattern}
            channelCount={activeSong?.channels.length || 5}
            selectedChannel={selectedCh}
            onSelectChannel={(ch) => setSelectedCh(ch)}
            onSelectFrame={(frameIdx) => {
              FamiStudioBridge.seekToFrame(frameIdx);
            }}
            matrix={
              activeSong
                ? Array.from({ length: Math.max(1, activeSong.length) }, (_, fIdx) =>
                    activeSong.channels.map((ch) => {
                      const ord = ch.order.find((o) => o.time === fIdx);
                      const patNames = Object.keys(ch.patterns);
                      const foundIdx = ord ? patNames.indexOf(ord.pattern) : -1;
                      return foundIdx >= 0 ? foundIdx : 0;
                    })
                  )
                : undefined
            }
          />
        </section>

        {/* Expansion Chip Rack */}
        <section className="bg-zinc-950 border border-zinc-800 rounded-xl p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2 border-b border-zinc-800/80 pb-2">
            <div className="flex items-center gap-2">
              <Cpu size={15} className="text-amber-400" />
              <h3 className="text-xs font-bold uppercase tracking-wider text-zinc-100">
                NES Expansion Audio Rack
              </h3>
            </div>
            <span className="text-[10px] text-zinc-500 font-sans">
              {snap.channelCount} total channels
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <div className="p-2 rounded-lg border border-emerald-600/50 bg-emerald-950/30 text-emerald-300 text-center">
              <div className="text-[11px] font-bold">2A03</div>
              <div className="text-[9px] text-emerald-400/80">Base NES</div>
            </div>
            {ALL_FAMISTUDIO_EXPANSIONS.map((exp: FamiStudioExpansion) => {
              const active = snap.expansions.includes(exp);
              return (
                <button
                  key={exp}
                  type="button"
                  onClick={() => FamiStudioBridge.toggleExpansion(exp)}
                  className={`p-2 rounded-lg border text-center transition cursor-pointer ${
                    active
                      ? 'border-amber-500/60 bg-amber-950/40 text-amber-300'
                      : 'border-zinc-800 bg-zinc-900/50 text-zinc-400 hover:text-zinc-200 hover:border-zinc-700'
                  }`}
                >
                  <div className="text-[11px] font-bold">{exp}</div>
                  <div className="text-[9px] opacity-80">{active ? 'Enabled' : 'Off'}</div>
                </button>
              );
            })}
          </div>

          {/* DPCM Sample Bank */}
          <div className="pt-2 border-t border-zinc-800/70 flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-zinc-400">
                <Disc size={12} className="text-rose-400" />
                <span>DPCM Sample Bank ({project.dpcmSamples.length})</span>
              </div>
              <button
                type="button"
                onClick={() => dpcmInputRef.current?.click()}
                className="px-2 py-1 rounded-md bg-rose-950/40 hover:bg-rose-900/50 border border-rose-500/50 text-rose-200 text-[10px] font-bold flex items-center gap-1 cursor-pointer"
                title="Import raw NES .dmc/.bin or convert .wav/.mp3/.ogg to 1-bit NES DPCM"
              >
                <Upload size={10} />
                Import .DMC / .WAV
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {project.dpcmSamples.length === 0 ? (
                <span className="text-[10px] text-zinc-500">No DPCM samples in project. Import a .dmc or .wav sample.</span>
              ) : (
                project.dpcmSamples.map((s, idx) => {
                  const isEditing = editingDpcmIdx === idx;
                  const commitRename = () => {
                    if (FamiStudioBridge.renameDpcmSample(idx, editingDpcmName)) {
                      setStatusMsg(`Renamed DPCM sample to "${editingDpcmName.trim()}".`);
                      setTimeout(() => setStatusMsg(null), 3000);
                    }
                    setEditingDpcmIdx(null);
                    setEditingDpcmName('');
                  };
                  return (
                    <div
                      key={idx}
                      className="flex items-center rounded-lg bg-zinc-900 border border-zinc-700 overflow-hidden"
                    >
                      {isEditing ? (
                        <div className="flex items-center gap-0.5 px-1 py-0.5">
                          <input
                            type="text"
                            autoFocus
                            value={editingDpcmName}
                            maxLength={48}
                            onChange={(e) => setEditingDpcmName(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') commitRename();
                              if (e.key === 'Escape') {
                                setEditingDpcmIdx(null);
                                setEditingDpcmName('');
                              }
                            }}
                            className="w-24 bg-zinc-950 border border-cyan-500/70 rounded px-1.5 py-0.5 text-[10px] text-zinc-100 focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={commitRename}
                            className="p-0.5 text-emerald-400 hover:bg-zinc-800 rounded cursor-pointer"
                            title="Save sample name"
                          >
                            <Check size={10} />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingDpcmIdx(null);
                              setEditingDpcmName('');
                            }}
                            className="p-0.5 text-zinc-400 hover:text-rose-300 hover:bg-zinc-800 rounded cursor-pointer"
                            title="Cancel rename"
                          >
                            <X size={10} />
                          </button>
                        </div>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              ensureAudioReady();
                              FamiStudioBridge.auditionDpcmSample(idx);
                            }}
                            className="px-2.5 py-1 hover:bg-rose-950/50 text-[10px] text-zinc-200 cursor-pointer"
                            title="Click to audition real 1-bit DPCM sample"
                          >
                            {s.name} ({s.data.byteLength} B)
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingDpcmIdx(idx);
                              setEditingDpcmName(s.name);
                            }}
                            className="px-1.5 py-1 border-l border-zinc-700 text-zinc-500 hover:text-cyan-300 hover:bg-zinc-800 cursor-pointer"
                            title="Rename DPCM sample"
                          >
                            <Pencil size={10} />
                          </button>
                          {s.locked ? (
                            <span
                              className="px-1.5 py-1 border-l border-zinc-700 text-zinc-500 flex items-center"
                              title="Preinstalled DPCM sample (protected)"
                            >
                              <Lock size={10} />
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => FamiStudioBridge.removeDpcmSample(idx)}
                              className="px-1.5 py-1 border-l border-zinc-700 text-zinc-500 hover:text-rose-400 hover:bg-zinc-800 cursor-pointer"
                              title="Remove DPCM sample"
                            >
                              <Trash2 size={10} />
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Live NSF DPCM Drums Monitor & Swapper */}
          {(snap.nsfActive || snap.nsfDpcmSlots.length > 0) && (
            <div className="pt-2 border-t border-zinc-800/70 flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-zinc-400">
                  <Radio size={12} className="text-cyan-400" />
                  <span>NSF DPCM Drums Used ({snap.nsfDpcmSlots.length})</span>
                </div>
                {snap.nsfDpcmSlots.some((s) => s.overrideName) && (
                  <button
                    type="button"
                    onClick={() => FamiStudioBridge.clearAllNsfDpcmOverrides()}
                    className="px-2 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[9px] text-zinc-300 font-bold cursor-pointer"
                  >
                    Reset All
                  </button>
                )}
              </div>

              {snap.nsfDpcmSlots.length === 0 ? (
                <span className="text-[10px] text-zinc-500">
                  Play the NSF to detect which DPCM drum addresses ($C000+) it triggers.
                </span>
              ) : (
                <div className="flex flex-col gap-1.5 max-h-[168px] overflow-y-auto pr-0.5">
                  {snap.nsfDpcmSlots.map((slot) => {
                    const hexAddr = `$${slot.addr.toString(16).toUpperCase().padStart(4, '0')}`;
                    const selectedIdx = slot.overrideName
                      ? project.dpcmSamples.findIndex((s) => s.name === slot.overrideName)
                      : -1;
                    return (
                      <div
                        key={slot.addr}
                        className={`flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border transition ${
                          slot.active
                            ? 'bg-rose-950/40 border-rose-500/70 shadow-[0_0_10px_rgba(244,63,94,0.2)]'
                            : slot.overrideName
                              ? 'bg-cyan-950/25 border-cyan-700/50'
                              : 'bg-zinc-900/60 border-zinc-800'
                        }`}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className={`w-2 h-2 rounded-full shrink-0 ${
                              slot.active
                                ? 'bg-rose-400 shadow-[0_0_6px_rgba(251,113,133,0.9)]'
                                : 'bg-zinc-600'
                            }`}
                          />
                          <div className="min-w-0">
                            <div className="text-[10.5px] font-bold text-zinc-100 tabular-nums flex items-center gap-1.5">
                              <span className="text-cyan-300">{hexAddr}</span>
                              <span className="text-zinc-500 font-normal">
                                {slot.length}B · {(slot.hz / 1000).toFixed(1)}kHz
                                {slot.loop ? ' · LOOP' : ''}
                              </span>
                            </div>
                            <div className="text-[9px] text-zinc-400 tabular-nums">
                              {slot.hits} hit{slot.hits === 1 ? '' : 's'}
                              {slot.overrideName ? ` · Swapped: ${slot.overrideName}` : ' · Original NSF sample'}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          <select
                            value={selectedIdx >= 0 ? String(selectedIdx) : 'orig'}
                            onChange={(e) => {
                              if (e.target.value === 'orig') {
                                FamiStudioBridge.clearNsfDpcmOverride(slot.addr);
                              } else {
                                FamiStudioBridge.overrideNsfDpcmSlot(slot.addr, Number(e.target.value));
                              }
                            }}
                            className="bg-zinc-950 border border-zinc-700 rounded px-1.5 py-1 text-[10px] text-zinc-200 max-w-[130px] focus:outline-none cursor-pointer"
                            title={`Choose DPCM drum sample for ${hexAddr}`}
                          >
                            <option value="orig">Original NSF</option>
                            {project.dpcmSamples.map((s, idx) => (
                              <option key={idx} value={String(idx)}>
                                {s.name}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            onClick={() => {
                              targetDpcmAddrRef.current = slot.addr;
                              dpcmSlotInputRef.current?.click();
                            }}
                            className="px-1.5 py-1 rounded bg-zinc-950 hover:bg-zinc-800 border border-zinc-700 text-cyan-300 text-[9.5px] font-bold cursor-pointer"
                            title={`Upload custom .dmc or .wav to replace ${hexAddr}`}
                          >
                            Swap File
                          </button>
                          {slot.overrideName && (
                            <button
                              type="button"
                              onClick={() => FamiStudioBridge.clearNsfDpcmOverride(slot.addr)}
                              className="px-1.5 py-1 rounded bg-zinc-950 hover:bg-zinc-800 border border-zinc-700 text-zinc-400 hover:text-rose-300 text-[9.5px] cursor-pointer"
                              title={`Revert ${hexAddr} back to original NSF sample`}
                            >
                              Orig
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* FTM / 0CC Module DPCM Sample Swapper */}
          {project.dpcmSamples.some((s) => Boolean(s.originalData)) && (
            <div className="pt-2 border-t border-zinc-800/70 flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-zinc-400">
                  <Disc size={12} className="text-amber-400" />
                  <span>
                    FTM / 0CC DPCM Samples ({project.dpcmSamples.filter((s) => Boolean(s.originalData)).length})
                  </span>
                </div>
              </div>
              <div className="flex flex-col gap-1.5 max-h-[168px] overflow-y-auto pr-0.5">
                {project.dpcmSamples.map((s, idx) => {
                  if (!s.originalData) return null;
                  const selectedIdx = s.overrideName
                    ? project.dpcmSamples.findIndex((cand) => cand.name === s.overrideName)
                    : -1;
                  return (
                    <div
                      key={`ftm-dpcm-${idx}`}
                      className={`flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border transition ${
                        s.overrideName
                          ? 'bg-amber-950/25 border-amber-600/50'
                          : 'bg-zinc-900/60 border-zinc-800'
                      }`}
                    >
                      <div className="min-w-0">
                        <button
                          type="button"
                          onClick={() => {
                            ensureAudioReady();
                            FamiStudioBridge.auditionDpcmSample(idx);
                          }}
                          className="text-[10.5px] font-bold text-zinc-100 hover:text-amber-300 cursor-pointer text-left"
                          title="Click to audition this FTM/0CC DPCM sample"
                        >
                          {s.name}
                        </button>
                        <div className="text-[9px] text-zinc-400 tabular-nums">
                          {s.data.byteLength} B
                          {s.overrideName ? ` · Swapped: ${s.overrideName}` : ' · Original module sample'}
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <select
                          value={selectedIdx >= 0 ? String(selectedIdx) : 'orig'}
                          onChange={(e) => {
                            if (e.target.value === 'orig') {
                              FamiStudioBridge.revertProjectDpcmSample(idx);
                            } else {
                              FamiStudioBridge.swapProjectDpcmSample(idx, Number(e.target.value));
                            }
                          }}
                          className="bg-zinc-950 border border-zinc-700 rounded px-1.5 py-1 text-[10px] text-zinc-200 max-w-[130px] focus:outline-none cursor-pointer"
                          title={`Swap ${s.name} with another DPCM sample`}
                        >
                          <option value="orig">Original Sample</option>
                          {project.dpcmSamples.map((cand, cIdx) =>
                            cIdx === idx ? null : (
                              <option key={cIdx} value={String(cIdx)}>
                                {cand.name}
                              </option>
                            )
                          )}
                        </select>
                        <button
                          type="button"
                          onClick={() => {
                            targetProjDpcmIdxRef.current = idx;
                            dpcmSlotInputRef.current?.click();
                          }}
                          className="px-1.5 py-1 rounded bg-zinc-950 hover:bg-zinc-800 border border-zinc-700 text-amber-300 text-[9.5px] font-bold cursor-pointer"
                          title={`Upload custom .dmc or .wav to replace ${s.name}`}
                        >
                          Swap File
                        </button>
                        {s.overrideName && (
                          <button
                            type="button"
                            onClick={() => FamiStudioBridge.revertProjectDpcmSample(idx)}
                            className="px-1.5 py-1 rounded bg-zinc-950 hover:bg-zinc-800 border border-zinc-700 text-zinc-400 hover:text-rose-300 text-[9.5px] cursor-pointer"
                            title={`Revert ${s.name} back to original sample`}
                          >
                            Orig
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
          {/* Noise (NSF / 0CC / FTM) -> DPCM & Per-Note DPCM Sample Mapper */}
          <div className="pt-2 border-t border-zinc-800/70 flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-zinc-400">
                <ArrowRightLeft size={12} className="text-emerald-400" />
                <span>Noise (NSF / 0CC / FTM) → DPCM & Per-Note Samples</span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => handleConvertNoiseToDpcm('copy')}
                  className="px-2 py-1 rounded-md bg-emerald-950/50 hover:bg-emerald-900/60 border border-emerald-500/50 text-emerald-200 text-[10px] font-bold cursor-pointer"
                  title="Copy Noise channel notes (NSF / 0CC / FTM) into the DPCM channel with per-note samples"
                >
                  Copy Noise → DPCM
                </button>
                <button
                  type="button"
                  onClick={() => handleConvertNoiseToDpcm('move')}
                  className="px-2 py-1 rounded-md bg-cyan-950/50 hover:bg-cyan-900/60 border border-cyan-500/50 text-cyan-200 text-[10px] font-bold cursor-pointer"
                  title="Move Noise channel notes into the DPCM channel"
                >
                  Move Noise → DPCM
                </button>
              </div>
            </div>

            {(snap.nsfActive || snap.sourceFormat === 'nsf' || snap.sourceFormat === 'nsfe') && (
              <div className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-zinc-900/70 border border-zinc-800">
                <span className="text-[10px] text-zinc-300">
                  Live NSF Noise → DPCM Playback
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => FamiStudioBridge.setNsfNoiseToDpcm(!snap.nsfNoiseToDpcm)}
                    className={`px-2 py-0.5 rounded border text-[9.5px] font-bold cursor-pointer ${
                      snap.nsfNoiseToDpcm
                        ? 'bg-emerald-950/70 border-emerald-500/70 text-emerald-300'
                        : 'bg-zinc-950 border-zinc-700 text-zinc-400'
                    }`}
                  >
                    {snap.nsfNoiseToDpcm ? 'Routing ON' : 'Routing OFF'}
                  </button>
                  {snap.nsfNoiseToDpcm && (
                    <button
                      type="button"
                      onClick={() =>
                        FamiStudioBridge.setNsfNoiseToDpcm(true, !snap.nsfMuteRawNoise)
                      }
                      className={`px-2 py-0.5 rounded border text-[9.5px] font-bold cursor-pointer ${
                        snap.nsfMuteRawNoise
                          ? 'bg-amber-950/60 border-amber-500/60 text-amber-300'
                          : 'bg-zinc-950 border-zinc-700 text-zinc-400'
                      }`}
                      title="Mute original LFSR Noise audio when triggering DPCM samples live"
                    >
                      {snap.nsfMuteRawNoise ? 'Mute Raw Noise' : 'Layer Noise + DPCM'}
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Add custom note + Clear row */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <select
                  value={newMapMidi}
                  onChange={(e) => setNewMapMidi(Number(e.target.value))}
                  className="bg-zinc-950 border border-zinc-700 rounded px-1.5 py-1 text-[10px] text-zinc-200 cursor-pointer"
                  title="Pick a note to assign a DPCM sample"
                >
                  {Array.from({ length: 60 }, (_, i) => 24 + i).map((m) => (
                    <option key={m} value={m}>
                      {midiToFamiStudioNote(m)} (MIDI {m})
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => {
                    const fallbackSample = project.dpcmSamples[0]?.name;
                    if (!fallbackSample) {
                      targetNoteMidiRef.current = newMapMidi;
                      dpcmNoteInputRef.current?.click();
                      return;
                    }
                    FamiStudioBridge.setDpcmNoteAssignment(newMapMidi, {
                      sampleName: fallbackSample,
                      pitch: 15,
                      loop: false,
                    });
                  }}
                  className="px-2 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-200 text-[10px] font-bold flex items-center gap-1 cursor-pointer"
                >
                  <Plus size={10} />
                  Add Note
                </button>
              </div>
              {Object.keys(snap.dpcmNoteMap || {}).length > 0 && (
                <button
                  type="button"
                  onClick={() => FamiStudioBridge.clearAllDpcmNoteAssignments()}
                  className="px-2 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[9.5px] text-zinc-400 hover:text-rose-300 cursor-pointer"
                >
                  Clear Map
                </button>
              )}
            </div>

            {(() => {
              const noteRows = FamiStudioBridge.getSongNoiseAndDpcmNotes(snap.songIndex);
              const rates = snap.pal ? DMC_RATES_PAL : DMC_RATES_NTSC;
              if (noteRows.length === 0) {
                return (
                  <span className="text-[10px] text-zinc-500">
                    No Noise or DPCM notes detected in current song yet. Pick a note above and click &quot;Add Note&quot; to assign a DPCM sample.
                  </span>
                );
              }
              return (
                <div className="flex flex-col gap-1.5 max-h-[220px] overflow-y-auto pr-0.5">
                  {noteRows.map((row) => {
                    const curMapping = row.mapping;
                    const curSample = curMapping?.sampleName || '';
                    const curPitch = curMapping?.pitch ?? 15;
                    const curLoop = Boolean(curMapping?.loop);
                    return (
                      <div
                        key={row.midiNote}
                        className={`flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border transition ${
                          curSample
                            ? 'bg-emerald-950/20 border-emerald-700/50'
                            : 'bg-zinc-900/60 border-zinc-800'
                        }`}
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          <button
                            type="button"
                            onClick={() => {
                              ensureAudioReady();
                              FamiStudioBridge.auditionDpcmForNote(row.midiNote);
                            }}
                            className="px-1.5 py-0.5 rounded bg-zinc-950 hover:bg-emerald-950/60 border border-zinc-700 text-emerald-300 text-[10px] font-bold flex items-center gap-1 cursor-pointer"
                            title={`Audition DPCM sample for ${row.label}`}
                          >
                            <Play size={9} />
                            {row.label}
                          </button>
                          <span className="text-[9px] text-zinc-500 tabular-nums">
                            #{row.midiNote}
                            {row.noiseCount > 0 ? ` · Noise×${row.noiseCount}` : ''}
                            {row.dpcmCount > 0 ? ` · DPCM×${row.dpcmCount}` : ''}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-1 shrink-0">
                          <select
                            value={curSample}
                            onChange={(e) => {
                              const nextName = e.target.value;
                              if (!nextName) {
                                FamiStudioBridge.setDpcmNoteAssignment(row.midiNote, null);
                              } else {
                                FamiStudioBridge.setDpcmNoteAssignment(row.midiNote, {
                                  sampleName: nextName,
                                  pitch: curPitch,
                                  loop: curLoop,
                                });
                              }
                            }}
                            className="bg-zinc-950 border border-zinc-700 rounded px-1.5 py-1 text-[10px] text-zinc-200 max-w-[130px] cursor-pointer"
                            title={`Assign DPCM sample to ${row.label}`}
                          >
                            <option value="">-- Unassigned --</option>
                            {project.dpcmSamples.map((s, idx) => (
                              <option key={`${s.name}-${idx}`} value={s.name}>
                                {s.name}
                              </option>
                            ))}
                          </select>

                          <select
                            value={curPitch}
                            disabled={!curSample}
                            onChange={(e) => {
                              if (!curSample) return;
                              FamiStudioBridge.setDpcmNoteAssignment(row.midiNote, {
                                sampleName: curSample,
                                pitch: Number(e.target.value),
                                loop: curLoop,
                              });
                            }}
                            className="bg-zinc-950 border border-zinc-700 rounded px-1 py-1 text-[9.5px] text-zinc-300 tabular-nums disabled:opacity-40 cursor-pointer"
                            title="NES DMC Playback Rate (0..15)"
                          >
                            {rates.map((hz, pIdx) => (
                              <option key={pIdx} value={pIdx}>
                                P{pIdx} ({(hz / 1000).toFixed(1)}k)
                              </option>
                            ))}
                          </select>

                          <button
                            type="button"
                            disabled={!curSample}
                            onClick={() => {
                              if (!curSample) return;
                              FamiStudioBridge.setDpcmNoteAssignment(row.midiNote, {
                                sampleName: curSample,
                                pitch: curPitch,
                                loop: !curLoop,
                              });
                            }}
                            className={`px-1.5 py-1 rounded border text-[9px] font-bold disabled:opacity-40 cursor-pointer ${
                              curLoop
                                ? 'bg-cyan-950/70 border-cyan-500/70 text-cyan-300'
                                : 'bg-zinc-950 border-zinc-700 text-zinc-500'
                            }`}
                            title="Toggle DMC loop flag for this note"
                          >
                            Loop
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              targetNoteMidiRef.current = row.midiNote;
                              dpcmNoteInputRef.current?.click();
                            }}
                            className="px-1.5 py-1 rounded bg-zinc-950 hover:bg-zinc-800 border border-zinc-700 text-emerald-300 text-[9.5px] font-bold cursor-pointer"
                            title={`Upload .dmc/.wav directly for ${row.label}`}
                          >
                            Upload
                          </button>

                          {curSample && (
                            <button
                              type="button"
                              onClick={() =>
                                FamiStudioBridge.setDpcmNoteAssignment(row.midiNote, null)
                              }
                              className="p-1 rounded bg-zinc-950 hover:bg-zinc-800 border border-zinc-700 text-zinc-500 hover:text-rose-300 cursor-pointer"
                              title={`Remove DPCM mapping for ${row.label}`}
                            >
                              <X size={10} />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              );
            })()}
          </div>
        </section>
      </div>

      {/* Channel Matrix */}
      <section className="bg-zinc-950 border border-zinc-800 rounded-xl p-4 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2 border-b border-zinc-800/80 pb-2">
          <h3 className="text-xs font-bold uppercase tracking-wider text-zinc-100">
            Channel Matrix ({activeSong?.channels.length || 0})
          </h3>
          <span className="text-[10px] text-zinc-500 font-sans">Click a channel to audition</span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-2.5">
          {(activeSong?.channels || []).map((ch, idx) => {
            const activeMidi = snap.activeNotes[idx] ?? -1;
            const isSel = selectedCh === idx;
            return (
              <div
                key={`${ch.type}-${idx}`}
                onClick={() => setSelectedCh(idx)}
                className={`p-2.5 rounded-lg border flex flex-col gap-2 cursor-pointer transition ${
                  isSel
                    ? 'bg-zinc-900/90 border-rose-500/60'
                    : 'bg-zinc-900/40 border-zinc-800 hover:border-zinc-700'
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <div className="min-w-0">
                    <div className="text-[11px] font-bold text-zinc-100 truncate">{ch.label}</div>
                    <div className="text-[9px] text-zinc-500 tabular-nums">
                      {ch.expansion} {activeMidi >= 0 ? `· NOTE ${activeMidi}` : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        FamiStudioBridge.setChannelSolo(idx, !ch.solo);
                      }}
                      className={`px-1.5 py-0.5 rounded border text-[9px] font-bold cursor-pointer ${
                        ch.solo
                          ? 'bg-amber-950/60 border-amber-500/60 text-amber-300'
                          : 'bg-zinc-950 border-zinc-700 text-zinc-500'
                      }`}
                    >
                      S
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        FamiStudioBridge.setChannelMute(idx, !ch.mute);
                      }}
                      className={`p-1 rounded border cursor-pointer ${
                        ch.mute
                          ? 'bg-rose-950/60 border-rose-500/60 text-rose-300'
                          : 'bg-zinc-950 border-zinc-700 text-zinc-400'
                      }`}
                    >
                      {ch.mute ? <VolumeX size={11} /> : <Volume2 size={11} />}
                    </button>
                  </div>
                </div>
                <label className="flex flex-col gap-0.5 text-[9px] text-zinc-400" onClick={(e) => e.stopPropagation()}>
                  <div className="flex justify-between tabular-nums">
                    <span>VOL</span>
                    <span className="text-zinc-200">{ch.volume}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={ch.volume}
                    onChange={(e) => FamiStudioBridge.setChannelVolume(idx, Number(e.target.value))}
                    className="accent-rose-400"
                  />
                </label>
              </div>
            );
          })}
        </div>
      </section>

      {/* Instrument & Envelope Editor + Keyboard */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        <section className="bg-zinc-950 border border-zinc-800 rounded-xl p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2 border-b border-zinc-800/80 pb-2">
            <div className="flex items-center gap-2">
              <Sliders size={14} className="text-cyan-400" />
              <h3 className="text-xs font-bold uppercase tracking-wider text-zinc-100">
                Instrument & Duty Editor
              </h3>
            </div>
            <span className="text-[10px] text-zinc-500">{project.instruments.length} inst</span>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {project.instruments.map((inst, idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => setSelectedInst(idx)}
                className={`px-2.5 py-1 rounded-lg border text-[10px] font-bold cursor-pointer ${
                  selectedInst === idx
                    ? 'bg-cyan-950/60 border-cyan-500/60 text-cyan-200'
                    : 'bg-zinc-900 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {String(idx + 1).padStart(2, '0')} · {inst.name}
              </button>
            ))}
          </div>

          {activeInst && (
            <div className="flex flex-col gap-2 pt-1 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] uppercase tracking-wider text-zinc-400">Pulse Duty Cycle</span>
                <div className="flex gap-1">
                  {DUTY_LABELS.map((lbl, d) => (
                    <button
                      key={lbl}
                      type="button"
                      onClick={() => FamiStudioBridge.updateInstrument(selectedInst, { dutyCycle: d })}
                      className={`px-2 py-1 rounded border text-[10px] font-bold cursor-pointer ${
                        activeInst.dutyCycle === d
                          ? 'bg-amber-950/60 border-amber-500/60 text-amber-300'
                          : 'bg-zinc-900 border-zinc-800 text-zinc-400'
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>

              {activeInst.envelopes.Volume && (
                <div className="bg-zinc-900/70 border border-zinc-800 rounded-lg p-2.5 flex flex-col gap-1.5">
                  <div className="flex justify-between text-[10px] text-zinc-400">
                    <span>Volume Envelope</span>
                    <span className="tabular-nums text-zinc-300">
                      Loop: {activeInst.envelopes.Volume.loop >= 0 ? activeInst.envelopes.Volume.loop : 'None'}
                    </span>
                  </div>
                  <div className="flex items-end gap-1 h-12">
                    {activeInst.envelopes.Volume.values.map((v, i) => (
                      <div
                        key={i}
                        className="flex-1 bg-rose-500/80 rounded-t-sm"
                        style={{ height: `${Math.max(8, (v / 15) * 100)}%` }}
                        title={`Step ${i}: ${v}`}
                      />
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </section>

        <section className="bg-zinc-950 border border-zinc-800 rounded-xl p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2 border-b border-zinc-800/80 pb-2">
            <div className="flex items-center gap-2">
              <Music size={14} className="text-rose-400" />
              <h3 className="text-xs font-bold uppercase tracking-wider text-zinc-100">
                Audition Keyboard (88 Keys) · {activeSong?.channels[selectedCh]?.label || 'Pulse 1'}
              </h3>
            </div>
            <span className="text-[10px] text-zinc-500 font-mono">A0–C8</span>
          </div>
          <div ref={keyboardScrollRef} className="overflow-x-auto pb-1.5">
            {(() => {
              const whiteW = 30;
              const blackW = 19;
              const whiteKeys = AUDITION_KEYS.filter((k) => !k.sharp);
              const totalW = whiteKeys.length * whiteW;
              const whiteIndexByMidi = new Map<number, number>();
              whiteKeys.forEach((wk, i) => whiteIndexByMidi.set(wk.note, i));

              return (
                <div className="relative h-24 select-none" style={{ width: totalW }}>
                  {whiteKeys.map((k, idx) => (
                    <button
                      key={k.note}
                      type="button"
                      onClick={() => handleAudition(k.note)}
                      style={{ left: idx * whiteW, width: whiteW }}
                      className="absolute top-0 h-24 bg-zinc-200 hover:bg-white active:bg-rose-200 border border-zinc-400 rounded-b-md text-[8px] font-bold text-zinc-800 flex items-end justify-center pb-1.5 cursor-pointer transition-colors"
                      title={`Play ${k.label}`}
                    >
                      {k.note % 12 === 0 || k.note === 21 ? k.label : ''}
                    </button>
                  ))}
                  {AUDITION_KEYS.filter((k) => k.sharp).map((k) => {
                    const prevWhiteIdx = whiteIndexByMidi.get(k.note - 1) ?? 0;
                    const left = (prevWhiteIdx + 1) * whiteW - blackW * 0.5;
                    return (
                      <button
                        key={k.note}
                        type="button"
                        onClick={() => handleAudition(k.note)}
                        style={{ left, width: blackW }}
                        className="absolute top-0 h-14 z-10 bg-zinc-900 hover:bg-zinc-700 active:bg-rose-600 border border-zinc-950 rounded-b-md text-[7px] font-bold text-zinc-300 flex items-end justify-center pb-1 cursor-pointer transition-colors shadow"
                        title={`Play ${k.label}`}
                      >
                        {k.label.replace('#', '♯')}
                      </button>
                    );
                  })}
                </div>
              );
            })()}
          </div>
        </section>
      </div>
    </div>
  );
}
