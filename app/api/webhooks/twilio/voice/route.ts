/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { validateTwilioSignature } from '@/lib/sms';
import { logError } from '@/lib/errors-server';
import { NO_USER_SENTINEL, withTenantContext } from '@/lib/db/rls';
import { callLogs, voiceCalls } from '@/drizzle/schema';
import { mapCallStatus } from '@/lib/voice/twilio';
import { apiFail } from '@/lib/api/api-envelope';

/**
 * Twilio Voice status + recording callback (#4764).
 *
 * Public by necessity (Twilio has no CRM session), so the request is
 * authenticated by the X-Twilio-Signature HMAC over the exact URL + params.
 * The call and tenant are named in that signed URL, and every read/write runs
 * under the tenant's own RLS context. Twilio answers with TwiML, so a callback
 * that updates nothing still gets a valid empty response.
 *
 * Idempotent: the completed call_log is written only on the transition into
 * `completed`, because Twilio retries callbacks.
 */
export async function POST(request: NextRequest) {
  const params: Record<string, string> = {};
  new URLSearchParams(await request.text()).forEach((value, key) => {
    params[key] = value;
  });

  if (!process.env['TWILIO_AUTH_TOKEN']) {
    void logError({ error: new Error('TWILIO_AUTH_TOKEN is not set. Rejecting voice webhook.'), context: 'twilio-voice-webhook config' });
    return NextResponse.json(apiFail('FORBIDDEN', 'Voice webhook secret not configured'), { status: 403 });
  }
  const signature = request.headers.get('x-twilio-signature') || '';
  if (!validateTwilioSignature(signature, request.url, params)) {
    return NextResponse.json(apiFail('FORBIDDEN', 'Invalid signature'), { status: 403 });
  }

  const url = new URL(request.url);
  const tenantId = url.searchParams.get('tenant') || '';
  const callId = url.searchParams.get('call') || '';
  const action = url.searchParams.get('action') || 'status';
  if (!tenantId || !callId) {
    return NextResponse.json(apiFail('BAD_REQUEST', 'Missing call reference'), { status: 400 });
  }

  try {
    await withTenantContext(tenantId, NO_USER_SENTINEL, async (tx) => {
      const [row] = await tx
        .select({
          id: voiceCalls.id,
          contactId: voiceCalls.contactId,
          callSid: voiceCalls.callSid,
          status: voiceCalls.status,
        })
        .from(voiceCalls)
        .where(eq(voiceCalls.id, callId))
        .limit(1);
      if (!row) return;
      // A callback for a different SID must not touch this row.
      if (row.callSid && params['CallSid'] && row.callSid !== params['CallSid']) return;

      if (action === 'recording' || params['RecordingUrl']) {
        await tx
          .update(voiceCalls)
          .set({ recordingUrl: params['RecordingUrl'] || null, updatedAt: new Date() })
          .where(eq(voiceCalls.id, callId));
        return;
      }

      const status = mapCallStatus(params['CallStatus']);
      const duration = Number(params['CallDuration'] || 0);
      const safeDuration = Number.isFinite(duration) ? duration : 0;

      await tx
        .update(voiceCalls)
        .set({
          status,
          durationSeconds: safeDuration,
          ...(status === 'completed' || status === 'failed' ? { completedAt: new Date() } : {}),
          updatedAt: new Date(),
        })
        .where(eq(voiceCalls.id, callId));

      if (status === 'completed' && row.status !== 'completed' && row.contactId) {
        await tx.insert(callLogs).values({
          tenantId,
          contactId: row.contactId,
          direction: 'outbound',
          duration: safeDuration,
          phoneNumber: params['To'] || null,
          recordedUrl: params['RecordingUrl'] || null,
          notes: params['RecordingUrl']
            ? `Voice call (recording available)`
            : 'Voice call',
        });
      }
    });

    return new NextResponse('<Response></Response>', {
      status: 200,
      headers: { 'Content-Type': 'text/xml' },
    });
  } catch (err) {
    void logError({ error: err, context: 'webhooks/twilio-voice' });
    return NextResponse.json(apiFail('INTERNAL_ERROR', 'Internal server error'), { status: 500 });
  }
}
