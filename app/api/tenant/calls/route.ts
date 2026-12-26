/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { requireAuth, requirePerm, can } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { callLogs } from '@/drizzle/schema';
import { contacts, companies, users } from '@/drizzle/schema';
import { eq, and, desc, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { uuidIdSchema, uuidIdSchemaWith } from '@/lib/validation/uuid';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { withApiRoute } from '@/lib/api/with-api-route';
import { parseLimitOffset } from '@/lib/api/query-params';
import { stripTenantId } from '@/lib/api/strip-tenant-id';

const createCallSchema = z.object({
  contact_id: uuidIdSchemaWith('contact_id must be a valid UUID'),
  company_id: uuidIdSchema.optional().nullable(),
  deal_id: uuidIdSchema.optional().nullable(),
  direction: z.enum(['inbound', 'outbound']).optional().default('outbound'),
  duration: z.number().int().min(0).optional().default(0),
  notes: z.string().max(5000).optional().nullable(),
  phone_number: z.string().max(30).optional().nullable(),
  recorded_url: z.string().max(500).optional().nullable(),
  assigned_to: uuidIdSchema.optional().nullable(),
});

/**
 * POST /api/tenant/calls
 * Log a call (inbound/outbound) with duration, notes, linked contact
 */
export const POST = withApiRoute(async (req: NextRequest) => {
  try {
    const limited = await rateLimitMutating(req, 'calls', 'post');
    if (limited) return limited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    const deny = requirePerm(ctx, 'contacts.edit');
    if (deny) return deny;

    const raw = await readJsonBody(req);
    const parsed = validateBody(createCallSchema, raw);
    if (parsed instanceof NextResponse) return parsed;
    const { contact_id, company_id, deal_id, direction, duration, notes, phone_number, recorded_url, assigned_to } = parsed.data;

    // Verify contact belongs to tenant
    const [contact] = await db.select({ id: contacts.id })
      .from(contacts)
      .where(and(
        eq(contacts.id, contact_id),
        eq(contacts.tenantId, ctx.tenantId),
        isNull(contacts.deletedAt)
      ))
      .limit(1);
      
    if (!contact) {
      return NextResponse.json({ error: 'Contact not found' }, { status: 404 });
    }

    const [call] = await db.insert(callLogs).values({
      tenantId: ctx.tenantId,
      contactId: contact_id,
      companyId: company_id ?? null,
      dealId: deal_id ?? null,
      userId: ctx.userId,
      direction,
      duration,
      notes: notes ?? null,
      phoneNumber: phone_number ?? null,
      recordedUrl: recorded_url ?? null,
      assignedTo: assigned_to ?? null,
    }).returning();

    return NextResponse.json({ data: stripTenantId(call) }, { status: 201 });
 
 
  } catch (err) {
    return apiError(err);
  }
});

/**
 * GET /api/tenant/calls
 * List call logs with optional contact filter
 */
export const GET = withApiRoute(async (req: NextRequest) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    // #2722: this used to be `if (!can(ctx, 'contacts.view_all')) { … }` with an
    // empty body, so the only verb on call_logs without a gate was its own read.
    // The list returns the joined contact's name and email (below) alongside the
    // call notes, phone number and recording URL, which contacts/[id] refuses a
    // caller without this permission. `view_all` keeps its old meaning here —
    // whether you may see OTHER people's logs — and is applied further down.
    const deny = requirePerm(ctx, 'contacts.view');
    if (deny) return deny;

    const { searchParams } = new URL(req.url);
    const contactId = searchParams.get('contact_id');
    const dealId = searchParams.get('deal_id');
    const { limit, offset } = parseLimitOffset(searchParams, { defaultLimit: 50, maxLimit: 100 });

    const filters = [
      eq(callLogs.tenantId, ctx.tenantId),
      // #2719: `DELETE /calls/:id` is a soft delete, so a tombstoned log kept
      // listing — notes, phone number and recording URL and all — while PATCH
      // and DELETE on that very row already refuse it.
      isNull(callLogs.deletedAt),
      // On the join partner, the way #2556 requires: a soft-deleted contact was
      // still feeding firstName / lastName / email into every log that
      // references them. An absent partner yields NULL for this column and
      // `NULL IS NULL` is true, so a log whose contact was removed entirely
      // (contactId is nullable, `onDelete: 'set null'`) stays visible.
      isNull(contacts.deletedAt),
    ];

    if (contactId) {
      filters.push(eq(callLogs.contactId, contactId));
    }

    if (dealId) {
      filters.push(eq(callLogs.dealId, dealId));
    }

    // Only admin can view all calls, others see only their own
    if (!can(ctx, 'contacts.view_all')) {
      filters.push(eq(callLogs.userId, ctx.userId));
    }

    const calls = await db.select({
      id: callLogs.id,
      tenantId: callLogs.tenantId,
      contactId: callLogs.contactId,
      companyId: callLogs.companyId,
      dealId: callLogs.dealId,
      userId: callLogs.userId,
      direction: callLogs.direction,
      duration: callLogs.duration,
      notes: callLogs.notes,
      phoneNumber: callLogs.phoneNumber,
      recordedUrl: callLogs.recordedUrl,
      metadata: callLogs.metadata,
      assignedTo: callLogs.assignedTo,
      createdAt: callLogs.createdAt,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      email: contacts.email,
      companyName: companies.name,
      userName: users.fullName,
    })
    .from(callLogs)
    .leftJoin(contacts, eq(contacts.id, callLogs.contactId))
    .leftJoin(companies, eq(companies.id, callLogs.companyId))
    .leftJoin(users, eq(users.id, callLogs.userId))
    .where(and(...filters))
    .orderBy(desc(callLogs.createdAt))
    .limit(limit)
    .offset(offset);

    return NextResponse.json({ data: calls });
 
 
  } catch (err) {
    return apiError(err);
  }
});
