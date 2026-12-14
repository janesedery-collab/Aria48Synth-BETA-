import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';

export type ModuleEngineChoice = 'spessasynth' | 'furnace' | 'impulseTracker' | 'famistudio' | 'famitracker';

export type EnginePromptCategory = 'mod_xm' | 'it' | 'midi' | 'ftm' | 'nsf';

interface PendingPromptRequest {
  fileName: string;
  category: EnginePromptCategory;
  resolve: (choice: ModuleEngineChoice | null) => void;
}

type PromptListener = (req: PendingPromptRequest | null) => void;

const listeners = new Set<PromptListener>();
let activeRequest: PendingPromptRequest | null = null;

function notifyPromptListeners() {
  listeners.forEach((fn) => {
    try {
      fn(activeRequest);
    } catch {
      // ignore listener errors
    }
  });
}

export function getExtensionLower(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  return dot >= 0 ? fileName.substring(dot).toLowerCase() : '';
}

export function needsEngineSelectionPrompt(fileName: string): EnginePromptCategory | null {
  const ext = getExtensionLower(fileName);
  if (ext === '.mod' || ext === '.xm') return 'mod_xm';
  if (ext === '.it') return 'it';
  if (ext === '.mid' || ext === '.midi') return 'midi';
  if (ext === '.ftm') return 'ftm';
  if (ext === '.nsf' || ext === '.nsfe') return 'nsf';
  return null;
}

export function requestModuleEngineChoice(fileName: string): Promise<ModuleEngineChoice | null> {
  const category = needsEngineSelectionPrompt(fileName);
  if (!category) {
    const ext = getExtensionLower(fileName);
    if (ext === '.fms' || ext === '.fti') {
      return Promise.resolve('famistudio');
    }
    if (
      ext === '.s3m' ||
      ext === '.fur' ||
      ext === '.dmf' ||
      ext === '.0cc' ||
      ext === '.dnm' ||
      ext === '.eft'
    ) {
      return Promise.resolve('furnace');
    }
    return Promise.resolve('spessasynth');
  }

  // Cancel any stale pending request if a new file arrives
  if (activeRequest) {
    activeRequest.resolve(null);
    activeRequest = null;
  }

  return new Promise<ModuleEngineChoice | null>((resolve) => {
    activeRequest = {
      fileName,
      category,
      resolve,
    };
    notifyPromptListeners();
  });
}

function finishPrompt(choice: ModuleEngineChoice | null) {
  if (!activeRequest) return;
  const req = activeRequest;
  activeRequest = null;
  notifyPromptListeners();
  req.resolve(choice);
}

export const EngineChoiceModalHost: React.FC = () => {
  const [request, setRequest] = useState<PendingPromptRequest | null>(() => activeRequest);

  useEffect(() => {
    const listener: PromptListener = (req) => setRequest(req);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);

  useEffect(() => {
    if (!request) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        finishPrompt(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [request]);

  if (!request) return null;

  const extLabel = getExtensionLower(request.fileName).replace('.', '').toUpperCase();

  let options: Array<{
    id: ModuleEngineChoice;
    title: string;
    subtitle: string;
  }>;

  if (request.category === 'it') {
    options = [
      {
        id: 'impulseTracker',
        title: 'Impulse Tracker',
        subtitle: 'Native IT sample, envelope, NNA, and resonant filter playback engine.',
      },
      {
        id: 'furnace',
        title: 'Furnace',
        subtitle: 'Hardware-accurate DivEngine core with pattern and channel oscilloscope output.',
      },
    ];
  } else if (request.category === 'midi') {
    options = [
      {
        id: 'spessasynth',
        title: 'SpessaSynth',
        subtitle: 'Full General MIDI SoundFont (SF2/SF3/DLS/SFe) synthesis & 16-channel mixer.',
      },
      {
        id: 'famitracker',
        title: 'FamiTracker',
        subtitle: 'Imports MIDI notes into NES 2A03 tracker channels via FamiTracker / Furnace core.',
      },
      {
        id: 'famistudio',
        title: 'FamiStudio',
        subtitle: 'Imports MIDI notes, tempo, and time signatures directly into the FamiStudio NES Deck.',
      },
    ];
  } else if (request.category === 'ftm') {
    options = [
      {
        id: 'famistudio',
        title: 'FamiStudio',
        subtitle: 'Imports FamiTracker binary (.ftm) into FamiStudio NES 2A03 + expansion audio deck.',
      },
      {
        id: 'famitracker',
        title: 'FamiTracker (Furnace Core)',
        subtitle: 'Hardware-accurate DivEngine playback with full FamiTracker effects and pattern grid.',
      },
    ];
  } else if (request.category === 'nsf') {
    options = [
      {
        id: 'famistudio',
        title: 'FamiStudio',
        subtitle: 'Limited NSF/NSFE metadata & track import into the FamiStudio NES Deck.',
      },
      {
        id: 'furnace',
        title: 'Furnace',
        subtitle: 'Hardware-accurate NES chip core playback and pattern view.',
      },
    ];
  } else {
    options = [
      {
        id: 'spessasynth',
        title: 'SpessaSynth',
        subtitle: 'Converts module patterns with embedded PCM samples via SoundFont synthesis.',
      },
      {
        id: 'furnace',
        title: 'Furnace',
        subtitle: 'Hardware-accurate DivEngine core with native Amiga Paula and tracker playback.',
      },
    ];
  }

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="engine-choice-title"
    >
      <div className="w-full max-w-md rounded-xl bg-slate-900 border border-slate-700/80 shadow-2xl p-6 text-slate-100">
        <div className="flex items-start justify-between gap-4 mb-4">
          <div className="min-w-0">
            <h2
              id="engine-choice-title"
              className="text-base font-semibold tracking-tight text-white"
            >
              Choose Playback Engine
            </h2>
            <p className="mt-1 text-xs text-slate-400 truncate" title={request.fileName}>
              {request.fileName} <span aria-hidden="true">·</span> {extLabel} Module
            </p>
          </div>
          <button
            type="button"
            onClick={() => finishPrompt(null)}
            aria-label="Cancel"
            className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
          >
            <X size={16} />
          </button>
        </div>

        <div className="flex flex-col gap-3">
          {options.map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => finishPrompt(opt.id)}
              className="w-full text-left px-4 py-3.5 rounded-lg bg-slate-800/80 hover:bg-slate-800 border border-slate-700 hover:border-cyan-500/70 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400"
            >
              <div className="text-sm font-semibold text-white whitespace-nowrap">
                {opt.title}
              </div>
              <div className="mt-1 text-xs text-slate-400 leading-relaxed">
                {opt.subtitle}
              </div>
            </button>
          ))}
        </div>

        <div className="mt-5 flex justify-end">
          <button
            type="button"
            onClick={() => finishPrompt(null)}
            className="px-4 py-2 text-xs font-medium text-slate-300 hover:text-white bg-slate-800 hover:bg-slate-700 rounded-lg border border-slate-700 transition-colors cursor-pointer whitespace-nowrap"
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
};
