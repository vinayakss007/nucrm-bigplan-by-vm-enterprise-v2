/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { requireAuth } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { users } from '@/drizzle/schema';
import { eq } from 'drizzle-orm';
import { withApiRoute } from '@/lib/api/with-api-route';
import { tenantTwoFactorStatus } from '@/lib/auth/two-factor-policy';
import { logError } from '@/lib/errors-server';

export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    
    const [row] = await db.select({
      id: users.id,
      email: users.email,
      fullName: users.fullName,
      avatarUrl: users.avatarUrl,
      phone: users.phone,
      timezone: users.timezone,
      emailVerified: users.emailVerified,
      totpEnabled: users.totpEnabled,
      isSuperAdmin: users.isSuperAdmin,
      lastTenantId: users.lastTenantId,
      createdAt: users.createdAt,
    })
    .from(users)
    .where(eq(users.id, ctx.userId))
    .limit(1);

    // The settings pages were written against snake_case; the row is camelCase.
    // Ship both so neither contract silently reads undefined.
    const user = row ? {
      ...row,
      full_name: row.fullName,
      avatar_url: row.avatarUrl,
      email_verified: row.emailVerified,
      totp_enabled: row.totpEnabled,
    } : null;

    // #5303: the workspace "2FA required" policy, for the grace-period banner.
    // two_factor_required_by is the grace deadline while it runs; once it has
    // passed, two_factor_required stays true and the next sign-in enrolls.
    // Advisory only (sign-in enforces), so a failed read must not break /me
    // for the many pages that depend on it.
    const noPolicy = { applies: false, deadline: null };
    const twoFactor = row && !ctx.noWorkspace
      ? await tenantTwoFactorStatus(ctx.tenantId, { id: ctx.userId, totpEnabled: row.totpEnabled, isSuperAdmin: row.isSuperAdmin })
        .catch((err: unknown) => { void logError({ error: err, context: 'tenant/me two-factor status' }); return noPolicy; })
      : noPolicy;

    return NextResponse.json({
      user_id: ctx.userId, 
      tenant_id: ctx.tenantId, 
      role_slug: ctx.roleSlug,
      permissions: ctx.permissions, 
      is_admin: ctx.isAdmin, 
      is_super_admin: ctx.isSuperAdmin,
      user,
      two_factor_required: twoFactor.applies,
      two_factor_required_by: twoFactor.deadline ? twoFactor.deadline.toISOString() : null,
    });
 
 
  } catch (err) { 
    return apiError(err); 
  }
});
