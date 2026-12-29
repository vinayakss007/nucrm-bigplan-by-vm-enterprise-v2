/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { createContractSchema } from '@/lib/api/schemas';
import { parsePageLimit } from '@/lib/api/query-params';
import { db } from '@/drizzle/db';
import { contracts } from '@/drizzle/schema';
import { eq, and, desc, count, isNull } from 'drizzle-orm';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { withApiRoute } from '@/lib/api/with-api-route';
import { stripTenantId, stripTenantIdMany } from '@/lib/api/strip-tenant-id';
import { logError } from '@/lib/errors-server';
import { clientDbErrorResponse } from '@/lib/api/db-client-error';

export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    const deny = requirePerm(ctx, 'contracts.view');
    if (deny) return deny;
    const { tenantId } = ctx;

    const { searchParams } = new URL(request.url);
    const status = searchParams.get('status');
    const _contactId = searchParams.get('contactId');
    const { page, limit, offset } = parsePageLimit(searchParams);

    // Soft-deleted contracts (deletedAt set by DELETE /contracts/[id]) must
    // not appear in the list or inflate the pagination total (#2236).
    const filters = [eq(contracts.tenantId, tenantId), isNull(contracts.deletedAt)];
    if (status) {
      filters.push(eq(contracts.status, status));
    }

    const results = await db.select().from(contracts).where(and(...filters)).orderBy(desc(contracts.startDate)).limit(limit).offset(offset);
    // #3737: the count must describe the SAME filtered set as the rows above —
    // a status filter that is applied only to the rows breaks every page after 1.
    const countResult = await db.select({ count: count() }).from(contracts).where(and(...filters));
    const total = countResult[0]?.count ?? 0;

    return NextResponse.json({ contracts: stripTenantIdMany(results), total, page, limit, totalPages: Math.ceil(total / limit) });
  } catch (error) {
    await logError({ error, context: 'tenant/contracts GET', requestMethod: 'GET' });
    return NextResponse.json({ error: 'Failed to fetch contracts' }, { status: 500 });
  }
});

export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const limited = await rateLimitMutating(request, 'contracts', 'post');
    if (limited) return limited;

    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    const deny = requirePerm(ctx, 'contracts.create');
    if (deny) return deny;
    const { tenantId, userId } = ctx;

    const rawBody = await readJsonBody(request);
    const validated = validateBody(createContractSchema, rawBody);
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;
    const { contact_id: contactId, company_id: companyId, title, type: contractType, start_date: startDate, end_date: endDate, value: totalValue, description, terms, status } = v;

    if (!title || !startDate) {
      return NextResponse.json({ error: 'Title and start date are required' }, { status: 400 });
    }

    const [contract] = await db.insert(contracts).values({
      tenantId,
      contactId: contactId || null,
      companyId: companyId || null,
      title,
      contractNumber: null,
      // 'other' is not in chk_contracts_contract_type, so this default made
      // every create that omitted `type` fail on its own INSERT.
      contractType: contractType ?? 'service',
      status: status ?? 'draft',
      startDate: new Date(startDate).toISOString().slice(0, 10),
      endDate: endDate ? new Date(endDate).toISOString().slice(0, 10) : null,
      totalValue: totalValue ? String(totalValue) : null,
      billingFrequency: null,
      terms,
      notes: description,
      documentUrl: null,
      createdBy: userId,
    }).returning();

    return NextResponse.json({ contract: stripTenantId(contract) }, { status: 201 });
  } catch (error) {
    // Postgres rejecting the caller's status is a bad request, not a server
    // fault; this literal 500 hid it from withApiRoute's classifier.
    const clientErr = clientDbErrorResponse(error, 'POST');
    if (clientErr) return clientErr;
    await logError({ error, context: 'tenant/contracts POST', requestMethod: 'POST' });
    return NextResponse.json({ error: 'Failed to create contract' }, { status: 500 });
  }
});