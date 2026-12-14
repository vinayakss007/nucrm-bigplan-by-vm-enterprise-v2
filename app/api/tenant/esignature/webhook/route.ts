/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { logError } from '@/lib/errors-server';
import { handleSigningWebhook, getProviderAdapter } from '@/lib/esignature';
import type { SigningProvider, SigningEventType } from '@/lib/esignature';
import { checkPublicRateLimit } from '@/lib/rate-limit-simple';
import { apiFail } from '@/lib/api/api-envelope'; // #3408: canonical envelope (route's ledger entry removed)

// #4503: structural shape of the provider payloads read below (fields only).
type EsignWebhookBody = {
  envelopeId?: string;
  data?: { envelopeId?: string; recipientEmail?: string };
  event?: string | { event_type?: string; event_metadata?: { related_signature?: { signer_email_address?: string } } };
  status?: string;
  recipientEmail?: string;
  signature_request?: { signature_request_id?: string };
  externalId?: string;
  signerEmail?: string;
  [key: string]: unknown;
};

/**
 * POST /api/tenant/esignature/webhook
 * Handle provider webhooks (DocuSign, HelloSign).
 * No auth required - validated by provider-specific means.
 */
export async function POST(req: NextRequest) {
  try {
    // Rate limit public endpoint
    const rateLimited = await checkPublicRateLimit(req, { max: 100, windowMs: 60_000, prefix: 'esign-webhook' });
    if (rateLimited) return rateLimited;
    // #4503: read the RAW body once and verify the HMAC over those bytes.
    // Providers sign what they sent; HMAC over re-serialized JSON (the old
    // readJsonBody path) differs in key order/whitespace and dropped genuine
    // events. The 1 MB cap readJsonBody enforced is kept explicitly.
    const rawBody = await req.text();
    if (rawBody.length > 1_000_000) {
      return NextResponse.json(apiFail('PAYLOAD_TOO_LARGE', 'Payload too large'), { status: 413 });
    }
    let body: EsignWebhookBody;
    try {
      body = JSON.parse(rawBody) as EsignWebhookBody;
    } catch {
      return NextResponse.json(apiFail('INVALID_JSON_BODY', 'Invalid JSON body'), { status: 400 });
    }
    const { searchParams } = new URL(req.url);
    const provider = searchParams.get('provider') as SigningProvider | null;

    if (!provider || !['docusign', 'hellosign', 'internal'].includes(provider)) {
      return NextResponse.json(
        apiFail('INVALID_PROVIDER', 'Valid provider query parameter is required'),
        { status: 400 }
      );
    }

    // Validate webhook using provider-specific validation
    const adapter = getProviderAdapter(provider);
    const headers: Record<string, string> = {};
    req.headers.forEach((value, key) => {
      headers[key] = value;
    });

    const isValid = adapter.validateWebhook(rawBody, headers);
    if (!isValid) {
      return NextResponse.json(
        apiFail('INVALID_SIGNATURE', 'Invalid webhook signature'),
        { status: 401 }
      );
    }

    // Parse webhook event based on provider
    let externalId: string;
    let event: SigningEventType;
    let signerEmail: string | undefined;

    if (provider === 'docusign') {
      externalId = body.envelopeId || body.data?.envelopeId || '';
      event = mapDocuSignEvent((typeof body.event === 'string' ? body.event : undefined) || body.status || '');
      signerEmail = body.recipientEmail || body.data?.recipientEmail;
    } else if (provider === 'hellosign') {
      externalId = body.signature_request?.signature_request_id || '';
      event = mapHelloSignEvent((typeof body.event === 'object' && body.event ? body.event.event_type : undefined) || '');
      signerEmail = typeof body.event === 'object' && body.event ? body.event.event_metadata?.related_signature?.signer_email_address : undefined;
    } else {
      externalId = body.externalId || '';
      event = ((typeof body.event === 'string' ? body.event : undefined) || 'viewed') as SigningEventType;
      signerEmail = body.signerEmail;
    }

    if (!externalId) {
      return NextResponse.json(
        apiFail('MISSING_REQUEST_ID', 'Could not extract request identifier from webhook payload'),
        { status: 400 }
      );
    }

    const result = await handleSigningWebhook({
      provider,
      externalId,
      event,
      signerEmail,
      metadata: body,
    });

    return NextResponse.json({
      data: { processed: result.updated },
    });
 
 
  } catch (err) {
    void logError({ error: err, context: 'tenant/esignature/webhook' });
    return NextResponse.json(
      apiFail('WEBHOOK_PROCESSING_FAILED', 'Webhook processing failed'),
      { status: 500 }
    );
  }
}

function mapDocuSignEvent(event: string): SigningEventType {
  const map: Record<string, SigningEventType> = {
    'envelope-sent': 'sent',
    'envelope-delivered': 'viewed',
    'envelope-completed': 'signed',
    'recipient-sent': 'sent',
    'recipient-delivered': 'viewed',
    'recipient-completed': 'signed',
    'recipient-declined': 'declined',
    // #3134: these used to hit the `|| 'viewed'` fallback, storing an expired
    // envelope as merely viewed — permanently actionable in the UI.
    'envelope-expired': 'expired',
    'envelope-voided': 'expired',
  };
  return map[event] || 'viewed';
}

function mapHelloSignEvent(eventType: string): SigningEventType {
  const map: Record<string, SigningEventType> = {
    'signature_request_sent': 'sent',
    'signature_request_viewed': 'viewed',
    'signature_request_signed': 'signed',
    'signature_request_declined': 'declined',
    'signature_request_expired': 'expired',
    'signature_request_removed': 'expired',
  };
  return map[eventType] || 'viewed';
}
