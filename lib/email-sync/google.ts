/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * Gmail mailbox sync (#4762, first slice).
 *
 * The Email Sync module was advertised while the code could only send and
 * track. This is the read half for Gmail: OAuth against the deployment's
 * Google client (the calendar client is reused when a mail-specific one is
 * not configured), message listing, and a pure MIME parser that turns a Gmail
 * `format=full` payload into the provider-independent `SyncedEmail`.
 *
 * Storage, threading and the inbox UI land on top of this in follow-ups.
 */
import { getAppUrl } from '@/lib/app-url';
import type { MailboxTokens, MailProvider, SyncedEmail } from './types';

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GMAIL_API = 'https://gmail.googleapis.com/gmail/v1';

/**
 * Read-only + send. The sync stores messages and the inbox replies through the
 * existing email service, so compose/modify scopes stay out until a draft
 * workflow needs them.
 */
export const GMAIL_SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.send',
  'openid',
  'email',
].join(' ');

function clientId(env: Record<string, string | undefined> = process.env): string {
  return env['GOOGLE_MAIL_CLIENT_ID'] || env['GOOGLE_CALENDAR_CLIENT_ID'] || '';
}

function clientSecret(env: Record<string, string | undefined> = process.env): string {
  return env['GOOGLE_MAIL_CLIENT_SECRET'] || env['GOOGLE_CALENDAR_CLIENT_SECRET'] || '';
}

export function gmailRedirectUri(): string {
  return `${getAppUrl()}/api/tenant/email-sync/google/callback`;
}

export function isGmailConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(clientId(env) && clientSecret(env));
}

export function getGmailAuthUrl(state: string): string {
  const params = new URLSearchParams({
    client_id: clientId(),
    redirect_uri: gmailRedirectUri(),
    response_type: 'code',
    scope: GMAIL_SCOPES,
    access_type: 'offline',
    prompt: 'consent',
    state,
  });
  return `${GOOGLE_AUTH_URL}?${params.toString()}`;
}

export async function exchangeGmailCode(code: string, redirectUri: string): Promise<MailboxTokens> {
  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: clientId(),
      client_secret: clientSecret(),
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`Google token exchange failed: ${detail.slice(0, 200)}`);
  }
  const data = await res.json() as { access_token?: string; refresh_token?: string; expires_in?: number };
  if (!data.access_token) throw new Error('Google token exchange returned no access token');
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: data.expires_in ? new Date(Date.now() + data.expires_in * 1000) : undefined,
  };
}

export async function refreshGmailToken(refreshToken: string): Promise<MailboxTokens> {
  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      refresh_token: refreshToken,
      client_id: clientId(),
      client_secret: clientSecret(),
      grant_type: 'refresh_token',
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error('Google token refresh failed');
  const data = await res.json() as { access_token?: string; expires_in?: number };
  if (!data.access_token) throw new Error('Google token refresh returned no access token');
  return {
    accessToken: data.access_token,
    refreshToken,
    expiresAt: data.expires_in ? new Date(Date.now() + data.expires_in * 1000) : undefined,
  };
}

export async function gmailProfile(accessToken: string): Promise<{ emailAddress: string }> {
  const res = await fetch(`${GMAIL_API}/users/me/profile`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error('Could not read the Gmail profile');
  const data = await res.json() as { emailAddress?: string };
  return { emailAddress: data.emailAddress ?? '' };
}

export interface GmailListResult {
  messageIds: string[];
  nextPageToken?: string;
}

/** Newest-first message ids, optionally only those after `after` (a Date). */
export async function listGmailMessages(
  accessToken: string,
  options: { after?: Date; maxResults?: number; pageToken?: string } = {},
): Promise<GmailListResult> {
  const params = new URLSearchParams({
    maxResults: String(options.maxResults ?? 50),
    ...(options.after ? { q: `after:${Math.floor(options.after.getTime() / 1000)}` } : {}),
    ...(options.pageToken ? { pageToken: options.pageToken } : {}),
  });
  const res = await fetch(`${GMAIL_API}/users/me/messages?${params.toString()}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`Gmail message list failed (HTTP ${res.status})`);
  const data = await res.json() as { messages?: { id: string }[]; nextPageToken?: string };
  return {
    messageIds: (data.messages ?? []).map((m) => m.id),
    ...(data.nextPageToken ? { nextPageToken: data.nextPageToken } : {}),
  };
}

export async function getGmailMessage(accessToken: string, messageId: string): Promise<SyncedEmail> {
  const res = await fetch(`${GMAIL_API}/users/me/messages/${encodeURIComponent(messageId)}?format=full`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`Gmail message read failed (HTTP ${res.status})`);
  return parseGmailMessage(await res.json());
}

// ── Pure parsing (unit-tested) ───────────────────────────────────────────────

interface GmailPayload {
  mimeType?: string;
  headers?: { name?: string; value?: string }[];
  body?: { data?: string };
  parts?: GmailPayload[];
}

interface GmailMessage {
  id?: string;
  threadId?: string;
  snippet?: string;
  labelIds?: string[];
  internalDate?: string;
  payload?: GmailPayload;
}

function header(payload: GmailPayload | undefined, name: string): string {
  const found = payload?.headers?.find((h) => (h.name ?? '').toLowerCase() === name.toLowerCase());
  return found?.value ?? '';
}

function decodeBase64Url(data: string): string {
  return Buffer.from(data.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
}

function collectBodies(payload: GmailPayload | undefined): { text: string; html: string } {
  const out = { text: '', html: '' };
  if (!payload) return out;
  if (payload.body?.data) {
    const decoded = decodeBase64Url(payload.body.data);
    if (payload.mimeType === 'text/html') out.html += decoded;
    else if (payload.mimeType === 'text/plain') out.text += decoded;
  }
  for (const part of payload.parts ?? []) {
    const nested = collectBodies(part);
    out.text += nested.text;
    out.html += nested.html;
  }
  return out;
}

function parseAddressList(value: string): string[] {
  return value
    .split(',')
    .map((entry) => entry.match(/<([^>]+)>/)?.[1] ?? entry)
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean);
}

/** Gmail `format=full` message → the provider-independent shape. */
export function parseGmailMessage(raw: unknown): SyncedEmail {
  const message = (raw ?? {}) as GmailMessage;
  const bodies = collectBodies(message.payload);
  const sentAt = message.internalDate ? new Date(Number(message.internalDate)) : null;

  return {
    providerMessageId: message.id ?? '',
    providerThreadId: message.threadId ?? message.id ?? '',
    subject: header(message.payload, 'subject'),
    fromEmail: parseAddressList(header(message.payload, 'from'))[0] ?? '',
    toEmails: parseAddressList(header(message.payload, 'to')),
    ccEmails: parseAddressList(header(message.payload, 'cc')),
    snippet: message.snippet ?? '',
    bodyText: bodies.text,
    bodyHtml: bodies.html || null,
    sentAt: sentAt && !Number.isNaN(sentAt.getTime()) ? sentAt : null,
    isRead: !(message.labelIds ?? []).includes('UNREAD'),
  };
}

/** Gmail behind the provider-agnostic sync loop (#4762). Type literal matches GMAIL_INTEGRATION_TYPE. */
export const gmailProvider: MailProvider = {
  type: 'gmail',
  refresh: refreshGmailToken,
  list: async (accessToken, options) => (await listGmailMessages(accessToken, options)).messageIds,
  get: getGmailMessage,
};
