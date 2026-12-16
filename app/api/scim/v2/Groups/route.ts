/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * SCIM 2.0 Groups Endpoint (#4766)
 *
 * GET  /api/scim/v2/Groups - List teams as SCIM Groups (filter + pagination)
 * POST /api/scim/v2/Groups - Create a team from a SCIM Group
 *
 * Groups map to the existing `teams` / `team_members` model. Every query runs
 * inside `withScimTenantContext`, so the tenant RLS policies can answer.
 *
 * @see https://datatracker.ietf.org/doc/html/rfc7644#section-3.4
 */
import { NextRequest, NextResponse } from 'next/server';
import { readJsonBody, InvalidJsonBodyError } from '@/lib/api/validate';
import { logError } from '@/lib/errors-server';
import { escapeLike } from '@/lib/api/sanitize-like';
import { clampInt } from '@/lib/api/query-params';
import { inScimTransaction, withScimTenantContext } from '@/lib/db/scim-context';
import { authenticateSCIMRequest } from '@/lib/scim/user-route-support';
import { scimProvisionLimiter } from '@/lib/scim/rate-limit';
import { teams, teamMembers, users, tenantMembers } from '@/drizzle/schema';
import { eq, and, ilike, isNull, inArray, sql } from 'drizzle-orm';
import { parseSCIMFilter, generateSCIMResponse, generateSCIMError } from '@/lib/scim';
import {
  SCIM_GROUP_SCHEMA,
  scimGroupSchema,
  fromSCIMGroup,
  toSCIMGroup,
  type SCIMGroup,
} from '@/lib/scim/groups';

const SCIM_HEADERS = { 'Content-Type': 'application/scim+json' };

function scimError(detail: string, status: number) {
  return NextResponse.json(generateSCIMError(detail, status), { status, headers: SCIM_HEADERS });
}

export async function GET(request: NextRequest) {
  const authResult = await authenticateSCIMRequest(request);
  if (authResult instanceof NextResponse) return authResult;
  const { tenantId } = authResult;

  const url = new URL(request.url);
  const filter = url.searchParams.get('filter') ?? undefined;
  const startIndex = clampInt(url.searchParams.get('startIndex'), 1, 1, Number.MAX_SAFE_INTEGER);
  const count = clampInt(url.searchParams.get('count'), 100, 1, 100);

  try {
    const conditions = [eq(teams.tenantId, tenantId), isNull(teams.deletedAt)];

    if (filter) {
      const parsed = parseSCIMFilter(filter);
      if (parsed && parsed.attribute === 'displayname') {
        if (parsed.operator === 'eq') conditions.push(eq(teams.name, parsed.value));
        else if (parsed.operator === 'co') conditions.push(ilike(teams.name, `%${escapeLike(parsed.value)}%`));
        else if (parsed.operator === 'sw') conditions.push(ilike(teams.name, `${escapeLike(parsed.value)}%`));
      }
    }

    const { total, rows, roster } = await withScimTenantContext(tenantId, async (tx) => {
      const [countRow] = await tx
        .select({ count: sql<number>`count(*)` })
        .from(teams)
        .where(and(...conditions));

      const page = await tx
        .select({
          id: teams.id,
          name: teams.name,
          createdAt: teams.createdAt,
          updatedAt: teams.updatedAt,
        })
        .from(teams)
        .where(and(...conditions))
        .orderBy(teams.name)
        .limit(count)
        .offset(startIndex - 1);

      const ids = page.map((team) => team.id);
      const members = ids.length
        ? await tx
            .select({ teamId: teamMembers.teamId, userId: teamMembers.userId, display: users.fullName })
            .from(teamMembers)
            .leftJoin(users, eq(users.id, teamMembers.userId))
            .where(and(inArray(teamMembers.teamId, ids), isNull(teamMembers.deletedAt)))
        : [];

      return { total: Number(countRow?.count ?? 0), rows: page, roster: members };
    });

    const baseUrl = `${url.protocol}//${url.host}/api`;
    const groups = rows.map((team) =>
      toSCIMGroup(
        {
          ...team,
          members: roster
            .filter((member) => member.teamId === team.id)
            .map((member) => ({ userId: member.userId, display: member.display })),
        },
        baseUrl,
      ),
    );

    return NextResponse.json(generateSCIMResponse(groups, total, startIndex), {
      status: 200,
      headers: SCIM_HEADERS,
    });
  } catch (error) {
    void logError({ error, context: 'scim/Groups GET' });
    return scimError('Internal server error', 500);
  }
}

export async function POST(request: NextRequest) {
  const authResult = await authenticateSCIMRequest(request);
  if (authResult instanceof NextResponse) return authResult;
  const { tenantId } = authResult;

  const rl = await scimProvisionLimiter.check(`scim:provision:${tenantId}`);
  if (!rl.allowed) return scimError('Too many requests', 429);

  try {
    const parsedBody = scimGroupSchema.safeParse(await readJsonBody(request));
    if (!parsedBody.success) return scimError('Invalid SCIM Group payload', 400);
    const body = parsedBody.data as SCIMGroup;

    if (!body.schemas?.includes(SCIM_GROUP_SCHEMA)) {
      return scimError(`Invalid schema. Expected ${SCIM_GROUP_SCHEMA}`, 400);
    }

    const { displayName, memberIds } = fromSCIMGroup(body);
    if (!displayName) return scimError('displayName is required', 400);

    const url = new URL(request.url);
    const baseUrl = `${url.protocol}//${url.host}/api`;

    const outcome = await withScimTenantContext(tenantId, async (ctx) => {
      const [duplicate] = await ctx
        .select({ id: teams.id })
        .from(teams)
        .where(and(eq(teams.tenantId, tenantId), eq(teams.name, displayName), isNull(teams.deletedAt)))
        .limit(1);
      if (duplicate) return { conflict: true as const };

      // Only active members of THIS tenant can join a team. An IdP that sends a
      // user id from another workspace gets it dropped, never a cross-tenant FK.
      const validMembers = memberIds.length
        ? await ctx
            .select({ userId: tenantMembers.userId, display: users.fullName })
            .from(tenantMembers)
            .innerJoin(users, eq(users.id, tenantMembers.userId))
            .where(and(
              eq(tenantMembers.tenantId, tenantId),
              eq(tenantMembers.status, 'active'),
              inArray(tenantMembers.userId, memberIds),
            ))
        : [];

      const group = await inScimTransaction(ctx, async (tx) => {
        const [team] = await tx
          .insert(teams)
          .values({ tenantId, name: displayName, isActive: true })
          .returning({
            id: teams.id,
            name: teams.name,
            createdAt: teams.createdAt,
            updatedAt: teams.updatedAt,
          });
        if (!team) throw new Error('scim-group:create-failed');

        if (validMembers.length) {
          await tx.insert(teamMembers).values(
            validMembers.map((member) => ({
              tenantId,
              teamId: team.id,
              userId: member.userId,
              role: 'member' as const,
            })),
          );
        }
        return team;
      });

      return { group: toSCIMGroup({ ...group, members: validMembers }, baseUrl) };
    });

    if ('conflict' in outcome) return scimError('A group with this displayName already exists', 409);

    return NextResponse.json(outcome.group, {
      status: 201,
      headers: { ...SCIM_HEADERS, Location: `${baseUrl}/scim/v2/Groups/${outcome.group.id}` },
    });
  } catch (error) {
    if (error instanceof InvalidJsonBodyError) return scimError('Invalid JSON body', 400);
    void logError({ error, context: 'scim/Groups POST' });
    return scimError('Internal server error', 500);
  }
}
