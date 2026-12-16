/**
 * src/engines/nsfPlayer.ts
 * Self-contained 6502 CPU + NES 2A03 APU emulator for real NSF (.nsf) playback.
 * Supports NESM v1/v2 headers, 4KB PRG bankswitching ($5FF8-$5FFF),
 * Pulse 1/2 (with duty, envelope, sweep), Triangle, Noise (15-bit LFSR),
 * and DMC/DPCM reading directly from emulated 6502 memory.
 */

import { NsfExpansionChips } from './nsfExpansions';

export interface NsfHeaderInfo {
  valid: boolean;
  version: number;
  totalSongs: number;
  startingSong: number;
  loadAddr: number;
  initAddr: number;
  playAddr: number;
  title: string;
  author: string;
  copyright: string;
  ntscSpeedUs: number;
  palSpeedUs: number;
  pal: boolean;
  expansionByte: number;
  bankswitchInit: number[];
  usesBankswitch: boolean;
}

export interface NsfDpcmSlotInfo {
  addr: number;
  length: number;
  rateIdx: number;
  hz: number;
  loop: boolean;
  hits: number;
  active: boolean;
  lastHitTime: number;
  overrideName: string | null;
}

export interface NsfPlaybackState {
  active: boolean;
  playing: boolean;
  songIndex: number;
  totalSongs: number;
  elapsedSec: number;
  activeNotes: number[]; // [pulse1, pulse2, tri, noise, dmcm] MIDI notes or -1
  dpcmSlots: NsfDpcmSlotInfo[];
  error: string | null;
}

export interface NsfAnalyzedChannelNote {
  time: number;
  midiNote: number;
  volume: number;
}

export interface NsfAnalyzedTimeline {
  songIndex: number;
  framesPerRow: number;
  bpm: number;
  beatLength: number;
  patternLength: number;
  frameCount: number;
  totalSeconds: number;
  loopFrame: number;
  channelNotes: NsfAnalyzedChannelNote[][];
  orderMatrix: number[][];
  channelPatterns: Map<number, NsfAnalyzedChannelNote[]>[];
}

const DUTY_TABLE: number[][] = [
  [0, 1, 0, 0, 0, 0, 0, 0], // 12.5%
  [0, 1, 1, 0, 0, 0, 0, 0], // 25%
  [0, 1, 1, 1, 1, 0, 0, 0], // 50%
  [1, 0, 0, 1, 1, 1, 1, 1], // 75% (negated 25%)
];

const TRI_TABLE: number[] = [
  15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0,
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
];

const LENGTH_TABLE: number[] = [
  10, 254, 20, 2, 40, 4, 80, 6, 160, 8, 60, 10, 14, 12, 26, 14,
  12, 16, 24, 18, 48, 20, 96, 22, 192, 24, 72, 26, 16, 28, 32, 30,
];

const NOISE_PERIOD_NTSC: number[] = [
  4, 8, 16, 32, 64, 96, 128, 160, 202, 254, 380, 508, 762, 1016, 2034, 4068,
];

const NOISE_PERIOD_PAL: number[] = [
  4, 8, 14, 30, 60, 88, 118, 148, 188, 236, 354, 472, 708, 944, 1890, 3778,
];

const DMC_PERIOD_NTSC: number[] = [
  428, 380, 340, 320, 286, 254, 226, 214, 190, 160, 142, 128, 106, 84, 72, 54,
];

const DMC_PERIOD_PAL: number[] = [
  398, 354, 316, 298, 276, 236, 210, 198, 176, 148, 132, 118, 96, 78, 66, 50,
];

const NTSC_CPU_HZ = 1789773;
const PAL_CPU_HZ = 1662607;

function hzToMidi(hz: number): number {
  if (!Number.isFinite(hz) || hz < 20 || hz > 14000) return -1;
  const m = Math.round(69 + 12 * Math.log2(hz / 440));
  return m >= 0 && m <= 127 ? m : -1;
}

export function parseNsfHeader(buffer: ArrayBuffer): NsfHeaderInfo {
  const bytes = new Uint8Array(buffer);
  const decoder = new TextDecoder('latin1');
  const readStr = (off: number, len: number) =>
    decoder.decode(bytes.subarray(off, Math.min(bytes.length, off + len))).replace(/\0.*$/, '').trim();

  if (bytes.length < 128 || readStr(0, 4) !== 'NESM') {
    return {
      valid: false,
      version: 0,
      totalSongs: 1,
      startingSong: 1,
      loadAddr: 0x8000,
      initAddr: 0x8000,
      playAddr: 0x8000,
      title: '',
      author: '',
      copyright: '',
      ntscSpeedUs: 16666,
      palSpeedUs: 20000,
      pal: false,
      expansionByte: 0,
      bankswitchInit: [0, 0, 0, 0, 0, 0, 0, 0],
      usesBankswitch: false,
    };
  }

  const bankswitchInit = Array.from(bytes.subarray(0x70, 0x78));
  const usesBankswitch = bankswitchInit.some((b) => b !== 0);
  const ntscSpeed = bytes[0x6e] | (bytes[0x6f] << 8);
  const palSpeed = bytes[0x78] | (bytes[0x79] << 8);

  return {
    valid: true,
    version: bytes[5] || 1,
    totalSongs: Math.max(1, bytes[6] || 1),
    startingSong: Math.max(1, Math.min(Math.max(1, bytes[6] || 1), bytes[7] || 1)),
    loadAddr: bytes[8] | (bytes[9] << 8),
    initAddr: bytes[10] | (bytes[11] << 8),
    playAddr: bytes[12] | (bytes[13] << 8),
    title: readStr(0x0e, 32),
    author: readStr(0x2e, 32),
    copyright: readStr(0x4e, 32),
    ntscSpeedUs: ntscSpeed || 16666,
    palSpeedUs: palSpeed || 20000,
    pal: (bytes[0x7a] & 0x01) === 1,
    expansionByte: bytes[0x7b] || 0,
    bankswitchInit,
    usesBankswitch,
  };
}

class NesPulse {
  enabled = false;
  duty = 0;
  lengthHalt = false;
  constVol = false;
  volOrPeriod = 0;
  sweepEnabled = false;
  sweepPeriod = 0;
  sweepNegate = false;
  sweepShift = 0;
  sweepReload = false;
  sweepDivider = 0;
  timer = 0;
  timerCounter = 0;
  dutyStep = 0;
  lengthCounter = 0;
  envStart = false;
  envDivider = 0;
  envDecay = 0;
  isPulse1: boolean;

  constructor(isPulse1: boolean) {
    this.isPulse1 = isPulse1;
  }

  write(reg: number, val: number) {
    if (reg === 0) {
      this.duty = (val >> 6) & 3;
      this.lengthHalt = (val & 0x20) !== 0;
      this.constVol = (val & 0x10) !== 0;
      this.volOrPeriod = val & 0x0f;
    } else if (reg === 1) {
      this.sweepEnabled = (val & 0x80) !== 0;
      this.sweepPeriod = (val >> 4) & 7;
      this.sweepNegate = (val & 0x08) !== 0;
      this.sweepShift = val & 7;
      this.sweepReload = true;
    } else if (reg === 2) {
      this.timer = (this.timer & 0x700) | val;
    } else if (reg === 3) {
      this.timer = (this.timer & 0xff) | ((val & 7) << 8);
      if (this.enabled) {
        this.lengthCounter = LENGTH_TABLE[(val >> 3) & 0x1f];
      }
      this.dutyStep = 0;
      this.envStart = true;
    }
  }

  clockEnvelope() {
    if (this.envStart) {
      this.envStart = false;
      this.envDecay = 15;
      this.envDivider = this.volOrPeriod;
    } else if (this.envDivider > 0) {
      this.envDivider--;
    } else {
      this.envDivider = this.volOrPeriod;
      if (this.envDecay > 0) {
        this.envDecay--;
      } else if (this.lengthHalt) {
        this.envDecay = 15;
      }
    }
  }

  clockLengthAndSweep() {
    if (!this.lengthHalt && this.lengthCounter > 0) {
      this.lengthCounter--;
    }
    const target = this.getSweepTarget();
    const muting = this.timer < 8 || target > 0x7ff;
    if (this.sweepDivider === 0 && this.sweepEnabled && this.sweepShift > 0 && !muting) {
      this.timer = target;
    }
    if (this.sweepDivider === 0 || this.sweepReload) {
      this.sweepDivider = this.sweepPeriod;
      this.sweepReload = false;
    } else {
      this.sweepDivider--;
    }
  }

  getSweepTarget(): number {
    const change = this.timer >> this.sweepShift;
    if (this.sweepNegate) {
      return this.timer - change - (this.isPulse1 ? 1 : 0);
    }
    return this.timer + change;
  }

  clockTimer(cycles: number) {
    this.timerCounter -= cycles;
    while (this.timerCounter <= 0) {
      this.timerCounter += (this.timer + 1) * 2;
      this.dutyStep = (this.dutyStep + 1) & 7;
      if (this.timer < 8) break;
    }
  }

  output(): number {
    if (!this.enabled || this.lengthCounter === 0) return 0;
    if (this.timer < 8 || this.getSweepTarget() > 0x7ff) return 0;
    if (DUTY_TABLE[this.duty][this.dutyStep] === 0) return 0;
    return this.constVol ? this.volOrPeriod : this.envDecay;
  }

  getMidiNote(cpuHz: number): number {
    if (!this.enabled || this.lengthCounter === 0 || this.timer < 8) return -1;
    const vol = this.constVol ? this.volOrPeriod : this.envDecay;
    if (vol <= 0) return -1;
    const freq = cpuHz / (16 * (this.timer + 1));
    return hzToMidi(freq);
  }
}

class NesTriangle {
  enabled = false;
  ctrlFlag = false;
  linearReloadVal = 0;
  linearReload = false;
  linearCounter = 0;
  lengthCounter = 0;
  timer = 0;
  timerCounter = 0;
  seqStep = 0;

  write(reg: number, val: number) {
    if (reg === 0) {
      this.ctrlFlag = (val & 0x80) !== 0;
      this.linearReloadVal = val & 0x7f;
    } else if (reg === 2) {
      this.timer = (this.timer & 0x700) | val;
    } else if (reg === 3) {
      this.timer = (this.timer & 0xff) | ((val & 7) << 8);
      if (this.enabled) {
        this.lengthCounter = LENGTH_TABLE[(val >> 3) & 0x1f];
      }
      this.linearReload = true;
    }
  }

  clockLinear() {
    if (this.linearReload) {
      this.linearCounter = this.linearReloadVal;
    } else if (this.linearCounter > 0) {
      this.linearCounter--;
    }
    if (!this.ctrlFlag) {
      this.linearReload = false;
    }
  }

  clockLength() {
    if (!this.ctrlFlag && this.lengthCounter > 0) {
      this.lengthCounter--;
    }
  }

  clockTimer(cycles: number) {
    if (this.timer < 2) return;
    this.timerCounter -= cycles;
    while (this.timerCounter <= 0) {
      this.timerCounter += this.timer + 1;
      if (this.enabled && this.lengthCounter > 0 && this.linearCounter > 0) {
        this.seqStep = (this.seqStep + 1) & 31;
      }
    }
  }

  output(): number {
    if (!this.enabled || this.lengthCounter === 0 || this.linearCounter === 0 || this.timer < 2) {
      return 0;
    }
    return TRI_TABLE[this.seqStep];
  }

  getMidiNote(cpuHz: number): number {
    if (!this.enabled || this.lengthCounter === 0 || this.linearCounter === 0 || this.timer < 2) return -1;
    const freq = cpuHz / (32 * (this.timer + 1));
    return hzToMidi(freq);
  }
}

class NesNoise {
  enabled = false;
  lengthHalt = false;
  constVol = false;
  volOrPeriod = 0;
  mode = false;
  periodIdx = 0;
  lengthCounter = 0;
  envStart = false;
  envDivider = 0;
  envDecay = 0;
  lfsr = 1;
  timerCounter = 0;

  write(reg: number, val: number) {
    if (reg === 0) {
      this.lengthHalt = (val & 0x20) !== 0;
      this.constVol = (val & 0x10) !== 0;
      this.volOrPeriod = val & 0x0f;
    } else if (reg === 2) {
      this.mode = (val & 0x80) !== 0;
      this.periodIdx = val & 0x0f;
    } else if (reg === 3) {
      if (this.enabled) {
        this.lengthCounter = LENGTH_TABLE[(val >> 3) & 0x1f];
      }
      this.envStart = true;
    }
  }

  clockEnvelope() {
    if (this.envStart) {
      this.envStart = false;
      this.envDecay = 15;
      this.envDivider = this.volOrPeriod;
    } else if (this.envDivider > 0) {
      this.envDivider--;
    } else {
      this.envDivider = this.volOrPeriod;
      if (this.envDecay > 0) {
        this.envDecay--;
      } else if (this.lengthHalt) {
        this.envDecay = 15;
      }
    }
  }

  clockLength() {
    if (!this.lengthHalt && this.lengthCounter > 0) {
      this.lengthCounter--;
    }
  }

  clockTimer(cycles: number, pal: boolean) {
    const period = (pal ? NOISE_PERIOD_PAL : NOISE_PERIOD_NTSC)[this.periodIdx] || 4;
    this.timerCounter -= cycles;
    while (this.timerCounter <= 0) {
      this.timerCounter += period;
      const bit = ((this.lfsr & 1) ^ ((this.lfsr >> (this.mode ? 6 : 1)) & 1)) & 1;
      this.lfsr = (this.lfsr >> 1) | (bit << 14);
    }
  }

  output(): number {
    if (!this.enabled || this.lengthCounter === 0 || (this.lfsr & 1) === 1) return 0;
    return this.constVol ? this.volOrPeriod : this.envDecay;
  }

  getActive(): boolean {
    if (!this.enabled || this.lengthCounter === 0) return false;
    return (this.constVol ? this.volOrPeriod : this.envDecay) > 0;
  }
}

interface DpcmOverrideEntry {
  name: string;
  data: Uint8Array;
}

interface DpcmDetectedEntry {
  addr: number;
  length: number;
  rateIdx: number;
  loop: boolean;
  hits: number;
  lastHitTime: number;
}

class NesDmc {
  enabled = false;
  loop = false;
  rateIdx = 0;
  outputLevel = 0;
  sampleAddr = 0xc000;
  sampleLen = 1;
  curAddr = 0xc000;
  bytesRemaining = 0;
  shiftReg = 0;
  bitsRemaining = 0;
  timerCounter = 0;
  private activeOverride: DpcmOverrideEntry | null = null;
  private overrideOffset = 0;
  private activeAddr = 0xc000;
  private overrideMap = new Map<number, DpcmOverrideEntry>();
  private detected = new Map<number, DpcmDetectedEntry>();

  constructor(
    sharedOverrides?: Map<number, DpcmOverrideEntry>,
    sharedDetected?: Map<number, DpcmDetectedEntry>
  ) {
    if (sharedOverrides) this.overrideMap = sharedOverrides;
    if (sharedDetected) this.detected = sharedDetected;
  }

  private startSample() {
    this.activeAddr = this.sampleAddr;
    this.curAddr = this.sampleAddr;
    const now = performance.now();
    const existing = this.detected.get(this.sampleAddr);
    if (existing) {
      existing.length = this.sampleLen;
      existing.rateIdx = this.rateIdx;
      existing.loop = this.loop;
      existing.hits += 1;
      existing.lastHitTime = now;
    } else {
      this.detected.set(this.sampleAddr, {
        addr: this.sampleAddr,
        length: this.sampleLen,
        rateIdx: this.rateIdx,
        loop: this.loop,
        hits: 1,
        lastHitTime: now,
      });
    }
    const ov = this.overrideMap.get(this.sampleAddr) || null;
    this.activeOverride = ov;
    this.overrideOffset = 0;
    this.bytesRemaining = ov ? ov.data.byteLength : this.sampleLen;
  }

  triggerCustomSample(
    data: Uint8Array,
    rateIdx = 15,
    loop = false,
    addrTag = 0xff00
  ) {
    if (!data || data.byteLength === 0) return;
    this.enabled = true;
    this.rateIdx = rateIdx & 0x0f;
    this.loop = Boolean(loop);
    this.activeAddr = addrTag;
    this.curAddr = addrTag;
    this.activeOverride = { name: 'custom-note', data };
    this.overrideOffset = 0;
    this.bytesRemaining = data.byteLength;
    this.bitsRemaining = 0;
  }

  write(reg: number, val: number) {
    if (reg === 0) {
      this.loop = (val & 0x40) !== 0;
      this.rateIdx = val & 0x0f;
    } else if (reg === 1) {
      this.outputLevel = val & 0x7f;
    } else if (reg === 2) {
      this.sampleAddr = 0xc000 + val * 64;
    } else if (reg === 3) {
      this.sampleLen = val * 16 + 1;
    }
  }

  setEnabled(on: boolean) {
    this.enabled = on;
    if (!on) {
      this.bytesRemaining = 0;
      this.activeOverride = null;
    } else if (this.bytesRemaining === 0) {
      this.startSample();
    }
  }

  clock(cycles: number, pal: boolean, readMem: (addr: number) => number) {
    const period = (pal ? DMC_PERIOD_PAL : DMC_PERIOD_NTSC)[this.rateIdx] || 428;
    this.timerCounter -= cycles;
    while (this.timerCounter <= 0) {
      this.timerCounter += period;
      if (this.bitsRemaining === 0) {
        if (this.bytesRemaining > 0) {
          if (this.activeOverride && this.overrideOffset < this.activeOverride.data.byteLength) {
            this.shiftReg = this.activeOverride.data[this.overrideOffset++];
          } else {
            this.shiftReg = readMem(this.curAddr);
          }
          this.curAddr = this.curAddr === 0xffff ? 0x8000 : (this.curAddr + 1) & 0xffff;
          this.bytesRemaining--;
          this.bitsRemaining = 8;
          if (this.bytesRemaining === 0 && this.loop) {
            if (this.activeAddr >= 0xff00 && this.activeOverride) {
              this.overrideOffset = 0;
              this.bytesRemaining = this.activeOverride.data.byteLength;
            } else {
              this.startSample();
            }
          }
        }
      }
      if (this.bitsRemaining > 0) {
        const bit = this.shiftReg & 1;
        this.shiftReg >>= 1;
        this.bitsRemaining--;
        if (bit) {
          if (this.outputLevel <= 125) this.outputLevel += 2;
        } else {
          if (this.outputLevel >= 2) this.outputLevel -= 2;
        }
      }
    }
  }

  getSlots(pal: boolean): NsfDpcmSlotInfo[] {
    const cpuHz = pal ? PAL_CPU_HZ : NTSC_CPU_HZ;
    const table = pal ? DMC_PERIOD_PAL : DMC_PERIOD_NTSC;
    const isPlayingDmc = this.enabled && this.bytesRemaining > 0;
    return Array.from(this.detected.values())
      .sort((a, b) => a.addr - b.addr)
      .map((entry) => {
        const period = table[entry.rateIdx] || 428;
        const ov = this.overrideMap.get(entry.addr);
        return {
          addr: entry.addr,
          length: entry.length,
          rateIdx: entry.rateIdx,
          hz: Math.round(cpuHz / period),
          loop: entry.loop,
          hits: entry.hits,
          active: isPlayingDmc && this.activeAddr === entry.addr,
          lastHitTime: entry.lastHitTime,
          overrideName: ov ? ov.name : null,
        };
      });
  }

  output(): number {
    return this.outputLevel;
  }
}

export class NsfPlayer {
  private ctx: AudioContext | null = null;
  private scriptNode: ScriptProcessorNode | null = null;
  private destNode: AudioNode | null = null;

  private header: NsfHeaderInfo | null = null;
  private romData: Uint8Array = new Uint8Array(0);
  private romBaseOffset = 0;
  private ram = new Uint8Array(0x10000);
  private banks = new Uint8Array(8);
  private useBankswitch = false;

  // 6502 registers
  private a = 0;
  private x = 0;
  private y = 0;
  private sp = 0xfd;
  private pc = 0;
  private p = 0x24; // I & U set
  private cpuCycles = 0;

  // APU
  private pulse1 = new NesPulse(true);
  private pulse2 = new NesPulse(false);
  private triangle = new NesTriangle();
  private noise = new NesNoise();
  private dpcmOverrides = new Map<number, DpcmOverrideEntry>();
  private dpcmDetected = new Map<number, DpcmDetectedEntry>();
  private dmc = new NesDmc(this.dpcmOverrides, this.dpcmDetected);
  private expansions = new NsfExpansionChips();
  private frameCounterMode = 0; // 0 = 4-step, 1 = 5-step
  private frameCycleAccum = 0;
  private frameStep = 0;

  // Mixing & filtering
  private pulseTable = new Float32Array(31);
  private tndTable = new Float32Array(203);
  private hpPrevIn = 0;
  private hpPrevOut = 0;
  private lpPrev = 0;

  // Timing & transport
  private active = false;
  private playing = false;
  private pal = false;
  private songIndex = 0;
  private elapsedSec = 0;
  private sampleCycleAccum = 0;
  private frameTriggerAccum = 0;
  private tempoScale = 1.0;
  private error: string | null = null;

  // Channel controls: [Pulse1, Pulse2, Triangle, Noise, DPCM]
  private chMute = [false, false, false, false, false];
  private chVol = [1, 1, 1, 1, 1];
  private masterGain = 0.8;
  private chScopes = Array.from({ length: 12 }, () => new Float32Array(512));
  private chScopeWriteIdx = 0;

  // Live Noise -> DPCM per-note sample routing
  private noiseToDpcmEnabled = false;
  private muteRawNoiseWhenRouted = true;
  private noiseDpcmResolver:
    | ((midiNote: number) => { data: Uint8Array; pitch?: number; loop?: boolean } | null)
    | null = null;

  constructor() {
    this.pulseTable[0] = 0;
    for (let i = 1; i < 31; i++) {
      this.pulseTable[i] = 95.52 / (8128.0 / i + 100);
    }
    this.tndTable[0] = 0;
    for (let i = 1; i < 203; i++) {
      this.tndTable[i] = 163.67 / (24329.0 / i + 100);
    }
  }

  public isActive(): boolean {
    return this.active;
  }

  public getChannelScope(channelIndex: number, target: Float32Array): boolean {
    if (!this.active || !this.playing || channelIndex < 0 || channelIndex >= this.chScopes.length) {
      return false;
    }
    const ring = this.chScopes[channelIndex];
    const len = Math.min(ring.length, target.length);
    const start = (this.chScopeWriteIdx - len + ring.length) % ring.length;
    for (let i = 0; i < len; i++) {
      target[i] = ring[(start + i) % ring.length];
    }
    return true;
  }

  public getHeader(): NsfHeaderInfo | null {
    return this.header;
  }

  public getState(): NsfPlaybackState {
    const cpuHz = this.pal ? PAL_CPU_HZ : NTSC_CPU_HZ;
    const notes = [
      this.chMute[0] ? -1 : this.pulse1.getMidiNote(cpuHz),
      this.chMute[1] ? -1 : this.pulse2.getMidiNote(cpuHz),
      this.chMute[2] ? -1 : this.triangle.getMidiNote(cpuHz),
      this.chMute[3] ? -1 : (this.noise.getActive() ? 38 : -1),
      this.chMute[4] ? -1 : (this.dmc.enabled && this.dmc.bytesRemaining > 0 ? 36 : -1),
    ];
    for (let e = 0; e < 7; e++) {
      const hasExp = Math.abs(this.expansions.lastOutputs[e]) > 0.008;
      notes.push(hasExp ? 60 + e * 2 : -1);
    }
    return {
      active: this.active,
      playing: this.playing,
      songIndex: this.songIndex,
      totalSongs: this.header?.totalSongs || 1,
      elapsedSec: this.elapsedSec,
      activeNotes: notes,
      dpcmSlots: this.dmc.getSlots(this.pal),
      error: this.error,
    };
  }

  public getChannelNoteVolumes(): Array<{ midiNote: number; volume: number }> {
    const cpuHz = this.pal ? PAL_CPU_HZ : NTSC_CPU_HZ;
    const p1Note = this.pulse1.getMidiNote(cpuHz);
    const p1Vol = p1Note >= 0 ? Math.max(1, this.pulse1.constVol ? this.pulse1.volOrPeriod : this.pulse1.envDecay) : 0;
    const p2Note = this.pulse2.getMidiNote(cpuHz);
    const p2Vol = p2Note >= 0 ? Math.max(1, this.pulse2.constVol ? this.pulse2.volOrPeriod : this.pulse2.envDecay) : 0;
    const triNote = this.triangle.getMidiNote(cpuHz);
    const noiActive = this.noise.getActive();
    const noiNote = noiActive ? 36 + (15 - this.noise.periodIdx) : -1;
    const noiVol = noiActive ? Math.max(1, this.noise.constVol ? this.noise.volOrPeriod : this.noise.envDecay) : 0;
    const dmcActive = this.dmc.enabled && this.dmc.bytesRemaining > 0;
    const dmcNote = dmcActive ? 36 + ((this.dmc.sampleAddr >> 6) & 0x0f) : -1;

    const out: Array<{ midiNote: number; volume: number }> = [
      { midiNote: p1Note, volume: p1Vol },
      { midiNote: p2Note, volume: p2Vol },
      { midiNote: triNote, volume: triNote >= 0 ? 15 : 0 },
      { midiNote: noiNote, volume: noiVol },
      { midiNote: dmcNote, volume: dmcActive ? 15 : 0 },
    ];
    for (let e = 0; e < 7; e++) {
      const hasExp = Math.abs(this.expansions.lastOutputs[e]) > 0.008;
      out.push({ midiNote: hasExp ? 60 + e * 2 : -1, volume: hasExp ? 12 : 0 });
    }
    return out;
  }

  public getDpcmSlots(): NsfDpcmSlotInfo[] {
    return this.dmc.getSlots(this.pal);
  }

  public setDpcmOverride(addr: number, name: string, data: Uint8Array) {
    this.dpcmOverrides.set(addr & 0xffff, { name, data: new Uint8Array(data) });
  }

  public clearDpcmOverride(addr: number) {
    this.dpcmOverrides.delete(addr & 0xffff);
  }

  public clearAllDpcmOverrides() {
    this.dpcmOverrides.clear();
  }

  public clearDetectedDpcmSlots() {
    this.dpcmDetected.clear();
  }

  public setNoiseToDpcmConfig(opts: {
    enabled?: boolean;
    muteRawNoise?: boolean;
    resolver?:
      | ((midiNote: number) => { data: Uint8Array; pitch?: number; loop?: boolean } | null)
      | null;
  }) {
    if (opts.enabled !== undefined) this.noiseToDpcmEnabled = opts.enabled;
    if (opts.muteRawNoise !== undefined) this.muteRawNoiseWhenRouted = opts.muteRawNoise;
    if (opts.resolver !== undefined) this.noiseDpcmResolver = opts.resolver;
  }

  public getNoiseToDpcmState(): { enabled: boolean; muteRawNoise: boolean } {
    return {
      enabled: this.noiseToDpcmEnabled,
      muteRawNoise: this.muteRawNoiseWhenRouted,
    };
  }

  public load(buffer: ArrayBuffer, songIndex?: number): boolean {
    const header = parseNsfHeader(buffer);
    if (!header.valid) {
      this.error = 'Invalid NESM NSF header';
      this.active = false;
      return false;
    }
    this.header = header;
    this.pal = header.pal;
    this.useBankswitch = header.usesBankswitch;
    this.error = null;
    this.dpcmDetected.clear();
    this.dpcmOverrides.clear();

    const raw = new Uint8Array(buffer, 128);
    if (this.useBankswitch) {
      this.romBaseOffset = header.loadAddr & 0x0fff;
      const paddedLen = Math.ceil((raw.length + this.romBaseOffset) / 4096) * 4096;
      this.romData = new Uint8Array(Math.max(4096 * 8, paddedLen));
      this.romData.set(raw, this.romBaseOffset);
    } else {
      this.romBaseOffset = 0;
      this.romData = raw.slice(0);
    }

    const idx =
      typeof songIndex === 'number'
        ? Math.max(0, Math.min(header.totalSongs - 1, songIndex))
        : Math.max(0, header.startingSong - 1);
    this.songIndex = idx;
    this.active = true;
    this.initSong(idx);
    return true;
  }

  public clear() {
    this.stop();
    this.active = false;
    this.header = null;
    this.romData = new Uint8Array(0);
    this.error = null;
  }

  public setPal(pal: boolean) {
    this.pal = pal;
  }

  public setTempoScale(scale: number) {
    this.tempoScale = Math.max(0.25, Math.min(4.0, Number.isFinite(scale) ? scale : 1.0));
  }

  public stepSingleFrameHeadless(): number {
    if (!this.active || !this.header) return 0;
    const cpuHz = this.pal ? PAL_CPU_HZ : NTSC_CPU_HZ;
    const speedUs = this.pal ? this.header.palSpeedUs : this.header.ntscSpeedUs;
    const frameDurationSec = (speedUs / 1_000_000) / this.tempoScale;
    const baseCycles = Math.max(1000, Math.round(cpuHz * (speedUs / 1_000_000)));
    const apuCycles = Math.max(256, Math.round(baseCycles / this.tempoScale));

    this.runSubroutine(this.header.playAddr, baseCycles);
    const subSteps = 4;
    const chunkCycles = Math.max(1, Math.floor(apuCycles / subSteps));
    for (let s = 0; s < subSteps; s++) {
      this.stepApu(chunkCycles);
      this.expansions.mixSample(chunkCycles, cpuHz, 4000);
    }
    this.elapsedSec += frameDurationSec;
    return frameDurationSec;
  }

  public seekSeconds(targetSec: number) {
    if (!this.active || !this.header) return;
    const clamped = Math.max(0, targetSec);
    if (clamped <= 0.002) {
      this.initSong(this.songIndex);
      this.hpPrevIn = 0;
      this.hpPrevOut = 0;
      this.lpPrev = 0;
      return;
    }

    if (clamped < this.elapsedSec - 0.01) {
      this.initSong(this.songIndex);
    }

    const speedUs = this.pal ? this.header.palSpeedUs : this.header.ntscSpeedUs;
    const frameDurationSec = (speedUs / 1_000_000) / this.tempoScale;
    let guard = 0;
    const maxStepFrames = 18000;
    while (this.elapsedSec + frameDurationSec * 0.5 < clamped && guard < maxStepFrames) {
      this.stepSingleFrameHeadless();
      guard++;
    }
    this.elapsedSec = clamped;
    this.hpPrevIn = 0;
    this.hpPrevOut = 0;
    this.lpPrev = 0;
  }

  public setSongIndex(idx: number) {
    if (!this.active || !this.header) return;
    const clamped = Math.max(0, Math.min(this.header.totalSongs - 1, idx));
    this.songIndex = clamped;
    this.initSong(clamped);
  }

  public setChannelMute(idx: number, mute: boolean) {
    if (idx >= 0 && idx < 5) {
      this.chMute[idx] = mute;
    } else if (idx >= 5 && idx < 12) {
      this.expansions.setChipMute(idx - 5, mute);
    }
  }

  public setChannelVolume(idx: number, vol0to1: number) {
    if (idx >= 0 && idx < 5) {
      this.chVol[idx] = Math.max(0, Math.min(1, vol0to1));
    } else if (idx >= 5 && idx < 12) {
      this.expansions.setChipVolume(idx - 5, vol0to1);
    }
  }

  public setMasterGain(gain: number) {
    this.masterGain = Math.max(0, Math.min(1.5, gain));
  }

  public attachAudio(ctx: AudioContext, dest: AudioNode) {
    if (this.ctx === ctx && this.destNode === dest && this.scriptNode) return;
    this.detachAudio();
    this.ctx = ctx;
    this.destNode = dest;
    const node = ctx.createScriptProcessor(2048, 0, 1);
    node.onaudioprocess = (ev) => {
      const out = ev.outputBuffer.getChannelData(0);
      if (!this.playing || !this.active || !this.header) {
        out.fill(0);
        return;
      }
      this.renderSamples(out, ctx.sampleRate);
    };
    node.connect(dest);
    this.scriptNode = node;
  }

  private detachAudio() {
    if (this.scriptNode) {
      try {
        this.scriptNode.onaudioprocess = null;
        this.scriptNode.disconnect();
      } catch {}
      this.scriptNode = null;
    }
  }

  public play(ctx?: AudioContext, dest?: AudioNode) {
    if (!this.active) return;
    if (ctx && dest) this.attachAudio(ctx, dest);
    if (this.ctx?.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    this.playing = true;
  }

  public pause() {
    this.playing = false;
  }

  public stop() {
    this.playing = false;
    this.elapsedSec = 0;
    if (this.active) {
      this.initSong(this.songIndex);
    }
  }

  private initSong(songIdx: number) {
    if (!this.header) return;
    this.ram.fill(0);
    this.pulse1 = new NesPulse(true);
    this.pulse2 = new NesPulse(false);
    this.triangle = new NesTriangle();
    this.noise = new NesNoise();
    this.dmc = new NesDmc(this.dpcmOverrides, this.dpcmDetected);
    this.expansions.reset(this.header.expansionByte);
    this.frameCycleAccum = 0;
    this.frameStep = 0;
    this.sampleCycleAccum = 0;
    this.frameTriggerAccum = 0;
    this.elapsedSec = 0;
    this.hpPrevIn = 0;
    this.hpPrevOut = 0;
    this.lpPrev = 0;

    if (this.useBankswitch) {
      for (let i = 0; i < 8; i++) {
        this.banks[i] = this.header.bankswitchInit[i] & 0xff;
      }
    } else {
      const start = this.header.loadAddr & 0xffff;
      for (let i = 0; i < this.romData.length && start + i < 0x10000; i++) {
        this.ram[start + i] = this.romData[i];
      }
    }

    // Reset APU registers as per NSF spec
    for (let addr = 0x4000; addr <= 0x4013; addr++) {
      this.writeMem(addr, 0);
    }
    this.writeMem(0x4015, 0x0f);
    this.writeMem(0x4017, 0x40);

    // Call INIT(A = songIdx, X = PAL ? 1 : 0)
    this.a = songIdx & 0xff;
    this.x = this.pal ? 1 : 0;
    this.y = 0;
    this.runSubroutine(this.header.initAddr, 2_000_000);
  }

  private readMem = (addr: number): number => {
    addr &= 0xffff;
    if (addr < 0x2000) {
      return this.ram[addr & 0x07ff];
    }
    const expRead = this.expansions.handleRead(addr);
    if (expRead !== null) {
      return expRead;
    }
    if (addr === 0x4015) {
      let s = 0;
      if (this.pulse1.lengthCounter > 0) s |= 0x01;
      if (this.pulse2.lengthCounter > 0) s |= 0x02;
      if (this.triangle.lengthCounter > 0) s |= 0x04;
      if (this.noise.lengthCounter > 0) s |= 0x08;
      if (this.dmc.bytesRemaining > 0) s |= 0x10;
      return s;
    }
    if (addr >= 0x8000 && this.useBankswitch) {
      const bankSlot = (addr - 0x8000) >> 12;
      const bankNum = this.banks[bankSlot] || 0;
      const offset = bankNum * 4096 + (addr & 0x0fff);
      return offset < this.romData.length ? this.romData[offset] : 0;
    }
    return this.ram[addr];
  };

  private writeMem = (addr: number, val: number): void => {
    addr &= 0xffff;
    val &= 0xff;
    if (addr < 0x2000) {
      this.ram[addr & 0x07ff] = val;
      return;
    }
    if (addr >= 0x5ff8 && addr <= 0x5fff) {
      this.banks[addr - 0x5ff8] = val;
      return;
    }
    if (this.expansions.handleWrite(addr, val)) {
      return;
    }
    if (addr >= 0x4000 && addr <= 0x4003) {
      this.pulse1.write(addr - 0x4000, val);
      return;
    }
    if (addr >= 0x4004 && addr <= 0x4007) {
      this.pulse2.write(addr - 0x4004, val);
      return;
    }
    if (addr >= 0x4008 && addr <= 0x400b) {
      this.triangle.write(addr - 0x4008, val);
      return;
    }
    if (addr >= 0x400c && addr <= 0x400f) {
      const reg = addr - 0x400c;
      this.noise.write(reg, val);
      if (reg === 3 && this.noiseToDpcmEnabled && this.noiseDpcmResolver && this.noise.enabled) {
        const noiseMidi = 36 + (15 - (this.noise.periodIdx & 0x0f));
        const resolved = this.noiseDpcmResolver(noiseMidi);
        if (resolved && resolved.data.byteLength > 0) {
          this.dmc.triggerCustomSample(
            resolved.data,
            resolved.pitch ?? 15,
            Boolean(resolved.loop),
            0xff00 + (noiseMidi & 0x7f)
          );
        }
      }
      return;
    }
    if (addr >= 0x4010 && addr <= 0x4013) {
      this.dmc.write(addr - 0x4010, val);
      return;
    }
    if (addr === 0x4015) {
      this.pulse1.enabled = (val & 0x01) !== 0;
      if (!this.pulse1.enabled) this.pulse1.lengthCounter = 0;
      this.pulse2.enabled = (val & 0x02) !== 0;
      if (!this.pulse2.enabled) this.pulse2.lengthCounter = 0;
      this.triangle.enabled = (val & 0x04) !== 0;
      if (!this.triangle.enabled) this.triangle.lengthCounter = 0;
      this.noise.enabled = (val & 0x08) !== 0;
      if (!this.noise.enabled) this.noise.lengthCounter = 0;
      this.dmc.setEnabled((val & 0x10) !== 0);
      return;
    }
    if (addr === 0x4017) {
      this.frameCounterMode = (val & 0x80) !== 0 ? 1 : 0;
      this.frameStep = 0;
      this.frameCycleAccum = 0;
      if (this.frameCounterMode === 1) {
        this.clockQuarterFrame();
        this.clockHalfFrame();
      }
      return;
    }
    this.ram[addr] = val;
  };

  private clockQuarterFrame() {
    this.pulse1.clockEnvelope();
    this.pulse2.clockEnvelope();
    this.triangle.clockLinear();
    this.noise.clockEnvelope();
  }

  private clockHalfFrame() {
    this.pulse1.clockLengthAndSweep();
    this.pulse2.clockLengthAndSweep();
    this.triangle.clockLength();
    this.noise.clockLength();
  }

  private stepApu(cycles: number) {
    this.pulse1.clockTimer(cycles);
    this.pulse2.clockTimer(cycles);
    this.triangle.clockTimer(cycles);
    this.noise.clockTimer(cycles, this.pal);
    this.dmc.clock(cycles, this.pal, this.readMem);

    // Frame counter (~240Hz quarter frames)
    const stepLen = this.pal ? 8313 : 7457;
    this.frameCycleAccum += cycles;
    while (this.frameCycleAccum >= stepLen) {
      this.frameCycleAccum -= stepLen;
      if (this.frameCounterMode === 0) {
        this.clockQuarterFrame();
        if (this.frameStep === 1 || this.frameStep === 3) {
          this.clockHalfFrame();
        }
        this.frameStep = (this.frameStep + 1) & 3;
      } else {
        if (this.frameStep !== 3) {
          this.clockQuarterFrame();
        }
        if (this.frameStep === 1 || this.frameStep === 4) {
          this.clockHalfFrame();
        }
        this.frameStep = (this.frameStep + 1) % 5;
      }
    }
  }

  private renderSamples(out: Float32Array, sampleRate: number) {
    if (!this.header) return;
    const cpuHz = this.pal ? PAL_CPU_HZ : NTSC_CPU_HZ;
    const cyclesPerSample = cpuHz / sampleRate;
    const speedUs = this.pal ? this.header.palSpeedUs : this.header.ntscSpeedUs;
    const cyclesPerFrame = Math.max(1000, Math.round((cpuHz * (speedUs / 1_000_000)) / this.tempoScale));
    const hpCoeff = 0.996;
    const lpCoeff = 0.38;

    for (let i = 0; i < out.length; i++) {
      this.frameTriggerAccum += cyclesPerSample;
      if (this.frameTriggerAccum >= cyclesPerFrame) {
        this.frameTriggerAccum -= cyclesPerFrame;
        this.runSubroutine(this.header.playAddr, cyclesPerFrame);
      }

      this.sampleCycleAccum += cyclesPerSample;
      const whole = Math.floor(this.sampleCycleAccum);
      this.sampleCycleAccum -= whole;
      if (whole > 0) {
        this.stepApu(whole);
      }

      const p1 = this.chMute[0] ? 0 : this.pulse1.output() * this.chVol[0];
      const p2 = this.chMute[1] ? 0 : this.pulse2.output() * this.chVol[1];
      const tr = this.chMute[2] ? 0 : this.triangle.output() * this.chVol[2];
      const no =
        this.chMute[3] || (this.noiseToDpcmEnabled && this.muteRawNoiseWhenRouted)
          ? 0
          : this.noise.output() * this.chVol[3];
      const dm = this.chMute[4] ? 0 : this.dmc.output() * this.chVol[4];

      const pSum = Math.min(30, Math.round(p1 + p2));
      const tndSum = Math.min(202, Math.round(3 * tr + 2 * no + dm));
      const expOut = this.expansions.mixSample(whole, cpuHz, sampleRate);
      const raw = this.pulseTable[pSum] + this.tndTable[tndSum] + expOut;

      // Record isolated per-channel oscilloscope samples (centered around 0)
      const wi = this.chScopeWriteIdx;
      this.chScopes[0][wi] = (p1 / 15) * 1.4 - (p1 > 0 ? 0.5 : 0);
      this.chScopes[1][wi] = (p2 / 15) * 1.4 - (p2 > 0 ? 0.5 : 0);
      this.chScopes[2][wi] = (tr / 15) * 1.6 - 0.8;
      this.chScopes[3][wi] = (no / 15) * 1.4 - (no > 0 ? 0.5 : 0);
      this.chScopes[4][wi] = (dm / 127) * 2.0 - 1.0;
      for (let e = 0; e < 7; e++) {
        this.chScopes[5 + e][wi] = Math.max(-0.98, Math.min(0.98, this.expansions.lastOutputs[e] * 2.4));
      }
      this.chScopeWriteIdx = (wi + 1) % 512;

      // Mild high-pass (DC removal) + low-pass (alias smoothing)
      const hp = raw - this.hpPrevIn + hpCoeff * this.hpPrevOut;
      this.hpPrevIn = raw;
      this.hpPrevOut = hp;
      const lp = this.lpPrev + lpCoeff * (hp - this.lpPrev);
      this.lpPrev = lp;

      out[i] = Math.max(-0.98, Math.min(0.98, lp * this.masterGain));
    }

    this.elapsedSec += out.length / sampleRate;
  }

  // ---- 6502 CPU Core ----
  private runSubroutine(addr: number, maxCycles: number) {
    // Push sentinel return address 0xFFFF (PC stops when reaching 0x0000 after RTS from 0xFFFF)
    const sentinel = 0x5f00; // Safe unused address
    this.ram[sentinel] = 0x02; // JAM sentinel
    this.sp = 0xfd;
    const retAddr = sentinel - 1;
    this.ram[0x0100 + this.sp] = (retAddr >> 8) & 0xff;
    this.sp = (this.sp - 1) & 0xff;
    this.ram[0x0100 + this.sp] = retAddr & 0xff;
    this.sp = (this.sp - 1) & 0xff;
    this.pc = addr & 0xffff;
    this.cpuCycles = 0;

    while (this.cpuCycles < maxCycles) {
      if (this.pc === sentinel) break;
      const op = this.readMem(this.pc);
      this.pc = (this.pc + 1) & 0xffff;
      if (!this.execOp(op)) break;
    }
  }

  private setZN(val: number) {
    val &= 0xff;
    this.p = (this.p & ~0x82) | (val === 0 ? 0x02 : 0) | (val & 0x80);
  }

  private push(val: number) {
    this.ram[0x0100 + this.sp] = val & 0xff;
    this.sp = (this.sp - 1) & 0xff;
  }

  private pop(): number {
    this.sp = (this.sp + 1) & 0xff;
    return this.ram[0x0100 + this.sp];
  }

  private imm(): number {
    const addr = this.pc;
    this.pc = (this.pc + 1) & 0xffff;
    return addr;
  }
  private zp(): number {
    const a = this.readMem(this.pc);
    this.pc = (this.pc + 1) & 0xffff;
    return a;
  }
  private zpx(): number {
    return (this.zp() + this.x) & 0xff;
  }
  private zpy(): number {
    return (this.zp() + this.y) & 0xff;
  }
  private abs(): number {
    const lo = this.readMem(this.pc);
    const hi = this.readMem((this.pc + 1) & 0xffff);
    this.pc = (this.pc + 2) & 0xffff;
    return lo | (hi << 8);
  }
  private absx(): number {
    return (this.abs() + this.x) & 0xffff;
  }
  private absy(): number {
    return (this.abs() + this.y) & 0xffff;
  }
  private ind(): number {
    const ptr = this.abs();
    const lo = this.readMem(ptr);
    const hi = this.readMem((ptr & 0xff00) | ((ptr + 1) & 0xff));
    return lo | (hi << 8);
  }
  private indx(): number {
    const base = (this.zp() + this.x) & 0xff;
    return this.readMem(base) | (this.readMem((base + 1) & 0xff) << 8);
  }
  private indy(): number {
    const base = this.zp();
    const ptr = this.readMem(base) | (this.readMem((base + 1) & 0xff) << 8);
    return (ptr + this.y) & 0xffff;
  }

  private branch(cond: boolean) {
    const off = this.readMem(this.pc);
    this.pc = (this.pc + 1) & 0xffff;
    if (cond) {
      const signed = off >= 0x80 ? off - 0x100 : off;
      this.pc = (this.pc + signed) & 0xffff;
      this.cpuCycles += 1;
    }
  }

  private adc(v: number) {
    const c = this.p & 1;
    const sum = this.a + v + c;
    const ov = (~(this.a ^ v) & (this.a ^ sum) & 0x80) !== 0;
    this.p = (this.p & ~0x41) | (sum > 0xff ? 1 : 0) | (ov ? 0x40 : 0);
    this.a = sum & 0xff;
    this.setZN(this.a);
  }

  private sbc(v: number) {
    this.adc(v ^ 0xff);
  }

  private cmp(reg: number, v: number) {
    const diff = reg - v;
    this.p = (this.p & ~0x83) | (reg >= v ? 1 : 0) | ((diff & 0xff) === 0 ? 2 : 0) | (diff & 0x80);
  }

  private execOp(op: number): boolean {
    this.cpuCycles += 3;
    switch (op) {
      // Load / Store
      case 0xa9: this.a = this.readMem(this.imm()); this.setZN(this.a); break;
      case 0xa5: this.a = this.readMem(this.zp()); this.setZN(this.a); break;
      case 0xb5: this.a = this.readMem(this.zpx()); this.setZN(this.a); break;
      case 0xad: this.a = this.readMem(this.abs()); this.setZN(this.a); break;
      case 0xbd: this.a = this.readMem(this.absx()); this.setZN(this.a); break;
      case 0xb9: this.a = this.readMem(this.absy()); this.setZN(this.a); break;
      case 0xa1: this.a = this.readMem(this.indx()); this.setZN(this.a); break;
      case 0xb1: this.a = this.readMem(this.indy()); this.setZN(this.a); break;

      case 0xa2: this.x = this.readMem(this.imm()); this.setZN(this.x); break;
      case 0xa6: this.x = this.readMem(this.zp()); this.setZN(this.x); break;
      case 0xb6: this.x = this.readMem(this.zpy()); this.setZN(this.x); break;
      case 0xae: this.x = this.readMem(this.abs()); this.setZN(this.x); break;
      case 0xbe: this.x = this.readMem(this.absy()); this.setZN(this.x); break;

      case 0xa0: this.y = this.readMem(this.imm()); this.setZN(this.y); break;
      case 0xa4: this.y = this.readMem(this.zp()); this.setZN(this.y); break;
      case 0xb4: this.y = this.readMem(this.zpx()); this.setZN(this.y); break;
      case 0xac: this.y = this.readMem(this.abs()); this.setZN(this.y); break;
      case 0xbc: this.y = this.readMem(this.absx()); this.setZN(this.y); break;

      case 0x85: this.writeMem(this.zp(), this.a); break;
      case 0x95: this.writeMem(this.zpx(), this.a); break;
      case 0x8d: this.writeMem(this.abs(), this.a); break;
      case 0x9d: this.writeMem(this.absx(), this.a); break;
      case 0x99: this.writeMem(this.absy(), this.a); break;
      case 0x81: this.writeMem(this.indx(), this.a); break;
      case 0x91: this.writeMem(this.indy(), this.a); break;

      case 0x86: this.writeMem(this.zp(), this.x); break;
      case 0x96: this.writeMem(this.zpy(), this.x); break;
      case 0x8e: this.writeMem(this.abs(), this.x); break;

      case 0x84: this.writeMem(this.zp(), this.y); break;
      case 0x94: this.writeMem(this.zpx(), this.y); break;
      case 0x8c: this.writeMem(this.abs(), this.y); break;

      // Transfers
      case 0xaa: this.x = this.a; this.setZN(this.x); break;
      case 0xa8: this.y = this.a; this.setZN(this.y); break;
      case 0x8a: this.a = this.x; this.setZN(this.a); break;
      case 0x98: this.a = this.y; this.setZN(this.a); break;
      case 0xba: this.x = this.sp; this.setZN(this.x); break;
      case 0x9a: this.sp = this.x; break;

      // Stack
      case 0x48: this.push(this.a); break;
      case 0x08: this.push(this.p | 0x30); break;
      case 0x68: this.a = this.pop(); this.setZN(this.a); break;
      case 0x28: this.p = (this.pop() & ~0x10) | 0x20; break;

      // Logic
      case 0x29: this.a &= this.readMem(this.imm()); this.setZN(this.a); break;
      case 0x25: this.a &= this.readMem(this.zp()); this.setZN(this.a); break;
      case 0x35: this.a &= this.readMem(this.zpx()); this.setZN(this.a); break;
      case 0x2d: this.a &= this.readMem(this.abs()); this.setZN(this.a); break;
      case 0x3d: this.a &= this.readMem(this.absx()); this.setZN(this.a); break;
      case 0x39: this.a &= this.readMem(this.absy()); this.setZN(this.a); break;
      case 0x21: this.a &= this.readMem(this.indx()); this.setZN(this.a); break;
      case 0x31: this.a &= this.readMem(this.indy()); this.setZN(this.a); break;

      case 0x09: this.a |= this.readMem(this.imm()); this.setZN(this.a); break;
      case 0x05: this.a |= this.readMem(this.zp()); this.setZN(this.a); break;
      case 0x15: this.a |= this.readMem(this.zpx()); this.setZN(this.a); break;
      case 0x0d: this.a |= this.readMem(this.abs()); this.setZN(this.a); break;
      case 0x1d: this.a |= this.readMem(this.absx()); this.setZN(this.a); break;
      case 0x19: this.a |= this.readMem(this.absy()); this.setZN(this.a); break;
      case 0x01: this.a |= this.readMem(this.indx()); this.setZN(this.a); break;
      case 0x11: this.a |= this.readMem(this.indy()); this.setZN(this.a); break;

      case 0x49: this.a ^= this.readMem(this.imm()); this.setZN(this.a); break;
      case 0x45: this.a ^= this.readMem(this.zp()); this.setZN(this.a); break;
      case 0x55: this.a ^= this.readMem(this.zpx()); this.setZN(this.a); break;
      case 0x4d: this.a ^= this.readMem(this.abs()); this.setZN(this.a); break;
      case 0x5d: this.a ^= this.readMem(this.absx()); this.setZN(this.a); break;
      case 0x59: this.a ^= this.readMem(this.absy()); this.setZN(this.a); break;
      case 0x41: this.a ^= this.readMem(this.indx()); this.setZN(this.a); break;
      case 0x51: this.a ^= this.readMem(this.indy()); this.setZN(this.a); break;

      case 0x24: {
        const v = this.readMem(this.zp());
        this.p = (this.p & ~0xc2) | (v & 0xc0) | ((this.a & v) === 0 ? 2 : 0);
        break;
      }
      case 0x2c: {
        const v = this.readMem(this.abs());
        this.p = (this.p & ~0xc2) | (v & 0xc0) | ((this.a & v) === 0 ? 2 : 0);
        break;
      }

      // Arithmetic
      case 0x69: this.adc(this.readMem(this.imm())); break;
      case 0x65: this.adc(this.readMem(this.zp())); break;
      case 0x75: this.adc(this.readMem(this.zpx())); break;
      case 0x6d: this.adc(this.readMem(this.abs())); break;
      case 0x7d: this.adc(this.readMem(this.absx())); break;
      case 0x79: this.adc(this.readMem(this.absy())); break;
      case 0x61: this.adc(this.readMem(this.indx())); break;
      case 0x71: this.adc(this.readMem(this.indy())); break;

      case 0xe9: case 0xeb: this.sbc(this.readMem(this.imm())); break;
      case 0xe5: this.sbc(this.readMem(this.zp())); break;
      case 0xf5: this.sbc(this.readMem(this.zpx())); break;
      case 0xed: this.sbc(this.readMem(this.abs())); break;
      case 0xfd: this.sbc(this.readMem(this.absx())); break;
      case 0xf9: this.sbc(this.readMem(this.absy())); break;
      case 0xe1: this.sbc(this.readMem(this.indx())); break;
      case 0xf1: this.sbc(this.readMem(this.indy())); break;

      // Compare
      case 0xc9: this.cmp(this.a, this.readMem(this.imm())); break;
      case 0xc5: this.cmp(this.a, this.readMem(this.zp())); break;
      case 0xd5: this.cmp(this.a, this.readMem(this.zpx())); break;
      case 0xcd: this.cmp(this.a, this.readMem(this.abs())); break;
      case 0xdd: this.cmp(this.a, this.readMem(this.absx())); break;
      case 0xd9: this.cmp(this.a, this.readMem(this.absy())); break;
      case 0xc1: this.cmp(this.a, this.readMem(this.indx())); break;
      case 0xd1: this.cmp(this.a, this.readMem(this.indy())); break;

      case 0xe0: this.cmp(this.x, this.readMem(this.imm())); break;
      case 0xe4: this.cmp(this.x, this.readMem(this.zp())); break;
      case 0xec: this.cmp(this.x, this.readMem(this.abs())); break;

      case 0xc0: this.cmp(this.y, this.readMem(this.imm())); break;
      case 0xc4: this.cmp(this.y, this.readMem(this.zp())); break;
      case 0xcc: this.cmp(this.y, this.readMem(this.abs())); break;

      // Inc / Dec
      case 0xe8: this.x = (this.x + 1) & 0xff; this.setZN(this.x); break;
      case 0xc8: this.y = (this.y + 1) & 0xff; this.setZN(this.y); break;
      case 0xca: this.x = (this.x - 1) & 0xff; this.setZN(this.x); break;
      case 0x88: this.y = (this.y - 1) & 0xff; this.setZN(this.y); break;

      case 0xe6: { const a = this.zp(); const v = (this.readMem(a) + 1) & 0xff; this.writeMem(a, v); this.setZN(v); break; }
      case 0xf6: { const a = this.zpx(); const v = (this.readMem(a) + 1) & 0xff; this.writeMem(a, v); this.setZN(v); break; }
      case 0xee: { const a = this.abs(); const v = (this.readMem(a) + 1) & 0xff; this.writeMem(a, v); this.setZN(v); break; }
      case 0xfe: { const a = this.absx(); const v = (this.readMem(a) + 1) & 0xff; this.writeMem(a, v); this.setZN(v); break; }

      case 0xc6: { const a = this.zp(); const v = (this.readMem(a) - 1) & 0xff; this.writeMem(a, v); this.setZN(v); break; }
      case 0xd6: { const a = this.zpx(); const v = (this.readMem(a) - 1) & 0xff; this.writeMem(a, v); this.setZN(v); break; }
      case 0xce: { const a = this.abs(); const v = (this.readMem(a) - 1) & 0xff; this.writeMem(a, v); this.setZN(v); break; }
      case 0xde: { const a = this.absx(); const v = (this.readMem(a) - 1) & 0xff; this.writeMem(a, v); this.setZN(v); break; }

      // Shifts / Rotates
      case 0x0a: { this.p = (this.p & ~1) | (this.a >> 7); this.a = (this.a << 1) & 0xff; this.setZN(this.a); break; }
      case 0x06: { const a = this.zp(); let v = this.readMem(a); this.p = (this.p & ~1) | (v >> 7); v = (v << 1) & 0xff; this.writeMem(a, v); this.setZN(v); break; }
      case 0x16: { const a = this.zpx(); let v = this.readMem(a); this.p = (this.p & ~1) | (v >> 7); v = (v << 1) & 0xff; this.writeMem(a, v); this.setZN(v); break; }
      case 0x0e: { const a = this.abs(); let v = this.readMem(a); this.p = (this.p & ~1) | (v >> 7); v = (v << 1) & 0xff; this.writeMem(a, v); this.setZN(v); break; }
      case 0x1e: { const a = this.absx(); let v = this.readMem(a); this.p = (this.p & ~1) | (v >> 7); v = (v << 1) & 0xff; this.writeMem(a, v); this.setZN(v); break; }

      case 0x4a: { this.p = (this.p & ~1) | (this.a & 1); this.a >>= 1; this.setZN(this.a); break; }
      case 0x46: { const a = this.zp(); let v = this.readMem(a); this.p = (this.p & ~1) | (v & 1); v >>= 1; this.writeMem(a, v); this.setZN(v); break; }
      case 0x56: { const a = this.zpx(); let v = this.readMem(a); this.p = (this.p & ~1) | (v & 1); v >>= 1; this.writeMem(a, v); this.setZN(v); break; }
      case 0x4e: { const a = this.abs(); let v = this.readMem(a); this.p = (this.p & ~1) | (v & 1); v >>= 1; this.writeMem(a, v); this.setZN(v); break; }
      case 0x5e: { const a = this.absx(); let v = this.readMem(a); this.p = (this.p & ~1) | (v & 1); v >>= 1; this.writeMem(a, v); this.setZN(v); break; }

      case 0x2a: { const c = this.p & 1; this.p = (this.p & ~1) | (this.a >> 7); this.a = ((this.a << 1) | c) & 0xff; this.setZN(this.a); break; }
      case 0x26: { const a = this.zp(); const c = this.p & 1; let v = this.readMem(a); this.p = (this.p & ~1) | (v >> 7); v = ((v << 1) | c) & 0xff; this.writeMem(a, v); this.setZN(v); break; }
      case 0x36: { const a = this.zpx(); const c = this.p & 1; let v = this.readMem(a); this.p = (this.p & ~1) | (v >> 7); v = ((v << 1) | c) & 0xff; this.writeMem(a, v); this.setZN(v); break; }
      case 0x2e: { const a = this.abs(); const c = this.p & 1; let v = this.readMem(a); this.p = (this.p & ~1) | (v >> 7); v = ((v << 1) | c) & 0xff; this.writeMem(a, v); this.setZN(v); break; }
      case 0x3e: { const a = this.absx(); const c = this.p & 1; let v = this.readMem(a); this.p = (this.p & ~1) | (v >> 7); v = ((v << 1) | c) & 0xff; this.writeMem(a, v); this.setZN(v); break; }

      case 0x6a: { const c = this.p & 1; this.p = (this.p & ~1) | (this.a & 1); this.a = (this.a >> 1) | (c << 7); this.setZN(this.a); break; }
      case 0x66: { const a = this.zp(); const c = this.p & 1; let v = this.readMem(a); this.p = (this.p & ~1) | (v & 1); v = (v >> 1) | (c << 7); this.writeMem(a, v); this.setZN(v); break; }
      case 0x76: { const a = this.zpx(); const c = this.p & 1; let v = this.readMem(a); this.p = (this.p & ~1) | (v & 1); v = (v >> 1) | (c << 7); this.writeMem(a, v); this.setZN(v); break; }
      case 0x6e: { const a = this.abs(); const c = this.p & 1; let v = this.readMem(a); this.p = (this.p & ~1) | (v & 1); v = (v >> 1) | (c << 7); this.writeMem(a, v); this.setZN(v); break; }
      case 0x7e: { const a = this.absx(); const c = this.p & 1; let v = this.readMem(a); this.p = (this.p & ~1) | (v & 1); v = (v >> 1) | (c << 7); this.writeMem(a, v); this.setZN(v); break; }

      // Jumps / Calls / Returns
      case 0x4c: this.pc = this.abs(); break;
      case 0x6c: this.pc = this.ind(); break;
      case 0x20: {
        const target = this.abs();
        const ret = (this.pc - 1) & 0xffff;
        this.push(ret >> 8);
        this.push(ret & 0xff);
        this.pc = target;
        break;
      }
      case 0x60: {
        const lo = this.pop();
        const hi = this.pop();
        this.pc = ((lo | (hi << 8)) + 1) & 0xffff;
        break;
      }
      case 0x40: {
        this.p = (this.pop() & ~0x10) | 0x20;
        const lo = this.pop();
        const hi = this.pop();
        this.pc = lo | (hi << 8);
        break;
      }
      case 0x00: return false; // BRK ends subroutine cleanly

      // Branches
      case 0x10: this.branch((this.p & 0x80) === 0); break;
      case 0x30: this.branch((this.p & 0x80) !== 0); break;
      case 0x50: this.branch((this.p & 0x40) === 0); break;
      case 0x70: this.branch((this.p & 0x40) !== 0); break;
      case 0x90: this.branch((this.p & 0x01) === 0); break;
      case 0xb0: this.branch((this.p & 0x01) !== 0); break;
      case 0xd0: this.branch((this.p & 0x02) === 0); break;
      case 0xf0: this.branch((this.p & 0x02) !== 0); break;

      // Flags
      case 0x18: this.p &= ~0x01; break;
      case 0x38: this.p |= 0x01; break;
      case 0x58: this.p &= ~0x04; break;
      case 0x78: this.p |= 0x04; break;
      case 0xb8: this.p &= ~0x40; break;
      case 0xd8: this.p &= ~0x08; break;
      case 0xf8: this.p |= 0x08; break;

      // Common undocumented opcodes used by NES music engines
      case 0xa7: { const v = this.readMem(this.zp()); this.a = v; this.x = v; this.setZN(v); break; }
      case 0xb7: { const v = this.readMem(this.zpy()); this.a = v; this.x = v; this.setZN(v); break; }
      case 0xaf: { const v = this.readMem(this.abs()); this.a = v; this.x = v; this.setZN(v); break; }
      case 0xbf: { const v = this.readMem(this.absy()); this.a = v; this.x = v; this.setZN(v); break; }
      case 0xa3: { const v = this.readMem(this.indx()); this.a = v; this.x = v; this.setZN(v); break; }
      case 0xb3: { const v = this.readMem(this.indy()); this.a = v; this.x = v; this.setZN(v); break; }
      case 0x87: this.writeMem(this.zp(), this.a & this.x); break;
      case 0x97: this.writeMem(this.zpy(), this.a & this.x); break;
      case 0x8f: this.writeMem(this.abs(), this.a & this.x); break;
      case 0x83: this.writeMem(this.indx(), this.a & this.x); break;

      // NOP & multi-byte undocumented NOPs
      case 0xea: case 0x1a: case 0x3a: case 0x5a: case 0x7a: case 0xda: case 0xfa: break;
      case 0x80: case 0x82: case 0x89: case 0xc2: case 0xe2:
      case 0x04: case 0x44: case 0x64: case 0x14: case 0x34: case 0x54: case 0x74: case 0xd4: case 0xf4:
        this.pc = (this.pc + 1) & 0xffff; break;
      case 0x0c: case 0x1c: case 0x3c: case 0x5c: case 0x7c: case 0xdc: case 0xfc:
        this.pc = (this.pc + 2) & 0xffff; break;

      // JAM / HLT
      case 0x02: case 0x12: case 0x22: case 0x32: case 0x42: case 0x52:
      case 0x62: case 0x72: case 0x92: case 0xb2: case 0xd2: case 0xf2:
        return false;

      default:
        break;
    }
    return true;
  }
}

/**
 * Runs a fast, headless 6502 + APU scan of an NSF track to extract:
 * - Estimated tracker speed (frames per row) & synchronized BPM
 * - Per-channel note events across frames
 * - Deduplicated pattern IDs per channel per frame (for FrameOrderMatrix)
 */
export function analyzeNsfTimeline(
  buffer: ArrayBuffer,
  songIndex = 0,
  patternLength = 32,
  maxFrames = 64
): NsfAnalyzedTimeline | null {
  const player = new NsfPlayer();
  if (!player.load(buffer.slice(0), songIndex)) return null;
  const header = player.getHeader();
  if (!header) return null;

  const safePatLen = Math.max(16, Math.min(64, patternLength));
  const safeMaxFrames = Math.max(1, Math.min(96, maxFrames));
  const speedUs = header.pal ? header.palSpeedUs : header.ntscSpeedUs;
  const frameRateHz = 1_000_000 / Math.max(1000, speedUs);

  // 1. Sample first ~480 CPU frames (~8s) to detect natural tracker row cadence
  const probeCount = 480;
  const probeSnapshots: Array<Array<{ midiNote: number; volume: number }>> = [];
  const transitionFrames: number[] = [];
  let prevNotes = new Array<number>(12).fill(-1);
  let prevVols = new Array<number>(12).fill(0);

  for (let f = 0; f < probeCount; f++) {
    const snap = player.getChannelNoteVolumes();
    probeSnapshots.push(snap);
    let hasTransition = false;
    for (let ch = 0; ch < 5; ch++) {
      const curNote = snap[ch]?.midiNote ?? -1;
      const curVol = snap[ch]?.volume ?? 0;
      if (curNote >= 0 && (curNote !== prevNotes[ch] || curVol > prevVols[ch] + 2)) {
        hasTransition = true;
      }
      prevNotes[ch] = curNote;
      prevVols[ch] = curVol;
    }
    if (hasTransition) {
      transitionFrames.push(f);
    }
    player.stepSingleFrameHeadless();
  }

  // Score candidate speeds (framesPerRow in 3..12) by transition alignment
  let bestFpr = 6;
  let bestPhase = 0;
  if (transitionFrames.length >= 6) {
    let bestScore = -1;
    for (const cand of [6, 4, 5, 8, 3, 7, 9, 10, 12]) {
      for (let phase = 0; phase < cand; phase++) {
        let hits = 0;
        for (const tf of transitionFrames) {
          if ((tf - phase + cand) % cand === 0) hits++;
        }
        // Slight preference for classic speed 6 / 4 / 8 on ties
        const prior = cand === 6 ? 0.35 : cand === 4 || cand === 8 ? 0.2 : 0;
        const score = hits / transitionFrames.length + prior * 0.05;
        if (score > bestScore) {
          bestScore = score;
          bestFpr = cand;
          bestPhase = phase;
        }
      }
    }
  }

  // Compute synchronized BPM & beatLength so rowsPerSec == frameRateHz / bestFpr
  const rowsPerSec = frameRateHz / bestFpr;
  let beatLength = 4;
  let bpm = Math.round((rowsPerSec * 60) / beatLength);
  if (bpm > 280) {
    beatLength = 8;
    bpm = Math.round((rowsPerSec * 60) / beatLength);
  } else if (bpm < 50) {
    beatLength = 2;
    bpm = Math.round((rowsPerSec * 60) / beatLength);
  }
  bpm = Math.max(40, Math.min(300, bpm));

  // 2. Scan full song rows from CPU frame 0 (reusing probeSnapshots for initial frames)
  const maxRows = safeMaxFrames * safePatLen;
  const totalSlots = 12;
  const channelNotes: NsfAnalyzedChannelNote[][] = Array.from({ length: totalSlots }, () => []);
  const rowSnapshots: Array<Array<{ midiNote: number; volume: number }>> = [];

  const lastEmittedNote = new Array<number>(totalSlots).fill(-1);
  const lastEmittedVol = new Array<number>(totalSlots).fill(0);
  let sawAnyMusic = false;
  let consecutiveSilentRows = 0;

  for (let row = 0; row < maxRows; row++) {
    const cpuFrame = bestPhase + row * bestFpr;
    while (probeSnapshots.length <= cpuFrame) {
      probeSnapshots.push(player.getChannelNoteVolumes());
      player.stepSingleFrameHeadless();
    }
    const snap = probeSnapshots[cpuFrame];
    rowSnapshots.push(snap);

    let rowHasSound = false;
    for (let ch = 0; ch < totalSlots; ch++) {
      const curNote = snap[ch]?.midiNote ?? -1;
      const curVol = snap[ch]?.volume ?? 0;
      if (curNote >= 0) {
        rowHasSound = true;
        sawAnyMusic = true;
      }
      if (curNote !== lastEmittedNote[ch] || (curNote >= 0 && curVol > lastEmittedVol[ch] + 3)) {
        channelNotes[ch].push({ time: row, midiNote: curNote, volume: curVol });
        lastEmittedNote[ch] = curNote;
      }
      lastEmittedVol[ch] = curVol;
    }

    if (sawAnyMusic) {
      if (rowHasSound) {
        consecutiveSilentRows = 0;
      } else {
        consecutiveSilentRows++;
        if (consecutiveSilentRows >= safePatLen * 2 && row >= safePatLen * 2) {
          break;
        }
      }
    }
  }

  // Determine actual frame count (trim trailing silent frames)
  let rawFrameCount = Math.max(1, Math.ceil(rowSnapshots.length / safePatLen));
  while (rawFrameCount > 1) {
    const startR = (rawFrameCount - 1) * safePatLen;
    const endR = Math.min(rowSnapshots.length, startR + safePatLen);
    let hasSound = false;
    for (let r = startR; r < endR && !hasSound; r++) {
      for (let ch = 0; ch < totalSlots; ch++) {
        if ((rowSnapshots[r]?.[ch]?.midiNote ?? -1) >= 0) {
          hasSound = true;
          break;
        }
      }
    }
    if (!hasSound) {
      rawFrameCount--;
    } else {
      break;
    }
  }

  // Build per-channel pattern hashes across each frame & detect natural full-song loop
  const frameChannelKeys: string[][] = [];
  for (let fIdx = 0; fIdx < rawFrameCount; fIdx++) {
    const startR = fIdx * safePatLen;
    const keys: string[] = [];
    for (let ch = 0; ch < totalSlots; ch++) {
      const parts: string[] = [];
      for (let r = 0; r < safePatLen; r++) {
        const cell = rowSnapshots[startR + r]?.[ch];
        const n = cell ? cell.midiNote : -1;
        if (n >= 0) parts.push(`${r}:${n}`);
      }
      keys.push(parts.join(','));
    }
    frameChannelKeys.push(keys);
  }

  // Detect natural loop if >= 4 consecutive non-empty frames repeat cleanly at frame >= 8
  let finalFrameCount = rawFrameCount;
  let loopFrame = 0;
  if (rawFrameCount >= 12) {
    const frameSigs = frameChannelKeys.map((cols) => cols.slice(0, 5).join('|'));
    outer: for (let loopStart = 0; loopStart <= rawFrameCount - 8; loopStart++) {
      for (let candidateEnd = Math.max(loopStart + 4, 8); candidateEnd <= rawFrameCount - 4; candidateEnd++) {
        const span = 4;
        let matches = true;
        let nonEmpty = 0;
        for (let k = 0; k < span; k++) {
          if (frameSigs[loopStart + k] !== frameSigs[candidateEnd + k]) {
            matches = false;
            break;
          }
          if (frameSigs[loopStart + k].replace(/\|/g, '').length > 0) nonEmpty++;
        }
        if (matches && nonEmpty >= 3) {
          finalFrameCount = candidateEnd;
          loopFrame = loopStart;
          break outer;
        }
      }
    }
  }

  // Build deduplicated per-channel pattern IDs & orderMatrix
  const channelPatterns: Map<number, NsfAnalyzedChannelNote[]>[] = Array.from(
    { length: totalSlots },
    () => new Map<number, NsfAnalyzedChannelNote[]>()
  );
  const channelKeyToId: Map<string, number>[] = Array.from(
    { length: totalSlots },
    () => new Map<string, number>()
  );
  const orderMatrix: number[][] = [];

  for (let fIdx = 0; fIdx < finalFrameCount; fIdx++) {
    const rowCols: number[] = [];
    const startR = fIdx * safePatLen;
    for (let ch = 0; ch < totalSlots; ch++) {
      const key = frameChannelKeys[fIdx][ch];
      let patId = channelKeyToId[ch].get(key);
      if (patId === undefined) {
        patId = channelKeyToId[ch].size;
        channelKeyToId[ch].set(key, patId);
        // Extract pattern note events local to [0..safePatLen-1]
        const localNotes: NsfAnalyzedChannelNote[] = [];
        for (const ev of channelNotes[ch]) {
          if (ev.time >= startR && ev.time < startR + safePatLen) {
            localNotes.push({ ...ev, time: ev.time - startR });
          }
        }
        channelPatterns[ch].set(patId, localNotes);
      }
      rowCols.push(patId);
    }
    orderMatrix.push(rowCols);
  }

  const actualRowsPerSec = (bpm / 60) * beatLength;
  const totalSeconds = (finalFrameCount * safePatLen) / Math.max(0.1, actualRowsPerSec);

  return {
    songIndex,
    framesPerRow: bestFpr,
    bpm,
    beatLength,
    patternLength: safePatLen,
    frameCount: finalFrameCount,
    totalSeconds,
    loopFrame,
    channelNotes,
    orderMatrix,
    channelPatterns,
  };
}

