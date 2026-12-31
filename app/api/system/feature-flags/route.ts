/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { requireAuth } from '@/lib/auth/middleware';
import { getAllFlags, setFeatureFlag } from '@/lib/feature-flags';
import type { FeatureFlag } from '@/lib/feature-flags';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { featureFlagBodySchema } from '@/lib/api/schemas/rest-1';
import { withApiRoute } from '@/lib/api/with-api-route';
import { apiFail } from '@/lib/api/api-envelope';

/**
 * GET /api/system/feature-flags
 * List all feature flags and their current state.
 * Protected: superadmin only.
 */
export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isSuperAdmin) return NextResponse.json(apiFail('FORBIDDEN', 'Forbidden'), { status: 403 });

    const flags = await getAllFlags();
    return NextResponse.json({ data: flags });
  } catch (err) {
    return apiError(err);
  }
});

/**
 * POST /api/system/feature-flags
 * Create or update a feature flag.
 * Body: { key, enabled, rolloutPercentage?, targetTenants?, targetUsers?, description? }
 * Protected: superadmin only.
 */
export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isSuperAdmin) return NextResponse.json(apiFail('FORBIDDEN', 'Forbidden'), { status: 403 });

    const parsed = validateBody(featureFlagBodySchema, await readJsonBody(request));
    if (parsed instanceof NextResponse) return parsed;
    const { key, enabled, rolloutPercentage, targetTenants, targetUsers, description } = parsed.data;

    const flag: FeatureFlag = {
      key,
      enabled,
      rolloutPercentage: rolloutPercentage ?? undefined,
      targetTenants: Array.isArray(targetTenants) ? targetTenants : undefined,
      targetUsers: Array.isArray(targetUsers) ? targetUsers : undefined,
      description: description || undefined,
    };

    await setFeatureFlag(flag);

    return NextResponse.json({ data: flag, message: `Flag "${key}" updated` });
  } catch (err) {
    return apiError(err);
  }
});
