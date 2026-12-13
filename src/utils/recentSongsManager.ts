/**
 * recentSongsManager.ts
 * Manages persistent storage of:
 * 1. Last played / imported songs history (IndexedDB for full song patterns + compact localStorage metadata fallback)
 * 2. Selected SoundFont preset preference persistence
 */

import { getCookie, setCookie } from './cookieStorage';

export interface RecentSong {
  id: string;
  title: string;
  chipType: string;
  duration: string;
  bpm: number;
  channelsCount: number;
  octaveRange?: string;
  playedAt: number;
  patterns: any[];
  allPatterns?: any[][];
  channelSoundFonts?: { [channelId: number]: string };
}

const STORAGE_KEY_RECENT_SONGS = 'aria48_recent_songs';
const STORAGE_KEY_SELECTED_SOUNDFONT = 'aria48_selected_soundfont';
const IDB_NAME = 'aria48_recent_songs_db';
const IDB_STORE = 'history';
const IDB_KEY = 'songs';
const MAX_RECENT_SONGS = 20;
const MAX_LOCAL_SONGS = 15;
const MAX_INLINE_PATTERNS_CHARS = 24_000;

const DEFAULT_SAMPLE_HISTORY: RecentSong[] = [
  {
    id: 'sample_cyber_drive',
    title: 'Cybernetic Neon Driver',
    chipType: 'General MIDI (SoundFont)',
    duration: '1:12',
    bpm: 130,
    channelsCount: 16,
    octaveRange: 'C-2 - G-5',
    playedAt: Date.now() - 1000 * 60 * 15,
    patterns: [],
    channelSoundFonts: { 1: 'gm_lead', 2: 'gm_bass', 10: 'gm_drums' }
  },
  {
    id: 'sample_space_patrol',
    title: 'Space Patrol (Amiga Mod)',
    chipType: 'PAULA (Amiga PCM)',
    duration: '0:48',
    bpm: 125,
    channelsCount: 4,
    octaveRange: 'C-3 - B-4',
    playedAt: Date.now() - 1000 * 60 * 90,
    patterns: []
  }
];

let recentSongsMemoryCache: RecentSong[] | null = null;
let idbHydrationPromise: Promise<RecentSong[] | null> | null = null;

function stripRecentSongPatterns(song: RecentSong): RecentSong {
  return {
    id: song.id,
    title: song.title,
    chipType: song.chipType,
    duration: song.duration,
    bpm: song.bpm,
    channelsCount: song.channelsCount,
    octaveRange: song.octaveRange,
    playedAt: song.playedAt,
    patterns: [],
    channelSoundFonts: song.channelSoundFonts
  };
}

function openRecentSongsDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !('indexedDB' in window) || !window.indexedDB) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        try {
          const db = req.result;
          if (!db.objectStoreNames.contains(IDB_STORE)) {
            db.createObjectStore(IDB_STORE);
          }
        } catch {
          // ignore
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function loadRecentSongsFromIndexedDB(): Promise<RecentSong[] | null> {
  const db = await openRecentSongsDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const store = tx.objectStore(IDB_STORE);
      const req = store.get(IDB_KEY);
      req.onsuccess = () => {
        const res = req.result;
        resolve(Array.isArray(res) ? res : null);
      };
      req.onerror = () => resolve(null);
      tx.onabort = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function saveRecentSongsToIndexedDB(songs: RecentSong[]): Promise<void> {
  const db = await openRecentSongsDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      store.put(songs.slice(0, MAX_RECENT_SONGS), IDB_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function clearRecentSongsFromIndexedDB(): Promise<void> {
  const db = await openRecentSongsDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(IDB_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

function mergeSongLists(primary: RecentSong[], secondary: RecentSong[]): RecentSong[] {
  const byTitle = new Map<string, RecentSong>();
  for (const s of [...primary, ...secondary]) {
    if (!s || !s.title) continue;
    const existing = byTitle.get(s.title);
    if (!existing) {
      byTitle.set(s.title, s);
      continue;
    }
    const sHasData = (s.allPatterns && s.allPatterns.length > 0) || (s.patterns && s.patterns.length > 0);
    const existingHasData =
      (existing.allPatterns && existing.allPatterns.length > 0) ||
      (existing.patterns && existing.patterns.length > 0);
    if (s.playedAt > existing.playedAt) {
      byTitle.set(s.title, !sHasData && existingHasData ? { ...s, patterns: existing.patterns, allPatterns: existing.allPatterns } : s);
    } else if (!existingHasData && sHasData) {
      byTitle.set(s.title, { ...existing, patterns: s.patterns, allPatterns: s.allPatterns });
    }
  }
  return Array.from(byTitle.values())
    .sort((a, b) => (b.playedAt || 0) - (a.playedAt || 0))
    .slice(0, MAX_RECENT_SONGS);
}

function hydrateRecentSongsFromIndexedDB(): Promise<RecentSong[] | null> {
  if (!idbHydrationPromise) {
    idbHydrationPromise = loadRecentSongsFromIndexedDB().then((idbSongs) => {
      if (idbSongs && idbSongs.length > 0) {
        const base = recentSongsMemoryCache || readLocalStorageRecentSongsRaw() || [];
        recentSongsMemoryCache = mergeSongLists(idbSongs, base).map(stripRecentSongPatterns);
      }
      return recentSongsMemoryCache;
    }).catch(() => recentSongsMemoryCache);
  }
  return idbHydrationPromise;
}

if (typeof window !== 'undefined') {
  void hydrateRecentSongsFromIndexedDB();
}

function readLocalStorageRecentSongsRaw(): RecentSong[] | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = localStorage.getItem(STORAGE_KEY_RECENT_SONGS);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function toCompactLocalSong(song: RecentSong, allowSmallPatterns: boolean): RecentSong {
  let compactPatterns: any[] = [];
  if (allowSmallPatterns && Array.isArray(song.patterns) && song.patterns.length > 0) {
    try {
      const serialized = JSON.stringify(song.patterns);
      if (serialized.length <= MAX_INLINE_PATTERNS_CHARS) {
        compactPatterns = song.patterns;
      }
    } catch {
      compactPatterns = [];
    }
  }
  return {
    id: song.id,
    title: song.title,
    chipType: song.chipType,
    duration: song.duration,
    bpm: song.bpm,
    channelsCount: song.channelsCount,
    octaveRange: song.octaveRange,
    playedAt: song.playedAt,
    patterns: compactPatterns,
    channelSoundFonts: song.channelSoundFonts
  };
}

function persistRecentSongsToLocalStorage(songs: RecentSong[]): void {
  if (typeof window === 'undefined' || !window.localStorage) return;

  const candidates: Array<() => RecentSong[]> = [
    () => songs.slice(0, MAX_LOCAL_SONGS).map((s, idx) => toCompactLocalSong(s, idx < 5)),
    () => songs.slice(0, MAX_LOCAL_SONGS).map((s) => toCompactLocalSong(s, false)),
    () => songs.slice(0, 8).map((s) => toCompactLocalSong(s, false)),
    () => songs.slice(0, 3).map((s) => toCompactLocalSong(s, false)),
    () => songs.slice(0, 1).map((s) => toCompactLocalSong(s, false))
  ];

  for (const buildCandidate of candidates) {
    try {
      localStorage.setItem(STORAGE_KEY_RECENT_SONGS, JSON.stringify(buildCandidate()));
      return;
    } catch {
      // Retry with smaller metadata-only tier if browser storage quota is tight
    }
  }
}

export function getRecentSongs(): RecentSong[] {
  if (recentSongsMemoryCache !== null) {
    return recentSongsMemoryCache;
  }
  try {
    const localSongs = readLocalStorageRecentSongsRaw();
    if (localSongs) {
      recentSongsMemoryCache = localSongs.map(stripRecentSongPatterns);
      return recentSongsMemoryCache;
    }
    recentSongsMemoryCache = DEFAULT_SAMPLE_HISTORY.map(stripRecentSongPatterns);
    persistRecentSongsToLocalStorage(recentSongsMemoryCache);
    return recentSongsMemoryCache;
  } catch {
    return recentSongsMemoryCache || DEFAULT_SAMPLE_HISTORY;
  }
}

export async function getRecentSongsAsync(): Promise<RecentSong[]> {
  const syncList = getRecentSongs();
  const idbSongs = await loadRecentSongsFromIndexedDB();
  if (idbSongs && idbSongs.length > 0) {
    recentSongsMemoryCache = mergeSongLists(idbSongs, syncList).map(stripRecentSongPatterns);
    return recentSongsMemoryCache;
  }
  return syncList;
}

export async function loadRecentSongById(id: string): Promise<RecentSong | null> {
  if (!id) return null;
  const idbSongs = await loadRecentSongsFromIndexedDB();
  if (idbSongs && idbSongs.length > 0) {
    const exact = idbSongs.find(s => s.id === id);
    if (exact) return exact;
  }
  const localSongs = readLocalStorageRecentSongsRaw();
  if (localSongs) {
    const exactLocal = localSongs.find(s => s.id === id);
    if (exactLocal) return exactLocal;
  }
  const cached = getRecentSongs().find(s => s.id === id);
  return cached || null;
}

export function addRecentSong(entry: {
  title?: string;
  chipType?: string;
  duration?: string;
  bpm?: number;
  channelsCount?: number;
  octaveRange?: string;
  patterns?: any[];
  allPatterns?: any[][];
  channelSoundFonts?: { [channelId: number]: string };
}): RecentSong {
  const songTitle = entry.title?.trim() || "Untitled Track";
  const newSong: RecentSong = {
    id: `song_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
    title: songTitle,
    chipType: entry.chipType || "General MIDI",
    duration: entry.duration || "1:00",
    bpm: entry.bpm || 120,
    channelsCount: entry.channelsCount || 8,
    octaveRange: entry.octaveRange || "C-2 - C-6",
    playedAt: Date.now(),
    patterns: entry.patterns || [],
    allPatterns: entry.allPatterns,
    channelSoundFonts: entry.channelSoundFonts
  };

  const current = getRecentSongs();
  const filtered = current.filter(s => s.title !== songTitle);
  const updatedMetadataOnly = [stripRecentSongPatterns(newSong), ...filtered].slice(0, MAX_RECENT_SONGS);
  recentSongsMemoryCache = updatedMetadataOnly;

  const updatedForLocal = [newSong, ...filtered].slice(0, MAX_RECENT_SONGS);
  persistRecentSongsToLocalStorage(updatedForLocal);

  void loadRecentSongsFromIndexedDB()
    .then((existingIdb) => {
      const merged = mergeSongLists([newSong], existingIdb || current);
      return saveRecentSongsToIndexedDB(merged);
    })
    .catch(() => {
      void saveRecentSongsToIndexedDB(updatedForLocal);
    });

  return stripRecentSongPatterns(newSong);
}

export function clearRecentSongs(): void {
  recentSongsMemoryCache = [];
  idbHydrationPromise = Promise.resolve([]);
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      localStorage.setItem(STORAGE_KEY_RECENT_SONGS, '[]');
    }
  } catch {
    // ignore storage errors
  }
  void clearRecentSongsFromIndexedDB();
}

const COOKIE_SELECTED_PRESET_KEY = "aria48_selected_preset";

function isSoundBankIdNotPreset(id: string | null | undefined): boolean {
  if (!id) return false;
  return (
    id === 'spessa-default-gm' ||
    id === 'spessa-chiptune-sf2' ||
    id === 'aria-default-bank' ||
    id.startsWith('spessa-sf-') ||
    id.startsWith('spessa-core-') ||
    id.startsWith('spessa-sfe-')
  );
}

/**
 * Persist user selected SoundFont instrument preset across sessions (cookies + localStorage)
 */
export function saveSelectedSoundFont(presetId: string): void {
  try {
    if (!presetId || isSoundBankIdNotPreset(presetId)) return;
    setCookie(COOKIE_SELECTED_PRESET_KEY, presetId, 365);
    if (typeof window !== 'undefined' && window.localStorage) {
      localStorage.setItem(STORAGE_KEY_SELECTED_SOUNDFONT, presetId);
    }
  } catch {
    // ignore quota errors for preference mirror
  }
}

export function getSavedSelectedSoundFont(): string {
  try {
    const cookieVal = getCookie(COOKIE_SELECTED_PRESET_KEY);
    if (cookieVal && !isSoundBankIdNotPreset(cookieVal)) return cookieVal;
    if (typeof window !== 'undefined' && window.localStorage) {
      const saved = localStorage.getItem(STORAGE_KEY_SELECTED_SOUNDFONT);
      if (saved && !isSoundBankIdNotPreset(saved)) return saved;
    }
  } catch {
    // ignore
  }
  return "gm_piano";
}
