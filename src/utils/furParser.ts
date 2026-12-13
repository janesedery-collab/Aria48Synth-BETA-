/**
 * furParser.ts
 * Synchronous RFC 1950/1951 Zlib Inflate + Full Furnace Tracker (`.fur`) Binary Parser.
 * Supports classic `INFO` (versions < 240), modern `INF2` + `SNG2` (versions >= 240),
 * `PATN` (with `0x20`/`0x40` extended effect masks), `PATR`, `SMP2`, `WAVE`, and `INS2`.
 */

import { EMPTY_TRACKER_CELL } from '../types';

export interface FurChipSystemDef {
  fileSysId: number;
  code: string;
  name: string;
  channels: number;
  defaultClockHz: number;
  cores: string[];
  category: 'FM' | 'PSG' | 'SID' | 'Wavetable' | 'Sample/PCM' | 'Nintendo';
}

export const FURNACE_FILE_SYSTEM_MAP: Record<number, FurChipSystemDef[]> = {
  0x01: [{ fileSysId: 0x01, code: 'YMU759', name: 'Yamaha YMU759 (MA-2)', channels: 17, defaultClockHz: 8000000, cores: ['ymfm'], category: 'FM' }],
  0x02: [
    { fileSysId: 0x83, code: 'YM2612', name: 'Sega Genesis YM2612 (OPN2)', channels: 6, defaultClockHz: 7670454, cores: ['Nuked-OPN2', 'ymfm'], category: 'FM' },
    { fileSysId: 0x03, code: 'SN76489', name: 'TI SN76489 / Sega PSG', channels: 4, defaultClockHz: 3579545, cores: ['MAME-SN76496', 'Nuked-PSG'], category: 'PSG' },
  ],
  0x42: [
    { fileSysId: 0xa0, code: 'YM2612', name: 'YM2612 Extended Ch2 (OPN2)', channels: 9, defaultClockHz: 7670454, cores: ['Nuked-OPN2', 'ymfm'], category: 'FM' },
    { fileSysId: 0x03, code: 'SN76489', name: 'TI SN76489 / Sega PSG', channels: 4, defaultClockHz: 3579545, cores: ['MAME-SN76496', 'Nuked-PSG'], category: 'PSG' },
  ],
  0x03: [{ fileSysId: 0x03, code: 'SN76489', name: 'TI SN76489 / Sega PSG', channels: 4, defaultClockHz: 3579545, cores: ['MAME-SN76496', 'Nuked-PSG'], category: 'PSG' }],
  0x04: [{ fileSysId: 0x04, code: 'DMG', name: 'Game Boy DMG-01', channels: 4, defaultClockHz: 4194304, cores: ['SameBoy', 'Gambatte'], category: 'Nintendo' }],
  0x05: [{ fileSysId: 0x05, code: 'HuC6280', name: 'PC Engine HuC6280', channels: 6, defaultClockHz: 3579545, cores: ['Mednafen-HuC', 'Furnace-HuC'], category: 'Wavetable' }],
  0x06: [{ fileSysId: 0x06, code: 'RP2A03', name: 'NES 2A03 APU', channels: 5, defaultClockHz: 1789773, cores: ['NSFPlay', 'puNES'], category: 'Nintendo' }],
  0x07: [{ fileSysId: 0x07, code: 'SID6581', name: 'C64 SID (MOS 6581)', channels: 3, defaultClockHz: 985248, cores: ['reSIDfp', 'reSID'], category: 'SID' }],
  0x47: [{ fileSysId: 0x47, code: 'SID8580', name: 'C64 SID (MOS 8580)', channels: 3, defaultClockHz: 985248, cores: ['reSIDfp', 'reSID'], category: 'SID' }],
  0x08: [
    { fileSysId: 0x82, code: 'YM2151', name: 'Arcade Yamaha YM2151 (OPM)', channels: 8, defaultClockHz: 3579545, cores: ['ymfm', 'Nuked-OPM'], category: 'FM' },
    { fileSysId: 0x9b, code: 'SegaPCM', name: 'SegaPCM (16ch)', channels: 16, defaultClockHz: 4000000, cores: ['Furnace-PCM'], category: 'Sample/PCM' },
  ],
  0x80: [{ fileSysId: 0x80, code: 'AY8910', name: 'AY-3-8910 / YM2149F PSG', channels: 3, defaultClockHz: 1750000, cores: ['Furnace-AY', 'MAME-AY'], category: 'PSG' }],
  0x81: [{ fileSysId: 0x81, code: 'AMIGA', name: 'Commodore Amiga Paula', channels: 4, defaultClockHz: 3546895, cores: ['Furnace-Paula'], category: 'Sample/PCM' }],
  0x82: [{ fileSysId: 0x82, code: 'YM2151', name: 'Arcade Yamaha YM2151 (OPM)', channels: 8, defaultClockHz: 3579545, cores: ['ymfm', 'Nuked-OPM'], category: 'FM' }],
  0x83: [{ fileSysId: 0x83, code: 'YM2612', name: 'Sega Genesis YM2612 (OPN2)', channels: 6, defaultClockHz: 7670454, cores: ['Nuked-OPN2', 'ymfm'], category: 'FM' }],
  0x84: [{ fileSysId: 0x84, code: 'TIA', name: 'Atari 2600 TIA', channels: 2, defaultClockHz: 3579545, cores: ['Furnace-TIA'], category: 'PSG' }],
  0x85: [{ fileSysId: 0x85, code: 'VIC20', name: 'Commodore VIC-20', channels: 4, defaultClockHz: 1108405, cores: ['Furnace-VIC'], category: 'PSG' }],
  0x86: [{ fileSysId: 0x86, code: 'PET', name: 'Commodore PET CB2', channels: 1, defaultClockHz: 1000000, cores: ['Furnace-PET'], category: 'PSG' }],
  0x87: [{ fileSysId: 0x87, code: 'SPC700', name: 'SNES SPC700 (S-DSP)', channels: 8, defaultClockHz: 1024000, cores: ['snes_spc (blargg)'], category: 'Sample/PCM' }],
  0x88: [{ fileSysId: 0x88, code: 'VRC6', name: 'Konami VRC6 (NES)', channels: 3, defaultClockHz: 1789773, cores: ['NSFPlay', 'VRC6-Ref'], category: 'Nintendo' }],
  0x89: [{ fileSysId: 0x89, code: 'OPLL', name: 'Yamaha YM2413 (OPLL)', channels: 9, defaultClockHz: 3579545, cores: ['ymfm', 'Nuked-OPLL'], category: 'FM' }],
  0x8a: [{ fileSysId: 0x8a, code: 'FDS', name: 'Famicom Disk System (FDS)', channels: 1, defaultClockHz: 1789773, cores: ['NSFPlay', 'puNES'], category: 'Wavetable' }],
  0x8b: [{ fileSysId: 0x8b, code: 'MMC5', name: 'Nintendo MMC5 (NES)', channels: 3, defaultClockHz: 1789773, cores: ['NSFPlay'], category: 'Nintendo' }],
  0x8c: [{ fileSysId: 0x8c, code: 'N163', name: 'Namco 163 (N163)', channels: 8, defaultClockHz: 1789773, cores: ['NSFPlay'], category: 'Wavetable' }],
  0x8d: [{ fileSysId: 0x8d, code: 'YM2203', name: 'Yamaha YM2203 (OPN)', channels: 6, defaultClockHz: 3579545, cores: ['ymfm'], category: 'FM' }],
  0x8e: [{ fileSysId: 0x8e, code: 'YM2608', name: 'Yamaha YM2608 (OPNA)', channels: 16, defaultClockHz: 8000000, cores: ['ymfm'], category: 'FM' }],
  0x8f: [{ fileSysId: 0x8f, code: 'OPL', name: 'Yamaha YM3526 (OPL)', channels: 9, defaultClockHz: 3579545, cores: ['ymfm'], category: 'FM' }],
  0x90: [{ fileSysId: 0x90, code: 'OPL2', name: 'Yamaha YM3812 (OPL2)', channels: 9, defaultClockHz: 3579545, cores: ['ymfm'], category: 'FM' }],
  0x91: [{ fileSysId: 0x91, code: 'OPL3', name: 'Yamaha YMF262 (OPL3)', channels: 18, defaultClockHz: 14318180, cores: ['ymfm', 'Nuked-OPL3'], category: 'FM' }],
  0x92: [{ fileSysId: 0x92, code: 'MULTIPCM', name: 'Sega MultiPCM', channels: 28, defaultClockHz: 8000000, cores: ['Furnace-PCM'], category: 'Sample/PCM' }],
  0x93: [{ fileSysId: 0x93, code: 'PCSPKR', name: 'Intel 8253 PC Speaker', channels: 1, defaultClockHz: 1193182, cores: ['Furnace-PCSpeaker'], category: 'PSG' }],
  0x94: [{ fileSysId: 0x94, code: 'POKEY', name: 'Atari 8-bit POKEY', channels: 4, defaultClockHz: 1789773, cores: ['ASAP', 'mzpokeysnd'], category: 'PSG' }],
  0x95: [{ fileSysId: 0x95, code: 'RF5C68', name: 'Ricoh RF5C68', channels: 8, defaultClockHz: 10000000, cores: ['Furnace-PCM'], category: 'Sample/PCM' }],
  0x96: [{ fileSysId: 0x96, code: 'SWAN', name: 'Bandai WonderSwan', channels: 4, defaultClockHz: 3072000, cores: ['Furnace-Swan'], category: 'Wavetable' }],
  0x97: [{ fileSysId: 0x97, code: 'SAA1099', name: 'Philips SAA1099', channels: 6, defaultClockHz: 8000000, cores: ['MAME-SAA'], category: 'PSG' }],
  0x98: [{ fileSysId: 0x98, code: 'OPZ', name: 'Yamaha YM2414 (OPZ)', channels: 8, defaultClockHz: 3579545, cores: ['ymfm'], category: 'FM' }],
  0x99: [{ fileSysId: 0x99, code: 'POKEMINI', name: 'Pokemon Mini', channels: 1, defaultClockHz: 4000000, cores: ['Furnace-PSG'], category: 'PSG' }],
  0x9a: [{ fileSysId: 0x9a, code: 'AY8930', name: 'Microchip AY8930', channels: 3, defaultClockHz: 2000000, cores: ['Furnace-AY'], category: 'PSG' }],
  0x9b: [{ fileSysId: 0x9b, code: 'SegaPCM', name: 'SegaPCM', channels: 16, defaultClockHz: 4000000, cores: ['Furnace-PCM'], category: 'Sample/PCM' }],
  0x9c: [{ fileSysId: 0x9c, code: 'VBOY', name: 'Virtual Boy VSU', channels: 6, defaultClockHz: 5000000, cores: ['Mednafen-VSU'], category: 'Wavetable' }],
  0x9d: [{ fileSysId: 0x9d, code: 'VRC7', name: 'Konami VRC7 (OPLL FM)', channels: 6, defaultClockHz: 3579545, cores: ['ymfm', 'Nuked-OPLL'], category: 'FM' }],
  0x9e: [{ fileSysId: 0x9e, code: 'YM2610B', name: 'Yamaha YM2610B (OPNB2)', channels: 16, defaultClockHz: 8000000, cores: ['ymfm'], category: 'FM' }],
  0x9f: [{ fileSysId: 0x9f, code: 'SFX', name: 'ZX Spectrum Beeper (SFX)', channels: 6, defaultClockHz: 3500000, cores: ['Furnace-PSG'], category: 'PSG' }],
  0xa0: [{ fileSysId: 0xa0, code: 'YM2612', name: 'YM2612 Extended Ch2 (OPN2)', channels: 9, defaultClockHz: 7670454, cores: ['Nuked-OPN2', 'ymfm'], category: 'FM' }],
  0xa1: [{ fileSysId: 0xa1, code: 'SCC', name: 'Konami SCC (K051649)', channels: 5, defaultClockHz: 1789773, cores: ['Furnace-SCC'], category: 'Wavetable' }],
  0xa2: [{ fileSysId: 0xa2, code: 'OPL', name: 'YM3526 OPL (Drums)', channels: 11, defaultClockHz: 3579545, cores: ['ymfm'], category: 'FM' }],
  0xa3: [{ fileSysId: 0xa3, code: 'OPL2', name: 'YM3812 OPL2 (Drums)', channels: 11, defaultClockHz: 3579545, cores: ['ymfm'], category: 'FM' }],
  0xa4: [{ fileSysId: 0xa4, code: 'OPL3', name: 'YMF262 OPL3 (Drums)', channels: 20, defaultClockHz: 14318180, cores: ['ymfm'], category: 'FM' }],
  0xa5: [{ fileSysId: 0xa5, code: 'YM2610', name: 'Neo Geo YM2610 (OPNB)', channels: 14, defaultClockHz: 8000000, cores: ['ymfm'], category: 'FM' }],
  0xa6: [{ fileSysId: 0xa6, code: 'YM2610', name: 'YM2610 Extended (OPNB)', channels: 17, defaultClockHz: 8000000, cores: ['ymfm'], category: 'FM' }],
  0xa7: [{ fileSysId: 0xa7, code: 'SCC+', name: 'Konami SCC+ (K052539)', channels: 5, defaultClockHz: 1789773, cores: ['Furnace-SCC'], category: 'Wavetable' }],
  0xa8: [{ fileSysId: 0xa8, code: 'C140', name: 'Namco C140', channels: 24, defaultClockHz: 44100, cores: ['Furnace-PCM'], category: 'Sample/PCM' }],
  0xa9: [{ fileSysId: 0xa9, code: 'QSOUND', name: 'Capcom QSound', channels: 19, defaultClockHz: 4000000, cores: ['Furnace-PCM'], category: 'Sample/PCM' }],
  0xaa: [{ fileSysId: 0xaa, code: 'YM2612', name: 'YM2612 DualPCM', channels: 7, defaultClockHz: 7670454, cores: ['Nuked-OPN2', 'ymfm'], category: 'FM' }],
};

// RFC 1951 Inflate (synchronous pure-JS DEFLATE decoder for zlib-compressed .fur files)
const LEN_BASE = [
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31,
  35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258,
];
const LEN_EXTRA = [
  0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2,
  3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
];
const DIST_BASE = [
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193,
  257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
];
const DIST_EXTRA = [
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6,
  7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13,
];
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

interface HuffTable {
  counts: Int32Array;
  symbols: Int32Array;
}

function buildHuffTable(lengths: number[] | Uint8Array): HuffTable {
  const counts = new Int32Array(16);
  let maxLen = 0;
  for (let i = 0; i < lengths.length; i++) {
    const l = lengths[i];
    if (l > 0) {
      counts[l]++;
      if (l > maxLen) maxLen = l;
    }
  }
  const offsets = new Int32Array(16);
  let total = 0;
  for (let len = 1; len <= 15; len++) {
    offsets[len] = total;
    total += counts[len];
  }
  const symbols = new Int32Array(total);
  for (let sym = 0; sym < lengths.length; sym++) {
    const l = lengths[sym];
    if (l > 0) {
      symbols[offsets[l]++] = sym;
    }
  }
  return { counts, symbols };
}

const FIXED_LIT_TABLE = (() => {
  const lens = new Uint8Array(288);
  for (let i = 0; i <= 143; i++) lens[i] = 8;
  for (let i = 144; i <= 255; i++) lens[i] = 9;
  for (let i = 256; i <= 279; i++) lens[i] = 7;
  for (let i = 280; i <= 287; i++) lens[i] = 8;
  return buildHuffTable(lens);
})();

const FIXED_DIST_TABLE = (() => {
  const lens = new Uint8Array(32);
  lens.fill(5);
  return buildHuffTable(lens);
})();

export function isZlibHeader(u8: Uint8Array): boolean {
  if (u8.length < 6) return false;
  const cmf = u8[0];
  const flg = u8[1];
  return (cmf & 0x0f) === 8 && (cmf >> 4) <= 7 && (((cmf << 8) | flg) % 31 === 0);
}

export function inflateRawDeflateSync(src: Uint8Array): Uint8Array {
  let bytePos = 0;
  let bitBuf = 0;
  let bitCnt = 0;

  const ensureBits = (n: number) => {
    while (bitCnt < n) {
      const b = bytePos < src.length ? src[bytePos++] : 0;
      bitBuf |= b << bitCnt;
      bitCnt += 8;
    }
  };
  const readBits = (n: number): number => {
    if (n === 0) return 0;
    ensureBits(n);
    const val = bitBuf & ((1 << n) - 1);
    bitBuf >>>= n;
    bitCnt -= n;
    return val;
  };
  const decodeSym = (tbl: HuffTable): number => {
    let code = 0;
    let first = 0;
    let index = 0;
    for (let len = 1; len <= 15; len++) {
      ensureBits(1);
      code |= bitBuf & 1;
      bitBuf >>>= 1;
      bitCnt--;
      const count = tbl.counts[len];
      if (code - count < first) {
        return tbl.symbols[index + (code - first)];
      }
      index += count;
      first += count;
      first <<= 1;
      code <<= 1;
    }
    throw new Error('Invalid Huffman symbol in DEFLATE stream');
  };

  let out = new Uint8Array(Math.max(4096, src.length * 4));
  let outPos = 0;
  const ensureOut = (need: number) => {
    if (outPos + need <= out.length) return;
    let nextCap = out.length * 2;
    while (nextCap < outPos + need) nextCap *= 2;
    const grown = new Uint8Array(nextCap);
    grown.set(out.subarray(0, outPos));
    out = grown;
  };

  let bfinal = 0;
  do {
    bfinal = readBits(1);
    const btype = readBits(2);
    if (btype === 0) {
      bitBuf = 0;
      bitCnt = 0;
      if (bytePos + 4 > src.length) break;
      const len = src[bytePos] | (src[bytePos + 1] << 8);
      bytePos += 4; // skip len & nlen
      const avail = Math.min(len, src.length - bytePos);
      ensureOut(avail);
      out.set(src.subarray(bytePos, bytePos + avail), outPos);
      bytePos += avail;
      outPos += avail;
    } else if (btype === 1 || btype === 2) {
      let litTbl = FIXED_LIT_TABLE;
      let distTbl = FIXED_DIST_TABLE;
      if (btype === 2) {
        const hlit = readBits(5) + 257;
        const hdist = readBits(5) + 1;
        const hclen = readBits(4) + 4;
        const clLens = new Uint8Array(19);
        for (let i = 0; i < hclen; i++) {
          clLens[CL_ORDER[i]] = readBits(3);
        }
        const clTbl = buildHuffTable(clLens);
        const total = hlit + hdist;
        const allLens = new Uint8Array(total);
        let idx = 0;
        while (idx < total) {
          const sym = decodeSym(clTbl);
          if (sym < 16) {
            allLens[idx++] = sym;
          } else if (sym === 16) {
            const rep = 3 + readBits(2);
            const prev = idx > 0 ? allLens[idx - 1] : 0;
            for (let r = 0; r < rep && idx < total; r++) allLens[idx++] = prev;
          } else if (sym === 17) {
            const rep = 3 + readBits(3);
            for (let r = 0; r < rep && idx < total; r++) allLens[idx++] = 0;
          } else if (sym === 18) {
            const rep = 11 + readBits(7);
            for (let r = 0; r < rep && idx < total; r++) allLens[idx++] = 0;
          }
        }
        litTbl = buildHuffTable(allLens.subarray(0, hlit));
        distTbl = buildHuffTable(allLens.subarray(hlit, total));
      }

      while (true) {
        const sym = decodeSym(litTbl);
        if (sym < 256) {
          ensureOut(1);
          out[outPos++] = sym;
        } else if (sym === 256) {
          break;
        } else {
          const lIdx = sym - 257;
          if (lIdx < 0 || lIdx >= LEN_BASE.length) break;
          const length = LEN_BASE[lIdx] + readBits(LEN_EXTRA[lIdx]);
          const dSym = decodeSym(distTbl);
          if (dSym < 0 || dSym >= DIST_BASE.length) break;
          const dist = DIST_BASE[dSym] + readBits(DIST_EXTRA[dSym]);
          ensureOut(length);
          for (let k = 0; k < length; k++) {
            out[outPos] = outPos >= dist ? out[outPos - dist] : 0;
            outPos++;
          }
        }
      }
    } else {
      throw new Error(`Unsupported DEFLATE block type ${btype}`);
    }
  } while (!bfinal && bytePos <= src.length);

  return out.subarray(0, outPos);
}

export function decompressFurBufferSync(input: ArrayBuffer | Uint8Array): Uint8Array {
  const u8 = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (u8.length >= 16) {
    const hdr = String.fromCharCode(...u8.subarray(0, 15));
    if (hdr === '-Furnace module' || hdr === '-Furnace instr') {
      return u8;
    }
  }
  if (isZlibHeader(u8)) {
    const hasDict = (u8[1] & 0x20) !== 0;
    const deflateStart = hasDict ? 6 : 2;
    if (deflateStart < u8.length) {
      return inflateRawDeflateSync(u8.subarray(deflateStart));
    }
  }
  return u8;
}

const NOTE_NAMES = ['C-', 'C#', 'D-', 'D#', 'E-', 'F-', 'F#', 'G-', 'G#', 'A-', 'A#', 'B-'];

function readNullTermUtf8(u8: Uint8Array, start: number, maxEnd: number): { text: string; next: number } {
  let end = start;
  while (end < maxEnd && u8[end] !== 0) end++;
  const text = new TextDecoder('utf-8', { fatal: false }).decode(u8.subarray(start, end));
  return { text, next: Math.min(maxEnd, end + 1) };
}

function readTag4(u8: Uint8Array, off: number): string {
  return String.fromCharCode(u8[off], u8[off + 1], u8[off + 2], u8[off + 3]);
}

function isKnownFurnaceChunkTag(tag: string): boolean {
  return (
    tag === 'INST' ||
    tag === 'INS2' ||
    tag === 'WAVE' ||
    tag === 'SMPL' ||
    tag === 'SMP2' ||
    tag === 'PATR' ||
    tag === 'PATN' ||
    tag === 'SNG2' ||
    tag === 'FLAG' ||
    tag === 'CMNT'
  );
}

export interface FurParsedPatternCell {
  note: number; // 0..11, 100=off, -1=empty
  oct: number;
  ins: number;
  vol: number;
  fx: { id: number; val: number }[];
}

export interface FurParsedModuleSummary {
  raw: Uint8Array;
  version: number;
  title: string;
  author: string;
  bpm: number;
  ticksPerSec: number;
  speed1: number;
  speed2: number;
  patLen: number;
  ordersLen: number;
  totalChannels: number;
  systems: FurChipSystemDef[];
  chipNames: string[];
  ordersTable: Uint8Array[] | null;
  patternsMap: Map<string, (FurParsedPatternCell | undefined)[]>;
  trackerPatterns: any[][];
  duration: string;
  octaveRange: string;
}

export function parseFurModuleMetadataAndPatterns(
  input: ArrayBuffer | Uint8Array,
  fileName = 'song.fur'
): FurParsedModuleSummary {
  const raw = decompressFurBufferSync(input);
  const fallbackTitle = fileName.replace(/\.[^/.]+$/, '') || 'Furnace Module';

  let version = 0;
  let title = fallbackTitle;
  let author = '';
  let timeBase = 0;
  let speed1 = 6;
  let speed2 = 6;
  let hz = 60;
  let patLen = 64;
  let ordersLen = 1;
  let totalChannels = 0;
  const systems: FurChipSystemDef[] = [];
  const chipNames: string[] = [];
  let ordersTable: Uint8Array[] | null = null;

  const sig = raw.length >= 24 ? String.fromCharCode(...raw.subarray(0, 15)) : '';
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);

  if (sig === '-Furnace module') {
    version = view.getUint16(16, true);
    const infoPtr = view.getUint32(20, true);
    if (infoPtr > 0 && infoPtr + 16 < raw.length) {
      const infoTag = readTag4(raw, infoPtr);
      const infoSize = view.getUint32(infoPtr + 4, true);
      const infoEnd = Math.min(raw.length, infoPtr + 8 + infoSize);

      if (infoTag === 'INFO' && infoPtr + 48 < raw.length) {
        timeBase = Math.max(0, Math.min(8, raw[infoPtr + 8] || 0));
        speed1 = Math.max(1, raw[infoPtr + 9] || 6);
        speed2 = Math.max(1, raw[infoPtr + 10] || speed1);
        const hzRaw = view.getFloat32(infoPtr + 12, true);
        if (Number.isFinite(hzRaw) && hzRaw >= 10 && hzRaw <= 400) hz = hzRaw;
        patLen = Math.max(1, Math.min(256, view.getUint16(infoPtr + 16, true) || 64));
        ordersLen = Math.max(1, Math.min(256, view.getUint16(infoPtr + 18, true) || 1));

        const insCount = view.getUint16(infoPtr + 22, true);
        const waveCount = view.getUint16(infoPtr + 24, true);
        const sampleCount = view.getUint16(infoPtr + 26, true);
        const patternCount = view.getUint32(infoPtr + 28, true);

        for (let i = 0; i < 32 && infoPtr + 32 + i < raw.length; i++) {
          const sysId = raw[infoPtr + 32 + i];
          if (!sysId) break;
          const mapped = FURNACE_FILE_SYSTEM_MAP[sysId];
          if (mapped) {
            for (const sub of mapped) {
              systems.push(sub);
              chipNames.push(sub.name);
              totalChannels += sub.channels;
            }
          } else {
            systems.push({
              fileSysId: sysId,
              code: `CHIP_${sysId.toString(16).toUpperCase()}`,
              name: `Furnace Chip 0x${sysId.toString(16).toUpperCase()}`,
              channels: 4,
              defaultClockHz: 3579545,
              cores: ['Furnace'],
              category: 'PSG',
            });
            chipNames.push(`Chip 0x${sysId.toString(16).toUpperCase()}`);
            totalChannels += 4;
          }
        }

        if (infoEnd > infoPtr + 256) {
          const s1 = readNullTermUtf8(raw, infoPtr + 256, infoEnd);
          if (s1.text.trim()) title = s1.text.trim();
          const s2 = readNullTermUtf8(raw, s1.next, infoEnd);
          if (s2.text.trim()) author = s2.text.trim();
          const afterStrings = s2.next + (version >= 33 ? 4 : 0);

          const ptrCount = insCount + waveCount + sampleCount + patternCount;
          if (totalChannels > 0) {
            const neededOrderBytes = totalChannels * ordersLen;
            for (let shift = 0; shift <= 128; shift++) {
              const tableStart = afterStrings + shift;
              const ordersOff = tableStart + ptrCount * 4;
              if (ordersOff + neededOrderBytes > infoEnd) break;
              let firstValid = ptrCount === 0;
              let seenValid = false;
              for (let pi = 0; pi < Math.min(ptrCount, 32); pi++) {
                const cand = view.getUint32(tableStart + pi * 4, true);
                if (cand === 0) {
                  if (!seenValid) {
                    firstValid = false;
                    break;
                  }
                  continue;
                }
                if (cand >= 32 && cand + 4 <= raw.length) {
                  const tag = readTag4(raw, cand);
                  if (isKnownFurnaceChunkTag(tag)) {
                    seenValid = true;
                    firstValid = true;
                    continue;
                  }
                }
                firstValid = false;
                break;
              }
              if (ptrCount > 0 && !seenValid) firstValid = false;
              if (firstValid) {
                ordersTable = [];
                for (let ch = 0; ch < totalChannels; ch++) {
                  const rowOrd = new Uint8Array(ordersLen);
                  for (let o = 0; o < ordersLen; o++) {
                    rowOrd[o] = raw[ordersOff + ch * ordersLen + o];
                  }
                  ordersTable.push(rowOrd);
                }
                break;
              }
            }
          }
        }
      } else if (infoTag === 'INF2') {
        let p = infoPtr + 8;
        const nStr = readNullTermUtf8(raw, p, infoEnd);
        if (nStr.text.trim()) title = nStr.text.trim();
        p = nStr.next;
        const aStr = readNullTermUtf8(raw, p, infoEnd);
        if (aStr.text.trim()) author = aStr.text.trim();
        p = aStr.next;
        const strOffsets: number[] = [p];
        for (let k = 0; k < 10 && p < infoEnd; k++) {
          p = readNullTermUtf8(raw, p, infoEnd).next;
          strOffsets.push(p);
        }
        // Check string counts 10, 8, 6, 4 for valid tuning(f32)+autoSysName(u8)+masterVol(f32)+infCh(u16)+numChips(u16)
        let chipBlockStart = -1;
        for (const strCnt of [10, 8, 6, 4, 2]) {
          if (strCnt >= strOffsets.length) continue;
          const cand = strOffsets[strCnt];
          if (cand + 13 > infoEnd) continue;
          const candTuning = view.getFloat32(cand, true);
          const autoSys = raw[cand + 4];
          const candVol = view.getFloat32(cand + 5, true);
          const candCh = view.getUint16(cand + 9, true);
          const candChips = view.getUint16(cand + 11, true);
          if (
            Number.isFinite(candTuning) && candTuning >= 100 && candTuning <= 1000 &&
            (autoSys === 0 || autoSys === 1) &&
            Number.isFinite(candVol) && candVol >= 0 && candVol <= 16 &&
            candCh >= 1 && candCh <= 512 &&
            candChips >= 1 && candChips <= 32 &&
            cand + 13 + candChips * 16 <= infoEnd
          ) {
            chipBlockStart = cand + 9;
            break;
          }
        }
        if (chipBlockStart > 0 && chipBlockStart + 4 <= infoEnd) {
          p = chipBlockStart;
          const infChannels = view.getUint16(p, true);
          const numChips = view.getUint16(p + 2, true);
          p += 4;
          for (let ci = 0; ci < numChips && p + 16 <= infoEnd; ci++) {
            const chipId = view.getUint16(p, true);
            const chipCh = Math.max(1, view.getUint16(p + 2, true));
            p += 16; // chipId(2) + chipCh(2) + vol(4) + pan(4) + frontRear(4)
            const mapped = FURNACE_FILE_SYSTEM_MAP[chipId];
            if (mapped && mapped.length === 1) {
              systems.push({ ...mapped[0], channels: chipCh });
              chipNames.push(mapped[0].name);
            } else {
              systems.push({
                fileSysId: chipId,
                code: `CHIP_${chipId.toString(16).toUpperCase()}`,
                name: `Furnace Chip 0x${chipId.toString(16).toUpperCase()}`,
                channels: chipCh,
                defaultClockHz: 3579545,
                cores: ['Furnace'],
                category: 'PSG',
              });
              chipNames.push(`Chip 0x${chipId.toString(16).toUpperCase()}`);
            }
          }
          totalChannels = infChannels || systems.reduce((s, sys) => s + sys.channels, 0);
        }
      }
    }
  }

  // Fallback SNG2 scan (modern INF2 subsong 0 orders/timing)
  for (let off = 0; off + 44 < raw.length; off++) {
    if (raw[off] === 0x53 && raw[off + 1] === 0x4e && raw[off + 2] === 0x47 && raw[off + 3] === 0x32) {
      const size = view.getUint32(off + 4, true);
      if (size >= 36 && off + 8 + size <= raw.length) {
        const end = off + 8 + size;
        const hzRaw = view.getFloat32(off + 8, true);
        if (Number.isFinite(hzRaw) && hzRaw >= 10 && hzRaw <= 400) hz = hzRaw;
        timeBase = Math.max(0, Math.min(8, raw[off + 13] || 0));
        patLen = Math.max(1, Math.min(256, view.getUint16(off + 14, true) || 64));
        ordersLen = Math.max(1, Math.min(256, view.getUint16(off + 16, true) || 1));
        const speedsLen = Math.max(1, Math.min(16, raw[off + 24] || 1));
        speed1 = Math.max(1, raw[off + 25] || 6);
        speed2 = Math.max(1, speedsLen > 1 ? raw[off + 26] || speed1 : speed1);
        if (!ordersTable && totalChannels > 0) {
          let sp = off + 41;
          sp = readNullTermUtf8(raw, sp, end).next; // subsong name
          sp = readNullTermUtf8(raw, sp, end).next; // subsong comment
          if (sp + totalChannels * ordersLen <= end) {
            ordersTable = [];
            for (let ch = 0; ch < totalChannels; ch++) {
              const chOrd = new Uint8Array(ordersLen);
              for (let o = 0; o < ordersLen; o++) {
                chOrd[o] = raw[sp + ch * ordersLen + o];
              }
              ordersTable.push(chOrd);
            }
          }
        }
        break;
      }
    }
  }

  // Scan PATN / PATR patterns for tracker display
  const patternsMap = new Map<string, (FurParsedPatternCell | undefined)[]>();
  let maxSeenCh = 0;
  for (let off = 0; off + 16 < raw.length; off++) {
    if (raw[off] === 0x50 && raw[off + 1] === 0x41 && raw[off + 2] === 0x54 && (raw[off + 3] === 0x4e || raw[off + 3] === 0x52)) {
      const tag = readTag4(raw, off);
      const size = view.getUint32(off + 4, true);
      if (size > 8 && off + 8 + size <= raw.length) {
        const end = off + 8 + size;
        if (tag === 'PATN') {
          const subsong = raw[off + 8];
          if (subsong !== 0) {
            off = end - 1;
            continue;
          }
          const isWideCh = totalChannels >= 240;
          const ch = isWideCh ? view.getUint16(off + 9, true) : raw[off + 9];
          const patIdOff = isWideCh ? off + 11 : off + 10;
          const patId = view.getUint16(patIdOff, true);
          let p = patIdOff + 2;
          while (p < end && raw[p] !== 0) p++;
          p++;
          const rows: (FurParsedPatternCell | undefined)[] = [];
          let row = 0;
          while (p < end && row < patLen) {
            const flag = raw[p++];
            if (flag === 0xff) break;
            if ((flag & 0x80) !== 0) {
              row += 2 + (flag & 0x7f);
              continue;
            }
            if (flag === 0x00) {
              row++;
              continue;
            }
            const eff03Mask = (flag & 0x20) !== 0 && p < end ? raw[p++] : 0;
            const eff47Mask = (flag & 0x40) !== 0 && p < end ? raw[p++] : 0;

            let note = -1;
            let oct = 0;
            let ins = -1;
            let vol = -1;
            if ((flag & 0x01) !== 0 && p < end) {
              const rawNote = raw[p++];
              if (rawNote >= 180 && rawNote <= 182) {
                note = 100;
              } else if (rawNote > 0 && rawNote < 180) {
                const midi = rawNote - 48;
                note = ((midi % 12) + 12) % 12;
                oct = Math.floor(midi / 12) - 1;
              }
            }
            if ((flag & 0x02) !== 0 && p < end) ins = raw[p++];
            if ((flag & 0x04) !== 0 && p < end) vol = raw[p++];

            const fx: { id: number; val: number }[] = [];
            if ((flag & 0x20) !== 0) {
              for (let j = 0; j < 4; j++) {
                const hasId = (eff03Mask & (1 << (j * 2))) !== 0;
                const hasVal = (eff03Mask & (1 << (j * 2 + 1))) !== 0;
                const id = hasId && p < end ? raw[p++] : -1;
                const val = hasVal && p < end ? raw[p++] : -1;
                if (id >= 0 || val >= 0) fx.push({ id: id >= 0 ? id : 0, val: val >= 0 ? val : 0 });
              }
            } else {
              const hasId = (flag & 0x08) !== 0;
              const hasVal = (flag & 0x10) !== 0;
              if (hasId || hasVal) {
                const id = hasId && p < end ? raw[p++] : 0;
                const val = hasVal && p < end ? raw[p++] : 0;
                fx.push({ id, val });
              }
            }
            if ((flag & 0x40) !== 0) {
              for (let j = 0; j < 4; j++) {
                const hasId = (eff47Mask & (1 << (j * 2))) !== 0;
                const hasVal = (eff47Mask & (1 << (j * 2 + 1))) !== 0;
                const id = hasId && p < end ? raw[p++] : -1;
                const val = hasVal && p < end ? raw[p++] : -1;
                if (id >= 0 || val >= 0) fx.push({ id: id >= 0 ? id : 0, val: val >= 0 ? val : 0 });
              }
            }
            rows[row] = { note, oct, ins, vol, fx };
            row++;
          }
          patternsMap.set(`${ch}:${patId}`, rows);
          if (ch + 1 > maxSeenCh) maxSeenCh = ch + 1;
        } else if (tag === 'PATR') {
          const ch = view.getUint16(off + 8, true);
          const patId = view.getUint16(off + 10, true);
          let headerBytes = 8;
          if ((size - 8) < patLen * 8 || ((size - 8) % (patLen * 4) !== 0 && (size - 4) % (patLen * 4) === 0)) {
            headerBytes = 4;
          }
          const rowShorts = Math.max(4, Math.floor((size - headerBytes) / Math.max(1, patLen * 2)));
          const fxCols = Math.max(0, Math.floor((rowShorts - 4) / 2));
          const rowByteStride = rowShorts * 2;
          const rows: (FurParsedPatternCell | undefined)[] = [];
          let p = off + 8 + headerBytes;
          for (let r = 0; r < patLen && p + 8 <= end; r++, p += rowByteStride) {
            let note = view.getInt16(p, true);
            let oct = view.getInt16(p + 2, true);
            const ins = view.getInt16(p + 4, true);
            const vol = view.getInt16(p + 6, true);
            const fx: { id: number; val: number }[] = [];
            for (let fi = 0; fi < fxCols && p + 10 + fi * 4 < end; fi++) {
              const id = view.getInt16(p + 8 + fi * 4, true);
              const val = view.getInt16(p + 10 + fi * 4, true);
              if (id >= 0) fx.push({ id: id & 0xff, val: val & 0xff });
            }
            if (note === 0 && oct === 0 && ins < 0 && vol < 0 && fx.length === 0) continue;
            if (note >= 100) {
              note = 100;
            } else if (note === 12) {
              note = 0;
              oct += 1;
            } else if (note === 0 && oct === 0) {
              note = -1;
            } else if (note < 0 || note > 12) {
              note = -1;
            }
            rows[r] = { note, oct, ins, vol, fx };
          }
          patternsMap.set(`${ch}:${patId}`, rows);
          if (ch + 1 > maxSeenCh) maxSeenCh = ch + 1;
        }
        off = end - 1;
      }
    }
  }

  const finalChannels = Math.max(1, Math.min(48, totalChannels || maxSeenCh || 8));
  const avgSpeed = Math.max(1, (speed1 + speed2) * 0.5);
  const ticksPerSec = hz / (timeBase + 1);
  const bpm = Math.max(40, Math.min(300, Math.round((15 * hz) / (avgSpeed * (timeBase + 1)))));
  const totalSec = Math.max(1, Math.round((ordersLen * patLen * avgSpeed) / Math.max(10, ticksPerSec)));
  const duration = `${Math.floor(totalSec / 60)}:${(totalSec % 60).toString().padStart(2, '0')}`;

  // Convert parsed Furnace patterns into Aria 48 tracker pattern pages
  const trackerPatterns: any[][] = [];
  let minMidi = 999;
  let maxMidi = -1;

  for (let ord = 0; ord < ordersLen; ord++) {
    const page: any[] = [];
    for (let r = 0; r < patLen; r++) {
      const rowObj: any = {};
      for (let c = 1; c <= finalChannels; c++) {
        const ch0 = c - 1;
        const patId = ordersTable && ordersTable[ch0] ? ordersTable[ch0][ord] : ord;
        const srcRows = patternsMap.get(`${ch0}:${patId}`) || patternsMap.get(`${ch0}:0`);
        const cell = srcRows?.[r];
        if (!cell) {
          rowObj[c] = EMPTY_TRACKER_CELL;
          continue;
        }
        let noteStr = '---';
        if (cell.note >= 100) {
          noteStr = '===';
        } else if (cell.note >= 0 && cell.note < 12) {
          const midi = Math.max(0, Math.min(127, (cell.oct + 1) * 12 + cell.note));
          if (midi < minMidi) minMidi = midi;
          if (midi > maxMidi) maxMidi = midi;
          const clampedOct = Math.max(0, Math.min(8, cell.oct));
          noteStr = `${NOTE_NAMES[cell.note]}${clampedOct}`;
        }
        const instStr = cell.ins >= 0 ? (cell.ins & 0xff).toString(16).toUpperCase().padStart(2, '0') : '..';
        const volStr = cell.vol >= 0 ? (cell.vol & 0xff).toString(16).toUpperCase().padStart(2, '0') : '..';
        const fx0 = cell.fx[0];
        const delayStr = fx0
          ? `${(fx0.id & 0x0f).toString(16).toUpperCase()}${(fx0.val & 0xff).toString(16).toUpperCase().padStart(2, '0')}`
          : '000';
        rowObj[c] = { note: noteStr, inst: instStr, vol: volStr, delay: delayStr };
      }
      page.push(rowObj);
    }
    trackerPatterns.push(page);
  }

  let octaveRange = 'N/A';
  if (minMidi <= 127 && maxMidi >= 0) {
    const fmt = (m: number) => `${NOTE_NAMES[m % 12]}${Math.max(0, Math.floor(m / 12) - 1)}`;
    octaveRange = `${fmt(minMidi)} - ${fmt(maxMidi)}`;
  }

  return {
    raw,
    version,
    title,
    author,
    bpm,
    ticksPerSec,
    speed1,
    speed2,
    patLen,
    ordersLen,
    totalChannels: finalChannels,
    systems,
    chipNames,
    ordersTable,
    patternsMap,
    trackerPatterns,
    duration,
    octaveRange,
  };
}
