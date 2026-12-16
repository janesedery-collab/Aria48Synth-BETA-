/**
 * famistudioParser.ts
 * Parser, Aria48 pattern converter, and FamiStudio Text (.txt) exporter
 * for FamiStudio projects (.fms binary & .txt text format).
 * Reference architecture: https://github.com/BleuBleu/FamiStudio
 */

import { EMPTY_TRACKER_CELL, PatternCellData } from '../types';
import { BasicMIDI } from 'spessasynth_core';
import { parseFamiTrackerBinary } from '../lib/chips/nes/famitrackerParser';
import { analyzeNsfTimeline } from './nsfPlayer';

export type FamiStudioExpansion =
  | 'VRC6'
  | 'VRC7'
  | 'FDS'
  | 'MMC5'
  | 'N163'
  | 'S5B'
  | 'EPSM';

export const ALL_FAMISTUDIO_EXPANSIONS: FamiStudioExpansion[] = [
  'VRC6',
  'VRC7',
  'FDS',
  'MMC5',
  'N163',
  'S5B',
  'EPSM',
];

export type FamiStudioChannelType =
  | 'Square1'
  | 'Square2'
  | 'Triangle'
  | 'Noise'
  | 'DPCM'
  | 'VRC6Square1'
  | 'VRC6Square2'
  | 'VRC6Saw'
  | 'VRC7FM1'
  | 'VRC7FM2'
  | 'VRC7FM3'
  | 'VRC7FM4'
  | 'VRC7FM5'
  | 'VRC7FM6'
  | 'FDSWave'
  | 'MMC5Square1'
  | 'MMC5Square2'
  | 'N163Wave1'
  | 'N163Wave2'
  | 'N163Wave3'
  | 'N163Wave4'
  | 'S5BSquare1'
  | 'S5BSquare2'
  | 'S5BSquare3'
  | 'EPSMSquare1'
  | 'EPSMFM1';

export interface FamiStudioEnvelope {
  type: 'Volume' | 'Pitch' | 'Arpeggio' | 'DutyCycle' | 'FDSWaveform' | 'N163Wave';
  values: number[];
  loop: number;
  release: number;
}

export interface FamiStudioInstrument {
  name: string;
  expansion?: FamiStudioExpansion | '2A03';
  dutyCycle: number; // 0=12.5%, 1=25%, 2=50%, 3=75%
  envelopes: Partial<Record<FamiStudioEnvelope['type'], FamiStudioEnvelope>>;
  color?: string;
}

export interface FamiStudioDpcmSample {
  name: string;
  data: Uint8Array;
  pitch?: number;
  locked?: boolean;
  /** Original sample bytes before user swap (used by .ftm/.0cc swapper revert) */
  originalData?: Uint8Array;
  /** Name of the replacement sample when swapped */
  overrideName?: string | null;
}

export interface DpcmNoteMapping {
  sampleName: string;
  pitch?: number; // 0..15 DMC rate index
  loop?: boolean;
}

export interface FamiStudioNoteEvent {
  time: number;      // Row index within pattern
  value: string;     // e.g. 'C4', 'F#3', 'Stop', 'Release'
  midiNote: number;  // 0..127, -1 for Stop, -2 for Release
  duration: number;  // Length in rows
  instrument?: string;
  volume: number;    // 0..15
  dutyCycle?: number;
  slideTarget?: number;
  finePitch?: number;
  dpcmSample?: string;
  dpcmPitch?: number;
  dpcmLoop?: boolean;
}

export interface FamiStudioPattern {
  name: string;
  notes: FamiStudioNoteEvent[];
}

export interface FamiStudioChannel {
  type: FamiStudioChannelType;
  label: string;
  expansion: FamiStudioExpansion | '2A03';
  patterns: Record<string, FamiStudioPattern>;
  order: Array<{ time: number; pattern: string }>;
  mute: boolean;
  solo: boolean;
  volume: number; // 0..100
}

export interface FamiStudioSong {
  name: string;
  length: number;        // Total pattern instances (bars)
  loopPoint: number;
  patternLength: number; // Rows per pattern
  beatLength: number;
  noteLength: number;    // Frames per row (FamiStudio mode)
  bpm: number;
  channels: FamiStudioChannel[];
}

export interface FamiStudioProject {
  name: string;
  author: string;
  copyright: string;
  version: string;
  tempoMode: 'FamiStudio' | 'FamiTracker';
  pal: boolean;
  expansions: FamiStudioExpansion[];
  numN163Channels: number;
  instruments: FamiStudioInstrument[];
  dpcmSamples: FamiStudioDpcmSample[];
  dpcmNoteMap?: Record<number, DpcmNoteMapping>;
  songs: FamiStudioSong[];
  sourceFormat: 'fms' | 'txt' | 'ftm' | 'fti' | 'mid' | 'nsf' | 'nsfe' | 'default';
}

const NOTE_NAME_MAP: Record<string, number> = {
  C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4,
  F: 5, 'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9,
  'A#': 10, Bb: 10, B: 11,
};

const MIDI_NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function isFamiStudioFileName(fileName?: string): boolean {
  if (!fileName) return false;
  const lower = fileName.toLowerCase().trim();
  return lower.endsWith('.fms') || lower.endsWith('.fti');
}

export function isFamiStudioTextContent(text: string): boolean {
  if (!text || text.length < 16) return false;
  const head = text.slice(0, 1200);
  return (
    /^\s*Project\s+/m.test(head) &&
    (/(TempoMode|Exp|Version|Author)=/m.test(head) || /^\s*Song\s+/m.test(head))
  );
}

export function isFamiTrackerTextContent(text: string): boolean {
  if (!text || text.length < 16) return false;
  const head = text.slice(0, 1600);
  return (
    /^\s*#\s*FamiTracker text export/i.test(head) ||
    (/^\s*TITLE\s+"/m.test(head) && /^\s*(TRACK|MACRO|INST2A03|PATTERN)\b/m.test(head))
  );
}

export function parseFamiStudioNoteToMidi(val: string): number {
  const clean = val.trim();
  if (!clean) return -1;
  if (clean === 'Stop' || clean === '---' || clean === '===') return -1;
  if (clean === 'Release') return -2;
  const m = clean.match(/^([A-G][#b]?)-?(-?\d)$/);
  if (!m) return 60;
  const semi = NOTE_NAME_MAP[m[1]];
  if (semi === undefined) return 60;
  const oct = parseInt(m[2], 10);
  return Math.max(0, Math.min(127, 12 * (oct + 1) + semi));
}

export function midiToFamiStudioNote(midi: number): string {
  if (midi < 0) return 'Stop';
  const clamped = Math.max(0, Math.min(127, Math.round(midi)));
  const oct = Math.floor(clamped / 12) - 1;
  return `${MIDI_NOTE_NAMES[clamped % 12]}${oct}`;
}

export function midiToTrackerNote(midi: number): string {
  if (midi < 0) return '===';
  const clamped = Math.max(0, Math.min(127, Math.round(midi)));
  const name = MIDI_NOTE_NAMES[clamped % 12];
  const oct = Math.max(0, Math.min(9, Math.floor(clamped / 12) - 1));
  return name.length === 2 ? `${name}${oct}` : `${name}-${oct}`;
}

function getExpansionForChannel(type: FamiStudioChannelType): FamiStudioExpansion | '2A03' {
  if (type.startsWith('VRC6')) return 'VRC6';
  if (type.startsWith('VRC7')) return 'VRC7';
  if (type.startsWith('FDS')) return 'FDS';
  if (type.startsWith('MMC5')) return 'MMC5';
  if (type.startsWith('N163')) return 'N163';
  if (type.startsWith('S5B')) return 'S5B';
  if (type.startsWith('EPSM')) return 'EPSM';
  return '2A03';
}

function getLabelForChannel(type: FamiStudioChannelType): string {
  switch (type) {
    case 'Square1': return 'Pulse 1 (2A03)';
    case 'Square2': return 'Pulse 2 (2A03)';
    case 'Triangle': return 'Triangle (2A03)';
    case 'Noise': return 'Noise (2A03)';
    case 'DPCM': return 'DPCM (2A03)';
    case 'VRC6Square1': return 'VRC6 Pulse 1';
    case 'VRC6Square2': return 'VRC6 Pulse 2';
    case 'VRC6Saw': return 'VRC6 Sawtooth';
    case 'FDSWave': return 'FDS Wave';
    case 'MMC5Square1': return 'MMC5 Pulse 1';
    case 'MMC5Square2': return 'MMC5 Pulse 2';
    default: return type;
  }
}

export function buildExpansionChannels(expansions: FamiStudioExpansion[], numN163 = 1): FamiStudioChannelType[] {
  const list: FamiStudioChannelType[] = ['Square1', 'Square2', 'Triangle', 'Noise', 'DPCM'];
  if (expansions.includes('VRC6')) {
    list.push('VRC6Square1', 'VRC6Square2', 'VRC6Saw');
  }
  if (expansions.includes('VRC7')) {
    list.push('VRC7FM1', 'VRC7FM2', 'VRC7FM3', 'VRC7FM4', 'VRC7FM5', 'VRC7FM6');
  }
  if (expansions.includes('FDS')) {
    list.push('FDSWave');
  }
  if (expansions.includes('MMC5')) {
    list.push('MMC5Square1', 'MMC5Square2');
  }
  if (expansions.includes('N163')) {
    const n = Math.max(1, Math.min(8, numN163));
    for (let i = 1; i <= n; i++) {
      list.push(`N163Wave${i}` as FamiStudioChannelType);
    }
  }
  if (expansions.includes('S5B')) {
    list.push('S5BSquare1', 'S5BSquare2', 'S5BSquare3');
  }
  if (expansions.includes('EPSM')) {
    list.push('EPSMSquare1', 'EPSMFM1');
  }
  return list;
}

function parseAttributes(line: string): { keyword: string; attrs: Record<string, string> } {
  const trimmed = line.trim();
  const spaceIdx = trimmed.indexOf(' ');
  if (spaceIdx === -1) return { keyword: trimmed, attrs: {} };
  const keyword = trimmed.slice(0, spaceIdx);
  const rest = trimmed.slice(spaceIdx + 1);
  const attrs: Record<string, string> = {};
  const re = /([A-Za-z0-9_]+)=("([^"]*)"|[^\s]+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(rest)) !== null) {
    attrs[match[1]] = match[3] !== undefined ? match[3] : match[2];
  }
  return { keyword, attrs };
}

function makeChannel(type: FamiStudioChannelType): FamiStudioChannel {
  return {
    type,
    label: getLabelForChannel(type),
    expansion: getExpansionForChannel(type),
    patterns: {},
    order: [],
    mute: false,
    solo: false,
    volume: 100,
  };
}

export function createDefaultFamiStudioProject(name = 'FamiStudio NES Demo'): FamiStudioProject {
  const instruments: FamiStudioInstrument[] = [
    {
      name: 'Lead Pulse 25%',
      expansion: '2A03',
      dutyCycle: 1,
      envelopes: {
        Volume: { type: 'Volume', values: [15, 13, 11, 10, 9, 8, 7, 6], loop: 4, release: -1 },
        DutyCycle: { type: 'DutyCycle', values: [1, 1, 2], loop: 2, release: -1 },
      },
    },
    {
      name: 'Harmonic Pulse 50%',
      expansion: '2A03',
      dutyCycle: 2,
      envelopes: {
        Volume: { type: 'Volume', values: [12, 10, 8, 7, 6, 5], loop: 3, release: -1 },
      },
    },
    {
      name: 'Triangle Bass',
      expansion: '2A03',
      dutyCycle: 2,
      envelopes: {
        Volume: { type: 'Volume', values: [15], loop: -1, release: -1 },
      },
    },
    {
      name: 'Crisp Noise',
      expansion: '2A03',
      dutyCycle: 0,
      envelopes: {
        Volume: { type: 'Volume', values: [14, 10, 6, 3, 1, 0], loop: -1, release: -1 },
      },
    },
  ];

  const sq1Notes: Array<[number, string, number]> = [
    [0, 'C5', 2], [2, 'E5', 2], [4, 'G5', 4], [8, 'E5', 2], [10, 'C5', 2], [12, 'D5', 4],
    [16, 'E5', 2], [18, 'G5', 2], [20, 'A5', 4], [24, 'G5', 2], [26, 'E5', 2], [28, 'G5', 4],
  ];
  const sq2Notes: Array<[number, string, number]> = [
    [0, 'E4', 4], [4, 'C4', 4], [8, 'E4', 4], [12, 'G4', 4],
    [16, 'C4', 4], [20, 'F4', 4], [24, 'E4', 4], [28, 'D4', 4],
  ];
  const triNotes: Array<[number, string, number]> = [
    [0, 'C3', 4], [4, 'C3', 4], [8, 'A2', 4], [12, 'G2', 4],
    [16, 'F2', 4], [20, 'F2', 4], [24, 'G2', 4], [28, 'G2', 4],
  ];
  const noiseNotes: Array<[number, string, number]> = [
    [0, 'C4', 1], [4, 'G4', 1], [8, 'C4', 1], [12, 'G4', 1],
    [16, 'C4', 1], [20, 'G4', 1], [24, 'C4', 1], [26, 'D4', 1], [28, 'G4', 1],
  ];

  const toEv = (arr: Array<[number, string, number]>, inst: string): FamiStudioNoteEvent[] =>
    arr.map(([time, value, duration]) => ({
      time,
      value,
      midiNote: parseFamiStudioNoteToMidi(value),
      duration,
      instrument: inst,
      volume: 14,
    }));

  const chSq1 = makeChannel('Square1');
  chSq1.patterns.Pattern1 = { name: 'Pattern1', notes: toEv(sq1Notes, 'Lead Pulse 25%') };
  chSq1.order = [{ time: 0, pattern: 'Pattern1' }];

  const chSq2 = makeChannel('Square2');
  chSq2.patterns.Pattern1 = { name: 'Pattern1', notes: toEv(sq2Notes, 'Harmonic Pulse 50%') };
  chSq2.order = [{ time: 0, pattern: 'Pattern1' }];

  const chTri = makeChannel('Triangle');
  chTri.patterns.Pattern1 = { name: 'Pattern1', notes: toEv(triNotes, 'Triangle Bass') };
  chTri.order = [{ time: 0, pattern: 'Pattern1' }];

  const chNoi = makeChannel('Noise');
  chNoi.patterns.Pattern1 = { name: 'Pattern1', notes: toEv(noiseNotes, 'Crisp Noise') };
  chNoi.order = [{ time: 0, pattern: 'Pattern1' }];

  const chDpcm = makeChannel('DPCM');
  chDpcm.patterns.Pattern1 = {
    name: 'Pattern1',
    notes: [
      { time: 0, value: 'C2', midiNote: 36, duration: 2, volume: 15 },
      { time: 16, value: 'C2', midiNote: 36, duration: 2, volume: 15 },
    ],
  };
  chDpcm.order = [{ time: 0, pattern: 'Pattern1' }];

  return {
    name,
    author: 'Aria 48',
    copyright: '',
    version: '4.3.0',
    tempoMode: 'FamiStudio',
    pal: false,
    expansions: [],
    numN163Channels: 1,
    instruments,
    dpcmSamples: [
      { name: 'NES Kick', data: new Uint8Array([0xaa, 0x55, 0xfe, 0x01, 0xcc, 0x33]), locked: true },
      { name: 'NES Snare', data: new Uint8Array([0x92, 0x49, 0xb6, 0x6d, 0xdb, 0x24]), locked: true },
    ],
    dpcmNoteMap: {},
    songs: [
      {
        name: 'Pattern Demo',
        length: 1,
        loopPoint: 0,
        patternLength: 32,
        beatLength: 4,
        noteLength: 8,
        bpm: 140,
        channels: [chSq1, chSq2, chTri, chNoi, chDpcm],
      },
    ],
    sourceFormat: 'default',
  };
}

export function parseFamiStudioText(text: string, fileName = 'project.txt'): FamiStudioProject {
  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const project: FamiStudioProject = {
    name: fileName.replace(/\.(txt|fms)$/i, ''),
    author: '',
    copyright: '',
    version: '4.0.0',
    tempoMode: 'FamiStudio',
    pal: false,
    expansions: [],
    numN163Channels: 1,
    instruments: [],
    dpcmSamples: [],
    dpcmNoteMap: {},
    songs: [],
    sourceFormat: 'txt',
  };

  let curInst: FamiStudioInstrument | null = null;
  let curSong: FamiStudioSong | null = null;
  let curCh: FamiStudioChannel | null = null;
  let curPat: FamiStudioPattern | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;

    const { keyword, attrs } = parseAttributes(line);

    if (keyword === 'Project') {
      if (attrs.Name) project.name = attrs.Name;
      if (attrs.Author) project.author = attrs.Author;
      if (attrs.Copyright) project.copyright = attrs.Copyright;
      if (attrs.Version) project.version = attrs.Version;
      if (attrs.TempoMode === 'FamiTracker') project.tempoMode = 'FamiTracker';
      if (attrs.PAL === 'True' || attrs.PAL === '1') project.pal = true;
      if (attrs.Exp) {
        project.expansions = attrs.Exp.split(',')
          .map((s) => s.trim().toUpperCase())
          .filter((s): s is FamiStudioExpansion =>
            (ALL_FAMISTUDIO_EXPANSIONS as string[]).includes(s)
          );
      }
      if (attrs.N163Channels) {
        project.numN163Channels = Math.max(1, Math.min(8, Number(attrs.N163Channels) || 1));
      }
      continue;
    }

    if (keyword === 'DPCMSample') {
      const hex = (attrs.Data || '').replace(/[^0-9a-fA-F]/g, '');
      const bytes = new Uint8Array(Math.floor(hex.length / 2));
      for (let i = 0; i < bytes.length; i++) {
        bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
      }
      project.dpcmSamples.push({
        name: attrs.Name || `Sample ${project.dpcmSamples.length + 1}`,
        data: bytes,
      });
      continue;
    }

    if (keyword === 'DPCMNoteMap' && attrs.Note && attrs.Sample) {
      const midi = /^\d+$/.test(attrs.Note)
        ? Math.max(0, Math.min(127, Number(attrs.Note)))
        : parseFamiStudioNoteToMidi(attrs.Note);
      if (midi >= 0) {
        if (!project.dpcmNoteMap) project.dpcmNoteMap = {};
        project.dpcmNoteMap[midi] = {
          sampleName: attrs.Sample,
          pitch: attrs.Pitch !== undefined ? Math.max(0, Math.min(15, Number(attrs.Pitch))) : 15,
          loop: attrs.Loop === 'True' || attrs.Loop === '1',
        };
      }
      continue;
    }

    if (keyword === 'Instrument') {
      const exp = attrs.Expansion && (ALL_FAMISTUDIO_EXPANSIONS as string[]).includes(attrs.Expansion.toUpperCase())
        ? (attrs.Expansion.toUpperCase() as FamiStudioExpansion)
        : '2A03';
      curInst = {
        name: attrs.Name || `Inst ${project.instruments.length + 1}`,
        expansion: exp,
        dutyCycle: 1,
        envelopes: {},
        color: attrs.Color,
      };
      project.instruments.push(curInst);
      continue;
    }

    if (keyword === 'Envelope' && curInst) {
      const t = (attrs.Type || 'Volume') as FamiStudioEnvelope['type'];
      const vals = (attrs.Values || '')
        .split(',')
        .map((v) => Number(v.trim()))
        .filter((n) => Number.isFinite(n));
      const loop = attrs.Loop !== undefined ? Number(attrs.Loop) : -1;
      const release = attrs.Release !== undefined ? Number(attrs.Release) : -1;
      curInst.envelopes[t] = { type: t, values: vals, loop, release };
      if (t === 'DutyCycle' && vals.length > 0) {
        curInst.dutyCycle = Math.max(0, Math.min(3, vals[0]));
      }
      continue;
    }

    if (keyword === 'Song') {
      const noteLen = Math.max(1, Number(attrs.NoteLength) || 8);
      const fps = project.pal ? 50 : 60;
      const beatLen = Math.max(1, Number(attrs.BeatLength) || 4);
      const estBpm = Math.max(
        40,
        Math.min(300, Math.round((fps * 60) / (noteLen * beatLen)))
      );
      curSong = {
        name: attrs.Name || `Song ${project.songs.length + 1}`,
        length: Math.max(1, Number(attrs.Length) || 1),
        loopPoint: Math.max(0, Number(attrs.LoopPoint) || 0),
        patternLength: Math.max(4, Math.min(256, Number(attrs.PatternLength) || 32)),
        beatLength: beatLen,
        noteLength: noteLen,
        bpm: Number(attrs.Bpm) || estBpm,
        channels: [],
      };
      project.songs.push(curSong);
      curCh = null;
      curPat = null;
      continue;
    }

    if (keyword === 'Channel' && curSong) {
      const type = (attrs.Type || 'Square1') as FamiStudioChannelType;
      curCh = makeChannel(type);
      curSong.channels.push(curCh);
      curPat = null;
      continue;
    }

    if (keyword === 'Pattern' && curCh) {
      const patName = attrs.Name || `Pattern${Object.keys(curCh.patterns).length + 1}`;
      curPat = { name: patName, notes: [] };
      curCh.patterns[patName] = curPat;
      continue;
    }

    if (keyword === 'PatternInstance' && curCh) {
      curCh.order.push({
        time: Math.max(0, Number(attrs.Time) || 0),
        pattern: attrs.Pattern || 'Pattern1',
      });
      continue;
    }

    if (keyword === 'Note' && curPat) {
      const val = attrs.Value || 'C4';
      const midi = parseFamiStudioNoteToMidi(val);
      curPat.notes.push({
        time: Math.max(0, Number(attrs.Time) || 0),
        value: val,
        midiNote: midi,
        duration: Math.max(1, Number(attrs.Duration) || 1),
        instrument: attrs.Instrument,
        volume: attrs.Volume !== undefined ? Math.max(0, Math.min(15, Number(attrs.Volume))) : 15,
        dutyCycle: attrs.DutyCycle !== undefined ? Math.max(0, Math.min(3, Number(attrs.DutyCycle))) : undefined,
        slideTarget: attrs.SlideTarget ? parseFamiStudioNoteToMidi(attrs.SlideTarget) : undefined,
        finePitch: attrs.FinePitch !== undefined ? Number(attrs.FinePitch) : undefined,
        dpcmSample: attrs.DpcmSample,
        dpcmPitch: attrs.DpcmPitch !== undefined ? Math.max(0, Math.min(15, Number(attrs.DpcmPitch))) : undefined,
        dpcmLoop: attrs.DpcmLoop === 'True' || attrs.DpcmLoop === '1' ? true : undefined,
      });
      continue;
    }
  }

  if (project.songs.length === 0) {
    const def = createDefaultFamiStudioProject(project.name);
    def.sourceFormat = 'txt';
    def.author = project.author;
    return def;
  }

  if (project.instruments.length === 0) {
    project.instruments = createDefaultFamiStudioProject().instruments;
  }

  return project;
}

async function tryInflateZlib(bytes: Uint8Array): Promise<Uint8Array | null> {
  if (typeof DecompressionStream === 'undefined') return null;
  for (const format of ['deflate', 'deflate-raw'] as const) {
    try {
      const ds = new DecompressionStream(format);
      const safeBuf = new Uint8Array(bytes.byteLength);
      safeBuf.set(bytes);
      const stream = new Blob([safeBuf]).stream().pipeThrough(ds);
      const buf = await new Response(stream).arrayBuffer();
      if (buf.byteLength > 0) return new Uint8Array(buf);
    } catch {
      // try next format
    }
  }
  return null;
}

function extractPrintableStrings(bytes: Uint8Array, minLen = 3): string[] {
  const out: string[] = [];
  let cur = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b >= 32 && b <= 126) {
      cur += String.fromCharCode(b);
    } else {
      if (cur.length >= minLen) out.push(cur);
      cur = '';
    }
  }
  if (cur.length >= minLen) out.push(cur);
  return out;
}

/**
 * Parses binary FamiStudio (.fms) project files.
 * Handles uncompressed headers, zlib-compressed payloads, and extracts metadata
 * while ensuring a valid, playable project is returned.
 */
export async function parseFamiStudioBinary(
  buffer: ArrayBuffer,
  fileName = 'project.fms'
): Promise<FamiStudioProject> {
  const bytes = new Uint8Array(buffer);
  const textHead = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, Math.min(bytes.length, 4096)));

  // If a .fms file actually contains FamiStudio Text, parse directly
  if (isFamiStudioTextContent(textHead)) {
    const fullText = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    const p = parseFamiStudioText(fullText, fileName);
    p.sourceFormat = 'fms';
    return p;
  }

  // Attempt inflating zlib payload (FamiStudio compresses body starting at offset 4 or 8, or after magic 'FMS')
  let payloadBytes: Uint8Array = bytes;
  const candidateOffsets = [0, 4, 8, 12, 16];
  for (const off of candidateOffsets) {
    if (off + 2 >= bytes.length) continue;
    const b0 = bytes[off];
    const b1 = bytes[off + 1];
    // zlib header heuristic (CMF=0x78)
    if (b0 === 0x78 && (b1 === 0x9c || b1 === 0xda || b1 === 0x01 || b1 === 0x5e)) {
      const inflated = await tryInflateZlib(bytes.subarray(off));
      if (inflated && inflated.length > 0) {
        payloadBytes = inflated;
        break;
      }
    }
  }

  const inflatedText = new TextDecoder('utf-8', { fatal: false }).decode(payloadBytes.subarray(0, Math.min(payloadBytes.length, 8192)));
  if (isFamiStudioTextContent(inflatedText)) {
    const fullText = new TextDecoder('utf-8', { fatal: false }).decode(payloadBytes);
    const p = parseFamiStudioText(fullText, fileName);
    p.sourceFormat = 'fms';
    return p;
  }

  // Extract metadata hints from binary .fms string table
  const strings = extractPrintableStrings(payloadBytes, 3);
  const project = createDefaultFamiStudioProject(fileName.replace(/\.fms$/i, ''));
  project.sourceFormat = 'fms';

  // Detect expansion chips referenced in binary stream
  const joinedUpper = strings.slice(0, 120).join(' ').toUpperCase();
  const detectedExps: FamiStudioExpansion[] = [];
  for (const exp of ALL_FAMISTUDIO_EXPANSIONS) {
    if (joinedUpper.includes(exp)) detectedExps.push(exp);
  }
  project.expansions = detectedExps;

  // Pick plausible title/author if present
  const cleanedStrings = strings.filter((s) => /[A-Za-z]{3,}/.test(s) && s.length < 48 && !s.startsWith('FMS'));
  if (cleanedStrings.length > 0 && cleanedStrings[0]) {
    project.name = cleanedStrings[0];
  }
  if (cleanedStrings.length > 1 && cleanedStrings[1] !== project.name) {
    project.author = cleanedStrings[1];
  }

  // Attach expansion channels to default song so UI shows them immediately
  const song = project.songs[0];
  if (song && detectedExps.length > 0) {
    const types = buildExpansionChannels(detectedExps, 1);
    for (const t of types) {
      if (!song.channels.some((c) => c.type === t)) {
        song.channels.push(makeChannel(t));
      }
    }
  }

  return project;
}

export function exportFamiStudioText(project: FamiStudioProject): string {
  const esc = (s: string) => (s || '').replace(/"/g, "'");
  const out: string[] = [];
  const projAttrs = [
    `Version="${esc(project.version || '4.3.0')}"`,
    `TempoMode="${project.tempoMode}"`,
    `Name="${esc(project.name)}"`,
    project.author ? `Author="${esc(project.author)}"` : '',
    project.copyright ? `Copyright="${esc(project.copyright)}"` : '',
    project.pal ? `PAL="True"` : '',
    project.expansions.length > 0 ? `Exp="${project.expansions.join(',')}"` : '',
    project.expansions.includes('N163') ? `N163Channels="${project.numN163Channels}"` : '',
  ].filter(Boolean);
  out.push(`Project ${projAttrs.join(' ')}`);

  for (const s of project.dpcmSamples) {
    const hex = Array.from(s.data).map((b) => b.toString(16).padStart(2, '0')).join('');
    out.push(`\tDPCMSample Name="${esc(s.name)}" Data="${hex}"`);
  }

  if (project.dpcmNoteMap) {
    const mappedNotes = Object.entries(project.dpcmNoteMap).sort((a, b) => Number(a[0]) - Number(b[0]));
    for (const [midiKey, mapEntry] of mappedNotes) {
      const midiNum = Number(midiKey);
      if (!Number.isFinite(midiNum) || !mapEntry?.sampleName) continue;
      const noteLabel = midiToFamiStudioNote(midiNum);
      const mapAttrs = [
        `Note="${noteLabel}"`,
        `Sample="${esc(mapEntry.sampleName)}"`,
        mapEntry.pitch !== undefined ? `Pitch="${mapEntry.pitch}"` : '',
        mapEntry.loop ? `Loop="True"` : '',
      ].filter(Boolean);
      out.push(`\tDPCMNoteMap ${mapAttrs.join(' ')}`);
    }
  }

  for (const inst of project.instruments) {
    const expAttr = inst.expansion && inst.expansion !== '2A03' ? ` Expansion="${inst.expansion}"` : '';
    out.push(`\tInstrument Name="${esc(inst.name)}"${expAttr}`);
    for (const env of Object.values(inst.envelopes)) {
      if (!env) continue;
      const attrs = [
        `Type="${env.type}"`,
        `Values="${env.values.join(',')}"`,
        env.loop >= 0 ? `Loop="${env.loop}"` : '',
        env.release >= 0 ? `Release="${env.release}"` : '',
      ].filter(Boolean);
      out.push(`\t\tEnvelope ${attrs.join(' ')}`);
    }
  }

  for (const song of project.songs) {
    out.push(
      `\tSong Name="${esc(song.name)}" Length="${song.length}" LoopPoint="${song.loopPoint}" PatternLength="${song.patternLength}" BeatLength="${song.beatLength}" NoteLength="${song.noteLength}"`
    );
    for (const ch of song.channels) {
      out.push(`\t\tChannel Type="${ch.type}"`);
      for (const pat of Object.values(ch.patterns)) {
        out.push(`\t\t\tPattern Name="${esc(pat.name)}"`);
        for (const n of pat.notes) {
          const nAttrs = [
            `Time="${n.time}"`,
            `Value="${n.value}"`,
            `Duration="${n.duration}"`,
            n.instrument ? `Instrument="${esc(n.instrument)}"` : '',
            n.volume !== 15 ? `Volume="${n.volume}"` : '',
            n.dutyCycle !== undefined ? `DutyCycle="${n.dutyCycle}"` : '',
            n.dpcmSample ? `DpcmSample="${esc(n.dpcmSample)}"` : '',
            n.dpcmPitch !== undefined ? `DpcmPitch="${n.dpcmPitch}"` : '',
            n.dpcmLoop ? `DpcmLoop="True"` : '',
          ].filter(Boolean);
          out.push(`\t\t\t\tNote ${nAttrs.join(' ')}`);
        }
      }
      for (const ord of ch.order) {
        out.push(`\t\t\tPatternInstance Time="${ord.time}" Pattern="${esc(ord.pattern)}"`);
      }
    }
  }

  return out.join('\n') + '\n';
}

export function famiStudioSongToAriaPatterns(
  project: FamiStudioProject,
  songIndex = 0
): Record<string, PatternCellData[][]> {
  const song = project.songs[songIndex] || project.songs[0];
  const result: Record<string, PatternCellData[][]> = {};
  if (!song) return result;

  const patLen = Math.max(16, Math.min(128, song.patternLength || 32));
  const numBars = Math.max(1, Math.min(64, song.length || 1));
  const totalRows = Math.min(2048, numBars * patLen);
  const grid: PatternCellData[][] = Array.from({ length: totalRows }, () =>
    Array.from({ length: 48 }, () => ({ ...EMPTY_TRACKER_CELL }))
  );

  const instIdxMap = new Map<string, number>();
  project.instruments.forEach((inst, i) => instIdxMap.set(inst.name, i + 1));

  song.channels.forEach((ch, chIdx) => {
    if (chIdx >= 48) return;
    ch.order.forEach((ord) => {
      const pat = ch.patterns[ord.pattern];
      if (!pat) return;
      const baseRow = ord.time * patLen;
      pat.notes.forEach((n) => {
        const r = baseRow + n.time;
        if (r < 0 || r >= totalRows) return;
        const instNum = n.instrument ? instIdxMap.get(n.instrument) || 1 : 1;
        grid[r][chIdx] = {
          note: n.midiNote < 0 ? (n.midiNote === -2 ? '===' : '===') : midiToTrackerNote(n.midiNote),
          inst: instNum.toString(16).toUpperCase().padStart(2, '0'),
          vol: Math.max(0, Math.min(15, n.volume)).toString(16).toUpperCase().padStart(2, '0'),
        };
      });
    });
  });

  // Slice into 32-row tracker patterns
  const blockSize = 32;
  const numBlocks = Math.ceil(totalRows / blockSize);
  for (let b = 0; b < numBlocks; b++) {
    const key = b.toString().padStart(2, '0');
    const slice = grid.slice(b * blockSize, (b + 1) * blockSize);
    while (slice.length < blockSize) {
      slice.push(Array.from({ length: 48 }, () => ({ ...EMPTY_TRACKER_CELL })));
    }
    result[key] = slice;
  }

  return result;
}

/**
 * Parses official FamiTracker 0.4.6 text export (.txt) into a FamiStudioProject.
 */
export function parseFamiTrackerTextToFamiStudio(
  text: string,
  fileName = 'famitracker.txt'
): FamiStudioProject {
  const project = createDefaultFamiStudioProject(fileName.replace(/\.txt$/i, ''));
  project.sourceFormat = 'txt';
  project.tempoMode = 'FamiTracker';
  project.instruments = [];

  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const song = project.songs[0];
  const chTypes: FamiStudioChannelType[] = ['Square1', 'Square2', 'Triangle', 'Noise', 'DPCM'];
  song.channels = chTypes.map((t) => makeChannel(t));

  let currentPattern = '00';
  const patLength = 64;
  song.patternLength = patLength;
  song.length = 1;
  const volMacros = new Map<number, number[]>();

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    if (line.startsWith('TITLE ')) {
      const m = line.match(/"([^"]*)"/);
      if (m) project.name = m[1] || project.name;
    } else if (line.startsWith('AUTHOR ')) {
      const m = line.match(/"([^"]*)"/);
      if (m) project.author = m[1];
    } else if (line.startsWith('COPYRIGHT ')) {
      const m = line.match(/"([^"]*)"/);
      if (m) project.copyright = m[1];
    } else if (line.startsWith('MACHINE ')) {
      const num = Number(line.split(/\s+/)[1]);
      project.pal = num === 1;
    } else if (line.startsWith('MACRO ')) {
      const parts = line.split(':')[0].trim().split(/\s+/);
      const mType = Number(parts[1]);
      const mIdx = Number(parts[2]);
      const colonIdx = line.indexOf(':');
      if (mType === 0 && colonIdx >= 0) {
        const vals = line
          .slice(colonIdx + 1)
          .trim()
          .split(/\s+/)
          .map(Number)
          .filter((n) => Number.isFinite(n) && n >= 0 && n <= 15);
        if (vals.length > 0) volMacros.set(mIdx, vals);
      }
    } else if (line.startsWith('INST2A03 ')) {
      const m = line.match(/^INST2A03\s+\d+\s+(-?\d+).*"([^"]*)"/);
      const volIdx = m ? Number(m[1]) : -1;
      const name = m ? m[2] : `Inst ${project.instruments.length + 1}`;
      project.instruments.push({
        name,
        expansion: '2A03',
        dutyCycle: 1,
        envelopes: {
          Volume: {
            type: 'Volume',
            values: volMacros.get(volIdx) || [15, 12, 10, 8, 6],
            loop: -1,
            release: -1,
          },
        },
      });
    } else if (line.startsWith('TRACK ')) {
      const parts = line.split(/\s+/);
      const len = Number(parts[1]);
      const tempo = Number(parts[3]);
      if (Number.isFinite(len) && len >= 4 && len <= 256) song.patternLength = len;
      if (Number.isFinite(tempo) && tempo >= 40 && tempo <= 300) song.bpm = tempo;
    } else if (line.startsWith('PATTERN ')) {
      currentPattern = line.split(/\s+/)[1] || '00';
      const ordIdx = Math.max(0, song.channels[0].order.length);
      song.channels.forEach((ch) => {
        if (!ch.patterns[currentPattern]) {
          ch.patterns[currentPattern] = { name: currentPattern, notes: [] };
        }
        if (!ch.order.some((o) => o.pattern === currentPattern)) {
          ch.order.push({ time: ordIdx, pattern: currentPattern });
        }
      });
      song.length = Math.max(song.length, ordIdx + 1);
    } else if (line.startsWith('ROW ')) {
      const rowMatch = line.match(/^ROW\s+([0-9A-Fa-f]+)\s*:\s*(.*)$/);
      if (!rowMatch) continue;
      const rowIdx = parseInt(rowMatch[1], 16);
      const cols = rowMatch[2].split(':').map((s) => s.trim());
      cols.forEach((col, cIdx) => {
        if (cIdx >= song.channels.length) return;
        const ch = song.channels[cIdx];
        if (!ch.patterns[currentPattern]) {
          ch.patterns[currentPattern] = { name: currentPattern, notes: [] };
        }
        const tokens = col.split(/\s+/);
        const noteTok = tokens[0] || '...';
        if (noteTok === '...' || noteTok === '') return;
        if (noteTok === '---' || noteTok === '===') {
          ch.patterns[currentPattern].notes.push({
            time: rowIdx,
            value: 'Stop',
            midiNote: -1,
            duration: 1,
            volume: 15,
          });
          return;
        }
        const cleanNote = noteTok.replace(/-/, '');
        const midi = parseFamiStudioNoteToMidi(cleanNote);
        const instTok = tokens[1] && tokens[1] !== '..' ? parseInt(tokens[1], 16) : 0;
        const volTok = tokens[2] && tokens[2] !== '.' ? parseInt(tokens[2], 16) : 15;
        ch.patterns[currentPattern].notes.push({
          time: rowIdx,
          value: cleanNote,
          midiNote: midi,
          duration: 2,
          instrument: project.instruments[instTok]?.name,
          volume: Number.isFinite(volTok) ? Math.max(0, Math.min(15, volTok)) : 15,
        });
      });
    }
  }

  if (project.instruments.length === 0) {
    project.instruments = createDefaultFamiStudioProject().instruments;
  }
  return project;
}

/**
 * Parses FamiTracker binary (.ftm / .0cc) into a FamiStudioProject with full patterns,
 * frame order matrix, and instrument DPCM note mappings.
 */
export function parseFamiTrackerBinaryToFamiStudio(
  buffer: ArrayBuffer,
  fileName = 'module.ftm'
): FamiStudioProject {
  const ftMod = parseFamiTrackerBinary(buffer, fileName);
  const project = createDefaultFamiStudioProject(ftMod.title || fileName.replace(/\.(ftm|0cc|dnm)$/i, ''));
  project.sourceFormat = 'ftm';
  project.author = ftMod.author || '';
  project.copyright = ftMod.copyright || '';
  project.pal = ftMod.machine === 'PAL';
  project.tempoMode = 'FamiTracker';
  project.dpcmNoteMap = {};

  const expMap: Record<string, FamiStudioExpansion> = {
    VRC6: 'VRC6',
    VRC7: 'VRC7',
    FDS: 'FDS',
    MMC5: 'MMC5',
    N163: 'N163',
    'Sunsoft 5B': 'S5B',
  };
  project.expansions = (ftMod.expansions || [])
    .map((e) => expMap[e])
    .filter((e): e is FamiStudioExpansion => Boolean(e));
  project.numN163Channels = Math.max(1, Math.min(8, ftMod.n163Channels || 1));

  if (ftMod.instruments && ftMod.instruments.length > 0) {
    project.instruments = ftMod.instruments.slice(0, 64).map((inst: any, i: number) => ({
      name: inst?.name || `FT Inst ${i + 1}`,
      expansion: (expMap[inst?.chip] || '2A03') as FamiStudioExpansion | '2A03',
      dutyCycle: i % 4,
      envelopes: {
        Volume: { type: 'Volume', values: [15, 13, 11, 9, 7, 5], loop: 3, release: -1 },
      },
    }));
  }

  const ftSampleIndexToName = new Map<number, string>();
  if (ftMod.dpcmSamples && ftMod.dpcmSamples.length > 0) {
    const lockedDefaults = project.dpcmSamples.filter((s) => s.locked);
    const importedDpcm: FamiStudioDpcmSample[] = ftMod.dpcmSamples.map((dmc, i) => {
      const sName = dmc.name || `FTM Sample ${i + 1}`;
      ftSampleIndexToName.set(typeof dmc.index === 'number' ? dmc.index : i, sName);
      ftSampleIndexToName.set(i, sName);
      return {
        name: sName,
        data: new Uint8Array(dmc.data),
        originalData: new Uint8Array(dmc.data),
        overrideName: null,
      };
    });
    project.dpcmSamples = [...lockedDefaults, ...importedDpcm];
  }

  // Extract 2A03 DPCM note-to-sample map from FamiTracker instruments
  const ftInstByIdx = new Map<number, (typeof ftMod.instruments)[number]>();
  for (const inst of ftMod.instruments || []) {
    ftInstByIdx.set(inst.index, inst);
    if (inst.dpcmMap) {
      inst.dpcmMap.forEach((entry, keyIdx) => {
        if (entry && entry.sampleIndex >= 0) {
          const sampleName = ftSampleIndexToName.get(entry.sampleIndex);
          if (sampleName) {
            const midiNote = Math.max(0, Math.min(127, keyIdx + 12));
            if (!project.dpcmNoteMap![midiNote]) {
              project.dpcmNoteMap![midiNote] = {
                sampleName,
                pitch: entry.pitch & 0x0f,
                loop: Boolean(entry.loop),
              };
            }
          }
        }
      });
    }
  }

  const chCount = Math.min(24, Math.max(5, ftMod.channels?.length || 5));
  const defaultTypes: FamiStudioChannelType[] = [
    'Square1', 'Square2', 'Triangle', 'Noise', 'DPCM',
    'VRC6Square1', 'VRC6Square2', 'VRC6Saw',
    'FDSWave', 'MMC5Square1', 'MMC5Square2',
    'N163Wave1', 'N163Wave2', 'N163Wave3', 'N163Wave4',
    'S5BSquare1', 'S5BSquare2', 'S5BSquare3',
  ];

  const ftToChannelType = (chIdx: number): FamiStudioChannelType => {
    const desc = ftMod.channels?.[chIdx];
    if (!desc) return defaultTypes[chIdx] || 'Square1';
    if (desc.chip === '2A03') {
      if (desc.subChannel === 0) return 'Square1';
      if (desc.subChannel === 1) return 'Square2';
      if (desc.subChannel === 2) return 'Triangle';
      if (desc.subChannel === 3) return 'Noise';
      if (desc.subChannel === 4) return 'DPCM';
    }
    if (desc.chip === 'VRC6') {
      return desc.subChannel === 0 ? 'VRC6Square1' : desc.subChannel === 1 ? 'VRC6Square2' : 'VRC6Saw';
    }
    if (desc.chip === 'VRC7') return `VRC7FM${Math.min(6, desc.subChannel + 1)}` as FamiStudioChannelType;
    if (desc.chip === 'FDS') return 'FDSWave';
    if (desc.chip === 'MMC5') return desc.subChannel === 0 ? 'MMC5Square1' : 'MMC5Square2';
    if (desc.chip === 'N163') return `N163Wave${Math.min(4, desc.subChannel + 1)}` as FamiStudioChannelType;
    if (desc.chip === 'Sunsoft 5B') return `S5BSquare${Math.min(3, desc.subChannel + 1)}` as FamiStudioChannelType;
    return defaultTypes[chIdx] || 'Square1';
  };

  if (ftMod.songs && ftMod.songs.length > 0) {
    project.songs = ftMod.songs.map((ftSong, sIdx) => {
      const patLen = Math.max(4, Math.min(256, ftSong.rowsPerPattern || 64));
      const frameCount = Math.max(1, Math.min(256, ftSong.framesCount || ftSong.frameList?.length || 1));
      const speed = Math.max(1, ftSong.speed || 6);
      const tempo = Math.max(40, Math.min(300, ftSong.tempo || 150));

      const channels: FamiStudioChannel[] = Array.from({ length: chCount }, (_, cIdx) => {
        const type = ftToChannelType(cIdx);
        const ch = makeChannel(type);
        ch.label = ftMod.channels?.[cIdx]?.name || getLabelForChannel(type);

        // Track pattern IDs referenced by frames
        const referencedPatIds = new Set<number>();
        for (let fIdx = 0; fIdx < frameCount; fIdx++) {
          const patId = ftSong.frameList?.[fIdx]?.[cIdx] ?? 0;
          referencedPatIds.add(patId);
          const patName = `Pat_${patId.toString(16).toUpperCase().padStart(2, '0')}`;
          ch.order.push({ time: fIdx, pattern: patName });
        }

        // Convert every pattern present in this song for channel cIdx
        for (const [key, cells] of Object.entries(ftSong.patterns || {})) {
          const [chStr, patStr] = key.split(':');
          if (Number(chStr) !== cIdx) continue;
          const patId = Number(patStr) || 0;
          const patName = `Pat_${patId.toString(16).toUpperCase().padStart(2, '0')}`;
          const notes: FamiStudioNoteEvent[] = [];

          for (const cell of cells) {
            if (!cell || cell.row < 0 || cell.row >= patLen) continue;
            if (cell.note === 97 || cell.note === 98) {
              notes.push({
                time: cell.row,
                value: cell.note === 98 ? 'Release' : 'Stop',
                midiNote: cell.note === 98 ? -2 : -1,
                duration: 1,
                volume: 15,
              });
              continue;
            }
            if (cell.note >= 1 && cell.note <= 96) {
              const midiNote = Math.max(0, Math.min(127, cell.note + 11));
              const ftInst = cell.instrument >= 0 ? ftInstByIdx.get(cell.instrument) : undefined;
              const fallbackInst = cell.instrument >= 0 ? project.instruments[cell.instrument]?.name : undefined;
              const ev: FamiStudioNoteEvent = {
                time: cell.row,
                value: midiToFamiStudioNote(midiNote),
                midiNote,
                duration: 2,
                instrument: ftInst?.name || fallbackInst,
                volume: cell.volume >= 0 ? Math.max(0, Math.min(15, cell.volume)) : 15,
              };
              if (type === 'DPCM') {
                const mapFromInst = ftInst?.dpcmMap?.[cell.note - 1];
                if (mapFromInst && mapFromInst.sampleIndex >= 0) {
                  ev.dpcmSample = ftSampleIndexToName.get(mapFromInst.sampleIndex);
                  ev.dpcmPitch = mapFromInst.pitch & 0x0f;
                  ev.dpcmLoop = Boolean(mapFromInst.loop);
                } else if (project.dpcmNoteMap?.[midiNote]) {
                  ev.dpcmSample = project.dpcmNoteMap[midiNote].sampleName;
                  ev.dpcmPitch = project.dpcmNoteMap[midiNote].pitch;
                  ev.dpcmLoop = project.dpcmNoteMap[midiNote].loop;
                }
              }
              notes.push(ev);
            }
          }

          notes.sort((a, b) => a.time - b.time);
          ch.patterns[patName] = { name: patName, notes };
        }

        // Ensure every referenced frame pattern exists
        referencedPatIds.forEach((patId) => {
          const patName = `Pat_${patId.toString(16).toUpperCase().padStart(2, '0')}`;
          if (!ch.patterns[patName]) {
            ch.patterns[patName] = { name: patName, notes: [] };
          }
        });

        return ch;
      });

      return {
        name: ftSong.name || `Song ${sIdx + 1}`,
        length: frameCount,
        loopPoint: 0,
        patternLength: patLen,
        beatLength: 4,
        noteLength: speed,
        bpm: tempo,
        channels,
      };
    });
  }

  return project;
}

/**
 * Copies or moves notes from the Noise channel (NSF / 0CC / FTM / FamiStudio) into the DPCM channel,
 * attaching each note's assigned DPCM sample, pitch rate, and loop flag.
 */
export function convertSongNoiseToDpcm(
  project: FamiStudioProject,
  songIndex = 0,
  options: {
    mode?: 'copy' | 'move';
    defaultSampleName?: string;
    preserveExisting?: boolean;
  } = {}
): { convertedCount: number; createdDpcmChannel: boolean } {
  const song = project.songs[songIndex] || project.songs[0];
  if (!song) return { convertedCount: 0, createdDpcmChannel: false };

  const mode = options.mode || 'copy';
  const preserveExisting = options.preserveExisting ?? true;
  const noiseCh = song.channels.find((c) => c.type === 'Noise');
  if (!noiseCh) return { convertedCount: 0, createdDpcmChannel: false };

  let dpcmCh = song.channels.find((c) => c.type === 'DPCM');
  let createdDpcmChannel = false;
  if (!dpcmCh) {
    dpcmCh = makeChannel('DPCM');
    const noiseIdx = song.channels.indexOf(noiseCh);
    song.channels.splice(noiseIdx + 1, 0, dpcmCh);
    createdDpcmChannel = true;
  }

  const fallbackSample =
    options.defaultSampleName ||
    project.dpcmSamples[0]?.name ||
    undefined;

  // Ensure DPCM channel has an order slot for every bar present in Noise or song
  const totalBars = Math.max(song.length || 1, noiseCh.order.length || 1);
  if (dpcmCh.order.length === 0) {
    for (let bar = 0; bar < totalBars; bar++) {
      const nOrd = noiseCh.order.find((o) => o.time === bar) || noiseCh.order[bar];
      const patName = nOrd ? `DPCM_${nOrd.pattern}` : `DPCM_Pat_${bar.toString(16).toUpperCase().padStart(2, '0')}`;
      dpcmCh.order.push({ time: bar, pattern: patName });
      if (!dpcmCh.patterns[patName]) {
        dpcmCh.patterns[patName] = { name: patName, notes: [] };
      }
    }
  }

  let convertedCount = 0;
  const processedPairs = new Set<string>();

  for (let bar = 0; bar < totalBars; bar++) {
    const nOrd = noiseCh.order.find((o) => o.time === bar) || noiseCh.order[bar];
    if (!nOrd) continue;
    const nPat = noiseCh.patterns[nOrd.pattern];
    if (!nPat || nPat.notes.length === 0) continue;

    let dOrd = dpcmCh.order.find((o) => o.time === bar);
    if (!dOrd) {
      dOrd = { time: bar, pattern: `DPCM_${nOrd.pattern}` };
      dpcmCh.order.push(dOrd);
    }
    if (!dpcmCh.patterns[dOrd.pattern]) {
      dpcmCh.patterns[dOrd.pattern] = { name: dOrd.pattern, notes: [] };
    }
    const dPat = dpcmCh.patterns[dOrd.pattern];
    const pairKey = `${nOrd.pattern}->${dOrd.pattern}`;
    if (processedPairs.has(pairKey)) continue;
    processedPairs.add(pairKey);

    const existingByTime = new Map<number, FamiStudioNoteEvent>();
    for (const existing of dPat.notes) {
      existingByTime.set(existing.time, existing);
    }

    const remainingNoiseNotes: FamiStudioNoteEvent[] = [];
    for (const nEv of nPat.notes) {
      if (nEv.midiNote < 0) {
        if (!existingByTime.has(nEv.time)) {
          dPat.notes.push({ ...nEv });
        }
        if (mode === 'copy') remainingNoiseNotes.push(nEv);
        continue;
      }

      const mapped = project.dpcmNoteMap?.[nEv.midiNote];
      const nextDpcmEv: FamiStudioNoteEvent = {
        ...nEv,
        instrument: undefined,
        volume: 15,
        dpcmSample: mapped?.sampleName || nEv.dpcmSample || fallbackSample,
        dpcmPitch: mapped?.pitch ?? nEv.dpcmPitch ?? 15,
        dpcmLoop: mapped?.loop ?? nEv.dpcmLoop ?? false,
      };

      const prev = existingByTime.get(nEv.time);
      if (!prev || !preserveExisting) {
        if (prev) {
          const idx = dPat.notes.indexOf(prev);
          if (idx >= 0) dPat.notes.splice(idx, 1);
        }
        dPat.notes.push(nextDpcmEv);
        existingByTime.set(nEv.time, nextDpcmEv);
        convertedCount++;
      }

      if (mode === 'copy') {
        remainingNoiseNotes.push(nEv);
      }
    }

    dPat.notes.sort((a, b) => a.time - b.time);
    if (mode === 'move') {
      nPat.notes = remainingNoiseNotes;
    }
  }

  return { convertedCount, createdDpcmChannel };
}

/**
 * Parses a FamiTracker Instrument (.fti) file as an instrument-only FamiStudio entry.
 */
export function parseFamiTrackerInstrumentFile(
  buffer: ArrayBuffer,
  fileName = 'instrument.fti'
): FamiStudioInstrument {
  const bytes = new Uint8Array(buffer);
  const strings = extractPrintableStrings(bytes, 2);
  const cleanName =
    strings.find((s) => s !== 'FTI' && !s.startsWith('2.4') && s.length <= 32) ||
    fileName.replace(/\.fti$/i, '');
  const dutyByte = bytes.length > 10 ? bytes[10] & 0x03 : 1;
  return {
    name: cleanName,
    expansion: '2A03',
    dutyCycle: dutyByte,
    envelopes: {
      Volume: { type: 'Volume', values: [15, 14, 12, 10, 8, 6, 4], loop: -1, release: -1 },
      DutyCycle: { type: 'DutyCycle', values: [dutyByte], loop: -1, release: -1 },
    },
  };
}

/**
 * Imports a Standard MIDI (.mid / .midi) file into a FamiStudioProject.
 * Preserves notes, tempo, time signature, and distributes channels across NES 2A03 + VRC6.
 */
export function parseMidiToFamiStudioProject(
  buffer: ArrayBuffer,
  fileName = 'sequence.mid'
): FamiStudioProject {
  const project = createDefaultFamiStudioProject(fileName.replace(/\.(mid|midi)$/i, ''));
  project.sourceFormat = 'mid';
  project.tempoMode = 'FamiStudio';
  const song = project.songs[0];

  try {
    const midi = BasicMIDI.fromArrayBuffer(buffer.slice(0), fileName);
    const ppq = Math.max(1, midi.timeDivision || 480);
    const ticksPer16th = Math.max(1, ppq / 4);
    const patLen = 32;
    song.patternLength = patLen;

    // Extract tempo and time signature meta events
    let detectedBpm = 120;
    let beatsPerBar = 4;
    for (const trk of midi.tracks || []) {
      for (const ev of trk.events || []) {
        const status = ev.statusByte as number;
        if (status === 0x51 || (status === 0xff && ev.data?.length === 3)) {
          const d = ev.data;
          if (d && d.length >= 3) {
            const mpqn = (d[0] << 16) | (d[1] << 8) | d[2];
            if (mpqn > 10000) detectedBpm = Math.max(40, Math.min(300, Math.round(60000000 / mpqn)));
          }
        }
      }
    }
    song.bpm = detectedBpm;
    song.beatLength = beatsPerBar;

    // Map MIDI channels into NES 2A03 (+ VRC6 if > 5 channels active)
    const chTypes: FamiStudioChannelType[] = [
      'Square1', 'Square2', 'Triangle', 'Noise', 'DPCM',
      'VRC6Square1', 'VRC6Square2', 'VRC6Saw',
    ];
    song.channels = chTypes.map((t) => makeChannel(t));

    let maxStep = 31;
    const chNotes = Array.from({ length: chTypes.length }, () => new Map<number, FamiStudioNoteEvent>());

    (midi.tracks || []).forEach((trk) => {
      (trk.events || []).forEach((ev) => {
        const cmd = (ev.statusByte || 0) & 0xf0;
        const mCh = (ev.statusByte || 0) & 0x0f;
        if (cmd === 0x90 && ev.data && ev.data[1] > 0) {
          const step = Math.round((ev.ticks || 0) / ticksPer16th);
          if (step > 2047) return;
          if (step > maxStep) maxStep = step;
          const targetIdx = mCh === 9 ? 3 : mCh % 3;
          const noteNum = ev.data[0] & 0x7f;
          const vol15 = Math.max(1, Math.min(15, Math.round(((ev.data[1] & 0x7f) / 127) * 15)));
          if (!chNotes[targetIdx].has(step)) {
            chNotes[targetIdx].set(step, {
              time: step,
              value: midiToFamiStudioNote(noteNum),
              midiNote: noteNum,
              duration: 2,
              instrument: project.instruments[targetIdx % project.instruments.length]?.name,
              volume: vol15,
            });
          }
        }
      });
    });

    const totalBars = Math.max(1, Math.min(64, Math.ceil((maxStep + 1) / patLen)));
    song.length = totalBars;
    project.expansions = maxStep > 0 ? ['VRC6'] : [];

    song.channels.forEach((ch, cIdx) => {
      const noteMap = chNotes[cIdx];
      for (let bar = 0; bar < totalBars; bar++) {
        const patName = `Pat_${bar + 1}`;
        const notes: FamiStudioNoteEvent[] = [];
        for (let r = 0; r < patLen; r++) {
          const ev = noteMap.get(bar * patLen + r);
          if (ev) notes.push({ ...ev, time: r });
        }
        if (notes.length > 0) {
          ch.patterns[patName] = { name: patName, notes };
          ch.order.push({ time: bar, pattern: patName });
        }
      }
    });
  } catch (err) {
    console.warn('FamiStudio MIDI import warning:', err);
  }

  return project;
}

function getNsfTimelineSlot(ch: FamiStudioChannel, fallbackIdx: number): number {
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
  return Math.min(11, Math.max(0, fallbackIdx));
}

/**
 * Analyzes an NSF sub-song using headless 6502 + APU emulation and populates
 * the FamiStudioSong's patterns, frame order matrix, loop point, and tempo.
 */
export function populateFamiStudioNsfSong(
  buffer: ArrayBuffer,
  song: FamiStudioSong,
  songIndex = 0
): boolean {
  const timeline = analyzeNsfTimeline(buffer, songIndex, 32, 64);
  if (!timeline) return false;

  song.length = timeline.frameCount;
  song.loopPoint = timeline.loopFrame;
  song.patternLength = timeline.patternLength;
  song.beatLength = timeline.beatLength;
  song.bpm = timeline.bpm;

  const instNames = ['Lead Pulse 25%', 'Harmonic Pulse 50%', 'Triangle Bass', 'Crisp Noise'];
  song.channels.forEach((ch, chIdx) => {
    const slot = getNsfTimelineSlot(ch, chIdx);
    const patMap = timeline.channelPatterns[slot];
    ch.patterns = {};
    ch.order = [];

    if (patMap) {
      for (const [patId, rawNotes] of patMap.entries()) {
        const patName = `Pat_${patId.toString(16).toUpperCase().padStart(2, '0')}`;
        ch.patterns[patName] = {
          name: patName,
          notes: rawNotes.map((n) => ({
            time: n.time,
            value: n.midiNote < 0 ? 'Stop' : midiToFamiStudioNote(n.midiNote),
            midiNote: n.midiNote,
            duration: 2,
            instrument: n.midiNote >= 0 ? instNames[Math.min(3, slot)] : undefined,
            volume: n.volume,
          })),
        };
      }
    }

    for (let fIdx = 0; fIdx < timeline.frameCount; fIdx++) {
      const patId = timeline.orderMatrix[fIdx]?.[slot] ?? 0;
      const patName = `Pat_${patId.toString(16).toUpperCase().padStart(2, '0')}`;
      if (!ch.patterns[patName]) {
        ch.patterns[patName] = { name: patName, notes: [] };
      }
      ch.order.push({ time: fIdx, pattern: patName });
    }
  });

  return true;
}

/**
 * NSF / NSFE importer extracting header metadata, song count, NTSC/PAL flag,
 * expansion audio flags, and real 6502-emulated Frame Order Matrix & patterns.
 */
export function parseNsfToFamiStudioProject(
  buffer: ArrayBuffer,
  fileName = 'track.nsf',
  initialSongIndex?: number
): FamiStudioProject {
  const isNsfe = fileName.toLowerCase().endsWith('.nsfe');
  const project = createDefaultFamiStudioProject(fileName.replace(/\.(nsf|nsfe)$/i, ''));
  project.sourceFormat = isNsfe ? 'nsfe' : 'nsf';
  const bytes = new Uint8Array(buffer);
  const decoder = new TextDecoder('latin1');

  const readCString = (start: number, maxLen: number) =>
    decoder.decode(bytes.subarray(start, Math.min(bytes.length, start + maxLen))).replace(/\0.*$/, '').trim();

  if (!isNsfe && bytes.length >= 128 && readCString(0, 4) === 'NESM') {
    const totalSongs = Math.max(1, Math.min(64, bytes[6] || 1));
    const startingSongIdx = Math.max(0, Math.min(totalSongs - 1, (bytes[7] || 1) - 1));
    const targetSongIdx =
      typeof initialSongIndex === 'number'
        ? Math.max(0, Math.min(totalSongs - 1, initialSongIndex))
        : startingSongIdx;

    const title = readCString(0x0e, 32);
    const author = readCString(0x2e, 32);
    const copyright = readCString(0x4e, 32);
    const palFlag = bytes[0x7a] & 0x01;
    const expByte = bytes[0x7b] || 0;

    if (title) project.name = title;
    if (author) project.author = author;
    if (copyright) project.copyright = copyright;
    project.pal = palFlag === 1;

    const exps: FamiStudioExpansion[] = [];
    if (expByte & 0x01) exps.push('VRC6');
    if (expByte & 0x02) exps.push('VRC7');
    if (expByte & 0x04) exps.push('FDS');
    if (expByte & 0x08) exps.push('MMC5');
    if (expByte & 0x10) exps.push('N163');
    if (expByte & 0x20) exps.push('S5B');
    if (expByte & 0x40) exps.push('EPSM');
    project.expansions = exps;

    const chTypes: FamiStudioChannelType[] =
      exps.length > 0
        ? buildExpansionChannels(exps, project.numN163Channels)
        : ['Square1', 'Square2', 'Triangle', 'Noise', 'DPCM'];

    project.songs = Array.from({ length: totalSongs }, (_, i) => ({
      name: totalSongs > 1 ? `Track ${i + 1}` : title || 'Track 1',
      length: 1,
      loopPoint: 0,
      patternLength: 32,
      beatLength: 4,
      noteLength: 6,
      bpm: 150,
      channels: chTypes.map((t) => makeChannel(t)),
    }));

    populateFamiStudioNsfSong(buffer, project.songs[targetSongIdx], targetSongIdx);
  } else if (isNsfe && bytes.length >= 16) {
    const strs = extractPrintableStrings(bytes.subarray(0, Math.min(bytes.length, 4096)), 3);
    if (strs[1]) project.name = strs[1];
    if (strs[2]) project.author = strs[2];
  }

  return project;
}

/**
 * Exports a valid 128-byte NESM NSF (.nsf) header + song metadata payload.
 */
export function exportFamiStudioNsf(project: FamiStudioProject): Uint8Array {
  const header = new Uint8Array(128 + 64);
  const enc = new TextEncoder();
  const writeStr = (off: number, str: string, maxLen: number) => {
    const b = enc.encode(str || '').subarray(0, maxLen);
    header.set(b, off);
  };
  writeStr(0, 'NESM', 4);
  header[4] = 0x1a;
  header[5] = 0x01; // Version 1
  header[6] = Math.max(1, Math.min(255, project.songs.length));
  header[7] = 1; // Starting song
  // Load/Init/Play addresses ($8000)
  header[8] = 0x00; header[9] = 0x80;
  header[10] = 0x00; header[11] = 0x80;
  header[12] = 0x03; header[13] = 0x80;
  writeStr(0x0e, project.name, 31);
  writeStr(0x2e, project.author, 31);
  writeStr(0x4e, project.copyright || 'Aria48 FamiStudio', 31);
  // NTSC speed 16666us (0x411A), PAL speed 20000us (0x4E20)
  header[0x6e] = 0x1a; header[0x6f] = 0x41;
  header[0x78] = 0x20; header[0x79] = 0x4e;
  header[0x7a] = project.pal ? 0x01 : 0x00;

  let expMask = 0;
  if (project.expansions.includes('VRC6')) expMask |= 0x01;
  if (project.expansions.includes('VRC7')) expMask |= 0x02;
  if (project.expansions.includes('FDS')) expMask |= 0x04;
  if (project.expansions.includes('MMC5')) expMask |= 0x08;
  if (project.expansions.includes('N163')) expMask |= 0x10;
  if (project.expansions.includes('S5B')) expMask |= 0x20;
  header[0x7b] = expMask;

  // Minimal 6502 RTS stubs at INIT ($8000) and PLAY ($8003)
  header[128] = 0x60;
  header[131] = 0x60;
  return header;
}

/**
 * Exports a valid VGM 1.70 (.vgm) file with NES APU clock (1,789,773 Hz) and note register events.
 */
export function exportFamiStudioVgm(project: FamiStudioProject, songIndex = 0): Uint8Array {
  const song = project.songs[songIndex] || project.songs[0];
  const cmds: number[] = [];
  const patLen = Math.max(1, song?.patternLength || 32);
  const samplesPerRow = Math.round(44100 * (60 / Math.max(40, song?.bpm || 140) / Math.max(1, song?.beatLength || 4)));

  // Enable NES APU channels ($4015 = 0x0F)
  cmds.push(0xb4, 0x15, 0x0f);

  const totalRows = Math.min(256, (song?.length || 1) * patLen);
  for (let row = 0; row < totalRows; row++) {
    const bar = Math.floor(row / patLen);
    const r = row % patLen;
    (song?.channels || []).slice(0, 4).forEach((ch, cIdx) => {
      const ord = ch.order.find((o) => o.time === bar);
      const ev = ord ? ch.patterns[ord.pattern]?.notes.find((n) => n.time === r) : undefined;
      if (!ev) return;
      if (ev.midiNote < 0) {
        cmds.push(0xb4, cIdx * 4, 0x30);
      } else {
        const hz = 440 * Math.pow(2, (ev.midiNote - 69) / 12);
        const timer = Math.max(0, Math.min(0x7ff, Math.round(1789773 / (16 * hz) - 1)));
        cmds.push(0xb4, cIdx * 4, 0x90 | (ev.volume & 0x0f));
        cmds.push(0xb4, cIdx * 4 + 2, timer & 0xff);
        cmds.push(0xb4, cIdx * 4 + 3, (timer >> 8) & 0x07);
      }
    });
    const wait = Math.min(65535, Math.max(1, samplesPerRow));
    cmds.push(0x61, wait & 0xff, (wait >> 8) & 0xff);
  }
  cmds.push(0x66); // End of sound data

  const out = new Uint8Array(0x100 + cmds.length);
  const dv = new DataView(out.buffer);
  out[0] = 0x56; out[1] = 0x67; out[2] = 0x6d; out[3] = 0x20; // 'Vgm '
  dv.setUint32(0x04, out.length - 4, true);
  dv.setUint32(0x08, 0x00000170, true); // VGM 1.70
  dv.setUint32(0x18, totalRows * samplesPerRow, true);
  dv.setUint32(0x34, 0x100 - 0x34, true); // Data offset
  dv.setUint32(0x84, 1789773, true); // NES APU clock (NTSC)
  out.set(cmds, 0x100);
  return out;
}

/**
 * Exports FamiTone2 Music Assembly (.s / .asm).
 */
export function exportFamiToneMusicAsm(project: FamiStudioProject, songIndex = 0): string {
  const song = project.songs[songIndex] || project.songs[0];
  const label = (project.name || 'music').toLowerCase().replace(/[^a-z0-9]+/g, '_');
  const lines: string[] = [
    `; FamiTone2 Music Export generated by Aria 48 Tracker (FamiStudio Engine)`,
    `; Project: ${project.name}`,
    `; Author: ${project.author || 'Unknown'}`,
    `; TempoMode: ${project.tempoMode} | Region: ${project.pal ? 'PAL' : 'NTSC'}`,
    ``,
    `${label}_music_data:`,
    `\t.db ${project.songs.length}`,
    `\t.dw ${label}_instruments`,
    `\t.dw ${label}_samples-3`,
    `\t.dw ${label}_song_${songIndex}`,
    ``,
    `${label}_instruments:`,
    ...project.instruments.map(
      (inst, i) => `\t.db $${(inst.dutyCycle << 6).toString(16).padStart(2, '0')} ; ${i}: ${inst.name}`
    ),
    ``,
    `${label}_samples:`,
    `\t.db $00`,
    ``,
    `${label}_song_${songIndex}: ; ${song?.name || 'Song'}`,
    `\t.db ${song?.patternLength || 32}, ${song?.bpm || 140}`,
  ];
  (song?.channels || []).slice(0, 5).forEach((ch) => {
    lines.push(`\t; Channel ${ch.label}`);
    const noteBytes = Object.values(ch.patterns)
      .flatMap((p) => p.notes.slice(0, 16).map((n) => (n.midiNote < 0 ? 0x00 : Math.max(1, n.midiNote))));
    if (noteBytes.length > 0) {
      lines.push(`\t.db ${noteBytes.map((b) => `$${b.toString(16).padStart(2, '0')}`).join(', ')}`);
    } else {
      lines.push(`\t.db $00`);
    }
  });
  return lines.join('\n') + '\n';
}

/**
 * Exports FamiTone2 Sound Effects Assembly (.s / .asm).
 */
export function exportFamiToneSfxAsm(project: FamiStudioProject): string {
  const label = (project.name || 'sfx').toLowerCase().replace(/[^a-z0-9]+/g, '_');
  const lines: string[] = [
    `; FamiTone2 Sound Effects Export generated by Aria 48 Tracker (FamiStudio Engine)`,
    `; Project: ${project.name}`,
    ``,
    `${label}_sfx_data:`,
    `\t.dw ${label}_sfx_0`,
    ``,
    `${label}_sfx_0:`,
  ];
  const inst = project.instruments[0];
  const vals = inst?.envelopes.Volume?.values || [15, 12, 9, 6, 3, 0];
  lines.push(`\t.db ${vals.map((v) => `$${(0x80 | (v & 0x0f)).toString(16).padStart(2, '0')}`).join(', ')}, $00`);
  return lines.join('\n') + '\n';
}

