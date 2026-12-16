import { initializeApp, getApps } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  browserLocalPersistence,
  setPersistence,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  signOut,
  onAuthStateChanged,
  User,
} from 'firebase/auth';
import { doc, getDocFromServer, getFirestore } from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

export const GMAIL_SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/chat.spaces.readonly',
  'https://www.googleapis.com/auth/chat.messages.readonly',
  'https://www.googleapis.com/auth/chat.messages.create',
] as const;

const PROVISIONED_FIRESTORE_DB_ID = 'ai-studio-e6c0dc76-fdd6-4bd7-9fe0-04c357ae8248';

const app = getApps().length === 0 ? initializeApp(firebaseConfig) : getApps()[0];
export const auth = getAuth(app);
if (typeof window !== 'undefined') {
  void setPersistence(auth, browserLocalPersistence).catch(() => {
    // Fallback to Firebase default persistence if restricted by browser storage settings
  });
}
export const googleAuthProvider = new GoogleAuthProvider();
googleAuthProvider.setCustomParameters({ prompt: 'select_account' });

export const db = getFirestore(
  app,
  (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId || PROVISIONED_FIRESTORE_DB_ID
);
export { signInWithPopup, signInWithRedirect, getRedirectResult, signOut, onAuthStateChanged };
export type { User };

// In-memory cache ONLY (never persisted to localStorage or sessionStorage)
let cachedGmailAccessToken: string | null = null;
let isSigningIn = false;

export function getGmailAccessToken(): string | null {
  return cachedGmailAccessToken;
}

export function setGmailAccessToken(token: string | null) {
  cachedGmailAccessToken = token;
}

export function clearGmailAccessToken() {
  cachedGmailAccessToken = null;
}

export function isEmbeddedWebView(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const proto = window.location?.protocol || '';
  const host = window.location?.hostname || '';
  // Desktop wrappers (.exe): Electron, Tauri, NW.js, WebView2
  if (/Electron|Tauri|NW\.js/i.test(ua)) return true;
  if (proto === 'file:' || proto === 'tauri:' || proto === 'app:') return true;
  // Android/iOS wrappers (.apk): Android WebView, Capacitor, Cordova, AssetLoader
  if (host === 'appassets.androidplatform.net') return true;
  if (/; wv\)|Capacitor|Cordova/i.test(ua)) return true;
  if (typeof (window as any).Capacitor !== 'undefined') return true;
  if (typeof (window as any).__TAURI__ !== 'undefined') return true;
  return false;
}

// Clear cached access token when user signs out
onAuthStateChanged(auth, (user) => {
  if (!user && !isSigningIn) {
    cachedGmailAccessToken = null;
  }
});

/**
 * Resolves any pending signInWithRedirect result (used on EXE/APK & popup-blocked browsers).
 */
export async function completeGoogleRedirectResult(): Promise<{
  user: User;
  accessToken: string | null;
} | null> {
  try {
    const result = await getRedirectResult(auth);
    if (!result) return null;
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (credential?.accessToken) {
      cachedGmailAccessToken = credential.accessToken;
    }
    return { user: result.user, accessToken: cachedGmailAccessToken };
  } catch (err) {
    console.warn('Redirect sign-in completion notice:', err);
    return null;
  }
}

/**
 * Adaptive Google sign-in:
 * - Uses signInWithRedirect directly on EXE/APK WebViews where popups/embeds fail.
 * - Uses signInWithPopup on standard browsers, falling back to redirect if blocked.
 */
export async function signInWithGoogleAdaptive(): Promise<{
  user: User | null;
  accessToken: string | null;
  redirecting: boolean;
}> {
  isSigningIn = true;
  try {
    if (isEmbeddedWebView()) {
      await signInWithRedirect(auth, googleAuthProvider);
      return { user: null, accessToken: null, redirecting: true };
    }
    const result = await signInWithPopup(auth, googleAuthProvider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (credential?.accessToken) {
      cachedGmailAccessToken = credential.accessToken;
    }
    return { user: result.user, accessToken: cachedGmailAccessToken, redirecting: false };
  } catch (err: any) {
    const code = err?.code || '';
    if (
      code === 'auth/popup-blocked' ||
      code === 'auth/operation-not-supported-in-this-environment' ||
      code === 'auth/web-storage-unsupported'
    ) {
      await signInWithRedirect(auth, googleAuthProvider);
      return { user: null, accessToken: null, redirecting: true };
    }
    throw err;
  } finally {
    isSigningIn = false;
  }
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  const serialized = JSON.stringify(errInfo);
  console.error('Firestore Error: ', serialized);
  throw new Error(serialized);
}

let connectionTested = false;
async function testConnection() {
  if (connectionTested || typeof window === 'undefined') return;
  if (window.location.hostname === 'appassets.androidplatform.net' || !navigator.onLine) return;
  connectionTested = true;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.warn('Firestore offline mode active.');
    }
  }
}

void testConnection();
