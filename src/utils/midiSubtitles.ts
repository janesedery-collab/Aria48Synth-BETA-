/**
 * midiSubtitles.ts
 * Detects and extracts timed subtitle / lyric / karaoke cue data from Standard MIDI (.mid, .midi, .rmi, .kar) files.
 */

import { BasicMIDI } from 'spessasynth_core';

export type MidiSubtitleSourceType = 'lyric' | 'karaoke-text' | 'cue' | 'marker' | 'none';

export interface SubtitleCue {
  id: string;
  tick: number;
  timeSec: number;
  endTimeSec: number;
  text: string;
  rawText: string;
  type: MidiSubtitleSourceType;
  lineIndex: number;
  isLineBreakStart: boolean;
}

export interface SubtitleLine {
  lineIndex: number;
  startTimeSec: number;
  endTimeSec: number;
  fullText: string;
  cues: SubtitleCue[];
}

export interface MidiSubtitleData {
  hasSubtitles: boolean;
  sourceType: MidiSubtitleSourceType;
  lines: SubtitleLine[];
  cues: SubtitleCue[];
  totalDurationSec: number;
  metadataTags: string[];
}

interface RawMetaTextEvent {
  tick: number;
  order: number;
  rawText: string;
  kind: 'lyric' | 'text' | 'cue' | 'marker';
}

const EMPTY_SUBTITLES: MidiSubtitleData = {
  hasSubtitles: false,
  sourceType: 'none',
  lines: [],
  cues: [],
  totalDurationSec: 0,
  metadataTags: []
};

function decodeMidiBytes(data: Uint8Array): string {
  if (!data || data.length === 0) return '';
  let text = '';
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    try {
      text = new TextDecoder('windows-1252').decode(data);
    } catch {
      let out = '';
      for (let i = 0; i < data.length; i++) {
        out += String.fromCharCode(data[i]);
      }
      text = out;
    }
  }
  return text.replace(/\0/g, '');
}

function buildTempoMap(basicMidi: BasicMIDI): Array<{ ticks: number; bpm: number }> {
  const tempoEntries: Array<{ ticks: number; bpm: number }> = [];
  const rawTempoChanges = (basicMidi as any)?.tempoChanges;
  if (Array.isArray(rawTempoChanges)) {
    for (const tc of rawTempoChanges) {
      if (tc && typeof tc.ticks === 'number' && typeof tc.tempo === 'number' && tc.tempo > 0) {
        tempoEntries.push({ ticks: Math.max(0, tc.ticks), bpm: tc.tempo });
      }
    }
  }

  if (tempoEntries.length === 0 && Array.isArray(basicMidi.tracks)) {
    for (const trk of basicMidi.tracks) {
      for (const ev of trk?.events || []) {
        if (ev.statusByte === 0x51 && ev.data && ev.data.length >= 3) {
          const usPerQuarter = (ev.data[0] << 16) | (ev.data[1] << 8) | ev.data[2];
          if (usPerQuarter > 0) {
            tempoEntries.push({
              ticks: Math.max(0, ev.ticks || 0),
              bpm: 60_000_000 / usPerQuarter
            });
          }
        }
      }
    }
  }

  tempoEntries.sort((a, b) => a.ticks - b.ticks);
  const deduped: Array<{ ticks: number; bpm: number }> = [];
  for (const t of tempoEntries) {
    if (deduped.length > 0 && deduped[deduped.length - 1].ticks === t.ticks) {
      deduped[deduped.length - 1] = t;
    } else {
      deduped.push(t);
    }
  }
  if (deduped.length === 0 || deduped[0].ticks > 0) {
    deduped.unshift({ ticks: 0, bpm: 120 });
  }
  return deduped;
}

function ticksToSeconds(targetTick: number, ppq: number, tempoMap: Array<{ ticks: number; bpm: number }>): number {
  const safePpq = Math.max(1, ppq);
  const clampedTick = Math.max(0, targetTick);
  let seconds = 0;
  let lastTick = 0;
  let currentBpm = tempoMap[0]?.bpm || 120;

  for (let i = 0; i < tempoMap.length; i++) {
    const seg = tempoMap[i];
    if (seg.ticks >= clampedTick) break;
    if (seg.ticks > lastTick) {
      seconds += ((seg.ticks - lastTick) / safePpq) * (60 / currentBpm);
      lastTick = seg.ticks;
    }
    currentBpm = Math.max(10, seg.bpm);
  }

  if (clampedTick > lastTick) {
    seconds += ((clampedTick - lastTick) / safePpq) * (60 / currentBpm);
  }
  return seconds;
}

function isKarControlHeader(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  // Standard .kar metadata tags like @KMIDI KARAOKE FILE, @LENGT, @K..., @V..., @I..., @L..., @T..., @W...
  if (/^@[A-Za-z]/.test(trimmed)) return true;
  if (/^%font|^%title|^%author/i.test(trimmed)) return true;
  if (/^(soft karaoke|karaoke midi file)/i.test(trimmed)) return true;
  return false;
}

export function extractMidiSubtitles(
  buffer: ArrayBuffer | null | undefined,
  fileName = 'sequence.mid'
): MidiSubtitleData {
  if (!buffer || buffer.byteLength < 14) {
    return EMPTY_SUBTITLES;
  }

  let basicMidi: BasicMIDI;
  try {
    basicMidi = BasicMIDI.fromArrayBuffer(buffer.slice(0), fileName);
  } catch {
    return EMPTY_SUBTITLES;
  }

  const ppq = Math.max(1, basicMidi.timeDivision || 480);
  const tempoMap = buildTempoMap(basicMidi);

  const lyricEvents: RawMetaTextEvent[] = [];
  const textEvents: RawMetaTextEvent[] = [];
  const cueEvents: RawMetaTextEvent[] = [];
  const markerEvents: RawMetaTextEvent[] = [];
  const metadataTags: string[] = [];

  let orderCounter = 0;
  let maxTick = Math.max(1, basicMidi.lastVoiceEventTick || 0);

  // Also collect BasicMIDI's top-level lyrics array if tracks didn't preserve statusByte 0x05
  const tracks = basicMidi.tracks || [];
  for (const trk of tracks) {
    for (const ev of trk?.events || []) {
      const tick = typeof ev.ticks === 'number' ? Math.max(0, ev.ticks) : 0;
      if (tick > maxTick) maxTick = tick;

      const status = ev.statusByte;
      if (status !== 0x05 && status !== 0x01 && status !== 0x06 && status !== 0x07) {
        continue;
      }

      const rawText = decodeMidiBytes(ev.data);
      if (!rawText) continue;

      if (status === 0x05) {
        lyricEvents.push({ tick, order: orderCounter++, rawText, kind: 'lyric' });
      } else if (status === 0x01) {
        const trimmed = rawText.trim();
        if (isKarControlHeader(trimmed)) {
          if (trimmed.startsWith('@T') && trimmed.length > 2) {
            metadataTags.push(trimmed.slice(2).trim());
          } else if (trimmed.startsWith('@I') && trimmed.length > 2) {
            metadataTags.push(trimmed.slice(2).trim());
          }
          continue;
        }
        textEvents.push({ tick, order: orderCounter++, rawText, kind: 'text' });
      } else if (status === 0x07) {
        const clean = rawText.trim();
        if (clean) {
          cueEvents.push({ tick, order: orderCounter++, rawText: clean, kind: 'cue' });
        }
      } else if (status === 0x06) {
        const clean = rawText.trim();
        if (clean) {
          markerEvents.push({ tick, order: orderCounter++, rawText: clean, kind: 'marker' });
        }
      }
    }
  }

  // Fallback to basicMidi.lyrics if track scan didn't catch them
  if (lyricEvents.length === 0 && Array.isArray(basicMidi.lyrics) && basicMidi.lyrics.length > 0) {
    for (const lyr of basicMidi.lyrics) {
      const tick = typeof lyr?.ticks === 'number' ? Math.max(0, lyr.ticks) : 0;
      if (tick > maxTick) maxTick = tick;
      const rawText = decodeMidiBytes(lyr?.data);
      if (rawText && !isKarControlHeader(rawText.trim())) {
        lyricEvents.push({ tick, order: orderCounter++, rawText, kind: 'lyric' });
      }
    }
  }

  // Choose primary subtitle source
  let selected: RawMetaTextEvent[] = [];
  let sourceType: MidiSubtitleSourceType = 'none';

  const hasNonEmptyLyric = lyricEvents.some((e) => e.rawText.replace(/[/\\r\n\s]/g, '').length > 0);
  if (hasNonEmptyLyric) {
    selected = lyricEvents;
    sourceType = 'lyric';
  } else {
    const distinctTextTicks = new Set(textEvents.map((e) => e.tick)).size;
    const hasKarBreaks = textEvents.some((e) => /[/\\\r\n]/.test(e.rawText));
    const hasMeaningfulText = textEvents.some((e) => e.rawText.trim().length > 0);
    if (hasMeaningfulText && (distinctTextTicks >= 2 || hasKarBreaks || textEvents.length >= 2)) {
      selected = textEvents;
      sourceType = 'karaoke-text';
    } else if (cueEvents.length > 0) {
      selected = cueEvents;
      sourceType = 'cue';
    } else if (markerEvents.length >= 2) {
      selected = markerEvents;
      sourceType = 'marker';
    } else if (textEvents.length === 1 && textEvents[0].rawText.trim().length > 0) {
      selected = textEvents;
      sourceType = 'karaoke-text';
    }
  }

  if (selected.length === 0 || sourceType === 'none') {
    return {
      ...EMPTY_SUBTITLES,
      totalDurationSec: ticksToSeconds(maxTick, ppq, tempoMap),
      metadataTags
    };
  }

  selected.sort((a, b) => (a.tick !== b.tick ? a.tick - b.tick : a.order - b.order));

  const cues: SubtitleCue[] = [];
  const lines: SubtitleLine[] = [];

  let currentLineCues: SubtitleCue[] = [];
  let lastEventTime = -1;

  const flushLine = () => {
    if (currentLineCues.length === 0) return;
    const joined = currentLineCues
      .map((c) => c.text)
      .join('')
      .replace(/[ \t]+/g, ' ')
      .trim();
    if (joined.length === 0) {
      currentLineCues = [];
      return;
    }
    const lineIdx = lines.length;
    for (const c of currentLineCues) {
      c.lineIndex = lineIdx;
    }
    lines.push({
      lineIndex: lineIdx,
      startTimeSec: currentLineCues[0].timeSec,
      endTimeSec: currentLineCues[currentLineCues.length - 1].endTimeSec,
      fullText: joined,
      cues: [...currentLineCues]
    });
    currentLineCues = [];
  };

  for (let i = 0; i < selected.length; i++) {
    const ev = selected[i];
    const timeSec = ticksToSeconds(ev.tick, ppq, tempoMap);

    // Split embedded line breaks (\r\n, \n, \r, or .kar leading / or \)
    let normalized = ev.rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    // For .kar text/lyric, '/' or '\' indicates a line break
    if (sourceType === 'karaoke-text' || sourceType === 'lyric') {
      normalized = normalized.replace(/\\+/g, '\n').replace(/\/+/g, '\n');
    }

    const segments = normalized.split('\n');
    for (let sIdx = 0; sIdx < segments.length; sIdx++) {
      const seg = segments[sIdx];
      const startsNewLine = sIdx > 0;
      if (startsNewLine) {
        flushLine();
      }

      const cleanSeg = seg;
      if (cleanSeg.trim().length === 0) {
        // Pure whitespace after a line break simply stays empty
        continue;
      }

      // If there's a large gap (>= 4s) between cues, break into a new subtitle line automatically
      if (currentLineCues.length > 0 && lastEventTime >= 0 && timeSec - lastEventTime >= 4.0) {
        flushLine();
      }

      // Soft-wrap overly long lines at word boundaries so screen subtitle width stays readable
      const currentLineChars = currentLineCues.reduce((sum, c) => sum + c.text.length, 0);
      if (currentLineCues.length > 0 && currentLineChars + cleanSeg.length > 72 && /^\s/.test(cleanSeg)) {
        flushLine();
      }

      // Add a separating space for discrete cue/marker events if needed
      let tokenText = cleanSeg;
      if (
        (sourceType === 'cue' || sourceType === 'marker') &&
        currentLineCues.length > 0 &&
        !/^\s/.test(tokenText)
      ) {
        tokenText = ` ${tokenText}`;
      }

      const cue: SubtitleCue = {
        id: `sub_${ev.tick}_${cues.length}`,
        tick: ev.tick,
        timeSec,
        endTimeSec: timeSec + 2.5,
        text: currentLineCues.length === 0 ? tokenText.trimStart() : tokenText,
        rawText: ev.rawText,
        type: sourceType,
        lineIndex: lines.length,
        isLineBreakStart: currentLineCues.length === 0
      };

      cues.push(cue);
      currentLineCues.push(cue);
      lastEventTime = timeSec;
    }
  }

  flushLine();

  if (lines.length === 0 || cues.length === 0) {
    return {
      ...EMPTY_SUBTITLES,
      totalDurationSec: ticksToSeconds(maxTick, ppq, tempoMap),
      metadataTags
    };
  }

  const totalDurationSec = Math.max(
    ticksToSeconds(maxTick, ppq, tempoMap),
    lines[lines.length - 1].startTimeSec + 2.5
  );

  // Fill accurate endTimeSec on cues and lines
  for (let i = 0; i < cues.length; i++) {
    cues[i].endTimeSec =
      i + 1 < cues.length
        ? Math.max(cues[i].timeSec + 0.08, cues[i + 1].timeSec)
        : Math.max(cues[i].timeSec + 2.5, totalDurationSec);
  }
  for (let i = 0; i < lines.length; i++) {
    const lineLastCue = lines[i].cues[lines[i].cues.length - 1];
    const nextStart = i + 1 < lines.length ? lines[i + 1].startTimeSec : totalDurationSec;
    lines[i].endTimeSec = Math.max(
      lines[i].startTimeSec + 0.2,
      Math.max(lineLastCue?.endTimeSec || 0, nextStart)
    );
  }

  return {
    hasSubtitles: true,
    sourceType,
    lines,
    cues,
    totalDurationSec,
    metadataTags
  };
}

export interface ActiveSubtitleState {
  currentLineIndex: number;
  currentLine: SubtitleLine | null;
  nextLine: SubtitleLine | null;
  activeCueIndexInLine: number;
}

export function getActiveSubtitleState(
  data: MidiSubtitleData | null | undefined,
  songTimeSec: number
): ActiveSubtitleState {
  if (!data || !data.hasSubtitles || data.lines.length === 0) {
    return {
      currentLineIndex: -1,
      currentLine: null,
      nextLine: null,
      activeCueIndexInLine: -1
    };
  }

  const t = Math.max(0, songTimeSec);
  const lines = data.lines;

  // Before the first subtitle starts
  if (t < lines[0].startTimeSec) {
    return {
      currentLineIndex: -1,
      currentLine: null,
      nextLine: lines[0],
      activeCueIndexInLine: -1
    };
  }

  // Find latest line whose startTimeSec <= t
  let lo = 0;
  let hi = lines.length - 1;
  let matched = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].startTimeSec <= t + 0.03) {
      matched = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  const currentLine = lines[matched];
  const nextLine = matched + 1 < lines.length ? lines[matched + 1] : null;

  // Find active syllable/cue within currentLine
  let activeCueIdx = 0;
  for (let i = 0; i < currentLine.cues.length; i++) {
    if (currentLine.cues[i].timeSec <= t + 0.03) {
      activeCueIdx = i;
    } else {
      break;
    }
  }

  return {
    currentLineIndex: matched,
    currentLine,
    nextLine,
    activeCueIndexInLine: activeCueIdx
  };
}
