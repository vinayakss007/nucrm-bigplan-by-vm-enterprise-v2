/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { logError } from '@/lib/errors-server';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { generateExportData, ExportLimitError } from '@/lib/export';
import { contacts } from '@/drizzle/schema';
import { ownerScope } from '@/lib/api/owner-scope';
import { enforceFieldRead } from '@/lib/rbac/enforce';
import { withApiRoute } from '@/lib/api/with-api-route';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { uuidIdSchema } from '@/lib/validation/uuid';
import { z } from 'zod';

/** The bulk action posts the selected contact ids (#4636). */
const bulkExportSchema = z.object({
  ids: z.array(uuidIdSchema).min(1, 'ids is required').max(1000, 'Export at most 1000 contacts at a time'),
});

const csvResponse = (csv: string) => new NextResponse(csv, {
  status: 200,
  headers: {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="contacts_${new Date().toISOString().split('T')[0]}.csv"`,
  },
});

export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    const deny = requirePerm(ctx, 'contacts.export' as string);
    if (deny) return deny;

    const { searchParams } = new URL(request.url);
    const q = searchParams.get('q') || undefined;

    const csv = await generateExportData({
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      entityType: 'contacts',
      filters: { q },
      // #2677 — the list and the single-record handlers both refuse a caller
      // without `contacts.view_all` unless the contact is theirs
      // (`contacts/route.ts:58-60`, `contacts/[id]/route.ts:83,196,305`); this
      // read the whole tenant, so Export handed a restricted role up to
      // MAX_EXPORT_ROWS rows the UI would not show them.
      scope: ownerScope(ctx, 'contacts.view_all', contacts),
      // #2618 — the CSV used to bypass field_permissions entirely (the deals
      // export was fixed the same way in #2614): drop restricted columns.
      project: (data) => enforceFieldRead(ctx, 'contacts', data),
    });

    return csvResponse(csv);
 
 
  } catch (err) {
    // #H2: an over-limit export is a client-actionable condition, not a server
    // fault — return 413 and tell the user to narrow the filter, and don't page
    // on-call for it.
    if (err instanceof ExportLimitError) {
      return NextResponse.json({ error: err.message }, { status: 413 });
    }
    await logError({ error: err, context: 'tenant/contacts export GET', requestMethod: 'GET' });
    return apiError(err);
  }
});

/**
 * POST /api/tenant/contacts/export
 * Export an explicit selection of contacts (the bulk action in the list UI).
 * Same permission, owner scope and field-read projection as GET.
 */
export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    // #3860: every tenant POST route carries its own limit.
    const limited = await rateLimitMutating(request, 'contacts', 'post');
    if (limited) return limited;

    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    const deny = requirePerm(ctx, 'contacts.export' as string);
    if (deny) return deny;

    const parsed = validateBody(bulkExportSchema, await readJsonBody(request));
    if (parsed instanceof NextResponse) return parsed;

    const csv = await generateExportData({
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      entityType: 'contacts',
      ids: parsed.data.ids,
      scope: ownerScope(ctx, 'contacts.view_all', contacts),
      project: (data) => enforceFieldRead(ctx, 'contacts', data),
    });

    return csvResponse(csv);
  } catch (err) {
    if (err instanceof ExportLimitError) {
      return NextResponse.json({ error: err.message }, { status: 413 });
    }
    await logError({ error: err, context: 'tenant/contacts export POST', requestMethod: 'POST' });
    return apiError(err);
  }
});
