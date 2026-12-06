/**
 * Aria48 Impulse Tracker (IT) Software Mixer AudioWorkletProcessor
 * Implements Impulse Tracker playback core semantics (https://github.com/herrnst/impulsetracker):
 * - 64 pattern channels + dynamic NNA/DCT/DCA virtual voices (up to 64 active mixing voices)
 * - IT Linear & Amiga slide tables, C5Speed tuning, signed/compressed loop & ping-pong loops
 * - Volume, Panning, and Pitch/Resonant Filter Envelopes (with loop, sustain loop, and carry)
 * - Resonant State-Variable Lowpass Filter (IFC/IFR & Zxx)
 * - Speed (Axx), Tempo (Txx), Order Jump (Bxx), Break (Cxx), Portamentos (E/F/G/L),
 *   Vibrato (H/K/U + auto-vibrato), Tremolo (R), Tremor (I), Arpeggio (J), Offset (O/SAx),
 *   Retrigger (Q), Volume/Channel/Pan/Global slides (D/N/P/W), Extended Sxx commands
 * - Live auditioning & channel mute/solo/volume/panning linked to Aria48 UI controls
 */

const IT_SINE_TABLE = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  IT_SINE_TABLE[i] = Math.sin((i * Math.PI * 2) / 256);
}

class ImpulseTrackerMixerProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.mod = null;
    this.isPlaying = false;
    this.tempoScale = 1.0;
    this.masterGain = 0.95;
    this.interpolationMode = 'linear'; // 'none' | 'linear' | 'cubic' | 'poly4' | 'sinc'

    this.speed = 6;
    this.tempo = 125;
    this.globalVol = 128;
    this.ordIdx = 0;
    this.rowIdx = 0;
    this.tickIdx = 0;
    this.patLoopStart = 0;
    this.patLoopCount = 0;
    this.patDelayRows = 0;
    this.samplesUntilTick = 0;
    this.elapsedSeconds = 0;
    this.totalSeconds = 180;
    this.reportFrames = 0;
    this.scopeWidth = 2048;
    this.scopeWritePos = 0;
    this.scopeBufs = Array.from({ length: 16 }, () => new Float32Array(2048));
    this.scopeAccum = new Float32Array(16);
    this.patternLoopEnabled = false;
    this.patternLoopOrdIdx = 0;
    this.patternLoopRowStart = 0;
    this.patternLoopRowEnd = 64;

    // 64 Pattern channel states
    this.chState = Array.from({ length: 64 }, (_, i) => ({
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
      // Effect memories
      memD: 0,
      memE: 0,
      memF: 0,
      memG: 0,
      memH: 0,
      memI: 0,
      memJ: 0,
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

    this.voices = [];
    this.nextVoiceId = 1;

    this.port.onmessage = (e) => {
      const msg = e.data;
      if (!msg || !msg.type) return;
      switch (msg.type) {
        case 'load':
          this.loadModule(msg.payload);
          break;
        case 'play':
          if (this.mod) this.isPlaying = true;
          this.postState();
          break;
        case 'pause':
          this.isPlaying = false;
          for (let c = 0; c < 16; c++) this.scopeBufs[c].fill(0);
          this.postState();
          break;
        case 'stop':
          this.stopPlayback();
          break;
        case 'seek':
          this.seekToRatio(msg.ratio || 0);
          break;
        case 'setTempoScale':
          this.tempoScale = Math.max(0.25, Math.min(3.0, Number(msg.scale) || 1.0));
          break;
        case 'setMasterGain':
          this.masterGain = Math.max(0, Math.min(2.0, Number(msg.gain) ?? 0.95));
          break;
        case 'setInterpolation':
          this.interpolationMode = msg.mode || 'linear';
          break;
        case 'setChannelStates':
          this.applyUiChannels(msg.channels || []);
          break;
        case 'noteOn':
          this.triggerAuditionNote(msg.channel | 0, msg.midiNote | 0, msg.velocity ?? 100, msg.inst || 0);
          break;
        case 'noteOff':
          this.releaseAuditionNote(msg.channel | 0);
          break;
        case 'sendEffect':
          this.applyLiveEffect(msg.channel | 0, String(msg.fx || ''));
          break;
        case 'setPatternLoop':
          this.patternLoopEnabled = Boolean(msg.enabled);
          if (typeof msg.orderIdx === 'number' && Number.isFinite(msg.orderIdx)) {
            this.patternLoopOrdIdx = Math.max(0, Math.floor(msg.orderIdx));
          }
          this.patternLoopRowStart =
            typeof msg.rowStart === 'number' && Number.isFinite(msg.rowStart)
              ? Math.max(0, Math.floor(msg.rowStart))
              : 0;
          this.patternLoopRowEnd =
            typeof msg.rowEnd === 'number' && Number.isFinite(msg.rowEnd)
              ? Math.max(1, Math.floor(msg.rowEnd))
              : 64;
          break;
      }
    };
  }

  loadModule(payload) {
    if (!payload) return;
    // Reconstruct dense pattern grids from sparse event lists
    const patterns = (payload.patterns || []).map((p) => {
      const rows = p.rows || 64;
      const cells = Array.from({ length: rows }, () => new Array(64).fill(null));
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

    this.totalSeconds = Math.max(2, payload.durationSeconds || 120);
    this.resetSongState();
    this.postState();
  }

  resetSongState() {
    if (!this.mod) return;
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

  stopPlayback() {
    this.isPlaying = false;
    this.voices = [];
    for (let c = 0; c < 16; c++) this.scopeBufs[c].fill(0);
    if (this.mod) {
      this.resetSongState();
    }
    this.postState();
  }

  seekToRatio(ratio) {
    if (!this.mod || !this.mod.orders.length) return;
    const clamped = Math.max(0, Math.min(0.999, ratio));
    const validOrders = [];
    for (let i = 0; i < this.mod.orders.length; i++) {
      if (this.mod.orders[i] === 255) break;
      if (this.mod.orders[i] < this.mod.patterns.length) validOrders.push(i);
    }
    if (!validOrders.length) return;
    const ordSlot = Math.min(validOrders.length - 1, Math.floor(clamped * validOrders.length));
    this.ordIdx = validOrders[ordSlot];
    const pat = this.mod.patterns[this.mod.orders[this.ordIdx]];
    const subFrac = clamped * validOrders.length - ordSlot;
    this.rowIdx = pat ? Math.min(pat.rows - 1, Math.floor(subFrac * pat.rows)) : 0;
    this.tickIdx = 0;
    this.samplesUntilTick = 0;
    this.voices = [];
    this.elapsedSeconds = clamped * this.totalSeconds;
    this.postState();
  }

  applyUiChannels(channels) {
    let anySolo = false;
    for (let i = 0; i < channels.length && i < 64; i++) {
      if (channels[i].solo) {
        anySolo = true;
        break;
      }
    }
    for (let i = 0; i < channels.length && i < 64; i++) {
      const ui = channels[i];
      const ch = this.chState[i];
      ch.uiEnabled = Boolean(ui.enabled);
      ch.muted = Boolean(ui.mute) || (anySolo && !ui.solo);
      ch.solo = Boolean(ui.solo);
      ch.uiVolScale = Math.max(0, Math.min(2, (ui.volume ?? 100) / 100));
      ch.uiPanOverride = Math.max(0, Math.min(64, ((ui.pan ?? 0) + 100) * 0.32));
    }
  }

  triggerAuditionNote(chIdx, midiNote, velocity, instIdx) {
    if (chIdx < 0 || chIdx >= 64) return;
    const ch = this.chState[chIdx];
    const useInst = this.mod && (this.mod.flags & 0x04) !== 0;
    const targetInst = instIdx > 0 ? instIdx : ch.lastInst > 0 ? ch.lastInst : 1;
    let sampleIdx = targetInst;
    let mappedNote = midiNote;

    if (this.mod && useInst && this.mod.instruments[targetInst - 1]) {
      const ins = this.mod.instruments[targetInst - 1];
      const entry = ins.noteSampleTable[Math.max(0, Math.min(119, midiNote))];
      if (entry && entry.sample > 0) {
        sampleIdx = entry.sample;
        mappedNote = entry.note;
      }
    } else if (this.mod && (!this.mod.samples[sampleIdx - 1] || this.mod.samples[sampleIdx - 1].length === 0)) {
      const firstValid = this.mod.samples.findIndex((s) => s && s.length > 0);
      if (firstValid >= 0) sampleIdx = firstValid + 1;
    }

    const smp = this.mod?.samples[sampleIdx - 1];
    if (!smp || smp.length === 0) return;

    this.killOrReleaseChannelVoices(chIdx, 0);
    const freq = (smp.c5Speed || 8363) * Math.pow(2, (mappedNote - 60) / 12);
    const vol = Math.max(8, Math.min(64, Math.round((velocity / 127) * 64)));
    const v = this.createVoice(chIdx, mappedNote, targetInst, sampleIdx, freq, vol, ch.pan);
    ch.activeVoiceId = v.id;
    ch.lastNote = midiNote;
    ch.lastInst = targetInst;
    ch.lastSample = sampleIdx;
    this.voices.push(v);
  }

  releaseAuditionNote(chIdx) {
    if (chIdx < 0 || chIdx >= 64) return;
    for (const v of this.voices) {
      if (v.ch === chIdx && v.active) {
        v.noteOff = true;
        if (!v.volEnvEnabled && v.fadeVol <= 0) {
          v.fadeOut = true;
        }
      }
    }
  }

  applyLiveEffect(chIdx, fx) {
    if (!fx || fx.length < 3 || chIdx < 0 || chIdx >= 64) return;
    const ch = this.chState[chIdx];
    const cmdChar = fx.charCodeAt(0) - 64;
    const param = parseInt(fx.slice(1, 3), 16) || 0;
    if (cmdChar === 26) {
      // Zxx MIDI Macro filter cutoff
      if (param < 0x80) ch.cutoff = param;
      else if (param < 0x90) ch.resonance = (param - 0x80) * 8;
    }
  }

  createVoice(chIdx, note, instIdx, sampleIdx, freqHz, vol64, pan64) {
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

  killOrReleaseChannelVoices(chIdx, nnaAction) {
    for (const v of this.voices) {
      if (v.ch !== chIdx || !v.active) continue;
      if (nnaAction === 0) {
        v.active = false;
      } else if (nnaAction === 2) {
        v.noteOff = true;
      } else if (nnaAction === 3) {
        v.fadeOut = true;
      }
      // nnaAction === 1: Continue untouched
    }
  }

  freqAfterSemitones(freqHz, semitones) {
    return freqHz * Math.pow(2, semitones / 12);
  }

  slidePitchLinear(freqHz, itUnits) {
    // 1 semitone = 64 IT slide units (4 per fine step -> 1/16 semitone per unit in standard mode = 1/768 octave -> ~1/64 semitone)
    return freqHz * Math.pow(2, itUnits / 768);
  }

  evalEnvelope(env, tickPos, noteOff, defaultVal) {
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

  processTick() {
    if (!this.mod || !this.isPlaying) return;

    // Advance order/row when tickIdx === 0
    if (this.tickIdx === 0) {
      if (this.patDelayRows > 0) {
        this.patDelayRows--;
      } else {
        this.processRow();
      }
    } else {
      this.processSubTickEffects();
    }

    // Advance envelopes + fadeout + sample auto-vibrato on all active voices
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

      // Sample auto-vibrato
      if (v.smp && v.smp.vibratoDepth > 0 && v.smp.vibratoRate > 0) {
        v.autoVibPhase = (v.autoVibPhase + v.smp.vibratoSpeed) & 255;
      }
    }

    // Prune dead voices cleanly
    if (this.voices.length > 64) {
      this.voices = this.voices.filter((v) => v.active);
    }

    this.tickIdx++;
    if (this.tickIdx >= this.speed) {
      this.tickIdx = 0;
      if (this.patDelayRows === 0) {
        this.advanceRow();
      }
    }

    this.samplesUntilTick = Math.max(1, (sampleRate * 2.5) / Math.max(32, this.tempo * this.tempoScale));
  }

  processRow() {
    if (!this.mod || this.ordIdx >= this.mod.orders.length) return;
    while (this.ordIdx < this.mod.orders.length && this.mod.orders[this.ordIdx] === 254) {
      this.ordIdx++;
    }
    const patIdx = this.mod.orders[this.ordIdx];
    if (patIdx === undefined || patIdx === 255) {
      this.ordIdx = 0;
      this.rowIdx = 0;
      return;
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

      // Update channel effect memories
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

      // Global commands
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
        // Note Cut ^^^
        if (activeVoice) activeVoice.active = false;
        ch.activeVoiceId = 0;
      } else if (cell.note === 255 || cell.note === 253) {
        // Note Off === or Fade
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
            // Apply NNA + DCT before starting new voice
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
              // Oxx Sample Offset
              v.pos = Math.min(Math.max(0, smp.length - 1), (ch.highOffset << 16) + (ch.memO << 8));
            }
            ch.activeVoiceId = v.id;
            ch.lastSample = smpIdx;
            this.voices.push(v);
          }
        }
      }

      // Volume / Pan column on active channel voice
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

        // Fine effects executed on tick 0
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

  processSubTickEffects() {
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

      // Volume slides (D, K, L)
      if (cmd === 4 || cmd === 11 || cmd === 12) {
        const d = cmd === 4 ? ch.memD : ch.memD;
        const hi = d >> 4;
        const lo = d & 0x0f;
        if (lo === 0) v.vol = Math.min(64, v.vol + hi);
        else if (hi === 0) v.vol = Math.max(0, v.vol - lo);
        v.tempVol = v.vol;
      }

      // Portamento Down (Exx)
      if (cmd === 5 && ch.memE < 0xe0) {
        v.currentFreq = Math.max(20, this.slidePitchLinear(v.currentFreq, -ch.memE * 4));
      }
      // Portamento Up (Fxx)
      if (cmd === 6 && ch.memF < 0xe0) {
        v.currentFreq = Math.min(180000, this.slidePitchLinear(v.currentFreq, ch.memF * 4));
      }

      // Tone Portamento (Gxx, Lxx)
      if ((cmd === 7 || cmd === 12) && ch.memG > 0) {
        const mult = Math.pow(2, (ch.memG * 4) / 768);
        if (v.currentFreq < v.targetFreq) {
          v.currentFreq = Math.min(v.targetFreq, v.currentFreq * mult);
        } else if (v.currentFreq > v.targetFreq) {
          v.currentFreq = Math.max(v.targetFreq, v.currentFreq / mult);
        }
      }

      // Vibrato (Hxy, Kxy, Uxy)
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

      // Arpeggio (Jxy)
      if (cmd === 10 && ch.memJ > 0) {
        const phase = this.tickIdx % 3;
        if (phase === 1) v.arpSemis = (ch.memJ >> 4) & 0x0f;
        else if (phase === 2) v.arpSemis = ch.memJ & 0x0f;
        else v.arpSemis = 0;
      } else {
        v.arpSemis = 0;
      }

      // Retrigger (Qxy)
      if (cmd === 17 && (ch.memQ & 0x0f) > 0) {
        if (this.tickIdx % (ch.memQ & 0x0f) === 0) {
          v.pos = 0;
        }
      }

      // Channel volume slide (Nxy)
      if (cmd === 14) {
        const hi = ch.memN >> 4;
        const lo = ch.memN & 0x0f;
        if (lo === 0) ch.chVol = Math.min(64, ch.chVol + hi);
        else if (hi === 0) ch.chVol = Math.max(0, ch.chVol - lo);
      }

      // Tremolo (Rxy)
      if (cmd === 18) {
        const spd = (ch.memR >> 4) & 0x0f;
        const dep = ch.memR & 0x0f;
        ch.tremPos = (ch.tremPos + spd * 4) & 255;
        const delta = Math.round(IT_SINE_TABLE[ch.tremPos] * dep * 2);
        v.tempVol = Math.max(0, Math.min(64, v.vol + delta));
      }

      // Tempo slide (T0x / T1x)
      if (cmd === 20 && cell.param < 0x20 && cell.param > 0) {
        if (cell.param < 0x10) this.tempo = Math.max(32, this.tempo - cell.param);
        else this.tempo = Math.min(255, this.tempo + (cell.param & 0x0f));
      }

      // SCx Note Cut at tick x
      if (cmd === 19 && (ch.memS & 0xf0) === 0xc0) {
        if (this.tickIdx === (ch.memS & 0x0f)) {
          v.active = false;
        }
      }
    }
  }

  advanceRow() {
    if (!this.mod) return;
    if (this.patternLoopEnabled && this.mod.orders.length > 0) {
      let loopOrd = Math.max(0, Math.min(this.mod.orders.length - 1, this.patternLoopOrdIdx));
      if (this.mod.orders[loopOrd] >= this.mod.patterns.length) {
        const valid = this.mod.orders.findIndex((o) => o < this.mod.patterns.length);
        loopOrd = valid >= 0 ? valid : 0;
      }
      const patIdx = this.mod.orders[loopOrd];
      const pat = this.mod.patterns[patIdx];
      const patRows = pat ? pat.rows : 64;
      const rStart = Math.min(Math.max(0, patRows - 1), Math.max(0, this.patternLoopRowStart));
      const rEnd = Math.min(patRows, Math.max(rStart + 1, this.patternLoopRowEnd));

      if (this._pendingJumpOrd >= 0) {
        if (this._pendingJumpOrd === loopOrd && this._pendingJumpRow >= rStart && this._pendingJumpRow < rEnd) {
          this.ordIdx = loopOrd;
          this.rowIdx = this._pendingJumpRow;
        } else {
          this.ordIdx = loopOrd;
          this.rowIdx = rStart;
        }
        return;
      }

      this.rowIdx++;
      if (this.ordIdx !== loopOrd || !pat || this.rowIdx >= rEnd || this.rowIdx < rStart) {
        this.ordIdx = loopOrd;
        this.rowIdx = rStart;
      }
      return;
    }

    if (this._pendingJumpOrd >= 0) {
      this.ordIdx = this._pendingJumpOrd;
      this.rowIdx = Math.max(0, this._pendingJumpRow);
      if (this.ordIdx >= this.mod.orders.length || this.mod.orders[this.ordIdx] === 255) {
        this.ordIdx = 0;
        this.rowIdx = 0;
        this.elapsedSeconds = 0;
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
        this.ordIdx = 0;
        this.elapsedSeconds = 0;
      }
    }
  }

  sampleInterpolated(buf, pos, len, loopStart, loopEnd, hasLoop, pingPong) {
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

    // 4-point Catmull-Rom cubic interpolation for 'cubic' / 'poly4' / 'sinc'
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

  postState() {
    const activeNotes = new Array(16).fill(null);
    for (const v of this.voices) {
      if (v.active && v.ch < 16 && v.id === this.chState[v.ch].activeVoiceId) {
        activeNotes[v.ch] = {
          midiNote: Math.max(0, Math.min(127, Math.round(v.midiNote))),
          freq: v.currentFreq,
          vel: Math.round((v.tempVol / 64) * 127),
        };
      }
    }

    const scopeW = this.scopeWidth;
    const scopeData = new Float32Array(16 * scopeW);
    const wPos = this.scopeWritePos;
    const tailLen = scopeW - wPos;
    for (let c = 0; c < 16; c++) {
      const ch = this.chState[c];
      if (!ch.uiEnabled || ch.muted) continue;
      const dstOff = c * scopeW;
      const ring = this.scopeBufs[c];
      scopeData.set(ring.subarray(wPos), dstOff);
      if (wPos > 0) {
        scopeData.set(ring.subarray(0, wPos), dstOff + tailLen);
      }
    }

    this.port.postMessage(
      {
        type: 'state',
        isPlaying: this.isPlaying,
        orderIdx: this.ordIdx,
        rowIdx: this.rowIdx,
        patIdx: this.mod ? this.mod.orders[this.ordIdx] ?? 0 : 0,
        tempo: this.tempo,
        speed: this.speed,
        elapsedSeconds: this.elapsedSeconds,
        totalSeconds: this.totalSeconds,
        ratio: this.totalSeconds > 0 ? Math.max(0, Math.min(1, this.elapsedSeconds / this.totalSeconds)) : 0,
        activeNotes,
        scopeWidth: scopeW,
        scopeData,
      },
      [scopeData.buffer]
    );
  }

  process(_inputs, outputs) {
    const output = outputs[0];
    if (!output || output.length === 0) return true;
    const outL = output[0];
    const outR = output[1] || output[0];
    const frames = outL.length;
    outL.fill(0);
    if (outR !== outL) outR.fill(0);

    const mixVolScale = this.mod ? Math.max(0.15, (this.mod.mixVol || 64) / 64) : 1.0;
    const invSr = 1 / sampleRate;
    const scopeW = this.scopeWidth;
    let hasAudibleVoices = false;

    for (let f = 0; f < frames; f++) {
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
        hasAudibleVoices = true;

        const ch = this.chState[v.ch];
        if (!ch.uiEnabled || ch.muted) {
          // Still advance sample position while muted so unmuting stays in sync
          const step = (v.currentFreq * invSr) * v.dir;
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

        // IT Resonant Lowpass State-Variable Filter (IFC/IFR/Zxx)
        let effCutoff = v.cutoff;
        if (v.ins?.pitchEnv?.isFilter && v.pitchEnvVal !== 0) {
          effCutoff = Math.max(0, Math.min(127, effCutoff + v.pitchEnvVal * 2));
        }
        if (effCutoff < 127 || v.resonance > 0) {
          const fc = Math.min(sampleRate * 0.42, 110 * Math.pow(2, effCutoff / 18));
          const fCoeff = Math.min(0.95, 2 * Math.sin((Math.PI * fc) / sampleRate));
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

        // Gain chain: voice vol * smp global * ch vol * ins global * globalVol * env * fadeout * UI scaling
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

        // Advance sample playhead
        const vibSemis =
          (v.vibOffsetSemis || 0) +
          (smp.vibratoDepth > 0 ? (IT_SINE_TABLE[v.autoVibPhase] * smp.vibratoDepth) / 128 : 0) +
          (!v.ins?.pitchEnv?.isFilter && v.pitchEnvVal ? v.pitchEnvVal * 0.25 : 0);
        const effFreq =
          v.currentFreq * Math.pow(2, (vibSemis + (v.arpSemis || 0)) / 12);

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

      const wp = this.scopeWritePos;
      for (let c = 0; c < 16; c++) {
        this.scopeBufs[c][wp] = Math.max(-1.0, Math.min(1.0, this.scopeAccum[c] * 2.4));
      }
      this.scopeWritePos = (wp + 1) % scopeW;

      // Gentle master soft clip
      outL[f] = Math.tanh(accL * this.masterGain);
      outR[f] = Math.tanh(accR * this.masterGain);
    }

    this.reportFrames += frames;
    if ((this.isPlaying || hasAudibleVoices) && this.reportFrames >= sampleRate * 0.032) {
      this.reportFrames = 0;
      this.postState();
    }
    return true;
  }
}

registerProcessor('aria48-it-mixer', ImpulseTrackerMixerProcessor);
