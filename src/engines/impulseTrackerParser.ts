import { Channel, DEFAULT_PATTERN_ROWS, MAX_CHANNELS, PatternCellData } from '../types';
import { PianoFallNote, PianoChannelSummary, PianoTimelineData } from '../utils/pianoRollExtractor';

const IT_SEMITONE_MAP: Record<string, number> = {
  'C-': 0, 'C#': 1, 'D-': 2, 'D#': 3, 'E-': 4, 'F-': 5,
  'F#': 6, 'G-': 7, 'G#': 8, 'A-': 9, 'A#': 10, 'B-': 11,
};

function parseNoteNameToMidi(noteName: string): number | null {
  if (!noteName || noteName.length < 3 || noteName === '---' || noteName === '===' || noteName === '^^^') {
    return null;
  }
  const match = noteName.trim().match(/^([A-G]#?)-?([0-9])$/i);
  if (!match) return null;
  const semi = IT_SEMITONE_MAP[match[1].toUpperCase().padEnd(2, '-')];
  const oct = parseInt(match[2], 10);
  if (semi === undefined || isNaN(oct)) return null;
  const val = (oct + 1) * 12 + semi;
  return val >= 0 && val < 120 ? val : Math.max(0, Math.min(119, val));
}

export interface ItEnvelopeNode {
  val: number; // 0..64 for vol, -32..+32 for pan/pitch
  tick: number;
}

export interface ItEnvelope {
  enabled: boolean;
  loop: boolean;
  sustainLoop: boolean;
  carry: boolean;
  isFilter: boolean;
  nodeCount: number;
  loopStart: number;
  loopEnd: number;
  susLoopStart: number;
  susLoopEnd: number;
  nodes: ItEnvelopeNode[];
}

export interface ItInstrument {
  index: number;
  name: string;
  fileName: string;
  nna: number; // 0=cut, 1=continue, 2=noteoff, 3=notefade
  dct: number; // 0=off, 1=note, 2=sample, 3=instrument
  dca: number; // 0=cut, 1=noteoff, 2=notefade
  fadeout: number; // 0..1024
  pps: number; // Pitch-Pan Separation (-32..32)
  ppc: number; // Pitch-Pan Center (0..119)
  globalVol: number; // 0..128
  defaultPan: number; // 0..64 | 128 if disabled
  randomVol: number;
  randomPan: number;
  ifc: number; // bit7=enable, low7=cutoff (0..127)
  ifr: number; // bit7=enable, low7=resonance (0..127)
  noteSampleTable: Array<{ note: number; sample: number }>; // 120 entries
  volEnv: ItEnvelope;
  panEnv: ItEnvelope;
  pitchEnv: ItEnvelope;
}

export interface ItSample {
  index: number; // 1-based in IT pattern
  name: string;
  fileName: string;
  globalVol: number; // 0..64
  flags: number;
  defaultVol: number; // 0..64
  defaultPan: number; // bit7=use pan, low7=0..64
  length: number; // in samples (frames)
  loopBegin: number;
  loopEnd: number;
  c5Speed: number;
  susLoopBegin: number;
  susLoopEnd: number;
  vibratoSpeed: number;
  vibratoDepth: number;
  vibratoRate: number;
  vibratoType: number;
  is16Bit: boolean;
  isStereo: boolean;
  isCompressed: boolean;
  hasLoop: boolean;
  hasSusLoop: boolean;
  pingPongLoop: boolean;
  pingPongSusLoop: boolean;
  pcmLeft: Float32Array;
  pcmRight: Float32Array | null;
}

export interface ItPatternCell {
  note: number; // 0..119, 254=cut, 255=off, 253/246=fade, -1=empty
  inst: number; // 1..99 or 0=empty
  volPan: number; // raw 0..255 byte or -1 if empty
  cmd: number; // 0=empty, 1..26='A'..'Z'
  param: number; // 0..255
}

export interface ItPattern {
  index: number;
  rows: number;
  cells: ItPatternCell[][]; // [row][ch0..63]
}

export interface ParsedItModule {
  title: string;
  ordNum: number;
  insNum: number;
  smpNum: number;
  patNum: number;
  cwtv: number;
  cmwt: number;
  flags: number; // bit0:stereo, bit2:useInst, bit3:linearSlides, bit4:oldEffects, bit5:linkGxx
  special: number;
  globalVol: number; // 0..128
  mixVol: number; // 0..128
  initialSpeed: number;
  initialTempo: number;
  panSep: number; // 0..128
  songMessage: string;
  channelPan: number[]; // 64 entries (0..64, 100=surround, bit7=muted)
  channelVol: number[]; // 64 entries (0..64)
  orders: number[];
  instruments: ItInstrument[];
  samples: ItSample[];
  patterns: ItPattern[];
  usedChannels: number;
  durationSeconds: number;
  octaveMin: number;
  octaveMax: number;
}

export interface SerializableItPayload {
  title: string;
  flags: number;
  globalVol: number;
  mixVol: number;
  initialSpeed: number;
  initialTempo: number;
  panSep: number;
  channelPan: number[];
  channelVol: number[];
  orders: number[];
  instruments: ItInstrument[];
  samples: ItSample[];
  patterns: Array<{
    index: number;
    rows: number;
    // Compact typed flat stream per pattern: rowCount * 64 * 5 bytes is overkill, so store sparse events!
    events: Array<[number, number, number, number, number, number, number]>; // [row, ch, note, inst, volPan, cmd, param]
  }>;
  durationSeconds: number;
}

const NOTE_NAMES = ['C-', 'C#', 'D-', 'D#', 'E-', 'F-', 'F#', 'G-', 'G#', 'A-', 'A#', 'B-'];

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
  let out = '';
  for (let i = 0; i < length; i++) {
    const c = bytes[offset + i];
    if (c === 0) break;
    if (c >= 32 && c <= 126) out += String.fromCharCode(c);
  }
  return out.trimEnd();
}

function parseEnvelope(bytes: Uint8Array, offset: number, isSigned: boolean, allowFilter: boolean): ItEnvelope {
  const flg = bytes[offset] || 0;
  const num = Math.min(25, bytes[offset + 1] || 0);
  const loopStart = bytes[offset + 2] || 0;
  const loopEnd = bytes[offset + 3] || 0;
  const susLoopStart = bytes[offset + 4] || 0;
  const susLoopEnd = bytes[offset + 5] || 0;
  const nodes: ItEnvelopeNode[] = [];
  for (let i = 0; i < num; i++) {
    const nOff = offset + 6 + i * 3;
    let val = bytes[nOff];
    if (isSigned && val > 127) val -= 256;
    const tick = bytes[nOff + 1] | (bytes[nOff + 2] << 8);
    nodes.push({ val, tick });
  }
  return {
    enabled: (flg & 0x01) !== 0,
    loop: (flg & 0x02) !== 0,
    sustainLoop: (flg & 0x04) !== 0,
    carry: (flg & 0x08) !== 0,
    isFilter: allowFilter && (flg & 0x80) !== 0,
    nodeCount: num,
    loopStart,
    loopEnd,
    susLoopStart,
    susLoopEnd,
    nodes,
  };
}

/**
 * Decompresses Jeffrey Lim's IT214 / IT215 compressed sample blocks directly into Float32Array [-1, 1].
 */
function decompressItSampleBlock(
  bytes: Uint8Array,
  startOffset: number,
  sampleFrames: number,
  is16Bit: boolean,
  isIt215Delta2: boolean
): Float32Array {
  const out = new Float32Array(sampleFrames);
  if (sampleFrames <= 0 || startOffset <= 0 || startOffset >= bytes.length) return out;

  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = startOffset;
  let outPos = 0;

  while (outPos < sampleFrames && pos + 2 <= bytes.length) {
    const blockBytes = dv.getUint16(pos, true);
    pos += 2;
    if (blockBytes === 0 || pos + blockBytes > bytes.length) break;

    const blockEnd = pos + blockBytes;
    const targetSamples = Math.min(is16Bit ? 0x4000 : 0x8000, sampleFrames - outPos);

    let bitBuf = 0;
    let bitNum = 0;
    const readBits = (n: number): number => {
      if (n <= 0) return 0;
      let val = 0;
      let left = n;
      let shift = 0;
      while (left > 0) {
        if (bitNum === 0) {
          bitBuf = pos < blockEnd ? bytes[pos++] : 0;
          bitNum = 8;
        }
        const take = Math.min(left, bitNum);
        const mask = (1 << take) - 1;
        val |= (bitBuf & mask) << shift;
        bitBuf >>>= take;
        bitNum -= take;
        shift += take;
        left -= take;
      }
      return val;
    };

    let width = is16Bit ? 17 : 9;
    let d1 = 0;
    let d2 = 0;
    let writtenInBlock = 0;

    while (writtenInBlock < targetSamples && (pos < blockEnd || bitNum > 0)) {
      if (width > (is16Bit ? 17 : 9)) break;
      const v = readBits(width);

      if (!is16Bit) {
        if (width < 7) {
          const border = 1 << (width - 1);
          if (v === border) {
            const newW = readBits(3) + 1;
            width = newW < width ? newW : newW + 1;
            continue;
          }
        } else if (width < 9) {
          const border = (0xff >>> (9 - width)) + 4;
          const lo = border - 8;
          const hi = border;
          if (v >= lo && v < hi) {
            const newW = (v - lo) + 1;
            width = newW < width ? newW : newW + 1;
            continue;
          }
        } else {
          // width === 9: high bit marks width change
          if ((v & 0x100) !== 0) {
            width = (v & 0xff) + 1;
            continue;
          }
        }

        // Sign extend v from `width` bits to 8-bit signed delta
        const shift = 32 - width;
        const signed = (v << shift) >> shift;
        d1 = (d1 + signed) << 24 >> 24;
        d2 = (d2 + d1) << 24 >> 24;
        const pcm8 = isIt215Delta2 ? d2 : d1;
        out[outPos++] = pcm8 / 128;
        writtenInBlock++;
      } else {
        if (width < 7) {
          const border = 1 << (width - 1);
          if (v === border) {
            const newW = readBits(4) + 1;
            width = newW < width ? newW : newW + 1;
            continue;
          }
        } else if (width < 17) {
          const border = (0xffff >>> (17 - width)) + 8;
          const lo = border - 16;
          const hi = border;
          if (v >= lo && v < hi) {
            const newW = (v - lo) + 1;
            width = newW < width ? newW : newW + 1;
            continue;
          }
        } else {
          // width === 17
          if ((v & 0x10000) !== 0) {
            width = (v & 0xff) + 1;
            continue;
          }
        }

        const shift = 32 - width;
        const signed = (v << shift) >> shift;
        d1 = ((d1 + signed) << 16) >> 16;
        d2 = ((d2 + d1) << 16) >> 16;
        const pcm16 = isIt215Delta2 ? d2 : d1;
        out[outPos++] = pcm16 / 32768;
        writtenInBlock++;
      }
    }

    pos = blockEnd;
  }

  return out;
}

function decodeRawItSample(
  bytes: Uint8Array,
  startOffset: number,
  sampleFrames: number,
  is16Bit: boolean,
  isStereo: boolean,
  isUnsigned: boolean
): { left: Float32Array; right: Float32Array | null } {
  const left = new Float32Array(sampleFrames);
  const right = isStereo ? new Float32Array(sampleFrames) : null;
  if (sampleFrames <= 0 || startOffset <= 0 || startOffset >= bytes.length) {
    return { left, right };
  }

  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const readChannel = (dst: Float32Array, chOffset: number) => {
    for (let i = 0; i < sampleFrames; i++) {
      if (is16Bit) {
        const bOff = chOffset + i * 2;
        if (bOff + 2 > bytes.length) break;
        const raw = isUnsigned ? dv.getUint16(bOff, true) - 32768 : dv.getInt16(bOff, true);
        dst[i] = raw / 32768;
      } else {
        const bOff = chOffset + i;
        if (bOff >= bytes.length) break;
        const raw = isUnsigned ? bytes[bOff] - 128 : (bytes[bOff] << 24) >> 24;
        dst[i] = raw / 128;
      }
    }
  };

  readChannel(left, startOffset);
  if (isStereo && right) {
    const chStride = sampleFrames * (is16Bit ? 2 : 1);
    readChannel(right, startOffset + chStride);
  }
  return { left, right };
}

export function parseImpulseTrackerModule(buffer: ArrayBuffer): ParsedItModule {
  const bytes = new Uint8Array(buffer);
  if (bytes.length < 192) {
    throw new Error('File too small to be a valid Impulse Tracker (.it) module.');
  }
  const magic = readAscii(bytes, 0, 4);
  if (magic !== 'IMPM') {
    throw new Error(`Invalid Impulse Tracker signature "${magic}" (expected "IMPM").`);
  }

  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const title = readAscii(bytes, 4, 26) || 'Impulse Tracker Module';
  const ordNum = dv.getUint16(0x20, true);
  const insNum = dv.getUint16(0x22, true);
  const smpNum = dv.getUint16(0x24, true);
  const patNum = dv.getUint16(0x26, true);
  const cwtv = dv.getUint16(0x28, true);
  const cmwt = dv.getUint16(0x2a, true);
  const flags = dv.getUint16(0x2c, true);
  const special = dv.getUint16(0x2e, true);
  const globalVol = bytes[0x30];
  const mixVol = bytes[0x31];
  const initialSpeed = Math.max(1, bytes[0x32] || 6);
  const initialTempo = Math.max(32, bytes[0x33] || 125);
  const panSep = bytes[0x34];
  const msgLength = dv.getUint16(0x36, true);
  const msgOffset = dv.getUint32(0x38, true);

  const channelPan: number[] = [];
  const channelVol: number[] = [];
  for (let i = 0; i < 64; i++) {
    channelPan.push(bytes[0x40 + i]);
    channelVol.push(bytes[0x80 + i]);
  }

  let cursor = 0xc0;
  const orders: number[] = [];
  for (let i = 0; i < ordNum && cursor < bytes.length; i++, cursor++) {
    orders.push(bytes[cursor]);
  }

  const insOffsets: number[] = [];
  for (let i = 0; i < insNum && cursor + 4 <= bytes.length; i++, cursor += 4) {
    insOffsets.push(dv.getUint32(cursor, true));
  }

  const smpOffsets: number[] = [];
  for (let i = 0; i < smpNum && cursor + 4 <= bytes.length; i++, cursor += 4) {
    smpOffsets.push(dv.getUint32(cursor, true));
  }

  const patOffsets: number[] = [];
  for (let i = 0; i < patNum && cursor + 4 <= bytes.length; i++, cursor += 4) {
    patOffsets.push(dv.getUint32(cursor, true));
  }

  // Song message
  let songMessage = '';
  if ((special & 0x01) !== 0 && msgLength > 0 && msgOffset > 0 && msgOffset < bytes.length) {
    const end = Math.min(bytes.length, msgOffset + msgLength);
    let msg = '';
    for (let i = msgOffset; i < end; i++) {
      const ch = bytes[i];
      if (ch === 0) break;
      if (ch === 13 || ch === 10) msg += '\n';
      else if (ch >= 32 && ch <= 126) msg += String.fromCharCode(ch);
    }
    songMessage = msg.trim();
  }

  // Parse Instruments (supports both IT 2.xx and IT 1.xx headers)
  const instruments: ItInstrument[] = [];
  for (let i = 0; i < insOffsets.length; i++) {
    const off = insOffsets[i];
    if (!off || off + 0x100 > bytes.length || readAscii(bytes, off, 4) !== 'IMPI') {
      const defaultTable = Array.from({ length: 120 }, (_, n) => ({ note: n, sample: i + 1 }));
      instruments.push({
        index: i + 1,
        name: `Instrument ${i + 1}`,
        fileName: '',
        nna: 0,
        dct: 0,
        dca: 0,
        fadeout: 0,
        pps: 0,
        ppc: 60,
        globalVol: 128,
        defaultPan: 128,
        randomVol: 0,
        randomPan: 0,
        ifc: 0,
        ifr: 0,
        noteSampleTable: defaultTable,
        volEnv: parseEnvelope(new Uint8Array(96), 0, false, false),
        panEnv: parseEnvelope(new Uint8Array(96), 0, true, false),
        pitchEnv: parseEnvelope(new Uint8Array(96), 0, true, true),
      });
      continue;
    }

    const fileName = readAscii(bytes, off + 4, 12);
    const nna = bytes[off + 0x11];
    const dct = bytes[off + 0x12];
    const dca = bytes[off + 0x13];
    const fadeout = dv.getUint16(off + 0x14, true);
    let pps = bytes[off + 0x16];
    if (pps > 127) pps -= 256;
    const ppc = bytes[off + 0x17];
    const insGVol = bytes[off + 0x18];
    const dfp = bytes[off + 0x19];
    const rv = bytes[off + 0x1a];
    const rp = bytes[off + 0x1b];
    const name = readAscii(bytes, off + 0x20, 26) || fileName || `Inst ${i + 1}`;
    const ifc = bytes[off + 0x3a];
    const ifr = bytes[off + 0x3b];

    const noteSampleTable: Array<{ note: number; sample: number }> = [];
    for (let n = 0; n < 120; n++) {
      const tOff = off + 0x40 + n * 2;
      noteSampleTable.push({
        note: bytes[tOff],
        sample: bytes[tOff + 1],
      });
    }

    const emptyEnv = parseEnvelope(new Uint8Array(96), 0, false, false);
    const volEnv = off + 0x130 + 82 <= bytes.length ? parseEnvelope(bytes, off + 0x130, false, false) : emptyEnv;
    const panEnv = off + 0x182 + 82 <= bytes.length ? parseEnvelope(bytes, off + 0x182, true, false) : emptyEnv;
    const pitchEnv = off + 0x1d4 + 82 <= bytes.length ? parseEnvelope(bytes, off + 0x1d4, true, true) : emptyEnv;

    instruments.push({
      index: i + 1,
      name,
      fileName,
      nna,
      dct,
      dca,
      fadeout,
      pps,
      ppc,
      globalVol: Math.min(128, insGVol),
      defaultPan: dfp,
      randomVol: rv,
      randomPan: rp,
      ifc,
      ifr,
      noteSampleTable,
      volEnv,
      panEnv,
      pitchEnv,
    });
  }

  // Parse Samples (IMPS)
  const samples: ItSample[] = [];
  for (let i = 0; i < smpOffsets.length; i++) {
    const off = smpOffsets[i];
    if (!off || off + 0x50 > bytes.length || readAscii(bytes, off, 4) !== 'IMPS') {
      samples.push({
        index: i + 1,
        name: `Sample ${i + 1}`,
        fileName: '',
        globalVol: 64,
        flags: 0,
        defaultVol: 64,
        defaultPan: 32,
        length: 0,
        loopBegin: 0,
        loopEnd: 0,
        c5Speed: 8363,
        susLoopBegin: 0,
        susLoopEnd: 0,
        vibratoSpeed: 0,
        vibratoDepth: 0,
        vibratoRate: 0,
        vibratoType: 0,
        is16Bit: false,
        isStereo: false,
        isCompressed: false,
        hasLoop: false,
        hasSusLoop: false,
        pingPongLoop: false,
        pingPongSusLoop: false,
        pcmLeft: new Float32Array(0),
        pcmRight: null,
      });
      continue;
    }

    const fileName = readAscii(bytes, off + 4, 12);
    const sGVol = bytes[off + 0x11];
    const sFlags = bytes[off + 0x12];
    const sVol = bytes[off + 0x13];
    const name = readAscii(bytes, off + 0x14, 26) || fileName || `Sample ${i + 1}`;
    const cvt = bytes[off + 0x2e];
    const dfp = bytes[off + 0x2f];
    const length = dv.getUint32(off + 0x30, true);
    const loopBegin = dv.getUint32(off + 0x34, true);
    const loopEnd = dv.getUint32(off + 0x38, true);
    const c5Speed = Math.max(100, dv.getUint32(off + 0x3c, true) || 8363);
    const susLoopBegin = dv.getUint32(off + 0x40, true);
    const susLoopEnd = dv.getUint32(off + 0x44, true);
    const smpDataPtr = dv.getUint32(off + 0x48, true);
    const vibratoSpeed = bytes[off + 0x4c];
    const vibratoDepth = bytes[off + 0x4d];
    const vibratoRate = bytes[off + 0x4e];
    const vibratoType = bytes[off + 0x4f];

    const hasSampleData = (sFlags & 0x01) !== 0 && length > 0 && smpDataPtr > 0 && smpDataPtr < bytes.length;
    const is16Bit = (sFlags & 0x02) !== 0;
    const isStereo = (sFlags & 0x04) !== 0;
    const isCompressed = (sFlags & 0x08) !== 0;
    const hasLoop = (sFlags & 0x10) !== 0 && loopEnd > loopBegin;
    const hasSusLoop = (sFlags & 0x20) !== 0 && susLoopEnd > susLoopBegin;
    const pingPongLoop = (sFlags & 0x40) !== 0;
    const pingPongSusLoop = (sFlags & 0x80) !== 0;
    const isUnsigned = (cvt & 0x01) === 0;
    const isIt215Delta2 = (cvt & 0x04) !== 0;

    let pcmLeft: Float32Array = new Float32Array(0);
    let pcmRight: Float32Array | null = null;
    if (hasSampleData) {
      if (isCompressed) {
        pcmLeft = decompressItSampleBlock(bytes, smpDataPtr, length, is16Bit, isIt215Delta2);
        // Note: IT rarely encodes stereo compressed samples; if present fallback handles mono safely
      } else {
        const decoded = decodeRawItSample(bytes, smpDataPtr, length, is16Bit, isStereo, isUnsigned);
        pcmLeft = decoded.left;
        pcmRight = decoded.right;
      }
    }

    samples.push({
      index: i + 1,
      name,
      fileName,
      globalVol: Math.min(64, sGVol),
      flags: sFlags,
      defaultVol: Math.min(64, sVol),
      defaultPan: dfp,
      length: pcmLeft.length,
      loopBegin: Math.min(loopBegin, pcmLeft.length),
      loopEnd: Math.min(loopEnd, pcmLeft.length),
      c5Speed,
      susLoopBegin: Math.min(susLoopBegin, pcmLeft.length),
      susLoopEnd: Math.min(susLoopEnd, pcmLeft.length),
      vibratoSpeed,
      vibratoDepth,
      vibratoRate,
      vibratoType,
      is16Bit,
      isStereo,
      isCompressed,
      hasLoop,
      hasSusLoop,
      pingPongLoop,
      pingPongSusLoop,
      pcmLeft,
      pcmRight,
    });
  }

  // Parse & Unpack Patterns
  let maxUsedChannel = 1;
  const patterns: ItPattern[] = [];

  for (let p = 0; p < patNum; p++) {
    const off = patOffsets[p] || 0;
    if (!off || off + 8 > bytes.length) {
      patterns.push({
        index: p,
        rows: 64,
        cells: Array.from({ length: 64 }, () => []),
      });
      continue;
    }

    const packedLen = dv.getUint16(off, true);
    const numRows = Math.max(1, Math.min(256, dv.getUint16(off + 2, true) || 64));
    const cells: ItPatternCell[][] = Array.from({ length: numRows }, () =>
      Array.from({ length: 64 }, () => ({ note: -1, inst: 0, volPan: -1, cmd: 0, param: 0 }))
    );

    const lastMask = new Uint8Array(64);
    const lastNote = new Int16Array(64).fill(-1);
    const lastInst = new Uint8Array(64);
    const lastVol = new Int16Array(64).fill(-1);
    const lastCmd = new Uint8Array(64);
    const lastParam = new Uint8Array(64);

    let ptr = off + 8;
    const endPtr = Math.min(bytes.length, ptr + packedLen);
    let row = 0;

    while (row < numRows && ptr < endPtr) {
      const chVar = bytes[ptr++];
      if (chVar === 0) {
        row++;
        continue;
      }

      const ch = (chVar - 1) & 63;
      if (ch + 1 > maxUsedChannel) maxUsedChannel = ch + 1;

      let mask = lastMask[ch];
      if ((chVar & 0x80) !== 0 && ptr < endPtr) {
        mask = bytes[ptr++];
        lastMask[ch] = mask;
      }

      const cell = cells[row][ch];
      if ((mask & 0x01) !== 0 && ptr < endPtr) {
        const n = bytes[ptr++];
        cell.note = n;
        lastNote[ch] = n;
      } else if ((mask & 0x10) !== 0) {
        cell.note = lastNote[ch];
      }

      if ((mask & 0x02) !== 0 && ptr < endPtr) {
        const ins = bytes[ptr++];
        cell.inst = ins;
        lastInst[ch] = ins;
      } else if ((mask & 0x20) !== 0) {
        cell.inst = lastInst[ch];
      }

      if ((mask & 0x04) !== 0 && ptr < endPtr) {
        const vp = bytes[ptr++];
        cell.volPan = vp;
        lastVol[ch] = vp;
      } else if ((mask & 0x40) !== 0) {
        cell.volPan = lastVol[ch];
      }

      if ((mask & 0x08) !== 0 && ptr + 1 < endPtr) {
        const cmd = bytes[ptr++];
        const param = bytes[ptr++];
        cell.cmd = cmd;
        cell.param = param;
        lastCmd[ch] = cmd;
        lastParam[ch] = param;
      } else if ((mask & 0x80) !== 0) {
        cell.cmd = lastCmd[ch];
        cell.param = lastParam[ch];
      }
    }

    patterns.push({ index: p, rows: numRows, cells });
  }

  // Simulate song playback timing & note octaves for exact duration + range
  const { durationSeconds, octaveMin, octaveMax } = simulateItDurationAndTimeline(
    {
      orders,
      patterns,
      initialSpeed,
      initialTempo,
      channelVol,
      usedChannels: maxUsedChannel,
    },
    false
  );

  return {
    title,
    ordNum,
    insNum,
    smpNum,
    patNum,
    cwtv,
    cmwt,
    flags,
    special,
    globalVol,
    mixVol,
    initialSpeed,
    initialTempo,
    panSep,
    songMessage,
    channelPan,
    channelVol,
    orders,
    instruments,
    samples,
    patterns,
    usedChannels: Math.max(4, Math.min(MAX_CHANNELS, maxUsedChannel)),
    durationSeconds,
    octaveMin,
    octaveMax,
  };
}

interface SimInput {
  orders: number[];
  patterns: ItPattern[];
  initialSpeed: number;
  initialTempo: number;
  channelVol: number[];
  usedChannels: number;
}

function simulateItDurationAndTimeline(
  mod: SimInput,
  buildNotes: boolean
): {
  durationSeconds: number;
  octaveMin: number;
  octaveMax: number;
  notes: PianoFallNote[];
  maxNoteDurationSec: number;
  activeChannels: PianoChannelSummary[];
  hasSlidingNotes: boolean;
} {
  let speed = Math.max(1, mod.initialSpeed);
  let tempo = Math.max(32, mod.initialTempo);
  let elapsed = 0;
  let octaveMin = 7;
  let octaveMax = 1;

  const notes: PianoFallNote[] = [];
  let nextId = 1;
  const openNote: Array<PianoFallNote | null> = new Array(MAX_CHANNELS).fill(null);
  const noteCount = new Int32Array(MAX_CHANNELS);
  const chHasSlides = new Array(MAX_CHANNELS).fill(false);
  const lastPortaParam = new Uint8Array(64);
  const lastTonePortaParam = new Uint8Array(64);
  const lastVibParam = new Uint8Array(64);

  let ordIdx = 0;
  let rowIdx = 0;
  let guardSteps = 0;
  const maxSteps = 20000;
  const visitedOrdRow = new Set<number>();

  while (ordIdx < mod.orders.length && guardSteps < maxSteps) {
    const patId = mod.orders[ordIdx];
    if (patId === 255) break; // --- end of song ---
    if (patId === 254) {
      ordIdx++;
      rowIdx = 0;
      continue;
    }

    const pat = mod.patterns[patId];
    if (!pat) {
      ordIdx++;
      rowIdx = 0;
      continue;
    }

    const visitKey = (ordIdx << 12) | rowIdx;
    if (visitedOrdRow.has(visitKey)) break;
    visitedOrdRow.add(visitKey);

    const rowCells = pat.cells[rowIdx] || [];
    let nextOrdIdx = -1;
    let nextRowIdx = -1;
    let rowDelay = 0;

    // Pass 1: speed/tempo/break/jump commands
    for (let ch = 0; ch < Math.min(mod.usedChannels, 64); ch++) {
      const c = rowCells[ch];
      if (!c) continue;
      if (c.cmd === 1 && c.param > 0) speed = c.param; // Axx
      else if (c.cmd === 20) {
        // Txx tempo
        if (c.param >= 0x20) tempo = c.param;
        else if (c.param >= 0x10) tempo = Math.min(255, tempo + (c.param & 0x0f));
        else if (c.param > 0) tempo = Math.max(32, tempo - (c.param & 0x0f));
      } else if (c.cmd === 2) {
        // Bxx order jump
        if (c.param > ordIdx && c.param < mod.orders.length) {
          nextOrdIdx = c.param;
          if (nextRowIdx < 0) nextRowIdx = 0;
        } else if (c.param <= ordIdx) {
          // Backward loop -> end duration calculation
          nextOrdIdx = mod.orders.length;
        }
      } else if (c.cmd === 3) {
        // Cxx pattern break (BCD or hex)
        const targetRow = ((c.param >> 4) * 10) + (c.param & 0x0f);
        if (nextOrdIdx < 0) nextOrdIdx = ordIdx + 1;
        nextRowIdx = Math.min(targetRow, 255);
      } else if (c.cmd === 19 && (c.param & 0xf0) === 0xe0) {
        // SEx pattern delay
        rowDelay = c.param & 0x0f;
      }
    }

    const tickSec = 2.5 / Math.max(32, tempo);
    const totalTicks = speed * (1 + rowDelay);
    const rowDurSec = tickSec * totalTicks;

    // Track notes and pitch slides for PianoView
    for (let ch = 0; ch < Math.min(mod.usedChannels, MAX_CHANNELS); ch++) {
      const c = rowCells[ch];
      if (!c) continue;

      const isTonePorta = c.cmd === 7 || c.cmd === 12; // Gxx or Lxx
      const active = openNote[ch];

      if (c.note >= 0 && c.note < 120) {
        const oct = Math.floor(c.note / 12);
        if (oct < octaveMin) octaveMin = oct;
        if (oct > octaveMax) octaveMax = oct;

        if (buildNotes) {
          if (isTonePorta && active) {
            // Slide target from current note to new note!
            if (c.cmd === 7 && c.param > 0) lastTonePortaParam[ch] = c.param;
            const slideSpeed = lastTonePortaParam[ch] || 16;
            const semitoneDelta = c.note - active.midiNote;
            const currentLastBend = active.bends.length > 0 ? active.bends[active.bends.length - 1].bendSemitones : 0;
            const targetBend = semitoneDelta;
            const stepSemisPerTick = (slideSpeed * 4) / 64;
            const ticksNeeded = stepSemisPerTick > 0 ? Math.abs(targetBend - currentLastBend) / stepSemisPerTick : totalTicks;
            const slideTime = Math.min(rowDurSec * 1.5, Math.max(tickSec, ticksNeeded * tickSec));
            active.bends.push({ timeSec: elapsed, bendSemitones: currentLastBend });
            active.bends.push({ timeSec: elapsed + slideTime, bendSemitones: targetBend });
            active.endSec = Math.max(active.endSec, elapsed + rowDurSec);
            chHasSlides[ch] = true;
          } else {
            if (active) {
              active.endSec = Math.max(active.startSec + 0.03, elapsed);
              notes.push(active);
            }
            let vel = 100;
            if (c.volPan >= 0 && c.volPan <= 64) {
              vel = Math.max(16, Math.round((c.volPan / 64) * 127));
            }
            const fresh: PianoFallNote = {
              id: nextId++,
              channel: ch,
              midiNote: c.note,
              velocity: vel,
              startSec: elapsed,
              endSec: elapsed + rowDurSec,
              bends: [{ timeSec: elapsed, bendSemitones: 0 }],
            };
            openNote[ch] = fresh;
            noteCount[ch]++;
          }
        }
      } else if (c.note >= 253) {
        // ^^^ Cut / === Off / Fade
        if (buildNotes && active) {
          active.endSec = Math.max(active.startSec + 0.025, elapsed);
          notes.push(active);
          openNote[ch] = null;
        }
      } else if (buildNotes && active) {
        active.endSec = Math.max(active.endSec, elapsed + rowDurSec);
      }

      // Portamento up/down/vibrato visual slide curves
      if (buildNotes && openNote[ch]) {
        const cur = openNote[ch]!;
        const lastBend = cur.bends.length > 0 ? cur.bends[cur.bends.length - 1].bendSemitones : 0;
        if (c.cmd === 5 || c.cmd === 6) {
          // Exx / Fxx
          if (c.param > 0) lastPortaParam[ch] = c.param;
          const p = lastPortaParam[ch];
          if (p > 0 && p < 0xe0) {
            const deltaSemis = ((p * Math.max(1, totalTicks - 1)) / 16) * (c.cmd === 6 ? 1 : -1);
            cur.bends.push({ timeSec: elapsed, bendSemitones: lastBend });
            cur.bends.push({ timeSec: elapsed + rowDurSec, bendSemitones: Math.max(-24, Math.min(24, lastBend + deltaSemis)) });
            chHasSlides[ch] = true;
          }
        } else if (c.cmd === 8 || c.cmd === 11 || c.cmd === 21) {
          // Hxy / Kxy / Uxy vibrato
          if (c.param > 0) lastVibParam[ch] = c.param;
          const vp = lastVibParam[ch];
          const depth = ((vp & 0x0f) / 15) * (c.cmd === 21 ? 0.25 : 0.75);
          if (depth >= 0.12) {
            cur.bends.push({ timeSec: elapsed + rowDurSec * 0.25, bendSemitones: lastBend + depth });
            cur.bends.push({ timeSec: elapsed + rowDurSec * 0.75, bendSemitones: lastBend - depth });
            cur.bends.push({ timeSec: elapsed + rowDurSec, bendSemitones: lastBend });
            chHasSlides[ch] = true;
          }
        }
      }
    }

    elapsed += rowDurSec;
    guardSteps++;

    if (nextOrdIdx >= 0) {
      ordIdx = nextOrdIdx;
      rowIdx = nextRowIdx >= 0 ? nextRowIdx : 0;
    } else {
      rowIdx++;
      if (rowIdx >= pat.rows) {
        ordIdx++;
        rowIdx = 0;
      }
    }
  }

  if (buildNotes) {
    for (let ch = 0; ch < MAX_CHANNELS; ch++) {
      if (openNote[ch]) {
        openNote[ch]!.endSec = Math.max(openNote[ch]!.startSec + 0.04, elapsed);
        notes.push(openNote[ch]!);
      }
    }
    notes.sort((a, b) => a.startSec - b.startSec || a.midiNote - b.midiNote);
  }

  let maxNoteDurationSec = 0;
  for (const n of notes) {
    const d = n.endSec - n.startSec;
    if (d > maxNoteDurationSec) maxNoteDurationSec = d;
  }

  const activeChannels: PianoChannelSummary[] = [];
  let hasSlidingNotes = false;
  for (let ch = 0; ch < Math.min(mod.usedChannels, MAX_CHANNELS); ch++) {
    if (noteCount[ch] > 0) {
      if (chHasSlides[ch]) hasSlidingNotes = true;
      activeChannels.push({
        channel: ch,
        name: `IT Track ${String(ch + 1).padStart(2, '0')}`,
        isDrum: false,
        noteCount: noteCount[ch],
        hasSlides: chHasSlides[ch],
      });
    }
  }

  return {
    durationSeconds: Math.max(2, elapsed),
    octaveMin: octaveMin <= octaveMax ? octaveMin : 3,
    octaveMax: octaveMax >= octaveMin ? octaveMax : 6,
    notes,
    maxNoteDurationSec,
    activeChannels,
    hasSlidingNotes,
  };
}

export function extractItPianoTimeline(buffer: ArrayBuffer): PianoTimelineData {
  const mod = parseImpulseTrackerModule(buffer);
  const sim = simulateItDurationAndTimeline(mod, true);
  return {
    notes: sim.notes,
    durationSeconds: sim.durationSeconds,
    maxNoteDurationSec: sim.maxNoteDurationSec,
    activeChannels: sim.activeChannels,
    hasSlidingNotes: sim.hasSlidingNotes,
    sourceKind: 'pattern',
  };
}

export function formatItNote(note: number): string {
  if (note < 0) return '---';
  if (note === 254) return '^^^';
  if (note === 255) return '===';
  if (note >= 120) return '===';
  const oct = Math.max(0, Math.min(8, Math.floor(note / 12) - 1));
  const name = NOTE_NAMES[note % 12];
  return `${name}${oct}`;
}

export function formatItEffect(cmd: number, param: number): string {
  if (cmd <= 0 || cmd > 26) return '----';
  const letter = String.fromCharCode(64 + cmd);
  return `${letter}${param.toString(16).toUpperCase().padStart(2, '0')}`;
}

export function buildAriaPatternsFromIt(mod: ParsedItModule): {
  patterns: Record<string, PatternCellData[][]>;
  patternOrder: string[];
  channels: Channel[];
} {
  const patterns: Record<string, PatternCellData[][]> = {};
  const patternOrder: string[] = [];
  const used = Math.max(4, Math.min(MAX_CHANNELS, mod.usedChannels));

  const channels: Channel[] = Array.from({ length: MAX_CHANNELS }, (_, idx) => {
    const rawPan = mod.channelPan[idx] ?? 32;
    const isSurround = (rawPan & 0x7f) === 100;
    const isMuted = (rawPan & 0x80) !== 0;
    const panNorm = isSurround ? 0 : (((rawPan & 0x7f) - 32) / 32) * 100;
    const volNorm = Math.round(((mod.channelVol[idx] ?? 64) / 64) * 100);
    const enabled = idx < used;
    return {
      id: idx + 1,
      enabled,
      chip: enabled ? 'Impulse Tracker (IT Mixer)' : 'YM2612 (Sega FM)',
      volume: Math.max(0, Math.min(100, volNorm)),
      pan: Math.max(-100, Math.min(100, Math.round(panNorm))),
      freqLow: 0,
      freqMid: 0,
      freqHigh: 0,
      mute: enabled && isMuted,
      solo: false,
      label: enabled ? (isSurround ? `IT Ch ${idx + 1} · SUR` : `IT Ch ${idx + 1}`) : undefined,
    };
  });

  // Chunk playable orders into Aria48 pattern pages matching tracker editor display
  let patSerial = 1;
  const validOrders = mod.orders.filter((o) => o < mod.patterns.length);
  if (validOrders.length === 0 && mod.patterns.length > 0) validOrders.push(0);

  for (let o = 0; o < validOrders.length && patSerial <= 64; o++) {
    const srcPat = mod.patterns[validOrders[o]];
    if (!srcPat) continue;

    for (let baseRow = 0; baseRow < srcPat.rows && patSerial <= 64; baseRow += DEFAULT_PATTERN_ROWS) {
      const pName = `P${String(patSerial).padStart(2, '0')}`;
      const grid: PatternCellData[][] = Array.from({ length: MAX_CHANNELS }, () =>
        Array.from({ length: DEFAULT_PATTERN_ROWS }, () => ({
          note: '---',
          inst: '--',
          vol: '--',
          fx: [],
        }))
      );

      for (let r = 0; r < DEFAULT_PATTERN_ROWS; r++) {
        const srcRow = baseRow + r;
        if (srcRow >= srcPat.rows) break;
        const rowCells = srcPat.cells[srcRow];
        for (let ch = 0; ch < used; ch++) {
          const c = rowCells[ch];
          if (!c) continue;
          const noteStr = formatItNote(c.note);
          const instStr = c.inst > 0 ? c.inst.toString(16).toUpperCase().padStart(2, '0') : '--';
          let volStr = '--';
          if (c.volPan >= 0 && c.volPan <= 64) {
            volStr = Math.round((c.volPan / 64) * 127)
              .toString(16)
              .toUpperCase()
              .padStart(2, '0');
          } else if (c.volPan >= 128 && c.volPan <= 192) {
            volStr = `P${Math.round(((c.volPan - 128) / 64) * 15)
              .toString(16)
              .toUpperCase()}`;
          }
          const fx: string[] = [];
          if (c.cmd > 0) {
            fx.push(formatItEffect(c.cmd, c.param));
          }
          grid[ch][r] = { note: noteStr, inst: instStr, vol: volStr, fx };
        }
      }

      patterns[pName] = grid;
      patternOrder.push(pName);
      patSerial++;
    }
  }

  return { patterns, patternOrder, channels };
}

export function buildSerializableItPayload(mod: ParsedItModule): SerializableItPayload {
  return {
    title: mod.title,
    flags: mod.flags,
    globalVol: mod.globalVol,
    mixVol: mod.mixVol,
    initialSpeed: mod.initialSpeed,
    initialTempo: mod.initialTempo,
    panSep: mod.panSep,
    channelPan: mod.channelPan,
    channelVol: mod.channelVol,
    orders: mod.orders,
    instruments: mod.instruments,
    samples: mod.samples,
    patterns: mod.patterns.map((p) => {
      const events: Array<[number, number, number, number, number, number, number]> = [];
      for (let r = 0; r < p.rows; r++) {
        for (let ch = 0; ch < 64; ch++) {
          const c = p.cells[r]?.[ch];
          if (!c) continue;
          if (c.note !== -1 || c.inst !== 0 || c.volPan !== -1 || c.cmd !== 0) {
            events.push([r, ch, c.note, c.inst, c.volPan, c.cmd, c.param]);
          }
        }
      }
      return { index: p.index, rows: p.rows, events };
    }),
    durationSeconds: mod.durationSeconds,
  };
}

/**
 * Generates a real playable Impulse Tracker (.it) binary file from Aria48 tracker patterns & channels.
 */
export function generateImpulseTrackerItBuffer(
  songName: string,
  bpm: number,
  channels: Channel[],
  patterns: Record<string, PatternCellData[][]>,
  patternOrder: string[]
): Uint8Array {
  const activeChannels = channels.filter((c) => c.enabled);
  const chanCount = Math.max(4, Math.min(64, activeChannels.length || 8));
  const patIds = patternOrder.filter((id) => Boolean(patterns[id]));
  if (patIds.length === 0 && Object.keys(patterns).length > 0) {
    patIds.push(Object.keys(patterns)[0]);
  }
  const patCount = Math.max(1, patIds.length);
  const smpCount = 1; // 1 clean synthesized triangle/saw hybrid waveform sample at 8363 Hz C5

  // Build 64-sample crisp chiptune wave for Sample 1
  const waveLen = 64;
  const waveData = new Uint8Array(waveLen * 2);
  const waveDv = new DataView(waveData.buffer);
  for (let i = 0; i < waveLen; i++) {
    const phase = i / waveLen;
    const saw = 2 * phase - 1;
    const pulse = phase < 0.5 ? 0.8 : -0.8;
    const s16 = Math.round(((saw * 0.55 + pulse * 0.45) * 26000));
    waveDv.setInt16(i * 2, s16, true);
  }

  // Pack patterns
  const packedPatterns: Uint8Array[] = [];
  for (let p = 0; p < patCount; p++) {
    const grid = patterns[patIds[p]] || [];
    const bytes: number[] = [];
    for (let r = 0; r < DEFAULT_PATTERN_ROWS; r++) {
      for (let ch = 0; ch < chanCount; ch++) {
        const cell = grid[ch]?.[r];
        if (!cell) continue;
        let noteByte = -1;
        if (cell.note === '===' || cell.note === 'OFF') noteByte = 255;
        else if (cell.note === '^^^') noteByte = 254;
        else if (cell.note && cell.note !== '---') {
          const m = parseNoteNameToMidi(cell.note);
          if (m !== null && m >= 0 && m < 120) noteByte = m;
        }
        const instByte = cell.inst && cell.inst !== '--' ? Math.max(1, parseInt(cell.inst, 16) || 1) : 0;
        const volByte =
          cell.vol && cell.vol !== '--'
            ? Math.min(64, Math.round((parseInt(cell.vol, 16) / 127) * 64))
            : -1;

        let cmd = 0;
        let param = 0;
        const fx0 = cell.fx?.[0];
        if (fx0 && fx0.length >= 3 && fx0 !== '----') {
          const code = fx0.charCodeAt(0);
          if (code >= 65 && code <= 90) {
            cmd = code - 64;
            param = parseInt(fx0.slice(1, 3), 16) || 0;
          }
        }

        if (noteByte < 0 && instByte === 0 && volByte < 0 && cmd === 0) continue;

        let mask = 0;
        if (noteByte >= 0) mask |= 0x01;
        if (instByte > 0) mask |= 0x02;
        if (volByte >= 0) mask |= 0x04;
        if (cmd > 0) mask |= 0x08;

        bytes.push(((ch + 1) & 63) | 0x80);
        bytes.push(mask);
        if (mask & 0x01) bytes.push(noteByte & 0xff);
        if (mask & 0x02) bytes.push(instByte & 0xff);
        if (mask & 0x04) bytes.push(volByte & 0xff);
        if (mask & 0x08) {
          bytes.push(cmd & 0xff);
          bytes.push(param & 0xff);
        }
      }
      bytes.push(0); // end of row
    }

    const patBuf = new Uint8Array(8 + bytes.length);
    const pdv = new DataView(patBuf.buffer);
    pdv.setUint16(0, bytes.length, true);
    pdv.setUint16(2, DEFAULT_PATTERN_ROWS, true);
    patBuf.set(bytes, 8);
    packedPatterns.push(patBuf);
  }

  const ordCount = patCount + 1; // +1 for 0xFF end marker
  const headerSize = 0xc0;
  const tablesOffset = headerSize + ordCount;
  const smpHdrOffset = tablesOffset + smpCount * 4 + patCount * 4;
  const patStartOffset = smpHdrOffset + 0x50;

  const patOffsets: number[] = [];
  let cursor = patStartOffset;
  for (const pp of packedPatterns) {
    patOffsets.push(cursor);
    cursor += pp.length;
  }
  const smpDataOffset = cursor;
  const totalSize = smpDataOffset + waveData.length;

  const out = new Uint8Array(totalSize);
  const dv = new DataView(out.buffer);

  // Header "IMPM"
  out.set([0x49, 0x4d, 0x50, 0x4d], 0);
  const titleEnc = new TextEncoder().encode((songName || 'Aria48 Export').slice(0, 25));
  out.set(titleEnc, 4);
  dv.setUint16(0x20, ordCount, true);
  dv.setUint16(0x22, 0, true); // insNum = 0 (sample mode)
  dv.setUint16(0x24, smpCount, true);
  dv.setUint16(0x26, patCount, true);
  dv.setUint16(0x28, 0x0214, true); // cwtv IT 2.14
  dv.setUint16(0x2a, 0x0214, true); // cmwt
  dv.setUint16(0x2c, 0x0009, true); // stereo + linear slides
  dv.setUint16(0x2e, 0x0000, true);
  out[0x30] = 128; // globalVol
  out[0x31] = 64; // mixVol
  out[0x32] = 6; // initialSpeed
  out[0x33] = Math.max(32, Math.min(255, Math.round(bpm || 125)));
  out[0x34] = 128; // panSep

  for (let i = 0; i < 64; i++) {
    const chCfg = channels[i];
    if (chCfg && chCfg.enabled) {
      const p = Math.max(0, Math.min(64, Math.round(((chCfg.pan + 100) / 200) * 64)));
      out[0x40 + i] = chCfg.mute ? p | 0x80 : p;
      out[0x80 + i] = Math.max(0, Math.min(64, Math.round((chCfg.volume / 100) * 64)));
    } else {
      out[0x40 + i] = 0xa0; // disabled
      out[0x80 + i] = 64;
    }
  }

  for (let i = 0; i < patCount; i++) out[headerSize + i] = i;
  out[headerSize + patCount] = 0xff;

  dv.setUint32(tablesOffset, smpHdrOffset, true);
  for (let i = 0; i < patCount; i++) {
    dv.setUint32(tablesOffset + 4 + i * 4, patOffsets[i], true);
  }

  // IMPS Sample 1 header
  out.set([0x49, 0x4d, 0x50, 0x53], smpHdrOffset);
  out.set(new TextEncoder().encode('AriaWave'), smpHdrOffset + 0x14);
  out[smpHdrOffset + 0x11] = 64; // gvl
  out[smpHdrOffset + 0x12] = 0x13; // sample present + 16-bit + loop
  out[smpHdrOffset + 0x13] = 64; // vol
  out[smpHdrOffset + 0x2e] = 0x01; // signed 16-bit PCM
  out[smpHdrOffset + 0x2f] = 32;
  dv.setUint32(smpHdrOffset + 0x30, waveLen, true);
  dv.setUint32(smpHdrOffset + 0x34, 0, true);
  dv.setUint32(smpHdrOffset + 0x38, waveLen, true);
  dv.setUint32(smpHdrOffset + 0x3c, 8363 * 2, true); // C5 tuned ~440Hz A4 at 64 samples
  dv.setUint32(smpHdrOffset + 0x48, smpDataOffset, true);

  for (let i = 0; i < patCount; i++) {
    out.set(packedPatterns[i], patOffsets[i]);
  }
  out.set(waveData, smpDataOffset);

  return out;
}
