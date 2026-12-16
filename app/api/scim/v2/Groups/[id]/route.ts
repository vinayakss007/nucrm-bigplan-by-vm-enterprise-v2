/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * SCIM 2.0 Single Group Endpoint (#4766)
 *
 * GET    /api/scim/v2/Groups/:id - Retrieve a team as a Group
 * PATCH  /api/scim/v2/Groups/:id - Rename / add / remove / replace members
 * DELETE /api/scim/v2/Groups/:id - Soft-delete the team (deprovision)
 *
 * @see https://datatracker.ietf.org/doc/html/rfc7644#section-3.5
 */
import { NextRequest, NextResponse } from 'next/server';
import { readJsonBody, InvalidJsonBodyError } from '@/lib/api/validate';
import { logError } from '@/lib/errors-server';
import { isEntityId } from '@/lib/id';
import { inScimTransaction, withScimTenantContext } from '@/lib/db/scim-context';
import type { RlsTransaction } from '@/lib/db/rls';
import { authenticateSCIMRequest } from '@/lib/scim/user-route-support';
import { scimProvisionLimiter } from '@/lib/scim/rate-limit';
import { teams, teamMembers, users, tenantMembers } from '@/drizzle/schema';
import { eq, and, isNull, inArray, notInArray, sql } from 'drizzle-orm';
import { generateSCIMError } from '@/lib/scim';
import {
  SCIM_PATCH_SCHEMA,
  parseGroupPatch,
  scimGroupPatchSchema,
  toSCIMGroup,
} from '@/lib/scim/groups';

const SCIM_HEADERS = { 'Content-Type': 'application/scim+json' };

function scimError(detail: string, status: number) {
  return NextResponse.json(generateSCIMError(detail, status), { status, headers: SCIM_HEADERS });
}

function groupNotFound() {
  return scimError('Group not found', 404);
}

async function upsertMembers(tx: RlsTransaction, tenantId: string, teamId: string, userIds: string[]) {
  if (!userIds.length) return;
  await tx
    .insert(teamMembers)
    .values(userIds.map((userId) => ({ tenantId, teamId, userId, role: 'member' as const })))
    .onConflictDoUpdate({
      target: [teamMembers.teamId, teamMembers.userId],
      targetWhere: sql`${teamMembers.deletedAt} IS NULL`,
      set: { deletedAt: null, updatedAt: new Date() },
    });
}

async function readGroup(ctx: RlsTransaction, tenantId: string, id: string, baseUrl: string) {
  const [team] = await ctx
    .select({
      id: teams.id,
      name: teams.name,
      createdAt: teams.createdAt,
      updatedAt: teams.updatedAt,
    })
    .from(teams)
    .where(and(eq(teams.id, id), eq(teams.tenantId, tenantId), isNull(teams.deletedAt)))
    .limit(1);
  if (!team) return null;

  const roster = await ctx
    .select({ userId: teamMembers.userId, display: users.fullName })
    .from(teamMembers)
    .leftJoin(users, eq(users.id, teamMembers.userId))
    .where(and(
      eq(teamMembers.teamId, id),
      eq(teamMembers.tenantId, tenantId),
      isNull(teamMembers.deletedAt),
    ));

  return toSCIMGroup({ ...team, members: roster }, baseUrl);
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await authenticateSCIMRequest(request);
  if (authResult instanceof NextResponse) return authResult;
  const { tenantId } = authResult;
  const { id } = await params;

  if (!isEntityId(id)) return groupNotFound();

  try {
    const url = new URL(request.url);
    const baseUrl = `${url.protocol}//${url.host}/api`;
    const group = await withScimTenantContext(tenantId, (ctx) => readGroup(ctx, tenantId, id, baseUrl));
    if (!group) return groupNotFound();
    return NextResponse.json(group, { status: 200, headers: SCIM_HEADERS });
  } catch (error) {
    void logError({ error, context: 'scim/Groups/:id GET' });
    return scimError('Internal server error', 500);
  }
}

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await authenticateSCIMRequest(request);
  if (authResult instanceof NextResponse) return authResult;
  const { tenantId } = authResult;
  const { id } = await params;

  if (!isEntityId(id)) return groupNotFound();

  const rl = await scimProvisionLimiter.check(`scim:provision:${tenantId}`);
  if (!rl.allowed) return scimError('Too many requests', 429);

  try {
    const parsedBody = scimGroupPatchSchema.safeParse(await readJsonBody(request));
    if (!parsedBody.success) return scimError('Invalid SCIM PatchOp payload', 400);
    if (!parsedBody.data.schemas?.includes(SCIM_PATCH_SCHEMA)) {
      return scimError(`Invalid schema. Expected ${SCIM_PATCH_SCHEMA}`, 400);
    }

    const plan = parseGroupPatch(parsedBody.data.Operations ?? []);
    const url = new URL(request.url);
    const baseUrl = `${url.protocol}//${url.host}/api`;

    const outcome = await withScimTenantContext(tenantId, async (ctx) => {
      const [team] = await ctx
        .select({ id: teams.id, name: teams.name })
        .from(teams)
        .where(and(eq(teams.id, id), eq(teams.tenantId, tenantId), isNull(teams.deletedAt)))
        .limit(1);
      if (!team) return null;

      if (plan.displayName && plan.displayName !== team.name) {
        const [duplicate] = await ctx
          .select({ id: teams.id })
          .from(teams)
          .where(and(eq(teams.tenantId, tenantId), eq(teams.name, plan.displayName), isNull(teams.deletedAt)))
          .limit(1);
        if (duplicate) return { conflict: true as const };
      }

      const candidateIds = [...new Set([...(plan.replaceMemberIds ?? []), ...plan.addMemberIds])];
      const validIds = candidateIds.length
        ? new Set(
            (
              await ctx
                .select({ userId: tenantMembers.userId })
                .from(tenantMembers)
                .where(and(
                  eq(tenantMembers.tenantId, tenantId),
                  eq(tenantMembers.status, 'active'),
                  inArray(tenantMembers.userId, candidateIds),
                ))
            ).map((member) => member.userId),
          )
        : new Set<string>();

      await inScimTransaction(ctx, async (tx) => {
        if (plan.displayName) {
          await tx
            .update(teams)
            .set({ name: plan.displayName, updatedAt: new Date() })
            .where(and(eq(teams.id, id), eq(teams.tenantId, tenantId)));
        }

        if (plan.replaceMemberIds) {
          const keep = plan.replaceMemberIds.filter((userId) => validIds.has(userId));
          await tx
            .update(teamMembers)
            .set({ deletedAt: new Date(), updatedAt: new Date() })
            .where(and(
              eq(teamMembers.teamId, id),
              eq(teamMembers.tenantId, tenantId),
              isNull(teamMembers.deletedAt),
              keep.length ? notInArray(teamMembers.userId, keep) : sql`true`,
            ));
          await upsertMembers(tx, tenantId, id, keep);
        }

        await upsertMembers(tx, tenantId, id, plan.addMemberIds.filter((userId) => validIds.has(userId)));

        for (const userId of plan.removeMemberIds) {
          await tx
            .update(teamMembers)
            .set({ deletedAt: new Date(), updatedAt: new Date() })
            .where(and(
              eq(teamMembers.teamId, id),
              eq(teamMembers.tenantId, tenantId),
              eq(teamMembers.userId, userId),
              isNull(teamMembers.deletedAt),
            ));
        }
      });

      const group = await readGroup(ctx, tenantId, id, baseUrl);
      return group ? { group } : null;
    });

    if (outcome === null) return groupNotFound();
    if ('conflict' in outcome) return scimError('A group with this displayName already exists', 409);
    return NextResponse.json(outcome.group, { status: 200, headers: SCIM_HEADERS });
  } catch (error) {
    if (error instanceof InvalidJsonBodyError) return scimError('Invalid JSON body', 400);
    void logError({ error, context: 'scim/Groups/:id PATCH' });
    return scimError('Internal server error', 500);
  }
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await authenticateSCIMRequest(request);
  if (authResult instanceof NextResponse) return authResult;
  const { tenantId } = authResult;
  const { id } = await params;

  if (!isEntityId(id)) return groupNotFound();

  try {
    const existed = await withScimTenantContext(tenantId, async (ctx) => {
      const [team] = await ctx
        .select({ id: teams.id })
        .from(teams)
        .where(and(eq(teams.id, id), eq(teams.tenantId, tenantId), isNull(teams.deletedAt)))
        .limit(1);
      if (!team) return false;

      // Same soft-delete as the tenant teams API: history and linked records
      // survive, and the live unique index frees the name for a re-created group.
      await ctx
        .update(teams)
        .set({ isActive: false, deletedAt: new Date(), updatedAt: new Date() })
        .where(and(eq(teams.id, id), eq(teams.tenantId, tenantId), isNull(teams.deletedAt)));
      return true;
    });

    if (!existed) return groupNotFound();
    return new NextResponse(null, { status: 204 });
  } catch (error) {
    void logError({ error, context: 'scim/Groups/:id DELETE' });
    return scimError('Internal server error', 500);
  }
}
