/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Bulk Company Operations
 * POST /api/tenant/companies/bulk
 * Body: { action, company_ids?, payload?, selectAll?, filters? }
 * Actions: assign, status, delete, tag
 * When selectAll=true, company_ids is optional; companies are resolved from filters.
 */
import { apiError } from '@/lib/api-error';
import { escapeLike } from '@/lib/api/sanitize-like';
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, requirePerm, type AuthContext } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { companies, tenantMembers, segments, segmentMembers } from '@/drizzle/schema';
import { eq, and, sql, inArray, or, ilike, isNull } from 'drizzle-orm';
import { logAudit, bulkIdsAudit } from '@/lib/audit';
import { logError } from '@/lib/errors-server';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { companiesBulkBodySchema } from '@/lib/api/schemas/rest-2';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { withApiRoute } from '@/lib/api/with-api-route';
import { enforceFieldWrite } from '@/lib/rbac/enforce';
import { apiFail } from '@/lib/api/api-envelope';

const MAX_BULK = 500;

export const POST = withApiRoute(async (req: NextRequest) => {
  const limited = await rateLimitMutating(req, 'bulk', 'post');
  if (limited) return limited;
  
  
  let ctx!: AuthContext;
  try {
    const auth = await requireAuth(req);
    if (auth instanceof NextResponse) return auth;
    ctx = auth;

    const parsed = validateBody(companiesBulkBodySchema, await readJsonBody(req));
    if (parsed instanceof NextResponse) return parsed;
    const body = parsed.data;
    const { action, payload } = body;
    const selectAll = body.selectAll === true;
    const filters = body.filters;

    let company_ids: string[] = body.company_ids;

    if (selectAll) {
      const whereConditions = [
        eq(companies.tenantId, ctx.tenantId),
        sql`${companies.deletedAt} IS NULL`,
      ];
      if (filters?.q) {
        whereConditions.push(or(
          ilike(companies.name, `%${escapeLike(filters.q)}%`),
        )!);
      }
      const matched = await db.select({ id: companies.id }).from(companies).where(and(...whereConditions));
      company_ids = matched.map(r => r.id);
      if (!company_ids.length) return NextResponse.json(apiFail('NOT_FOUND', 'No companies match the provided filters'), { status: 404 });
      if (company_ids.length > MAX_BULK) return NextResponse.json(apiFail('BAD_REQUEST', `Max ${MAX_BULK} companies per bulk operation (matched ${company_ids.length})`), { status: 400 });
    } else {
      if (!Array.isArray(company_ids) || !company_ids.length)
        return NextResponse.json(apiFail('BAD_REQUEST', 'company_ids array required'), { status: 400 });
      if (company_ids.length > MAX_BULK)
        return NextResponse.json(apiFail('BAD_REQUEST', `Max ${MAX_BULK} companies per bulk operation`), { status: 400 });
    }

    // Validate all IDs belong to this tenant
    const valid = await db
      .select({ id: companies.id })
      .from(companies)
      .where(
        and(
          inArray(companies.id, company_ids),
          eq(companies.tenantId, ctx.tenantId),
          sql`${companies.deletedAt} IS NULL`
        )
      );
    
    const validIds = valid.map(r => r.id);
    // #3154 — see the same note in tasks/bulk: this set is filtered
    // `deletedAt IS NULL`, so the trashed ids a `restore` names can never survive
    // it, and the honest call of that verb was answered 404 before the switch.
    // The case below resolves its own set, deals/leads-style (#2692).
    if (!validIds.length && action !== 'restore')
      return NextResponse.json(apiFail('NOT_FOUND', 'No valid companies found'), { status: 404 });

    let affected = 0;
    // #3220 — the audit records the ids this action wrote. `validIds` is filtered
    // `deletedAt IS NULL`, so for `restore` it names none of the rows touched.
    let auditIds: string[] = validIds;

    // #2618 — same doctrine as the deals bulk gate (#2641): the action writes
    // the column that IS the action, so a field_permissions restriction on it
    // must reject (403) rather than perform a stripped, meaningless update.
    const BULK_WATCHED_FIELDS: Record<string, string[]> = {
      assign: ['assigned_to'],
      status: ['status'],
      tag: ['tags'],
      update_field: ['custom_fields'],
    };
    const watched = BULK_WATCHED_FIELDS[action];
    if (watched) {
      const { stripped } = await enforceFieldWrite(
        ctx, 'companies', Object.fromEntries(watched.map((f) => [f, true])),
      );
      if (stripped.length > 0) {
        return NextResponse.json(
          { error: `field_permissions restricts: ${stripped.join(', ')}` },
          { status: 403 },
        );
      }
    }

    switch (action) {
      case 'assign': {
        const deny = requirePerm(ctx, 'companies.assign');
        if (deny) return deny;
        if (!payload.assigned_to) return NextResponse.json(apiFail('BAD_REQUEST', 'assigned_to required'), { status: 400 });
        
        // Verify assignee is a member
        const [member] = await db
          .select({ userId: tenantMembers.userId })
          .from(tenantMembers)
          .where(
            and(
              eq(tenantMembers.userId, payload.assigned_to),
              eq(tenantMembers.tenantId, ctx.tenantId),
              eq(tenantMembers.status, 'active')
            )
          )
          .limit(1);
        
        if (!member) return NextResponse.json(apiFail('NOT_FOUND', 'Assignee not found'), { status: 404 });
        
        const res = await db
          .update(companies)
          .set({
            // #2960: write the first-class #1084 columns. The old code put the
            // assignee in metadata JSON, which no reader consults and which the
            // owner-scope filters and idx_companies_assigned cannot see.
            assignedTo: payload.assigned_to,
            updatedAt: new Date(),
          })
          .where(
            and(
              inArray(companies.id, validIds),
              eq(companies.tenantId, ctx.tenantId)
            )
          );
        
        affected = res.rowCount ?? 0;
        break;
      }
      case 'status': {
        const deny = requirePerm(ctx, 'companies.edit');
        if (deny) return deny;
        const STATUSES = ['active','inactive','archived'];
        if (!payload.status || !STATUSES.includes(payload.status))
          return NextResponse.json(apiFail('BAD_REQUEST', `status must be one of: ${STATUSES.join(', ')}`), { status: 400 });
        
        const res = await db
          .update(companies)
          .set({
            // #2960: companies.status is a first-class notNull column (#1084);
            // the metadata JSON it used to write is read by nothing.
            status: payload.status,
            updatedAt: new Date(),
          })
          .where(
            and(
              inArray(companies.id, validIds),
              eq(companies.tenantId, ctx.tenantId)
            )
          );
        
        affected = res.rowCount ?? 0;
        break;
      }
      case 'delete': {
        const deny = requirePerm(ctx, 'companies.delete');
        if (deny) return deny;
        
        const res = await db
          .update(companies)
          .set({
            deletedAt: new Date(),
            deletedBy: ctx.userId,
            isCustomer: false,
            updatedAt: new Date(),
          })
          .where(
            and(
              inArray(companies.id, validIds),
              eq(companies.tenantId, ctx.tenantId),
              sql`${companies.deletedAt} IS NULL`
            )
          );
        
        affected = res.rowCount ?? 0;
        break;
      }
      case 'tag': {
        const deny = requirePerm(ctx, 'companies.edit');
        if (deny) return deny;
        const tag = payload.tag?.trim();
        if (!tag) return NextResponse.json(apiFail('BAD_REQUEST', 'tag required'), { status: 400 });
        
        const res = await db
          .update(companies)
          .set({
            tags: sql`array_append(${companies.tags}, ${tag})`,
            updatedAt: new Date(),
          })
          .where(
            and(
              inArray(companies.id, validIds),
              eq(companies.tenantId, ctx.tenantId),
              sql`NOT (${tag} = ANY(${companies.tags}))`
            )
          );
        
        affected = res.rowCount ?? 0;
        break;
      }
      case 'update_field': {
        const deny = requirePerm(ctx, 'companies.edit');
        if (deny) return deny;
        const fieldKey = payload['field_key'] as string | undefined;
        const fieldValue = payload['field_value'];
        if (!fieldKey) return NextResponse.json(apiFail('BAD_REQUEST', 'field_key required'), { status: 400 });
        
        const res = await db
          .update(companies)
          .set({
            customFields: sql`jsonb_set(COALESCE(${companies.customFields}, '{}'::jsonb), ${'{"' + fieldKey + '"}'}::text[], ${JSON.stringify(fieldValue)}::jsonb, true)`,
            updatedAt: new Date(),
          })
          .where(
            and(
              inArray(companies.id, validIds),
              eq(companies.tenantId, ctx.tenantId)
            )
          );
        
        affected = res.rowCount ?? 0;
        break;
      }
      case 'archive': {
        const deny = requirePerm(ctx, 'companies.delete');
        if (deny) return deny;
        const res = await db
          .update(companies)
          .set({
            deletedAt: new Date(),
            deletedBy: ctx.userId,
            updatedAt: new Date(),
          })
          .where(
            and(
              inArray(companies.id, validIds),
              eq(companies.tenantId, ctx.tenantId)
            )
          );
        affected = res.rowCount ?? 0;
        break;
      }
      case 'restore': {
        const deny = requirePerm(ctx, 'companies.edit');
        if (deny) return deny;

        // #3154 — `validIds` is built under `deletedAt IS NULL`, so it holds no
        // trashed company by construction: this wrote `deletedAt = null` over a set
        // of rows that were never deleted and reported the count as a restore.
        // Re-resolve against the trash, off the caller's id set, the way
        // deals/bulk:409 and leads/bulk:306 do (#2692). Scope is deliberately the
        // same tenant + tombstone pair the route's own validation uses: this route
        // carries no owner narrowing anywhere, and neither does any other read or
        // write of `companies` — `companies.view_all` is defined and enforced
        // nowhere, which #2597 tracks and seven call sites comment around. Settling
        // it for one action here would make the inconsistency worse, not better.
        const restorable = await db
          .select({ id: companies.id })
          .from(companies)
          .where(
            and(
              inArray(companies.id, company_ids),
              eq(companies.tenantId, ctx.tenantId),
              sql`${companies.deletedAt} IS NOT NULL`
            )
          );
        const restorableIds = restorable.map(r => r.id);
        if (!restorableIds.length) {
          return NextResponse.json(apiFail('NOT_FOUND', 'No deleted companies found to restore'), { status: 404 });
        }

        const res = await db
          .update(companies)
          .set({
            deletedAt: null,
            deletedBy: null,
            updatedAt: new Date(),
          })
          .where(
            and(
              inArray(companies.id, restorableIds),
              eq(companies.tenantId, ctx.tenantId),
              sql`${companies.deletedAt} IS NOT NULL`
            )
          );
        affected = res.rowCount ?? 0;
        auditIds = restorableIds;
        break;
      }
      case 'add_to_segment': {
        const deny = requirePerm(ctx, 'companies.edit');
        if (deny) return deny;
        const segId = payload['segment_id'] as string | undefined;
        if (!segId) return NextResponse.json(apiFail('BAD_REQUEST', 'segment_id required'), { status: 400 });
        const [seg] = await db.select({ id: segments.id }).from(segments)
          .where(and(eq(segments.id, segId), eq(segments.tenantId, ctx.tenantId), isNull(segments.deletedAt)))
          .limit(1);
        if (!seg) return NextResponse.json(apiFail('NOT_FOUND', 'Segment not found'), { status: 404 });
        const memberValues = validIds.map(entityId => ({ segmentId: segId, entityId, tenantId: ctx.tenantId }));
        // #3220 — RETURNING yields only the members this statement created; the ids
        // `onConflictDoNothing` skipped must not be claimed by the audit.
        const inserted = await db
          .insert(segmentMembers)
          .values(memberValues)
          .onConflictDoNothing()
          .returning({ entityId: segmentMembers.entityId });
        affected = inserted.length;
        auditIds = inserted.map(r => r.entityId);
        break;
      }
      default:
        return NextResponse.json(apiFail('BAD_REQUEST', `Unknown action: ${action}`), { status: 400 });
    }

    await logAudit({
      tenantId: ctx.tenantId, userId: ctx.userId,
      action: `bulk_${action}`, entityType: 'company',
      newData: bulkIdsAudit({ idsKey: 'company_ids', ids: auditIds, affected, payload }),
    });

    return NextResponse.json({ ok: true, affected, action });
 
 
  } catch (err) {
    await logError({ error: err, context: 'tenant/companies bulk POST', requestMethod: 'POST' });
    await logError({ error: err, context: 'companies/bulk', tenantId: ctx?.tenantId });
    return apiError(err);
  }
});

