import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  FileArchive,
  FolderOpen,
  KeyRound,
  Loader2,
  Music,
  Search,
  X,
} from 'lucide-react';
import type {
  ArchiveMusicCategory,
  ArchiveMusicEntry,
  ArchiveScanResult,
} from '../utils/archiveScanner';

function isArchiveFileName(fileName: string): boolean {
  const lower = (fileName || '').trim().toLowerCase();
  return lower.endsWith('.zip') || lower.endsWith('.rar');
}

function formatEntryBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export interface ArchiveSelectionResult {
  fileName: string;
  buffer: ArrayBuffer;
  archiveName: string;
  archivePath: string;
  category: ArchiveMusicCategory;
  scanResult: ArchiveScanResult;
}

interface PendingArchiveRequest {
  archiveName: string;
  rawBuffer: ArrayBuffer;
  scanResult: ArchiveScanResult;
  resolve: (result: ArchiveSelectionResult | null) => void;
}

type ArchiveModalListener = (req: PendingArchiveRequest | null) => void;

const listeners = new Set<ArchiveModalListener>();
let activeRequest: PendingArchiveRequest | null = null;

function notifyArchiveListeners() {
  listeners.forEach((fn) => {
    try {
      fn(activeRequest);
    } catch {
      // ignore listener errors
    }
  });
}

function finishArchiveRequest(result: ArchiveSelectionResult | null) {
  if (!activeRequest) return;
  const req = activeRequest;
  activeRequest = null;
  notifyArchiveListeners();
  req.resolve(result);
}

function openArchiveModal(
  archiveName: string,
  rawBuffer: ArrayBuffer,
  scanResult: ArchiveScanResult
): Promise<ArchiveSelectionResult | null> {
  if (activeRequest) {
    activeRequest.resolve(null);
    activeRequest = null;
  }

  return new Promise<ArchiveSelectionResult | null>((resolve) => {
    activeRequest = {
      archiveName,
      rawBuffer,
      scanResult,
      resolve,
    };
    notifyArchiveListeners();
  });
}

export async function requestArchiveMusicSelection(
  archiveName: string,
  buffer: ArrayBuffer
): Promise<ArchiveSelectionResult | null> {
  const { scanArchiveFile, extractEntryFromArchive } = await import('../utils/archiveScanner');
  const scanResult = await scanArchiveFile(archiveName, buffer);

  // Fast-path: single unencrypted music/tracker file inside archive -> extract right away
  if (!scanResult.error && scanResult.allMusicEntries.length === 1) {
    const onlyEntry = scanResult.allMusicEntries[0];
    if (!onlyEntry.encrypted) {
      try {
        const extracted = await extractEntryFromArchive(
          archiveName,
          buffer,
          onlyEntry.archivePath
        );
        return {
          fileName: onlyEntry.fileName,
          buffer: extracted,
          archiveName,
          archivePath: onlyEntry.archivePath,
          category: onlyEntry.category,
          scanResult,
        };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Unable to extract archive entry.';
        return openArchiveModal(archiveName, buffer, {
          ...scanResult,
          error: msg,
        });
      }
    }
  }

  return openArchiveModal(archiveName, buffer, scanResult);
}

export interface ResolvedIntakeFile {
  fileName: string;
  buffer: ArrayBuffer;
  fromArchive?: string;
  archivePath?: string;
  scanSummary?: string;
}

export async function resolveArchiveIntake(
  fileName: string,
  buffer: ArrayBuffer
): Promise<ResolvedIntakeFile | null> {
  if (!isArchiveFileName(fileName)) {
    return { fileName, buffer };
  }

  const picked = await requestArchiveMusicSelection(fileName, buffer);
  if (!picked) return null;

  const trackerCount = picked.scanResult.trackerEntries.length;
  const totalPlayable = picked.scanResult.allMusicEntries.length;
  return {
    fileName: picked.fileName,
    buffer: picked.buffer,
    fromArchive: picked.archiveName,
    archivePath: picked.archivePath,
    scanSummary: `${trackerCount} tracker / ${totalPlayable} playable files found in ${picked.archiveName}`,
  };
}

const CATEGORY_BADGE_CLASS: Record<ArchiveMusicCategory, string> = {
  tracker: 'bg-cyan-950/80 border-cyan-500/50 text-cyan-300',
  midi: 'bg-indigo-950/80 border-indigo-500/50 text-indigo-300',
  soundfont: 'bg-emerald-950/80 border-emerald-500/50 text-emerald-300',
  preset: 'bg-amber-950/80 border-amber-500/50 text-amber-300',
  audio: 'bg-zinc-900 border-zinc-600/60 text-zinc-300',
};

const CATEGORY_SECTION_LABEL: Record<ArchiveMusicCategory, string> = {
  tracker: 'Tracker Modules & Chiptunes',
  midi: 'MIDI Sequences',
  soundfont: 'SoundFont Banks',
  preset: 'Chip Instruments & Samples',
  audio: 'Audio Files',
};

export const ArchivePickerModalHost: React.FC = () => {
  const [request, setRequest] = useState<PendingArchiveRequest | null>(() => activeRequest);
  const [searchQuery, setSearchQuery] = useState('');
  const [password, setPassword] = useState('');
  const [extractingPath, setExtractingPath] = useState<string | null>(null);
  const [extractError, setExtractError] = useState<string | null>(null);
  const [rescanning, setRescanning] = useState(false);

  useEffect(() => {
    const listener: ArchiveModalListener = (req) => {
      setRequest(req);
      setSearchQuery('');
      setPassword('');
      setExtractingPath(null);
      setExtractError(req?.scanResult.error || null);
      setRescanning(false);
    };
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);

  useEffect(() => {
    if (!request) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !extractingPath) {
        e.preventDefault();
        finishArchiveRequest(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [request, extractingPath]);

  const scan = request?.scanResult ?? null;

  const filteredEntries = useMemo(() => {
    if (!scan) return [];
    const q = searchQuery.trim().toLowerCase();
    if (!q) return scan.allMusicEntries;
    return scan.allMusicEntries.filter(
      (entry) =>
        entry.fileName.toLowerCase().includes(q) ||
        entry.archivePath.toLowerCase().includes(q) ||
        entry.formatLabel.toLowerCase().includes(q)
    );
  }, [scan, searchQuery]);

  if (!request || !scan) return null;

  const hasPasswordPrompt =
    scan.archiveType === 'rar' &&
    (scan.headerEncrypted || scan.encryptedEntriesCount > 0);

  const handleUnlockRarHeaders = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!request || !password || rescanning) return;
    setRescanning(true);
    setExtractError(null);
    try {
      const { scanArchiveFile } = await import('../utils/archiveScanner');
      const nextScan = await scanArchiveFile(request.archiveName, request.rawBuffer, {
        password,
      });
      if (activeRequest) {
        activeRequest = {
          ...activeRequest,
          scanResult: nextScan,
        };
        setRequest({ ...activeRequest });
      }
      if (nextScan.error) {
        setExtractError(nextScan.error);
      }
    } catch (err: unknown) {
      setExtractError(err instanceof Error ? err.message : 'Unable to unlock RAR archive.');
    } finally {
      setRescanning(false);
    }
  };

  const handleSelectEntry = async (entry: ArchiveMusicEntry) => {
    if (!request || extractingPath) return;
    setExtractingPath(entry.archivePath);
    setExtractError(null);
    try {
      const { extractEntryFromArchive } = await import('../utils/archiveScanner');
      const buffer = await extractEntryFromArchive(
        request.archiveName,
        request.rawBuffer,
        entry.archivePath,
        password ? { password } : undefined
      );
      finishArchiveRequest({
        fileName: entry.fileName,
        buffer,
        archiveName: request.archiveName,
        archivePath: entry.archivePath,
        category: entry.category,
        scanResult: scan,
      });
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : `Failed extracting "${entry.fileName}".`;
      setExtractError(message);
      setExtractingPath(null);
    }
  };

  const grouped: Array<{
    category: ArchiveMusicCategory;
    items: ArchiveMusicEntry[];
  }> = [];
  const order: ArchiveMusicCategory[] = ['tracker', 'midi', 'soundfont', 'preset', 'audio'];
  for (const cat of order) {
    const items = filteredEntries.filter((item) => item.category === cat);
    if (items.length > 0) {
      grouped.push({ category: cat, items });
    }
  }

  return (
    <div
      className="fixed inset-0 z-[105] flex items-center justify-center bg-black/80 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="archive-picker-title"
    >
      <div className="w-full max-w-xl max-h-[85vh] flex flex-col rounded-xl bg-slate-900 border border-slate-700/80 shadow-2xl text-slate-100 overflow-hidden">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 px-5 py-4 border-b border-slate-800 bg-slate-950/60">
          <div className="min-w-0 flex items-start gap-3">
            <div className="p-2 rounded-lg bg-cyan-950/60 border border-cyan-700/40 text-cyan-400 shrink-0 mt-0.5">
              <FileArchive size={18} />
            </div>
            <div className="min-w-0">
              <h2
                id="archive-picker-title"
                className="text-sm font-semibold tracking-tight text-white truncate"
                title={request.archiveName}
              >
                {request.archiveName}
              </h2>
              <p className="mt-1 text-xs text-slate-400">
                {scan.archiveType.toUpperCase()} archive · {scan.trackerEntries.length} tracker{' '}
                {scan.trackerEntries.length === 1 ? 'file' : 'files'}
                {scan.otherMusicEntries.length > 0
                  ? ` · ${scan.otherMusicEntries.length} other audio`
                  : ''}
                {scan.totalScannedEntries > 0
                  ? ` · ${scan.totalScannedEntries} scanned`
                  : ''}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={Boolean(extractingPath)}
            onClick={() => finishArchiveRequest(null)}
            aria-label="Close archive scanner"
            className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer shrink-0 disabled:opacity-40"
          >
            <X size={16} />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto flex-1 space-y-4">
          {extractError && (
            <div className="p-3 rounded-lg bg-red-950/40 border border-red-700/50 text-red-300 text-xs flex items-start gap-2.5">
              <AlertCircle size={15} className="shrink-0 mt-0.5 text-red-400" />
              <div className="min-w-0 break-words">{extractError}</div>
            </div>
          )}

          {hasPasswordPrompt && (
            <form
              onSubmit={handleUnlockRarHeaders}
              className="p-3 rounded-lg bg-slate-950/70 border border-slate-800 flex items-center gap-2"
            >
              <KeyRound size={14} className="text-amber-400 shrink-0" />
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter RAR archive password..."
                className="flex-1 bg-slate-900 border border-slate-700 rounded px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-cyan-500"
              />
              {scan.headerEncrypted && (
                <button
                  type="submit"
                  disabled={!password || rescanning}
                  className="px-3 py-1.5 rounded bg-cyan-600 hover:bg-cyan-500 disabled:opacity-40 text-xs font-semibold text-white transition-colors cursor-pointer whitespace-nowrap"
                >
                  {rescanning ? 'Checking...' : 'Unlock'}
                </button>
              )}
            </form>
          )}

          {scan.allMusicEntries.length === 0 ? (
            <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-5 text-center space-y-3">
              <div className="mx-auto w-10 h-10 rounded-full bg-slate-800/80 flex items-center justify-center text-slate-400">
                <FolderOpen size={18} />
              </div>
              <div>
                <div className="text-sm font-semibold text-white">
                  No tracker or music files found
                </div>
                <p className="mt-1 text-xs text-slate-400 leading-relaxed">
                  {scan.totalScannedEntries > 0
                    ? `Checked ${scan.totalScannedEntries} ${scan.totalScannedEntries === 1 ? 'file' : 'files'} inside this ${scan.archiveType.toUpperCase()} archive, and none matched supported tracker, chiptune, MIDI, or SoundFont formats.`
                    : `No playable files were found inside this ${scan.archiveType.toUpperCase()} archive.`}
                </p>
              </div>
              {scan.skippedSampleNames.length > 0 && (
                <div className="pt-2 border-t border-slate-800/80 text-left">
                  <div className="text-[11px] font-medium text-slate-400 mb-1.5">
                    Files found inside archive:
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {scan.skippedSampleNames.map((name, i) => (
                      <span
                        key={`${name}-${i}`}
                        className="px-2 py-0.5 rounded bg-slate-800/80 border border-slate-700/70 text-[11px] font-mono text-slate-300 truncate max-w-[200px]"
                        title={name}
                      >
                        {name}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <>
              {scan.allMusicEntries.length > 8 && (
                <div className="relative">
                  <Search
                    size={14}
                    className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500"
                  />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Filter files inside archive..."
                    className="w-full bg-slate-950 border border-slate-700/80 rounded-lg pl-8 pr-3 py-2 text-xs text-white focus:outline-none focus:border-cyan-500"
                  />
                </div>
              )}

              {filteredEntries.length === 0 ? (
                <div className="py-6 text-center text-xs text-slate-400">
                  No archive entries match "{searchQuery}".
                </div>
              ) : (
                <div className="space-y-4">
                  {grouped.map((group) => (
                    <div key={group.category} className="space-y-2">
                      <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                        <span>{CATEGORY_SECTION_LABEL[group.category]}</span>
                        <span className="font-mono text-slate-500">{group.items.length}</span>
                      </div>
                      <div className="space-y-1.5">
                        {group.items.map((entry) => {
                          const isBusy = extractingPath === entry.archivePath;
                          return (
                            <button
                              key={entry.archivePath}
                              type="button"
                              disabled={Boolean(extractingPath)}
                              onClick={() => handleSelectEntry(entry)}
                              className="w-full flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-lg bg-slate-800/70 hover:bg-slate-800 border border-slate-700/80 hover:border-cyan-500/70 transition-colors text-left cursor-pointer disabled:opacity-60"
                            >
                              <div className="flex items-center gap-3 min-w-0 flex-1">
                                <span
                                  className={`px-2 py-0.5 rounded border text-[10px] font-mono font-bold shrink-0 ${CATEGORY_BADGE_CLASS[entry.category]}`}
                                >
                                  {entry.formatLabel}
                                </span>
                                <div className="min-w-0 flex-1">
                                  <div className="text-xs font-semibold text-white truncate flex items-center gap-1.5">
                                    <Music size={12} className="text-slate-400 shrink-0" />
                                    <span className="truncate">{entry.fileName}</span>
                                    {entry.encrypted && (
                                      <span title="Encrypted entry" className="inline-flex shrink-0">
                                        <KeyRound size={11} className="text-amber-400" />
                                      </span>
                                    )}
                                  </div>
                                  {entry.folderPath && (
                                    <div
                                      className="text-[11px] font-mono text-slate-400 truncate mt-0.5"
                                      title={entry.archivePath}
                                    >
                                      {entry.folderPath}/
                                    </div>
                                  )}
                                </div>
                              </div>
                              <div className="flex items-center gap-2 shrink-0 text-[11px] font-mono text-slate-400">
                                <span>{formatEntryBytes(entry.size)}</span>
                                {isBusy && (
                                  <Loader2 size={14} className="animate-spin text-cyan-400" />
                                )}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-slate-800 bg-slate-950/60 flex items-center justify-between gap-3">
          <span className="text-[11px] text-slate-500">
            {scan.allMusicEntries.length > 0
              ? 'Select a file to extract and load only that track.'
              : 'Supported archives: .zip and .rar'}
          </span>
          <button
            type="button"
            disabled={Boolean(extractingPath)}
            onClick={() => finishArchiveRequest(null)}
            className="px-4 py-1.5 text-xs font-medium text-slate-300 hover:text-white bg-slate-800 hover:bg-slate-700 rounded-lg border border-slate-700 transition-colors cursor-pointer whitespace-nowrap disabled:opacity-40"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
