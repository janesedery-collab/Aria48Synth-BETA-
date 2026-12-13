/**
 * tinySynthSoundFontExporter.ts
 * Renders WebAudio TinySynth's complete GM melodic bank (128 presets, Bank 0)
 * and GM Drum Kit (47 percussion keys 35..81, Bank 128 Preset 0) into a genuine
 * SoundFont 2.04 (RIFF/sfbk) binary `.sf2` buffer via OfflineAudioContext.
 *
 * Avoids spawning throwaway WebAudioTinySynth instances (no leaked setInterval timers)
 * by synthesizing directly from TinySynth's exact operator chain definitions.
 */

import { TinySynthBridge } from '../engines/TinySynthBridge';

export interface TinySynthSf2ExportOptions {
  bankName?: string;
  quality?: 0 | 1; // 1 = HQ FM (program1 / drummap1), 0 = Retro 8-bit (program0 / drummap0)
  sampleRate?: 22050 | 32000 | 44100;
  includeNoiseFilter?: boolean;
  loopSustained?: boolean;
  onProgress?: (done: number, total: number, label: string) => void;
}

interface TinySynthOpDef {
  g: number;
  w: string;
  t: number;
  f: number;
  v: number;
  a: number;
  h: number;
  d: number;
  s: number;
  r: number;
  p: number;
  q: number;
  k: number;
}

interface RenderedSf2Sample {
  name: string;
  pcm16: Int16Array;
  sampleRate: number;
  originalPitch: number;
  startLoop: number;
  endLoop: number;
  looped: boolean;
  isDrum: boolean;
  drumKey?: number;
  program?: number;
}

const DEFAULT_OP: TinySynthOpDef = {
  g: 0,
  w: 'sine',
  t: 1,
  f: 0,
  v: 0.5,
  a: 0,
  h: 0.01,
  d: 0.01,
  s: 0,
  r: 0.05,
  p: 1,
  q: 1,
  k: 0,
};

function normalizeOperators(rawOps: any[] | null | undefined): TinySynthOpDef[] {
  if (!Array.isArray(rawOps) || rawOps.length === 0) {
    return [{ ...DEFAULT_OP, w: 'triangle', v: 0.5, d: 0.4 }];
  }
  return rawOps.map((raw) => {
    const op: any = { ...DEFAULT_OP };
    if (raw && typeof raw === 'object') {
      for (const k of Object.keys(DEFAULT_OP)) {
        if (raw[k] !== undefined && raw[k] !== null) {
          op[k] = raw[k];
        }
      }
    }
    return op as TinySynthOpDef;
  });
}

function buildNoiseBuffers(sampleRate: number, applyNoiseFilter: boolean) {
  const blen = Math.max(1024, (sampleRate * 0.5) | 0);
  const n0 = new Float32Array(blen);
  const n1 = new Float32Array(blen);

  for (let i = 0; i < blen; i++) {
    n0[i] = Math.random() * 2 - 1;
  }

  if (applyNoiseFilter) {
    const w0 = (2 * Math.PI * Math.min(sampleRate * 0.45, 3800)) / sampleRate;
    const cosW0 = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * 0.85);
    const a0 = 1 + alpha;
    const nb0 = ((1 + cosW0) / 2) / a0;
    const nb1 = (-(1 + cosW0)) / a0;
    const nb2 = ((1 + cosW0) / 2) / a0;
    const na1 = (-2 * cosW0) / a0;
    const na2 = (1 - alpha) / a0;
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < blen; i++) {
      const x0 = n0[i];
      const y0 = nb0 * x0 + nb1 * x1 + nb2 * x2 - na1 * y1 - na2 * y2;
      x2 = x1; x1 = x0;
      y2 = y1; y1 = y0;
      n0[i] = Math.max(-0.95, Math.min(0.95, y0 * 0.40));
    }
  }

  // Deterministic metallic noise n1 matching webaudio-tinysynth.js
  for (let jj = 0; jj < 32; jj++) {
    const r1 = (jj * 0.29 + 1.1) % 10 + 1;
    const r2 = (jj * 0.47 + 1.7) % 10 + 1;
    for (let i = 0; i < blen; i++) {
      const dd = Math.sin((i / blen) * 2 * Math.PI * 440 * r1) * Math.sin((i / blen) * 2 * Math.PI * 440 * r2);
      n1[i] += dd / 4;
    }
  }
  let peakN1 = 0.001;
  for (let i = 0; i < blen; i++) {
    const a = Math.abs(n1[i]);
    if (a > peakN1) peakN1 = a;
  }
  if (peakN1 > 1.0) {
    const scale = 0.85 / peakN1;
    for (let i = 0; i < blen; i++) n1[i] *= scale;
  }

  return { n0, n1 };
}

function createPeriodicWaveFromSpec(ctx: BaseAudioContext, spec: string): PeriodicWave {
  const imag = new Float32Array(spec.length);
  const real = new Float32Array(spec.length);
  for (let i = 1; i < spec.length; i++) {
    imag[i] = spec.charCodeAt(i);
  }
  return ctx.createPeriodicWave(real, imag);
}

async function renderOperatorPatch(
  ops: TinySynthOpDef[],
  midiNote: number,
  sampleRate: number,
  isDrum: boolean,
  noiseData: { n0: Float32Array; n1: Float32Array },
  loopSustained: boolean
): Promise<{ pcm16: Int16Array; startLoop: number; endLoop: number; looped: boolean }> {
  const mainOp = ops[0] || DEFAULT_OP;
  const isSustained = !isDrum && mainOp.s >= 0.25 && mainOp.d >= 0.05;
  const noteHoldSec = isDrum
    ? Math.max(0.18, Math.min(1.4, (mainOp.d || 0.25) * 3.0))
    : isSustained
      ? 1.1
      : Math.max(0.35, Math.min(1.3, (mainOp.a || 0) + (mainOp.h || 0.01) + (mainOp.d || 0.35) * 2.0));
  const totalSec = isDrum ? noteHoldSec + 0.08 : noteHoldSec + (loopSustained && isSustained ? 0.05 : 0.28);
  const frameCount = Math.max(256, Math.round(totalSec * sampleRate));

  const OfflineCtx = window.OfflineAudioContext || (window as any).webkitOfflineAudioContext;
  const offCtx = new OfflineCtx(1, frameCount, sampleRate);

  const n0Buf = offCtx.createBuffer(1, noiseData.n0.length, sampleRate);
  n0Buf.getChannelData(0).set(noiseData.n0);
  const n1Buf = offCtx.createBuffer(1, noiseData.n1.length, sampleRate);
  n1Buf.getChannelData(0).set(noiseData.n1);
  const noiseBufs: Record<string, AudioBuffer> = { n0: n0Buf, n1: n1Buf };
  const waveCache: Record<string, PeriodicWave> = { w9999: createPeriodicWaveFromSpec(offCtx, 'w9999') };

  const master = offCtx.createGain();
  master.gain.setValueAtTime(0.85, 0);
  master.connect(offCtx.destination);

  const f = 440 * Math.pow(2, (midiNote - 69) / 12);
  const vNorm = 110;
  const oscs: Array<OscillatorNode | AudioBufferSourceNode> = [];
  const gains: GainNode[] = [];
  const fp: number[] = [];

  for (let i = 0; i < ops.length; i++) {
    const pn = ops[i];
    const dt = pn.a + pn.h;
    let out: AudioNode | AudioParam = master;
    let sc = (vNorm * vNorm) / 16384;

    if (pn.g === 0) {
      out = master;
      sc = (vNorm * vNorm) / 16384;
      fp[i] = f * pn.t + pn.f;
    } else if (pn.g > 10 && gains[pn.g - 11]) {
      out = gains[pn.g - 11].gain;
      sc = 1;
      fp[i] = (fp[pn.g - 11] ?? f) * pn.t + pn.f;
    } else if (oscs[pn.g - 1]) {
      const target = oscs[pn.g - 1] as any;
      if (target.frequency) {
        out = target.frequency;
        sc = fp[pn.g - 1] ?? f;
      } else {
        out = target.playbackRate;
        sc = (fp[pn.g - 1] ?? f) / 440;
      }
      fp[i] = (fp[pn.g - 1] ?? f) * pn.t + pn.f;
    } else {
      fp[i] = f * pn.t + pn.f;
    }

    const safeFreq = Math.max(0.1, Math.min(sampleRate * 0.45, Math.abs(fp[i]) || 1));
    let src: OscillatorNode | AudioBufferSourceNode;

    if (pn.w[0] === 'n') {
      const bs = offCtx.createBufferSource();
      bs.buffer = noiseBufs[pn.w] || noiseBufs.n0;
      bs.loop = true;
      const rate = Math.max(0.05, Math.min(16, safeFreq / 440));
      bs.playbackRate.setValueAtTime(rate, 0);
      if (pn.p !== 1) {
        const targetRate = Math.max(0.05, Math.min(16, rate * pn.p));
        if (pn.q !== 0) bs.playbackRate.setTargetAtTime(targetRate, 0, Math.max(0.001, pn.q));
        else bs.playbackRate.setValueAtTime(targetRate, 0);
      }
      src = bs;
    } else {
      const osc = offCtx.createOscillator();
      osc.frequency.setValueAtTime(safeFreq, 0);
      if (pn.p !== 1) {
        const targetF = Math.max(0.1, Math.min(sampleRate * 0.45, safeFreq * pn.p));
        if (pn.q !== 0) osc.frequency.setTargetAtTime(targetF, 0, Math.max(0.001, pn.q));
        else osc.frequency.setValueAtTime(targetF, 0);
      }
      if (pn.w[0] === 'w') {
        if (!waveCache[pn.w]) {
          waveCache[pn.w] = createPeriodicWaveFromSpec(offCtx, pn.w);
        }
        osc.setPeriodicWave(waveCache[pn.w]);
      } else {
        osc.type = (pn.w === 'sine' || pn.w === 'square' || pn.w === 'sawtooth' || pn.w === 'triangle')
          ? pn.w
          : 'sine';
      }
      src = osc;
    }

    const g = offCtx.createGain();
    let vp = sc * pn.v;
    if (pn.k) {
      vp *= Math.pow(2, ((midiNote - 60) / 12) * pn.k);
    }
    if (!Number.isFinite(vp)) vp = 0.25;

    if (pn.a > 0) {
      g.gain.setValueAtTime(0, 0);
      g.gain.linearRampToValueAtTime(vp, Math.min(totalSec - 0.01, pn.a));
    } else {
      g.gain.setValueAtTime(vp, 0);
    }
    if (pn.d !== 0) {
      g.gain.setTargetAtTime(pn.s * vp, Math.min(totalSec - 0.01, dt), Math.max(0.001, pn.d));
    } else {
      g.gain.setValueAtTime(pn.s * vp, Math.min(totalSec - 0.01, dt));
    }

    if (!isDrum && !(loopSustained && isSustained)) {
      const relTau = Math.max(0.01, Math.min(0.18, pn.r || 0.06));
      g.gain.setTargetAtTime(0.0001, noteHoldSec, relTau);
    }

    src.connect(g);
    g.connect(out as any);
    src.start(0);
    src.stop(totalSec);

    oscs[i] = src;
    gains[i] = g;
  }

  const rendered = await offCtx.startRendering();
  const ch = rendered.getChannelData(0);

  // Trim trailing silence for one-shots
  let effectiveLen = ch.length;
  if (!isSustained || !loopSustained) {
    const threshold = 0.002;
    while (effectiveLen > 256 && Math.abs(ch[effectiveLen - 1]) < threshold) {
      effectiveLen--;
    }
    effectiveLen = Math.min(ch.length, effectiveLen + Math.round(sampleRate * 0.02));
  }

  // Normalize gently so quiet patches remain audible and loud patches never clip
  let peak = 0;
  for (let i = 0; i < effectiveLen; i++) {
    const a = Math.abs(ch[i]);
    if (a > peak) peak = a;
  }
  const normGain = peak > 0.0001 ? Math.min(3.5, 0.88 / peak) : 1.0;

  const pcm16 = new Int16Array(effectiveLen);
  for (let i = 0; i < effectiveLen; i++) {
    const s = Math.max(-1, Math.min(1, ch[i] * normGain));
    pcm16[i] = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767);
  }

  let startLoop = 0;
  let endLoop = 0;
  let looped = false;

  if (loopSustained && isSustained && effectiveLen > sampleRate * 0.5) {
    // Zero-crossing-aligned sustain loop in steady region
    const targetStart = Math.round(effectiveLen * 0.38);
    const targetEnd = Math.round(effectiveLen * 0.86);
    let bestStart = targetStart;
    for (let i = targetStart; i < Math.min(targetStart + 1024, targetEnd - 128); i++) {
      if (pcm16[i] <= 0 && pcm16[i + 1] > 0) {
        bestStart = i + 1;
        break;
      }
    }
    let bestEnd = targetEnd;
    for (let i = targetEnd; i > bestStart + 256; i--) {
      if (pcm16[i] <= 0 && pcm16[i + 1] > 0) {
        bestEnd = i + 1;
        break;
      }
    }
    if (bestEnd > bestStart + 128) {
      startLoop = bestStart;
      endLoop = bestEnd;
      looped = true;
    }
  }

  return { pcm16, startLoop, endLoop, looped };
}

function makeStrChunk(id: string, text: string): Uint8Array {
  const enc = new TextEncoder().encode(text + '\0');
  const paddedLen = enc.length % 2 === 0 ? enc.length : enc.length + 1;
  const out = new Uint8Array(8 + paddedLen);
  for (let i = 0; i < 4; i++) out[i] = id.charCodeAt(i);
  const dv = new DataView(out.buffer);
  dv.setUint32(4, paddedLen, true);
  out.set(enc, 8);
  return out;
}

function makeRawChunk(id: string, payload: Uint8Array): Uint8Array {
  const paddedLen = payload.length % 2 === 0 ? payload.length : payload.length + 1;
  const out = new Uint8Array(8 + paddedLen);
  for (let i = 0; i < 4; i++) out[i] = id.charCodeAt(i);
  const dv = new DataView(out.buffer);
  dv.setUint32(4, payload.length, true);
  out.set(payload, 8);
  return out;
}

function makeListChunk(listType: string, subChunks: Uint8Array[]): Uint8Array {
  const contentLen = 4 + subChunks.reduce((acc, c) => acc + c.length, 0);
  const out = new Uint8Array(8 + contentLen);
  out[0] = 'L'.charCodeAt(0);
  out[1] = 'I'.charCodeAt(0);
  out[2] = 'S'.charCodeAt(0);
  out[3] = 'T'.charCodeAt(0);
  const dv = new DataView(out.buffer);
  dv.setUint32(4, contentLen, true);
  for (let i = 0; i < 4; i++) out[8 + i] = listType.charCodeAt(i);
  let pos = 12;
  for (const c of subChunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

function writeFixedAscii(buf: Uint8Array, offset: number, str: string, len: number) {
  const clean = str.slice(0, len - 1);
  for (let i = 0; i < len; i++) {
    buf[offset + i] = i < clean.length ? (clean.charCodeAt(i) & 0x7f) : 0;
  }
}

function assembleSf2FromSamples(samples: RenderedSf2Sample[], bankName: string): ArrayBuffer {
  const melodicSamples = samples.filter((s) => !s.isDrum);
  const drumSamples = samples.filter((s) => s.isDrum);

  // 1. Build INFO chunk
  const ifilData = new Uint8Array(4);
  const ifilView = new DataView(ifilData.buffer);
  ifilView.setUint16(0, 2, true); // major 2
  ifilView.setUint16(2, 4, true); // minor 4

  const infoList = makeListChunk('INFO', [
    makeRawChunk('ifil', ifilData),
    makeStrChunk('isng', 'EMU8000'),
    makeStrChunk('INAM', bankName),
    makeStrChunk('IENG', 'Aria48 TinySynth Exporter'),
    makeStrChunk('ISFT', 'Aria48 Tracker / TinySynth SF2'),
    makeStrChunk('ICMT', 'Exported from WebAudio TinySynth GM synthesizer'),
  ]);

  // 2. Build sdta/smpl chunk (with mandatory 46 zero-sample padding per SF2 spec)
  const PAD_SAMPLES = 46;
  const totalSampleFrames = samples.reduce((acc, s) => acc + s.pcm16.length + PAD_SAMPLES, 0);
  const smplBytes = new Uint8Array(totalSampleFrames * 2);
  const smplView = new DataView(smplBytes.buffer);

  interface SampleRange {
    start: number;
    end: number;
    startLoop: number;
    endLoop: number;
  }
  const sampleRanges: SampleRange[] = [];
  let cursor = 0;
  for (const s of samples) {
    const start = cursor;
    for (let i = 0; i < s.pcm16.length; i++) {
      smplView.setInt16((cursor + i) * 2, s.pcm16[i], true);
    }
    const end = cursor + s.pcm16.length;
    const startLoop = s.looped ? start + s.startLoop : start;
    const endLoop = s.looped ? start + s.endLoop : start + Math.min(8, Math.max(0, s.pcm16.length - 1));
    sampleRanges.push({ start, end, startLoop, endLoop });
    cursor = end + PAD_SAMPLES;
  }
  const sdtaList = makeListChunk('sdta', [makeRawChunk('smpl', smplBytes)]);

  // 3. Build pdta chunks:
  //    - 128 melodic presets (Bank 0, preset 0..127) -> 128 instruments (1 zone each)
  //    - 1 Drum Kit preset (Bank 128, preset 0) -> 1 instrument ("Standard Drum Kit") with 47 zones
  const numPresets = melodicSamples.length + (drumSamples.length > 0 ? 1 : 0);
  const numInsts = melodicSamples.length + (drumSamples.length > 0 ? 1 : 0);

  const phdr = new Uint8Array((numPresets + 1) * 38);
  const phdrView = new DataView(phdr.buffer);
  const pbag = new Uint8Array((numPresets + 1) * 4);
  const pbagView = new DataView(pbag.buffer);
  const pmod = new Uint8Array(10); // terminal EOS mod
  const pgen = new Uint8Array((numPresets + 1) * 4);
  const pgenView = new DataView(pgen.buffer);

  const inst = new Uint8Array((numInsts + 1) * 22);
  const instView = new DataView(inst.buffer);
  const totalInstBags = melodicSamples.length + drumSamples.length;
  const ibag = new Uint8Array((totalInstBags + 1) * 4);
  const ibagView = new DataView(ibag.buffer);
  const imod = new Uint8Array(10); // terminal EOS mod

  const igenList: Array<{ oper: number; val: number; isSigned?: boolean }> = [];

  let pIdx = 0;
  let ibagCursor = 0;

  // Melodic presets & instruments
  for (let i = 0; i < melodicSamples.length; i++) {
    const s = melodicSamples[i];
    const sampleId = samples.indexOf(s);
    const prog = s.program ?? i;

    const po = pIdx * 38;
    writeFixedAscii(phdr, po, s.name, 20);
    phdrView.setUint16(po + 20, prog, true);
    phdrView.setUint16(po + 22, 0, true); // Bank 0
    phdrView.setUint16(po + 24, pIdx, true); // pbag index

    pbagView.setUint16(pIdx * 4, pIdx, true); // pgen index
    pgenView.setUint16(pIdx * 4, 41, true); // instrument
    pgenView.setUint16(pIdx * 4 + 2, pIdx, true);

    const io = pIdx * 22;
    writeFixedAscii(inst, io, s.name, 20);
    instView.setUint16(io + 20, ibagCursor, true);

    ibagView.setUint16(ibagCursor * 4, igenList.length, true);
    igenList.push({ oper: 58, val: s.originalPitch }); // overridingRootKey
    igenList.push({ oper: 54, val: s.looped ? 1 : 0 }); // sampleModes
    igenList.push({ oper: 53, val: sampleId }); // sampleID (must be last)

    ibagCursor++;
    pIdx++;
  }

  // Drum Kit preset (Bank 128, Preset 0)
  if (drumSamples.length > 0) {
    const po = pIdx * 38;
    writeFixedAscii(phdr, po, 'Standard Drum Kit', 20);
    phdrView.setUint16(po + 20, 0, true);
    phdrView.setUint16(po + 22, 128, true); // Bank 128 Percussion
    phdrView.setUint16(po + 24, pIdx, true);

    pbagView.setUint16(pIdx * 4, pIdx, true);
    pgenView.setUint16(pIdx * 4, 41, true);
    pgenView.setUint16(pIdx * 4 + 2, pIdx, true);

    const io = pIdx * 22;
    writeFixedAscii(inst, io, 'Standard Drum Kit', 20);
    instView.setUint16(io + 20, ibagCursor, true);

    for (const ds of drumSamples) {
      const sampleId = samples.indexOf(ds);
      const key = ds.drumKey ?? 36;
      ibagView.setUint16(ibagCursor * 4, igenList.length, true);
      igenList.push({ oper: 43, val: (key << 8) | key }); // keyRange
      igenList.push({ oper: 56, val: 0 }); // scaleTuning = 0 (fixed pitch)
      igenList.push({ oper: 58, val: key }); // overridingRootKey = key
      igenList.push({ oper: 54, val: 0 }); // sampleModes = no loop
      igenList.push({ oper: 53, val: sampleId }); // sampleID
      ibagCursor++;
    }
    pIdx++;
  }

  // Terminal EOP, EOI, bag & gen records
  writeFixedAscii(phdr, numPresets * 38, 'EOP', 20);
  phdrView.setUint16(numPresets * 38 + 24, numPresets, true);
  pbagView.setUint16(numPresets * 4, numPresets, true);

  writeFixedAscii(inst, numInsts * 22, 'EOI', 20);
  instView.setUint16(numInsts * 22 + 20, ibagCursor, true);
  ibagView.setUint16(ibagCursor * 4, igenList.length, true);

  const igen = new Uint8Array((igenList.length + 1) * 4);
  const igenView = new DataView(igen.buffer);
  for (let i = 0; i < igenList.length; i++) {
    igenView.setUint16(i * 4, igenList[i].oper, true);
    if (igenList[i].isSigned) {
      igenView.setInt16(i * 4 + 2, igenList[i].val, true);
    } else {
      igenView.setUint16(i * 4 + 2, igenList[i].val, true);
    }
  }

  // Sample headers (shdr) + terminal EOS
  const shdr = new Uint8Array((samples.length + 1) * 46);
  const shdrView = new DataView(shdr.buffer);
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const r = sampleRanges[i];
    const so = i * 46;
    writeFixedAscii(shdr, so, s.name, 20);
    shdrView.setUint32(so + 20, r.start, true);
    shdrView.setUint32(so + 24, r.end, true);
    shdrView.setUint32(so + 28, r.startLoop, true);
    shdrView.setUint32(so + 32, r.endLoop, true);
    shdrView.setUint32(so + 36, s.sampleRate, true);
    shdr[so + 40] = s.originalPitch;
    shdrView.setInt8(so + 41, 0);
    shdrView.setUint16(so + 42, 0, true); // link
    shdrView.setUint16(so + 44, 1, true); // monoSample
  }
  writeFixedAscii(shdr, samples.length * 46, 'EOS', 20);

  const pdtaList = makeListChunk('pdta', [
    makeRawChunk('phdr', phdr),
    makeRawChunk('pbag', pbag),
    makeRawChunk('pmod', pmod),
    makeRawChunk('pgen', pgen),
    makeRawChunk('inst', inst),
    makeRawChunk('ibag', ibag),
    makeRawChunk('imod', imod),
    makeRawChunk('igen', igen),
    makeRawChunk('shdr', shdr),
  ]);

  const totalBodyLen = 4 + infoList.length + sdtaList.length + pdtaList.length;
  const riff = new Uint8Array(8 + totalBodyLen);
  riff[0] = 'R'.charCodeAt(0);
  riff[1] = 'I'.charCodeAt(0);
  riff[2] = 'F'.charCodeAt(0);
  riff[3] = 'F'.charCodeAt(0);
  const riffView = new DataView(riff.buffer);
  riffView.setUint32(4, totalBodyLen, true);
  riff[8] = 's'.charCodeAt(0);
  riff[9] = 'f'.charCodeAt(0);
  riff[10] = 'b'.charCodeAt(0);
  riff[11] = 'k'.charCodeAt(0);

  let pos = 12;
  riff.set(infoList, pos);
  pos += infoList.length;
  riff.set(sdtaList, pos);
  pos += sdtaList.length;
  riff.set(pdtaList, pos);

  return riff.buffer;
}

export async function generateTinySynthSoundFont2(
  options: TinySynthSf2ExportOptions = {}
): Promise<{ buffer: ArrayBuffer; fileName: string; bankName: string; sampleCount: number }> {
  const bankName = (options.bankName || 'TinySynth GM Bank').trim() || 'TinySynth GM Bank';
  const quality: 0 | 1 = options.quality === 0 ? 0 : 1;
  const sampleRate: 22050 | 32000 | 44100 = options.sampleRate || 22050;
  const includeNoiseFilter = options.includeNoiseFilter !== false;
  const loopSustained = options.loopSustained !== false;

  const synth = TinySynthBridge.getInstance();
  if (!synth) {
    throw new Error('TinySynth engine is not initialized yet. Interact with the page or click Audition first.');
  }

  const progTable: any[] = quality === 1 ? synth.program1 : synth.program0;
  const drumTable1: any[] = synth.drummap1 || [];
  const drumTable0: any[] = synth.drummap0 || [];
  const progNames = TinySynthBridge.getProgramNames();
  const drumNames = TinySynthBridge.getDrumNames();

  const noiseData = buildNoiseBuffers(sampleRate, includeNoiseFilter);
  const totalJobs = 128 + 47;
  const renderedSamples: RenderedSf2Sample[] = [];
  let done = 0;

  // 1. Render all 128 GM melodic presets (Bank 0)
  for (let p = 0; p < 128; p++) {
    const label = progNames[p] || `Program ${p}`;
    options.onProgress?.(done, totalJobs, `Melodic ${p + 1}/128: ${label}`);
    const ops = normalizeOperators(progTable?.[p]);
    const res = await renderOperatorPatch(ops, 60, sampleRate, false, noiseData, loopSustained);
    renderedSamples.push({
      name: label,
      pcm16: res.pcm16,
      sampleRate,
      originalPitch: 60,
      startLoop: res.startLoop,
      endLoop: res.endLoop,
      looped: res.looped,
      isDrum: false,
      program: p,
    });
    done++;
    if (done % 6 === 0) {
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  // 2. Render all 47 GM Drum Kit keys (35..81, falling back to drummap0 when drummap1 entry is null)
  for (let d = 0; d < 47; d++) {
    const midiKey = 35 + d;
    const label = drumNames[d] || `Drum ${midiKey}`;
    options.onProgress?.(done, totalJobs, `Drum ${d + 1}/47: ${label}`);
    const rawDrumOps = quality === 1 ? (drumTable1[d] || drumTable0[d]) : (drumTable0[d] || drumTable1[d]);
    const ops = normalizeOperators(rawDrumOps);
    const res = await renderOperatorPatch(ops, midiKey, sampleRate, true, noiseData, false);
    renderedSamples.push({
      name: label,
      pcm16: res.pcm16,
      sampleRate,
      originalPitch: midiKey,
      startLoop: res.startLoop,
      endLoop: res.endLoop,
      looped: false,
      isDrum: true,
      drumKey: midiKey,
    });
    done++;
    if (done % 6 === 0) {
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  options.onProgress?.(totalJobs, totalJobs, 'Packing SoundFont 2.04 (RIFF/sfbk)...');
  const buffer = assembleSf2FromSamples(renderedSamples, bankName);
  const safeSlug = bankName.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'TinySynth_GM';
  const fileName = `${safeSlug}.sf2`;

  TinySynthBridge.recordExportMeta({
    bankName,
    quality,
    sampleRate,
    sizeBytes: buffer.byteLength,
    exportedAt: Date.now(),
  });

  return { buffer, fileName, bankName, sampleCount: renderedSamples.length };
}

export function downloadTinySynthSoundFont(buffer: ArrayBuffer, fileName: string) {
  const blob = new Blob([buffer], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
