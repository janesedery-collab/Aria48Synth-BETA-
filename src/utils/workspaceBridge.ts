/**
 * workspaceBridge.ts
 * Real Google Drive v3 and Google Chat v1 client-side helpers using the
 * signed-in user's in-memory OAuth access token.
 */

export const CHAT_CONSOLE_CONFIG_URL =
  'https://console.cloud.google.com/apis/api/chat.googleapis.com/hangouts-chat?project=hypnagogic-smoke-ppp0d';

export interface DriveFileItem {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  modifiedTime?: string;
  webViewLink?: string;
}

export interface ChatSpaceItem {
  name: string; // e.g. spaces/AAAA...
  displayName?: string;
  type?: string;
  spaceType?: string;
}

export interface ChatMessageItem {
  name: string;
  text?: string;
  createTime?: string;
  sender?: {
    name?: string;
    displayName?: string;
    type?: string;
  };
}

export class WorkspaceApiError extends Error {
  public readonly status: number;
  public readonly needsChatAppConfig: boolean;
  constructor(message: string, status: number, needsChatAppConfig = false) {
    super(message);
    this.name = 'WorkspaceApiError';
    this.status = status;
    this.needsChatAppConfig = needsChatAppConfig;
  }
}

function isWorkspaceRateLimit(status: number, bodyText: string): boolean {
  if (status === 429) return true;
  if (status === 403) {
    return /rateLimitExceeded|userRateLimitExceeded|quotaExceeded|rate\s*exceeded|too\s*many\s*requests/i.test(
      bodyText
    );
  }
  return false;
}

async function fetchWorkspaceWithBackoff(url: string, init: RequestInit): Promise<Response> {
  const res = await fetch(url, init);
  if (res.status === 429) {
    const retryAfterSec = Number(res.headers.get('retry-after') || '0');
    const waitMs = retryAfterSec > 0 ? Math.min(4000, retryAfterSec * 1000) : 750;
    await new Promise((r) => setTimeout(r, waitMs));
    return fetch(url, init);
  }
  return res;
}

export async function listDriveFolderFiles(
  accessToken: string,
  folderId: string,
  pageSize = 20
): Promise<DriveFileItem[]> {
  if (!accessToken) {
    throw new WorkspaceApiError('Please connect your Google account to browse Google Drive.', 401);
  }
  const q = encodeURIComponent(`'${folderId}' in parents and trashed = false`);
  const fields = encodeURIComponent('files(id,name,mimeType,size,modifiedTime,webViewLink)');
  const res = await fetchWorkspaceWithBackoff(
    `https://www.googleapis.com/drive/v3/files?q=${q}&pageSize=${pageSize}&orderBy=modifiedTime%20desc&fields=${fields}&supportsAllDrives=true&includeItemsFromAllDrives=true`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );
  if (res.status === 401) {
    throw new WorkspaceApiError(
      'Your Google session expired. Please reconnect Google.',
      401
    );
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    if (isWorkspaceRateLimit(res.status, errText)) {
      throw new WorkspaceApiError(
        'Google Drive rate limit reached. Please wait a few seconds before refreshing.',
        429
      );
    }
    if (res.status === 403) {
      throw new WorkspaceApiError(
        'Your Google session lacks Drive permission. Please reconnect Google.',
        403
      );
    }
    throw new WorkspaceApiError(`Google Drive error (${res.status}). ${errText}`, res.status);
  }
  const data = await res.json();
  return Array.isArray(data?.files) ? data.files : [];
}

export async function uploadFileToDriveFolder(
  accessToken: string,
  folderId: string,
  file: File
): Promise<DriveFileItem> {
  if (!accessToken) {
    throw new WorkspaceApiError('Please connect your Google account to upload to Google Drive.', 401);
  }
  const metadata = {
    name: file.name,
    parents: [folderId],
  };
  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
  form.append('file', file);

  const res = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,size,modifiedTime,webViewLink&supportsAllDrives=true',
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}` },
      body: form,
    }
  );
  if (res.status === 401) {
    throw new WorkspaceApiError(
      'Your Google session expired. Please reconnect Google.',
      401
    );
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    if (isWorkspaceRateLimit(res.status, errText)) {
      throw new WorkspaceApiError('Google Drive upload rate limit reached. Please wait a moment and try again.', 429);
    }
    if (res.status === 403) {
      throw new WorkspaceApiError(
        'Your Google session lacks Drive upload permission. Please reconnect Google.',
        403
      );
    }
    throw new WorkspaceApiError(`Google Drive upload failed (${res.status}). ${errText}`, res.status);
  }
  return res.json();
}

export async function listChatSpaces(accessToken: string): Promise<ChatSpaceItem[]> {
  if (!accessToken) {
    throw new WorkspaceApiError('Please connect your Google account to access Google Chat.', 401);
  }
  const res = await fetchWorkspaceWithBackoff('https://chat.googleapis.com/v1/spaces?pageSize=25', {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (res.status === 404) {
    const body = await res.text().catch(() => '');
    throw new WorkspaceApiError(
      body || 'Google Chat app not found. Turn on the Chat API and configure the app in Google Cloud Console.',
      404,
      true
    );
  }
  if (res.status === 401) {
    throw new WorkspaceApiError('Your Google session expired. Please reconnect Google.', 401);
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    if (isWorkspaceRateLimit(res.status, errText)) {
      throw new WorkspaceApiError('Google Chat rate limit reached. Please wait a few seconds and retry.', 429);
    }
    if (res.status === 403) {
      throw new WorkspaceApiError(
        'Google Chat requires a Business or Enterprise Google Workspace account with permission enabled.',
        403
      );
    }
    throw new WorkspaceApiError(`Google Chat error (${res.status}). ${errText}`, res.status);
  }
  const data = await res.json();
  return Array.isArray(data?.spaces) ? data.spaces : [];
}

export async function listChatMessages(
  accessToken: string,
  spaceName: string,
  pageSize = 25
): Promise<ChatMessageItem[]> {
  if (!accessToken) {
    throw new WorkspaceApiError('Please connect your Google account to read Google Chat messages.', 401);
  }
  const res = await fetchWorkspaceWithBackoff(
    `https://chat.googleapis.com/v1/${spaceName}/messages?pageSize=${pageSize}&orderBy=createTime%20desc`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );
  if (res.status === 404) {
    const body = await res.text().catch(() => '');
    throw new WorkspaceApiError(
      body || 'Google Chat app not found. Configure the app in Google Cloud Console.',
      404,
      true
    );
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    if (isWorkspaceRateLimit(res.status, errText)) {
      throw new WorkspaceApiError('Google Chat rate limit reached. Please wait a few seconds and retry.', 429);
    }
    throw new WorkspaceApiError(`Failed to load Google Chat messages (${res.status}).`, res.status);
  }
  const data = await res.json();
  return Array.isArray(data?.messages) ? data.messages : [];
}

export async function sendChatMessage(
  accessToken: string,
  spaceName: string,
  text: string
): Promise<ChatMessageItem> {
  if (!accessToken) {
    throw new WorkspaceApiError('Please connect your Google account to send Google Chat messages.', 401);
  }
  const cleanText = text.trim();
  if (!cleanText) {
    throw new WorkspaceApiError('Message text cannot be empty.', 400);
  }
  const res = await fetch(`https://chat.googleapis.com/v1/${spaceName}/messages`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ text: cleanText }),
  });
  if (res.status === 404) {
    const body = await res.text().catch(() => '');
    throw new WorkspaceApiError(
      body || 'Google Chat app not found. Configure the app in Google Cloud Console.',
      404,
      true
    );
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new WorkspaceApiError(`Failed to send Google Chat message (${res.status}). ${errText}`, res.status);
  }
  return res.json();
}
