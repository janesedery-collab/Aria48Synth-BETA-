import React, { useEffect, useRef } from 'react';
import { ChevronUp, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';

interface FrameOrderMatrixProps {
  /** Number of frames / patterns in the song */
  frameCount: number;
  /** Currently active frame / pattern index (0-based) */
  currentFrame: number;
  /** Called when the user selects/jumps to a frame index */
  onSelectFrame: (frameIndex: number) => void;
  /** Optional channel count to display pattern ID columns for */
  channelCount?: number;
  /** Optional per-frame, per-channel pattern ID matrix (hex byte values) */
  matrix?: number[][];
  /** Currently selected column index for highlight styling */
  selectedChannel?: number;
  onSelectChannel?: (chIdx: number) => void;
  /** Compact height mode for docked toolbar display */
  className?: string;
}

const toHex = (n: number) => Math.max(0, Math.min(255, n)).toString(16).toUpperCase().padStart(2, '0');

export default function FrameOrderMatrix({
  frameCount,
  currentFrame,
  onSelectFrame,
  channelCount = 5,
  matrix,
  selectedChannel = 0,
  onSelectChannel,
  className = '',
}: FrameOrderMatrixProps) {
  const safeCount = Math.max(1, frameCount);
  const safeChCount = Math.max(1, Math.min(16, channelCount));
  const listRef = useRef<HTMLDivElement>(null);
  const hScrollRef = useRef<HTMLDivElement>(null);
  const activeRowRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const el = activeRowRef.current;
    if (el && listRef.current) {
      el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, [currentFrame]);

  const scrollHorizontal = (delta: number) => {
    hScrollRef.current?.scrollBy({ left: delta, behavior: 'smooth' });
  };

  const rows = Array.from({ length: safeCount }, (_, frameIdx) => {
    const cols = matrix?.[frameIdx]
      ? matrix[frameIdx].slice(0, safeChCount)
      : Array.from({ length: safeChCount }, (_, chIdx) => (frameIdx + chIdx) % safeCount);
    return { frameIdx, cols };
  });

  return (
    <div
      className={`bg-black/80 border border-zinc-800 rounded-lg font-mono text-[11px] flex flex-col overflow-hidden select-none shadow-inner ${className}`}
      aria-label="Frame Order Matrix"
    >
      {/* Top compact header */}
      <div className="flex items-center justify-between px-2 py-1 border-b border-zinc-800/80 bg-zinc-950/90 text-[9px] uppercase tracking-wider text-zinc-500">
        <span>Frame Matrix</span>
        <span className="text-cyan-400 font-bold tabular-nums">
          {toHex(currentFrame)} / {toHex(safeCount - 1)}
        </span>
      </div>

      {/* Main grid + vertical stepper column */}
      <div className="flex flex-1 min-h-0">
        <div
          ref={hScrollRef}
          className="flex-1 overflow-x-auto overflow-y-hidden"
        >
          <div
            ref={listRef}
            className="h-full max-h-[156px] overflow-y-auto px-1 py-0.5 space-y-0.5 min-w-max"
          >
            {rows.map(({ frameIdx, cols }) => {
              const isActive = frameIdx === currentFrame;
              return (
                <button
                  key={frameIdx}
                  ref={isActive ? activeRowRef : null}
                  type="button"
                  onClick={() => onSelectFrame(frameIdx)}
                  className={`w-full flex items-center gap-0.5 px-1 py-[1px] rounded transition-colors cursor-pointer text-left ${
                    isActive
                      ? 'bg-zinc-900/95 border border-cyan-500/70 shadow-[0_0_8px_rgba(34,211,238,0.18)]'
                      : 'border border-transparent hover:bg-zinc-900/50'
                  }`}
                >
                  {/* Hex frame index column (FamiTracker style blue/cyan) */}
                  <span
                    className={`w-6 pr-1.5 mr-1 text-right border-r border-zinc-800 tabular-nums font-bold ${
                      isActive ? 'text-cyan-300' : 'text-sky-400/80'
                    }`}
                  >
                    {toHex(frameIdx)}
                  </span>

                  {/* Per-channel hex pattern ID cells */}
                  <div className="flex items-center gap-1">
                    {cols.map((patId, chIdx) => {
                      const isSelCell = isActive && chIdx === selectedChannel;
                      return (
                        <span
                          key={chIdx}
                          onClick={(e) => {
                            if (onSelectChannel) {
                              e.stopPropagation();
                              onSelectFrame(frameIdx);
                              onSelectChannel(chIdx);
                            }
                          }}
                          className={`w-6 text-center rounded-[2px] tabular-nums ${
                            isSelCell
                              ? 'bg-zinc-700/90 text-white font-bold'
                              : isActive
                                ? 'text-zinc-100'
                                : patId === 0
                                  ? 'text-zinc-500'
                                  : 'text-zinc-300'
                          }`}
                        >
                          {toHex(patId)}
                        </span>
                      );
                    })}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Vertical prev/next frame buttons */}
        <div className="flex flex-col justify-between border-l border-zinc-800/80 bg-zinc-950/90 w-5 shrink-0">
          <button
            type="button"
            onClick={() => onSelectFrame(Math.max(0, currentFrame - 1))}
            disabled={currentFrame <= 0}
            className="flex-1 flex items-center justify-center text-zinc-400 hover:text-cyan-300 hover:bg-zinc-900 disabled:opacity-30 cursor-pointer"
            title="Previous frame"
          >
            <ChevronUp size={11} />
          </button>
          <button
            type="button"
            onClick={() => onSelectFrame(Math.min(safeCount - 1, currentFrame + 1))}
            disabled={currentFrame >= safeCount - 1}
            className="flex-1 flex items-center justify-center border-t border-zinc-800/80 text-zinc-400 hover:text-cyan-300 hover:bg-zinc-900 disabled:opacity-30 cursor-pointer"
            title="Next frame"
          >
            <ChevronDown size={11} />
          </button>
        </div>
      </div>

      {/* Horizontal scroll stepper bar */}
      <div className="flex items-center justify-between border-t border-zinc-800/80 bg-zinc-950/90 h-4 px-0.5 shrink-0">
        <button
          type="button"
          onClick={() => scrollHorizontal(-48)}
          className="w-4 h-3.5 flex items-center justify-center text-zinc-400 hover:text-cyan-300 hover:bg-zinc-900 rounded cursor-pointer"
          title="Scroll channels left"
        >
          <ChevronLeft size={10} />
        </button>
        <div className="flex-1 h-[2px] mx-1 bg-zinc-800 rounded-full" />
        <button
          type="button"
          onClick={() => scrollHorizontal(48)}
          className="w-4 h-3.5 flex items-center justify-center text-zinc-400 hover:text-cyan-300 hover:bg-zinc-900 rounded cursor-pointer"
          title="Scroll channels right"
        >
          <ChevronRight size={10} />
        </button>
      </div>
    </div>
  );
}
