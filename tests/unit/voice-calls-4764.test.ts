/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #4764 — `voice_calls` existed with no writer or reader: calls were manual log
 * rows with a pasted recording URL. This pins the Twilio voice pipeline.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  buildVoiceTwiML,
  escapeXml,
  isVoiceConfigured,
  mapCallStatus,
  normalizePhone,
  voiceConfig,
} from '@/lib/voice/twilio';

const ROOT = new URL('../..', import.meta.url).pathname;
const read = (path: string) => readFileSync(`${ROOT}${path}`, 'utf8');

describe('#4764 voice calls over Twilio', () => {
  it('normalises phone numbers to E.164 and rejects junk', () => {
    expect(normalizePhone('+1 (555) 123-4567')).toBe('+15551234567');
    expect(normalizePhone('555 123 4567')).toBe('+5551234567');
    expect(normalizePhone('12345')).toBeNull();
    expect(normalizePhone('not a phone')).toBeNull();
    expect(normalizePhone(null)).toBeNull();
  });

  it('reads the deployment voice config with a from-number fallback', () => {
    expect(voiceConfig({ TWILIO_ACCOUNT_SID: 'AC1', TWILIO_AUTH_TOKEN: 't', TWILIO_FROM_NUMBER: '+15550001' }))
      .toEqual({ accountSid: 'AC1', authToken: 't', fromNumber: '+15550001' });
    expect(voiceConfig({ TWILIO_VOICE_NUMBER: '+15550002', TWILIO_FROM_NUMBER: '+15550001' }).fromNumber).toBe('+15550002');
    expect(isVoiceConfigured({ TWILIO_ACCOUNT_SID: 'AC1', TWILIO_AUTH_TOKEN: 't' })).toBe(false);
    expect(isVoiceConfigured({ TWILIO_ACCOUNT_SID: 'AC1', TWILIO_AUTH_TOKEN: 't', TWILIO_VOICE_NUMBER: '+1' })).toBe(true);
  });

  it('builds escaped TwiML with an optional recording callback', () => {
    expect(escapeXml(`<a & "b">`)).toBe('&lt;a &amp; &quot;b&quot;&gt;');
    const twiml = buildVoiceTwiML({ message: 'Hi <there>', recordingCallbackUrl: 'https://crm.test/hook?call=1&action=recording' });
    expect(twiml).toContain('<Say voice="Polly.Joanna">Hi &lt;there&gt;</Say>');
    expect(twiml).toContain('recordingStatusCallback="https://crm.test/hook?call=1&amp;action=recording"');
    expect(twiml).toContain('<Hangup />');
    expect(buildVoiceTwiML({ message: 'no recording' })).not.toContain('<Record');
  });

  it('maps Twilio statuses onto the stored vocabulary', () => {
    expect(mapCallStatus('queued')).toBe('queued');
    expect(mapCallStatus('in-progress')).toBe('in_progress');
    expect(mapCallStatus('completed')).toBe('completed');
    expect(mapCallStatus('no-answer')).toBe('failed');
    expect(mapCallStatus('busy')).toBe('failed');
    expect(mapCallStatus(undefined)).toBe('queued');
  });

  it('the dial route starts a provider call and the webhook records it', () => {
    const dial = read('app/api/tenant/calls/dial/route.ts');
    expect(dial).toContain('voiceCalls');
    expect(dial).toContain('placeOutboundCall');
    expect(dial).toContain('eq(contacts.tenantId, ctx.tenantId)');

    const webhook = read('app/api/webhooks/twilio/voice/route.ts');
    expect(webhook).toContain('validateTwilioSignature');
    expect(webhook).toContain('withTenantContext');
    expect(webhook).toContain('recordingUrl');

    expect(read('proxy.ts')).toContain("'/api/webhooks/twilio'");
    expect(read('components/tenant/call-logger.tsx')).toContain("'/api/tenant/calls/dial'");
  });
});
