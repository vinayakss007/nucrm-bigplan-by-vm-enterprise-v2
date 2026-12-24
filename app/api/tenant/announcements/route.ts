/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * GET /api/tenant/announcements
 *
 * Announcements were write-only: the superadmin composer published rows and
 * no tenant surface ever read them. This returns the active, time-valid
 * announcements for the caller's audience (everyone / all tenants, plus
 * super-admin-only notices for a super admin).
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { announcements } from '@/drizzle/schema';
import { and, desc, eq, gt, inArray, isNull, lte, or } from 'drizzle-orm';
import { withApiRoute } from '@/lib/api/with-api-route';
import { apiOk } from '@/lib/api/api-envelope';

export const GET = withApiRoute(async (request: NextRequest) => {
  const ctx = await requireAuth(request);
  if (ctx instanceof NextResponse) return ctx;

  const now = new Date();
  // 'plans' / 'users' targeting has no stored audience (targetTenantIds is
  // never written), so the composer no longer offers it and the read does
  // not guess at it.
  const audience = ctx.isSuperAdmin
    ? or(isNull(announcements.target), inArray(announcements.target, ['all', 'tenants', 'super_admins']))
    : or(isNull(announcements.target), inArray(announcements.target, ['all', 'tenants']));

  const rows = await db
    .select({
      id: announcements.id,
      title: announcements.title,
      content: announcements.content,
      type: announcements.type,
      startsAt: announcements.startsAt,
      endsAt: announcements.endsAt,
      createdAt: announcements.createdAt,
    })
    .from(announcements)
    .where(and(
      eq(announcements.isActive, true),
      isNull(announcements.deletedAt),
      or(isNull(announcements.startsAt), lte(announcements.startsAt, now)),
      or(isNull(announcements.endsAt), gt(announcements.endsAt, now)),
      audience,
    ))
    .orderBy(desc(announcements.createdAt))
    .limit(5);

  return NextResponse.json(apiOk(rows));
});
