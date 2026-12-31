/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { validateTwilioSignature, handleIncomingSMS, updateDeliveryStatus } from '@/lib/sms';
import type { IncomingSMSPayload, DeliveryStatusPayload } from '@/lib/sms';
import { checkPublicRateLimit } from '@/lib/rate-limit-simple';
import { readJsonBody } from '@/lib/api/validate';
import { logError } from '@/lib/errors-server';
import { allowUnverifiedWebhooks } from '@/lib/webhooks/verification-skip';
import { twilioDeliveryStatusSchema, twilioIncomingSmsSchema } from '@/lib/api/schemas/zod-last';

/**
 * Twilio SMS Webhook Handler
 *
 * Public endpoint (no auth required). Validates via Twilio signature.
 * Handles both incoming SMS and delivery status callbacks.
 */
export async function POST(req: NextRequest) {
  try {
    // Rate limit public endpoint
    const rateLimited = await checkPublicRateLimit(req, { max: 100, windowMs: 60_000, prefix: 'sms-webhook' });
    if (rateLimited) return rateLimited;
    const contentType = req.headers.get('content-type') || '';
    let params: Record<string, string> = {};

    if (contentType.includes('application/x-www-form-urlencoded')) {
      const text = await req.text();
      const urlParams = new URLSearchParams(text);
      urlParams.forEach((value, key) => {
        params[key] = value;
      });
    } else {
      params = await readJsonBody(req);
    }

    // Validate Twilio signature whenever an auth token is configured.
    // Fail-closed when no token is configured, unless ALLOW_INSECURE_WEBHOOKS=true (#4505; was: NODE_ENV name).
    if (process.env['TWILIO_AUTH_TOKEN']) {
      const signature = req.headers.get('x-twilio-signature') || '';
      const url = req.url;
      if (!validateTwilioSignature(signature, url, params)) {
        return NextResponse.json({ error: 'Invalid signature' }, { status: 403 });
      }
    } else if (!allowUnverifiedWebhooks()) {
      await logError({ error: new Error('TWILIO_AUTH_TOKEN is not set. Rejecting webhook request.'), context: 'sms-webhook config', requestMethod: 'POST' });
      return NextResponse.json({ error: 'SMS webhook secret not configured' }, { status: 403 });
    } else {
      void logError({ error: new Error('TWILIO_AUTH_TOKEN is not set — skipping signature validation (ALLOW_INSECURE_WEBHOOKS=true)'), context: 'sms-webhook signature validation', level: 'warning' });
    }

    // #5308: parse only after the signature check above, which ran on the
    // params exactly as Twilio sent them. Delivery status wins over inbound,
    // as before; anything else is the 400 this route always answered.
    const status = twilioDeliveryStatusSchema.safeParse(params);
    const incoming = status.success ? null : twilioIncomingSmsSchema.safeParse(params);

    // Handle delivery status updates
    if (status.success) {
      const p = status.data;
      const payload: DeliveryStatusPayload = {
        MessageSid: p.MessageSid,
        MessageStatus: p.MessageStatus,
        ErrorCode: p.ErrorCode,
        ErrorMessage: p.ErrorMessage,
      };
      const result = await updateDeliveryStatus(payload);
      return NextResponse.json(result);
    }

    // Handle incoming SMS
    if (incoming?.success) {
      const p = incoming.data;
      // Determine tenant from the custom parameter or the configured default
      const tenantId = p.TenantId || process.env['DEFAULT_TENANT_ID'] || '';
      const payload: IncomingSMSPayload = {
        From: p.From,
        To: p.To || '',
        Body: p.Body,
        MessageSid: p.MessageSid || '',
        AccountSid: p.AccountSid,
        NumMedia: p.NumMedia,
      };
      const _result = await handleIncomingSMS(payload, tenantId);
      // Return TwiML empty response
      return new NextResponse(
        '<?xml version="1.0" encoding="UTF-8"?><Response></Response>',
        { status: 200, headers: { 'Content-Type': 'text/xml' } }
      );
    }

    void logError({
      error: new Error('SMS webhook payload failed validation'),
      context: 'sms-webhook payload',
      level: 'warning',
      metadata: { issues: (incoming?.error ?? status.error).issues.slice(0, 10).map((i) => `${i.path.join('.')}: ${i.message}`) },
    });
    return NextResponse.json({ error: 'Unrecognized webhook payload' }, { status: 400 });
  } catch (err) {
    return apiError(err);
  }
}
