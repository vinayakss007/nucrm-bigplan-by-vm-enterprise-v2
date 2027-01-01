/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Bulk Transfer of Ownership
 * Admin-only. The single most common need when a teammate leaves.
 *
 *   GET  /api/tenant/admin/bulk-transfer?from_user_id=...
 *        → counts of records owned by from_user_id, broken down by resource
 *
 *   POST /api/tenant/admin/bulk-transfer
 *        body: {
 *          from_user_id: uuid,
 *          to_user_id:   uuid,
 *          resources: ['leads','contacts','deals','tasks','tickets'][],
 *          only_open:    boolean,   // skip closed deals / completed tasks / closed tickets
 *        }
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/middleware';
import { logError, tenantMeta } from '@/lib/errors-server';
import { db } from '@/drizzle/db';
import { tenantMembers, leads, contacts, deals, tasks, supportTickets as tickets, teams } from '@/drizzle/schema';
import { isNull } from 'drizzle-orm';
import { and, eq, sql } from 'drizzle-orm';
import { apiError } from '@/lib/api-error';
import { logAudit } from '@/lib/audit';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { bulkTransferBodySchema, type BULK_TRANSFER_RESOURCES } from '@/lib/api/schemas/rest-1';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { withApiRoute } from '@/lib/api/with-api-route';
import { apiFail } from '@/lib/api/api-envelope';

type Resource = typeof BULK_TRANSFER_RESOURCES[number];

async function assertAdmin(req: NextRequest) {
  const ctx = await requireAuth(req);
  if (ctx instanceof NextResponse) return { error: ctx };
  if (!ctx.isAdmin) return { error: NextResponse.json(apiFail('FORBIDDEN', 'Admin required'), { status: 403 }) };
  return { ctx };
}

async function memberOfTenant(tenantId: string, userId: string) {
  const [m] = await db
    .select({ id: tenantMembers.id })
    .from(tenantMembers)
    .where(and(
      eq(tenantMembers.tenantId, tenantId),
      eq(tenantMembers.userId, userId),
      eq(tenantMembers.status, 'active')
    ))
    .limit(1);
  return !!m;
}

/**
 * #5403: the from-user of a transfer may have left. Removing a member sets
 * `status = 'removed'` (suspending sets 'suspended'), and the records they
 * still own are exactly what this route exists to move, so any membership
 * row in this workspace qualifies, whatever its status. The to-user must
 * still be an active member (memberOfTenant).
 */
async function wasMemberOfTenant(tenantId: string, userId: string) {
  const [m] = await db
    .select({ id: tenantMembers.id })
    .from(tenantMembers)
    .where(and(
      eq(tenantMembers.tenantId, tenantId),
      eq(tenantMembers.userId, userId)
    ))
    .limit(1);
  return !!m;
}

async function countOwned(tenantId: string, userId: string, onlyOpen: boolean) {
  // Each query is tenant-scoped + assigned-to-scoped + soft-delete-safe.
  const [leadRow] = await db
    .select({ c: sql<number>`count(*)::int` })
    .from(leads)
    .where(and(eq(leads.tenantId, tenantId), eq(leads.assignedTo, userId), sql`${leads.deletedAt} IS NULL`));

  const [contactRow] = await db
    .select({ c: sql<number>`count(*)::int` })
    .from(contacts)
    .where(and(eq(contacts.tenantId, tenantId), eq(contacts.assignedTo, userId), sql`${contacts.deletedAt} IS NULL`));

  const dealConds = [eq(deals.tenantId, tenantId), eq(deals.assignedTo, userId), sql`${deals.deletedAt} IS NULL`];
  if (onlyOpen) dealConds.push(sql`COALESCE(${deals.metadata}->>'outcome', '') NOT IN ('won','lost')`);
  const [dealRow] = await db.select({ c: sql<number>`count(*)::int` }).from(deals).where(and(...dealConds));

  const taskConds = [eq(tasks.tenantId, tenantId), eq(tasks.assignedTo, userId), sql`${tasks.deletedAt} IS NULL`];
  if (onlyOpen) taskConds.push(sql`${tasks.completed} = false`);
  const [taskRow] = await db.select({ c: sql<number>`count(*)::int` }).from(tasks).where(and(...taskConds));

  const ticketConds = [eq(tickets.tenantId, tenantId), eq(tickets.assignedTo, userId), sql`${tickets.deletedAt} IS NULL`];
  if (onlyOpen) ticketConds.push(sql`COALESCE(${tickets.status}, 'open') NOT IN ('closed','resolved')`);
  const [ticketRow] = await db.select({ c: sql<number>`count(*)::int` }).from(tickets).where(and(...ticketConds));

  return {
    leads:    leadRow?.c    ?? 0,
    contacts: contactRow?.c ?? 0,
    deals:    dealRow?.c    ?? 0,
    tasks:    taskRow?.c    ?? 0,
    tickets:  ticketRow?.c  ?? 0,
  };
}

export const GET = withApiRoute(async (req: NextRequest) => {
  try {
    const { ctx, error } = await assertAdmin(req);
    if (error) return error;

    const { searchParams } = new URL(req.url);
    const fromUserId = searchParams.get('from_user_id');
    const onlyOpen = searchParams.get('only_open') === 'true';
    if (!fromUserId) return NextResponse.json(apiFail('BAD_REQUEST', 'from_user_id required'), { status: 400 });

    if (!(await wasMemberOfTenant(ctx!.tenantId, fromUserId)))
      return NextResponse.json(apiFail('NOT_FOUND', 'User is not a member of this workspace'), { status: 404 });

    const counts = await countOwned(ctx!.tenantId, fromUserId, onlyOpen);
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    return NextResponse.json({ from_user_id: fromUserId, only_open: onlyOpen, counts, total });
 
 
  } catch (err) {
    return apiError(err);
  }
});

export const POST = withApiRoute(async (req: NextRequest) => {
  const limited = await rateLimitMutating(req, 'bulkTransfer', 'post');
  if (limited) return limited;
 
 
  let ctx: { tenantId: string; userId: string } | undefined;
  try {
    const auth = await assertAdmin(req);
    if (auth.error) return auth.error;
    ctx = auth.ctx!;
    const authCtx = ctx;

    let raw: unknown;
    try { raw = await readJsonBody(req); } catch { return NextResponse.json(apiFail('BAD_REQUEST', 'Invalid JSON'), { status: 400 }); }
    const parsed = validateBody(bulkTransferBodySchema, raw);
    if (parsed instanceof NextResponse) return parsed;
    const fromUserId = parsed.data.from_user_id;
    const toUserId = parsed.data.to_user_id;
    const toTeamId: string | undefined = parsed.data.to_team_id || undefined;
    const resources: Resource[] = parsed.data.resources;
    const onlyOpen = parsed.data.only_open === true;

    if (fromUserId === toUserId)
      return NextResponse.json(apiFail('BAD_REQUEST', 'from and to must be different users'), { status: 400 });

    if (!(await wasMemberOfTenant(authCtx.tenantId, fromUserId)))
      return NextResponse.json(apiFail('NOT_FOUND', 'from_user is not a member of this workspace'), { status: 404 });
    if (!(await memberOfTenant(authCtx.tenantId, toUserId)))
      return NextResponse.json(apiFail('NOT_FOUND', 'to_user is not an active member of this workspace'), { status: 404 });

    // Optionally also tag the moved leads/contacts with a team (WF-04/WF-07).
    if (toTeamId) {
      const [team] = await db
        .select({ id: teams.id })
        .from(teams)
        .where(and(eq(teams.id, toTeamId), eq(teams.tenantId, authCtx.tenantId), isNull(teams.deletedAt)))
        .limit(1);
      if (!team) return NextResponse.json(apiFail('NOT_FOUND', 'to_team is not a team in this workspace'), { status: 404 });
    }

    const now = new Date();
    const transferred: Record<Resource, number> = { leads: 0, contacts: 0, deals: 0, tasks: 0, tickets: 0 };

    await db.transaction(async (tx) => {
      if (resources.includes('leads')) {
        const r = await tx.update(leads)
          .set({ assignedTo: toUserId, updatedAt: now, ...(toTeamId ? { teamId: toTeamId } : {}) })
          .where(and(eq(leads.tenantId, authCtx.tenantId), eq(leads.assignedTo, fromUserId), sql`${leads.deletedAt} IS NULL`));
        transferred.leads = r.rowCount ?? 0;
      }

      if (resources.includes('contacts')) {
        const r = await tx.update(contacts)
          .set({ assignedTo: toUserId, updatedAt: now, ...(toTeamId ? { teamId: toTeamId } : {}) })
          .where(and(eq(contacts.tenantId, authCtx.tenantId), eq(contacts.assignedTo, fromUserId), sql`${contacts.deletedAt} IS NULL`));
        transferred.contacts = r.rowCount ?? 0;
      }

      if (resources.includes('deals')) {
        const conds = [eq(deals.tenantId, authCtx.tenantId), eq(deals.assignedTo, fromUserId), sql`${deals.deletedAt} IS NULL`];
        if (onlyOpen) conds.push(sql`COALESCE(${deals.metadata}->>'outcome', '') NOT IN ('won','lost')`);
        const r = await tx.update(deals)
          .set({ assignedTo: toUserId, updatedAt: now, updatedBy: authCtx.userId })
          .where(and(...conds));
        transferred.deals = r.rowCount ?? 0;
      }

      if (resources.includes('tasks')) {
        const conds = [eq(tasks.tenantId, authCtx.tenantId), eq(tasks.assignedTo, fromUserId), sql`${tasks.deletedAt} IS NULL`];
        if (onlyOpen) conds.push(sql`${tasks.completed} = false`);
        const r = await tx.update(tasks)
          .set({ assignedTo: toUserId, updatedAt: now, updatedBy: authCtx.userId })
          .where(and(...conds));
        transferred.tasks = r.rowCount ?? 0;
      }

      if (resources.includes('tickets')) {
        const conds = [eq(tickets.tenantId, authCtx.tenantId), eq(tickets.assignedTo, fromUserId), sql`${tickets.deletedAt} IS NULL`];
        if (onlyOpen) conds.push(sql`COALESCE(${tickets.status}, 'open') NOT IN ('closed','resolved')`);
        const r = await tx.update(tickets)
          .set({ assignedTo: toUserId, updatedAt: now })
          .where(and(...conds));
        transferred.tickets = r.rowCount ?? 0;
      }
    });

    const total = Object.values(transferred).reduce((a, b) => a + b, 0);

    await logAudit({
      tenantId: authCtx.tenantId, userId: authCtx.userId,
      action: 'bulk_transfer', entityType: 'user',
      newData: { from_user_id: fromUserId, to_user_id: toUserId, to_team_id: toTeamId ?? null, resources, only_open: onlyOpen, transferred, total },
    });

    return NextResponse.json({ ok: true, transferred, total });
 
 
  } catch (err) {
    void logError({ error: err, context: 'bulk-transfer POST', ...tenantMeta(ctx) });
    return apiError(err);
  }
});
