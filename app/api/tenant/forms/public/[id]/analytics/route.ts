/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { forms, tenants } from '@/drizzle/schema';
import { eq, and, sql } from 'drizzle-orm';
import { isEntityId } from '@/lib/id';
import { withFormLookupContext } from '@/lib/db/form-capture-context';
import { withTenantContext, NO_USER_SENTINEL } from '@/lib/db/rls';
import { checkRateLimit } from '@/lib/rate-limit';
import { isTenantServingPublicForms } from '@/lib/forms/public-tenant-status';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { z } from 'zod';
import { logError } from '@/lib/errors-server';
import { apiFail, apiOk } from '@/lib/api/api-envelope';

/**
 * Public embed-form analytics (#4598).
 *
 * The embed widget (`app/api/embed/form.js/route.ts`) POSTs `{type:'view'}`
 * on render and `{type:'submit'}` after a successful submit to
 * `/api/tenant/forms/public/<id>/analytics` — a route that did not exist, so
 * every tracking call 404'd in the visitor's console and views were never
 * counted. This is that route: anonymous like its sibling public GET, so the
 * form is resolved through the SELECT-only lookup context (migration 0132)
 * and the counter write runs under `withTenantContext(form.tenantId, …)`,
 * the same two-step the public submit handler uses.
 *
 * `type:'submit'` is acknowledged WITHOUT incrementing `submissionsCount`:
 * `/api/forms/submit` already increments it atomically inside the submission
 * transaction, so counting here too would double-count every embed submit.
 * The authenticated counter POST stays at `forms/[id]/analytics`.
 */
export const POST = async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
    const limited = await checkRateLimit(req, { action: 'public-form-analytics', max: 60, windowMinutes: 1 });
    if (limited) return limited;

    const { id } = await params;
    if (!isEntityId(id)) {
      return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });
    }

    let raw: unknown;
    try {
      raw = await readJsonBody(req);
    } catch {
      return NextResponse.json(apiFail('VALIDATION_INVALID_JSON', 'Invalid JSON in request body'), { status: 400 });
    }
    const validated = validateBody(z.object({ type: z.enum(['view', 'submit']) }), raw);
    if (validated instanceof NextResponse) return validated;
    const { type } = validated.data;

    const [form] = await withFormLookupContext(id, tx => tx
      .select({
        id: forms.id,
        tenantId: forms.tenantId,
        isActive: forms.isActive,
        tenantStatus: tenants.status,
        trialEndsAt: tenants.trialEndsAt,
        tenantDeletedAt: tenants.deletedAt,
      })
      .from(forms)
      .innerJoin(tenants, eq(tenants.id, forms.tenantId))
      .where(eq(forms.id, id))
      .limit(1));

    // Mirror the sibling public GET: gone/unpublished is 404, a paused
    // workspace is 403 with a machine-readable code.
    if (!form || !form.isActive) {
      return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });
    }
    // Trialing workspaces serve their forms; suspended, cancelled, deleted and
    // expired-trial ones do not (lib/forms/public-tenant-status.ts).
    if (!isTenantServingPublicForms({
      status: form.tenantStatus, trialEndsAt: form.trialEndsAt, deletedAt: form.tenantDeletedAt,
    })) {
      return NextResponse.json(
        apiFail('TENANT_NOT_ACTIVE', 'This form is temporarily unavailable'),
        { status: 403 },
      );
    }

    let counted = false;
    if (type === 'view') {
      await withTenantContext(form.tenantId, NO_USER_SENTINEL, tx => tx
        .update(forms)
        .set({ viewsCount: sql`${forms.viewsCount} + 1` })
        .where(and(eq(forms.id, form.id), eq(forms.tenantId, form.tenantId))));
      counted = true;
    }

    return NextResponse.json(apiOk({ ok: true, counted }));
  } catch (err) {
    await logError({ error: err, context: 'forms/public/[id]/analytics POST', requestMethod: 'POST' });
    return NextResponse.json(apiFail('INTERNAL_ERROR', 'Internal server error'), { status: 500 });
  }
};

export const OPTIONS = async () => {
  return new Response(null, {
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
    },
  });
};
