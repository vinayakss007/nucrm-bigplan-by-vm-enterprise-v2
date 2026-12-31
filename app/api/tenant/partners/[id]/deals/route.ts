/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { NextRequest, NextResponse } from 'next/server';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { partnerDealRegistrationBodySchema } from '@/lib/api/schemas/rest-3';
import { apiError } from '@/lib/api-error';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import {
  registerDeal,
  getPartnerDealRegistrations,
  getPartnerById,
  checkConflict,
} from '@/lib/partners';
import { withApiRoute } from '@/lib/api/with-api-route';
import { stripTenantId, stripTenantIdMany } from '@/lib/api/strip-tenant-id';
import { logError } from '@/lib/errors-server';

/**
 * GET /api/tenant/partners/[id]/deals
 * List deal registrations for a partner.
 */
export const GET = withApiRoute(async (request: NextRequest,
  { params }: { params: Promise<{ id: string }> },) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const partnerId = (await params).id;

    const partner = getPartnerById(partnerId, ctx.tenantId);
    if (!partner) {
      return NextResponse.json({ error: 'Partner not found' }, { status: 404 });
    }

    const registrations = getPartnerDealRegistrations(partnerId, ctx.tenantId);
    // #5061: the tenant key never leaves the API.
    return NextResponse.json({ data: stripTenantIdMany(registrations as unknown as Record<string, unknown>[]), total: registrations.length });

  } catch (err) {
    await logError({ error: err, context: 'tenant partner deals GET', requestMethod: 'GET' });
    return apiError(err);
  }
});

/**
 * POST /api/tenant/partners/[id]/deals
 * Register a new deal for a partner.
 */
export const POST = withApiRoute(async (request: NextRequest,
  { params }: { params: Promise<{ id: string }> },) => {
  try {
    const rateLimited = await rateLimitMutating(request, 'partners', 'post');
    if (rateLimited) return rateLimited;
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'partners.create');
    if (deny) return deny;

    const partnerId = (await params).id;
    const parsed = validateBody(partnerDealRegistrationBodySchema, await readJsonBody(request));
    if (parsed instanceof NextResponse) return parsed;
    const { dealTitle, contactName, contactEmail, expectedValue, expiresAt } = parsed.data;

    // Check for conflict before registering
    const conflict = checkConflict(ctx.tenantId, contactEmail);
    if (conflict && conflict.partnerId !== partnerId) {
      return NextResponse.json(
        { error: 'Deal already registered by another partner for this contact', conflictId: conflict.id },
        { status: 409 },
      );
    }

    const registration = registerDeal(partnerId, ctx.tenantId, {
      dealTitle,
      contactName,
      contactEmail,
      expectedValue,
      expiresAt: expiresAt ? new Date(expiresAt) : undefined,
    });

    return NextResponse.json({ data: stripTenantId(registration as unknown as Record<string, unknown>) }, { status: 201 });

  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await logError({ error: err, context: 'tenant partner deals POST', requestMethod: 'POST' });

    // Return 404 for partner-not-found, 400 for partner-inactive
    if (message === 'Partner not found') {
      return NextResponse.json({ error: message }, { status: 404 });
    }
    if (message === 'Partner is not active') {
      return NextResponse.json({ error: message }, { status: 400 });
    }

    return apiError(err);
  }
});
