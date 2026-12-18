/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * Microsoft 365 / Outlook mailbox provider (#4762).
 *
 * Same slice as the Gmail provider: OAuth against the deployment's Microsoft
 * client (the calendar client is reused when a mail-specific one is absent),
 * Graph message listing, and a pure mapper to `SyncedEmail`.
 */
import { getAppUrl } from '@/lib/app-url';
import type { MailboxTokens, MailProvider, SyncedEmail } from './types';

const MICROSOFT_AUTH_URL = 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize';
const MICROSOFT_TOKEN_URL = 'https://login.microsoftonline.com/common/oauth2/v2.0/token';
const GRAPH_API = 'https://graph.microsoft.com/v1.0';

export const OUTLOOK_SCOPES = [
  'offline_access',
  'openid',
  'email',
  'https://graph.microsoft.com/User.Read',
  'https://graph.microsoft.com/Mail.ReadWrite',
  'https://graph.microsoft.com/Mail.Send',
].join(' ');

function clientId(env: Record<string, string | undefined> = process.env): string {
  return env['OUTLOOK_MAIL_CLIENT_ID'] || env['OUTLOOK_CALENDAR_CLIENT_ID'] || '';
}

function clientSecret(env: Record<string, string | undefined> = process.env): string {
  return env['OUTLOOK_MAIL_CLIENT_SECRET'] || env['OUTLOOK_CALENDAR_CLIENT_SECRET'] || '';
}

export function outlookRedirectUri(): string {
  return `${getAppUrl()}/api/tenant/email-sync/outlook/callback`;
}

export function isOutlookConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(clientId(env) && clientSecret(env));
}

export function getOutlookAuthUrl(state: string): string {
  const params = new URLSearchParams({
    client_id: clientId(),
    response_type: 'code',
    redirect_uri: outlookRedirectUri(),
    response_mode: 'query',
    scope: OUTLOOK_SCOPES,
    state,
  });
  return `${MICROSOFT_AUTH_URL}?${params.toString()}`;
}

export async function exchangeOutlookCode(code: string, redirectUri: string): Promise<MailboxTokens> {
  const res = await fetch(MICROSOFT_TOKEN_URL, {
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
    throw new Error(`Microsoft token exchange failed: ${detail.slice(0, 200)}`);
  }
  const data = await res.json() as { access_token?: string; refresh_token?: string; expires_in?: number };
  if (!data.access_token) throw new Error('Microsoft token exchange returned no access token');
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: data.expires_in ? new Date(Date.now() + data.expires_in * 1000) : undefined,
  };
}

export async function refreshOutlookToken(refreshToken: string): Promise<MailboxTokens> {
  const res = await fetch(MICROSOFT_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      refresh_token: refreshToken,
      client_id: clientId(),
      client_secret: clientSecret(),
      grant_type: 'refresh_token',
      scope: OUTLOOK_SCOPES,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error('Microsoft token refresh failed');
  const data = await res.json() as { access_token?: string; refresh_token?: string; expires_in?: number };
  if (!data.access_token) throw new Error('Microsoft token refresh returned no access token');
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? refreshToken,
    expiresAt: data.expires_in ? new Date(Date.now() + data.expires_in * 1000) : undefined,
  };
}

export async function outlookProfile(accessToken: string): Promise<{ emailAddress: string }> {
  const res = await fetch(`${GRAPH_API}/me?$select=mail,userPrincipalName`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error('Could not read the Outlook profile');
  const data = await res.json() as { mail?: string; userPrincipalName?: string };
  return { emailAddress: data.mail || data.userPrincipalName || '' };
}

interface GraphEmailAddress { emailAddress?: { address?: string; name?: string } }
interface GraphMessage {
  id?: string;
  conversationId?: string;
  subject?: string;
  from?: GraphEmailAddress;
  toRecipients?: GraphEmailAddress[];
  ccRecipients?: GraphEmailAddress[];
  body?: { contentType?: string; content?: string };
  bodyPreview?: string;
  receivedDateTime?: string;
  isRead?: boolean;
}

function addresses(list: GraphEmailAddress[] | undefined): string[] {
  return (list ?? [])
    .map((entry) => entry.emailAddress?.address?.toLowerCase() ?? '')
    .filter(Boolean);
}

/** Graph message → the provider-independent shape. */
export function mapGraphMessage(raw: unknown): SyncedEmail {
  const message = (raw ?? {}) as GraphMessage;
  const received = message.receivedDateTime ? new Date(message.receivedDateTime) : null;
  const isHtml = (message.body?.contentType ?? '').toLowerCase() === 'html';

  return {
    providerMessageId: message.id ?? '',
    providerThreadId: message.conversationId ?? message.id ?? '',
    subject: message.subject ?? '',
    fromEmail: message.from?.emailAddress?.address?.toLowerCase() ?? '',
    toEmails: addresses(message.toRecipients),
    ccEmails: addresses(message.ccRecipients),
    snippet: message.bodyPreview ?? '',
    bodyText: isHtml ? '' : (message.body?.content ?? ''),
    bodyHtml: isHtml ? (message.body?.content ?? null) : null,
    sentAt: received && !Number.isNaN(received.getTime()) ? received : null,
    isRead: message.isRead !== false,
  };
}

async function listOutlookMessages(
  accessToken: string,
  options: { after?: Date; maxResults?: number } = {},
): Promise<string[]> {
  const params = new URLSearchParams({
    '$top': String(options.maxResults ?? 25),
    '$select': 'id,receivedDateTime',
    '$orderby': 'receivedDateTime desc',
  });
  if (options.after) params.set('$filter', `receivedDateTime ge ${options.after.toISOString()}`);

  const res = await fetch(`${GRAPH_API}/me/messages?${params.toString()}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`Outlook message list failed (HTTP ${res.status})`);
  const data = await res.json() as { value?: { id: string }[] };
  return (data.value ?? []).map((message) => message.id);
}

async function getOutlookMessage(accessToken: string, messageId: string): Promise<SyncedEmail> {
  const res = await fetch(`${GRAPH_API}/me/messages/${encodeURIComponent(messageId)}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`Outlook message read failed (HTTP ${res.status})`);
  return mapGraphMessage(await res.json());
}

export const outlookProvider: MailProvider = {
  type: 'outlook_mail',
  refresh: refreshOutlookToken,
  list: listOutlookMessages,
  get: getOutlookMessage,
};
