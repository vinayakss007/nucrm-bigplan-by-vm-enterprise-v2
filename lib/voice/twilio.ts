/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * Programmable Voice over Twilio (#4764).
 *
 * `voice_calls` existed since the schema was written and nothing ever read or
 * wrote it: calls were manual log rows with a pasted recording URL. This module
 * is the provider half of a real call:
 *
 *   - place an outbound call with inline TwiML (no extra public TwiML route),
 *     a status callback and optional recording callback;
 *   - map Twilio's status vocabulary onto ours;
 *   - hang up.
 *
 * The tenant's Twilio account is deployment config (`TWILIO_*`), the same one
 * the SMS channel uses; `TWILIO_VOICE_NUMBER` falls back to `TWILIO_FROM_NUMBER`.
 */
import { safeFetch } from '@/lib/security/ssrf';

const TWILIO_API = 'https://api.twilio.com/2010-04-01';

export interface VoiceConfig {
  accountSid: string;
  authToken: string;
  fromNumber: string;
}

export function voiceConfig(env: Record<string, string | undefined> = process.env): VoiceConfig {
  return {
    accountSid: env['TWILIO_ACCOUNT_SID'] || '',
    authToken: env['TWILIO_AUTH_TOKEN'] || '',
    fromNumber: env['TWILIO_VOICE_NUMBER'] || env['TWILIO_FROM_NUMBER'] || '',
  };
}

export function isVoiceConfigured(env: Record<string, string | undefined> = process.env): boolean {
  const config = voiceConfig(env);
  return Boolean(config.accountSid && config.authToken && config.fromNumber);
}

/** E.164-ish normalisation: digits only, 8–15 of them. Null when unusable. */
export function normalizePhone(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!/^\+?[0-9][0-9\s().-]*$/.test(trimmed)) return null;
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length < 8 || digits.length > 15) return null;
  return `+${digits}`;
}

export function escapeXml(value: string): string {
  return value.replace(/[<>&'"]/g, (char) => (
    { '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[char] ?? char
  ));
}

/**
 * Inline TwiML for an outbound call: say the message, optionally record, hang up.
 * `recordingCallbackUrl` must be absolute; Twilio posts the finished recording
 * there, which is how `voice_calls.recording_url` gets filled.
 */
export function buildVoiceTwiML(options: { message?: string; recordingCallbackUrl?: string }): string {
  const parts = ['<?xml version="1.0" encoding="UTF-8"?>', '<Response>'];
  if (options.message) parts.push(`<Say voice="Polly.Joanna">${escapeXml(options.message)}</Say>`);
  if (options.recordingCallbackUrl) {
    parts.push(`<Record maxLength="3600" playBeep="true" recordingStatusCallback="${escapeXml(options.recordingCallbackUrl)}" recordingStatusCallbackMethod="POST" />`);
  }
  parts.push('<Hangup />', '</Response>');
  return parts.join('');
}

/** Twilio's call status → the value stored on `voice_calls.status`. */
export function mapCallStatus(twilioStatus: string | null | undefined): string {
  switch ((twilioStatus ?? '').toLowerCase()) {
    case 'queued':
    case 'initiated':
      return 'queued';
    case 'ringing':
      return 'ringing';
    case 'in-progress':
    case 'answered':
      return 'in_progress';
    case 'completed':
      return 'completed';
    case 'busy':
    case 'no-answer':
    case 'failed':
    case 'canceled':
      return 'failed';
    default:
      return 'queued';
  }
}

export type PlaceCallResult =
  | { success: true; callSid: string }
  | { success: false; error: string };

export async function placeOutboundCall(args: {
  to: string;
  message?: string;
  statusCallbackUrl: string;
  recordingCallbackUrl?: string;
  fromNumber?: string;
}): Promise<PlaceCallResult> {
  const config = voiceConfig();
  if (!config.accountSid || !config.authToken || !(args.fromNumber || config.fromNumber)) {
    return { success: false, error: 'Voice calling is not configured (TWILIO_ACCOUNT_SID / TWILIO_AUTH_TOKEN / TWILIO_VOICE_NUMBER)' };
  }

  const form = new URLSearchParams({
    To: args.to,
    From: args.fromNumber || config.fromNumber,
    Twiml: buildVoiceTwiML({ message: args.message, recordingCallbackUrl: args.recordingCallbackUrl }),
    StatusCallback: args.statusCallbackUrl,
    StatusCallbackMethod: 'POST',
    StatusCallbackEvent: 'initiated ringing answered completed',
  });

  try {
    const res = await safeFetch(`${TWILIO_API}/Accounts/${config.accountSid}/Calls.json`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${config.accountSid}:${config.authToken}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      return { success: false, error: `Twilio returned HTTP ${res.status}${text ? `: ${text.slice(0, 200)}` : ''}` };
    }
    const data = await res.json() as { sid?: string };
    if (!data.sid) return { success: false, error: 'Twilio returned no call SID' };
    return { success: true, callSid: data.sid };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : 'Voice call failed' };
  }
}

export async function hangupCall(callSid: string): Promise<{ success: boolean; error?: string }> {
  const config = voiceConfig();
  if (!config.accountSid || !config.authToken) return { success: false, error: 'Voice calling is not configured' };
  try {
    const res = await safeFetch(`${TWILIO_API}/Accounts/${config.accountSid}/Calls/${encodeURIComponent(callSid)}.json`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${config.accountSid}:${config.authToken}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ Status: 'completed' }).toString(),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return { success: false, error: `Twilio returned HTTP ${res.status}` };
    return { success: true };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : 'Hangup failed' };
  }
}
