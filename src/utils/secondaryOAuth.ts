// Secondary Google Identity Services (GIS) client-side OAuth helper.
// Uses ONLY the public OAuth Web Client ID from the user's own GCP project
// (`hypnagogic-smoke-ppp0od`). No client secret is ever used or stored in the client.
//
// Security rule: Raw OAuth access tokens stay strictly in memory ONLY.
// Non-secret sign-in session state (signed-in status, email hint, project ID) is saved in
// browser cookies (`document.cookie`) so returning users can reconnect seamlessly.

import { GMAIL_SCOPES } from '../lib/firebase';

export const SECONDARY_OAUTH_PROJECT_ID = 'hypnagogic-smoke-ppp0od';
export const SECONDARY_OAUTH_CLIENT_ID =
  '547207186858-ei7gvl70adahfof57remjr4iupq9mq5n.apps.googleusercontent.com';

const GIS_SCRIPT_SRC = 'https://accounts.google.com/gsi/client';
const WORKSPACE_SESSION_COOKIE = 'aria48_cr_workspace_session';
const FIREBASE_SESSION_COOKIE = 'aria48_cr_firebase_session';
const SESSION_COOKIE_MAX_AGE_SEC = 30 * 24 * 60 * 60; // 30 days

export interface SavedSecondaryCookieSession {
  signedIn: boolean;
  email: string;
  projectId: string;
  updatedAt: number;
}

export interface SavedFirebaseCookieSession {
  signedIn: boolean;
  email: string;
  displayName: string;
  updatedAt: number;
}

// In-memory cache ONLY (never persisted to cookies, localStorage, or sessionStorage).
let secondaryAccessToken: string | null = null;
let secondaryUserEmail: string | null = null;
let gisLoadPromise: Promise<void> | null = null;

function writeBrowserCookie(name: string, value: string, maxAgeSec = SESSION_COOKIE_MAX_AGE_SEC): void {
  if (typeof document === 'undefined') return;
  try {
    const secureFlag =
      typeof window !== 'undefined' && window.location?.protocol === 'https:' ? '; Secure' : '';
    document.cookie = `${encodeURIComponent(name)}=${encodeURIComponent(
      value
    )}; max-age=${maxAgeSec}; path=/; SameSite=Lax${secureFlag}`;
  } catch {
    // Ignore cookie write restrictions
  }
}

function readBrowserCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  try {
    const prefix = `${encodeURIComponent(name)}=`;
    const parts = document.cookie.split(';');
    for (const part of parts) {
      const trimmed = part.trim();
      if (trimmed.startsWith(prefix)) {
        return decodeURIComponent(trimmed.slice(prefix.length));
      }
    }
  } catch {
    return null;
  }
  return null;
}

function deleteBrowserCookie(name: string): void {
  if (typeof document === 'undefined') return;
  try {
    const secureFlag =
      typeof window !== 'undefined' && window.location?.protocol === 'https:' ? '; Secure' : '';
    document.cookie = `${encodeURIComponent(name)}=; max-age=0; path=/; SameSite=Lax${secureFlag}`;
  } catch {
    // Ignore cookie delete restrictions
  }
}

export function loadSecondarySessionCookie(): SavedSecondaryCookieSession | null {
  const raw = readBrowserCookie(WORKSPACE_SESSION_COOKIE);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<SavedSecondaryCookieSession>;
    if (parsed && parsed.signedIn === true) {
      return {
        signedIn: true,
        email: typeof parsed.email === 'string' ? parsed.email : '',
        projectId:
          typeof parsed.projectId === 'string' ? parsed.projectId : SECONDARY_OAUTH_PROJECT_ID,
        updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
      };
    }
  } catch {
    return null;
  }
  return null;
}

export function saveSecondarySessionCookie(email: string): SavedSecondaryCookieSession {
  const payload: SavedSecondaryCookieSession = {
    signedIn: true,
    email: email.trim(),
    projectId: SECONDARY_OAUTH_PROJECT_ID,
    updatedAt: Date.now(),
  };
  writeBrowserCookie(WORKSPACE_SESSION_COOKIE, JSON.stringify(payload));
  return payload;
}

export function clearSecondarySessionCookie(): void {
  deleteBrowserCookie(WORKSPACE_SESSION_COOKIE);
}

export function loadFirebaseSessionCookie(): SavedFirebaseCookieSession | null {
  const raw = readBrowserCookie(FIREBASE_SESSION_COOKIE);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<SavedFirebaseCookieSession>;
    if (parsed && parsed.signedIn === true) {
      return {
        signedIn: true,
        email: typeof parsed.email === 'string' ? parsed.email : '',
        displayName: typeof parsed.displayName === 'string' ? parsed.displayName : '',
        updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
      };
    }
  } catch {
    return null;
  }
  return null;
}

export function saveFirebaseSessionCookie(
  email: string,
  displayName: string
): SavedFirebaseCookieSession {
  const payload: SavedFirebaseCookieSession = {
    signedIn: true,
    email: email.trim(),
    displayName: displayName.trim(),
    updatedAt: Date.now(),
  };
  writeBrowserCookie(FIREBASE_SESSION_COOKIE, JSON.stringify(payload));
  return payload;
}

export function clearFirebaseSessionCookie(): void {
  deleteBrowserCookie(FIREBASE_SESSION_COOKIE);
}

export function getSecondaryAccessToken(): string | null {
  return secondaryAccessToken;
}

export function getSecondaryUserEmail(): string | null {
  return secondaryUserEmail;
}

export function clearSecondaryAccessToken(): void {
  secondaryAccessToken = null;
  secondaryUserEmail = null;
}

interface GisTokenResponse {
  access_token?: string;
  error?: string;
  error_description?: string;
}

interface GisTokenClient {
  requestAccessToken: (overrideConfig?: { prompt?: string; hint?: string }) => void;
}

interface GoogleAccountsOAuth2 {
  initTokenClient: (config: {
    client_id: string;
    scope: string;
    hint?: string;
    callback: (resp: GisTokenResponse) => void;
    error_callback?: (err: { type?: string; message?: string }) => void;
  }) => GisTokenClient;
}

function getGoogleOAuth2(): GoogleAccountsOAuth2 | null {
  if (typeof window === 'undefined') return null;
  return (window as unknown as { google?: { accounts?: { oauth2?: GoogleAccountsOAuth2 } } })
    .google?.accounts?.oauth2 ?? null;
}

function loadGisScript(): Promise<void> {
  if (getGoogleOAuth2()) return Promise.resolve();
  if (gisLoadPromise) return gisLoadPromise;

  gisLoadPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${GIS_SCRIPT_SRC}"]`
    );
    if (existing) {
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', () => reject(new Error('Failed to load Google Sign-In script.')), {
        once: true,
      });
      return;
    }

    const script = document.createElement('script');
    script.src = GIS_SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => {
      gisLoadPromise = null;
      reject(new Error('Failed to load Google Identity Services script.'));
    };
    document.head.appendChild(script);
  });

  return gisLoadPromise;
}

async function fetchConnectedGmailEmail(accessToken: string): Promise<string> {
  try {
    const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/profile', {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) return '';
    const data = (await res.json()) as { emailAddress?: string };
    return typeof data?.emailAddress === 'string' ? data.emailAddress : '';
  } catch {
    return '';
  }
}

/**
 * Requests a Google Workspace access token directly from the secondary GCP project
 * (`hypnagogic-smoke-ppp0od`) using Google Identity Services (client-side implicit token flow).
 * Saves non-secret sign-in metadata (email hint & project ID) to a browser cookie on success.
 */
export async function requestSecondaryWorkspaceToken(options?: {
  hint?: string;
  prompt?: string;
}): Promise<{ accessToken: string; email: string }> {
  await loadGisScript();
  const oauth2 = getGoogleOAuth2();
  if (!oauth2) {
    throw new Error('Google Identity Services did not initialize in this browser.');
  }

  const savedHint = options?.hint?.trim() || loadSecondarySessionCookie()?.email || '';
  const promptMode =
    options?.prompt !== undefined ? options.prompt : savedHint ? '' : 'select_account';

  const token = await new Promise<string>((resolve, reject) => {
    const tokenClient = oauth2.initTokenClient({
      client_id: SECONDARY_OAUTH_CLIENT_ID,
      scope: GMAIL_SCOPES.join(' '),
      ...(savedHint ? { hint: savedHint } : {}),
      callback: (resp) => {
        if (resp.error) {
          reject(new Error(resp.error_description || resp.error));
          return;
        }
        if (!resp.access_token) {
          reject(new Error('No access token returned by Google.'));
          return;
        }
        secondaryAccessToken = resp.access_token;
        resolve(resp.access_token);
      },
      error_callback: (err) => {
        reject(new Error(err?.message || err?.type || 'Sign-in popup was closed or blocked.'));
      },
    });

    tokenClient.requestAccessToken({
      prompt: promptMode,
      ...(savedHint ? { hint: savedHint } : {}),
    });
  });

  const resolvedEmail = (await fetchConnectedGmailEmail(token)) || savedHint;
  secondaryUserEmail = resolvedEmail || null;
  saveSecondarySessionCookie(resolvedEmail);

  return { accessToken: token, email: resolvedEmail };
}
