/**
 * src/engines/nsfExpansions.ts
 * Real-time register-level synthesizers for NES NSF expansion chips:
 *  - Konami VRC6 (0x01): 2 Pulse (8-step duty) + 1 Sawtooth
 *  - Konami VRC7 (0x02): 6 YM2413 FM channels (15 presets + custom patch)
 *  - Famicom Disk System / FDS (0x04): 64-step wavetable + FM modulator
 *  - Nintendo MMC5 (0x08): 2 Pulse + raw 8-bit PCM DAC + 1KB exRAM
 *  - Namco 163 / N163 (0x10): 128-byte RAM wavetable (up to 8 channels)
 *  - Sunsoft 5B / YM2149F (0x20): 3 Square + shared noise & envelope
 *  - EPSM / YMF288 (0x40 / $401C-$401F): 3 SSG + 6 FM + 6 Rhythm
 */

export const NSF_EXPANSION_MASK = {
  VRC6: 0x01,
  VRC7: 0x02,
  FDS: 0x04,
  MMC5: 0x08,
  N163: 0x10,
  S5B: 0x20,
  EPSM: 0x40,
} as const;

const TWO_PI = Math.PI * 2;

// YM2413-inspired 15 built-in FM preset parameters: [modRatio, modIndex, decay]
const VRC7_PRESETS: Array<[number, number, number]> = [
  [1.0, 1.5, 0.9997], // 0: Custom (fallback)
  [3.0, 2.2, 0.9992], // 1: Violin
  [1.0, 3.0, 0.9985], // 2: Guitar
  [1.0, 1.8, 0.9982], // 3: Piano
  [2.0, 1.1, 0.9994], // 4: Flute
  [3.0, 1.6, 0.9993], // 5: Clarinet
  [1.0, 2.8, 0.9991], // 6: Oboe
  [1.0, 3.5, 0.9989], // 7: Trumpet
  [2.0, 2.0, 0.9998], // 8: Organ
  [1.0, 2.5, 0.9994], // 9: Horn
  [2.0, 3.2, 0.9992], // 10: Synth
  [3.0, 2.9, 0.9980], // 11: Harpsichord
  [4.0, 2.0, 0.9978], // 12: Vibraphone
  [1.0, 4.0, 0.9990], // 13: Synth Bass
  [1.0, 1.4, 0.9988], // 14: Acoustic Bass
  [2.0, 2.6, 0.9986], // 15: Electric Guitar
];

// ---- 1. Konami VRC6 ----
class Vrc6Chip {
  private p = [
    { ctrl: 0, period: 0, enabled: false, timer: 0, step: 0 },
    { ctrl: 0, period: 0, enabled: false, timer: 0, step: 0 },
  ];
  private saw = { rate: 0, period: 0, enabled: false, timer: 0, step: 0, accum: 0 };
  private halt = false;
  private freqShift = 0;

  write(addr: number, val: number) {
    if (addr === 0x9003) {
      this.halt = (val & 0x01) !== 0;
      this.freqShift = (val & 0x04) ? 8 : (val & 0x02) ? 4 : 0;
      return;
    }
    if (addr >= 0x9000 && addr <= 0x9002) {
      this.writePulse(0, addr - 0x9000, val);
    } else if (addr >= 0xa000 && addr <= 0xa002) {
      this.writePulse(1, addr - 0xa000, val);
    } else if (addr >= 0xb000 && addr <= 0xb002) {
      const r = addr - 0xb000;
      if (r === 0) this.saw.rate = val & 0x3f;
      else if (r === 1) this.saw.period = (this.saw.period & 0xf00) | val;
      else {
        this.saw.period = (this.saw.period & 0xff) | ((val & 0x0f) << 8);
        this.saw.enabled = (val & 0x80) !== 0;
        if (!this.saw.enabled) {
          this.saw.accum = 0;
          this.saw.step = 0;
        }
      }
    }
  }

  private writePulse(idx: number, r: number, val: number) {
    const ch = this.p[idx];
    if (r === 0) ch.ctrl = val;
    else if (r === 1) ch.period = (ch.period & 0xf00) | val;
    else {
      ch.period = (ch.period & 0xff) | ((val & 0x0f) << 8);
      ch.enabled = (val & 0x80) !== 0;
      if (!ch.enabled) ch.step = 0;
    }
  }

  stepAndOutput(cycles: number): number {
    if (this.halt) return 0;
    let sum = 0;

    for (const ch of this.p) {
      if (!ch.enabled) continue;
      const effPeriod = (ch.period >> this.freqShift) + 1;
      ch.timer -= cycles;
      while (ch.timer <= 0) {
        ch.timer += effPeriod;
        ch.step = (ch.step + 1) & 15;
      }
      const mode = (ch.ctrl & 0x80) !== 0;
      const duty = (ch.ctrl >> 4) & 7;
      const vol = ch.ctrl & 0x0f;
      if (mode || ch.step <= duty) {
        sum += vol / 15;
      }
    }

    if (this.saw.enabled) {
      const effPeriod = (this.saw.period >> this.freqShift) + 1;
      this.saw.timer -= cycles;
      while (this.saw.timer <= 0) {
        this.saw.timer += effPeriod;
        this.saw.step++;
        if (this.saw.step >= 14) {
          this.saw.step = 0;
          this.saw.accum = 0;
        } else if ((this.saw.step & 1) === 0) {
          this.saw.accum = (this.saw.accum + this.saw.rate) & 0xff;
        }
      }
      sum += ((this.saw.accum >> 3) / 31) * 1.1;
    }

    return sum * 0.14;
  }
}

// ---- 2. Konami VRC7 (YM2413 6 FM channels) ----
class Vrc7Chip {
  private regAddr = 0;
  private customRegs = new Uint8Array(8);
  private ch = Array.from({ length: 6 }, () => ({
    fnum: 0,
    block: 0,
    keyOn: false,
    inst: 0,
    vol: 15,
    phaseC: 0,
    phaseM: 0,
    env: 0,
  }));

  write(addr: number, val: number) {
    if (addr === 0x9010) {
      this.regAddr = val & 0xff;
    } else if (addr === 0x9030) {
      const r = this.regAddr;
      if (r < 0x08) {
        this.customRegs[r] = val;
      } else if (r >= 0x10 && r <= 0x15) {
        const c = this.ch[r - 0x10];
        c.fnum = (c.fnum & 0x100) | val;
      } else if (r >= 0x20 && r <= 0x25) {
        const c = this.ch[r - 0x20];
        c.fnum = (c.fnum & 0xff) | ((val & 0x01) << 8);
        c.block = (val >> 1) & 7;
        const wasOn = c.keyOn;
        c.keyOn = (val & 0x10) !== 0;
        if (c.keyOn && !wasOn) {
          c.env = 1.0;
          c.phaseC = 0;
          c.phaseM = 0;
        }
      } else if (r >= 0x30 && r <= 0x35) {
        const c = this.ch[r - 0x30];
        c.inst = (val >> 4) & 0x0f;
        c.vol = val & 0x0f;
      }
    }
  }

  sample(sampleRate: number): number {
    let sum = 0;
    for (const c of this.ch) {
      if (c.env <= 0.002 || c.vol >= 15 || c.fnum === 0) continue;
      // Approximate YM2413 frequency from fnum & block
      const freq = (c.fnum * 49716) / (1 << (19 - c.block));
      if (freq < 20 || freq > 12000) continue;

      const preset =
        c.inst === 0
          ? [Math.max(0.5, (this.customRegs[0] & 0x0f) || 1), ((this.customRegs[2] & 0x3f) / 16) + 0.5, 0.999]
          : VRC7_PRESETS[c.inst] || VRC7_PRESETS[1];

      const [modRatio, modIndex, decay] = preset;
      const dt = freq / sampleRate;
      c.phaseM = (c.phaseM + dt * modRatio) % 1;
      c.phaseC = (c.phaseC + dt) % 1;

      const mod = Math.sin(c.phaseM * TWO_PI) * modIndex * c.env;
      const out = Math.sin(c.phaseC * TWO_PI + mod);
      const gain = Math.pow(10, -(c.vol * 3) / 20);
      sum += out * c.env * gain;

      c.env *= c.keyOn ? decay : 0.992;
    }
    return sum * 0.14;
  }
}

// ---- 3. Famicom Disk System (FDS) ----
class FdsChip {
  private wave = new Uint8Array(64);
  private modTable = new Int8Array(32);
  private waveWriteEnable = false;
  private masterVol = 0;
  private volEnvGain = 0;
  private volEnvSpeed = 0;
  private volEnvMode = 2;
  private freq = 0;
  private halt = true;
  private phase = 0;
  private modFreq = 0;
  private modGain = 0;
  private modPhase = 0;
  private modHalt = true;

  write(addr: number, val: number) {
    if (addr >= 0x4040 && addr <= 0x407f) {
      if (this.waveWriteEnable) this.wave[addr - 0x4040] = val & 0x3f;
      return;
    }
    switch (addr) {
      case 0x4080:
        this.volEnvMode = (val >> 6) & 3;
        this.volEnvSpeed = val & 0x3f;
        if (this.volEnvMode >= 2) this.volEnvGain = Math.min(32, val & 0x3f);
        break;
      case 0x4082:
        this.freq = (this.freq & 0xf00) | val;
        break;
      case 0x4083:
        this.freq = (this.freq & 0xff) | ((val & 0x0f) << 8);
        this.halt = (val & 0x80) !== 0;
        break;
      case 0x4084:
        if ((val & 0x80) !== 0) this.modGain = Math.min(32, val & 0x3f);
        break;
      case 0x4086:
        this.modFreq = (this.modFreq & 0xf00) | val;
        break;
      case 0x4087:
        this.modFreq = (this.modFreq & 0xff) | ((val & 0x0f) << 8);
        this.modHalt = (val & 0x80) !== 0;
        break;
      case 0x4088: {
        // Shift 32-step modulation table
        this.modTable.copyWithin(0, 1);
        const raw = val & 7;
        const deltas = [0, 1, 2, 4, -8, -4, -2, -1];
        this.modTable[31] = deltas[raw];
        break;
      }
      case 0x4089:
        this.waveWriteEnable = (val & 0x80) !== 0;
        this.masterVol = val & 3;
        break;
    }
  }

  read(addr: number): number {
    if (addr >= 0x4040 && addr <= 0x407f) return this.wave[addr - 0x4040];
    if (addr === 0x4090) return this.volEnvGain & 0x3f;
    if (addr === 0x4092) return this.modGain & 0x3f;
    return 0;
  }

  stepAndOutput(cycles: number, cpuHz: number): number {
    if (this.halt || this.freq === 0) return 0;
    let modOffset = 0;
    if (!this.modHalt && this.modFreq > 0 && this.modGain > 0) {
      this.modPhase = (this.modPhase + (this.modFreq * cycles) / 65536) % 32;
      modOffset = this.modTable[Math.floor(this.modPhase)] * this.modGain * 0.15;
    }
    const effFreq = Math.max(1, this.freq + modOffset);
    this.phase = (this.phase + (effFreq * cycles) / 65536) % 64;
    const sampleVal = (this.wave[Math.floor(this.phase)] / 63) * 2 - 1;
    const volScale = [1.0, 0.667, 0.5, 0.4][this.masterVol] || 1.0;
    const envScale = Math.min(32, this.volEnvGain || 32) / 32;
    void cpuHz;
    return sampleVal * envScale * volScale * 0.28;
  }
}

// ---- 4. Nintendo MMC5 ----
const MMC5_DUTY = [
  [0, 1, 0, 0, 0, 0, 0, 0],
  [0, 1, 1, 0, 0, 0, 0, 0],
  [0, 1, 1, 1, 1, 0, 0, 0],
  [1, 0, 0, 1, 1, 1, 1, 1],
];
const MMC5_LEN = [
  10, 254, 20, 2, 40, 4, 80, 6, 160, 8, 60, 10, 14, 12, 26, 14,
  12, 16, 24, 18, 48, 20, 96, 22, 192, 24, 72, 26, 16, 28, 32, 30,
];

class Mmc5Chip {
  private exRam = new Uint8Array(0x400);
  private p = [
    { enabled: false, duty: 0, halt: false, constVol: false, vol: 0, period: 0, timer: 0, step: 0, len: 0, env: 15 },
    { enabled: false, duty: 0, halt: false, constVol: false, vol: 0, period: 0, timer: 0, step: 0, len: 0, env: 15 },
  ];
  private pcm = 0;

  write(addr: number, val: number) {
    if (addr >= 0x5c00 && addr <= 0x5ff7) {
      this.exRam[addr - 0x5c00] = val;
      return;
    }
    if (addr >= 0x5000 && addr <= 0x5003) {
      this.writePulse(0, addr - 0x5000, val);
    } else if (addr >= 0x5004 && addr <= 0x5007) {
      this.writePulse(1, addr - 0x5004, val);
    } else if (addr === 0x5011) {
      this.pcm = val;
    } else if (addr === 0x5015) {
      this.p[0].enabled = (val & 1) !== 0;
      if (!this.p[0].enabled) this.p[0].len = 0;
      this.p[1].enabled = (val & 2) !== 0;
      if (!this.p[1].enabled) this.p[1].len = 0;
    }
  }

  read(addr: number): number {
    if (addr >= 0x5c00 && addr <= 0x5ff7) return this.exRam[addr - 0x5c00];
    if (addr === 0x5015) {
      return (this.p[0].len > 0 ? 1 : 0) | (this.p[1].len > 0 ? 2 : 0);
    }
    return 0;
  }

  private writePulse(idx: number, r: number, val: number) {
    const c = this.p[idx];
    if (r === 0) {
      c.duty = (val >> 6) & 3;
      c.halt = (val & 0x20) !== 0;
      c.constVol = (val & 0x10) !== 0;
      c.vol = val & 0x0f;
    } else if (r === 2) {
      c.period = (c.period & 0x700) | val;
    } else if (r === 3) {
      c.period = (c.period & 0xff) | ((val & 7) << 8);
      if (c.enabled) c.len = MMC5_LEN[(val >> 3) & 0x1f];
      c.step = 0;
      c.env = 15;
    }
  }

  stepAndOutput(cycles: number): number {
    let sum = 0;
    for (const c of this.p) {
      if (!c.enabled || c.len === 0 || c.period < 8) continue;
      c.timer -= cycles;
      while (c.timer <= 0) {
        c.timer += (c.period + 1) * 2;
        c.step = (c.step + 1) & 7;
      }
      if (MMC5_DUTY[c.duty][c.step]) {
        sum += (c.constVol ? c.vol : c.env) / 15;
      }
    }
    const pcmOut = (this.pcm / 127.5 - 1) * 0.25;
    return sum * 0.14 + pcmOut;
  }
}

// ---- 5. Namco 163 (N163) ----
class N163Chip {
  private ram = new Uint8Array(128);
  private addr = 0;
  private autoInc = false;
  private phases = new Float64Array(8);

  write(regAddr: number, val: number) {
    if (regAddr === 0xf800) {
      this.addr = val & 0x7f;
      this.autoInc = (val & 0x80) !== 0;
    } else if (regAddr === 0x4800) {
      this.ram[this.addr] = val;
      if (this.autoInc) this.addr = (this.addr + 1) & 0x7f;
    }
  }

  read(regAddr: number): number {
    if (regAddr === 0x4800) {
      const v = this.ram[this.addr];
      if (this.autoInc) this.addr = (this.addr + 1) & 0x7f;
      return v;
    }
    return 0;
  }

  stepAndOutput(cycles: number): number {
    const numCh = ((this.ram[0x7f] >> 4) & 7) + 1;
    let sum = 0;
    for (let i = 0; i < numCh; i++) {
      const base = 0x78 - i * 8;
      const freq =
        this.ram[base] |
        (this.ram[base + 2] << 8) |
        ((this.ram[base + 4] & 3) << 16);
      const waveLen = Math.max(4, Math.min(256, 256 - (this.ram[base + 4] & 0xfc)));
      const wavePos = this.ram[base + 6];
      const vol = this.ram[base + 7] & 0x0f;
      if (freq === 0 || vol === 0) continue;

      const phaseInc = (freq * cycles) / (15 * numCh * 65536);
      this.phases[i] = (this.phases[i] + phaseInc) % waveLen;
      const sampleIdx = (wavePos + Math.floor(this.phases[i])) & 0xff;
      const byteVal = this.ram[(sampleIdx >> 1) & 0x7f];
      const nib = (sampleIdx & 1) === 0 ? byteVal & 0x0f : (byteVal >> 4) & 0x0f;
      sum += ((nib - 8) / 8) * (vol / 15);
    }
    return (sum / Math.max(1, numCh * 0.5)) * 0.25;
  }
}

// ---- 6. Sunsoft 5B / YM2149F ----
class Sunsoft5BChip {
  private regAddr = 0;
  private regs = new Uint8Array(16);
  private timers = [0, 0, 0];
  private phase = [0, 0, 0];
  private noiseTimer = 0;
  private noiseLfsr = 1;
  private envTimer = 0;
  private envStep = 0;

  write(addr: number, val: number) {
    if (addr === 0xc000) {
      this.regAddr = val & 0x0f;
    } else if (addr === 0xe000) {
      this.regs[this.regAddr] = val;
      if (this.regAddr === 13) this.envStep = 0;
    }
  }

  stepAndOutput(cycles: number): number {
    // Shared noise generator
    const nPeriod = Math.max(1, this.regs[6] & 0x1f) * 16;
    this.noiseTimer -= cycles;
    while (this.noiseTimer <= 0) {
      this.noiseTimer += nPeriod;
      const bit = ((this.noiseLfsr & 1) ^ ((this.noiseLfsr >> 3) & 1)) & 1;
      this.noiseLfsr = (this.noiseLfsr >> 1) | (bit << 16);
    }
    const noiseBit = (this.noiseLfsr & 1) === 0;

    // Shared envelope
    const ePeriod = Math.max(1, this.regs[11] | (this.regs[12] << 8)) * 16;
    this.envTimer -= cycles;
    while (this.envTimer <= 0) {
      this.envTimer += ePeriod;
      this.envStep = (this.envStep + 1) & 31;
    }
    const shape = this.regs[13] & 0x0f;
    const envLevel = (shape & 4) !== 0 ? (this.envStep < 16 ? this.envStep : 15) : (this.envStep < 16 ? 15 - this.envStep : 0);

    const mixer = this.regs[7];
    let sum = 0;
    for (let i = 0; i < 3; i++) {
      const period = Math.max(1, this.regs[i * 2] | ((this.regs[i * 2 + 1] & 0x0f) << 8)) * 8;
      this.timers[i] -= cycles;
      while (this.timers[i] <= 0) {
        this.timers[i] += period;
        this.phase[i] ^= 1;
      }
      const toneOn = ((mixer >> i) & 1) === 0 ? this.phase[i] === 1 : true;
      const noiseOn = ((mixer >> (i + 3)) & 1) === 0 ? noiseBit : true;
      if (toneOn && noiseOn) {
        const vr = this.regs[8 + i];
        const level = (vr & 0x10) !== 0 ? envLevel : vr & 0x0f;
        sum += level / 15;
      }
    }
    return sum * 0.14;
  }
}

// ---- 7. EPSM (Experimental YMF288: 3 SSG + 6 FM + 6 Rhythm) ----
class EpsmChip {
  private addr0 = 0;
  private addr1 = 0;
  private ssg = new Sunsoft5BChip();
  private fm = Array.from({ length: 6 }, () => ({ fnum: 0, block: 0, keyOn: false, phaseC: 0, phaseM: 0, env: 0 }));
  private rhythmEnv = [0, 0, 0, 0, 0, 0];
  private rhythmFreq = [140, 220, 620, 4800, 180, 950];
  private rhythmPhase = [0, 0, 0, 0, 0, 0];
  public detected = false;

  write(addr: number, val: number) {
    this.detected = true;
    if (addr === 0x401c) {
      this.addr0 = val & 0xff;
    } else if (addr === 0x401d) {
      const r = this.addr0;
      if (r <= 0x0d) {
        this.ssg.write(0xc000, r);
        this.ssg.write(0xe000, val);
      } else if (r === 0x10) {
        // Rhythm key-on bits 0..5
        if ((val & 0x80) === 0) {
          for (let i = 0; i < 6; i++) {
            if ((val & (1 << i)) !== 0) this.rhythmEnv[i] = 1.0;
          }
        }
      } else if (r === 0x28) {
        const ch = (val & 3) + ((val & 4) ? 3 : 0);
        if (ch < 6) {
          const on = (val & 0xf0) !== 0;
          if (on && !this.fm[ch].keyOn) this.fm[ch].env = 1.0;
          this.fm[ch].keyOn = on;
        }
      } else if (r >= 0xa0 && r <= 0xa2) {
        const ch = r - 0xa0;
        this.fm[ch].fnum = (this.fm[ch].fnum & 0x700) | val;
      } else if (r >= 0xa4 && r <= 0xa6) {
        const ch = r - 0xa4;
        this.fm[ch].fnum = (this.fm[ch].fnum & 0xff) | ((val & 7) << 8);
        this.fm[ch].block = (val >> 3) & 7;
      }
    } else if (addr === 0x401e) {
      this.addr1 = val & 0xff;
    } else if (addr === 0x401f) {
      const r = this.addr1;
      if (r >= 0xa0 && r <= 0xa2) {
        const ch = 3 + (r - 0xa0);
        this.fm[ch].fnum = (this.fm[ch].fnum & 0x700) | val;
      } else if (r >= 0xa4 && r <= 0xa6) {
        const ch = 3 + (r - 0xa4);
        this.fm[ch].fnum = (this.fm[ch].fnum & 0xff) | ((val & 7) << 8);
        this.fm[ch].block = (val >> 3) & 7;
      }
    }
  }

  stepAndOutput(cycles: number, sampleRate: number): number {
    if (!this.detected) return 0;
    let sum = this.ssg.stepAndOutput(cycles) * 0.8;
    for (const c of this.fm) {
      if (c.env <= 0.002 || c.fnum === 0) continue;
      const freq = (c.fnum * 55466) / (1 << (20 - c.block));
      if (freq < 20 || freq > 12000) continue;
      const dt = freq / sampleRate;
      c.phaseM = (c.phaseM + dt * 2) % 1;
      c.phaseC = (c.phaseC + dt) % 1;
      const out = Math.sin(c.phaseC * TWO_PI + Math.sin(c.phaseM * TWO_PI) * 1.8 * c.env);
      sum += out * c.env * 0.1;
      c.env *= c.keyOn ? 0.9994 : 0.992;
    }
    for (let i = 0; i < 6; i++) {
      if (this.rhythmEnv[i] <= 0.002) continue;
      this.rhythmPhase[i] = (this.rhythmPhase[i] + this.rhythmFreq[i] / sampleRate) % 1;
      const noise = i >= 1 ? (Math.random() * 2 - 1) * 0.5 : 0;
      sum += (Math.sin(this.rhythmPhase[i] * TWO_PI) * 0.6 + noise) * this.rhythmEnv[i] * 0.12;
      this.rhythmEnv[i] *= i === 0 ? 0.996 : 0.992;
    }
    return sum;
  }
}

export class NsfExpansionChips {
  public mask = 0;
  public lastOutputs = new Float32Array(7); // [VRC6, VRC7, FDS, MMC5, N163, S5B, EPSM]
  private chipMute = [false, false, false, false, false, false, false];
  private chipVol = [1, 1, 1, 1, 1, 1, 1];
  private vrc6 = new Vrc6Chip();
  private vrc7 = new Vrc7Chip();
  private fds = new FdsChip();
  private mmc5 = new Mmc5Chip();
  private n163 = new N163Chip();
  private s5b = new Sunsoft5BChip();
  private epsm = new EpsmChip();

  public setChipMute(chipIdx: number, mute: boolean) {
    if (chipIdx >= 0 && chipIdx < 7) this.chipMute[chipIdx] = mute;
  }

  public setChipVolume(chipIdx: number, vol0to1: number) {
    if (chipIdx >= 0 && chipIdx < 7) this.chipVol[chipIdx] = Math.max(0, Math.min(1, vol0to1));
  }

  public reset(expansionByte: number) {
    this.mask = expansionByte & 0xff;
    this.lastOutputs.fill(0);
    this.vrc6 = new Vrc6Chip();
    this.vrc7 = new Vrc7Chip();
    this.fds = new FdsChip();
    this.mmc5 = new Mmc5Chip();
    this.n163 = new N163Chip();
    this.s5b = new Sunsoft5BChip();
    this.epsm = new EpsmChip();
  }

  public handleWrite(addr: number, val: number): boolean {
    if ((this.mask & NSF_EXPANSION_MASK.VRC6) !== 0 && addr >= 0x9000 && addr <= 0xb003) {
      this.vrc6.write(addr, val);
      return true;
    }
    if ((this.mask & NSF_EXPANSION_MASK.VRC7) !== 0 && (addr === 0x9010 || addr === 0x9030)) {
      this.vrc7.write(addr, val);
      return true;
    }
    if ((this.mask & NSF_EXPANSION_MASK.FDS) !== 0 && addr >= 0x4040 && addr <= 0x408a) {
      this.fds.write(addr, val);
      return true;
    }
    if ((this.mask & NSF_EXPANSION_MASK.MMC5) !== 0 && ((addr >= 0x5000 && addr <= 0x5015) || (addr >= 0x5c00 && addr <= 0x5ff7))) {
      this.mmc5.write(addr, val);
      return true;
    }
    if ((this.mask & NSF_EXPANSION_MASK.N163) !== 0 && (addr === 0xf800 || addr === 0x4800)) {
      this.n163.write(addr, val);
      return true;
    }
    if ((this.mask & NSF_EXPANSION_MASK.S5B) !== 0 && (addr === 0xc000 || addr === 0xe000)) {
      this.s5b.write(addr, val);
      return true;
    }
    if (addr >= 0x401c && addr <= 0x401f) {
      this.epsm.write(addr, val);
      return true;
    }
    return false;
  }

  public handleRead(addr: number): number | null {
    if ((this.mask & NSF_EXPANSION_MASK.FDS) !== 0 && ((addr >= 0x4040 && addr <= 0x407f) || addr === 0x4090 || addr === 0x4092)) {
      return this.fds.read(addr);
    }
    if ((this.mask & NSF_EXPANSION_MASK.MMC5) !== 0 && (addr === 0x5015 || (addr >= 0x5c00 && addr <= 0x5ff7))) {
      return this.mmc5.read(addr);
    }
    if ((this.mask & NSF_EXPANSION_MASK.N163) !== 0 && addr === 0x4800) {
      return this.n163.read(addr);
    }
    return null;
  }

  public mixSample(cycles: number, cpuHz: number, sampleRate: number): number {
    this.lastOutputs.fill(0);
    let out = 0;
    if (this.mask & NSF_EXPANSION_MASK.VRC6) {
      const v = this.chipMute[0] ? 0 : this.vrc6.stepAndOutput(cycles) * this.chipVol[0];
      this.lastOutputs[0] = v;
      out += v;
    }
    if (this.mask & NSF_EXPANSION_MASK.VRC7) {
      const v = this.chipMute[1] ? 0 : this.vrc7.sample(sampleRate) * this.chipVol[1];
      this.lastOutputs[1] = v;
      out += v;
    }
    if (this.mask & NSF_EXPANSION_MASK.FDS) {
      const v = this.chipMute[2] ? 0 : this.fds.stepAndOutput(cycles, cpuHz) * this.chipVol[2];
      this.lastOutputs[2] = v;
      out += v;
    }
    if (this.mask & NSF_EXPANSION_MASK.MMC5) {
      const v = this.chipMute[3] ? 0 : this.mmc5.stepAndOutput(cycles) * this.chipVol[3];
      this.lastOutputs[3] = v;
      out += v;
    }
    if (this.mask & NSF_EXPANSION_MASK.N163) {
      const v = this.chipMute[4] ? 0 : this.n163.stepAndOutput(cycles) * this.chipVol[4];
      this.lastOutputs[4] = v;
      out += v;
    }
    if (this.mask & NSF_EXPANSION_MASK.S5B) {
      const v = this.chipMute[5] ? 0 : this.s5b.stepAndOutput(cycles) * this.chipVol[5];
      this.lastOutputs[5] = v;
      out += v;
    }
    if ((this.mask & NSF_EXPANSION_MASK.EPSM) || this.epsm.detected) {
      const v = this.chipMute[6] ? 0 : this.epsm.stepAndOutput(cycles, sampleRate) * this.chipVol[6];
      this.lastOutputs[6] = v;
      out += v;
    }
    return out;
  }
}
