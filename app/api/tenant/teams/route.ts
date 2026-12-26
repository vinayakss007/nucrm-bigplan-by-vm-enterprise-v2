/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { readJsonBody, validateBody, uuidField } from '@/lib/api/validate';
import { z } from 'zod';
import { apiError } from '@/lib/api-error';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { teams, teamMembers } from '@/drizzle/schema';
import { eq, and, isNull, sql } from 'drizzle-orm';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { withApiRoute } from '@/lib/api/with-api-route';

// GET /api/tenant/teams — list teams with a live member count.
export const GET = withApiRoute(async (req: NextRequest) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'team.view');
    if (deny) return deny;

    const rows = await db
      .select({
        id: teams.id,
        name: teams.name,
        description: teams.description,
        managerId: teams.managerId,
        isActive: teams.isActive,
        createdAt: teams.createdAt,
        updatedAt: teams.updatedAt,
        memberCount: sql<number>`(
          SELECT count(*)::int FROM team_members tm
          WHERE tm.team_id = ${teams.id} AND tm.deleted_at IS NULL
        )`,
      })
      .from(teams)
      .where(and(eq(teams.tenantId, ctx.tenantId), isNull(teams.deletedAt)))
      .orderBy(teams.name);

    return NextResponse.json({ data: rows });
  } catch (err) { return apiError(err); }
});

// POST /api/tenant/teams — create a team (admin only).
export const POST = withApiRoute(async (req: NextRequest) => {
  try {
    const limited = await rateLimitMutating(req, 'teams', 'post');
    if (limited) return limited;

    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isAdmin) return NextResponse.json({ error: 'Admin required' }, { status: 403 });

    const parsed = validateBody(z.object({
      name: z.string().trim().min(1),
      description: z.string().max(2000).optional(),
      managerId: uuidField.optional(),
    }), await readJsonBody(req));
    if (parsed instanceof NextResponse) return parsed;
    const { name, description, managerId } = parsed.data;

    // Reject a duplicate name up front for a clean 409 instead of a DB error.
    const [existing] = await db
      .select({ id: teams.id })
      .from(teams)
      .where(and(eq(teams.tenantId, ctx.tenantId), eq(teams.name, name), isNull(teams.deletedAt)))
      .limit(1);
    if (existing) {
      return NextResponse.json({ error: 'A team with this name already exists' }, { status: 409 });
    }

    // Wrap team + member creation in a transaction so we never get
    // a team without its manager member (partial write).
    const [team] = await db.transaction(async (tx) => {
      const [newTeam] = await tx.insert(teams).values({
        tenantId: ctx.tenantId,
        name,
        description: description ?? null,
        managerId: managerId ?? null,
        isActive: true,
        createdBy: ctx.userId,
      }).returning();

      // If a manager was named, enrol them as a manager member so the team is
      // never created with an empty roster it silently cannot assign to.
      if (newTeam && managerId) {
        await tx.insert(teamMembers).values({
          tenantId: ctx.tenantId,
          teamId: newTeam.id,
          userId: managerId,
          role: 'manager',
          createdBy: ctx.userId,
        }).onConflictDoNothing();
      }

      return [newTeam];
    });

    const { tenantId: _tenantId, ...safeTeam } = (team ?? {}) as Record<string, unknown>;
    return NextResponse.json({ data: safeTeam }, { status: 201 });
  } catch (err) { return apiError(err); }
});
