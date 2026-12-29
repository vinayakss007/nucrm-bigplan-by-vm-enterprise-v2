/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { firstForeignRef } from '@/lib/records/tenant-refs';
import { createSubscriptionSchema } from '@/lib/api/schemas';
import { db } from '@/drizzle/db';
import { serviceSubscriptions } from '@/drizzle/schema';
import { eq, and, desc, sql, type SQL } from 'drizzle-orm';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { withApiRoute } from '@/lib/api/with-api-route';
import { apiFail } from '@/lib/api/api-envelope';
import { logError } from '@/lib/errors-server';
import { uuidIdSchema } from '@/lib/validation/uuid';

export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    const deny = requirePerm(ctx, 'subscriptions.view');
    if (deny) return deny;
    const { tenantId } = ctx;

    const { searchParams } = new URL(request.url);
    const status = searchParams.get('status');
    const contactIdParam = searchParams.get('contactId');
    const page = Math.max(1, parseInt(searchParams.get('page') || '1') || 1);
    const limit = Math.min(200, Math.max(1, parseInt(searchParams.get('limit') || '50') || 50));

 
 
    const conditions: SQL[] = [eq(serviceSubscriptions.tenantId, tenantId)];
    if (status) conditions.push(eq(serviceSubscriptions.status, status));
    if (contactIdParam) {
      // It was read into `_contactId` and dropped, so a contact-scoped panel
      // listed the whole workspace's subscriptions.
      const parsedContact = uuidIdSchema.safeParse(contactIdParam);
      if (!parsedContact.success) {
        return NextResponse.json(apiFail('INVALID_CONTACT_ID', 'Invalid contactId'), { status: 400 });
      }
      conditions.push(eq(serviceSubscriptions.contactId, parsedContact.data));
    }

    const offset = (page - 1) * limit;
    const results = await db.select().from(serviceSubscriptions).where(and(...conditions)).orderBy(desc(serviceSubscriptions.startDate)).limit(limit).offset(offset);
    const totalRes = await db.select({ count: sql<number>`count(*)::int` }).from(serviceSubscriptions).where(and(...conditions));
    const total = totalRes[0]?.count ?? 0;

    return NextResponse.json({ data: results, total, page, limit, totalPages: Math.ceil(total / limit) });
  } catch (error) {
    await logError({ error, context: 'tenant/subscriptions GET', requestMethod: 'GET' });
    return NextResponse.json({ error: 'Failed to fetch subscriptions' }, { status: 500 });
  }
});

export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const limited = await rateLimitMutating(request, 'subscriptions', 'post');
    if (limited) return limited;
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    const deny = requirePerm(ctx, 'subscriptions.manage');
    if (deny) return deny;
    const { tenantId, userId } = ctx;

    const rawBody = await readJsonBody(request);
    const validated = validateBody(createSubscriptionSchema, rawBody);
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;
    const { contact_id: contactId, company_id: companyId, deal_id: dealId, status, start_date: startDate, end_date: endDate, trial_end_date: trialEndDate, billing_frequency: billingFrequency, auto_renew: autoRenew, name, plan_name: planName, amount, quantity: _quantity } = v;

    if (!startDate || !billingFrequency) {
      return NextResponse.json({ error: 'Start date and billing frequency are required' }, { status: 400 });
    }

    const badRef = await firstForeignRef(db, tenantId, { contact_id: contactId, company_id: companyId, deal_id: dealId });
    if (badRef) return NextResponse.json(apiFail('INVALID_REFERENCE', `${badRef} does not reference a record in this workspace`), { status: 400 });

    // start_date/end_date/trial_end_date are zod `z.string().date()` values and the
    // columns are drizzle `date()` (string mode) — pass the ISO strings through
    // untouched instead of wrapping in Date (which `as any` was hiding).
    const [subscription] = await db.insert(serviceSubscriptions).values({
      tenantId,
      contactId: contactId || null,
      companyId: companyId || null,
      dealId: dealId || null,
      // #2876: the modal asks for a Name, a Plan Name and an Amount and all three were
      // dropped here — the page posted camelCase, this schema declared none of them, so
      // the insert kept its hard-coded 'Subscription' / null / '0'. The amount is what
      // the panel's MRR/ARR header sums, so a $0 mis-stores the tenant's revenue.
      name: name || 'Subscription',
      planName: planName || null,
      status: status ?? 'active',
      startDate,
      currentPeriodStart: startDate,
      currentPeriodEnd: endDate ?? null,
      amount: String(amount ?? 0),
      currency: 'USD',
      billingFrequency,
      autoRenew: autoRenew ?? true,
      paymentMethod: null,
      last4: null,
      trialEndDate: trialEndDate ?? null,
      createdBy: userId,
    }).returning();

    return NextResponse.json({ data: subscription }, { status: 201 });
  } catch (error) {
    await logError({ error, context: 'tenant/subscriptions POST', requestMethod: 'POST' });
    return NextResponse.json({ error: 'Failed to create subscription' }, { status: 500 });
  }
});