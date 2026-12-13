import React, { useEffect, useMemo, useState } from 'react';
import {
  Download,
  Upload,
  Volume2,
  VolumeX,
  RotateCcw,
  AlertOctagon,
  Sliders,
  Music,
  Drum,
  CheckCircle2,
  Radio,
  Sparkles,
} from 'lucide-react';
import { Channel } from '../types';
import {
  TinySynthBridge,
  TinySynthChannelConfig,
  TinySynthConfig,
  TinySynthRoutingMode,
  TINYSYNTH_ENGINE_ID,
} from '../engines/TinySynthBridge';
import {
  generateTinySynthSoundFont2,
  downloadTinySynthSoundFont,
} from '../utils/tinySynthSoundFontExporter';
import {
  getSoundEnginesConfig,
  loadSoundFontIntoCoreAndLib,
  onSoundEnginesChange,
  setSoundEnginesConfig,
  unlockAudioContextSync,
  getTinySynth,
} from './AudioEngine';

interface TinySynthConfiguratorProps {
  channels: Channel[];
}

const AUDITION_KEYS = [
  { note: 60, label: 'C4', sharp: false },
  { note: 61, label: 'C#', sharp: true },
  { note: 62, label: 'D4', sharp: false },
  { note: 63, label: 'D#', sharp: true },
  { note: 64, label: 'E4', sharp: false },
  { note: 65, label: 'F4', sharp: false },
  { note: 66, label: 'F#', sharp: true },
  { note: 67, label: 'G4', sharp: false },
  { note: 68, label: 'G#', sharp: true },
  { note: 69, label: 'A4', sharp: false },
  { note: 70, label: 'A#', sharp: true },
  { note: 71, label: 'B4', sharp: false },
  { note: 72, label: 'C5', sharp: false },
];

const QUICK_DRUMS = [
  { key: 36, label: 'Kick' },
  { key: 38, label: 'Snare' },
  { key: 39, label: 'Clap' },
  { key: 42, label: 'CHH' },
  { key: 46, label: 'OHH' },
  { key: 45, label: 'Tom L' },
  { key: 49, label: 'Crash' },
  { key: 51, label: 'Ride' },
];

export default function TinySynthConfigurator({ channels }: TinySynthConfiguratorProps) {
  const [config, setConfig] = useState<TinySynthConfig>(() => TinySynthBridge.getConfig());
  const [chConfigs, setChConfigs] = useState<TinySynthChannelConfig[]>(() =>
    TinySynthBridge.getChannelConfigs()
  );
  const [engineEnabled, setEngineEnabled] = useState<boolean>(
    () => getSoundEnginesConfig().tinySynth
  );
  const [selectedCh, setSelectedCh] = useState<number>(0);

  // SF2 Export State
  const [bankName, setBankName] = useState<string>('TinySynth GM');
  const [exportQuality, setExportQuality] = useState<0 | 1>(() => TinySynthBridge.getConfig().quality);
  const [sampleRate, setSampleRate] = useState<22050 | 32000 | 44100>(32000);
  const [includeNoiseFilter, setIncludeNoiseFilter] = useState<boolean>(
    () => TinySynthBridge.getConfig().noiseFilterEnabled
  );
  const [loopSustained, setLoopSustained] = useState<boolean>(true);
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [exportProgress, setExportProgress] = useState<{ done: number; total: number; label: string } | null>(
    null
  );
  const [exportStatus, setExportStatus] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null);

  useEffect(() => {
    // Ensure TinySynth instance is initialized so program/drum names populate
    unlockAudioContextSync();
    getTinySynth();

    const unsubBridge = TinySynthBridge.subscribe(() => {
      setConfig(TinySynthBridge.getConfig());
      setChConfigs(TinySynthBridge.getChannelConfigs());
    });
    const unsubEng = onSoundEnginesChange((eng) => {
      setEngineEnabled(eng.tinySynth);
    });
    return () => {
      unsubBridge();
      unsubEng();
    };
  }, []);

  const programNames = useMemo(() => TinySynthBridge.getProgramNames(), [config.quality]);

  const handleToggleEngine = () => {
    unlockAudioContextSync();
    setSoundEnginesConfig({ tinySynth: !engineEnabled });
  };

  const handleAudition = (note: number, ch = selectedCh) => {
    unlockAudioContextSync();
    getTinySynth();
    TinySynthBridge.auditionNote(ch, note, 110, 420);
  };

  const handleBuildAndExportSf2 = async (installAfter: boolean) => {
    if (isExporting) return;
    setIsExporting(true);
    setExportStatus(null);
    setExportProgress({ done: 0, total: 175, label: 'Preparing offline synthesizer...' });
    try {
      const safeName = bankName.trim() || 'TinySynth GM';
      const fileSlug = safeName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'tinysynth-gm';
      const fileName = `${fileSlug}.sf2`;
      const rendered = await generateTinySynthSoundFont2({
        bankName: safeName,
        quality: exportQuality,
        sampleRate,
        includeNoiseFilter,
        loopSustained,
        onProgress: (done, total, label) => {
          setExportProgress({ done, total, label });
        },
      });
      const buffer = rendered.buffer;
      const resolvedFileName = rendered.fileName || fileName;

      TinySynthBridge.recordExportMeta({
        bankName: safeName,
        quality: exportQuality,
        sampleRate,
        sizeBytes: buffer.byteLength,
        exportedAt: Date.now(),
      });

      if (installAfter) {
        unlockAudioContextSync();
        await loadSoundFontIntoCoreAndLib(buffer.slice(0), resolvedFileName);
        setExportStatus({
          type: 'ok',
          msg: `Installed "${safeName}" (${(buffer.byteLength / (1024 * 1024)).toFixed(2)} MB) into SoundFont Banks.`,
        });
      } else {
        downloadTinySynthSoundFont(buffer, resolvedFileName);
        setExportStatus({
          type: 'ok',
          msg: `Exported "${resolvedFileName}" (${(buffer.byteLength / (1024 * 1024)).toFixed(2)} MB).`,
        });
      }
    } catch (err: any) {
      setExportStatus({
        type: 'err',
        msg: err?.message || 'Failed to render TinySynth SoundFont.',
      });
    } finally {
      setIsExporting(false);
      setExportProgress(null);
    }
  };

  const routingOptions: Array<{ id: TinySynthRoutingMode; label: string; desc: string }> = [
    { id: 'auto', label: 'Auto (Yield to Custom SF)', desc: 'Mutes TinySynth when a custom SoundFont is active' },
    { id: 'midi-only', label: 'MIDI Only', desc: 'Plays alongside standard .mid / .midi files' },
    { id: 'always', label: 'Always Layer', desc: 'Always active during MIDI playback & note previews' },
  ];

  const activeTrackerChannelCount = channels.filter((c) => c.enabled).length;

  return (
    <div className="h-full w-full flex flex-col gap-4 overflow-y-auto font-mono text-zinc-200 pb-6">
      {/* Header Bar */}
      <div className="bg-zinc-950 border border-zinc-800 rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-lg bg-amber-950/50 border border-amber-500/40 flex items-center justify-center shrink-0">
            <Radio size={18} className="text-amber-400" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-sm font-bold text-white tracking-wide">
                TinySynth Configuration
              </h2>
              <span className="text-[10px] text-zinc-500 truncate">{TINYSYNTH_ENGINE_ID}</span>
            </div>
            <p className="text-[11px] text-zinc-400 font-sans">
              Live WebAudio GM FM synthesis parameters, routing, 16-channel patch mixer & SoundFont (.sf2) export.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={handleToggleEngine}
            className={`px-3 py-1.5 rounded-lg border text-[11px] font-bold transition cursor-pointer ${
              engineEnabled
                ? 'bg-emerald-950/60 border-emerald-500/60 text-emerald-300'
                : 'bg-zinc-900 border-zinc-700 text-zinc-400 hover:text-zinc-200'
            }`}
          >
            {engineEnabled ? 'Engine ON' : 'Engine OFF'}
          </button>
          <button
            type="button"
            onClick={() => TinySynthBridge.panic()}
            className="px-3 py-1.5 rounded-lg border border-rose-700/60 bg-rose-950/40 hover:bg-rose-900/50 text-rose-300 text-[11px] font-bold flex items-center gap-1.5 transition cursor-pointer"
          >
            <AlertOctagon size={13} />
            Panic
          </button>
          <button
            type="button"
            onClick={() => TinySynthBridge.resetConfigToDefaults()}
            className="px-3 py-1.5 rounded-lg border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-zinc-300 text-[11px] font-bold flex items-center gap-1.5 transition cursor-pointer"
          >
            <RotateCcw size={13} />
            Reset
          </button>
        </div>
      </div>

      {/* Top Grid: SoundFont Exporter + Global Synth Controls */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        {/* Export TinySynth as SoundFont (.sf2) */}
        <section className="bg-zinc-950 border border-zinc-800 rounded-xl p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2 border-b border-zinc-800/80 pb-2.5">
            <div className="flex items-center gap-2">
              <Sparkles size={15} className="text-amber-400" />
              <h3 className="text-xs font-bold uppercase tracking-wider text-zinc-100">
                Export TinySynth as SoundFont (.sf2)
              </h3>
            </div>
            <span className="text-[10px] text-zinc-500 font-sans">128 GM + 47 Drum Keys</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <label className="flex flex-col gap-1">
              <span className="text-[10px] uppercase tracking-wider text-zinc-400">Bank Name</span>
              <input
                type="text"
                value={bankName}
                onChange={(e) => setBankName(e.target.value)}
                disabled={isExporting}
                className="bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-zinc-100 text-xs focus:outline-none focus:border-amber-500/70"
                placeholder="TinySynth GM"
              />
            </label>

            <div className="flex flex-col gap-1">
              <span className="text-[10px] uppercase tracking-wider text-zinc-400">Sample Rate</span>
              <div className="grid grid-cols-3 gap-1">
                {([22050, 32000, 44100] as const).map((sr) => (
                  <button
                    key={sr}
                    type="button"
                    disabled={isExporting}
                    onClick={() => setSampleRate(sr)}
                    className={`py-1.5 rounded-lg border text-[10px] font-bold transition cursor-pointer tabular-nums ${
                      sampleRate === sr
                        ? 'bg-amber-950/60 border-amber-500/60 text-amber-300'
                        : 'bg-zinc-900 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {sr / 1000}k
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-col gap-1">
              <span className="text-[10px] uppercase tracking-wider text-zinc-400">Voice Mode</span>
              <div className="grid grid-cols-2 gap-1">
                <button
                  type="button"
                  disabled={isExporting}
                  onClick={() => setExportQuality(1)}
                  className={`py-1.5 rounded-lg border text-[10px] font-bold transition cursor-pointer ${
                    exportQuality === 1
                      ? 'bg-cyan-950/60 border-cyan-500/60 text-cyan-300'
                      : 'bg-zinc-900 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  HQ FM
                </button>
                <button
                  type="button"
                  disabled={isExporting}
                  onClick={() => setExportQuality(0)}
                  className={`py-1.5 rounded-lg border text-[10px] font-bold transition cursor-pointer ${
                    exportQuality === 0
                      ? 'bg-cyan-950/60 border-cyan-500/60 text-cyan-300'
                      : 'bg-zinc-900 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  Retro 8-bit
                </button>
              </div>
            </div>

            <div className="flex flex-col gap-2 justify-center pt-2">
              <label className="flex items-center gap-2 text-[11px] text-zinc-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeNoiseFilter}
                  disabled={isExporting}
                  onChange={(e) => setIncludeNoiseFilter(e.target.checked)}
                  className="accent-amber-500"
                />
                <span>Include 3.8kHz Drum HPF</span>
              </label>
              <label className="flex items-center gap-2 text-[11px] text-zinc-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={loopSustained}
                  disabled={isExporting}
                  onChange={(e) => setLoopSustained(e.target.checked)}
                  className="accent-amber-500"
                />
                <span>Loop Sustained Melodic Voices</span>
              </label>
            </div>
          </div>

          {exportProgress && (
            <div className="bg-zinc-900/80 border border-zinc-800 rounded-lg p-2.5 flex flex-col gap-1.5">
              <div className="flex justify-between text-[10px] text-zinc-300">
                <span className="truncate pr-2">{exportProgress.label}</span>
                <span className="tabular-nums text-amber-300 shrink-0">
                  {exportProgress.done}/{exportProgress.total}
                </span>
              </div>
              <div className="w-full h-1.5 bg-zinc-800 rounded-full overflow-hidden">
                <div
                  className="h-full bg-amber-400 transition-all duration-100"
                  style={{
                    width: `${Math.min(100, Math.round((exportProgress.done / Math.max(1, exportProgress.total)) * 100))}%`,
                  }}
                />
              </div>
            </div>
          )}

          {exportStatus && (
            <div
              className={`rounded-lg border px-2.5 py-2 text-[11px] flex items-center gap-2 ${
                exportStatus.type === 'ok'
                  ? 'bg-emerald-950/40 border-emerald-700/50 text-emerald-300'
                  : 'bg-rose-950/40 border-rose-700/50 text-rose-300'
              }`}
            >
              <CheckCircle2 size={13} className="shrink-0" />
              <span>{exportStatus.msg}</span>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              disabled={isExporting}
              onClick={() => void handleBuildAndExportSf2(false)}
              className="flex-1 min-w-[160px] py-2 px-3 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-zinc-950 font-bold text-xs flex items-center justify-center gap-1.5 transition cursor-pointer"
            >
              <Download size={14} />
              {isExporting ? 'Rendering...' : 'Export TinySynth (.sf2)'}
            </button>
            <button
              type="button"
              disabled={isExporting}
              onClick={() => void handleBuildAndExportSf2(true)}
              className="flex-1 min-w-[180px] py-2 px-3 rounded-lg bg-zinc-900 hover:bg-zinc-800 disabled:opacity-50 border border-amber-500/50 text-amber-300 font-bold text-xs flex items-center justify-center gap-1.5 transition cursor-pointer"
            >
              <Upload size={14} />
              Install into SoundFont Banks
            </button>
          </div>

          {config.lastExportMeta && (
            <div className="text-[10px] text-zinc-500 pt-0.5 flex flex-wrap justify-between gap-2 tabular-nums">
              <span>Last export: {config.lastExportMeta.bankName}</span>
              <span>
                {config.lastExportMeta.quality === 1 ? 'HQ FM' : 'Retro'} · {config.lastExportMeta.sampleRate / 1000}kHz ·{' '}
                {(config.lastExportMeta.sizeBytes / (1024 * 1024)).toFixed(2)} MB
              </span>
            </div>
          )}
        </section>

        {/* Global Synthesis & Routing */}
        <section className="bg-zinc-950 border border-zinc-800 rounded-xl p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2 border-b border-zinc-800/80 pb-2.5">
            <div className="flex items-center gap-2">
              <Sliders size={15} className="text-cyan-400" />
              <h3 className="text-xs font-bold uppercase tracking-wider text-zinc-100">
                Global Synthesis & Routing
              </h3>
            </div>
            <span className="text-[10px] text-zinc-500 font-sans tabular-nums">
              {activeTrackerChannelCount} tracker ch enabled
            </span>
          </div>

          {/* Routing mode */}
          <div className="flex flex-col gap-1.5">
            <span className="text-[10px] uppercase tracking-wider text-zinc-400">Routing Mode</span>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5">
              {routingOptions.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => TinySynthBridge.updateConfig({ routingMode: opt.id })}
                  className={`p-2 rounded-lg border text-left transition cursor-pointer ${
                    config.routingMode === opt.id
                      ? 'bg-cyan-950/50 border-cyan-500/60 text-cyan-200'
                      : 'bg-zinc-900/70 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                  }`}
                  title={opt.desc}
                >
                  <div className="text-[10.5px] font-bold">{opt.label}</div>
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-2.5 text-xs">
            {/* Quality */}
            <div className="flex flex-col gap-1">
              <span className="text-[10px] uppercase tracking-wider text-zinc-400">Live Engine Quality</span>
              <div className="grid grid-cols-2 gap-1">
                <button
                  type="button"
                  onClick={() => TinySynthBridge.updateConfig({ quality: 1 })}
                  className={`py-1 rounded border text-[10px] font-bold cursor-pointer ${
                    config.quality === 1
                      ? 'bg-amber-950/60 border-amber-500/60 text-amber-300'
                      : 'bg-zinc-900 border-zinc-800 text-zinc-400'
                  }`}
                >
                  1 · HQ FM
                </button>
                <button
                  type="button"
                  onClick={() => TinySynthBridge.updateConfig({ quality: 0 })}
                  className={`py-1 rounded border text-[10px] font-bold cursor-pointer ${
                    config.quality === 0
                      ? 'bg-amber-950/60 border-amber-500/60 text-amber-300'
                      : 'bg-zinc-900 border-zinc-800 text-zinc-400'
                  }`}
                >
                  0 · Retro
                </button>
              </div>
            </div>

            {/* Polyphony */}
            <label className="flex flex-col gap-1">
              <div className="flex justify-between text-[10px] text-zinc-400">
                <span>Polyphony</span>
                <span className="tabular-nums text-zinc-200">{config.voices} voices</span>
              </div>
              <input
                type="range"
                min={16}
                max={128}
                step={4}
                value={config.voices}
                onChange={(e) => TinySynthBridge.updateConfig({ voices: Number(e.target.value) })}
                className="accent-cyan-400"
              />
            </label>

            {/* Master Vol */}
            <label className="flex flex-col gap-1">
              <div className="flex justify-between text-[10px] text-zinc-400">
                <span>Master Gain</span>
                <span className="tabular-nums text-zinc-200">{Math.round(config.masterVol * 100)}%</span>
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={config.masterVol}
                onChange={(e) => TinySynthBridge.updateConfig({ masterVol: Number(e.target.value) })}
                className="accent-emerald-400"
              />
            </label>

            {/* Release Ratio */}
            <label className="flex flex-col gap-1">
              <div className="flex justify-between text-[10px] text-zinc-400">
                <span>Release Ratio</span>
                <span className="tabular-nums text-zinc-200">{config.releaseRatio.toFixed(1)}x</span>
              </div>
              <input
                type="range"
                min={0.5}
                max={8.0}
                step={0.1}
                value={config.releaseRatio}
                onChange={(e) => TinySynthBridge.updateConfig({ releaseRatio: Number(e.target.value) })}
                className="accent-cyan-400"
              />
            </label>

            {/* Coarse Tune */}
            <label className="flex flex-col gap-1">
              <div className="flex justify-between text-[10px] text-zinc-400">
                <span>Coarse Tune</span>
                <span className="tabular-nums text-zinc-200">
                  {config.masterCoarseTune > 0 ? `+${config.masterCoarseTune}` : config.masterCoarseTune} st
                </span>
              </div>
              <input
                type="range"
                min={-24}
                max={24}
                step={1}
                value={config.masterCoarseTune}
                onChange={(e) => TinySynthBridge.updateConfig({ masterCoarseTune: Number(e.target.value) })}
                className="accent-cyan-400"
              />
            </label>

            {/* Fine Tune */}
            <label className="flex flex-col gap-1">
              <div className="flex justify-between text-[10px] text-zinc-400">
                <span>Fine Tune</span>
                <span className="tabular-nums text-zinc-200">
                  {config.masterFineTune > 0 ? `+${config.masterFineTune}` : config.masterFineTune} ct
                </span>
              </div>
              <input
                type="range"
                min={-100}
                max={100}
                step={1}
                value={config.masterFineTune}
                onChange={(e) => TinySynthBridge.updateConfig({ masterFineTune: Number(e.target.value) })}
                className="accent-cyan-400"
              />
            </label>

            {/* Reverb */}
            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between text-[10px] text-zinc-400">
                <label className="flex items-center gap-1.5 cursor-pointer text-zinc-300">
                  <input
                    type="checkbox"
                    checked={config.reverbEnabled}
                    onChange={(e) => TinySynthBridge.updateConfig({ reverbEnabled: e.target.checked })}
                    className="accent-amber-500"
                  />
                  <span>Reverb Send</span>
                </label>
                <span className="tabular-nums text-zinc-200">{Math.round(config.reverbLev * 100)}%</span>
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                disabled={!config.reverbEnabled}
                value={config.reverbLev}
                onChange={(e) => TinySynthBridge.updateConfig({ reverbLev: Number(e.target.value) })}
                className="accent-amber-400 disabled:opacity-40"
              />
            </div>

            {/* Drum Noise HPF */}
            <div className="flex items-center pt-2">
              <label className="flex items-center gap-2 text-[11px] text-zinc-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={config.noiseFilterEnabled}
                  onChange={(e) => TinySynthBridge.updateConfig({ noiseFilterEnabled: e.target.checked })}
                  className="accent-amber-500"
                />
                <span>Drum Noise 3.8kHz HPF</span>
              </label>
            </div>
          </div>
        </section>
      </div>

      {/* Interactive Audition Strip */}
      <section className="bg-zinc-950 border border-zinc-800 rounded-xl p-3.5 flex flex-col gap-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-zinc-200">
            <Music size={14} className="text-amber-400" />
            <span>Audition Keyboard · Channel {selectedCh + 1}</span>
          </div>
          <div className="flex items-center gap-1 flex-wrap">
            {QUICK_DRUMS.map((d) => (
              <button
                key={d.key}
                type="button"
                onClick={() => handleAudition(d.key, 9)}
                className="px-2 py-1 rounded bg-zinc-900 hover:bg-amber-950/60 border border-zinc-800 hover:border-amber-500/50 text-[10px] text-zinc-300 hover:text-amber-200 cursor-pointer flex items-center gap-1"
              >
                <Drum size={10} />
                {d.label}
              </button>
            ))}
          </div>
        </div>
        <div className="flex gap-1 overflow-x-auto pb-1">
          {AUDITION_KEYS.map((k) => (
            <button
              key={k.note}
              type="button"
              onClick={() => handleAudition(k.note, selectedCh)}
              className={`min-w-[44px] flex-1 h-12 rounded-lg border text-[10px] font-bold transition cursor-pointer ${
                k.sharp
                  ? 'bg-zinc-900 hover:bg-zinc-800 border-zinc-700 text-zinc-300'
                  : 'bg-zinc-200 hover:bg-white border-zinc-400 text-zinc-900'
              }`}
            >
              {k.label}
            </button>
          ))}
        </div>
      </section>

      {/* 16-Channel Mixer & Patch Matrix */}
      <section className="bg-zinc-950 border border-zinc-800 rounded-xl p-4 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2 border-b border-zinc-800/80 pb-2.5">
          <h3 className="text-xs font-bold uppercase tracking-wider text-zinc-100">
            16-Channel Patch & Mixer Matrix
          </h3>
          <button
            type="button"
            onClick={() => TinySynthBridge.resetAllChannels()}
            className="px-2.5 py-1 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[10px] text-zinc-300 font-bold cursor-pointer"
          >
            Reset Channels
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-2.5">
          {chConfigs.map((cc) => {
            const isSelected = selectedCh === cc.channel;
            return (
              <div
                key={cc.channel}
                onClick={() => setSelectedCh(cc.channel)}
                className={`p-2.5 rounded-lg border flex flex-col gap-2 transition cursor-pointer ${
                  isSelected
                    ? 'bg-zinc-900/90 border-amber-500/60'
                    : 'bg-zinc-900/40 border-zinc-800/90 hover:border-zinc-700'
                }`}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="text-[11px] font-bold text-zinc-100 tabular-nums">
                    CH {String(cc.channel + 1).padStart(2, '0')}
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        TinySynthBridge.setChannelConfig(cc.channel, { isDrum: !cc.isDrum });
                      }}
                      className={`px-1.5 py-0.5 rounded border text-[9px] font-bold cursor-pointer ${
                        cc.isDrum
                          ? 'bg-amber-950/60 border-amber-500/60 text-amber-300'
                          : 'bg-zinc-950 border-zinc-700 text-zinc-500'
                      }`}
                    >
                      DRUM
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        TinySynthBridge.setChannelConfig(cc.channel, { mute: !cc.mute });
                      }}
                      className={`p-1 rounded border cursor-pointer ${
                        cc.mute
                          ? 'bg-rose-950/60 border-rose-500/60 text-rose-300'
                          : 'bg-zinc-950 border-zinc-700 text-zinc-400 hover:text-white'
                      }`}
                      title={cc.mute ? 'Unmute channel' : 'Mute channel'}
                    >
                      {cc.mute ? <VolumeX size={11} /> : <Volume2 size={11} />}
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleAudition(cc.isDrum ? 36 : 60, cc.channel);
                      }}
                      className="px-1.5 py-0.5 rounded border border-cyan-700/60 bg-cyan-950/40 text-cyan-300 text-[9px] font-bold cursor-pointer hover:bg-cyan-900/50"
                    >
                      Test
                    </button>
                  </div>
                </div>

                <select
                  value={cc.program}
                  disabled={cc.isDrum}
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) =>
                    TinySynthBridge.setChannelConfig(cc.channel, { program: Number(e.target.value) })
                  }
                  className="bg-zinc-950 border border-zinc-800 rounded px-1.5 py-1 text-[10px] text-zinc-200 disabled:opacity-40 focus:outline-none"
                >
                  {programNames.map((name, idx) => (
                    <option key={idx} value={idx}>
                      {String(idx).padStart(3, '0')} · {name}
                    </option>
                  ))}
                </select>

                <div className="grid grid-cols-2 gap-2 text-[9.5px] text-zinc-400">
                  <label
                    className="flex flex-col gap-0.5"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="flex justify-between tabular-nums">
                      <span>VOL</span>
                      <span className="text-zinc-200">{cc.volume}</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={127}
                      value={cc.volume}
                      onChange={(e) =>
                        TinySynthBridge.setChannelConfig(cc.channel, { volume: Number(e.target.value) })
                      }
                      className="accent-emerald-400"
                    />
                  </label>

                  <label
                    className="flex flex-col gap-0.5"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="flex justify-between tabular-nums">
                      <span>PAN</span>
                      <span className="text-zinc-200">{cc.pan - 64}</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={127}
                      value={cc.pan}
                      onChange={(e) =>
                        TinySynthBridge.setChannelConfig(cc.channel, { pan: Number(e.target.value) })
                      }
                      className="accent-cyan-400"
                    />
                  </label>
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
