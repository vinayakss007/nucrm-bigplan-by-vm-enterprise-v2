/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiError } from '@/lib/api-error';
import { apiFail } from '@/lib/api/api-envelope';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { contacts, voiceCalls } from '@/drizzle/schema';
import { eq, and, isNull } from 'drizzle-orm';
import { uuidIdSchemaWith } from '@/lib/validation/uuid';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { withApiRoute } from '@/lib/api/with-api-route';
import { normalizePhone, placeOutboundCall } from '@/lib/voice/twilio';
import { runtimeAppUrlEnv } from '@/lib/app-url';

const dialSchema = z.object({
  contact_id: uuidIdSchemaWith('contact_id must be a valid UUID'),
  deal_id: uuidIdSchemaWith('deal_id must be a valid UUID').optional().nullable(),
  to: z.string().max(30).optional(),
  message: z.string().max(500).optional(),
});

/**
 * POST /api/tenant/calls/dial
 *
 * #4764: start a real outbound call over the tenant's Twilio voice account.
 * The `voice_calls` row is the provider-side record (SID, status, recording);
 * `call_logs` stays the CRM activity feed, written when the call completes.
 */
export const POST = withApiRoute(async (req: NextRequest) => {
  try {
    const limited = await rateLimitMutating(req, 'calls', 'post');
    if (limited) return limited;

    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    const deny = requirePerm(ctx, 'contacts.edit');
    if (deny) return deny;

    const parsed = validateBody(dialSchema, await readJsonBody(req));
    if (parsed instanceof NextResponse) return parsed;
    const { contact_id, deal_id, to, message } = parsed.data;

    const [contact] = await db
      .select({ id: contacts.id, phone: contacts.phone, firstName: contacts.firstName })
      .from(contacts)
      .where(and(eq(contacts.id, contact_id), eq(contacts.tenantId, ctx.tenantId), isNull(contacts.deletedAt)))
      .limit(1);
    if (!contact) return NextResponse.json(apiFail('NOT_FOUND', 'Contact not found'), { status: 404 });

    const phone = normalizePhone(to ?? contact.phone);
    if (!phone) {
      return NextResponse.json(apiFail('BAD_REQUEST', 'No valid phone number for this contact'), { status: 400 });
    }

    const base = runtimeAppUrlEnv() || new URL(req.url).origin;
    const [row] = await db
      .insert(voiceCalls)
      .values({
        tenantId: ctx.tenantId,
        contactId: contact_id,
        dealId: deal_id ?? null,
        direction: 'outbound',
        status: 'queued',
        metadata: { to: phone, message: message ?? null, userId: ctx.userId },
      })
      .returning({ id: voiceCalls.id });
    if (!row) return NextResponse.json(apiFail('INTERNAL_ERROR', 'Could not create the call'), { status: 500 });

    const callback = `${base}/api/webhooks/twilio/voice?tenant=${ctx.tenantId}&call=${row.id}`;
    const placed = await placeOutboundCall({
      to: phone,
      message: message ?? `Calling you from ${contact.firstName ?? 'our team'}`,
      statusCallbackUrl: callback,
      recordingCallbackUrl: `${callback}&action=recording`,
    });

    if (!placed.success) {
      await db
        .update(voiceCalls)
        .set({
          status: 'failed',
          metadata: { to: phone, message: message ?? null, userId: ctx.userId, error: placed.error },
          updatedAt: new Date(),
        })
        .where(and(eq(voiceCalls.id, row.id), eq(voiceCalls.tenantId, ctx.tenantId)));
      return NextResponse.json(apiFail('BAD_GATEWAY', placed.error), { status: 502 });
    }

    const [updated] = await db
      .update(voiceCalls)
      .set({ callSid: placed.callSid, updatedAt: new Date() })
      .where(and(eq(voiceCalls.id, row.id), eq(voiceCalls.tenantId, ctx.tenantId)))
      .returning({ id: voiceCalls.id, status: voiceCalls.status, callSid: voiceCalls.callSid });

    return NextResponse.json({ data: updated }, { status: 201 });
  } catch (err) {
    return apiError(err);
  }
});
