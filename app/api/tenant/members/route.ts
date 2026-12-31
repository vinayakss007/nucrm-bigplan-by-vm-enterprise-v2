/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { inviteMemberSchema, updateMemberSchema } from '@/lib/api/schemas';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { db, type DbClient } from '@/drizzle/db';
import { 
  tenantMembers, users, roles, invitations, 
  contacts, deals, tasks, userDepartures, 
  tenants, leadAssignments, leads, supportTickets 
} from '@/drizzle/schema';
import { eq, and, or, ne, sql, desc, asc, isNull, notInArray, type SQL } from 'drizzle-orm';
import { createNotification } from '@/lib/notifications';
import { logAudit } from '@/lib/audit';
import { hashPassword } from '@/lib/auth/session';
import { concurrencyGuard, checkStaleUpdate } from '@/lib/api/concurrency';
// #3291: offboarding a member also revokes the keys they hold in this tenant.
import { revokeUserApiKeys } from '@/lib/auth/api-key';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { deleteUserSessions } from '@/lib/cache/sessions';
import { withApiRoute } from '@/lib/api/with-api-route';
import { logError } from '@/lib/errors-server';
// Member creation inserts into the platform-wide `users` table, which no
// tenant context can satisfy (fail-closed RLS). The admin gate above
// authorizes this; run the provisioning transaction under the security
// context like signup does — without it every invite 500s.
import { withSecurityContext } from '@/lib/db/rls';
import { apiFail } from '@/lib/api/api-envelope';
import { limitsEnforce, planLimitReachedResponse } from '@/lib/usage/middleware';
import { admitSeat } from '@/lib/usage/seats';

export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isAdmin) return NextResponse.json(apiFail('FORBIDDEN', 'Admin required'), { status: 403 });

    const rawBody = await readJsonBody(request);
    const validated = validateBody(inviteMemberSchema, rawBody);
    if (validated instanceof NextResponse) return validated;
    // NOTE: take values from the VALIDATED payload, never rawBody —
    // password/full_name/role_slug previously bypassed Zod entirely.
    const { email, password, full_name, role_slug = 'sales_rep' } = validated.data;

    if (!email || !password || !full_name) {
      return NextResponse.json(apiFail('BAD_REQUEST', 'email, password, and full_name are required'), { status: 400 });
    }

    const emailLower = email.trim().toLowerCase();

    // finder3 #9: this door created an active member with no seat check.
    const enforceSeats = limitsEnforce(ctx);
    const result = await withSecurityContext(async (tx) => {
      if (enforceSeats) {
        const seat = await admitSeat(tx, ctx.tenantId, { countPendingInvites: true, excludeInviteEmail: emailLower });
        if (!seat.admitted) return { seat };
      }

      // Check if user already exists
      let [user] = await tx.select()
        .from(users)
        .where(eq(users.email, emailLower))
        .limit(1);
      
      if (!user) {
        // Create user
        const passwordHash = await hashPassword(password);
        [user] = await tx.insert(users)
          .values({
            email: emailLower,
            passwordHash,
            fullName: full_name.trim(),
            emailVerified: true,
          })
          .returning();
      }

      // Check if already a member of this tenant
      const [existingMember] = await tx.select()
        .from(tenantMembers)
        .where(and(eq(tenantMembers.tenantId, ctx.tenantId), eq(tenantMembers.userId, user!.id)))
        .limit(1);

      if (existingMember) {
        throw new Error('This user is already a member of this workspace');
      }

      // Resolve role_id
      const [role] = await tx.select()
        .from(roles)
        .where(and(or(isNull(roles.tenantId), eq(roles.tenantId, ctx.tenantId)), eq(roles.slug, role_slug), isNull(roles.deletedAt)))
        .limit(1);
      
      const roleId = role?.id || null;

      // Add as tenant member
      const [member] = await tx.insert(tenantMembers)
        .values({
          tenantId: ctx.tenantId,
          userId: user!.id,
          roleSlug: role_slug,
          roleId: roleId,
          status: 'active',
          joinedAt: new Date(),
        })
        .returning();

      // Update tenant user count
      const [userCountResult] = await tx.select({
        count: sql<number>`count(*)::int`
      })
      .from(tenantMembers)
      .where(and(eq(tenantMembers.tenantId, ctx.tenantId), eq(tenantMembers.status, 'active')));

      await tx.update(tenants)
        .set({ currentUsers: userCountResult?.count || 0 })
        .where(eq(tenants.id, ctx.tenantId));

      return { user, member };
    });
    if (result.seat) return planLimitReachedResponse('users', result.seat.limit, result.seat.actual);

    await logAudit({
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      action: 'member_created',
      entityType: 'member',
      entityId: result.user!.id,
      newData: { email: emailLower, role: role_slug }
    });

    // Never serialize secrets: the inserted row carries passwordHash (and
    // potentially totp material). Return a public projection instead.
    const { passwordHash: _ph, totpSecret: _ts, totpBackupCodes: _tb, ...publicUser } = result.user!;
    return NextResponse.json({ ok: true, data: { user: publicUser, member: result.member } }, { status: 201 });
 
 
  } catch (err) {
    await logError({ error: err, context: 'members POST', requestMethod: 'POST' });
    return apiError(err);
  }
});

export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    // ?view=assignees: active teammates' id and name only, for delegate and owner
    // pickers. Any member may see this (the contact and deal pages already render
    // the same list server-side); the full roster below still needs team.view.
    if (new URL(request.url).searchParams.get('view') === 'assignees') {
      const assignees = await db.select({ userId: tenantMembers.userId, fullName: users.fullName })
        .from(tenantMembers)
        .innerJoin(users, eq(users.id, tenantMembers.userId))
        .where(and(eq(tenantMembers.tenantId, ctx.tenantId), eq(tenantMembers.status, 'active')))
        .orderBy(asc(users.fullName));
      return NextResponse.json({ data: assignees });
    }

    const deny = requirePerm(ctx, 'team.view');
    if (deny) return deny;

    const [members, invites] = await Promise.all([
      db.select({
        id: tenantMembers.id,
        userId: tenantMembers.userId,
        roleSlug: tenantMembers.roleSlug,
        status: tenantMembers.status,
        joinedAt: tenantMembers.joinedAt,
        fullName: users.fullName,
        email: users.email,
        avatarUrl: users.avatarUrl,
        emailVerified: users.emailVerified,
        roleName: roles.name,
        // #2726: `permissions: roles.permissions` used to sit here. POST (:36)
        // and PATCH (:189) on this path are admin-only; this read was not, so
        // any session got each member's email, role and every boolean that role
        // grants. No consumer reads the field — the delegate and bulk-transfer
        // pickers map userId/fullName/email only — and the role editor gets the
        // same map from GET /api/tenant/roles instead.
        contactCount: sql<number>`(SELECT count(*)::int FROM contacts WHERE assigned_to = ${tenantMembers.userId} AND tenant_id = ${ctx.tenantId} AND deleted_at IS NULL)`,
        dealCount: sql<number>`(SELECT count(*)::int FROM deals WHERE assigned_to = ${tenantMembers.userId} AND tenant_id = ${ctx.tenantId} AND deleted_at IS NULL)`,
        taskCount: sql<number>`(SELECT count(*)::int FROM tasks WHERE assigned_to = ${tenantMembers.userId} AND tenant_id = ${ctx.tenantId} AND deleted_at IS NULL AND status = 'pending')`
      })
      .from(tenantMembers)
      .innerJoin(users, eq(users.id, tenantMembers.userId))
      .leftJoin(roles, eq(roles.id, tenantMembers.roleId))
      .where(and(eq(tenantMembers.tenantId, ctx.tenantId), eq(tenantMembers.status, 'active')))
      .orderBy(asc(tenantMembers.joinedAt)),
      
      // #5061: explicit columns. A bare select() shipped `token` and `tenantId` to anyone with team.view.
      db.select({
        id: invitations.id, email: invitations.email, roleSlug: invitations.roleSlug,
        invitedBy: invitations.invitedBy, expiresAt: invitations.expiresAt, createdAt: invitations.createdAt,
      })
      .from(invitations)
      .where(and(
        eq(invitations.tenantId, ctx.tenantId),
        isNull(invitations.acceptedAt),
        sql`expires_at > now()`
      ))
      .orderBy(desc(invitations.createdAt)),
    ]);

    return NextResponse.json({ data: members, invitations: invites });
 
 
  } catch (err) {
    await logError({ error: err, context: 'members GET', requestMethod: 'GET' });
    return apiError(err);
  }
});

export const PATCH = withApiRoute(async (request: NextRequest) => {
  try {
  const limited = await rateLimitMutating(request, 'settings', 'patch');
  if (limited) return limited;
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isAdmin) return NextResponse.json(apiFail('FORBIDDEN', 'Admin required'), { status: 403 });
    // Audit 2026-12-30 finding 1: membership and role changes need a signed-in admin, never an API key.
    if (ctx.authMethod === 'api_key') return NextResponse.json(apiFail('FORBIDDEN', 'Member changes require a signed-in admin'), { status: 403 });

    const rawPatch = await readJsonBody(request);
    const patchValidated = validateBody(updateMemberSchema, rawPatch);
    if (patchValidated instanceof NextResponse) return patchValidated;
    const pv = patchValidated.data;
    const { email: _email, role_slug: roleSlug } = pv;
    const { memberId, action, reassignTo, reason } = rawPatch;
    if (!memberId || !action) return NextResponse.json(apiFail('BAD_REQUEST', 'memberId and action required'), { status: 400 });

    const [target] = await db.select({
      userId: tenantMembers.userId,
      roleSlug: tenantMembers.roleSlug,
      fullName: users.fullName,
      email: users.email,
    })
    .from(tenantMembers)
    .innerJoin(users, eq(users.id, tenantMembers.userId))
    .where(and(eq(tenantMembers.id, memberId), eq(tenantMembers.tenantId, ctx.tenantId)))
    .limit(1);

    if (!target) return NextResponse.json(apiFail('NOT_FOUND', 'Member not found'), { status: 404 });
    // Admin-vs-admin guard: touching another admin requires platform
    // super-admin — EXCEPT the workspace owner, who must always retain a
    // management path (no super-admin is provisioned in production, so
    // without this exception a rogue admin could never be demoted/removed).
    // Self role-changes stay blocked for everyone (use ownership transfer).
    if (target.roleSlug === 'admin' && !ctx.isSuperAdmin) {
      if (target.userId === ctx.userId) {
        return NextResponse.json(apiFail('FORBIDDEN', 'Cannot modify your own admin role — transfer ownership first'), { status: 403 });
      }
      const [t] = await db.select({ ownerId: tenants.ownerId })
        .from(tenants)
        .where(eq(tenants.id, ctx.tenantId))
        .limit(1);
      if (!t || t.ownerId !== ctx.userId) {
        return NextResponse.json(apiFail('FORBIDDEN', 'Cannot modify another admin'), { status: 403 });
      }
    }
    if (target.userId === ctx.userId && action === 'remove') return NextResponse.json(apiFail('BAD_REQUEST', 'Cannot remove yourself — transfer ownership first'), { status: 400 });

    if (action === 'change_role') {
      const denyRole = requirePerm(ctx, 'team.manage_roles');
      if (denyRole) return denyRole;

      if (!roleSlug) return NextResponse.json(apiFail('BAD_REQUEST', 'roleSlug required'), { status: 400 });
      const [role] = await db.select()
        .from(roles)
        .where(and(or(isNull(roles.tenantId), eq(roles.tenantId, ctx.tenantId)), eq(roles.slug, roleSlug), isNull(roles.deletedAt)))
        .limit(1);
      
      const concurrencyWhere = concurrencyGuard(tenantMembers, rawPatch.expectedUpdatedAt);
      const whereConditions: SQL[] = [eq(tenantMembers.id, memberId)];
      if (concurrencyWhere) whereConditions.push(concurrencyWhere);

      // #3079: the guard's 409 must reach the CLIENT. `return stale` inside a
      // transaction callback only resolves the transaction — the old shape
      // discarded it, committed, killed the target's sessions and answered
      // ok:true for a role change that matched zero rows.
      const staleResponse = await db.transaction(async (tx) => {
        const [updated] = await tx.update(tenantMembers)
          .set({ roleSlug, roleId: role?.id || null })
          .where(and(...whereConditions))
          .returning();

        const stale = checkStaleUpdate(updated);
        if (stale) return stale;
          
        await logAudit({ tenantId: ctx.tenantId, userId: ctx.userId, action: 'role_change', entityType: 'member', entityId: target.userId, newData: { role: roleSlug }, dbOrTx: tx as DbClient });
        return null;
      });
      if (staleResponse) return staleResponse;

      // Invalidate session cache so the role/permission change takes effect immediately
      // (the middleware re-checks DB on cache miss, but this forces it)
      await deleteUserSessions(target.userId);

    } else if (action === 'remove') {
      const denyRemove = requirePerm(ctx, 'team.remove');
      if (denyRemove) return denyRemove;

      const reassignUserId = reassignTo || ctx.userId;
      // The new owner must be someone who can still see the records: an active
      // member of this workspace other than the one leaving. An unchecked id
      // parked the departing member's book on a stranger or on themselves.
      if (reassignTo) {
        if (reassignTo === target.userId) {
          return NextResponse.json(apiFail('BAD_REQUEST', 'reassignTo must be a different member'), { status: 400 });
        }
        const [heir] = await db.select({ userId: tenantMembers.userId })
          .from(tenantMembers)
          .where(and(eq(tenantMembers.tenantId, ctx.tenantId), eq(tenantMembers.userId, reassignTo), eq(tenantMembers.status, 'active')))
          .limit(1);
        if (!heir) return NextResponse.json(apiFail('BAD_REQUEST', 'reassignTo must be an active member of this workspace'), { status: 400 });
      }

      // finder2 #4: everything the member still owns moves, not just contacts,
      // deals and 'pending' tasks. Leads, open tickets and tasks in any open
      // status (in_progress, on_hold, …) were left on a user nobody can see.
      const ownedContacts = and(eq(contacts.assignedTo, target.userId), eq(contacts.tenantId, ctx.tenantId), isNull(contacts.deletedAt));
      const ownedDeals = and(eq(deals.assignedTo, target.userId), eq(deals.tenantId, ctx.tenantId), isNull(deals.deletedAt));
      const openTasks = and(
        eq(tasks.assignedTo, target.userId), eq(tasks.tenantId, ctx.tenantId), isNull(tasks.deletedAt),
        notInArray(tasks.status, ['completed', 'cancelled']), sql`${tasks.completed} IS NOT TRUE`,
      );
      const ownedLeads = and(eq(leads.assignedTo, target.userId), eq(leads.tenantId, ctx.tenantId), isNull(leads.deletedAt));
      const openTickets = and(
        eq(supportTickets.assignedTo, target.userId), eq(supportTickets.tenantId, ctx.tenantId), isNull(supportTickets.deletedAt),
        notInArray(supportTickets.status, ['closed', 'resolved']),
      );

      const [[cCount], [dCount], [tCount], [lCount], [kCount]] = await Promise.all([
        db.select({ n: sql<number>`count(*)::int` }).from(contacts).where(ownedContacts),
        db.select({ n: sql<number>`count(*)::int` }).from(deals).where(ownedDeals),
        db.select({ n: sql<number>`count(*)::int` }).from(tasks).where(openTasks),
        db.select({ n: sql<number>`count(*)::int` }).from(leads).where(ownedLeads),
        db.select({ n: sql<number>`count(*)::int` }).from(supportTickets).where(openTickets),
      ]);

      // #3291: revocation is a consequence of the membership write, not a separate
      // manual step. The UPDATE commits with the removal, and the audit names the
      // count so an admin can see what was taken away.
      // #3407: the removal claims the from-state (any status other than
      // 'removed') and the optional client concurrency token. A zero-row claim
      // means someone already removed this member — short-circuit the whole
      // consequence chain so a concurrent double-remove cannot write two
      // departure rows, duplicate audits or revoke twice.
      const removal = await db.transaction(async (tx) => {
        const concurrencyWhere = concurrencyGuard(tenantMembers, rawPatch.expectedUpdatedAt);
        const [updated] = await tx.update(tenantMembers)
          .set({ status: 'removed' })
          .where(and(
            eq(tenantMembers.id, memberId),
            eq(tenantMembers.tenantId, ctx.tenantId),
            ne(tenantMembers.status, 'removed'),
            ...(concurrencyWhere ? [concurrencyWhere] : []),
          ))
          .returning();

        const stale = checkStaleUpdate(updated);
        if (stale) return { stale, revokedKeyIds: [] as string[] };

        // Reassign data
        await tx.update(contacts).set({ assignedTo: reassignUserId, lastAssignedAt: new Date() }).where(ownedContacts);
        await tx.update(deals).set({ assignedTo: reassignUserId }).where(ownedDeals);
        await tx.update(tasks).set({ assignedTo: reassignUserId }).where(openTasks);
        await tx.update(leads).set({ assignedTo: reassignUserId }).where(ownedLeads);
        await tx.update(supportTickets).set({ assignedTo: reassignUserId }).where(openTickets);

        const keyIds = await revokeUserApiKeys(tx as unknown as DbClient, ctx.tenantId, target.userId);

        // Log departure
        await tx.insert(userDepartures).values({
          tenantId: ctx.tenantId,
          userId: target.userId,
          userEmail: target.email,
          userName: target.fullName,
          departedBy: ctx.userId,
          reason: reason || null,
          contactsReassignedTo: reassignUserId,
          contactsCount: cCount?.n || 0,
          dealsCount: dCount?.n || 0,
          tasksCount: tCount?.n || 0,
        });

        // Update user count
        const [userCountResult] = await tx.select({
          count: sql<number>`count(*)::int`
        })
        .from(tenantMembers)
        .where(and(eq(tenantMembers.tenantId, ctx.tenantId), eq(tenantMembers.status, 'active')));

        await tx.update(tenants)
          .set({ currentUsers: userCountResult?.count || 0 })
          .where(eq(tenants.id, ctx.tenantId));

        return { stale: null, revokedKeyIds: keyIds };
      });

      if (removal.stale) return removal.stale;
      const revokedKeyIds = removal.revokedKeyIds;

      // Notify
      if (reassignTo && reassignTo !== ctx.userId) {
        await createNotification({
          userId: reassignTo, tenantId: ctx.tenantId, type: 'system',
          title: `${cCount?.n || 0} contacts, ${dCount?.n || 0} deals, ${lCount?.n || 0} leads, ${tCount?.n || 0} tasks and ${kCount?.n || 0} tickets reassigned to you`,
          body: `From ${target.fullName || target.email} who left the workspace`,
          link: '/tenant/contacts',
        });
      }
      await logAudit({ tenantId: ctx.tenantId, userId: ctx.userId, action: 'member_removed', entityType: 'member', entityId: target.userId, newData: { reassigned_to: reassignUserId, contacts: cCount?.n, deals: dCount?.n, tasks: tCount?.n, leads: lCount?.n, tickets: kCount?.n } });
      await logAudit({ tenantId: ctx.tenantId, userId: ctx.userId, action: 'api_keys_revoked', entityType: 'member', entityId: target.userId, newData: { count: revokedKeyIds.length, reason: 'member_removed' } });

      // Invalidate removed member's sessions
      await deleteUserSessions(target.userId);

    } else if (action === 'suspend') {
      const concurrencyWhere = concurrencyGuard(tenantMembers, rawPatch.expectedUpdatedAt);
      const whereConditions: SQL[] = [eq(tenantMembers.id, memberId)];
      if (concurrencyWhere) whereConditions.push(concurrencyWhere);

      // #3291: the key revocation commits with the suspension. #3079: the stale
      // guard's 409 is returned OUT of the transaction to the caller — `return
      // stale` from inside the callback only resolves the transaction, which is how
      // a zero-row update used to answer ok:true (and would now revoke keys for a
      // member who was never suspended).
      const suspension = await db.transaction(async (tx) => {
        const [updated] = await tx.update(tenantMembers).set({ status: 'suspended' }).where(and(...whereConditions)).returning();

        const stale = checkStaleUpdate(updated);
        if (stale) return { stale, revokedKeyIds: [] as string[] };

        return { stale: null, revokedKeyIds: await revokeUserApiKeys(tx as unknown as DbClient, ctx.tenantId, target.userId) };
      });
      if (suspension.stale) return suspension.stale;

      await logAudit({ tenantId: ctx.tenantId, userId: ctx.userId, action: 'api_keys_revoked', entityType: 'member', entityId: target.userId, newData: { count: suspension.revokedKeyIds.length, reason: 'member_suspended' } });

      // Invalidate suspended member's sessions
      await deleteUserSessions(target.userId);
    } else if (action === 'reactivate') {
      const concurrencyWhere = concurrencyGuard(tenantMembers, rawPatch.expectedUpdatedAt);
      const whereConditions: SQL[] = [eq(tenantMembers.id, memberId)];
      if (concurrencyWhere) whereConditions.push(concurrencyWhere);

      const [updated] = await db.update(tenantMembers).set({ status: 'active' }).where(and(...whereConditions)).returning();

      const stale = checkStaleUpdate(updated);
      if (stale) return stale;
    } else if (action === 'assign_lead') {
      let _parsedBody: { contactId?: string };
      try { _parsedBody = await readJsonBody(request); } catch { return NextResponse.json(apiFail('BAD_REQUEST', 'Invalid JSON'), { status: 400 }); }
      const { contactId } = _parsedBody;
      if (contactId) {
        await db.transaction(async (tx) => {
          await tx.update(contacts).set({ assignedTo: target.userId, lastAssignedAt: new Date() }).where(and(eq(contacts.id, contactId), eq(contacts.tenantId, ctx.tenantId)));
          await tx.insert(leadAssignments).values({
            tenantId: ctx.tenantId,
            contactId: contactId,
            userId: target.userId,
          });
        });
      }
    } else {
      return NextResponse.json(apiFail('BAD_REQUEST', `Unknown action: ${action}`), { status: 400 });
    }

    return NextResponse.json({ ok: true });
 
 
  } catch (err) {
    await logError({ error: err, context: 'members PATCH', requestMethod: 'PATCH' });
    return apiError(err);
  }
});
