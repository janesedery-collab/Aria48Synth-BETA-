/**
 * googleGroupBridge.ts
 * Links Chiptune Revolutions (CR) Google Group messages to the CR Hub via Gmail API
 * using the signed-in user's in-memory OAuth access token.
 */

export const CR_GOOGLE_GROUP_EMAIL = 'chiptune-revolutions-cr@googlegroups.com';
export const CR_GOOGLE_GROUP_SLUG = 'chiptune-revolutions-cr';

export interface GoogleGroupMessage {
  id: string;
  threadId: string;
  subject: string;
  from: string;
  date: string;
  snippet: string;
  body: string;
  messageIdHeader?: string;
}

export class GmailAuthError extends Error {
  public readonly status: number;
  constructor(message: string, status = 401) {
    super(message);
    this.name = 'GmailAuthError';
    this.status = status;
  }
}

function decodeBase64Url(input: string): string {
  try {
    const padded = input.replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (padded.length % 4)) % 4;
    const binary = atob(padded + '='.repeat(padLen));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  } catch {
    return '';
  }
}

function encodeBase64Url(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function getHeader(headers: Array<{ name: string; value: string }> | undefined, name: string): string {
  if (!headers) return '';
  const target = name.toLowerCase();
  return headers.find((h) => h.name.toLowerCase() === target)?.value || '';
}

function extractPlainTextBody(payload: any): string {
  if (!payload) return '';
  if (payload.mimeType === 'text/plain' && payload.body?.data) {
    return decodeBase64Url(payload.body.data);
  }
  if (Array.isArray(payload.parts)) {
    for (const part of payload.parts) {
      if (part.mimeType === 'text/plain' && part.body?.data) {
        return decodeBase64Url(part.body.data);
      }
      const nested = extractPlainTextBody(part);
      if (nested) return nested;
    }
  }
  if (payload.body?.data) {
    return decodeBase64Url(payload.body.data);
  }
  return '';
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRateLimitBody(status: number, bodyText: string): boolean {
  if (status === 429) return true;
  if (status === 403) {
    return /rateLimitExceeded|userRateLimitExceeded|quotaExceeded|rate\s*exceeded|too\s*many\s*requests/i.test(
      bodyText
    );
  }
  return false;
}

async function fetchGmailWithBackoff(url: string, init: RequestInit, retries = 1): Promise<Response> {
  let attempt = 0;
  while (true) {
    const res = await fetch(url, init);
    if (res.status !== 429 || attempt >= retries) {
      return res;
    }
    const retryAfterSec = Number(res.headers.get('retry-after') || '0');
    const waitMs = retryAfterSec > 0 ? Math.min(5000, retryAfterSec * 1000) : 750 * (attempt + 1);
    await sleep(waitMs);
    attempt++;
  }
}

export async function fetchGoogleGroupMessages(
  accessToken: string,
  maxResults = 15
): Promise<GoogleGroupMessage[]> {
  if (!accessToken) {
    throw new GmailAuthError('Please connect your Google account to read Google Group messages.', 401);
  }

  const query = encodeURIComponent(
    `(to:${CR_GOOGLE_GROUP_EMAIL} OR from:${CR_GOOGLE_GROUP_EMAIL} OR list:${CR_GOOGLE_GROUP_SLUG}.googlegroups.com)`
  );
  const listRes = await fetchGmailWithBackoff(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages?q=${query}&maxResults=${maxResults}`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );

  if (listRes.status === 401) {
    throw new GmailAuthError('Your Gmail session expired. Please reconnect your Google account.', 401);
  }
  if (!listRes.ok) {
    const errText = await listRes.text().catch(() => '');
    if (isRateLimitBody(listRes.status, errText)) {
      throw new Error('Gmail API rate limit reached. Please wait a few seconds before syncing again.');
    }
    if (listRes.status === 403) {
      throw new GmailAuthError('Your Gmail session lacks permission. Please sign in again.', 403);
    }
    throw new Error(`Failed to load Google Group messages (${listRes.status}).`);
  }

  const listData = await listRes.json();
  const refs: Array<{ id: string; threadId: string }> = Array.isArray(listData?.messages)
    ? listData.messages
    : [];

  if (refs.length === 0) return [];

  // Fetch message details in small throttled batches (3 at a time) to avoid Gmail per-second rate limits
  const details: Array<GoogleGroupMessage | null> = [];
  const BATCH_SIZE = 3;
  for (let i = 0; i < refs.length; i += BATCH_SIZE) {
    if (i > 0) await sleep(80);
    const batch = refs.slice(i, i + BATCH_SIZE);
    const batchResults = await Promise.all(
      batch.map(async (ref): Promise<GoogleGroupMessage | null> => {
        try {
          const res = await fetchGmailWithBackoff(
            `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(ref.id)}?format=full`,
            {
              headers: { Authorization: `Bearer ${accessToken}` },
            }
          );
          if (!res.ok) return null;
          const msg = await res.json();
          const headers = msg?.payload?.headers as Array<{ name: string; value: string }> | undefined;
          const bodyText = extractPlainTextBody(msg?.payload).trim();
          return {
            id: msg.id,
            threadId: msg.threadId,
            subject: getHeader(headers, 'Subject') || '(No Subject)',
            from: getHeader(headers, 'From') || 'CR Member',
            date: getHeader(headers, 'Date') || '',
            snippet: msg.snippet || '',
            body: bodyText || msg.snippet || '',
            messageIdHeader: getHeader(headers, 'Message-ID') || getHeader(headers, 'Message-Id') || undefined,
          };
        } catch {
          return null;
        }
      })
    );
    details.push(...batchResults);
  }

  return details.filter((m): m is GoogleGroupMessage => Boolean(m));
}

export async function sendGoogleGroupMessage(
  accessToken: string,
  params: {
    subject: string;
    body: string;
    replyToMessageId?: string;
    threadId?: string;
  }
): Promise<{ id: string; threadId: string }> {
  if (!accessToken) {
    throw new GmailAuthError('Please connect your Google account to post to the Google Group.', 401);
  }

  const cleanSubject = params.subject.replace(/[\r\n]+/g, ' ').trim();
  const cleanBody = params.body.trim();
  if (!cleanSubject || !cleanBody) {
    throw new Error('Subject and message body are required.');
  }

  const headerLines = [
    `To: ${CR_GOOGLE_GROUP_EMAIL}`,
    `Subject: =?UTF-8?B?${btoa(unescape(encodeURIComponent(cleanSubject)))}?=`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: 8bit',
  ];
  if (params.replyToMessageId) {
    headerLines.push(`In-Reply-To: ${params.replyToMessageId}`);
    headerLines.push(`References: ${params.replyToMessageId}`);
  }

  const mimeMessage = `${headerLines.join('\r\n')}\r\n\r\n${cleanBody}`;
  const raw = encodeBase64Url(mimeMessage);

  const payload: Record<string, string> = { raw };
  if (params.threadId) {
    payload.threadId = params.threadId;
  }

  const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });

  if (res.status === 401) {
    throw new GmailAuthError('Your Gmail session expired. Please reconnect your Google account.', 401);
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    if (isRateLimitBody(res.status, errText)) {
      throw new Error('Gmail rate limit reached. Please wait a moment and try sending again.');
    }
    if (res.status === 403) {
      throw new GmailAuthError('Your Gmail session lacks send permission. Please sign in again.', 403);
    }
    throw new Error(`Failed to send message to Google Group (${res.status}). ${errText}`);
  }

  return res.json();
}
