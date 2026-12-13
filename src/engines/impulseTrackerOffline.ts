/**
 * impulseTrackerOffline.ts
 * Standalone offline PCM renderer & 16-channel per-track oscilloscope extractor
 * for Impulse Tracker (.it) modules. Mirrors the DSP core of `/public/impulsetracker/it-worklet.js`
 * synchronously in chunked async loops so audio & video export work without live playback.
 */

import {
  buildSerializableItPayload,
  ParsedItModule,
  parseImpulseTrackerModule,
} from './impulseTrackerParser';

export interface ItOfflineChannelMeta {
  id: number;
  chip?: string;
  soundFontPreset?: string;
  enabled?: boolean;
  mute?: boolean;
  solo?: boolean;
  volume?: number;
  pan?: number;
}

export interface ItOfflineRenderResult {
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
  durationSeconds: number;
  channelSignals: Float32Array[];
  channelSignalSampleRate: number;
  channelLabels: string[];
}

export interface ItOfflineRenderOptions {
  buffer?: ArrayBuffer | null;
  parsedMod?: ParsedItModule | null;
  sampleRate?: number;
  targetDurationSeconds?: number;
  tempoScale?: number;
  channels?: ItOfflineChannelMeta[];
  scopeStride?: number;
  interpolationMode?: 'none' | 'linear' | 'cubic' | 'poly4' | 'sinc';
  masterGain?: number;
  onProgress?: (pct: number, stage: string) => void;
  signal?: AbortSignal;
}

const IT_SINE_TABLE = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  IT_SINE_TABLE[i] = Math.sin((i * Math.PI * 2) / 256);
}

interface OfflineChState {
  activeVoiceId: number;
  lastNote: number;
  lastInst: number;
  lastSample: number;
  vol: number;
  chVol: number;
  pan: number;
  surround: boolean;
  muted: boolean;
  solo: boolean;
  uiEnabled: boolean;
  uiVolScale: number;
  uiPanOverride: number | null;
  memD: number;
  memE: number;
  memF: number;
  memG: number;
  memH: number;
  memI: number;
  memJ: number;
  memK: number;
  memL: number;
  memN: number;
  memO: number;
  memP: number;
  memQ: number;
  memR: number;
  memS: number;
  memU: number;
  memW: number;
  highOffset: number;
  vibPos: number;
  vibType: number;
  tremPos: number;
  tremType: number;
  cutoff: number;
  resonance: number;
}

interface OfflineVoice {
  id: number;
  ch: number;
  active: boolean;
  noteOff: boolean;
  fadeOut: boolean;
  midiNote: number;
  instIdx: number;
  sampleIdx: number;
  baseFreq: number;
  currentFreq: number;
  targetFreq: number;
  pos: number;
  dir: number;
  vol: number;
  tempVol: number;
  pan: number;
  fadeVol: number;
  autoVibPhase: number;
  volEnvPos: number;
  panEnvPos: number;
  pitchEnvPos: number;
  volEnvVal: number;
  panEnvVal: number;
  pitchEnvVal: number;
  volEnvEnabled: boolean;
  cutoff: number;
  resonance: number;
  flp1: number;
  flp2: number;
  flpR1: number;
  flpR2: number;
  ins: any;
  smp: any;
  nna: number;
  vibOffsetSemis?: number;
  arpSemis?: number;
}

function yieldToMain(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function softLimitBuffer(buf: Float32Array) {
  for (let i = 0; i < buf.length; i++) {
    const v = buf[i];
    if (v > 0.95 || v < -0.95) {
      buf[i] = Math.tanh(v);
    }
  }
}

class OfflineItMixer {
  private sampleRate: number;
  private mod: any = null;
  private isPlaying = true;
  private stopSequencerOnEnd = false;
  private sequencerEnded = false;
  private visitedOrdRows = new Set<number>();
  private tempoScale: number;
  private masterGain: number;
  private interpolationMode: 'none' | 'linear' | 'cubic' | 'poly4' | 'sinc';

  private speed = 6;
  private tempo = 125;
  private globalVol = 128;
  private ordIdx = 0;
  private rowIdx = 0;
  private tickIdx = 0;
  private patLoopStart = 0;
  private patLoopCount = 0;
  private patDelayRows = 0;
  private samplesUntilTick = 0;
  private elapsedSeconds = 0;
  private _pendingJumpOrd = -1;
  private _pendingJumpRow = -1;
  private nextVoiceId = 1;
  private voices: OfflineVoice[] = [];
  private chState: OfflineChState[];
  public scopeAccum = new Float32Array(16);

  constructor(
    sampleRate: number,
    tempoScale: number,
    interpolationMode: 'none' | 'linear' | 'cubic' | 'poly4' | 'sinc',
    masterGain: number,
    stopSequencerOnEnd: boolean
  ) {
    this.sampleRate = sampleRate;
    this.tempoScale = Math.max(0.25, Math.min(4.0, tempoScale || 1.0));
    this.interpolationMode = interpolationMode;
    this.masterGain = masterGain;
    this.stopSequencerOnEnd = stopSequencerOnEnd;

    this.chState = Array.from({ length: 64 }, () => ({
      activeVoiceId: 0,
      lastNote: 60,
      lastInst: 0,
      lastSample: 0,
      vol: 64,
      chVol: 64,
      pan: 32,
      surround: false,
      muted: false,
      solo: false,
      uiEnabled: true,
      uiVolScale: 1.0,
      uiPanOverride: null,
      memD: 0,
      memE: 0,
      memF: 0,
      memG: 0,
      memH: 0,
      memI: 0,
      memJ: 0,
      memK: 0,
      memL: 0,
      memN: 0,
      memO: 0,
      memP: 0,
      memQ: 0,
      memR: 0,
      memS: 0,
      memU: 0,
      memW: 0,
      highOffset: 0,
      vibPos: 0,
      vibType: 0,
      tremPos: 0,
      tremType: 0,
      cutoff: 127,
      resonance: 0,
    }));
  }

  public loadPayload(payload: ReturnType<typeof buildSerializableItPayload>) {
    const patterns = (payload.patterns || []).map((p) => {
      const rows = p.rows || 64;
      const cells: Array<Array<any>> = Array.from({ length: rows }, () => new Array(64).fill(null));
      for (const ev of p.events || []) {
        const [r, ch, note, inst, volPan, cmd, param] = ev;
        if (r >= 0 && r < rows && ch >= 0 && ch < 64) {
          cells[r][ch] = { note, inst, volPan, cmd, param };
        }
      }
      return { index: p.index, rows, cells };
    });

    this.mod = {
      title: payload.title || 'Impulse Tracker',
      flags: payload.flags || 0,
      globalVol: payload.globalVol ?? 128,
      mixVol: payload.mixVol ?? 64,
      initialSpeed: Math.max(1, payload.initialSpeed || 6),
      initialTempo: Math.max(32, payload.initialTempo || 125),
      panSep: payload.panSep ?? 128,
      channelPan: payload.channelPan || [],
      channelVol: payload.channelVol || [],
      orders: payload.orders || [],
      instruments: payload.instruments || [],
      samples: payload.samples || [],
      patterns,
    };

    this.voices = [];
    this.speed = this.mod.initialSpeed;
    this.tempo = this.mod.initialTempo;
    this.globalVol = this.mod.globalVol;
    this.ordIdx = 0;
    this.rowIdx = 0;
    this.tickIdx = 0;
    this.patLoopStart = 0;
    this.patLoopCount = 0;
    this.patDelayRows = 0;
    this.samplesUntilTick = 0;
    this.elapsedSeconds = 0;
    this.sequencerEnded = false;
    this.visitedOrdRows.clear();

    for (let i = 0; i < 64; i++) {
      const ch = this.chState[i];
      const rawPan = this.mod.channelPan[i] ?? 32;
      ch.activeVoiceId = 0;
      ch.lastNote = 60;
      ch.lastInst = 0;
      ch.lastSample = 0;
      ch.vol = 64;
      ch.chVol = this.mod.channelVol[i] ?? 64;
      ch.surround = (rawPan & 0x7f) === 100;
      ch.pan = ch.surround ? 32 : Math.max(0, Math.min(64, rawPan & 0x7f));
      ch.muted = (rawPan & 0x80) !== 0;
      ch.cutoff = 127;
      ch.resonance = 0;
      ch.vibPos = 0;
      ch.tremPos = 0;
      ch.highOffset = 0;
    }
  }

  public applyUiChannels(channels: ItOfflineChannelMeta[]) {
    if (!channels || channels.length === 0) return;
    const anySolo = channels.some((c) => c.enabled !== false && Boolean(c.solo));
    for (let i = 0; i < channels.length && i < 64; i++) {
      const ui = channels[i];
      const ch = this.chState[i];
      ch.uiEnabled = ui.enabled !== false;
      ch.muted = Boolean(ui.mute) || (anySolo && !ui.solo);
      ch.solo = Boolean(ui.solo);
      ch.uiVolScale = Math.max(0, Math.min(2, (ui.volume ?? 100) / 100));
      if (typeof ui.pan === 'number' && Number.isFinite(ui.pan)) {
        ch.uiPanOverride = Math.max(0, Math.min(64, ((ui.pan + 100) * 0.32)));
      }
    }
  }

  private createVoice(chIdx: number, note: number, instIdx: number, sampleIdx: number, freqHz: number, vol64: number, pan64: number): OfflineVoice {
    const id = this.nextVoiceId++;
    const ins = this.mod && (this.mod.flags & 0x04) !== 0 ? this.mod.instruments[instIdx - 1] : null;
    const smp = this.mod?.samples[sampleIdx - 1] || null;
    const ch = this.chState[chIdx];

    let cutoff = ch.cutoff;
    let resonance = ch.resonance;
    if (ins) {
      if ((ins.ifc & 0x80) !== 0) cutoff = ins.ifc & 0x7f;
      if ((ins.ifr & 0x80) !== 0) resonance = ins.ifr & 0x7f;
    }

    return {
      id,
      ch: chIdx,
      active: true,
      noteOff: false,
      fadeOut: false,
      midiNote: note,
      instIdx,
      sampleIdx,
      baseFreq: freqHz,
      currentFreq: freqHz,
      targetFreq: freqHz,
      pos: 0,
      dir: 1,
      vol: vol64,
      tempVol: vol64,
      pan: pan64,
      fadeVol: 1024,
      autoVibPhase: 0,
      volEnvPos: 0,
      panEnvPos: 0,
      pitchEnvPos: 0,
      volEnvVal: 64,
      panEnvVal: 0,
      pitchEnvVal: 0,
      volEnvEnabled: Boolean(ins?.volEnv?.enabled && ins.volEnv.nodes.length > 0),
      cutoff,
      resonance,
      flp1: 0,
      flp2: 0,
      flpR1: 0,
      flpR2: 0,
      ins,
      smp,
      nna: ins ? ins.nna : 0,
    };
  }

  private killOrReleaseChannelVoices(chIdx: number, nnaAction: number) {
    for (const v of this.voices) {
      if (v.ch !== chIdx || !v.active) continue;
      if (nnaAction === 0) v.active = false;
      else if (nnaAction === 2) v.noteOff = true;
      else if (nnaAction === 3) v.fadeOut = true;
    }
  }

  private slidePitchLinear(freqHz: number, itUnits: number): number {
    return freqHz * Math.pow(2, itUnits / 768);
  }

  private evalEnvelope(env: any, tickPos: number, noteOff: boolean, defaultVal: number) {
    if (!env || !env.enabled || !env.nodes || env.nodes.length === 0) {
      return { val: defaultVal, nextPos: tickPos, finished: false };
    }
    const nodes = env.nodes;
    let pos = tickPos;
    let finished = false;

    if (env.sustainLoop && !noteOff && env.susLoopEnd < nodes.length) {
      const endTick = nodes[env.susLoopEnd].tick;
      const startTick = nodes[Math.min(env.susLoopStart, env.susLoopEnd)].tick;
      if (pos >= endTick) pos = startTick;
    } else if (env.loop && env.loopEnd < nodes.length) {
      const endTick = nodes[env.loopEnd].tick;
      const startTick = nodes[Math.min(env.loopStart, env.loopEnd)].tick;
      if (pos >= endTick) pos = startTick;
    }

    const lastTick = nodes[nodes.length - 1].tick;
    let val = nodes[nodes.length - 1].val;
    if (pos >= lastTick) {
      finished = true;
    } else {
      for (let i = 0; i < nodes.length - 1; i++) {
        const a = nodes[i];
        const b = nodes[i + 1];
        if (pos >= a.tick && pos <= b.tick) {
          const span = Math.max(1, b.tick - a.tick);
          const frac = (pos - a.tick) / span;
          val = a.val + (b.val - a.val) * frac;
          break;
        }
      }
    }

    return { val, nextPos: pos + 1, finished };
  }

  private processTick() {
    if (!this.mod || !this.isPlaying) return;

    if (!this.sequencerEnded) {
      if (this.tickIdx === 0) {
        if (this.patDelayRows > 0) {
          this.patDelayRows--;
        } else {
          this.processRow();
        }
      } else {
        this.processSubTickEffects();
      }
    }

    for (let i = 0; i < this.voices.length; i++) {
      const v = this.voices[i];
      if (!v.active) continue;

      if (v.ins) {
        if (v.ins.volEnv?.enabled) {
          const ev = this.evalEnvelope(v.ins.volEnv, v.volEnvPos, v.noteOff, 64);
          v.volEnvVal = Math.max(0, Math.min(64, ev.val));
          v.volEnvPos = ev.nextPos;
          if (ev.finished && (v.noteOff || !v.ins.volEnv.loop)) {
            if (v.ins.volEnv.nodes[v.ins.volEnv.nodes.length - 1]?.val === 0) {
              v.active = false;
            } else if (v.noteOff) {
              v.fadeOut = true;
            }
          }
        } else if (v.noteOff) {
          v.fadeOut = true;
        }

        if (v.ins.panEnv?.enabled) {
          const pe = this.evalEnvelope(v.ins.panEnv, v.panEnvPos, v.noteOff, 0);
          v.panEnvVal = pe.val;
          v.panEnvPos = pe.nextPos;
        }

        if (v.ins.pitchEnv?.enabled) {
          const fe = this.evalEnvelope(v.ins.pitchEnv, v.pitchEnvPos, v.noteOff, 0);
          v.pitchEnvVal = fe.val;
          v.pitchEnvPos = fe.nextPos;
        }
      }

      if (v.fadeOut) {
        const step = v.ins?.fadeout > 0 ? v.ins.fadeout : 128;
        v.fadeVol = Math.max(0, v.fadeVol - step);
        if (v.fadeVol <= 0) v.active = false;
      }

      if (v.smp && v.smp.vibratoDepth > 0 && v.smp.vibratoRate > 0) {
        v.autoVibPhase = (v.autoVibPhase + v.smp.vibratoSpeed) & 255;
      }
    }

    if (this.voices.length > 64) {
      this.voices = this.voices.filter((v) => v.active);
    }

    if (!this.sequencerEnded) {
      this.tickIdx++;
      if (this.tickIdx >= this.speed) {
        this.tickIdx = 0;
        if (this.patDelayRows === 0) {
          this.advanceRow();
        }
      }
    }

    this.samplesUntilTick = Math.max(1, (this.sampleRate * 2.5) / Math.max(32, this.tempo * this.tempoScale));
  }

  private processRow() {
    if (!this.mod || this.ordIdx >= this.mod.orders.length) return;
    while (this.ordIdx < this.mod.orders.length && this.mod.orders[this.ordIdx] === 254) {
      this.ordIdx++;
    }
    const patIdx = this.mod.orders[this.ordIdx];
    if (patIdx === undefined || patIdx === 255) {
      if (this.stopSequencerOnEnd) {
        this.sequencerEnded = true;
        for (const v of this.voices) {
          if (v.active) v.fadeOut = true;
        }
      } else {
        this.ordIdx = 0;
        this.rowIdx = 0;
      }
      return;
    }

    if (this.stopSequencerOnEnd && this.patLoopCount === 0) {
      const visitKey = (this.ordIdx << 12) | this.rowIdx;
      if (this.visitedOrdRows.has(visitKey)) {
        this.sequencerEnded = true;
        for (const v of this.voices) {
          if (v.active) v.fadeOut = true;
        }
        return;
      }
      this.visitedOrdRows.add(visitKey);
    }

    const pat = this.mod.patterns[patIdx];
    if (!pat) return;

    const rowCells = pat.cells[this.rowIdx];
    if (!rowCells) return;

    this._pendingJumpOrd = -1;
    this._pendingJumpRow = -1;
    const useInst = (this.mod.flags & 0x04) !== 0;

    for (let chIdx = 0; chIdx < 64; chIdx++) {
      const cell = rowCells[chIdx];
      if (!cell) continue;

      const ch = this.chState[chIdx];
      const cmd = cell.cmd;
      const param = cell.param;

      if (cmd === 4 && param > 0) ch.memD = param;
      else if (cmd === 5 && param > 0) ch.memE = param;
      else if (cmd === 6 && param > 0) ch.memF = param;
      else if (cmd === 7 && param > 0) ch.memG = param;
      else if (cmd === 8 && param > 0) ch.memH = param;
      else if (cmd === 9 && param > 0) ch.memI = param;
      else if (cmd === 10 && param > 0) ch.memJ = param;
      else if (cmd === 11 && param > 0) ch.memK = param;
      else if (cmd === 12 && param > 0) ch.memL = param;
      else if (cmd === 14 && param > 0) ch.memN = param;
      else if (cmd === 15 && param > 0) ch.memO = param;
      else if (cmd === 16 && param > 0) ch.memP = param;
      else if (cmd === 17 && param > 0) ch.memQ = param;
      else if (cmd === 18 && param > 0) ch.memR = param;
      else if (cmd === 19 && param > 0) ch.memS = param;
      else if (cmd === 21 && param > 0) ch.memU = param;
      else if (cmd === 23 && param > 0) ch.memW = param;

      if (cmd === 1 && param > 0) this.speed = param;
      else if (cmd === 2) {
        this._pendingJumpOrd = param;
        if (this._pendingJumpRow < 0) this._pendingJumpRow = 0;
      } else if (cmd === 3) {
        this._pendingJumpRow = ((param >> 4) * 10) + (param & 0x0f);
        if (this._pendingJumpOrd < 0) this._pendingJumpOrd = this.ordIdx + 1;
      } else if (cmd === 19) {
        const hi = param & 0xf0;
        const lo = param & 0x0f;
        if (hi === 0x30) ch.vibType = lo & 3;
        else if (hi === 0x40) ch.tremType = lo & 3;
        else if (hi === 0x80) ch.pan = Math.round((lo / 15) * 64);
        else if (hi === 0x90 && lo === 1) ch.surround = true;
        else if (hi === 0x90 && lo === 0) ch.surround = false;
        else if (hi === 0xa0) ch.highOffset = lo;
        else if (hi === 0xb0) {
          if (lo === 0) this.patLoopStart = this.rowIdx;
          else {
            if (this.patLoopCount === 0) {
              this.patLoopCount = lo;
              this._pendingJumpOrd = this.ordIdx;
              this._pendingJumpRow = this.patLoopStart;
            } else {
              this.patLoopCount--;
              if (this.patLoopCount > 0) {
                this._pendingJumpOrd = this.ordIdx;
                this._pendingJumpRow = this.patLoopStart;
              }
            }
          }
        } else if (hi === 0xe0) {
          this.patDelayRows = Math.max(this.patDelayRows, lo);
        }
      } else if (cmd === 20) {
        if (param >= 0x20) this.tempo = param;
      } else if (cmd === 22) {
        this.globalVol = Math.min(128, param);
      } else if (cmd === 13) {
        ch.chVol = Math.min(64, param);
      } else if (cmd === 24) {
        ch.pan = param <= 128 ? Math.round((param / 128) * 64) : 32;
        if (param === 164) ch.surround = true;
      } else if (cmd === 26) {
        if (param < 0x80) ch.cutoff = param;
        else if (param < 0x90) ch.resonance = (param - 0x80) * 8;
      }

      const activeVoice = this.voices.find((v) => v.id === ch.activeVoiceId && v.active) || null;
      const isTonePorta = cmd === 7 || cmd === 12;

      if (cell.inst > 0) {
        ch.lastInst = cell.inst;
      }

      if (cell.note === 254) {
        if (activeVoice) activeVoice.active = false;
        ch.activeVoiceId = 0;
      } else if (cell.note === 255 || cell.note === 253) {
        if (activeVoice) {
          activeVoice.noteOff = true;
          if (cell.note === 253 || !activeVoice.volEnvEnabled) activeVoice.fadeOut = true;
        }
      } else if (cell.note >= 0 && cell.note < 120) {
        ch.lastNote = cell.note;
        const targetInst = ch.lastInst || 1;
        let smpIdx = targetInst;
        let mappedNote = cell.note;
        const ins = useInst ? this.mod.instruments[targetInst - 1] : null;
        if (ins) {
          const mapEntry = ins.noteSampleTable[cell.note];
          if (mapEntry) {
            smpIdx = mapEntry.sample;
            mappedNote = mapEntry.note;
          }
        }

        const smp = this.mod.samples[smpIdx - 1];
        if (smp && smp.length > 0) {
          const targetFreq = (smp.c5Speed || 8363) * Math.pow(2, (mappedNote - 60) / 12);

          if (isTonePorta && activeVoice) {
            activeVoice.targetFreq = targetFreq;
          } else {
            const prevNna = activeVoice ? activeVoice.nna : 0;
            this.killOrReleaseChannelVoices(chIdx, prevNna);

            if (ins && ins.dct > 0) {
              for (const ov of this.voices) {
                if (!ov.active || ov.ch !== chIdx) continue;
                const match =
                  (ins.dct === 1 && ov.midiNote === mappedNote) ||
                  (ins.dct === 2 && ov.sampleIdx === smpIdx) ||
                  (ins.dct === 3 && ov.instIdx === targetInst);
                if (match) {
                  if (ins.dca === 0) ov.active = false;
                  else if (ins.dca === 1) ov.noteOff = true;
                  else ov.fadeOut = true;
                }
              }
            }

            let initPan = ch.pan;
            if ((smp.defaultPan & 0x80) !== 0) initPan = smp.defaultPan & 0x7f;
            else if (ins && (ins.defaultPan & 0x80) === 0) initPan = ins.defaultPan & 0x7f;

            if (ins && ins.pps !== 0) {
              initPan = Math.max(0, Math.min(64, initPan + ((cell.note - ins.ppc) * ins.pps) / 8));
            }

            ch.vol = smp.defaultVol;
            const v = this.createVoice(chIdx, mappedNote, targetInst, smpIdx, targetFreq, ch.vol, initPan);
            if (cmd === 15) {
              v.pos = Math.min(Math.max(0, smp.length - 1), (ch.highOffset << 16) + (ch.memO << 8));
            }
            ch.activeVoiceId = v.id;
            ch.lastSample = smpIdx;
            this.voices.push(v);
          }
        }
      }

      const vNow = this.voices.find((v) => v.id === ch.activeVoiceId && v.active) || null;
      if (vNow) {
        if (cell.volPan >= 0 && cell.volPan <= 64) {
          ch.vol = cell.volPan;
          vNow.vol = cell.volPan;
        } else if (cell.volPan >= 128 && cell.volPan <= 192) {
          ch.pan = cell.volPan - 128;
          vNow.pan = ch.pan;
        } else if (cell.volPan >= 193 && cell.volPan <= 202) {
          vNow.targetFreq = vNow.currentFreq;
        }
        vNow.tempVol = vNow.vol;

        if (cmd === 4) {
          const hi = ch.memD >> 4;
          const lo = ch.memD & 0x0f;
          if (hi === 0x0f && lo > 0) vNow.vol = Math.max(0, vNow.vol - lo);
          else if (lo === 0x0f && hi > 0) vNow.vol = Math.min(64, vNow.vol + hi);
          vNow.tempVol = vNow.vol;
        } else if (cmd === 5) {
          if ((ch.memE & 0xf0) === 0xf0) vNow.currentFreq = this.slidePitchLinear(vNow.currentFreq, -(ch.memE & 0x0f) * 4);
          else if ((ch.memE & 0xf0) === 0xe0) vNow.currentFreq = this.slidePitchLinear(vNow.currentFreq, -(ch.memE & 0x0f));
        } else if (cmd === 6) {
          if ((ch.memF & 0xf0) === 0xf0) vNow.currentFreq = this.slidePitchLinear(vNow.currentFreq, (ch.memF & 0x0f) * 4);
          else if ((ch.memF & 0xf0) === 0xe0) vNow.currentFreq = this.slidePitchLinear(vNow.currentFreq, ch.memF & 0x0f);
        }
      }
    }
  }

  private processSubTickEffects() {
    if (!this.mod || this.ordIdx >= this.mod.orders.length) return;
    const patIdx = this.mod.orders[this.ordIdx];
    const pat = this.mod.patterns[patIdx];
    if (!pat) return;
    const rowCells = pat.cells[this.rowIdx];
    if (!rowCells) return;

    for (let chIdx = 0; chIdx < 64; chIdx++) {
      const cell = rowCells[chIdx];
      if (!cell || cell.cmd <= 0) continue;
      const ch = this.chState[chIdx];
      const v = this.voices.find((x) => x.id === ch.activeVoiceId && x.active) || null;
      if (!v) continue;

      const cmd = cell.cmd;

      if (cmd === 4 || cmd === 11 || cmd === 12) {
        const d = ch.memD;
        const hi = d >> 4;
        const lo = d & 0x0f;
        if (lo === 0) v.vol = Math.min(64, v.vol + hi);
        else if (hi === 0) v.vol = Math.max(0, v.vol - lo);
        v.tempVol = v.vol;
      }

      if (cmd === 5 && ch.memE < 0xe0) {
        v.currentFreq = Math.max(20, this.slidePitchLinear(v.currentFreq, -ch.memE * 4));
      }
      if (cmd === 6 && ch.memF < 0xe0) {
        v.currentFreq = Math.min(180000, this.slidePitchLinear(v.currentFreq, ch.memF * 4));
      }

      if ((cmd === 7 || cmd === 12) && ch.memG > 0) {
        const mult = Math.pow(2, (ch.memG * 4) / 768);
        if (v.currentFreq < v.targetFreq) {
          v.currentFreq = Math.min(v.targetFreq, v.currentFreq * mult);
        } else if (v.currentFreq > v.targetFreq) {
          v.currentFreq = Math.max(v.targetFreq, v.currentFreq / mult);
        }
      }

      if (cmd === 8 || cmd === 11 || cmd === 21) {
        const param = cmd === 21 ? ch.memU : ch.memH;
        const spd = (param >> 4) & 0x0f;
        const dep = (param & 0x0f) * (cmd === 21 ? 1 : 4);
        ch.vibPos = (ch.vibPos + spd * 4) & 255;
        const wave = IT_SINE_TABLE[ch.vibPos];
        v.baseFreq = v.currentFreq;
        v.vibOffsetSemis = (wave * dep) / 64;
      } else {
        v.vibOffsetSemis = 0;
      }

      if (cmd === 10 && ch.memJ > 0) {
        const phase = this.tickIdx % 3;
        if (phase === 1) v.arpSemis = (ch.memJ >> 4) & 0x0f;
        else if (phase === 2) v.arpSemis = ch.memJ & 0x0f;
        else v.arpSemis = 0;
      } else {
        v.arpSemis = 0;
      }

      if (cmd === 17 && (ch.memQ & 0x0f) > 0) {
        if (this.tickIdx % (ch.memQ & 0x0f) === 0) {
          v.pos = 0;
        }
      }

      if (cmd === 14) {
        const hi = ch.memN >> 4;
        const lo = ch.memN & 0x0f;
        if (lo === 0) ch.chVol = Math.min(64, ch.chVol + hi);
        else if (hi === 0) ch.chVol = Math.max(0, ch.chVol - lo);
      }

      if (cmd === 18) {
        const spd = (ch.memR >> 4) & 0x0f;
        const dep = ch.memR & 0x0f;
        ch.tremPos = (ch.tremPos + spd * 4) & 255;
        const delta = Math.round(IT_SINE_TABLE[ch.tremPos] * dep * 2);
        v.tempVol = Math.max(0, Math.min(64, v.vol + delta));
      }

      if (cmd === 20 && cell.param < 0x20 && cell.param > 0) {
        if (cell.param < 0x10) this.tempo = Math.max(32, this.tempo - cell.param);
        else this.tempo = Math.min(255, this.tempo + (cell.param & 0x0f));
      }

      if (cmd === 19 && (ch.memS & 0xf0) === 0xc0) {
        if (this.tickIdx === (ch.memS & 0x0f)) {
          v.active = false;
        }
      }
    }
  }

  private advanceRow() {
    if (!this.mod) return;
    if (this._pendingJumpOrd >= 0) {
      this.ordIdx = this._pendingJumpOrd;
      this.rowIdx = Math.max(0, this._pendingJumpRow);
      if (this.ordIdx >= this.mod.orders.length || this.mod.orders[this.ordIdx] === 255) {
        if (this.stopSequencerOnEnd) {
          this.sequencerEnded = true;
          for (const v of this.voices) {
            if (v.active) v.fadeOut = true;
          }
        } else {
          this.ordIdx = 0;
          this.rowIdx = 0;
          this.visitedOrdRows.clear();
        }
      }
      return;
    }

    const patIdx = this.mod.orders[this.ordIdx];
    const pat = this.mod.patterns[patIdx];
    this.rowIdx++;
    if (!pat || this.rowIdx >= pat.rows) {
      this.rowIdx = 0;
      this.ordIdx++;
      while (this.ordIdx < this.mod.orders.length && this.mod.orders[this.ordIdx] === 254) {
        this.ordIdx++;
      }
      if (this.ordIdx >= this.mod.orders.length || this.mod.orders[this.ordIdx] === 255) {
        if (this.stopSequencerOnEnd) {
          this.sequencerEnded = true;
          for (const v of this.voices) {
            if (v.active) v.fadeOut = true;
          }
        } else {
          this.ordIdx = 0;
          this.visitedOrdRows.clear();
        }
      }
    }
  }

  private sampleInterpolated(
    buf: Float32Array,
    pos: number,
    len: number,
    loopStart: number,
    loopEnd: number,
    hasLoop: boolean,
    pingPong: boolean
  ): number {
    if (len <= 0) return 0;
    const i0 = Math.floor(pos);
    if (i0 < 0 || i0 >= len) return 0;
    if (this.interpolationMode === 'none') return buf[i0];

    let i1 = i0 + 1;
    if (hasLoop && i1 >= loopEnd) {
      i1 = pingPong ? Math.max(loopStart, loopEnd - 1) : loopStart;
    } else if (i1 >= len) {
      i1 = i0;
    }
    const frac = pos - i0;
    if (this.interpolationMode === 'linear' || len < 4) {
      return buf[i0] + (buf[i1] - buf[i0]) * frac;
    }

    const im1 = i0 > 0 ? i0 - 1 : i0;
    const i2 = i1 + 1 < len ? i1 + 1 : i1;
    const y0 = buf[im1];
    const y1 = buf[i0];
    const y2 = buf[i1];
    const y3 = buf[i2];
    const a = -0.5 * y0 + 1.5 * y1 - 1.5 * y2 + 0.5 * y3;
    const b = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3;
    const c = -0.5 * y0 + 0.5 * y2;
    return ((a * frac + b) * frac + c) * frac + y1;
  }

  public renderSample(): [number, number] {
    const mixVolScale = this.mod ? Math.max(0.15, (this.mod.mixVol || 64) / 64) : 1.0;
    const invSr = 1 / this.sampleRate;

    if (this.isPlaying && this.mod) {
      if (this.samplesUntilTick <= 0) {
        this.processTick();
      }
      this.samplesUntilTick -= 1;
      this.elapsedSeconds += invSr * this.tempoScale;
    }

    let accL = 0;
    let accR = 0;
    this.scopeAccum.fill(0);

    for (let vi = 0; vi < this.voices.length; vi++) {
      const v = this.voices[vi];
      if (!v.active || !v.smp || v.smp.length === 0) continue;

      const ch = this.chState[v.ch];
      if (!ch.uiEnabled || ch.muted) {
        const step = v.currentFreq * invSr * v.dir;
        v.pos += step;
        continue;
      }

      const smp = v.smp;
      const len = smp.length;
      const useSus = smp.hasSusLoop && !v.noteOff;
      const loopOn = useSus ? smp.hasSusLoop : smp.hasLoop;
      const loopStart = useSus ? smp.susLoopBegin : smp.loopBegin;
      const loopEnd = useSus ? smp.susLoopEnd : smp.loopEnd;
      const pingPong = useSus ? smp.pingPongSusLoop : smp.pingPongLoop;

      let sL = this.sampleInterpolated(smp.pcmLeft, v.pos, len, loopStart, loopEnd, loopOn, pingPong);
      let sR = smp.pcmRight
        ? this.sampleInterpolated(smp.pcmRight, v.pos, len, loopStart, loopEnd, loopOn, pingPong)
        : sL;

      let effCutoff = v.cutoff;
      if (v.ins?.pitchEnv?.isFilter && v.pitchEnvVal !== 0) {
        effCutoff = Math.max(0, Math.min(127, effCutoff + v.pitchEnvVal * 2));
      }
      if (effCutoff < 127 || v.resonance > 0) {
        const fc = Math.min(this.sampleRate * 0.42, 110 * Math.pow(2, effCutoff / 18));
        const fCoeff = Math.min(0.95, 2 * Math.sin((Math.PI * fc) / this.sampleRate));
        const qDamp = Math.max(0.08, 1.0 - (v.resonance / 127) * 0.88);
        const hpL = sL - v.flp1 - qDamp * v.flp2;
        v.flp2 += fCoeff * hpL;
        v.flp1 += fCoeff * v.flp2;
        sL = Math.max(-1.5, Math.min(1.5, v.flp1));
        if (smp.pcmRight) {
          const hpR = sR - v.flpR1 - qDamp * v.flpR2;
          v.flpR2 += fCoeff * hpR;
          v.flpR1 += fCoeff * v.flpR2;
          sR = Math.max(-1.5, Math.min(1.5, v.flpR1));
        } else {
          sR = sL;
        }
      }

      const insG = v.ins ? v.ins.globalVol / 128 : 1.0;
      const gain =
        (v.tempVol / 64) *
        (smp.globalVol / 64) *
        (ch.chVol / 64) *
        (this.globalVol / 128) *
        insG *
        (v.volEnvVal / 64) *
        (v.fadeVol / 1024) *
        ch.uiVolScale *
        mixVolScale *
        0.35;

      const panBase = ch.uiPanOverride !== null ? ch.uiPanOverride : v.pan;
      const panFinal = Math.max(0, Math.min(64, panBase + v.panEnvVal * 0.5));
      const panNorm = panFinal / 64;
      const gainL = Math.cos(panNorm * Math.PI * 0.5) * gain;
      const gainR = Math.sin(panNorm * Math.PI * 0.5) * gain * (ch.surround ? -1 : 1);

      const vOutL = sL * gainL;
      const vOutR = sR * gainR;
      accL += vOutL;
      accR += vOutR;

      if (v.ch < 16) {
        this.scopeAccum[v.ch] += (vOutL + vOutR) * 0.5;
      }

      const vibSemis =
        (v.vibOffsetSemis || 0) +
        (smp.vibratoDepth > 0 ? (IT_SINE_TABLE[v.autoVibPhase] * smp.vibratoDepth) / 128 : 0) +
        (!v.ins?.pitchEnv?.isFilter && v.pitchEnvVal ? v.pitchEnvVal * 0.25 : 0);
      const effFreq = v.currentFreq * Math.pow(2, (vibSemis + (v.arpSemis || 0)) / 12);

      v.pos += effFreq * invSr * v.dir;

      if (loopOn && loopEnd > loopStart) {
        if (v.dir > 0 && v.pos >= loopEnd) {
          if (pingPong) {
            v.dir = -1;
            v.pos = Math.max(loopStart, loopEnd - (v.pos - loopEnd) - 0.001);
          } else {
            v.pos = loopStart + ((v.pos - loopStart) % Math.max(1, loopEnd - loopStart));
          }
        } else if (v.dir < 0 && v.pos <= loopStart) {
          v.dir = 1;
          v.pos = loopStart + (loopStart - v.pos);
        }
      } else if (v.pos >= len || v.pos < 0) {
        v.active = false;
      }
    }

    return [Math.tanh(accL * this.masterGain), Math.tanh(accR * this.masterGain)];
  }
}

export async function renderImpulseTrackerOffline(
  options: ItOfflineRenderOptions
): Promise<ItOfflineRenderResult> {
  const sampleRate = Math.max(22050, Math.min(96000, Math.round(options.sampleRate || 44100)));
  const tempoScale = Math.max(0.25, Math.min(4.0, options.tempoScale || 1.0));
  const parsedMod =
    options.parsedMod ||
    (options.buffer ? parseImpulseTrackerModule(options.buffer) : null);
  if (!parsedMod) {
    throw new Error('No Impulse Tracker module buffer available for offline export');
  }

  const fullSongDur = Math.max(0.5, parsedMod.durationSeconds / tempoScale + 0.35);
  const finalDur =
    options.targetDurationSeconds && options.targetDurationSeconds > 0
      ? Math.max(0.5, options.targetDurationSeconds)
      : fullSongDur;

  const totalSamples = Math.max(1, Math.floor(finalDur * sampleRate));
  const scopeStride = options.scopeStride && options.scopeStride > 0 ? Math.floor(options.scopeStride) : 0;
  const scopeRate = scopeStride > 0 ? sampleRate / scopeStride : sampleRate;
  const scopeSamples = scopeStride > 0 ? Math.max(1, Math.ceil(totalSamples / scopeStride)) : 0;

  const outL = new Float32Array(totalSamples);
  const outR = new Float32Array(totalSamples);
  const channelSignals = Array.from({ length: 16 }, () => new Float32Array(scopeSamples));

  const payload = buildSerializableItPayload(parsedMod);
  const mixer = new OfflineItMixer(
    sampleRate,
    tempoScale,
    options.interpolationMode || 'linear',
    options.masterGain ?? 0.95,
    !(options.targetDurationSeconds && options.targetDurationSeconds > 0)
  );
  mixer.loadPayload(payload);
  if (options.channels && options.channels.length > 0) {
    mixer.applyUiChannels(options.channels);
  }

  const chunkSamples = 22050;
  for (let i = 0; i < totalSamples; i++) {
    if (i > 0 && i % chunkSamples === 0) {
      if (options.signal?.aborted) {
        throw new DOMException('Export cancelled', 'AbortError');
      }
      options.onProgress?.(
        Math.min(99, Math.round((i / totalSamples) * 100)),
        'Synthesizing Impulse Tracker (.it) offline'
      );
      await yieldToMain();
    }

    const [l, r] = mixer.renderSample();
    outL[i] = l;
    outR[i] = r;

    if (scopeStride > 0 && i % scopeStride === 0) {
      const si = (i / scopeStride) | 0;
      if (si < scopeSamples) {
        for (let c = 0; c < 16; c++) {
          channelSignals[c][si] = Math.max(-1.0, Math.min(1.0, mixer.scopeAccum[c] * 2.4));
        }
      }
    }
  }

  softLimitBuffer(outL);
  softLimitBuffer(outR);

  const channelLabels = Array.from({ length: 16 }, (_, idx) => {
    const ch = options.channels?.[idx];
    return ch?.soundFontPreset?.replace(/^gm_/, '').toUpperCase() || ch?.chip || `IT CH ${String(idx + 1).padStart(2, '0')}`;
  });

  options.onProgress?.(100, 'Offline Impulse Tracker audio ready');
  return {
    left: outL,
    right: outR,
    sampleRate,
    durationSeconds: finalDur,
    channelSignals,
    channelSignalSampleRate: scopeRate,
    channelLabels,
  };
}
