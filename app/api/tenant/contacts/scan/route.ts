/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { checkRateLimit } from '@/lib/rate-limit';
import { readJsonBody } from '@/lib/api/validate';
import { apiError } from '@/lib/api-error';
import { db } from '@/drizzle/db';
import { contacts, activities, tenants, plans } from '@/drizzle/schema';
import { eq, sql } from 'drizzle-orm';
import { logAudit } from '@/lib/audit';
import { z } from 'zod';
import {
  parseBusinessCard,
  parseVCard,
  normalizePhone,
  normalizeEmail,
  toContactPayload,
  detectDuplicate,
} from '@/lib/field-sales/card-scanner';
import { logError } from '@/lib/errors-server';
import { withApiRoute } from '@/lib/api/with-api-route';
import { checkLimit, limitsEnforce, planLimitReachedResponse } from '@/lib/usage/middleware';
import { enforceFieldWrite, enforceFieldRead } from '@/lib/rbac/enforce';
import { lockTenantRow } from '@/lib/db/tenant-lock';

const scanBodySchema = z.object({
  text: z.string().min(1, 'Text is required').max(10000, 'Text too long'),
  type: z.enum(['ocr', 'vcard']),
  source: z.enum(['business_card', 'qr_code']).optional(),
});

export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const limited = await checkRateLimit(request, {
      action: 'contacts_scan',
      max: 50,
      windowMinutes: 60,
    });
    if (limited) return limited;

    const deny = requirePerm(ctx, 'contacts.create');
    if (deny) return deny;

    // Plan limit — the pre-flight half. Every other door that adds a contact row
    // (`POST /api/tenant/contacts`, import, the v1 API, inbound webhooks, the
    // lead resolver) has asked this since #3409, and the card scanner did not: a
    // tenant at its `maxContacts` ceiling could keep creating contacts by
    // scanning business cards. This is also the half that records the violation
    // and alerts the owner; the fence inside the transaction cannot do that.
    const overLimit = await checkLimit(ctx, 'contacts');
    if (overLimit) return overLimit;

    const body = await readJsonBody(request);

    // Validate input
    const parsed = scanBodySchema.safeParse(body);
    if (!parsed.success) {
      const errors = parsed.error.issues.map(e => ({
        field: e.path.join('.'),
        message: e.message,
      }));
      return NextResponse.json(
        { error: 'Validation failed', details: errors },
        { status: 400 },
      );
    }

    const { text, type, source } = parsed.data;

    // Parse the scanned text
    const scannedCard = type === 'vcard' ? parseVCard(text) : parseBusinessCard(text);

    // Normalize extracted data
    const normalizedEmail = scannedCard.email
      ? normalizeEmail(scannedCard.email)
      : undefined;
    const normalizedPhone = scannedCard.phone
      ? normalizePhone(scannedCard.phone)
      : undefined;

    // Check for duplicates
    const duplicateResult = await detectDuplicate(
      normalizedEmail,
      normalizedPhone,
      ctx.tenantId,
    );

    if (duplicateResult.isDuplicate) {
      return NextResponse.json(
        {
          contact: null,
          isDuplicate: true,
          duplicateId: duplicateResult.duplicateId,
          parsed: scannedCard,
        },
        { status: 409 },
      );
    }

    // Convert to contact payload and create
    const payload = toContactPayload(scannedCard, ctx.tenantId, ctx.userId);
    const leadSource = source === 'qr_code' ? 'qr_code_scan' : 'business_card_scan';

    // #2618 — the scan path wrote card data straight into contact columns with
    // no field_permissions check. Normalize the camel payload to the column
    // vocabulary, strip restricted keys, and fail closed (403) if a required
    // column like first_name would vanish mid-insert.
    const toSnake = (k: string) => k.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
    const toCamel = (k: string) => k.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());
    const { body: allowedSnake, stripped } = await enforceFieldWrite(
      ctx, 'contacts', Object.fromEntries(Object.entries(payload).map(([k, v]) => [toSnake(k), v])),
    );
    if (stripped.includes('first_name')) {
      return NextResponse.json(
        { error: `field_permissions restricts: ${stripped.join(', ')}` },
        { status: 403 },
      );
    }
    const gatedPayload = Object.fromEntries(
      Object.entries(allowedSnake).map(([k, v]) => [toCamel(k), v]),
    ) as ReturnType<typeof toContactPayload>;

    // #3409 — the pre-flight is a pre-flight: it reads a count and returns before
    // anything is locked, so two concurrent scans both read "one seat left" and
    // both commit. The decision that counts is taken here, against the tenant row
    // locked FOR UPDATE, so the ceiling and the write are one atomic act.
    const enforceLimits = limitsEnforce(ctx);

    const admission = await db.transaction(async (tx) => {
      await lockTenantRow(tx, ctx.tenantId);
      if (enforceLimits) {
        const [locked] = await tx
          .select({ currentContacts: tenants.currentContacts, maxContacts: plans.maxContacts })
          .from(tenants)
          .innerJoin(plans, eq(plans.id, tenants.planId))
          .where(eq(tenants.id, ctx.tenantId))
          .limit(1)
          .for('update');

        const projected = (locked?.currentContacts ?? 0) + 1;
        if (locked?.maxContacts != null && projected > locked.maxContacts) {
          return { admitted: false as const, limit: locked.maxContacts, actual: projected };
        }
      }

      const [c] = await tx
        .insert(contacts)
        .values({
          ...gatedPayload,
          leadSource,
          leadStatus: 'new',
          tags: [],
          customFields: {},
        })
        .returning();

      if (!c) throw new Error('Failed to create contact from scan');

      // Activity log
      await tx
        .insert(activities)
        .values({
          tenantId: ctx.tenantId,
          userId: ctx.userId,
          contactId: c.id,
          entityType: 'contact',
          entityId: c.id,
          eventType: 'contact_created',
          action: 'create',
          description: `Created contact from ${source || 'scan'}: ${c.firstName} ${c.lastName}`.trim(),
        })
        .catch((err) => { void logError({ error: err, context: 'tenant/contacts/scan POST activity log' }); });

      // Increment contact counter — part of the transaction, and never swallowed.
      // #1837/#3409: a best-effort bump is what let a contact commit while the
      // counter stayed behind it, so the tenant got a row no later ceiling check
      // would ever price. COALESCE keeps a NULL counter from being "incremented"
      // into NULL, which would make the tenant costless to every gate after it.
      await tx
        .update(tenants)
        .set({ currentContacts: sql`COALESCE(${tenants.currentContacts}, 0) + 1` })
        .where(eq(tenants.id, ctx.tenantId));

      return { admitted: true as const, contact: c };
    });

    // The row was never inserted, so the tenant gets the same 402 body the
    // pre-flight would have produced — a client cannot tell which half stopped it.
    if (!admission.admitted) {
      return planLimitReachedResponse('contacts', admission.limit, admission.actual);
    }

    const contact = admission.contact;

    // Audit log
    await logAudit({
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      action: 'create',
      entityType: 'contact',
      entityId: contact.id,
      newData: {
        email: payload.email,
        name: `${payload.firstName} ${payload.lastName}`.trim(),
        source: leadSource,
      },
    });

    // #2618 — the created row is the full drizzle record (camelCase columns);
    // project it like every other contact response.
    const [projectedContact] = await enforceFieldRead(ctx, 'contacts', [contact]);
    return NextResponse.json(
      {
        contact: projectedContact,
        isDuplicate: false,
        parsed: scannedCard,
      },
      { status: 201 },
    );
  } catch (err: unknown) {
    await logError({ error: err, context: 'tenant/contacts/scan POST', requestMethod: 'POST' });
    return apiError(err, 'Internal server error', 500);
  }
});
