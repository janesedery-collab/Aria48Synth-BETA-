import React, { useRef, useState, useCallback, useEffect, useMemo } from 'react';
import { 
  Play, Square, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, 
  Clock, Captions, Volume2, VolumeX, List, X, Repeat, PlayCircle
} from 'lucide-react';
import { unlockAudioContextSync } from './AudioEngine';
import { MidiSubtitleData, getActiveSubtitleState } from '../utils/midiSubtitles';

interface TimeBarProps {
  isPlaying: boolean;
  setIsPlaying: (playing: boolean) => void;
  bpm: number;
  activeRow: number;
  setActiveRow: (row: number) => void;
  currentPatternIndex: number;
  setCurrentPatternIndex: (idx: number) => void;
  songPatterns: any[][];
  setPatterns?: (pattern: any[]) => void;
  trackDuration?: string | null;
  trackTitle?: string | null;
  loadedAudioBuffer?: AudioBuffer | null;
  actualTotalSeconds?: number | null;
  actualElapsedSeconds?: number | null;
  onSeekAudio?: (seconds: number) => void;
  onSeekPosition?: (seconds: number, ratio: number) => void;
  midiSubtitles?: MidiSubtitleData | null;
  hasMidiLoaded?: boolean;
  midiSongTimeSec?: number | null;
  playMode?: 'song' | 'pattern';
  setPlayMode?: (mode: 'song' | 'pattern') => void;
}

export default function TimeBar({
  isPlaying,
  setIsPlaying,
  bpm,
  activeRow,
  setActiveRow,
  currentPatternIndex,
  setCurrentPatternIndex,
  songPatterns,
  setPatterns,
  trackDuration,
  trackTitle,
  loadedAudioBuffer,
  actualTotalSeconds,
  actualElapsedSeconds,
  onSeekAudio,
  onSeekPosition,
  midiSubtitles = null,
  hasMidiLoaded = false,
  midiSongTimeSec = null,
  playMode = 'song',
  setPlayMode
}: TimeBarProps) {
  const scrubberRef = useRef<HTMLDivElement | null>(null);
  const activeSubtitleLineRef = useRef<HTMLButtonElement | null>(null);
  const lastSpokenLineIdxRef = useRef<number>(-1);
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [hoverInfo, setHoverInfo] = useState<{ x: number; pattern: number; row: number; timeStr: string } | null>(null);
  const [subtitlesOpen, setSubtitlesOpen] = useState(false);
  const [showAllSubtitleLines, setShowAllSubtitleLines] = useState(false);
  const [speakSubtitles, setSpeakSubtitles] = useState(false);

  const totalPatterns = Math.max(1, songPatterns.length);
  const rowsPerPattern = Math.max(1, songPatterns[currentPatternIndex]?.length || songPatterns[0]?.length || 64);
  const totalRows = totalPatterns * rowsPerPattern;
  const currentRowGlobal = Math.max(0, Math.min(totalRows - 1, currentPatternIndex * rowsPerPattern + Math.min(rowsPerPattern - 1, activeRow)));

  // Calculate timestamps in seconds (favoring actual audio/MIDI/SID duration scaled by live BPM)
  const secondsPerRow = 60 / Math.max(30, bpm) / 4;
  const estimatedTotalSeconds =
    actualTotalSeconds && actualTotalSeconds > 0
      ? actualTotalSeconds
      : loadedAudioBuffer
        ? loadedAudioBuffer.duration
        : totalRows * secondsPerRow;
  const hasRealElapsed = actualElapsedSeconds !== undefined && actualElapsedSeconds !== null;
  const elapsedSeconds = hasRealElapsed
    ? Math.max(0, actualElapsedSeconds)
    : (totalRows > 1 ? currentRowGlobal / (totalRows - 1) : 0) * estimatedTotalSeconds;
  const totalSeconds = hasRealElapsed
    ? Math.max(estimatedTotalSeconds, elapsedSeconds)
    : estimatedTotalSeconds;
  const progressRatio = hasRealElapsed && totalSeconds > 0
    ? Math.max(0, Math.min(1, elapsedSeconds / totalSeconds))
    : (totalRows > 1 ? currentRowGlobal / (totalRows - 1) : 0);

  const formatTime = (secs: number) => {
    const safe = Math.max(0, Number.isFinite(secs) ? secs : 0);
    const m = Math.floor(safe / 60);
    const s = Math.floor(safe % 60);
    const ms = Math.floor((safe % 1) * 10);
    return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}.${ms}`;
  };

  const seekToGlobalRow = useCallback((globalRow: number) => {
    const clampedGlobal = Math.max(0, Math.min(totalRows - 1, Math.round(globalRow)));
    const targetPattern = Math.floor(clampedGlobal / rowsPerPattern);
    const targetRow = clampedGlobal % rowsPerPattern;
    const ratio = totalRows > 1 ? clampedGlobal / (totalRows - 1) : 0;

    setCurrentPatternIndex(targetPattern);
    setActiveRow(targetRow);

    if (setPatterns && songPatterns[targetPattern]) {
      setPatterns(songPatterns[targetPattern]);
    }

    const targetSeconds = ratio * totalSeconds;
    onSeekPosition?.(targetSeconds, ratio);
    onSeekAudio?.(targetSeconds);
  }, [totalRows, rowsPerPattern, setCurrentPatternIndex, setActiveRow, setPatterns, songPatterns, totalSeconds, onSeekAudio, onSeekPosition]);

  const handleScrubberPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    unlockAudioContextSync();
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
    setIsScrubbing(true);
    updateScrubPosition(e.clientX);
  };

  const updateScrubPosition = (clientX: number) => {
    if (!scrubberRef.current) return;
    const rect = scrubberRef.current.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const targetGlobalRow = ratio * (totalRows - 1);
    seekToGlobalRow(targetGlobalRow);
  };

  useEffect(() => {
    const handlePointerMove = (e: PointerEvent) => {
      if (isScrubbing) {
        updateScrubPosition(e.clientX);
      }
    };
    const handlePointerUp = () => {
      if (isScrubbing) {
        setIsScrubbing(false);
      }
    };

    if (isScrubbing) {
      window.addEventListener('pointermove', handlePointerMove);
      window.addEventListener('pointerup', handlePointerUp);
      window.addEventListener('pointercancel', handlePointerUp);
    }
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };
  }, [isScrubbing]);

  const handleScrubberHover = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!scrubberRef.current) return;
    const rect = scrubberRef.current.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const targetGlobalRow = Math.round(ratio * (totalRows - 1));
    const pat = Math.floor(targetGlobalRow / rowsPerPattern);
    const row = targetGlobalRow % rowsPerPattern;
    const secs = ratio * totalSeconds;

    setHoverInfo({
      x: e.clientX - rect.left,
      pattern: pat,
      row: row,
      timeStr: formatTime(secs)
    });
  };

  // Jump helpers
  const jumpToStart = () => seekToGlobalRow(0);
  const jumpToEnd = () => seekToGlobalRow(totalRows - 1);
  const jumpPrevPattern = () => {
    const prevPat = Math.max(0, currentPatternIndex - 1);
    seekToGlobalRow(prevPat * rowsPerPattern);
  };
  const jumpNextPattern = () => {
    const nextPat = Math.min(totalPatterns - 1, currentPatternIndex + 1);
    seekToGlobalRow(nextPat * rowsPerPattern);
  };
  const jumpStepRows = (delta: number) => {
    seekToGlobalRow(currentRowGlobal + delta);
  };

  const hasDetectedSubtitles = Boolean(midiSubtitles?.hasSubtitles && midiSubtitles.lines.length > 0);
  const effectiveSubTime =
    midiSongTimeSec !== null && midiSongTimeSec !== undefined
      ? midiSongTimeSec
      : elapsedSeconds;

  const activeSubtitle = useMemo(
    () => getActiveSubtitleState(midiSubtitles, effectiveSubTime),
    [midiSubtitles, effectiveSubTime]
  );

  // Reset spoken line tracking on new MIDI or toggle off
  useEffect(() => {
    lastSpokenLineIdxRef.current = -1;
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try { window.speechSynthesis.cancel(); } catch {}
    }
  }, [midiSubtitles]);

  useEffect(() => {
    if (!speakSubtitles || !subtitlesOpen || !isPlaying || !hasDetectedSubtitles) {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        try { window.speechSynthesis.cancel(); } catch {}
      }
      if (!isPlaying) lastSpokenLineIdxRef.current = -1;
      return;
    }
    const curLine = activeSubtitle.currentLine;
    if (!curLine || curLine.lineIndex === lastSpokenLineIdxRef.current) return;
    lastSpokenLineIdxRef.current = curLine.lineIndex;
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(curLine.fullText);
        utter.rate = Math.max(0.85, Math.min(1.6, bpm / 120));
        window.speechSynthesis.speak(utter);
      } catch {
        // Ignore speech synthesis failures on restricted browsers
      }
    }
  }, [speakSubtitles, subtitlesOpen, isPlaying, hasDetectedSubtitles, activeSubtitle.currentLine, bpm]);

  useEffect(() => {
    if (subtitlesOpen && showAllSubtitleLines && activeSubtitleLineRef.current) {
      try {
        activeSubtitleLineRef.current.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      } catch {}
    }
  }, [subtitlesOpen, showAllSubtitleLines, activeSubtitle.currentLineIndex]);

  const seekToSubtitleTimeSec = (targetNativeSec: number) => {
    const baseDur = Math.max(1, midiSubtitles?.totalDurationSec || totalSeconds || 1);
    const ratio = Math.max(0, Math.min(1, targetNativeSec / baseDur));
    seekToGlobalRow(ratio * (totalRows - 1));
  };

  return (
    <div className="bg-zinc-950/95 border-b border-zinc-800 px-3 py-2 flex flex-col gap-2 font-mono select-none shadow-md z-20">
      
      {/* TIMELINE METRICS & NAVIGATION CONTROLS */}
      <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
        
        {/* LEFT: TRANSPORT SHORTCUTS & TIMELINE JUMP CONTROLS */}
        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            id="timebar-play-toggle-btn"
            onClick={() => {
              unlockAudioContextSync();
              setIsPlaying(!isPlaying);
            }}
            className={`p-1.5 px-2.5 rounded-lg border font-bold text-[10px] uppercase tracking-wider transition cursor-pointer flex items-center gap-1.5 shadow-sm ${
              isPlaying 
                ? 'bg-cyan-600 border-cyan-400 text-white shadow-[0_0_12px_rgba(6,182,212,0.4)]' 
                : 'bg-zinc-900 border-zinc-800 hover:border-cyan-500/50 text-cyan-400 hover:bg-zinc-800'
            }`}
            title={isPlaying ? "Pause Playback (Spacebar)" : "Play Track (Spacebar)"}
          >
            {isPlaying ? <Square size={12} fill="currentColor" /> : <Play size={12} fill="currentColor" />}
            <span>{isPlaying ? 'PAUSE' : 'PLAY'}</span>
          </button>

          {/* JUMP TO START */}
          <button
            id="timebar-jump-start-btn"
            onClick={jumpToStart}
            className="p-1 px-1.5 bg-zinc-900 hover:bg-zinc-800 text-zinc-400 hover:text-white border border-zinc-800 rounded transition cursor-pointer"
            title="Jump to Start (Pattern 0, Row 0)"
          >
            <ChevronsLeft size={13} />
          </button>

          {/* JUMP PREV PATTERN */}
          <button
            id="timebar-prev-pat-btn"
            onClick={jumpPrevPattern}
            disabled={currentPatternIndex === 0}
            className="p-1 px-1.5 bg-zinc-900 hover:bg-zinc-800 text-zinc-400 hover:text-white border border-zinc-800 rounded transition cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed"
            title="Previous Pattern Block"
          >
            <ChevronLeft size={13} />
          </button>

          {/* -16 ROWS */}
          <button
            id="timebar-back-16-btn"
            onClick={() => jumpStepRows(-16)}
            className="px-1.5 py-0.5 bg-zinc-900 hover:bg-zinc-800 text-zinc-400 hover:text-cyan-400 border border-zinc-800 rounded text-[9.5px] font-bold transition cursor-pointer"
            title="Seek back 16 rows"
          >
            -16
          </button>

          {/* +16 ROWS */}
          <button
            id="timebar-forward-16-btn"
            onClick={() => jumpStepRows(16)}
            className="px-1.5 py-0.5 bg-zinc-900 hover:bg-zinc-800 text-zinc-400 hover:text-cyan-400 border border-zinc-800 rounded text-[9.5px] font-bold transition cursor-pointer"
            title="Seek forward 16 rows"
          >
            +16
          </button>

          {/* JUMP NEXT PATTERN */}
          <button
            id="timebar-next-pat-btn"
            onClick={jumpNextPattern}
            disabled={currentPatternIndex >= totalPatterns - 1}
            className="p-1 px-1.5 bg-zinc-900 hover:bg-zinc-800 text-zinc-400 hover:text-white border border-zinc-800 rounded transition cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed"
            title="Next Pattern Block"
          >
            <ChevronRight size={13} />
          </button>

          {/* JUMP TO END */}
          <button
            id="timebar-jump-end-btn"
            onClick={jumpToEnd}
            className="p-1 px-1.5 bg-zinc-900 hover:bg-zinc-800 text-zinc-400 hover:text-white border border-zinc-800 rounded transition cursor-pointer"
            title="Jump to End"
          >
            <ChevronsRight size={13} />
          </button>

          {/* LOOP CURRENT PATTERN TOGGLE */}
          {setPlayMode && (
            <button
              id="timebar-loop-pattern-btn"
              type="button"
              onClick={() => setPlayMode(playMode === 'pattern' ? 'song' : 'pattern')}
              className={`px-2 py-1 rounded-lg border font-bold text-[9.5px] uppercase tracking-wider transition cursor-pointer flex items-center gap-1 whitespace-nowrap ${
                playMode === 'pattern'
                  ? 'bg-cyan-600/85 border-cyan-400 text-white shadow-[0_0_10px_rgba(6,182,212,0.4)]'
                  : 'bg-zinc-900 border-zinc-800 text-zinc-400 hover:text-emerald-300 hover:border-emerald-500/40'
              }`}
              title={
                playMode === 'pattern'
                  ? `Repeating current pattern (P${currentPatternIndex.toString().padStart(2, '0')}). Click for Full Song playback.`
                  : 'Full Song playback. Click to repeat the current pattern continuously.'
              }
            >
              {playMode === 'pattern' ? <Repeat size={11} /> : <PlayCircle size={11} />}
              <span>{playMode === 'pattern' ? 'Loop Pat' : 'Full Song'}</span>
            </button>
          )}

          {/* MIDI SUBTITLE READER BUTTON */}
          <button
            id="timebar-subtitles-btn"
            onClick={() => setSubtitlesOpen((prev) => !prev)}
            className={`px-2 py-1 rounded-lg border font-bold text-[9.5px] uppercase tracking-wider transition cursor-pointer flex items-center gap-1.5 ${
              hasDetectedSubtitles
                ? subtitlesOpen
                  ? 'bg-emerald-600/90 border-emerald-400 text-white shadow-[0_0_10px_rgba(16,185,129,0.4)]'
                  : 'bg-emerald-950/60 border-emerald-500/60 text-emerald-300 hover:bg-emerald-900/70'
                : subtitlesOpen
                  ? 'bg-zinc-800 border-zinc-600 text-zinc-200'
                  : 'bg-zinc-900 border-zinc-800 text-zinc-500 hover:text-zinc-300 hover:border-zinc-700'
            }`}
            title={
              hasDetectedSubtitles
                ? `Detected ${midiSubtitles!.lines.length} MIDI subtitle lines (${midiSubtitles!.sourceType}) — click to read`
                : hasMidiLoaded
                  ? 'No subtitle or lyric data detected in this MIDI file'
                  : 'Load a MIDI (.mid / .kar) file to detect and read subtitle data'
            }
          >
            <Captions size={12} className={hasDetectedSubtitles ? 'text-emerald-300' : 'text-zinc-500'} />
            <span>Subtitles</span>
            {hasDetectedSubtitles && (
              <span className="px-1 py-0.2 rounded bg-black/40 border border-emerald-400/40 text-[8px] font-black tabular-nums">
                {midiSubtitles!.lines.length}
              </span>
            )}
          </button>
        </div>

        {/* CENTER: SYNCED TIME & POSITION INDICATORS */}
        <div className="flex items-center gap-2.5 bg-black/60 border border-zinc-800/80 px-3 py-1 rounded-lg">
          {/* TIME ELAPSED / TOTAL */}
          <div className="flex items-center gap-1.5 text-indigo-400 font-bold">
            <Clock size={12} className="text-indigo-400" />
            <span className="text-zinc-200">{formatTime(elapsedSeconds)}</span>
            <span className="text-zinc-600">/</span>
            <span className="text-zinc-400">
              {elapsedSeconds > estimatedTotalSeconds
                ? formatTime(totalSeconds)
                : actualTotalSeconds
                  ? formatTime(totalSeconds)
                  : (trackDuration || formatTime(totalSeconds))}
            </span>
          </div>

          <div className="w-[1px] h-3 bg-zinc-800" />

          {/* PATTERN INDICATOR */}
          <div className="flex items-center gap-1 text-[10.5px]">
            <span className="text-zinc-500 font-bold uppercase text-[9px]">PAT:</span>
            <span className="text-cyan-400 font-black">
              {currentPatternIndex.toString().padStart(2, '0')}
            </span>
            <span className="text-zinc-600">/</span>
            <span className="text-zinc-400">{(totalPatterns - 1).toString().padStart(2, '0')}</span>
          </div>

          <div className="w-[1px] h-3 bg-zinc-800" />

          {/* ROW INDICATOR */}
          <div className="flex items-center gap-1 text-[10.5px]">
            <span className="text-zinc-500 font-bold uppercase text-[9px]">ROW:</span>
            <span className="text-emerald-400 font-black">
              {activeRow.toString().padStart(2, '0')}
            </span>
            <span className="text-zinc-600">/</span>
            <span className="text-zinc-500">{(rowsPerPattern - 1).toString().padStart(2, '0')}</span>
          </div>

          <div className="w-[1px] h-3 bg-zinc-800 hidden sm:block" />

          {/* TOTAL STEP COUNT */}
          <div className="hidden sm:flex items-center gap-1 text-[9.5px] text-zinc-500">
            <span>STEP:</span>
            <span className="text-amber-400 font-bold">{currentRowGlobal + 1}</span>
            <span>of {totalRows}</span>
          </div>
        </div>

        {/* RIGHT: TIMELINE PATTERN QUICK JUMP PILLS */}
        <div className="flex items-center gap-1 overflow-x-auto max-w-[280px] custom-scrollbar py-0.5">
          {songPatterns.map((_, pIdx) => (
            <button
              key={pIdx}
              onClick={() => seekToGlobalRow(pIdx * rowsPerPattern)}
              className={`px-1.5 py-0.5 rounded text-[8.5px] font-bold border transition cursor-pointer uppercase ${
                currentPatternIndex === pIdx
                  ? 'bg-cyan-950 border-cyan-500 text-cyan-300 shadow-sm'
                  : 'bg-zinc-900 border-zinc-800 text-zinc-500 hover:text-zinc-300 hover:border-zinc-700'
              }`}
              title={`Jump to Pattern ${pIdx}`}
            >
              P{pIdx.toString().padStart(2, '0')}
            </button>
          ))}
        </div>
      </div>

      {/* ADJUSTABLE INTERACTIVE TIME BAR SCRUBBER */}
      <div className="relative">
        <div
          ref={scrubberRef}
          onPointerDown={handleScrubberPointerDown}
          onPointerMove={handleScrubberHover}
          onPointerLeave={() => setHoverInfo(null)}
          className="relative h-5 sm:h-4 bg-zinc-900/90 border border-zinc-800 hover:border-zinc-700 rounded-md cursor-pointer overflow-hidden flex items-center group transition touch-none"
          title="Click or drag to scrub timeline and seek between patterns and rows"
        >
          {/* Pattern Block Division Lines */}
          {Array.from({ length: totalPatterns }).map((_, pIdx) => {
            const leftPct = (pIdx / totalPatterns) * 100;
            return (
              <div
                key={pIdx}
                className="absolute top-0 bottom-0 border-l border-zinc-800/80 pointer-events-none flex items-center pl-1"
                style={{ left: `${leftPct}%` }}
              >
                <span className="text-[7.5px] text-zinc-650 font-bold opacity-75 select-none">
                  P{pIdx}
                </span>
              </div>
            );
          })}

          {/* Background Beat Graticule Ticks */}
          <div className="absolute inset-0 flex justify-between pointer-events-none opacity-25">
            {Array.from({ length: Math.min(64, totalPatterns * 4) }).map((_, i) => (
              <div key={i} className="h-full w-[1px] bg-zinc-600" />
            ))}
          </div>

          {/* Filled Progress Bar */}
          <div
            className="h-full bg-gradient-to-r from-cyan-600/70 via-indigo-600/70 to-cyan-500/80 transition-all duration-75 relative pointer-events-none"
            style={{ width: `${progressRatio * 100}%` }}
          >
            {/* Subtle Neon Wave shimmer */}
            <div className="absolute inset-0 bg-white/10" />
          </div>

          {/* Scrubber Playhead Handle */}
          <div
            className="absolute top-0 bottom-0 w-2.5 bg-cyan-300 border border-cyan-100 rounded-sm shadow-[0_0_10px_rgba(6,182,212,0.9)] transform -translate-x-1/2 pointer-events-none transition-all duration-75"
            style={{ left: `${progressRatio * 100}%` }}
          >
            <div className="w-[1px] h-full bg-cyan-900 mx-auto" />
          </div>
        </div>

        {/* Hover Tooltip showing exact time, pattern, and row under mouse */}
        {hoverInfo && (
          <div
            className="absolute -top-7 transform -translate-x-1/2 bg-zinc-900 border border-cyan-500/70 text-cyan-300 text-[8.5px] font-mono px-2 py-0.5 rounded shadow-lg pointer-events-none z-30 flex items-center gap-1.5"
            style={{ left: `${hoverInfo.x}px` }}
          >
            <span>{hoverInfo.timeStr}</span>
            <span className="text-zinc-600">|</span>
            <span>Pat {hoverInfo.pattern.toString().padStart(2, '0')}</span>
            <span className="text-zinc-600">|</span>
            <span>Row {hoverInfo.row.toString().padStart(2, '0')}</span>
          </div>
        )}
      </div>

      {/* MIDI SUBTITLE READER PANEL (reads detected MIDI lyrics/subtitles in real time) */}
      {subtitlesOpen && (
        <div
          id="midi-subtitles-panel"
          className="bg-black/80 border border-zinc-800 rounded-lg px-3 py-2 flex flex-col gap-2 min-w-0"
        >
          {hasDetectedSubtitles && midiSubtitles ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 text-[9px] border-b border-zinc-800/80 pb-1.5">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-950/70 border border-emerald-500/50 text-emerald-300 font-bold uppercase">
                    <Captions size={10} />
                    {midiSubtitles.sourceType === 'lyric'
                      ? 'MIDI Lyrics (0x05)'
                      : midiSubtitles.sourceType === 'karaoke-text'
                        ? 'Karaoke Text (0x01)'
                        : midiSubtitles.sourceType === 'cue'
                          ? 'Cue Points (0x07)'
                          : 'Markers (0x06)'}
                  </span>
                  <span className="text-zinc-400 font-mono">
                    {activeSubtitle.currentLineIndex >= 0
                      ? `Line ${activeSubtitle.currentLineIndex + 1} / ${midiSubtitles.lines.length}`
                      : `0 / ${midiSubtitles.lines.length} lines`}
                  </span>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    id="midi-subtitles-speak-btn"
                    type="button"
                    onClick={() => setSpeakSubtitles((prev) => !prev)}
                    className={`px-2 py-0.5 rounded border text-[8.5px] font-bold uppercase flex items-center gap-1 transition cursor-pointer ${
                      speakSubtitles
                        ? 'bg-cyan-950/80 border-cyan-400/70 text-cyan-200'
                        : 'bg-zinc-900 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                    }`}
                    title="Speak each detected subtitle line aloud using browser Speech Synthesis during playback"
                  >
                    {speakSubtitles ? <Volume2 size={10} className="text-cyan-300" /> : <VolumeX size={10} />}
                    <span>{speakSubtitles ? 'Read Aloud: ON' : 'Read Aloud'}</span>
                  </button>

                  <button
                    id="midi-subtitles-transcript-btn"
                    type="button"
                    onClick={() => setShowAllSubtitleLines((prev) => !prev)}
                    className={`px-2 py-0.5 rounded border text-[8.5px] font-bold uppercase flex items-center gap-1 transition cursor-pointer ${
                      showAllSubtitleLines
                        ? 'bg-indigo-950/80 border-indigo-400/70 text-indigo-200'
                        : 'bg-zinc-900 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                    }`}
                    title="Toggle full scrollable subtitle transcript (click any line to seek)"
                  >
                    <List size={10} />
                    <span>{showAllSubtitleLines ? 'Hide Script' : 'Full Script'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setSubtitlesOpen(false)}
                    className="p-0.5 text-zinc-500 hover:text-white rounded transition cursor-pointer"
                    title="Close Subtitle Reader"
                  >
                    <X size={12} />
                  </button>
                </div>
              </div>

              {/* LIVE ACTIVE SUBTITLE LINE + UPCOMING LINE */}
              <div className="flex flex-col items-center text-center gap-1 py-1 px-2">
                {activeSubtitle.currentLine ? (
                  <div className="text-xs sm:text-sm font-sans font-semibold tracking-wide leading-relaxed break-words max-w-full">
                    {activeSubtitle.currentLine.cues.map((cue, cIdx) => {
                      const isActiveCue = cIdx === activeSubtitle.activeCueIndexInLine;
                      const isPastCue = cIdx < activeSubtitle.activeCueIndexInLine;
                      return (
                        <span
                          key={cue.id}
                          className={
                            isActiveCue
                              ? 'text-amber-300 bg-amber-500/15 px-0.5 rounded underline decoration-amber-400/70 underline-offset-4'
                              : isPastCue
                                ? 'text-cyan-200'
                                : 'text-zinc-400'
                          }
                        >
                          {cue.text}
                        </span>
                      );
                    })}
                  </div>
                ) : (
                  <div className="text-[11px] font-sans italic text-zinc-500">
                    ♪ Instrumental intro — waiting for first subtitle cue...
                  </div>
                )}

                {activeSubtitle.nextLine && (
                  <div className="text-[10px] font-sans text-zinc-500 truncate max-w-full">
                    Next: {activeSubtitle.nextLine.fullText}
                  </div>
                )}
              </div>

              {/* EXPANDABLE FULL TIMESTAMPED SUBTITLE SCRIPT */}
              {showAllSubtitleLines && (
                <div className="max-h-36 overflow-y-auto custom-scrollbar border-t border-zinc-800/80 pt-1.5 flex flex-col gap-0.5">
                  {midiSubtitles.lines.map((line) => {
                    const isCurrent = line.lineIndex === activeSubtitle.currentLineIndex;
                    return (
                      <button
                        key={line.lineIndex}
                        ref={isCurrent ? activeSubtitleLineRef : null}
                        type="button"
                        onClick={() => seekToSubtitleTimeSec(line.startTimeSec)}
                        className={`w-full text-left px-2 py-1 rounded text-[10.5px] font-sans flex items-baseline gap-2 transition cursor-pointer ${
                          isCurrent
                            ? 'bg-cyan-950/60 border border-cyan-500/40 text-cyan-200 font-semibold'
                            : 'hover:bg-zinc-900 text-zinc-400'
                        }`}
                      >
                        <span className="font-mono text-[9px] text-zinc-500 shrink-0 tabular-nums">
                          {formatTime(line.startTimeSec)}
                        </span>
                        <span className="truncate">{line.fullText}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </>
          ) : (
            <div className="flex items-center justify-between gap-2 text-[10px] text-zinc-400 font-sans py-0.5">
              <span>
                {hasMidiLoaded
                  ? 'No subtitle or lyric events (0xFF 0x05 / 0x01 / 0x07) were detected in this MIDI file.'
                  : 'No MIDI file loaded yet. Import a .mid or .kar file with embedded lyrics/subtitles to read them here.'}
              </span>
              <button
                type="button"
                onClick={() => setSubtitlesOpen(false)}
                className="p-0.5 text-zinc-500 hover:text-white rounded transition cursor-pointer shrink-0"
                title="Close"
              >
                <X size={12} />
              </button>
            </div>
          )}
        </div>
      )}

    </div>
  );
}
