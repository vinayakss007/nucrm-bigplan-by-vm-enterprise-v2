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

    return NextResponse.json({
      user_id: ctx.userId, 
      tenant_id: ctx.tenantId, 
      role_slug: ctx.roleSlug,
      permissions: ctx.permissions, 
      is_admin: ctx.isAdmin, 
      is_super_admin: ctx.isSuperAdmin,
      user,
    });
 
 
  } catch (err) { 
    return apiError(err); 
  }
});
