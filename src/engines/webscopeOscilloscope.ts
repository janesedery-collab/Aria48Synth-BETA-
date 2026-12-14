/**
 * webscope-oscilloscope-master.zip
 * High-performance 16-Channel CRT Vector Oscilloscope Engine
 * Connects directly to spressasynth_lib-master.zip, WorkletSynthesizer, and direct-audio streams
 * Features zero-crossing trigger stabilization, phosphor decay persistence, and CRT graticules
 */

import { SpessaSynth } from './spressasynthLib';
import { WorkletSynthBridge } from './workletSynthBridge';
import { TinyRsidBridge } from './tinyRsidBridge';
import { SunVoxBridge } from './sunvoxBridge';
import { FurnaceBridge } from './FurnaceBridge';
import { ImpulseTrackerBridge } from './ImpulseTrackerBridge';
import { MasterAudioRouter } from './MasterAudioRouter';
import { FamiStudioBridge } from './FamiStudioBridge';

export const WEBSCOPE_ENGINE_ID = "webscope-oscilloscope-master.zip";

export type WebScopePreset = 'protracker' | 'phosphor' | 'neon' | 'sunset' | 'cosmic' | 'copper';

const NOTE_NAMES_SHARP = ['C-', 'C#', 'D-', 'D#', 'E-', 'F-', 'F#', 'G-', 'G#', 'A-', 'A#', 'B-'];

export function midiNoteToName(midi: number): string {
  if (!Number.isFinite(midi) || midi < 0 || midi > 127) return '---';
  const m = Math.round(midi);
  const name = NOTE_NAMES_SHARP[m % 12] || 'C-';
  const oct = Math.floor(m / 12) - 1;
  return `${name}${oct}`;
}

export function frequencyToNoteName(hz: number): string {
  if (!Number.isFinite(hz) || hz < 14 || hz > 14000) return '---';
  const midi = Math.round(69 + 12 * Math.log2(hz / 440));
  if (midi < 12 || midi > 119) return '---';
  return midiNoteToName(midi);
}

export interface WebScopeOptions {
  preset: WebScopePreset;
  scanlines: boolean;
  glowBloom: boolean;
  gridDividers: boolean;
  triggerLock: boolean;
  phaseSync?: boolean; // Stabilize waveform at zero-crossing (true) or free-drifting phase (false)
  phosphorDecay: number; // 0.1 to 0.9
  strokeWidth: number;
  amplifier?: number; // -14 to 14 waveform height multiplier (negative inverts vertically)
  sampleSize?: number; // 64 to 4096 waveform window sample size (controls horizontal concentration, default 1000)
}

export const WEBSCOPE_PRESETS: Record<WebScopePreset, {
  name: string;
  stroke: string;
  glow: string;
  fill: string;
  grid: string;
}> = {
  protracker: {
    name: "Amiga Amber (ProTracker)",
    stroke: "#fbbf24",
    glow: "rgba(251, 191, 36, 0.45)",
    fill: "rgba(251, 191, 36, 0.08)",
    grid: "rgba(251, 191, 36, 0.15)"
  },
  phosphor: {
    name: "P31 Green Phosphor (CRT)",
    stroke: "#22c55e",
    glow: "rgba(34, 197, 94, 0.45)",
    fill: "rgba(34, 197, 94, 0.08)",
    grid: "rgba(34, 197, 94, 0.15)"
  },
  neon: {
    name: "Cyber Cyan (Vector)",
    stroke: "#06b6d4",
    glow: "rgba(6, 182, 212, 0.45)",
    fill: "rgba(6, 182, 212, 0.08)",
    grid: "rgba(6, 182, 212, 0.15)"
  },
  sunset: {
    name: "Retrowave Magenta",
    stroke: "#ec4899",
    glow: "rgba(236, 72, 153, 0.45)",
    fill: "rgba(236, 72, 153, 0.08)",
    grid: "rgba(236, 72, 153, 0.15)"
  },
  cosmic: {
    name: "Cosmic Violet",
    stroke: "#a78bfa",
    glow: "rgba(167, 139, 250, 0.45)",
    fill: "rgba(167, 139, 250, 0.08)",
    grid: "rgba(167, 139, 250, 0.15)"
  },
  copper: {
    name: "Copper Cathode",
    stroke: "#f97316",
    glow: "rgba(249, 115, 22, 0.45)",
    fill: "rgba(249, 115, 22, 0.08)",
    grid: "rgba(249, 115, 22, 0.15)"
  }
};

class WebScopeEngine {
  public readonly engineId = WEBSCOPE_ENGINE_ID;
  private timeDomainBuffer = new Float32Array(4096);
  private scratchBuffer = new Float32Array(4096);
  private directAudioAnalysers: AnalyserNode[] = [];
  private directAudioPlaying = false;

  private hostSampleRate = 44100;

  public setHostSampleRate(sr: number) {
    if (Number.isFinite(sr) && sr >= 8000) {
      this.hostSampleRate = sr;
    }
  }

  public initDirectAudioMatrix(ctx: AudioContext) {
    this.setHostSampleRate(ctx.sampleRate);
    if (this.directAudioAnalysers.length === 16) return;
    this.directAudioAnalysers = [];
    for (let i = 0; i < 16; i++) {
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0.8;
      this.directAudioAnalysers.push(analyser);
    }
  }

  public getDirectAudioAnalyser(channelIndex: number): AnalyserNode | null {
    if (channelIndex >= 0 && channelIndex < this.directAudioAnalysers.length) {
      return this.directAudioAnalysers[channelIndex];
    }
    return null;
  }

  public connectDirectAudioNode(ctx: AudioContext, sourceNode: AudioNode) {
    this.initDirectAudioMatrix(ctx);
    for (let i = 0; i < this.directAudioAnalysers.length; i++) {
      try {
        sourceNode.connect(this.directAudioAnalysers[i]);
      } catch {}
    }
  }

  public setDirectAudioPlaying(playing: boolean) {
    this.directAudioPlaying = playing;
  }

  public isDirectAudioPlaying(): boolean {
    return this.directAudioPlaying;
  }

  /**
   * Find zero-crossing trigger index to lock waveform and prevent horizontal jitter
   */
  private findTriggerIndex(data: Float32Array, windowLength = 1000, validLen = data.length): number {
    const threshold = 0.01;
    const maxSpan = Math.min(validLen, Math.max(256, windowLength));
    const searchLimit = Math.max(1, validLen - Math.min(maxSpan, validLen - 1));
    for (let i = 0; i < searchLimit; i++) {
      if (data[i] <= 0 && data[i + 1] > threshold) {
        return i;
      }
    }
    return 0;
  }

  /**
   * Estimate fundamental frequency in Hz from time-domain waveform
   */
  private estimateFrequency(data: Float32Array): number {
    let firstCross = -1;
    let crossCount = 0;
    let totalPeriod = 0;
    let prevCross = -1;
    for (let i = 0; i < data.length - 1; i++) {
      if (data[i] <= 0 && data[i + 1] > 0.008) {
        if (firstCross === -1) {
          firstCross = i;
          prevCross = i;
        } else {
          totalPeriod += (i - prevCross);
          prevCross = i;
          crossCount++;
          if (crossCount >= 6) break;
        }
      }
    }
    if (crossCount > 0) {
      const avgPeriodSamples = totalPeriod / crossCount;
      if (avgPeriodSamples > 0) {
        return Math.max(25, Math.min(6000, this.hostSampleRate / avgPeriodSamples));
      }
    }
    return 0;
  }

  /**
   * Render single CRT oscilloscope frame onto HTML5 Canvas
   * Retrieves live audio data from WorkletSynthesizer, SpessaSynth, or direct audio stream
   */
  public renderChannel(
    canvas: HTMLCanvasElement,
    channelIndex: number, // 0 to 15
    isPlaying: boolean,
    opts: Partial<WebScopeOptions> = {}
  ): { peakLevel: number; rmsLevel: number; estimatedNote: string | null } {
    const ctx = canvas.getContext('2d');
    if (!ctx) return { peakLevel: 0, rmsLevel: 0, estimatedNote: null };

    const width = canvas.width;
    const height = canvas.height;

    const presetKey = opts.preset || 'protracker';
    const preset = WEBSCOPE_PRESETS[presetKey] || WEBSCOPE_PRESETS.protracker;
    const scanlines = opts.scanlines ?? true;
    const glowBloom = opts.glowBloom ?? true;
    const gridDividers = opts.gridDividers ?? true;
    const phaseSync = opts.phaseSync ?? opts.triggerLock ?? true;
    const strokeWidth = opts.strokeWidth ?? 1.8;
    const rawAmp = Number(opts.amplifier);
    const amplifier = Number.isFinite(rawAmp) ? Math.max(-14.0, Math.min(14.0, rawAmp)) : 1.0;

    // 1. Resolve AnalyserNode from WorkletSynthesizer, SpessaSynth, or Direct Audio Matrix
    let hasSignal = false;
    let peakLevel = 0;
    let sumSquares = 0;
    let validLen = this.timeDomainBuffer.length;

    const readAnalyser = (
      node: AnalyserNode | null,
      buf: Float32Array<ArrayBuffer>
    ): { peak: number; sumSq: number; buf: Float32Array<ArrayBuffer>; len: number } | null => {
      if (!node) return null;
      const readLen = Math.min(buf.length, node.fftSize || buf.length);
      const view = readLen === buf.length ? buf : buf.subarray(0, readLen);
      node.getFloatTimeDomainData(view);
      let pk = 0;
      let ss = 0;
      for (let i = 0; i < readLen; i++) {
        const av = Math.abs(view[i]);
        if (av > pk) pk = av;
        ss += av * av;
      }
      return { peak: pk, sumSq: ss, buf, len: readLen };
    };

    if (isPlaying) {
      const sidState = TinyRsidBridge.getState();
      const sunvoxState = SunVoxBridge.getState();
      const furnaceState = FurnaceBridge.getState();
      const itState = ImpulseTrackerBridge.getState();
      const useSidTrace =
        sidState.hasSidLoaded &&
        sidState.isPlaying &&
        channelIndex >= 0 &&
        channelIndex < sidState.activeChipsCount * 3;
      const useSunVoxTrace =
        !useSidTrace &&
        sunvoxState.hasSunVoxLoaded &&
        sunvoxState.isPlaying &&
        sunvoxState.engineEnabled;
      const useImpulseTrace =
        !useSidTrace &&
        !useSunVoxTrace &&
        itState.engineEnabled &&
        (itState.isLoaded || itState.isPlaying || itState.activeNotes.some(Boolean));
      const fsState = FamiStudioBridge.getState();
      const useFamiStudioTrace =
        !useSidTrace &&
        !useSunVoxTrace &&
        fsState.isPlaying &&
        fsState.engineEnabled;
      const useFurnaceTrace =
        !useSidTrace &&
        !useSunVoxTrace &&
        !useFamiStudioTrace &&
        furnaceState.engineEnabled &&
        FurnaceBridge.isWasmReady();

      if (useFamiStudioTrace) {
        const ok = FamiStudioBridge.getChannelScopeBuffer(channelIndex, this.timeDomainBuffer);
        if (ok) {
          let fsPeak = 0;
          let fsSumSq = 0;
          const fsLen = Math.min(512, this.timeDomainBuffer.length);
          for (let i = 0; i < fsLen; i++) {
            const s = this.timeDomainBuffer[i];
            const a = Math.abs(s);
            if (a > fsPeak) fsPeak = a;
            fsSumSq += s * s;
          }
          validLen = fsLen;
          peakLevel = fsPeak;
          sumSquares = fsSumSq;
          hasSignal = fsPeak > 0.0005;
        }
      } else if (useSidTrace) {
        const sidRes = TinyRsidBridge.getVoiceScopeSamples(channelIndex, this.scratchBuffer);
        if (sidRes.hasData) {
          this.timeDomainBuffer.set(this.scratchBuffer);
          peakLevel = sidRes.peak;
          sumSquares = sidRes.sumSq;
          hasSignal = true;
        }
      } else if (useSunVoxTrace) {
        const svRes = SunVoxBridge.getModuleScopeSamples(channelIndex, this.scratchBuffer);
        if (svRes.hasData) {
          this.timeDomainBuffer.set(this.scratchBuffer);
          peakLevel = svRes.peak;
          sumSquares = svRes.sumSq;
          hasSignal = true;
        }
      } else if (useImpulseTrace) {
        const itRes = ImpulseTrackerBridge.getChannelScopeSamples(channelIndex, this.scratchBuffer);
        if (itRes.hasData) {
          this.timeDomainBuffer.set(this.scratchBuffer);
          peakLevel = itRes.peak;
          sumSquares = itRes.sumSq;
          hasSignal = true;
        }
      }

      if (!hasSignal && useFurnaceTrace) {
        const furRes = FurnaceBridge.getChannelScopeSamples(channelIndex, this.scratchBuffer);
        if (furRes.hasData) {
          this.timeDomainBuffer.set(this.scratchBuffer);
          peakLevel = furRes.peak;
          sumSquares = furRes.sumSq;
          hasSignal = true;
        }
      }

      if (!hasSignal) {
        let bestPeak = -1;
        let bestSumSq = 0;
        let bestLen = 0;
        let hasBest = false;

        const workletRes = readAnalyser(WorkletSynthBridge.getChannelAnalyser(channelIndex), this.scratchBuffer);
        if (workletRes) {
          this.timeDomainBuffer.set(workletRes.buf.subarray(0, workletRes.len), 0);
          bestPeak = workletRes.peak;
          bestSumSq = workletRes.sumSq;
          bestLen = workletRes.len;
          hasBest = true;
        }

        const spessaRes = readAnalyser(SpessaSynth.getChannelAnalyser(channelIndex), this.scratchBuffer);
        if (spessaRes && (!hasBest || spessaRes.peak > bestPeak)) {
          this.timeDomainBuffer.set(spessaRes.buf.subarray(0, spessaRes.len), 0);
          bestPeak = spessaRes.peak;
          bestSumSq = spessaRes.sumSq;
          bestLen = spessaRes.len;
          hasBest = true;
        }

        const directRes = readAnalyser(this.getDirectAudioAnalyser(channelIndex), this.scratchBuffer);
        if (directRes && (!hasBest || this.directAudioPlaying || directRes.peak > bestPeak)) {
          this.timeDomainBuffer.set(directRes.buf.subarray(0, directRes.len), 0);
          bestPeak = directRes.peak;
          bestSumSq = directRes.sumSq;
          bestLen = directRes.len;
          hasBest = true;
        }

        if (hasBest) {
          validLen = bestLen;
          peakLevel = bestPeak;
          sumSquares = bestSumSq;
          hasSignal = peakLevel > 0.0005;
        }

        // Fallback to IT master engine analyser if per-channel trace isn't populated yet during live audition
        if (!hasSignal && useImpulseTrace && itState.activeNotes[channelIndex]) {
          const itBusRes = readAnalyser(MasterAudioRouter.getEngineAnalyser('IMPULSE'), this.scratchBuffer);
          if (itBusRes && itBusRes.peak > 0.0005) {
            this.timeDomainBuffer.set(itBusRes.buf.subarray(0, itBusRes.len), 0);
            validLen = itBusRes.len;
            peakLevel = itBusRes.peak;
            sumSquares = itBusRes.sumSq;
            hasSignal = true;
          }
        }

        // Isolated per-channel FamiStudio NSF trace (2A03 ch 0-4 + expansion chips ch 5-11)
        if (!hasSignal && FamiStudioBridge.getState().isPlaying) {
          const ok = FamiStudioBridge.getChannelScopeBuffer(channelIndex, this.timeDomainBuffer);
          if (ok) {
            let fsPeak = 0;
            let fsSumSq = 0;
            const fsLen = Math.min(512, this.timeDomainBuffer.length);
            for (let i = 0; i < fsLen; i++) {
              const s = this.timeDomainBuffer[i];
              const a = Math.abs(s);
              if (a > fsPeak) fsPeak = a;
              fsSumSq += s * s;
            }
            validLen = fsLen;
            peakLevel = fsPeak;
            sumSquares = fsSumSq;
            hasSignal = fsPeak > 0.0005;
          }
        }
      }
    }

    const rmsLevel = Math.sqrt(sumSquares / (validLen || 1));

    // 2. Clear canvas with phosphor persistence decay
    ctx.fillStyle = 'rgba(0, 0, 0, 0.4)';
    ctx.fillRect(0, 0, width, height);

    // 3. Draw CRT Graticule / Crosshairs
    if (gridDividers) {
      ctx.strokeStyle = preset.grid;
      ctx.lineWidth = 0.5;

      // Center crosshairs
      ctx.beginPath();
      ctx.moveTo(0, height / 2);
      ctx.lineTo(width, height / 2);
      ctx.moveTo(width / 2, 0);
      ctx.lineTo(width / 2, height);
      ctx.stroke();

      // Subdivision dots
      const numCols = 8;
      const numRows = 4;
      const dx = width / numCols;
      const dy = height / numRows;

      ctx.fillStyle = preset.grid;
      for (let c = 1; c < numCols; c++) {
        for (let r = 1; r < numRows; r++) {
          ctx.fillRect(c * dx - 0.5, r * dy - 0.5, 1, 1);
        }
      }
    }

    // 4. Extract Waveform Points with Phase Sync (Stabilized) or Free Drift + Sample Size concentration
    const halfH = height / 2;
    const rawSampleSize = Number(opts.sampleSize);
    const windowLength = Number.isFinite(rawSampleSize)
      ? Math.max(64, Math.min(validLen, Math.round(rawSampleSize)))
      : Math.min(validLen, 1000);
    let triggerOffset = 0;

    if (hasSignal) {
      if (phaseSync) {
        // Phase Sync ON: Zero-crossing trigger lock keeps waveform stabilized in normal stationary position
        triggerOffset = this.findTriggerIndex(this.timeDomainBuffer, windowLength, validLen);
      } else {
        // Phase Sync OFF: Waveforms move left or right depending on the sound frequency
        const freq = this.estimateFrequency(this.timeDomainBuffer) || 220;
        // Frequency-scaled speed: higher pitches move faster, bass notes drift gently
        const driftSpeed = (freq * 0.045) + 0.12;
        triggerOffset = Math.floor((performance.now() * driftSpeed) % validLen);
      }
    }

    const estimatedHz = hasSignal && peakLevel > 0.008 ? this.estimateFrequency(this.timeDomainBuffer) : 0;
    const estName = estimatedHz > 0 ? frequencyToNoteName(estimatedHz) : '---';
    const estimatedNote = estName !== '---' ? estName : null;

    ctx.beginPath();
    let started = false;

    if (hasSignal) {
      const samplesPerPx = windowLength / Math.max(1, width);
      for (let x = 0; x < width; x++) {
        let sample = 0;
        if (samplesPerPx <= 1.2) {
          const sampleIdx = (triggerOffset + Math.floor((x / width) * windowLength)) % validLen;
          sample = this.timeDomainBuffer[sampleIdx] || 0;
        } else {
          // Envelope-preserving peak pick per pixel column so larger sample sizes (e.g. 1000-4096) show dense waveforms cleanly
          const relStart = Math.floor((x / width) * windowLength);
          const relEnd = Math.max(relStart + 1, Math.floor(((x + 1) / width) * windowLength));
          let best = 0;
          let bestAbs = -1;
          for (let s = relStart; s < relEnd; s++) {
            const v = this.timeDomainBuffer[(triggerOffset + s) % validLen] || 0;
            const av = Math.abs(v);
            if (av > bestAbs) {
              bestAbs = av;
              best = v;
            }
          }
          sample = best;
        }
        // Amplify drawing height (negative values invert waveform polarity vertically)
        const amplified = sample * amplifier;
        const clamped = Math.max(-1.45, Math.min(1.45, amplified));
        const y = halfH - clamped * (halfH * 0.9);

        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
    } else {
      // Idle baseline with subtle electronic noise floor
      for (let x = 0; x < width; x++) {
        const noise = (Math.random() - 0.5) * 1.5;
        const y = halfH + noise;
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
    }

    // 5. Render Glowing Vector Waveform Trace
    ctx.save();
    if (glowBloom) {
      ctx.shadowColor = preset.glow;
      ctx.shadowBlur = hasSignal ? 10 : 3;
    }
    ctx.strokeStyle = preset.stroke;
    ctx.lineWidth = strokeWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.restore();

    // 6. Optional Micro Scanlines
    if (scanlines) {
      ctx.fillStyle = 'rgba(0, 0, 0, 0.15)';
      for (let y = 0; y < height; y += 3) {
        ctx.fillRect(0, y, width, 1);
      }
    }

    return { peakLevel, rmsLevel, estimatedNote };
  }
}

// Global Singleton for WebScope Oscilloscope
export const WebScope = new WebScopeEngine();
