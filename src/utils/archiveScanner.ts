import { unzip, unzipSync } from 'fflate';
import { createExtractorFromData } from 'node-unrar-js/esm';
import { isSoundFontFileName } from '../engines/spressasynthCore';

export type ArchiveKind = 'zip' | 'rar';

export type ArchiveMusicCategory = 'tracker' | 'midi' | 'preset' | 'soundfont' | 'audio';

export interface ArchiveMusicEntry {
  archivePath: string;
  fileName: string;
  originalBaseName: string;
  folderPath: string;
  extension: string;
  formatLabel: string;
  category: ArchiveMusicCategory;
  size: number;
  compressedSize: number;
  encrypted: boolean;
}

export interface ArchiveScanResult {
  archiveName: string;
  archiveType: ArchiveKind;
  totalScannedEntries: number;
  trackerEntries: ArchiveMusicEntry[];
  otherMusicEntries: ArchiveMusicEntry[];
  allMusicEntries: ArchiveMusicEntry[];
  skippedSampleNames: string[];
  encryptedEntriesCount: number;
  headerEncrypted?: boolean;
  error?: string;
}

export interface ArchiveExtractorOptions {
  wasmBinary?: ArrayBuffer;
  password?: string;
}

const MAX_EXTRACT_BYTES = 96 * 1024 * 1024; // 96 MB memory safety cap per extracted entry

const TRACKER_EXTENSIONS = new Set([
  '.fur',
  '.ftm',
  '.0cc',
  '.dnm',
  '.eft',
  '.mod',
  '.xm',
  '.s3m',
  '.it',
  '.dmf',
  '.sunvox',
  '.sunsynth',
  '.sid',
  '.mus',
  '.str',
  '.nsf',
  '.nsfe',
  '.gbs',
  '.vgm',
  '.vgz',
  '.spc',
]);

const AMIGA_PREFIX_EXTS = new Set([
  'mod',
  'xm',
  's3m',
  'it',
  'fur',
  'ftm',
  'sid',
]);

const MIDI_EXTENSIONS = new Set(['.mid', '.midi', '.kar', '.rmi', '.xmf']);
const PRESET_EXTENSIONS = new Set(['.fui', '.fuw', '.dmp', '.opm', '.dmc', '.brr']);
const AUDIO_EXTENSIONS = new Set(['.wav', '.mp3', '.ogg', '.flac']);

let cachedUnrarWasmBinary: ArrayBuffer | null = null;
let cachedUnrarWasmPromise: Promise<ArrayBuffer> | null = null;

async function loadUnrarWasmBinary(override?: ArrayBuffer): Promise<ArrayBuffer> {
  if (override) return override;
  if (cachedUnrarWasmBinary) return cachedUnrarWasmBinary;
  if (cachedUnrarWasmPromise) return cachedUnrarWasmPromise;

  cachedUnrarWasmPromise = (async () => {
    const mod = await import('node-unrar-js/esm/js/unrar.wasm?url');
    const wasmUrl = (mod as { default?: string }).default || (mod as unknown as string);
    const res = await fetch(wasmUrl);
    if (!res.ok) {
      throw new Error(`Failed loading unrar.wasm (${res.status})`);
    }
    const buf = await res.arrayBuffer();
    cachedUnrarWasmBinary = buf;
    return buf;
  })().catch((err) => {
    cachedUnrarWasmPromise = null;
    throw err;
  });

  return cachedUnrarWasmPromise;
}

export function isArchiveFileName(fileName: string): boolean {
  const lower = (fileName || '').trim().toLowerCase();
  return lower.endsWith('.zip') || lower.endsWith('.rar');
}

export function detectArchiveType(fileName: string, buffer?: ArrayBuffer): ArchiveKind | null {
  if (buffer && buffer.byteLength >= 4) {
    const bytes = new Uint8Array(buffer, 0, Math.min(8, buffer.byteLength));
    // ZIP signatures: PK\x03\x04 (local), PK\x05\x06 (empty/EOCD), PK\x01\x02
    if (
      bytes[0] === 0x50 &&
      bytes[1] === 0x4b &&
      ((bytes[2] === 0x03 && bytes[3] === 0x04) ||
        (bytes[2] === 0x05 && bytes[3] === 0x06) ||
        (bytes[2] === 0x01 && bytes[3] === 0x02))
    ) {
      return 'zip';
    }
    // RAR4 / RAR5 signatures: "Rar!\x1A\x07\x00" or "Rar!\x1A\x07\x01\x00"
    if (
      bytes.length >= 6 &&
      bytes[0] === 0x52 &&
      bytes[1] === 0x61 &&
      bytes[2] === 0x72 &&
      bytes[3] === 0x21 &&
      bytes[4] === 0x1a &&
      bytes[5] === 0x07
    ) {
      return 'rar';
    }
  }

  const lower = (fileName || '').trim().toLowerCase();
  if (lower.endsWith('.zip')) return 'zip';
  if (lower.endsWith('.rar')) return 'rar';
  return null;
}

function shouldSkipSystemOrUnsafePath(rawPath: string, isDirectory?: boolean): boolean {
  if (!rawPath) return true;
  if (isDirectory || rawPath.endsWith('/') || rawPath.endsWith('\\')) return true;

  const normalized = rawPath.replace(/\\/g, '/');
  const segments = normalized.split('/').filter(Boolean);
  if (segments.length === 0) return true;
  if (segments.some((seg) => seg === '..')) return true;
  if (segments.some((seg) => seg.toUpperCase() === '__MACOSX')) return true;

  const baseName = segments[segments.length - 1];
  const lowerBase = baseName.toLowerCase();
  if (!baseName || baseName.startsWith('._')) return true;
  if (lowerBase === '.ds_store' || lowerBase === 'thumbs.db' || lowerBase === 'desktop.ini') {
    return true;
  }
  return false;
}

function isKnownMusicExtension(ext: string): boolean {
  return (
    TRACKER_EXTENSIONS.has(ext) ||
    MIDI_EXTENSIONS.has(ext) ||
    PRESET_EXTENSIONS.has(ext) ||
    AUDIO_EXTENSIONS.has(ext) ||
    isSoundFontFileName(`x${ext}`)
  );
}

const NON_MUSIC_TRAILING_EXTS = new Set([
  '.txt',
  '.nfo',
  '.diz',
  '.doc',
  '.md',
  '.pdf',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.exe',
  '.dll',
  '.bat',
  '.sh',
  '.zip',
  '.rar',
  '.7z',
  '.tar',
  '.gz',
]);

function normalizePlayableBaseName(baseName: string): {
  fileName: string;
  extension: string;
} {
  const lastDotIdx = baseName.lastIndexOf('.');
  const suffixExt =
    lastDotIdx > 0 && lastDotIdx < baseName.length - 1
      ? baseName.substring(lastDotIdx).toLowerCase()
      : '';

  if (suffixExt && isKnownMusicExtension(suffixExt)) {
    return { fileName: baseName, extension: suffixExt };
  }

  // Handle classic Amiga / Aminet prefixed modules like "mod.axelf" or "xm.space"
  const firstDotIdx = baseName.indexOf('.');
  if (
    firstDotIdx > 0 &&
    firstDotIdx < baseName.length - 1 &&
    !NON_MUSIC_TRAILING_EXTS.has(suffixExt)
  ) {
    const prefix = baseName.substring(0, firstDotIdx).toLowerCase();
    const rest = baseName.substring(firstDotIdx + 1).trim();
    if (AMIGA_PREFIX_EXTS.has(prefix) && rest.length > 0) {
      const ext = `.${prefix}`;
      return {
        fileName: `${rest}${ext}`,
        extension: ext,
      };
    }
  }

  if (suffixExt) {
    return {
      fileName: baseName,
      extension: suffixExt,
    };
  }

  return { fileName: baseName, extension: '' };
}

export function classifyMusicFileName(
  rawPath: string
): Omit<ArchiveMusicEntry, 'size' | 'compressedSize' | 'encrypted'> | null {
  if (shouldSkipSystemOrUnsafePath(rawPath)) return null;

  const normalized = rawPath.replace(/\\/g, '/');
  const lastSlash = normalized.lastIndexOf('/');
  const originalBaseName = lastSlash >= 0 ? normalized.substring(lastSlash + 1) : normalized;
  const folderPath = lastSlash >= 0 ? normalized.substring(0, lastSlash) : '';

  const { fileName, extension } = normalizePlayableBaseName(originalBaseName);
  if (!extension) return null;

  let category: ArchiveMusicCategory | null = null;
  if (TRACKER_EXTENSIONS.has(extension)) {
    category = 'tracker';
  } else if (MIDI_EXTENSIONS.has(extension)) {
    category = 'midi';
  } else if (PRESET_EXTENSIONS.has(extension)) {
    category = 'preset';
  } else if (isSoundFontFileName(fileName)) {
    category = 'soundfont';
  } else if (AUDIO_EXTENSIONS.has(extension)) {
    category = 'audio';
  }

  if (!category) return null;

  return {
    archivePath: rawPath,
    fileName,
    originalBaseName,
    folderPath,
    extension,
    formatLabel: extension.slice(1).toUpperCase(),
    category,
  };
}

const CATEGORY_SORT_ORDER: Record<ArchiveMusicCategory, number> = {
  tracker: 0,
  midi: 1,
  soundfont: 2,
  preset: 3,
  audio: 4,
};

function sortMusicEntries(entries: ArchiveMusicEntry[]): ArchiveMusicEntry[] {
  return [...entries].sort((a, b) => {
    const catDiff = CATEGORY_SORT_ORDER[a.category] - CATEGORY_SORT_ORDER[b.category];
    if (catDiff !== 0) return catDiff;
    return a.archivePath.localeCompare(b.archivePath);
  });
}

function toExactArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength) {
    return bytes.buffer as ArrayBuffer;
  }
  return bytes.slice().buffer;
}

function scanZipArchive(archiveName: string, buffer: ArrayBuffer): ArchiveScanResult {
  const bytes = new Uint8Array(buffer);
  const trackerEntries: ArchiveMusicEntry[] = [];
  const otherMusicEntries: ArchiveMusicEntry[] = [];
  const skippedSampleNames: string[] = [];
  let totalScannedEntries = 0;
  let encryptedEntriesCount = 0;

  try {
    unzipSync(bytes, {
      filter: (info) => {
        if (shouldSkipSystemOrUnsafePath(info.name)) {
          return false;
        }
        totalScannedEntries++;
        const isWinZipAes = info.compression === 99;
        if (isWinZipAes) encryptedEntriesCount++;

        const classified = classifyMusicFileName(info.name);
        if (classified) {
          const entry: ArchiveMusicEntry = {
            ...classified,
            size: typeof info.originalSize === 'number' ? info.originalSize : info.size || 0,
            compressedSize: info.size || 0,
            encrypted: isWinZipAes,
          };
          if (entry.category === 'tracker') {
            trackerEntries.push(entry);
          } else {
            otherMusicEntries.push(entry);
          }
        } else if (skippedSampleNames.length < 12) {
          const base = info.name.replace(/\\/g, '/').split('/').pop() || info.name;
          skippedSampleNames.push(base);
        }
        return false; // Header-only pass: never allocate or decompress during scan
      },
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unable to read ZIP archive.';
    return {
      archiveName,
      archiveType: 'zip',
      totalScannedEntries,
      trackerEntries: [],
      otherMusicEntries: [],
      allMusicEntries: [],
      skippedSampleNames,
      encryptedEntriesCount,
      error: `ZIP archive could not be read: ${message}`,
    };
  }

  const allMusicEntries = sortMusicEntries([...trackerEntries, ...otherMusicEntries]);
  return {
    archiveName,
    archiveType: 'zip',
    totalScannedEntries,
    trackerEntries: sortMusicEntries(trackerEntries),
    otherMusicEntries: sortMusicEntries(otherMusicEntries),
    allMusicEntries,
    skippedSampleNames,
    encryptedEntriesCount,
  };
}

async function scanRarArchive(
  archiveName: string,
  buffer: ArrayBuffer,
  opts?: ArchiveExtractorOptions
): Promise<ArchiveScanResult> {
  const trackerEntries: ArchiveMusicEntry[] = [];
  const otherMusicEntries: ArchiveMusicEntry[] = [];
  const skippedSampleNames: string[] = [];
  let totalScannedEntries = 0;
  let encryptedEntriesCount = 0;
  let headerEncrypted = false;

  try {
    const wasmBinary = await loadUnrarWasmBinary(opts?.wasmBinary);
    const extractor = await createExtractorFromData({
      wasmBinary,
      data: buffer,
      password: opts?.password,
    });

    const list = extractor.getFileList();
    headerEncrypted = Boolean(list.arcHeader?.flags?.headerEncrypted);

    for (const hdr of list.fileHeaders) {
      if (shouldSkipSystemOrUnsafePath(hdr.name, hdr.flags?.directory)) {
        continue;
      }
      totalScannedEntries++;
      const encrypted = Boolean(hdr.flags?.encrypted);
      if (encrypted) encryptedEntriesCount++;

      const classified = classifyMusicFileName(hdr.name);
      if (classified) {
        const entry: ArchiveMusicEntry = {
          ...classified,
          size: hdr.unpSize || 0,
          compressedSize: hdr.packSize || 0,
          encrypted,
        };
        if (entry.category === 'tracker') {
          trackerEntries.push(entry);
        } else {
          otherMusicEntries.push(entry);
        }
      } else if (skippedSampleNames.length < 12) {
        const base = hdr.name.replace(/\\/g, '/').split('/').pop() || hdr.name;
        skippedSampleNames.push(base);
      }
    }
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unable to read RAR archive.';
    const lowerMsg = message.toLowerCase();
    const friendlyError =
      headerEncrypted || lowerMsg.includes('password')
        ? 'This RAR archive has encrypted headers and requires a password.'
        : `RAR archive could not be read: ${message}`;
    return {
      archiveName,
      archiveType: 'rar',
      totalScannedEntries,
      trackerEntries: [],
      otherMusicEntries: [],
      allMusicEntries: [],
      skippedSampleNames,
      encryptedEntriesCount,
      headerEncrypted,
      error: friendlyError,
    };
  }

  const allMusicEntries = sortMusicEntries([...trackerEntries, ...otherMusicEntries]);
  return {
    archiveName,
    archiveType: 'rar',
    totalScannedEntries,
    trackerEntries: sortMusicEntries(trackerEntries),
    otherMusicEntries: sortMusicEntries(otherMusicEntries),
    allMusicEntries,
    skippedSampleNames,
    encryptedEntriesCount,
    headerEncrypted,
  };
}

export async function scanArchiveFile(
  archiveName: string,
  buffer: ArrayBuffer,
  opts?: ArchiveExtractorOptions
): Promise<ArchiveScanResult> {
  const kind = detectArchiveType(archiveName, buffer);
  if (kind === 'zip') {
    return scanZipArchive(archiveName, buffer);
  }
  if (kind === 'rar') {
    return scanRarArchive(archiveName, buffer, opts);
  }
  return {
    archiveName,
    archiveType: archiveName.toLowerCase().endsWith('.rar') ? 'rar' : 'zip',
    totalScannedEntries: 0,
    trackerEntries: [],
    otherMusicEntries: [],
    allMusicEntries: [],
    skippedSampleNames: [],
    encryptedEntriesCount: 0,
    error: `Unsupported or unrecognized archive format for "${archiveName}".`,
  };
}

function extractZipEntry(
  buffer: ArrayBuffer,
  archivePath: string
): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const bytes = new Uint8Array(buffer);
    let matched = false;
    let oversizeBytes: number | null = null;

    unzip(
      bytes,
      {
        filter: (info) => {
          if (info.name !== archivePath) return false;
          matched = true;
          const expectedSize = info.originalSize || info.size || 0;
          if (expectedSize > MAX_EXTRACT_BYTES) {
            oversizeBytes = expectedSize;
            return false;
          }
          return true;
        },
      },
      (err, files) => {
        if (oversizeBytes !== null) {
          reject(
            new Error(
              `Entry "${archivePath}" is ${(oversizeBytes / (1024 * 1024)).toFixed(1)} MB, exceeding the 96 MB safety limit.`
            )
          );
          return;
        }
        if (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (msg.toLowerCase().includes('unknown compression type')) {
            reject(
              new Error(
                `Cannot extract "${archivePath}": unsupported compression or password-protected ZIP entry.`
              )
            );
            return;
          }
          reject(new Error(`ZIP extraction failed for "${archivePath}": ${msg}`));
          return;
        }
        const extracted = files?.[archivePath];
        if (!matched || !extracted) {
          reject(new Error(`File "${archivePath}" was not found inside ZIP archive.`));
          return;
        }
        resolve(toExactArrayBuffer(extracted));
      }
    );
  });
}

async function extractRarEntry(
  buffer: ArrayBuffer,
  archivePath: string,
  opts?: ArchiveExtractorOptions
): Promise<ArrayBuffer> {
  const wasmBinary = await loadUnrarWasmBinary(opts?.wasmBinary);
  const extractor = await createExtractorFromData({
    wasmBinary,
    data: buffer,
    password: opts?.password,
  });

  const { files } = extractor.extract({
    files: [archivePath],
    password: opts?.password,
  });

  for (const extracted of files) {
    if (extracted.fileHeader.name !== archivePath) continue;
    if (extracted.fileHeader.unpSize > MAX_EXTRACT_BYTES) {
      throw new Error(
        `Entry "${archivePath}" is ${(extracted.fileHeader.unpSize / (1024 * 1024)).toFixed(1)} MB, exceeding the 96 MB safety limit.`
      );
    }
    if (extracted.fileHeader.flags?.encrypted && !opts?.password && !extracted.extraction) {
      throw new Error(`Entry "${archivePath}" is password-protected.`);
    }
    if (!extracted.extraction) {
      throw new Error(`RAR extraction returned no bytes for "${archivePath}".`);
    }
    return toExactArrayBuffer(extracted.extraction);
  }

  throw new Error(`File "${archivePath}" was not found inside RAR archive.`);
}

export async function extractEntryFromArchive(
  archiveName: string,
  buffer: ArrayBuffer,
  archivePath: string,
  opts?: ArchiveExtractorOptions
): Promise<ArrayBuffer> {
  const kind = detectArchiveType(archiveName, buffer);
  if (kind === 'zip') {
    return extractZipEntry(buffer, archivePath);
  }
  if (kind === 'rar') {
    return extractRarEntry(buffer, archivePath, opts);
  }
  throw new Error(`Unsupported archive format for "${archiveName}".`);
}

export function formatEntryBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
