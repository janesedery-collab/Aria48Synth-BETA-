import { BasicMIDI } from 'spessasynth_core';
import { Channel } from '../types';
import { parseNoteNameToMidi } from '../components/AudioEngine';
import { DEFAULT_GM_PROGRAMS } from '../engines/spressasynthLib';

export interface PitchBendPoint {
  timeSec: number;
  bendSemitones: number;
}

export interface PianoFallNote {
  id: number;
  channel: number; // 0..47
  midiNote: number; // 0..127
  velocity: number; // 0..127
  startSec: number;
  endSec: number;
  bends: PitchBendPoint[];
}

export interface PianoChannelSummary {
  channel: number;
  name: string;
  isDrum: boolean;
  gmProgram?: number;
  noteCount: number;
  hasSlides: boolean;
}

export interface PianoTimelineData {
  notes: PianoFallNote[];
  durationSeconds: number;
  maxNoteDurationSec: number;
  activeChannels: PianoChannelSummary[];
  hasSlidingNotes: boolean;
  sourceKind: 'midi' | 'pattern' | 'sunvox' | 'sid';
  orderStartSec?: number[];
}

export const PIANO_CHANNEL_COLORS: string[] = [
  '#f59e0b', // CH01 Amber Gold
  '#22c55e', // CH02 Emerald
  '#ef4444', // CH03 Coral Red
  '#38bdf8', // CH04 Sky Cyan
  '#a855f7', // CH05 Violet
  '#ec4899', // CH06 Rose Pink
  '#14b8a6', // CH07 Teal
  '#eab308', // CH08 Warm Yellow
  '#6366f1', // CH09 Indigo
  '#fb923c', // CH10 Drums Orange
  '#84cc16', // CH11 Lime
  '#2dd4bf', // CH12 Mint
  '#f43f5e', // CH13 Crimson
  '#60a5fa', // CH14 Cobalt
  '#c084fc', // CH15 Lavender
  '#fbbf24'  // CH16 Sunbeam
];

export function getPianoChannelColor(channel: number): string {
  return PIANO_CHANNEL_COLORS[((channel % 16) + 16) % 16];
}

function appendBendPoint(bends: PitchBendPoint[], timeSec: number, bendSemitones: number) {
  while (bends.length > 0 && bends[bends.length - 1].timeSec > timeSec) {
    bends.pop();
  }
  if (bends.length === 0) {
    bends.push({ timeSec, bendSemitones });
    return;
  }
  const last = bends[bends.length - 1];
  const dt = timeSec - last.timeSec;
  const db = bendSemitones - last.bendSemitones;

  if (Math.abs(db) < 0.015) {
    // Pitch hasn't meaningfully changed; extend steady segment cleanly without extra vertices
    if (bends.length >= 2 && Math.abs(bends[bends.length - 2].bendSemitones - last.bendSemitones) < 0.015) {
      last.timeSec = timeSec;
    } else if (dt > 0.002) {
      bends.push({ timeSec, bendSemitones: last.bendSemitones });
    }
    return;
  }

  // If pitch held steady for >= 45ms before jumping, preserve vertical hold up to just before the jump
  if (dt >= 0.045) {
    bends.push({
      timeSec: Math.max(last.timeSec + 0.001, timeSec - 0.008),
      bendSemitones: last.bendSemitones
    });
  } else if (dt < 0.005 && Math.abs(db) < 0.04) {
    last.timeSec = timeSec;
    last.bendSemitones = bendSemitones;
    return;
  }

  bends.push({ timeSec, bendSemitones });
}

export function getNoteBendAtTime(note: PianoFallNote, timeSec: number): number {
  const bends = note.bends;
  if (!bends || bends.length === 0) return 0;
  if (bends.length === 1 || timeSec <= bends[0].timeSec) return bends[0].bendSemitones;
  const lastIdx = bends.length - 1;
  if (timeSec >= bends[lastIdx].timeSec) return bends[lastIdx].bendSemitones;

  // Binary search for segment [lo, lo+1] containing timeSec
  let lo = 0;
  let hi = lastIdx;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (bends[mid].timeSec <= timeSec) lo = mid;
    else hi = mid;
  }
  const a = bends[lo];
  const b = bends[lo + 1];
  const span = b.timeSec - a.timeSec;
  if (span <= 1e-6) return b.bendSemitones;
  const t = (timeSec - a.timeSec) / span;
  return a.bendSemitones + (b.bendSemitones - a.bendSemitones) * t;
}

/**
 * Extract full falling-note + pitch-bend timeline from BasicMIDI (MID, XM, MOD, S3M, RMI, KAR, XMF)
 */
export function extractPianoTimelineFromBasicMidi(
  arrayBuffer: ArrayBuffer,
  fileName = 'sequence.mid'
): PianoTimelineData {
  try {
    const midi = BasicMIDI.fromArrayBuffer(arrayBuffer.slice(0), fileName);
    const tracks = midi.tracks || [];

    interface FlatMidiEv {
      ticks: number;
      order: number;
      statusByte: number;
      data: Uint8Array;
    }

    const flatEvents: FlatMidiEv[] = [];
    let seqOrder = 0;
    for (let tIdx = 0; tIdx < tracks.length; tIdx++) {
      const events = tracks[tIdx]?.events || [];
      for (let eIdx = 0; eIdx < events.length; eIdx++) {
        const ev = events[eIdx];
        if (!ev || !ev.data) continue;
        const cmd = (ev.statusByte || 0) & 0xf0;
        if (cmd === 0x80 || cmd === 0x90 || cmd === 0xb0 || cmd === 0xc0 || cmd === 0xe0) {
          flatEvents.push({
            ticks: typeof ev.ticks === 'number' ? ev.ticks : 0,
            order: seqOrder++,
            statusByte: ev.statusByte || 0,
            data: ev.data
          });
        }
      }
    }

    flatEvents.sort((a, b) => (a.ticks !== b.ticks ? a.ticks - b.ticks : a.order - b.order));

    const pitchWheelRange = new Float64Array(16).fill(2);
    const currentBend = new Float64Array(16).fill(0);
    const rpnMSB = new Int16Array(16).fill(127);
    const rpnLSB = new Int16Array(16).fill(127);
    const programs = new Int16Array(16).fill(-1);
    const isDrumCh = new Uint8Array(16);
    isDrumCh[9] = 1;

    const noteCounts = new Int32Array(16);
    const chHasSlides = new Uint8Array(16);
    const activeNotesPerCh: Array<Map<number, PianoFallNote[]>> = Array.from({ length: 16 }, () => new Map());
    const finishedNotes: PianoFallNote[] = [];

    let nextNoteId = 1;
    let hasAnySlides = false;
    let maxTimeSec = Math.max(1, midi.duration || 0);

    const closeNote = (note: PianoFallNote, endT: number) => {
      const finalEnd = Math.max(note.startSec + 0.035, endT);
      note.endSec = finalEnd;
      const chBend = currentBend[note.channel] || 0;
      appendBendPoint(note.bends, finalEnd, chBend);
      if (finalEnd > maxTimeSec) maxTimeSec = finalEnd;
    };

    for (let i = 0; i < flatEvents.length; i++) {
      const ev = flatEvents[i];
      const tSec = Math.max(0, midi.midiTicksToSeconds(ev.ticks));
      if (tSec > maxTimeSec) maxTimeSec = tSec;

      const cmd = ev.statusByte & 0xf0;
      const ch = ev.statusByte & 0x0f;
      const d0 = ev.data[0] ?? 0;
      const d1 = ev.data[1] ?? 0;

      if (cmd === 0xc0) {
        programs[ch] = d0 & 0x7f;
      } else if (cmd === 0xb0) {
        const cc = d0 & 0x7f;
        const val = d1 & 0x7f;
        if (cc === 0) {
          if (val === 128 || val === 127) isDrumCh[ch] = 1;
          else if (ch !== 9 && val === 0) isDrumCh[ch] = 0;
        } else if (cc === 101) {
          rpnMSB[ch] = val;
        } else if (cc === 100) {
          rpnLSB[ch] = val;
        } else if (cc === 6) {
          if (rpnMSB[ch] === 0 && rpnLSB[ch] === 0) {
            pitchWheelRange[ch] = Math.max(0.25, val);
          }
        } else if (cc === 38) {
          if (rpnMSB[ch] === 0 && rpnLSB[ch] === 0) {
            pitchWheelRange[ch] = Math.max(0.25, Math.floor(pitchWheelRange[ch]) + val / 100);
          }
        } else if (cc === 120 || cc === 123) {
          const chMap = activeNotesPerCh[ch];
          chMap.forEach((stack) => {
            for (const n of stack) closeNote(n, tSec);
          });
          chMap.clear();
        }
      } else if (cmd === 0xe0) {
        const val14 = ((d1 & 0x7f) << 7) | (d0 & 0x7f);
        const bendSemi = ((val14 - 8192) / 8192) * pitchWheelRange[ch];
        currentBend[ch] = bendSemi;
        if (Math.abs(bendSemi) > 0.05) {
          chHasSlides[ch] = 1;
          hasAnySlides = true;
        }
        const chMap = activeNotesPerCh[ch];
        if (chMap.size > 0) {
          chMap.forEach((stack) => {
            for (let k = 0; k < stack.length; k++) {
              appendBendPoint(stack[k].bends, tSec, bendSemi);
            }
          });
        }
      } else if (cmd === 0x90) {
        const midiNote = d0 & 0x7f;
        const vel = d1 & 0x7f;
        const chMap = activeNotesPerCh[ch];
        if (vel > 0) {
          const existing = chMap.get(midiNote);
          if (existing && existing.length > 0) {
            const prev = existing.shift()!;
            closeNote(prev, tSec);
          }
          const newNote: PianoFallNote = {
            id: nextNoteId++,
            channel: ch,
            midiNote,
            velocity: vel,
            startSec: tSec,
            endSec: tSec + 0.15,
            bends: [{ timeSec: tSec, bendSemitones: currentBend[ch] }]
          };
          finishedNotes.push(newNote);
          if (existing) existing.push(newNote);
          else chMap.set(midiNote, [newNote]);
          noteCounts[ch]++;
          if (Math.abs(currentBend[ch]) > 0.05) {
            chHasSlides[ch] = 1;
            hasAnySlides = true;
          }
        } else {
          const existing = chMap.get(midiNote);
          if (existing && existing.length > 0) {
            const popped = existing.shift()!;
            closeNote(popped, tSec);
            if (existing.length === 0) chMap.delete(midiNote);
          }
        }
      } else if (cmd === 0x80) {
        const midiNote = d0 & 0x7f;
        const chMap = activeNotesPerCh[ch];
        const existing = chMap.get(midiNote);
        if (existing && existing.length > 0) {
          const popped = existing.shift()!;
          closeNote(popped, tSec);
          if (existing.length === 0) chMap.delete(midiNote);
        }
      }
    }

    const tailEnd = Math.max(maxTimeSec, midi.duration || 1);
    for (let ch = 0; ch < 16; ch++) {
      activeNotesPerCh[ch].forEach((stack) => {
        for (const n of stack) closeNote(n, tailEnd);
      });
      activeNotesPerCh[ch].clear();
    }

    finishedNotes.sort((a, b) => a.startSec - b.startSec);

    let maxNoteDurationSec = 0.5;
    for (let i = 0; i < finishedNotes.length; i++) {
      const d = finishedNotes[i].endSec - finishedNotes[i].startSec;
      if (d > maxNoteDurationSec) maxNoteDurationSec = d;
    }

    const activeChannels: PianoChannelSummary[] = [];
    for (let ch = 0; ch < 16; ch++) {
      if (noteCounts[ch] > 0) {
        const prog = programs[ch] >= 0 ? programs[ch] : 0;
        const name = isDrumCh[ch]
          ? 'Drums'
          : (DEFAULT_GM_PROGRAMS[prog] || `CH ${ch + 1}`);
        activeChannels.push({
          channel: ch,
          name,
          isDrum: Boolean(isDrumCh[ch]),
          gmProgram: prog,
          noteCount: noteCounts[ch],
          hasSlides: Boolean(chHasSlides[ch])
        });
      }
    }

    return {
      notes: finishedNotes,
      durationSeconds: Math.max(1, midi.duration || tailEnd),
      maxNoteDurationSec,
      activeChannels,
      hasSlidingNotes: hasAnySlides,
      sourceKind: 'midi'
    };
  } catch (err) {
    console.warn('Piano timeline MIDI parse note:', err);
    return {
      notes: [],
      durationSeconds: 1,
      maxNoteDurationSec: 1,
      activeChannels: [],
      hasSlidingNotes: false,
      sourceKind: 'midi'
    };
  }
}

/**
 * Extract falling-note + tracker slide timeline from Tracker Patterns (FUR, FTM, IT, NSF, Manual Sequencer)
 * Supports 1xx (pitch slide up), 2xx (pitch slide down), 3xx (tone portamento), 4xx (vibrato), E1x/E2x
 */
export function extractPianoTimelineFromPatterns(
  songPatterns: any[][],
  bpm: number,
  channels: Channel[] = []
): PianoTimelineData {
  const pats = songPatterns && songPatterns.length > 0 ? songPatterns : [[]];
  const secPerRow = 60 / Math.max(30, bpm || 125) / 4;
  const activeNotes: Map<number, PianoFallNote> = new Map();
  const lastPitchPerCh: Map<number, number> = new Map();
  const notes: PianoFallNote[] = [];
  const noteCounts = new Int32Array(48);
  const chHasSlides = new Uint8Array(48);

  let nextId = 1;
  let currentTime = 0;
  let hasAnySlides = false;
  const maxChannelId = Math.max(8, Math.min(48, channels.length || 16));
  const orderStartSec: number[] = [];

  for (let pIdx = 0; pIdx < pats.length; pIdx++) {
    orderStartSec.push(currentTime);
    const pat = pats[pIdx] || [];
    const rowLen = Math.max(1, pat.length || 64);
    for (let rIdx = 0; rIdx < rowLen; rIdx++) {
      const row = pat[rIdx];
      const rowEnd = currentTime + secPerRow;

      if (row) {
        for (let chId = 1; chId <= maxChannelId; chId++) {
          const ch0 = chId - 1;
          const cell = row[chId];
          if (!cell) continue;

          const fxList: string[] = Array.isArray(cell.fx)
            ? cell.fx
            : typeof cell.fx === 'string'
              ? [cell.fx]
              : [];

          let hasPorta = false;
          let portaSpeed = 0;
          let slideUp = 0;
          let slideDown = 0;
          let vibratoDepth = 0;

          for (const rawFx of fxList) {
            if (!rawFx || rawFx === '....' || rawFx === '...') continue;
            const tok = rawFx.trim().toUpperCase();
            // Match 4-char Furnace/XM style (03xx, 01xx, 02xx, 04xx) or 3-char (3xx, 1xx, 2xx, 4xx)
            const cmd = tok.length >= 4 ? tok.slice(0, 2) : `0${tok[0]}`;
            const param = parseInt(tok.length >= 4 ? tok.slice(2, 4) : tok.slice(1, 3), 16) || 0;

            if (cmd === '03' || cmd === '05') {
              hasPorta = true;
              portaSpeed = Math.max(portaSpeed, param || 16);
            } else if (cmd === '01') {
              slideUp += Math.max(0.25, (param || 8) / 16);
            } else if (cmd === '02') {
              slideDown += Math.max(0.25, (param || 8) / 16);
            } else if (cmd === '04' || cmd === '06') {
              vibratoDepth = Math.max(vibratoDepth, Math.max(0.18, ((param & 0x0f) || 3) * 0.08));
            }
          }

          const noteStr = cell.note;
          if (noteStr && noteStr !== '---') {
            if (noteStr === '===' || noteStr === 'OFF') {
              const prev = activeNotes.get(ch0);
              if (prev) {
                prev.endSec = Math.max(prev.startSec + 0.035, currentTime);
                activeNotes.delete(ch0);
              }
            } else {
              const parsedMidi = parseNoteNameToMidi(noteStr);
              if (parsedMidi !== null) {
                const openNote = activeNotes.get(ch0);
                if (hasPorta && openNote) {
                  // Tone portamento: physically slide the existing line to the target pitch!
                  const curBend = getNoteBendAtTime(openNote, currentTime);
                  const targetBend = parsedMidi - openNote.midiNote;
                  const slideSpan = Math.max(
                    secPerRow * 0.45,
                    Math.min(secPerRow * 2.5, Math.abs(targetBend - curBend) / Math.max(2, portaSpeed * 0.35))
                  );
                  appendBendPoint(openNote.bends, currentTime, curBend);
                  appendBendPoint(openNote.bends, currentTime + slideSpan, targetBend);
                  openNote.endSec = Math.max(openNote.endSec, currentTime + slideSpan + secPerRow);
                  chHasSlides[ch0] = 1;
                  hasAnySlides = true;
                  lastPitchPerCh.set(ch0, parsedMidi);
                } else {
                  if (openNote) {
                    openNote.endSec = Math.max(openNote.startSec + 0.035, currentTime);
                  }
                  const vel =
                    cell.vol && cell.vol !== '..'
                      ? Math.min(127, Math.max(24, Math.round((parseInt(cell.vol, 16) / 99) * 127)))
                      : 100;
                  const startBend = 0;
                  const newNote: PianoFallNote = {
                    id: nextId++,
                    channel: ch0,
                    midiNote: parsedMidi,
                    velocity: vel,
                    startSec: currentTime,
                    endSec: rowEnd,
                    bends: [{ timeSec: currentTime, bendSemitones: startBend }]
                  };
                  notes.push(newNote);
                  activeNotes.set(ch0, newNote);
                  noteCounts[ch0]++;
                  lastPitchPerCh.set(ch0, parsedMidi);
                }
              }
            }
          }

          // Extend open note & apply continuous pitch slides / vibrato on this row
          const open = activeNotes.get(ch0);
          if (open) {
            if (open.endSec < rowEnd) open.endSec = rowEnd;
            if (slideUp > 0 || slideDown > 0) {
              const curBend = getNoteBendAtTime(open, currentTime);
              const delta = slideUp - slideDown;
              const nextBend = Math.max(-24, Math.min(24, curBend + delta));
              appendBendPoint(open.bends, currentTime, curBend);
              appendBendPoint(open.bends, rowEnd, nextBend);
              chHasSlides[ch0] = 1;
              hasAnySlides = true;
            } else if (vibratoDepth > 0) {
              const curBend = getNoteBendAtTime(open, currentTime);
              const steps = 4;
              appendBendPoint(open.bends, currentTime, curBend);
              for (let s = 1; s <= steps; s++) {
                const vt = currentTime + (secPerRow * s) / steps;
                const wave = Math.sin(s * Math.PI) * vibratoDepth;
                appendBendPoint(open.bends, vt, curBend + wave);
              }
              chHasSlides[ch0] = 1;
              hasAnySlides = true;
            }
          }
        }
      } else {
        // Empty row: extend open notes cleanly
        activeNotes.forEach((n) => {
          if (n.endSec < rowEnd) n.endSec = rowEnd;
        });
      }

      currentTime = rowEnd;
    }
  }

  activeNotes.forEach((n) => {
    if (n.endSec > currentTime) n.endSec = currentTime;
  });

  notes.sort((a, b) => a.startSec - b.startSec);

  let maxNoteDurationSec = 0.5;
  for (let i = 0; i < notes.length; i++) {
    const d = notes[i].endSec - notes[i].startSec;
    if (d > maxNoteDurationSec) maxNoteDurationSec = d;
  }

  const activeChannels: PianoChannelSummary[] = [];
  for (let ch = 0; ch < maxChannelId; ch++) {
    if (noteCounts[ch] > 0) {
      const chMeta = channels[ch];
      activeChannels.push({
        channel: ch,
        name: chMeta?.label || chMeta?.soundFontPreset?.replace(/^gm_/, '').toUpperCase() || chMeta?.chip?.split(' ')[0] || `CH ${ch + 1}`,
        isDrum: ch === 9 || chMeta?.soundFontPreset === 'gm_drums',
        noteCount: noteCounts[ch],
        hasSlides: Boolean(chHasSlides[ch])
      });
    }
  }

  return {
    notes,
    durationSeconds: Math.max(1, currentTime),
    maxNoteDurationSec,
    activeChannels,
    hasSlidingNotes: hasAnySlides,
    sourceKind: 'pattern',
    orderStartSec
  };
}

/**
 * Binary-search slice of notes overlapping [minSec, maxSec]
 */
export function findVisiblePianoNotes(
  timeline: PianoTimelineData,
  minSec: number,
  maxSec: number
): PianoFallNote[] {
  const { notes, maxNoteDurationSec } = timeline;
  if (!notes || notes.length === 0) return [];

  // Find upper bound index where startSec > maxSec
  let lo = 0;
  let hi = notes.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (notes[mid].startSec <= maxSec) lo = mid + 1;
    else hi = mid;
  }
  const upperIdx = lo;

  const earliestStart = minSec - maxNoteDurationSec - 0.5;
  // Find lower bound index where startSec >= earliestStart
  lo = 0;
  hi = upperIdx;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (notes[mid].startSec < earliestStart) lo = mid + 1;
    else hi = mid;
  }

  const result: PianoFallNote[] = [];
  for (let i = lo; i < upperIdx; i++) {
    const n = notes[i];
    if (n.endSec >= minSec && n.startSec <= maxSec) {
      result.push(n);
    }
  }
  return result;
}
