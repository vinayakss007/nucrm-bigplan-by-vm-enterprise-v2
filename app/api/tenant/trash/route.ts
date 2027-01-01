/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { apiFail } from '@/lib/api/api-envelope';
import { can, requireAuth, requirePerm } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { contacts, deals, tasks, companies, leads, projects } from '@/drizzle/schema';
import { eq, and, isNotNull, sql, desc } from 'drizzle-orm';
import { setIncludeDeleted, clearIncludeDeleted } from '@/lib/db/rls';
import { logError } from '@/lib/errors-server';
import { logAudit } from '@/lib/audit';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { trashRestoreBodySchema, trashDeleteBodySchema } from '@/lib/api/schemas/rest-4';
import { validateBulkSize } from '@/lib/api/bulk-operations';
import { MAX_BULK_RESTORE, TRASH_TABLES, restoreTrashRow, trashScope } from '@/lib/trash/restore';
import { withApiRoute } from '@/lib/api/with-api-route';

/** Unified row shape shared by all six trash queries in GET. */
interface TrashItem {
  resource_type: string;
  id: string;
  deleted_at: Date | null;
  deleted_by: string | null;
  name: string | null;
  extra: string | null;
  email: string | null;
}

export const GET = withApiRoute(async (req: NextRequest) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    const type = new URL(req.url).searchParams.get('type');

    // The app-level query asks for deleted_at IS NOT NULL, but RLS on every
    // deleted_at table is armed with `deleted_at IS NULL OR
    // app.include_deleted = 'true'` (migration 0145). Without setting the GUC
    // the policy side evaluates to `deleted_at IS NULL` and the tombstoned rows
    // are invisible to RLS regardless of the app predicate (#3406 policy arm).
    await setIncludeDeleted();

    const contactQuery = db
      .select({
        resource_type: sql<string>`'contact'`,
        id: contacts.id,
        deleted_at: contacts.deletedAt,
        deleted_by: contacts.deletedBy,
        name: sql<string>`${contacts.firstName} || ' ' || ${contacts.lastName}`,
        extra: contacts.leadStatus,
        email: contacts.email,
      })
      .from(contacts)
      .where(and(eq(contacts.tenantId, ctx.tenantId), isNotNull(contacts.deletedAt), trashScope(ctx, 'contact')));

    const dealQuery = db
      .select({
        resource_type: sql<string>`'deal'`,
        id: deals.id,
        deleted_at: deals.deletedAt,
        deleted_by: deals.deletedBy,
        name: deals.title,
        extra: sql<string>`NULL`, // stage name would require join, keeping it simple for trash list
        email: sql<string>`NULL`,
      })
      .from(deals)
      .where(and(eq(deals.tenantId, ctx.tenantId), isNotNull(deals.deletedAt), trashScope(ctx, 'deal')));

    const taskQuery = db
      .select({
        resource_type: sql<string>`'task'`,
        id: tasks.id,
        deleted_at: tasks.deletedAt,
        deleted_by: tasks.deletedBy,
        name: tasks.title,
        extra: tasks.priority,
        email: sql<string>`NULL`,
      })
      .from(tasks)
      .where(and(eq(tasks.tenantId, ctx.tenantId), isNotNull(tasks.deletedAt), trashScope(ctx, 'task')));

    // No trashScope: companies.view_all is defined and enforced nowhere, so this
    // list stays tenant-wide for companies too (#2597 — the same call #2699 and
    // #2704 make, rather than a product decision smuggled in as a bug fix).
    const companyQuery = db
      .select({
        resource_type: sql<string>`'company'`,
        id: companies.id,
        deleted_at: companies.deletedAt,
        deleted_by: companies.deletedBy,
        name: companies.name,
        extra: sql<string>`NULL`,
        email: sql<string>`NULL`,
      })
      .from(companies)
      .where(and(eq(companies.tenantId, ctx.tenantId), isNotNull(companies.deletedAt)));

    const leadQuery = db
      .select({
        resource_type: sql<string>`'lead'`,
        id: leads.id,
        deleted_at: leads.deletedAt,
        deleted_by: leads.deletedBy,
        name: sql<string>`${leads.firstName} || ' ' || ${leads.lastName}`,
        extra: leads.leadStatus,
        email: sql<string>`NULL`,
      })
      .from(leads)
      .where(and(eq(leads.tenantId, ctx.tenantId), isNotNull(leads.deletedAt), trashScope(ctx, 'lead')));

    // And none here either: the catalogue has no `projects.*` permission at all,
    // and `projects` records its owner as `owner_id` rather than `assigned_to`
    // (`drizzle/schema/projects.ts:22`), so there is no rule to borrow.
    const projectQuery = db
      .select({
        resource_type: sql<string>`'project'`,
        id: projects.id,
        deleted_at: projects.deletedAt,
        deleted_by: projects.deletedBy,
        name: projects.name,
        extra: projects.status,
        email: sql<string>`NULL`,
      })
      .from(projects)
      .where(and(eq(projects.tenantId, ctx.tenantId), isNotNull(projects.deletedAt)));

    let items: TrashItem[] = [];
    if (type) {
      if (type === 'contact') items = await contactQuery.orderBy(desc(contacts.deletedAt)).limit(200);
      else if (type === 'deal') items = await dealQuery.orderBy(desc(deals.deletedAt)).limit(200);
      else if (type === 'task') items = await taskQuery.orderBy(desc(tasks.deletedAt)).limit(200);
      else if (type === 'company') items = await companyQuery.orderBy(desc(companies.deletedAt)).limit(200);
      else if (type === 'lead') items = await leadQuery.orderBy(desc(leads.deletedAt)).limit(200);
      else if (type === 'project') items = await projectQuery.orderBy(desc(projects.deletedAt)).limit(200);
    } else {
      const results = await Promise.all([
        contactQuery.limit(100),
        dealQuery.limit(100),
        taskQuery.limit(100),
        companyQuery.limit(100),
        leadQuery.limit(100),
        projectQuery.limit(100),
      ]);
      items = results.flat().sort((a, b) => 
        new Date(b.deleted_at!).getTime() - new Date(a.deleted_at!).getTime()
      );
    }

    const now = Date.now();
    const withExpiry = items.map((item: TrashItem) => ({
      ...item,
      days_remaining: Math.max(0, 30 - Math.floor((now - new Date(item.deleted_at ?? 0).getTime()) / 86400000)),
    }));

    await clearIncludeDeleted();
    return NextResponse.json({ data: withExpiry, total: withExpiry.length });
 
 
  } catch (err) {
    await clearIncludeDeleted().catch((e: unknown) => void logError({ error: e, context: 'trash:clearIncludeDeleted GET', level: 'warning' }));
    return apiError(err);
  }
});

interface BulkRestoreItemResult {
  index: number;
  id: string;
  resource_type: string;
  status: 'restored' | 'denied' | 'not-found' | 'failed';
  error?: string;
}

/**
 * PATCH /api/tenant/trash
 *
 * Single row: `{ id, resource_type }` — the shape the per-row Restore button
 * has always sent; its status codes (400/403/404/409/200) are unchanged.
 *
 * Bulk (#465): `{ items: [{ id, resource_type }, ...] }`, capped at
 * `MAX_BULK_RESTORE`. Each item gets the same permission, row scope, RLS-armed
 * transaction and plan-counter treatment as the single shape, and the response
 * reports per item (`restored | denied | not-found | failed`) instead of
 * failing the whole batch on one bad row.
 */
export const PATCH = withApiRoute(async (req: NextRequest) => {
  try {
    const limited = await rateLimitMutating(req, 'trash', 'patch');
    if (limited) return limited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const parsed = validateBody(trashRestoreBodySchema, await readJsonBody(req));
    if (parsed instanceof NextResponse) return parsed;
    const rawBody = parsed.data;

    if (rawBody.items !== undefined) {
      if (!Array.isArray(rawBody.items)) {
        return NextResponse.json(apiFail('INVALID_BODY', 'items must be an array'), { status: 400 });
      }
      const oversized = validateBulkSize(rawBody.items, MAX_BULK_RESTORE);
      if (oversized) return oversized;

      const items: { id: string; resource_type: string }[] = [];
      for (const raw of rawBody.items) {
        const item = raw as { id?: unknown; resource_type?: unknown } | null;
        if (!item || typeof item !== 'object' || typeof item.id !== 'string' || typeof item.resource_type !== 'string') {
          return NextResponse.json(
            apiFail('INVALID_BULK_ITEM', 'each item requires a string id and resource_type'),
            { status: 400 },
          );
        }
        items.push({ id: item.id, resource_type: item.resource_type });
      }

      const results: BulkRestoreItemResult[] = [];
      for (const [index, item] of items.entries()) {
        const { id, resource_type } = item;
        const entry = TRASH_TABLES[resource_type];
        if (!entry) {
          results.push({ index, id, resource_type, status: 'failed', error: 'Invalid resource_type' });
          continue;
        }
        // Same rule as the single shape (#2716): the permission belongs to the
        // row being restored, so a mixed selection can partly succeed.
        if (!can(ctx, entry.restorePerm)) {
          results.push({ index, id, resource_type, status: 'denied', error: `Permission denied: ${entry.restorePerm} required` });
          continue;
        }
        try {
          const outcome = await restoreTrashRow(db, ctx, resource_type, id);
          if (outcome.status === 'restored') {
            results.push({ index, id, resource_type, status: 'restored' });
          } else if (outcome.status === 'not-found') {
            results.push({ index, id, resource_type, status: 'not-found' });
          } else if (outcome.status === 'stale') {
            results.push({ index, id, resource_type, status: 'failed', error: 'Stale data — this record was modified by another user. Please refresh and retry.' });
          } else {
            results.push({ index, id, resource_type, status: 'failed', error: outcome.error ?? 'Restore failed' });
          }
        } catch (err) {
          // M1: a DB error's message carries the failed SQL; log it, report a fixed reason.
          void logError({ error: err, context: 'trash bulk restore item', tenantId: ctx.tenantId, metadata: { resource_type, id } });
          results.push({ index, id, resource_type, status: 'failed', error: 'Restore failed' });
        }
      }

      await clearIncludeDeleted();
      const summary = {
        total: results.length,
        restored: results.filter((r) => r.status === 'restored').length,
        denied: results.filter((r) => r.status === 'denied').length,
        notFound: results.filter((r) => r.status === 'not-found').length,
        failed: results.filter((r) => r.status === 'failed').length,
      };
      await logAudit({ tenantId: ctx.tenantId, userId: ctx.userId, action: 'bulk_restore', entityType: 'trash', metadata: summary });
      return NextResponse.json({ ok: true, results, summary });
    }

    const { id, resource_type } = rawBody;
    if (!id || !resource_type) return NextResponse.json(apiFail('BAD_REQUEST', 'id and resource_type required'), { status: 400 });

    const entry = TRASH_TABLES[resource_type];
    if (!entry) return NextResponse.json(apiFail('BAD_REQUEST', 'Invalid resource_type'), { status: 400 });

    // The permission belongs to the row being restored, not to whichever entity
    // this route happened to ask about first (#2716).
    const deny = requirePerm(ctx, entry.restorePerm);
    if (deny) return deny;

    const outcome = await restoreTrashRow(db, ctx, resource_type, id);
    await clearIncludeDeleted();

    if (outcome.status === 'not-found') {
      return NextResponse.json(apiFail('NOT_FOUND', 'Not found in trash'), { status: 404 });
    }
    if (outcome.status === 'stale') {
      return NextResponse.json(apiFail('CONFLICT', 'Stale data — this record was modified by another user. Please refresh and retry.'), { status: 409 });
    }
    if (outcome.status !== 'restored') {
      return NextResponse.json(apiFail('RESTORE_FAILED', outcome.error ?? 'Restore failed'), { status: 500 });
    }

    await logAudit({ tenantId: ctx.tenantId, userId: ctx.userId, action:`restore`, entityType: resource_type, entityId: id });
    return NextResponse.json({ ok: true, message: `${resource_type} restored successfully` });
 
 
  } catch (err) {
    await clearIncludeDeleted().catch((e: unknown) => void logError({ error: e, context: 'trash:clearIncludeDeleted PATCH', level: 'warning' }));
    return apiError(err);
  }
});

export const DELETE = withApiRoute(async (req: NextRequest) => {
  try {
  const limited = await rateLimitMutating(req, 'trash', 'delete');
  if (limited) return limited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isAdmin) return NextResponse.json(apiFail('FORBIDDEN', 'Admin required to permanently delete'), { status: 403 });

    const parsed = validateBody(trashDeleteBodySchema, await readJsonBody(req));
    if (parsed instanceof NextResponse) return parsed;
    const { id, resource_type, purge_all } = parsed.data;
    if (!ctx.isAdmin && purge_all) {
      // purge_all needs the tombstone-read GUC; if the caller somehow bypassed
      // the isAdmin gate above (it cannot, but the GUC is session-scoped and a
      // leaked GUC is a real privilege, so this path explicitly refuses to set
      // it for a non-admin purge — the purge loop below is the only path that
      // sets include_deleted for a non-single-delete).
      await clearIncludeDeleted();
      return NextResponse.json(apiFail('FORBIDDEN', 'Admin required to permanently delete'), { status: 403 });
    }

    if (purge_all) {
      // Two things were wrong with calling purge_trash() alone here. It covers
      // contacts/deals/companies/tasks, while this endpoint's own list (TRASH_TABLES) also shows
      // leads and projects — so 'purge all trash' left two of the six types behind, and the nightly
      // cron had to grow its own leads delete (#57) to make up for it. And the number it returned
      // was the function's `v_count`, which increments once per DELETE statement it runs, not once
      // per row: the panel's "Purged N items" toast showed 4 whether 4 or 4,000 rows went.
      // Count what the 30-day window actually covers (RLS bounds it to this tenant, exactly as it
      // bounds the function's own deletes), then let the function do the four tables it owns and
      // delete the two it does not. PP-045.
      // The count query and the purge both touch tombstoned rows through
      // RLS-armed policies (migration 0145). The purge_trash() function is not
      // SECURITY DEFINER — it runs as the calling role (nucrm) and its DELETEs
      // go through the same policies the app queries do, so the GUC must be set
      // or the function returns 0 rows purged (the DELETEs are silently blocked
      // by RLS, not by permission).
      await setIncludeDeleted();

      const qualified = await db.execute(sql`
        SELECT
          (SELECT count(*) FROM ${contacts}
             WHERE ${contacts.deletedAt} IS NOT NULL
               AND ${contacts.deletedAt} < NOW() - interval '30 days')
        + (SELECT count(*) FROM ${deals}
             WHERE ${deals.deletedAt} IS NOT NULL
               AND ${deals.deletedAt} < NOW() - interval '30 days')
        + (SELECT count(*) FROM ${companies}
             WHERE ${companies.deletedAt} IS NOT NULL
               AND ${companies.deletedAt} < NOW() - interval '30 days')
        + (SELECT count(*) FROM ${tasks}
             WHERE ${tasks.deletedAt} IS NOT NULL
               AND ${tasks.deletedAt} < NOW() - interval '30 days')
        + (SELECT count(*) FROM ${leads}
             WHERE ${leads.deletedAt} IS NOT NULL
               AND ${leads.deletedAt} < NOW() - interval '30 days')
        + (SELECT count(*) FROM ${projects}
             WHERE ${projects.deletedAt} IS NOT NULL
               AND ${projects.deletedAt} < NOW() - interval '30 days') AS n
      `);
      const n = Number((qualified.rows[0] as { n?: number | string } | undefined)?.n ?? 0);

      await db.execute(sql`SELECT public.purge_trash() as count`);

      for (const table of [leads, projects]) {
        await db
          .delete(table)
          .where(and(
            eq(table.tenantId, ctx.tenantId),
            isNotNull(table.deletedAt),
            sql`${table.deletedAt} < NOW() - interval '30 days'`,
          ));
      }

      await clearIncludeDeleted();

      await logAudit({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        action: 'purge_trash',
        entityType: 'trash',
        metadata: { purged: Number.isFinite(n) ? n : 0 },
      });
      return NextResponse.json({ ok: true, purged: Number.isFinite(n) ? n : 0 });
    }

    if (!id || !resource_type) return NextResponse.json(apiFail('BAD_REQUEST', 'id and resource_type required'), { status: 400 });

    const entry = TRASH_TABLES[resource_type];
    if (!entry) return NextResponse.json(apiFail('BAD_REQUEST', 'Invalid resource_type'), { status: 400 });

    // Permanent delete reads the tombstoned row through an RLS-armed policy,
    // so the GUC must be set for the DELETE's USING/WITH CHECK to admit the row.
    await setIncludeDeleted();

    const result = await db
      .delete(entry.table)
      .where(and(eq(entry.table.id, id), eq(entry.table.tenantId, ctx.tenantId), isNotNull(entry.table.deletedAt)));
      
    await clearIncludeDeleted();

    if (result.rowCount === 0) return NextResponse.json(apiFail('NOT_FOUND', 'Not found in trash'), { status: 404 });
    
    await logAudit({ tenantId: ctx.tenantId, userId: ctx.userId, action:'permanent_delete', entityType: resource_type, entityId: id });
    return NextResponse.json({ ok: true });
 
 
  } catch (err) {
    await clearIncludeDeleted().catch((e: unknown) => void logError({ error: e, context: 'trash:clearIncludeDeleted DELETE', level: 'warning' }));
    return apiError(err);
  }
});
