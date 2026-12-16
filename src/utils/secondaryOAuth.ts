// Secondary Google Identity Services (GIS) client-side OAuth helper.
// Uses ONLY the public OAuth Web Client ID from the user's own GCP project
// (`hypnagogic-smoke-ppp0od`). No client secret is ever used or stored in the client.

import { GMAIL_SCOPES } from '../lib/firebase';

export const SECONDARY_OAUTH_PROJECT_ID = 'hypnagogic-smoke-ppp0od';
export const SECONDARY_OAUTH_CLIENT_ID =
  '547207186858-ei7gvl70adahfof57remjr4iupq9mq5n.apps.googleusercontent.com';

const GIS_SCRIPT_SRC = 'https://accounts.google.com/gsi/client';

// In-memory cache ONLY (never persisted to localStorage or sessionStorage).
let secondaryAccessToken: string | null = null;
let gisLoadPromise: Promise<void> | null = null;

export function getSecondaryAccessToken(): string | null {
  return secondaryAccessToken;
}

export function clearSecondaryAccessToken(): void {
  secondaryAccessToken = null;
}

interface GisTokenResponse {
  access_token?: string;
  error?: string;
  error_description?: string;
}

interface GisTokenClient {
  requestAccessToken: (overrideConfig?: { prompt?: string }) => void;
}

interface GoogleAccountsOAuth2 {
  initTokenClient: (config: {
    client_id: string;
    scope: string;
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

/**
 * Requests a Google Workspace access token directly from the secondary GCP project
 * (`hypnagogic-smoke-ppp0od`) using Google Identity Services (client-side implicit token flow).
 */
export async function requestSecondaryWorkspaceToken(): Promise<string> {
  await loadGisScript();
  const oauth2 = getGoogleOAuth2();
  if (!oauth2) {
    throw new Error('Google Identity Services did not initialize in this browser.');
  }

  return new Promise<string>((resolve, reject) => {
    const tokenClient = oauth2.initTokenClient({
      client_id: SECONDARY_OAUTH_CLIENT_ID,
      scope: GMAIL_SCOPES.join(' '),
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

    tokenClient.requestAccessToken({ prompt: 'select_account' });
  });
}
