/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { escapeLike } from '@/lib/api/sanitize-like';
import { apiError } from '@/lib/api-error';
import { requireAuth } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { users, contacts, deals, tasks, activities, tenantMembers, tenants } from '@/drizzle/schema';
import { eq, and, or, ilike, sql, desc, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { uuidIdSchemaWith } from '@/lib/validation/uuid';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { cancelOpenEnrollments } from '@/lib/cron/sequence-steps';
import { withApiRoute } from '@/lib/api/with-api-route';
import { logger } from '@/lib/logger';
import { apiFail } from '@/lib/api/api-envelope';

const restoreUserDataSchema = z.object({
  user_id: uuidIdSchemaWith('user_id is required'),
  tenant_id: uuidIdSchemaWith('tenant_id is required'),
  records: z.object({
    contacts: z.array(z.record(z.string(), z.unknown())).optional(),
    deals: z.array(z.record(z.string(), z.unknown())).optional(),
    tasks: z.array(z.record(z.string(), z.unknown())).optional(),
  }),
  source: z.string().optional().default('manual'),
});

/**
 * Per-User Data Find & Restore API
 *
 * USE CASE: A specific user's data needs to be found, exported, or restored.
 * - User accidentally deleted their contacts
 * - Need to audit what data belongs to a specific user
 * - User leaving — export their owned data
 * - Restore a specific user's records from backup
 *
 * GET  /api/superadmin/user-data?user_id=...&tenant_id=...
 *      → Find all data owned/created by a specific user
 *
 * GET  /api/superadmin/user-data?search=email@...
 *      → Search for a user across all tenants by email/name
 *
 * POST /api/superadmin/user-data
 *      → Restore specific records for a user from backup data
 *
 * DELETE /api/superadmin/user-data
 *      → Soft-delete all data owned by a user (for GDPR right-to-erasure)
 */

// ── GET: Find user data ──────────────────────────────────────────────────────

export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isSuperAdmin) {
      return NextResponse.json(apiFail('FORBIDDEN', 'Super admin required'), { status: 403 });
    }

    const { searchParams } = new URL(request.url);
    const userId = searchParams.get('user_id');
    const tenantId = searchParams.get('tenant_id');
    const search = searchParams.get('search');
    const action = searchParams.get('action') || 'summary'; // summary | full | export

    // ── Search for user by email/name ────────────────────────────────────
    if (search) {
      const pattern = `%${escapeLike(search)}%`;
      const foundUsers = await db.select({
        id: users.id,
        email: users.email,
        fullName: users.fullName,
        createdAt: users.createdAt,
        isSuperAdmin: users.isSuperAdmin,
        emailVerified: users.emailVerified,
      })
        .from(users)
        .where(or(
          ilike(users.email, pattern),
          ilike(users.fullName, pattern)
        ))
        .orderBy(desc(users.createdAt))
        .limit(20);

      // Get memberships for all users in a single query
      const userIds = foundUsers.map(u => u.id);
      const allMemberships = userIds.length > 0
        ? await db.select({
            userId: tenantMembers.userId,
            tenantId: tenantMembers.tenantId,
            roleSlug: tenantMembers.roleSlug,
            status: tenantMembers.status,
          })
            .from(tenantMembers)
            .where(inArray(tenantMembers.userId, userIds))
        : [];

      const membershipsByUserId = new Map<string, typeof allMemberships>();
      for (const m of allMemberships) {
        const list = membershipsByUserId.get(m.userId);
        if (list) list.push(m);
        else membershipsByUserId.set(m.userId, [m]);
      }

      const results = foundUsers.map(u => ({
        ...u,
        memberships: membershipsByUserId.get(u.id) ?? [],
      }));

      return NextResponse.json({ users: results, total: results.length });
    }

    // ── Get specific user's data ─────────────────────────────────────────
    if (!userId) {
      return NextResponse.json(
        { error: 'Provide user_id or search parameter' },
        { status: 400 }
      );
    }

    // Verify user exists
    const user = await db.query.users.findFirst({
      where: eq(users.id, userId),
      columns: { id: true, email: true, fullName: true, createdAt: true },
    });

    if (!user) {
      return NextResponse.json(apiFail('NOT_FOUND', 'User not found'), { status: 404 });
    }

    // Get all tenants this user belongs to
    const memberships = await db.select({
      tenantId: tenantMembers.tenantId,
      roleSlug: tenantMembers.roleSlug,
      status: tenantMembers.status,
      joinedAt: tenantMembers.createdAt,
    })
      .from(tenantMembers)
      .where(eq(tenantMembers.userId, userId));

    // Determine which tenant to scope to
    const scopeTenantId = tenantId || memberships[0]?.tenantId;

    if (!scopeTenantId) {
      return NextResponse.json({
        user,
        memberships,
        data: { contacts: 0, deals: 0, tasks: 0, activities: 0, notes: 0 },
        message: 'User has no tenant memberships',
      });
    }

    // ── Summary: count records owned by this user ────────────────────────
    if (action === 'summary') {
      const [contactCount, dealCount, taskCount, activityCount] = await Promise.all([
        db.select({ count: sql<number>`count(*)::int` })
          .from(contacts)
          .where(and(
            eq(contacts.tenantId, scopeTenantId),
            eq(contacts.assignedTo, userId),
            sql`${contacts.deletedAt} IS NULL`
          )),
        db.select({ count: sql<number>`count(*)::int` })
          .from(deals)
          .where(and(
            eq(deals.tenantId, scopeTenantId),
            eq(deals.assignedTo, userId),
            sql`${deals.deletedAt} IS NULL`
          )),
        db.select({ count: sql<number>`count(*)::int` })
          .from(tasks)
          .where(and(
            eq(tasks.tenantId, scopeTenantId),
            eq(tasks.assignedTo, userId)
          )),
        db.select({ count: sql<number>`count(*)::int` })
          .from(activities)
          .where(and(
            eq(activities.tenantId, scopeTenantId),
            eq(activities.userId, userId)
          )),
      ]);

      return NextResponse.json({
        user,
        memberships,
        scopedTenantId: scopeTenantId,
        data: {
          contacts: contactCount[0]?.count ?? 0,
          deals: dealCount[0]?.count ?? 0,
          tasks: taskCount[0]?.count ?? 0,
          activities: activityCount[0]?.count ?? 0,
        },
      });
    }

    // ── Full: return actual records ──────────────────────────────────────
    if (action === 'full' || action === 'export') {
      const limit = action === 'export' ? 10000 : 100;

      const [userContacts, userDeals, userTasks, userActivities] = await Promise.all([
        db.select({
          id: contacts.id,
          firstName: contacts.firstName,
          lastName: contacts.lastName,
          email: contacts.email,
          phone: contacts.phone,
          leadStatus: contacts.leadStatus,
          createdAt: contacts.createdAt,
        })
          .from(contacts)
          .where(and(
            eq(contacts.tenantId, scopeTenantId),
            eq(contacts.assignedTo, userId),
            sql`${contacts.deletedAt} IS NULL`
          ))
          .orderBy(desc(contacts.createdAt))
          .limit(limit),

        db.select({
          id: deals.id,
          title: deals.title,
          value: deals.amount,
          stage: deals.stageId,
          createdAt: deals.createdAt,
        })
          .from(deals)
          .where(and(
            eq(deals.tenantId, scopeTenantId),
            eq(deals.assignedTo, userId),
            sql`${deals.deletedAt} IS NULL`
          ))
          .orderBy(desc(deals.createdAt))
          .limit(limit),

        db.select({
          id: tasks.id,
          title: tasks.title,
          priority: tasks.priority,
          completed: tasks.completed,
          dueDate: tasks.dueDate,
          createdAt: tasks.createdAt,
        })
          .from(tasks)
          .where(and(
            eq(tasks.tenantId, scopeTenantId),
            eq(tasks.assignedTo, userId)
          ))
          .orderBy(desc(tasks.createdAt))
          .limit(limit),

        db.select({
          id: activities.id,
          type: activities.eventType,
          description: activities.description,
          createdAt: activities.createdAt,
        })
          .from(activities)
          .where(and(
            eq(activities.tenantId, scopeTenantId),
            eq(activities.userId, userId)
          ))
          .orderBy(desc(activities.createdAt))
          .limit(limit),
      ]);

      return NextResponse.json({
        user,
        memberships,
        scopedTenantId: scopeTenantId,
        data: {
          contacts: userContacts,
          deals: userDeals,
          tasks: userTasks,
          activities: userActivities,
        },
        counts: {
          contacts: userContacts.length,
          deals: userDeals.length,
          tasks: userTasks.length,
          activities: userActivities.length,
        },
      });
    }

    return NextResponse.json(apiFail('BAD_REQUEST', 'Invalid action. Use: summary, full, export'), { status: 400 });
 
 
  } catch (err) {
    return apiError(err);
  }
});

// ── POST: Restore specific user records from backup ──────────────────────────

const CHUNK_SIZE = 100;

/**
 * Chunked restore for one record set.
 *
 * #3409: `onConflictDoNothing()` makes the chunk size a wish, not a fact — only
 * the rows that come back were admitted, the same rule #3111 set on the trash
 * door. `insertMany` therefore reports the admitted count and everything derived
 * from it (the operator's report and the tenant's quota columns) moves by rows
 * actually written, never by rows requested. A chunk that throws is retried row
 * by row so one bad record costs one record instead of the whole batch.
 */
async function restoreChunked(
  rows: Array<Record<string, unknown>>,
  shape: (rest: Record<string, unknown>) => Record<string, unknown>,
  insertMany: (values: Array<Record<string, unknown>>) => Promise<number>,
): Promise<{ restored: number; errors: number }> {
  let restored = 0;
  let errors = 0;

  for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
    const values = rows.slice(i, i + CHUNK_SIZE).map((row) => {
      const { id: _id, ...rest } = row;
      return shape(rest);
    });

    try {
      restored += await insertMany(values);
    } catch {
      for (const value of values) {
        try {
          restored += await insertMany([value]);
        } catch {
          errors++;
        }
      }
    }
  }

  return { restored, errors };
}

export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isSuperAdmin) {
      return NextResponse.json(apiFail('FORBIDDEN', 'Super admin required'), { status: 403 });
    }

    const raw = await readJsonBody(request);
    const parsed = validateBody(restoreUserDataSchema, raw);
    if (parsed instanceof NextResponse) return parsed;
    const { user_id, tenant_id, records, source } = parsed.data;

    // Verify user and tenant exist
    const user = await db.query.users.findFirst({
      where: eq(users.id, user_id),
      columns: { id: true, email: true },
    });
    if (!user) return NextResponse.json(apiFail('NOT_FOUND', 'User not found'), { status: 404 });

    const results: Record<string, { restored: number; errors: number }> = {};

    // Restore contacts
    if (records.contacts?.length) {
      const { restored: contactsRestored, errors: contactErrors } = await restoreChunked(
        records.contacts,
        (rest) => ({ ...rest, tenantId: tenant_id, assignedTo: user_id, createdAt: new Date(), updatedAt: new Date(), deletedAt: null }),
        async (values) => (await db.insert(contacts).values(values as typeof contacts.$inferInsert[]).onConflictDoNothing().returning({ id: contacts.id })).length,
      );

      // #3409: rows re-admitted here were invisible to the tenant's quota column,
      // so a restore could push a tenant past `maxContacts` by exactly however
      // many came back — SQL-side, by the rows actually admitted (#2344, #3111).
      if (contactsRestored > 0) {
        await db.update(tenants)
          .set({ currentContacts: sql`COALESCE(${tenants.currentContacts}, 0) + ${contactsRestored}` })
          .where(eq(tenants.id, tenant_id));
      }

      results['contacts'] = { restored: contactsRestored, errors: contactErrors };
    }

    // Restore deals
    if (records.deals?.length) {
      const { restored: dealsRestored, errors: dealErrors } = await restoreChunked(
        records.deals,
        (rest) => ({ ...rest, tenantId: tenant_id, assignedTo: user_id, createdAt: new Date(), updatedAt: new Date(), deletedAt: null }),
        async (values) => (await db.insert(deals).values(values as typeof deals.$inferInsert[]).onConflictDoNothing().returning({ id: deals.id })).length,
      );

      // #3409: `currentDeals` is priced against `plans.maxDeals` the same way.
      if (dealsRestored > 0) {
        await db.update(tenants)
          .set({ currentDeals: sql`COALESCE(${tenants.currentDeals}, 0) + ${dealsRestored}` })
          .where(eq(tenants.id, tenant_id));
      }

      results['deals'] = { restored: dealsRestored, errors: dealErrors };
    }

    // Restore tasks — no quota column prices tasks, so the report is the only
    // number this set feeds.
    if (records.tasks?.length) {
      results['tasks'] = await restoreChunked(
        records.tasks,
        (rest) => ({ ...rest, tenantId: tenant_id, assignedTo: user_id, createdAt: new Date(), updatedAt: new Date() }),
        async (values) => (await db.insert(tasks).values(values as typeof tasks.$inferInsert[]).onConflictDoNothing().returning({ id: tasks.id })).length,
      );
    }

    logger.info(`[User Data Restore] user=${user_id}, tenant=${tenant_id}, source=${source}`, { results }); // #2529: id, not email — stdout reaches Loki; #4511 structured meta

    return NextResponse.json({
      success: true,
      message: `Data restored for ${user.email}`,
      results,
    });
 
 
  } catch (err) {
    return apiError(err);
  }
});

// ── DELETE: Soft-delete all user data (GDPR right-to-erasure) ────────────────

export const DELETE = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isSuperAdmin) {
      return NextResponse.json(apiFail('FORBIDDEN', 'Super admin required'), { status: 403 });
    }

    const { searchParams } = new URL(request.url);
    const userId = searchParams.get('user_id');
    const tenantId = searchParams.get('tenant_id');
    const confirm = searchParams.get('confirm');

    if (!userId || !tenantId) {
      return NextResponse.json(apiFail('BAD_REQUEST', 'user_id and tenant_id required'), { status: 400 });
    }

    if (confirm !== 'true') {
      return NextResponse.json({
        error: 'Add ?confirm=true to confirm deletion. This soft-deletes all records owned by this user.',
        warning: 'This action cannot be easily undone. Ensure you have a backup first.',
      }, { status: 400 });
    }

    const now = new Date();

    const cancelledEnrollments = await db.transaction(async (tx) => {
      const erased = await tx.update(contacts)
        .set({ deletedAt: now })
        .where(and(
          eq(contacts.tenantId, tenantId),
          eq(contacts.assignedTo, userId),
          sql`${contacts.deletedAt} IS NULL`
        ))
        .returning({ id: contacts.id });

      // #2392: an erasure that leaves the drip running mails the very person who
      // asked to be removed — the worst shape of this leak, and the reason the
      // tombstone write is captured instead of fire-and-forget.
      const cancelled = await cancelOpenEnrollments(tx, tenantId, {
        contactIds: erased.map((c) => c.id),
      });

      await tx.update(deals)
        .set({ deletedAt: now })
        .where(and(
          eq(deals.tenantId, tenantId),
          eq(deals.assignedTo, userId),
          sql`${deals.deletedAt} IS NULL`
        ));

      return cancelled;
    });

    logger.info(`[User Data DELETE] GDPR erasure for user=${userId}, tenant=${tenantId}`);

    return NextResponse.json({
      success: true,
      message: `All data soft-deleted for user in tenant ${tenantId}. Records can be restored from trash within 30 days.`,
      deleted: {
        contacts: 'soft-deleted',
        deals: 'soft-deleted',
      },
      cancelled_enrollments: cancelledEnrollments,
    });
 
 
  } catch (err) {
    return apiError(err);
  }
});
