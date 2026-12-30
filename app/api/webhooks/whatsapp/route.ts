/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { apiError } from '@/lib/api-error';
import { logError } from '@/lib/errors-server';
/**
 * WhatsApp Business API Webhook
 */
import { NextRequest, NextResponse } from 'next/server';
import { createHmac, timingSafeEqual } from 'crypto';
import { verifySecret } from '@/lib/crypto';
import { addJob } from '@/lib/queue';
import { jobIdFor } from '@/lib/queue/job-id';
import { processWhatsAppPayload } from '@/lib/whatsapp/webhook-processor';
import { apiFail } from '@/lib/api/api-envelope';

// ─── GET: Verify Webhook ─────────────────────────────────────────────────────

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const mode = searchParams.get('hub.mode');
  const token = searchParams.get('hub.verify_token');
  const challenge = searchParams.get('hub.challenge');

  const verifyToken = process.env['WHATSAPP_WEBHOOK_VERIFY_TOKEN'];

  // #3298: this was `token === verifyToken`. Beyond the timing side, the empty case
  // failed open — a blank `WHATSAPP_WEBHOOK_VERIFY_TOKEN=` compared equal to a caller
  // sending `hub.verify_token=`, because URLSearchParams answers the empty string
  // rather than null, and the channel subscribed with no credential. verifySecret
  // returns false when either side is empty.
  if (mode === 'subscribe' && verifySecret(token, verifyToken)) {
    return new NextResponse(challenge, { status: 200 });
  }

  return NextResponse.json(apiFail('VERIFICATION_FAILED', 'Verification failed'), { status: 403 });
}

// ─── POST: Receive Messages & Status Updates ─────────────────────────────────

export async function POST(req: NextRequest) {
  try {
    const signature = req.headers.get('x-hub-signature-256');
    const appSecret = process.env['WHATSAPP_APP_SECRET'];

    if (!signature || !appSecret) {
      return NextResponse.json(apiFail('UNAUTHORIZED', 'Unauthorized'), { status: 401 });
    }

    const rawBody = await req.text();
    const expectedSignature = 'sha256=' + createHmac('sha256', appSecret).update(rawBody).digest('hex');

    const signatureBuffer = Buffer.from(signature);
    const expectedBuffer = Buffer.from(expectedSignature);

    if (signatureBuffer.length !== expectedBuffer.length || !timingSafeEqual(signatureBuffer, expectedBuffer)) {
      return NextResponse.json(apiFail('INVALID_SIGNATURE', 'Invalid signature'), { status: 401 });
    }

    const body = JSON.parse(rawBody);

    // #1256: never drop messages on transient failures. Preferred path is the
    // queue (BullMQ; #3411 removed the pg-boss fallback, so an unavailable Redis
    // now rejects the enqueue rather than parking the job where nobody reads it)
    // which retries with exponential backoff. If the
    // queue itself is unavailable, process inline; if that also fails, return
    // 500 so Meta redelivers instead of us acknowledging a lost message.
    let enqueued = false;
    try {
      // Meta redelivers a payload it thinks we missed (lost 200, timeout) with
      // the same bytes, so the body's HMAC is the natural key: a redelivery of
      // a payload still held by the queue is not processed twice.
      await addJob('whatsapp-webhook', body, {
        attempts: 5,
        jobId: jobIdFor('whatsapp-webhook', expectedSignature.slice('sha256='.length)),
      });
      enqueued = true;
    } catch (enqueueErr) {
      void logError({ error: enqueueErr, context: 'webhooks/whatsapp queue unavailable, inline fallback', level: 'warning' });
    }

    if (!enqueued) {
      try {
        await processWhatsAppPayload(body);
      } catch (processErr) {
        void logError({ error: processErr, context: 'webhooks/whatsapp inline processing (500 for Meta redelivery)' });
        return NextResponse.json(apiFail('PROCESSING_FAILED', 'Processing failed'), { status: 500 });
      }
    }

    return NextResponse.json({ success: true });
 
 
  } catch (err) {
    void logError({ error: err, context: 'webhooks/whatsapp' });
    return apiError(err);
  }
}
