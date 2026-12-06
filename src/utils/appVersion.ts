/**
 * appVersion.ts
 * Single source of truth for Aria48 Tracker release versioning and OTA update endpoints.
 */

export const ARIA48_APP_VERSION = '2.7.0';
export const ARIA48_VERSION_CODE = 270;

export const DEFAULT_UPDATE_ORIGINS: readonly string[] = [
  'https://ais-pre-k6g5cu5xpibdflotyidtsp-121580580815.us-east1.run.app',
];

export type PackagedPlatform = 'windows-exe' | 'android-apk';

export interface Aria48PackageMeta {
  platform: PackagedPlatform;
  version: string;
  versionCode: number;
  buildId: string;
  packagedAt: string;
  updateOrigins: string[];
}

export interface OfflineManifestInfo {
  version?: string;
  versionCode?: number;
  buildId?: string;
  generatedAt?: string;
  manifestPrefix?: string;
  files: string[];
}

export function resolveUpdateOrigins(currentOrigin?: string): string[] {
  const seen = new Set<string>();
  const list: string[] = [];

  const pushOrigin = (raw?: string | null) => {
    if (!raw) return;
    const trimmed = raw.trim().replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(trimmed)) return;
    // Skip local loopback packaged servers when recording upstream update origins
    if (/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(trimmed)) return;
    if (/^https?:\/\/appassets\.androidplatform\.net$/i.test(trimmed)) return;
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      list.push(trimmed);
    }
  };

  // Prefer unauthenticated public ais-pre preview origin first when built from ais-dev
  if (currentOrigin && currentOrigin.includes('ais-dev-')) {
    pushOrigin(currentOrigin.replace('ais-dev-', 'ais-pre-'));
    for (const fallback of DEFAULT_UPDATE_ORIGINS) {
      pushOrigin(fallback);
    }
    pushOrigin(currentOrigin);
  } else {
    pushOrigin(currentOrigin);
    for (const fallback of DEFAULT_UPDATE_ORIGINS) {
      pushOrigin(fallback);
    }
  }
  return list;
}

export function compareSemver(a: string, b: string): number {
  const parse = (v: string) =>
    v
      .replace(/^v/i, '')
      .split(/[-+]/)[0]
      .split('.')
      .map((n) => parseInt(n, 10) || 0);
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}
