import type { WebScopePreset } from '../engines/webscopeOscilloscope';

export interface LiveTrackerChannelSummary {
  id: number;
  chip?: string;
  soundFontPreset?: string;
  enabled?: boolean;
  mute?: boolean;
  volume?: number;
  pan?: number;
}

export interface LiveTrackerRecorderState {
  songPatterns: any[][];
  currentPatternIndex: number;
  activeRow: number;
  channels: LiveTrackerChannelSummary[];
  bpm: number;
  baseSongBpm?: number;
  trackTitle?: string | null;
  knownDurationSeconds?: number | null;
  isPlaying: boolean;
  loadedAudioBuffer?: AudioBuffer | null;
  loadedMidiBuffer?: ArrayBuffer | null;
  loadedFurBuffer?: ArrayBuffer | null;
  loadedFurFileName?: string | null;
  loadedFtmDiverted?: boolean;
  loadedItBuffer?: ArrayBuffer | null;
  loadedItFileName?: string | null;
  loadedSidBuffer?: ArrayBuffer | null;
  loadedSidFileName?: string | null;
  sidSubtune?: number;
  sidChipOverride?: 'auto' | '6581' | '8580';
  sidClockOverride?: 'auto' | 'pal' | 'ntsc';
  loadedSunVoxBuffer?: ArrayBuffer | null;
  loadedSunVoxFileName?: string | null;
  loadedFamiStudioBuffer?: ArrayBuffer | null;
  loadedFamiStudioFileName?: string | null;
  oscPreset?: WebScopePreset;
  oscAmplifier?: number;
}

let sharedLiveState: LiveTrackerRecorderState = {
  songPatterns: [],
  currentPatternIndex: 0,
  activeRow: 0,
  channels: [],
  bpm: 125,
  baseSongBpm: 125,
  trackTitle: null,
  isPlaying: false,
  loadedAudioBuffer: null,
  loadedMidiBuffer: null,
};

export function setLiveTrackerState(state: LiveTrackerRecorderState): void {
  sharedLiveState = state;
}

export function setLivePlayhead(
  currentPatternIndex: number,
  activeRow: number,
  isPlaying: boolean
): void {
  sharedLiveState.currentPatternIndex = currentPatternIndex;
  sharedLiveState.activeRow = activeRow;
  sharedLiveState.isPlaying = isPlaying;
}

export function getLiveTrackerState(): LiveTrackerRecorderState {
  return sharedLiveState;
}
