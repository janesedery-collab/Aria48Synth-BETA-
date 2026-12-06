import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Eye, EyeOff, Pause, Play, PlayCircle, Repeat, Volume2, VolumeX } from 'lucide-react';
import { Channel } from '../types';
import {
  extractPianoTimelineFromBasicMidi,
  extractPianoTimelineFromPatterns,
  findVisiblePianoNotes,
  getNoteBendAtTime,
  getPianoChannelColor,
  PianoChannelSummary,
  PianoFallNote,
  PianoTimelineData
} from '../utils/pianoRollExtractor';
import {
  FurnaceBridge,
  ImpulseTrackerBridge,
  SunVoxBridge,
  TinyRsidBridge,
  getMidiPlaybackProgress,
  playNote,
  stopChannelSound,
  unlockAudioContextSync
} from './AudioEngine';
import { extractItPianoTimeline } from '../engines/impulseTrackerParser';
import { WorkletSynthBridge } from '../engines/workletSynthBridge';
import { SpessaSynth } from '../engines/spressasynthLib';
import { midiNoteToName } from '../engines/webscopeOscilloscope';

interface PianoViewProps {
  isPlaying: boolean;
  setIsPlaying: React.Dispatch<React.SetStateAction<boolean>>;
  playMode?: 'song' | 'pattern';
  setPlayMode?: (mode: 'song' | 'pattern') => void;
  bpm: number;
  baseSongBpm: number;
  songPatterns: any[][];
  currentPatternIndex: number;
  activeRow: number;
  channels: Channel[];
  setChannels: React.Dispatch<React.SetStateAction<Channel[]>>;
  trackTitle: string | null;
  trackChipType: string | null;
  loadedMidiBuffer: ArrayBuffer | null;
  loadedMidiFileName: string;
  loadedFurBuffer: ArrayBuffer | null;
  loadedFtmDiverted: boolean;
  loadedItBuffer?: ArrayBuffer | null;
  liveElapsedSec: number;
  seekRatio: number;
}

interface KeyGeometry {
  midi: number;
  isBlack: boolean;
  x: number;
  w: number;
  h: number;
  cx: number;
}

const BLACK_NOTE_OFFSETS: Record<number, number> = {
  1: -0.08, // C#
  3: 0.08,  // D#
  6: -0.10, // F#
  8: 0.0,   // G#
  10: 0.10  // A#
};

function isBlackKey(midi: number): boolean {
  const pc = ((midi % 12) + 12) % 12;
  return pc === 1 || pc === 3 || pc === 6 || pc === 8 || pc === 10;
}

const MIN_PIANO_MIDI = 21;  // A0
const MAX_PIANO_MIDI = 108; // C8

function build88KeyGeometry(width: number, keyboardH: number): {
  keys: KeyGeometry[];
  keyByMidi: KeyGeometry[];
  centers: Float64Array;
  whiteKeyW: number;
} {
  const whiteCount = 52;
  const whiteKeyW = Math.max(4, width / whiteCount);
  const blackKeyW = whiteKeyW * 0.62;
  const blackKeyH = keyboardH * 0.62;

  const keys: KeyGeometry[] = [];
  const keyByMidi: KeyGeometry[] = new Array(128);
  const centers = new Float64Array(128);

  let whiteIndex = 0;
  for (let m = MIN_PIANO_MIDI; m <= MAX_PIANO_MIDI; m++) {
    const black = isBlackKey(m);
    if (!black) {
      const x = whiteIndex * whiteKeyW;
      const geo: KeyGeometry = {
        midi: m,
        isBlack: false,
        x,
        w: whiteKeyW,
        h: keyboardH,
        cx: x + whiteKeyW * 0.5
      };
      keys.push(geo);
      keyByMidi[m] = geo;
      centers[m] = geo.cx;
      whiteIndex++;
    } else {
      const pc = m % 12;
      const offsetRatio = BLACK_NOTE_OFFSETS[pc] || 0;
      const cx = whiteIndex * whiteKeyW + offsetRatio * whiteKeyW;
      const x = cx - blackKeyW * 0.5;
      const geo: KeyGeometry = {
        midi: m,
        isBlack: true,
        x,
        w: blackKeyW,
        h: blackKeyH,
        cx
      };
      keys.push(geo);
      keyByMidi[m] = geo;
      centers[m] = cx;
    }
  }

  // Extrapolate centers outside [21..108] cleanly in case out-of-range notes appear
  for (let m = MIN_PIANO_MIDI - 1; m >= 0; m--) {
    centers[m] = centers[m + 1] - whiteKeyW * 0.58;
  }
  for (let m = MAX_PIANO_MIDI + 1; m < 128; m++) {
    centers[m] = centers[m - 1] + whiteKeyW * 0.58;
  }

  return { keys, keyByMidi, centers, whiteKeyW };
}

function midiToCanvasX(fractionalMidi: number, centers: Float64Array): number {
  const clamped = Math.max(0, Math.min(127, fractionalMidi));
  const lo = Math.floor(clamped);
  const hi = Math.min(127, lo + 1);
  const frac = clamped - lo;
  return centers[lo] + (centers[hi] - centers[lo]) * frac;
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const rad = Math.max(0, Math.min(r, w * 0.5, h * 0.5));
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function hasRealPitchSlide(note: PianoFallNote): boolean {
  if (!note.bends || note.bends.length <= 1) return false;
  const first = note.bends[0].bendSemitones;
  if (Math.abs(first) > 0.04) return true;
  for (let i = 1; i < note.bends.length; i++) {
    if (Math.abs(note.bends[i].bendSemitones - first) > 0.04) return true;
  }
  return false;
}

export default function PianoView({
  isPlaying,
  setIsPlaying,
  playMode = 'song',
  setPlayMode,
  bpm,
  baseSongBpm,
  songPatterns,
  currentPatternIndex,
  activeRow,
  channels,
  setChannels,
  trackTitle,
  trackChipType,
  loadedMidiBuffer,
  loadedMidiFileName,
  loadedFurBuffer,
  loadedFtmDiverted,
  loadedItBuffer = null,
  liveElapsedSec,
  seekRatio
}: PianoViewProps) {
  const [lookaheadSec, setLookaheadSec] = useState<number>(2.5);
  const [slideLineMode, setSlideLineMode] = useState<'curved' | 'smooth'>(() => {
    try {
      const saved = localStorage.getItem('aria48_piano_slide_mode');
      return saved === 'curved' ? 'curved' : 'smooth';
    } catch {
      return 'smooth';
    }
  });
  const [showScopes, setShowScopes] = useState<boolean>(true);
  const [showDrums, setShowDrums] = useState<boolean>(true);
  const [showKeyLabels, setShowKeyLabels] = useState<boolean>(true);

  const handleSetSlideLineMode = (mode: 'curved' | 'smooth') => {
    setSlideLineMode(mode);
    try {
      localStorage.setItem('aria48_piano_slide_mode', mode);
    } catch {}
  };

  const canvasContainerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const scopeCanvasRefs = useRef<Record<number, HTMLCanvasElement | null>>({});
  const scopeScratchRef = useRef<Float32Array>(new Float32Array(1024));
  const sizeRef = useRef<{ w: number; h: number }>({ w: 960, h: 480 });
  const keyGeomRef = useRef<ReturnType<typeof build88KeyGeometry> | null>(null);

  // Interactive piano auditioning state
  const pointerPressedMidiRef = useRef<number | null>(null);
  const isPointerDownRef = useRef<boolean>(false);

  // Smooth sub-row interpolation reference for non-MIDI pattern / Furnace modes
  const stepSyncRef = useRef<{ key: string; wallTimeMs: number }>({
    key: '',
    wallTimeMs: performance.now()
  });
  const furStepSyncRef = useRef<{ key: string; wallTimeMs: number }>({
    key: '',
    wallTimeMs: performance.now()
  });

  // Keep latest reactive props accessible to the 60fps requestAnimationFrame loop
  const liveStateRef = useRef({
    isPlaying,
    bpm,
    baseSongBpm,
    currentPatternIndex,
    activeRow,
    channels,
    loadedMidiBuffer,
    loadedFurBuffer,
    loadedFtmDiverted,
    loadedItBuffer,
    liveElapsedSec,
    seekRatio,
    lookaheadSec,
    slideLineMode,
    showDrums,
    showKeyLabels,
    showScopes,
    rowsPerPattern: Math.max(1, songPatterns[0]?.length || 64)
  });

  useEffect(() => {
    const key = `${currentPatternIndex}:${activeRow}`;
    if (stepSyncRef.current.key !== key) {
      stepSyncRef.current = { key, wallTimeMs: performance.now() };
    }
    liveStateRef.current = {
      isPlaying,
      bpm,
      baseSongBpm,
      currentPatternIndex,
      activeRow,
      channels,
      loadedMidiBuffer,
      loadedFurBuffer,
      loadedFtmDiverted,
      loadedItBuffer,
      liveElapsedSec,
      seekRatio,
      lookaheadSec,
      slideLineMode,
      showDrums,
      showKeyLabels,
      showScopes,
      rowsPerPattern: Math.max(1, songPatterns[0]?.length || 64)
    };
  }, [
    isPlaying,
    bpm,
    baseSongBpm,
    currentPatternIndex,
    activeRow,
    channels,
    loadedMidiBuffer,
    loadedFurBuffer,
    loadedFtmDiverted,
    loadedItBuffer,
    liveElapsedSec,
    seekRatio,
    lookaheadSec,
    slideLineMode,
    showDrums,
    showKeyLabels,
    showScopes,
    songPatterns
  ]);

  // Extract full falling-note + pitch-bend timeline
  const timeline: PianoTimelineData = useMemo(() => {
    if (loadedItBuffer) {
      const itTl = extractItPianoTimeline(loadedItBuffer);
      if (itTl.notes.length > 0) return itTl;
    }
    if (loadedMidiBuffer) {
      const midiTl = extractPianoTimelineFromBasicMidi(loadedMidiBuffer, loadedMidiFileName);
      if (midiTl.notes.length > 0) return midiTl;
    }
    return extractPianoTimelineFromPatterns(songPatterns, bpm, channels);
  }, [loadedItBuffer, loadedMidiBuffer, loadedMidiFileName, songPatterns, bpm, channels]);

  const timelineRef = useRef<PianoTimelineData>(timeline);
  useEffect(() => {
    timelineRef.current = timeline;
  }, [timeline]);

  const visibleChannelsList: PianoChannelSummary[] = useMemo(() => {
    if (timeline.activeChannels.length > 0) return timeline.activeChannels;
    return channels
      .filter((c) => c.enabled)
      .slice(0, 16)
      .map((c) => ({
        channel: c.id - 1,
        name: c.label || c.soundFontPreset?.replace(/^gm_/, '').toUpperCase() || c.chip.split(' ')[0],
        isDrum: c.id === 10 || c.soundFontPreset === 'gm_drums',
        noteCount: 0,
        hasSlides: false
      }));
  }, [timeline.activeChannels, channels]);

  const anySoloActive = useMemo(
    () => channels.some((c) => c.enabled && c.solo),
    [channels]
  );

  const toggleChannelMute = (chZeroIdx: number) => {
    const chId = chZeroIdx + 1;
    setChannels((prev) =>
      prev.map((c) => (c.id === chId ? { ...c, mute: !c.mute } : c))
    );
  };

  // ResizeObserver for crisp Retina DPR canvas sizing
  useEffect(() => {
    const container = canvasContainerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    const updateSize = () => {
      const rect = container.getBoundingClientRect();
      const w = Math.max(320, Math.floor(rect.width));
      const h = Math.max(240, Math.floor(rect.height));
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
      sizeRef.current = { w, h };
      const kbH = Math.max(76, Math.min(132, Math.round(h * 0.24)));
      keyGeomRef.current = build88KeyGeometry(w, kbH);
    };

    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(container);
    return () => ro.disconnect();
  }, []);

  // Main 60fps canvas render loop (falling lines + sliding pitch bends + 88-key piano + live channel scopes)
  useEffect(() => {
    let rafId = 0;

    const renderFrame = () => {
      rafId = requestAnimationFrame(renderFrame);
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext('2d');
      if (!canvas || !ctx) return;

      const { w, h } = sizeRef.current;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const st = liveStateRef.current;
      const tl = timelineRef.current;
      const kbH = Math.max(76, Math.min(132, Math.round(h * 0.24)));
      const hitLineY = h - kbH;

      if (!keyGeomRef.current) {
        keyGeomRef.current = build88KeyGeometry(w, kbH);
      }
      const geom = keyGeomRef.current;
      const { keys, keyByMidi, centers, whiteKeyW } = geom;

      // 1. Resolve high-precision current playback timestamp inside timeline
      let curTime = 0;
      const rate = Math.max(0.25, Math.min(4.0, st.bpm / (st.baseSongBpm || 125)));
      if (tl.sourceKind === 'midi' && st.loadedMidiBuffer) {
        if (st.isPlaying && WorkletSynthBridge.isSequencerPlaying()) {
          curTime = WorkletSynthBridge.getSequencerProgress(rate).currentTime;
        } else if (st.isPlaying) {
          curTime = getMidiPlaybackProgress(st.bpm, st.baseSongBpm).ratio * tl.durationSeconds;
        } else if (st.seekRatio > 0) {
          curTime = st.seekRatio * tl.durationSeconds;
        } else {
          curTime = st.liveElapsedSec * rate;
        }
      } else if (st.loadedItBuffer) {
        const itProg = ImpulseTrackerBridge.getPlaybackProgress();
        if (itProg.totalSeconds > 0) {
          curTime = itProg.ratio * tl.durationSeconds;
        } else {
          const secPerRow = 60 / Math.max(30, st.bpm) / 4;
          const subRow = st.isPlaying
            ? Math.min(1, (performance.now() - stepSyncRef.current.wallTimeMs) / (secPerRow * 1000))
            : 0;
          curTime = (st.currentPatternIndex * st.rowsPerPattern + st.activeRow + subRow) * secPerRow;
        }
      } else if (st.loadedFurBuffer || st.loadedFtmDiverted) {
        const secPerRow = 60 / Math.max(30, st.bpm) / 4;
        const orderOffsets = tl.orderStartSec;
        if (st.isPlaying) {
          const furProg = FurnaceBridge.getPlaybackProgress();
          const furOrder = Math.max(0, furProg.orderIdx || 0);
          const furRow = Math.max(0, furProg.rowIdx || 0);
          const furKey = `${furOrder}:${furRow}`;
          if (furStepSyncRef.current.key !== furKey) {
            furStepSyncRef.current = { key: furKey, wallTimeMs: performance.now() };
          }
          const subRow = Math.min(
            0.98,
            Math.max(0, (performance.now() - furStepSyncRef.current.wallTimeMs) / (secPerRow * 1000))
          );
          if (orderOffsets && orderOffsets.length > 0 && furOrder < orderOffsets.length) {
            curTime = orderOffsets[furOrder] + (furRow + subRow) * secPerRow;
          } else if (furProg.totalSeconds > 0) {
            curTime = furProg.ratio * tl.durationSeconds;
          } else {
            curTime = (furOrder * st.rowsPerPattern + furRow + subRow) * secPerRow;
          }
        } else {
          const baseOrdSec =
            orderOffsets && st.currentPatternIndex < orderOffsets.length
              ? orderOffsets[st.currentPatternIndex]
              : st.currentPatternIndex * st.rowsPerPattern * secPerRow;
          curTime = baseOrdSec + st.activeRow * secPerRow;
        }
      } else {
        const secPerRow = 60 / Math.max(30, st.bpm) / 4;
        const subRow = st.isPlaying
          ? Math.min(0.98, Math.max(0, (performance.now() - stepSyncRef.current.wallTimeMs) / (secPerRow * 1000)))
          : 0;
        const orderOffsets = tl.orderStartSec;
        const baseOrdSec =
          orderOffsets && st.currentPatternIndex < orderOffsets.length
            ? orderOffsets[st.currentPatternIndex]
            : st.currentPatternIndex * st.rowsPerPattern * secPerRow;
        curTime = baseOrdSec + (st.activeRow + subRow) * secPerRow;
      }

      curTime = Math.max(0, Math.min(tl.durationSeconds, curTime));
      const lookahead = st.lookaheadSec;
      const pxPerSec = hitLineY / Math.max(0.5, lookahead);

      // 2. Background & subtle pitch/time grid
      ctx.fillStyle = '#06070b';
      ctx.fillRect(0, 0, w, hitLineY);

      // Subtle vertical octave lines at C1..C8 + F/C visual guides
      ctx.lineWidth = 1;
      for (let m = MIN_PIANO_MIDI; m <= MAX_PIANO_MIDI; m++) {
        const pc = m % 12;
        if (pc === 0 || pc === 5) {
          const gKey = keyByMidi[m];
          if (gKey) {
            ctx.strokeStyle = pc === 0 ? 'rgba(148, 163, 184, 0.14)' : 'rgba(148, 163, 184, 0.05)';
            ctx.beginPath();
            ctx.moveTo(gKey.x, 0);
            ctx.lineTo(gKey.x, hitLineY);
            ctx.stroke();
          }
        }
      }

      // Horizontal scrolling beat/half-second grid lines
      const gridStepSec = 0.5;
      const firstGrid = Math.ceil(curTime / gridStepSec) * gridStepSec;
      for (let gt = firstGrid; gt <= curTime + lookahead; gt += gridStepSec) {
        const gy = hitLineY - (gt - curTime) * pxPerSec;
        const isWholeSec = Math.abs(gt - Math.round(gt)) < 0.01;
        ctx.strokeStyle = isWholeSec ? 'rgba(148, 163, 184, 0.11)' : 'rgba(148, 163, 184, 0.04)';
        ctx.beginPath();
        ctx.moveTo(0, gy);
        ctx.lineTo(w, gy);
        ctx.stroke();
      }

      // Build quick channel visibility lookup + drum mask
      const anySolo = st.channels.some((c) => c.enabled && c.solo);
      const isChannelVisible = (ch0: number) => {
        const meta = st.channels[ch0];
        if (meta) {
          if (meta.mute) return false;
          if (anySolo && !meta.solo) return false;
          if (!st.showDrums && (ch0 === 9 || meta.soundFontPreset === 'gm_drums')) return false;
        } else if (!st.showDrums && ch0 === 9) {
          return false;
        }
        return true;
      };

      // Active key highlights gathered from falling notes hitting hitLineY
      const activeKeyMap = new Map<number, { color: string; channel: number; exactX: number; isSliding: boolean }>();
      const slideCursors: Array<{ x: number; color: string; midiLabel: string }> = [];

      // 3. Draw falling notes & continuous physically sliding pitch ribbons
      const visibleNotes = findVisiblePianoNotes(tl, curTime, curTime + lookahead);
      const baseBarW = Math.max(4, whiteKeyW * 0.62);
      const blackBarW = Math.max(3, whiteKeyW * 0.44);

      for (let i = 0; i < visibleNotes.length; i++) {
        const note = visibleNotes[i];
        if (!isChannelVisible(note.channel)) continue;

        const color = getPianoChannelColor(note.channel);
        const isActiveNow = note.startSec <= curTime && note.endSec >= curTime;
        const visStart = Math.max(note.startSec, curTime);
        const visEnd = Math.min(note.endSec, curTime + lookahead);
        if (visEnd <= visStart) continue;

        const isBlackBase = isBlackKey(note.midiNote);
        const barW = isBlackBase ? blackBarW : baseBarW;
        const halfW = barW * 0.5;
        const sliding = hasRealPitchSlide(note);

        if (!sliding || st.slideLineMode === 'smooth') {
          // Straight, non-curved falling bar; when actively sliding in Smooth mode, slide the whole straight bar smoothly across keys
          const refMidi = sliding
            ? note.midiNote + getNoteBendAtTime(note, isActiveNow ? curTime : note.startSec)
            : note.midiNote;
          const xCenter = midiToCanvasX(refMidi, centers);
          const xLeft = xCenter - halfW;
          const yBottom = hitLineY - (visStart - curTime) * pxPerSec;
          const yTop = hitLineY - (visEnd - curTime) * pxPerSec;
          const barH = Math.max(2, yBottom - yTop);

          ctx.globalAlpha = isActiveNow ? 0.96 : 0.80;
          ctx.fillStyle = color;
          drawRoundedRectPath(ctx, xLeft, yTop, barW, barH, Math.min(3.5, barW * 0.35));
          ctx.fill();

          // Subtle inner highlight edge
          ctx.globalAlpha = isActiveNow ? 0.48 : 0.20;
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(xLeft + 1, yTop + 1, Math.max(1, barW * 0.22), Math.max(1, barH - 2));

          ctx.globalAlpha = isActiveNow ? 0.95 : 0.45;
          ctx.strokeStyle = isActiveNow ? '#ffffff' : '#0b0e14';
          ctx.lineWidth = isActiveNow ? 1.2 : 0.8;
          ctx.stroke();
          ctx.globalAlpha = 1;

          if (isActiveNow) {
            const snapped = Math.max(MIN_PIANO_MIDI, Math.min(MAX_PIANO_MIDI, Math.round(refMidi)));
            activeKeyMap.set(snapped, {
              color,
              channel: note.channel,
              exactX: xCenter,
              isSliding: sliding
            });
            if (sliding) {
              slideCursors.push({
                x: xCenter,
                color,
                midiLabel: midiNoteToName(snapped)
              });
            }
          }
        } else {
          // Curved pitch-bend ribbon mode built from bend trajectory inside [visStart, visEnd]
          const pts: Array<{ t: number; x: number; y: number; midi: number }> = [];

          const startMidi = note.midiNote + getNoteBendAtTime(note, visStart);
          pts.push({
            t: visStart,
            x: midiToCanvasX(startMidi, centers),
            y: hitLineY - (visStart - curTime) * pxPerSec,
            midi: startMidi
          });

          for (let b = 0; b < note.bends.length; b++) {
            const bp = note.bends[b];
            if (bp.timeSec > visStart + 0.0005 && bp.timeSec < visEnd - 0.0005) {
              const mVal = note.midiNote + bp.bendSemitones;
              pts.push({
                t: bp.timeSec,
                x: midiToCanvasX(mVal, centers),
                y: hitLineY - (bp.timeSec - curTime) * pxPerSec,
                midi: mVal
              });
            }
          }

          const endMidi = note.midiNote + getNoteBendAtTime(note, visEnd);
          pts.push({
            t: visEnd,
            x: midiToCanvasX(endMidi, centers),
            y: hitLineY - (visEnd - curTime) * pxPerSec,
            midi: endMidi
          });

          // Uniform-thickness curved path with rounded joins so rapid horizontal jumps never collapse into thin wire streaks
          ctx.save();
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';

          ctx.beginPath();
          ctx.moveTo(pts[0].x, pts[0].y);
          for (let p = 1; p < pts.length; p++) {
            ctx.lineTo(pts[p].x, pts[p].y);
          }

          // Crisp outer edge outline
          ctx.globalAlpha = isActiveNow ? 0.92 : 0.45;
          ctx.strokeStyle = isActiveNow ? '#ffffff' : 'rgba(255,255,255,0.35)';
          ctx.lineWidth = barW + 2;
          ctx.stroke();

          // Filled curved note body
          ctx.globalAlpha = isActiveNow ? 0.96 : 0.84;
          ctx.strokeStyle = color;
          ctx.lineWidth = Math.max(2, barW - 0.5);
          ctx.stroke();

          // Bright center glide trajectory spine
          ctx.globalAlpha = 0.48;
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1.3;
          ctx.stroke();
          ctx.restore();

          if (isActiveNow) {
            const curSlidMidi = note.midiNote + getNoteBendAtTime(note, curTime);
            const curX = midiToCanvasX(curSlidMidi, centers);
            const snapped = Math.max(MIN_PIANO_MIDI, Math.min(MAX_PIANO_MIDI, Math.round(curSlidMidi)));
            activeKeyMap.set(snapped, {
              color,
              channel: note.channel,
              exactX: curX,
              isSliding: true
            });
            slideCursors.push({
              x: curX,
              color,
              midiLabel: midiNoteToName(snapped)
            });
          }
        }
      }

      // Overlay live Furnace WASM channel pitch & active note states
      if (FurnaceBridge.isWasmReady() && (st.isPlaying || pointerPressedMidiRef.current !== null)) {
        const furStates = FurnaceBridge.getChannelNoteStates(48);
        for (let chIdx = 0; chIdx < furStates.length; chIdx++) {
          const ns = furStates[chIdx];
          if (!ns || !ns.active || ns.muted || !(ns.midiNote > 0)) continue;
          if (!isChannelVisible(chIdx)) continue;
          const color = getPianoChannelColor(chIdx);
          const curX = midiToCanvasX(ns.midiNote, centers);
          const snapped = Math.max(MIN_PIANO_MIDI, Math.min(MAX_PIANO_MIDI, Math.round(ns.midiNote)));
          const isFractionalSlide = Math.abs(ns.midiNote - snapped) > 0.06;
          activeKeyMap.set(snapped, {
            color,
            channel: chIdx,
            exactX: curX,
            isSliding: isFractionalSlide || Boolean(activeKeyMap.get(snapped)?.isSliding)
          });
          if (isFractionalSlide) {
            slideCursors.push({
              x: curX,
              color,
              midiLabel: midiNoteToName(snapped)
            });
          }
        }
      }

      // Overlay any live interactive pointer-pressed key
      if (pointerPressedMidiRef.current !== null) {
        const pm = pointerPressedMidiRef.current;
        if (!activeKeyMap.has(pm)) {
          activeKeyMap.set(pm, {
            color: '#22d3ee',
            channel: 0,
            exactX: centers[pm] || w * 0.5,
            isSliding: false
          });
        }
      }

      // 4. Hit line glow bar & sliding note contact beads
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(0, hitLineY - 2, w, 3);
      ctx.fillStyle = 'rgba(56, 189, 248, 0.5)';
      ctx.fillRect(0, hitLineY - 1, w, 1.5);

      activeKeyMap.forEach((info) => {
        ctx.save();
        ctx.fillStyle = info.color;
        ctx.shadowColor = info.color;
        ctx.shadowBlur = info.isSliding ? 14 : 9;
        ctx.fillRect(info.exactX - baseBarW * 0.65, hitLineY - 2.5, baseBarW * 1.3, 4);
        ctx.restore();
      });

      // Physical sliding indicator bead on hitLineY so users see exact fractional pitch slide motion
      for (let s = 0; s < slideCursors.length; s++) {
        const sc = slideCursors[s];
        ctx.save();
        ctx.beginPath();
        ctx.arc(sc.x, hitLineY, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = '#ffffff';
        ctx.shadowColor = sc.color;
        ctx.shadowBlur = 12;
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = sc.color;
        ctx.stroke();
        ctx.restore();
      }

      // 5. Render 88-Key Piano Keyboard (white keys first, then black keys)
      ctx.fillStyle = '#09090b';
      ctx.fillRect(0, hitLineY, w, kbH);

      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        if (k.isBlack) continue;
        const hit = activeKeyMap.get(k.midi);
        const keyTop = hitLineY + 1;
        const keyHeight = k.h - 2;

        if (hit) {
          const grad = ctx.createLinearGradient(0, keyTop, 0, keyTop + keyHeight);
          grad.addColorStop(0, hit.color);
          grad.addColorStop(1, '#ffffff');
          ctx.fillStyle = grad;
        } else {
          const grad = ctx.createLinearGradient(0, keyTop, 0, keyTop + keyHeight);
          grad.addColorStop(0, '#e4e4e7');
          grad.addColorStop(0.85, '#fafafa');
          grad.addColorStop(1, '#d4d4d8');
          ctx.fillStyle = grad;
        }

        ctx.fillRect(k.x + 0.5, keyTop, Math.max(1, k.w - 1), keyHeight);
        ctx.strokeStyle = '#27272a';
        ctx.lineWidth = 1;
        ctx.strokeRect(k.x + 0.5, keyTop, Math.max(1, k.w - 1), keyHeight);

        if (st.showKeyLabels && k.midi % 12 === 0 && whiteKeyW >= 11) {
          const oct = Math.floor(k.midi / 12) - 1;
          ctx.fillStyle = hit ? '#09090b' : '#52525b';
          ctx.font = `700 ${Math.min(10, Math.max(7, Math.floor(whiteKeyW * 0.45)))}px ui-monospace, SFMono-Regular, monospace`;
          ctx.textAlign = 'center';
          ctx.fillText(`C${oct}`, k.cx, keyTop + keyHeight - 6);
        }
      }

      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        if (!k.isBlack) continue;
        const hit = activeKeyMap.get(k.midi);
        const keyTop = hitLineY + 1;

        if (hit) {
          ctx.fillStyle = hit.color;
          ctx.fillRect(k.x, keyTop, k.w, k.h);
          ctx.fillStyle = 'rgba(255,255,255,0.28)';
          ctx.fillRect(k.x + 1, keyTop + 1, Math.max(1, k.w - 2), k.h * 0.25);
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1;
          ctx.strokeRect(k.x, keyTop, k.w, k.h);
        } else {
          const grad = ctx.createLinearGradient(0, keyTop, 0, keyTop + k.h);
          grad.addColorStop(0, '#27272a');
          grad.addColorStop(0.75, '#09090b');
          grad.addColorStop(1, '#18181b');
          ctx.fillStyle = grad;
          ctx.fillRect(k.x, keyTop, k.w, k.h);
          ctx.strokeStyle = '#000000';
          ctx.lineWidth = 1;
          ctx.strokeRect(k.x, keyTop, k.w, k.h);
        }
      }

      // 6. Update top channel mini-scopes if visible
      if (st.showScopes) {
        const scratch = scopeScratchRef.current;
        for (const chKey of Object.keys(scopeCanvasRefs.current)) {
          const chIdx = Number(chKey);
          const scCanvas = scopeCanvasRefs.current[chIdx];
          if (!scCanvas) continue;
          const sCtx = scCanvas.getContext('2d');
          if (!sCtx) continue;
          const sw = scCanvas.width;
          const sh = scCanvas.height;
          sCtx.clearRect(0, 0, sw, sh);

          const chColor = getPianoChannelColor(chIdx);
          const meta = st.channels[chIdx];
          const isMuted = Boolean(meta?.mute);

          let hasScopeSamples = false;
          if (!isMuted) {
            if (TinyRsidBridge.getState().hasSidLoaded) {
              hasScopeSamples = TinyRsidBridge.getVoiceScopeSamples(chIdx, scratch).hasData;
            } else if (SunVoxBridge.getState().hasSunVoxLoaded) {
              hasScopeSamples = SunVoxBridge.getModuleScopeSamples(chIdx, scratch).hasData;
            } else if (st.loadedItBuffer || ImpulseTrackerBridge.getState().isLoaded) {
              hasScopeSamples = ImpulseTrackerBridge.getChannelScopeSamples(chIdx, scratch).hasData;
            } else if (FurnaceBridge.isWasmReady()) {
              hasScopeSamples = FurnaceBridge.getChannelScopeSamples(chIdx, scratch).hasData;
            }

            if (!hasScopeSamples) {
              const analyser =
                WorkletSynthBridge.getChannelAnalyser(chIdx) ||
                SpessaSynth.getChannelAnalyser(chIdx % 16);
              if (analyser) {
                analyser.getFloatTimeDomainData(scratch);
                hasScopeSamples = true;
              }
            }
          }

          if (hasScopeSamples && !isMuted) {
            sCtx.beginPath();
            sCtx.strokeStyle = chColor;
            sCtx.lineWidth = 1.4;
            const len = scratch.length;
            let px = 0;
            for (let x = 0; x < sw; x++) {
              const sample = scratch[Math.min(len - 1, Math.floor((x / sw) * len))] || 0;
              const py = sh * 0.5 - Math.max(-1, Math.min(1, sample * 2.2)) * (sh * 0.42);
              if (x === 0) sCtx.moveTo(0, py);
              else sCtx.lineTo(px, py);
              px++;
            }
            sCtx.stroke();
          } else {
            sCtx.beginPath();
            sCtx.strokeStyle = isMuted ? 'rgba(239,68,68,0.35)' : 'rgba(113,113,122,0.3)';
            sCtx.lineWidth = 1;
            sCtx.moveTo(0, sh * 0.5);
            sCtx.lineTo(sw, sh * 0.5);
            sCtx.stroke();
          }
        }
      }
    };

    rafId = requestAnimationFrame(renderFrame);
    return () => cancelAnimationFrame(rafId);
  }, []);

  // Hit-test pointer position on the bottom 88-key piano keyboard to audition notes
  const pickMidiFromPointer = (clientX: number, clientY: number): number | null => {
    const canvas = canvasRef.current;
    const geom = keyGeomRef.current;
    if (!canvas || !geom) return null;
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    const hitLineY = rect.height - Math.max(76, Math.min(132, Math.round(rect.height * 0.24)));
    if (y < hitLineY) return null;

    // Check black keys first since they sit visually in front of white keys
    for (let i = 0; i < geom.keys.length; i++) {
      const k = geom.keys[i];
      if (k.isBlack && x >= k.x && x <= k.x + k.w && y <= hitLineY + k.h) {
        return k.midi;
      }
    }
    for (let i = 0; i < geom.keys.length; i++) {
      const k = geom.keys[i];
      if (!k.isBlack && x >= k.x && x <= k.x + k.w) {
        return k.midi;
      }
    }
    return null;
  };

  const auditionCh = useMemo(
    () => channels.find((c) => c.enabled && !c.mute && c.id !== 10) || channels[0],
    [channels]
  );

  const triggerPianoKey = (midi: number | null) => {
    if (midi === pointerPressedMidiRef.current) return;
    if (pointerPressedMidiRef.current !== null && auditionCh) {
      stopChannelSound(auditionCh.id);
    }
    pointerPressedMidiRef.current = midi;
    if (midi !== null && auditionCh) {
      unlockAudioContextSync();
      if (
        loadedFurBuffer ||
        loadedFtmDiverted ||
        /Furnace|YM|OPL|NES|RP2A03|DMG|SPC|VRC|FDS|Namco|Sunsoft|AY8910|SN76489|SID|MOS/i.test(auditionCh.chip)
      ) {
        FurnaceBridge.setEngineEnabled(true);
        void FurnaceBridge.ensureWasmLoaded();
      }
      const noteName = midiNoteToName(midi);
      playNote(
        auditionCh.id,
        auditionCh.chip,
        noteName,
        0.45,
        auditionCh.volume,
        auditionCh.pan,
        auditionCh.soundFontPreset
      );
    }
  };

  return (
    <div className="flex flex-col h-full min-h-[540px] bg-zinc-950 border border-zinc-800/80 rounded-xl overflow-hidden select-none">
      {/* TOP CONTROL BAR */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-zinc-950 border-b border-zinc-800/80">
        <div className="flex items-center gap-3 min-w-0">
          <button
            id="piano-view-play-toggle"
            onClick={() => {
              unlockAudioContextSync();
              setIsPlaying((p) => !p);
            }}
            className={`h-7 px-3 rounded-lg text-[11px] font-bold uppercase tracking-wider flex items-center gap-1.5 border transition cursor-pointer whitespace-nowrap ${
              isPlaying
                ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40 hover:bg-emerald-500/30'
                : 'bg-cyan-500/15 text-cyan-300 border-cyan-500/35 hover:bg-cyan-500/25'
            }`}
          >
            {isPlaying ? <Pause size={12} /> : <Play size={12} />}
            <span>{isPlaying ? 'Pause' : 'Play'}</span>
          </button>

          {setPlayMode && (
            <button
              id="piano-loop-pattern-btn"
              type="button"
              onClick={() => setPlayMode(playMode === 'pattern' ? 'song' : 'pattern')}
              className={`h-7 px-2.5 rounded-lg text-[10px] font-mono font-bold uppercase tracking-wider flex items-center gap-1.5 border transition cursor-pointer whitespace-nowrap ${
                playMode === 'pattern'
                  ? 'bg-cyan-600/85 text-white border-cyan-400 shadow-[0_0_10px_rgba(6,182,212,0.35)]'
                  : 'bg-zinc-900 text-zinc-400 border-zinc-800 hover:text-emerald-300 hover:border-emerald-500/40'
              }`}
              title={
                playMode === 'pattern'
                  ? `Repeating Pattern P${currentPatternIndex.toString().padStart(2, '0')}. Click for Full Song playback.`
                  : 'Full Song playback. Click to loop current pattern.'
              }
            >
              {playMode === 'pattern' ? <Repeat size={11} /> : <PlayCircle size={11} />}
              <span>{playMode === 'pattern' ? 'Loop Pat' : 'Full Song'}</span>
            </button>
          )}

          <div className="flex items-center gap-2 text-[11px] font-mono text-zinc-400 truncate">
            <span className="text-zinc-200 font-semibold truncate max-w-[180px] sm:max-w-[260px]">
              {trackTitle || loadedMidiFileName || 'Untitled Sequence'}
            </span>
            <span className="text-zinc-600">·</span>
            <span className="tabular-nums text-cyan-400">
              {timeline.notes.length.toLocaleString()} notes
            </span>
            {trackChipType && (
              <>
                <span className="text-zinc-600 hidden md:inline">·</span>
                <span className="text-zinc-400 truncate hidden md:inline">{trackChipType}</span>
              </>
            )}
            {timeline.hasSlidingNotes && (
              <>
                <span className="text-zinc-600 hidden sm:inline">·</span>
                <span className="text-amber-400 hidden sm:inline font-semibold">
                  Pitch Slides Active
                </span>
              </>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <div
            className="flex items-center bg-zinc-900/90 border border-zinc-800 rounded-lg p-0.5 text-[10px] font-mono"
            title="Toggle sliding note line style: Curved pitch-bend ribbons or Smooth straight sliding bars"
          >
            <button
              id="piano-slide-mode-curved"
              onClick={() => handleSetSlideLineMode('curved')}
              className={`px-2 py-1 rounded-md transition cursor-pointer whitespace-nowrap ${
                slideLineMode === 'curved'
                  ? 'bg-amber-500/20 text-amber-300 font-bold'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              Curved
            </button>
            <button
              id="piano-slide-mode-smooth"
              onClick={() => handleSetSlideLineMode('smooth')}
              className={`px-2 py-1 rounded-md transition cursor-pointer whitespace-nowrap ${
                slideLineMode === 'smooth'
                  ? 'bg-cyan-500/20 text-cyan-300 font-bold'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              Smooth
            </button>
          </div>

          <div className="flex items-center bg-zinc-900/90 border border-zinc-800 rounded-lg p-0.5 text-[10px] font-mono">
            {[
              { label: 'Fast', val: 1.5 },
              { label: 'Norm', val: 2.5 },
              { label: 'Slow', val: 4.0 }
            ].map((opt) => (
              <button
                key={opt.label}
                onClick={() => setLookaheadSec(opt.val)}
                className={`px-2 py-1 rounded-md transition cursor-pointer whitespace-nowrap ${
                  lookaheadSec === opt.val
                    ? 'bg-cyan-500/20 text-cyan-300 font-bold'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            onClick={() => setShowScopes((s) => !s)}
            className={`h-7 px-2.5 rounded-lg text-[10px] font-mono uppercase tracking-wider border flex items-center gap-1 transition cursor-pointer whitespace-nowrap ${
              showScopes
                ? 'bg-zinc-800 text-zinc-100 border-zinc-700'
                : 'bg-zinc-900/60 text-zinc-500 border-zinc-800 hover:text-zinc-300'
            }`}
          >
            {showScopes ? <Eye size={11} /> : <EyeOff size={11} />}
            <span>Scopes</span>
          </button>

          <button
            onClick={() => setShowDrums((d) => !d)}
            className={`h-7 px-2.5 rounded-lg text-[10px] font-mono uppercase tracking-wider border transition cursor-pointer whitespace-nowrap ${
              showDrums
                ? 'bg-amber-500/15 text-amber-300 border-amber-500/35'
                : 'bg-zinc-900/60 text-zinc-500 border-zinc-800 hover:text-zinc-300'
            }`}
          >
            Drums
          </button>

          <button
            onClick={() => setShowKeyLabels((l) => !l)}
            className={`h-7 px-2.5 rounded-lg text-[10px] font-mono uppercase tracking-wider border transition cursor-pointer whitespace-nowrap ${
              showKeyLabels
                ? 'bg-zinc-800 text-zinc-100 border-zinc-700'
                : 'bg-zinc-900/60 text-zinc-500 border-zinc-800 hover:text-zinc-300'
            }`}
          >
            Keys
          </button>
        </div>
      </div>

      {/* CHANNEL MINI-SCOPES STRIP (like SpessaSynth top bar) */}
      {showScopes && visibleChannelsList.length > 0 && (
        <div className="grid grid-cols-4 sm:grid-cols-8 xl:grid-cols-[repeat(16,minmax(0,1fr))] gap-1 px-2 py-1.5 bg-[#08090e] border-b border-zinc-800/70">
          {visibleChannelsList.slice(0, 16).map((chInfo) => {
            const color = getPianoChannelColor(chInfo.channel);
            const chMeta = channels[chInfo.channel];
            const isMuted = Boolean(chMeta?.mute) || (anySoloActive && !chMeta?.solo);
            return (
              <button
                key={chInfo.channel}
                onClick={() => toggleChannelMute(chInfo.channel)}
                title={`Click to ${chMeta?.mute ? 'unmute' : 'mute'} CH ${chInfo.channel + 1} (${chInfo.name})`}
                className={`flex flex-col justify-between p-1 rounded border text-left transition cursor-pointer min-w-0 ${
                  isMuted
                    ? 'bg-zinc-950/60 border-zinc-800/60 opacity-45'
                    : 'bg-zinc-900/75 border-zinc-800 hover:border-zinc-700'
                }`}
              >
                <div className="flex items-center justify-between gap-1 w-full">
                  <span
                    className="text-[9px] font-mono font-bold tabular-nums leading-none"
                    style={{ color }}
                  >
                    {String(chInfo.channel + 1).padStart(2, '0')}
                  </span>
                  {isMuted ? (
                    <VolumeX size={9} className="text-red-400 flex-shrink-0" />
                  ) : (
                    <Volume2 size={9} className="text-zinc-500 flex-shrink-0" />
                  )}
                </div>
                <canvas
                  ref={(el) => {
                    scopeCanvasRefs.current[chInfo.channel] = el;
                  }}
                  width={96}
                  height={22}
                  className="w-full h-[18px] block my-0.5"
                />
                <div className="text-[8.5px] font-mono text-zinc-400 truncate w-full leading-none">
                  {chInfo.name}
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* FALLING-LINE + SLIDING-NOTE PIANO CANVAS */}
      <div
        ref={canvasContainerRef}
        className="relative flex-1 min-h-[380px] w-full overflow-hidden bg-[#06070b]"
      >
        <canvas
          ref={canvasRef}
          onPointerDown={(e) => {
            isPointerDownRef.current = true;
            e.currentTarget.setPointerCapture(e.pointerId);
            const midi = pickMidiFromPointer(e.clientX, e.clientY);
            if (midi !== null) triggerPianoKey(midi);
          }}
          onPointerMove={(e) => {
            if (!isPointerDownRef.current) return;
            const midi = pickMidiFromPointer(e.clientX, e.clientY);
            triggerPianoKey(midi);
          }}
          onPointerUp={() => {
            isPointerDownRef.current = false;
            triggerPianoKey(null);
          }}
          onPointerCancel={() => {
            isPointerDownRef.current = false;
            triggerPianoKey(null);
          }}
          className="block w-full h-full touch-none cursor-pointer"
        />

        {timeline.notes.length === 0 && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <div className="text-center px-4">
              <div className="text-xs font-mono text-zinc-400">
                No sequence notes in current song buffer yet
              </div>
              <div className="text-[11px] font-mono text-zinc-600 mt-1">
                Load an .IT, .XM, .MOD, .S3M, .MID, .FUR, or .FTM track to see falling and sliding lines
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
