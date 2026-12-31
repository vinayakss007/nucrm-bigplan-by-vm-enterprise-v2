/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Bulk Lead Operations
 * POST /api/tenant/leads/bulk
 * Body: { action, lead_ids, payload? }
 * Actions: status, assign, tag, delete
 */
import { apiError } from '@/lib/api-error';
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { leads, tenantMembers, sequences, sequenceEnrollments, segments, segmentMembers, tenants, plans } from '@/drizzle/schema';
import { eq, and, inArray, sql, isNull } from 'drizzle-orm';
import { logAudit, bulkIdsAudit } from '@/lib/audit';
import { logError } from '@/lib/errors-server';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { leadsBulkBodySchema } from '@/lib/api/schemas/api-b-2';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { convertLeadCore } from '@/lib/leads/convert';
import { limitsEnforce } from '@/lib/usage/middleware';
import { withApiRoute } from '@/lib/api/with-api-route';
import { enforceFieldWrite } from '@/lib/rbac/enforce';
import { ownerScope } from '@/lib/api/owner-scope';
import { firstStepDueAt } from '@/lib/cron/sequence-steps';
import { apiFail } from '@/lib/api/api-envelope';

const MAX_BULK = 500;

export const POST = withApiRoute(async (req: NextRequest) => {
  const limited = await rateLimitMutating(req, 'bulk', 'post');
  if (limited) return limited;

  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const parsed = validateBody(leadsBulkBodySchema, await readJsonBody(req));
    if (parsed instanceof NextResponse) return parsed;
    const { action, lead_ids, payload } = parsed.data;
    if (lead_ids.length > MAX_BULK)
      return NextResponse.json(apiFail('BAD_REQUEST', `Max ${MAX_BULK} leads per bulk operation`), { status: 400 });

    // #2692 — into both id sets this route writes, the way #2671/#2673/#2674 put
    // it into deals, contacts and tasks. Without it a `sales_rep` (whose
    // `leads.view_all` is off, lib/permissions/definitions.ts:134) could name up
    // to MAX_BULK of another rep's lead ids and have nine actions write them.
    // `and()` skips the undefined a `view_all` holder gets — see lib/api/owner-scope.ts.
    const mine = ownerScope(ctx, 'leads.view_all', leads);

    // Validate all IDs belong to this tenant — and to this caller.
    const validLeads = await db
      .select({ id: leads.id })
      .from(leads)
      .where(
        and(
          inArray(leads.id, lead_ids),
          eq(leads.tenantId, ctx.tenantId),
          sql`${leads.deletedAt} IS NULL`,
          mine
        )
      );
    
    const validIds = validLeads.map(r => r.id);
    // `restore` operates on soft-deleted rows, which the live-only validation
    // above (deletedAt IS NULL) never matches — it resolves its own set of
    // restorable ids, so don't bail out here for that action.
    if (!validIds.length && action !== 'restore')
      return NextResponse.json(apiFail('NOT_FOUND', 'No valid leads found'), { status: 404 });

    // #2618 — mirror of the deals bulk gate (#2641): status/assign write real
    // lead columns straight from payload keys, and stripping the action's only
    // value would leave the action meaningless, so reject (403) when
    // field_permissions restricts them.
    const BULK_WATCHED_FIELDS: Record<string, string[]> = {
      status: ['lead_status'],
      assign: ['assigned_to'],
    };
    const watched = BULK_WATCHED_FIELDS[action];
    if (watched) {
      const { stripped } = await enforceFieldWrite(
        ctx, 'leads', Object.fromEntries(watched.map((f) => [f, true])),
      );
      if (stripped.length > 0) {
        return NextResponse.json(
          { error: `field_permissions restricts: ${stripped.join(', ')}` },
          { status: 403 },
        );
      }
    }

    let affected = 0;
    let skippedAlreadyConverted = 0;
    // #3220 — the audit names the ids this action wrote. `validIds` is filtered
    // `deletedAt IS NULL`, so for `restore` / `add_to_segment` it is a set that does
    // not contain a single row the action touched.
    let auditIds: string[] = validIds;

    switch (action) {
      case 'status': {
        const deny = requirePerm(ctx, 'leads.edit');
        if (deny) return deny;
        const STATUSES = ['new','contacted','qualified','unqualified','converted','lost'];
        if (!payload.lead_status || !STATUSES.includes(payload.lead_status))
          return NextResponse.json(apiFail('BAD_REQUEST', `lead_status must be one of: ${STATUSES.join(', ')}`), { status: 400 });

        // Converted leads must go through the full lead→contact conversion
        // pipeline (same logic as POST /api/tenant/leads/[id]/convert), not a
        // bare field update. Skip leads that are already converted.
        if (payload.lead_status === 'converted') {
          const alreadyConverted = await db
            .select({ id: leads.id })
            .from(leads)
            .where(
              and(
                inArray(leads.id, validIds),
                eq(leads.tenantId, ctx.tenantId),
                eq(leads.leadStatus, 'converted'),
                sql`${leads.convertedContactId} IS NOT NULL`
              )
            );
          const convertedSet = new Set(alreadyConverted.map(r => r.id));
          const toConvert = validIds.filter(id => !convertedSet.has(id));

          let convertedCount = 0;
          const convertedIds: string[] = [];
          const enforceLimits = limitsEnforce(ctx);
          for (const leadId of toConvert) {
            try {
              const result = await convertLeadCore({
                tenantId: ctx.tenantId,
                actorId: ctx.userId,
                leadId,
                enforceLimits,
              });
              if (result.ok) { convertedCount += 1; convertedIds.push(leadId); }
              else if (result.reason === 'contact_limit_reached' || result.reason === 'deal_limit_reached') {
                break;
              }
            } catch (err) {
              await logError({ error: err, context: 'leads/bulk:convert', tenantId: ctx.tenantId });
            }
          }
          affected = convertedCount;
          // #3220 — a conversion that threw is not a conversion. `count` already
          // said `convertedCount`; the id list said all of `validIds`, so the audit
          // claimed the ones that failed and the already-converted ones it skipped.
          auditIds = convertedIds;
          skippedAlreadyConverted = toConvert.length - convertedCount;
          break;
        }

        const res = await db
          .update(leads)
          .set({ 
            leadStatus: payload.lead_status, 
            updatedAt: new Date() 
          })
          .where(
            and(
              inArray(leads.id, validIds),
              eq(leads.tenantId, ctx.tenantId)
            )
          );
        affected = res.rowCount ?? 0;
        break;
      }
      case 'assign': {
        const deny = requirePerm(ctx, 'leads.assign');
        if (deny) return deny;
        if (!payload.assigned_to) return NextResponse.json(apiFail('BAD_REQUEST', 'assigned_to required'), { status: 400 });
        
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
          .update(leads)
          .set({ 
            assignedTo: payload.assigned_to, 
            updatedAt: new Date() 
          })
          .where(
            and(
              inArray(leads.id, validIds),
              eq(leads.tenantId, ctx.tenantId)
            )
          );
        affected = res.rowCount ?? 0;
        break;
      }
      case 'tag': {
        const deny = requirePerm(ctx, 'leads.edit');
        if (deny) return deny;
        const tag = payload.tag?.trim();
        if (!tag) return NextResponse.json(apiFail('BAD_REQUEST', 'tag required'), { status: 400 });
        
        const res = await db
          .update(leads)
          .set({
            tags: sql`array_append(${leads.tags}, ${tag})`,
            updatedAt: new Date()
          })
          .where(
            and(
              inArray(leads.id, validIds),
              eq(leads.tenantId, ctx.tenantId),
              sql`NOT (${tag} = ANY(${leads.tags}))`
            )
          );
        affected = res.rowCount ?? 0;
        break;
      }
      case 'delete': {
        const deny = requirePerm(ctx, 'leads.delete');
        if (deny) return deny;
        
        const res = await db
          .update(leads)
          .set({ 
            deletedAt: new Date(), 
            deletedBy: ctx.userId, 
            isArchived: true,
            updatedAt: new Date(),
          })
          .where(
            and(
              inArray(leads.id, validIds),
              eq(leads.tenantId, ctx.tenantId),
              sql`${leads.deletedAt} IS NULL`
            )
          );
        affected = res.rowCount ?? 0;
        break;
      }
      case 'convert': {
        const deny = requirePerm(ctx, 'leads.edit');
        if (deny) return deny;
        
        const res = await db
          .update(leads)
          .set({ 
            lifecycleStage: 'customer', 
            updatedAt: new Date() 
          })
          .where(
            and(
              inArray(leads.id, validIds),
              eq(leads.tenantId, ctx.tenantId)
            )
          );
        affected = res.rowCount ?? 0;
        break;
      }
      case 'update_field': {
        const deny = requirePerm(ctx, 'leads.edit');
        if (deny) return deny;
        const fieldKey = payload['field_key'] as string | undefined;
        const fieldValue = payload['field_value'];
        if (!fieldKey) return NextResponse.json(apiFail('BAD_REQUEST', 'field_key required'), { status: 400 });
        
        const res = await db
          .update(leads)
          .set({
            customFields: sql`jsonb_set(COALESCE(${leads.customFields}, '{}'::jsonb), ${'{"' + fieldKey + '"}'}::text[], ${JSON.stringify(fieldValue)}::jsonb, true)`,
            updatedAt: new Date(),
          })
          .where(
            and(
              inArray(leads.id, validIds),
              eq(leads.tenantId, ctx.tenantId)
            )
          );
        
        affected = res.rowCount ?? 0;
        break;
      }
      case 'archive': {
        const deny = requirePerm(ctx, 'leads.delete');
        if (deny) return deny;
        const res = await db
          .update(leads)
          .set({
            isArchived: true,
            deletedAt: new Date(),
            deletedBy: ctx.userId,
            updatedAt: new Date(),
          })
          .where(
            and(
              inArray(leads.id, validIds),
              eq(leads.tenantId, ctx.tenantId)
            )
          );
        affected = res.rowCount ?? 0;
        break;
      }
      case 'restore': {
        const deny = requirePerm(ctx, 'leads.edit');
        if (deny) return deny;

        // Restore targets SOFT-DELETED/archived rows. The `validIds` set above is
        // built with `deletedAt IS NULL`, so it never contains an archived lead —
        // reusing it made bulk restore a no-op. Re-resolve against the trashed set.
        // #2692 — and narrow that second set the same way: `deals/bulk` carries
        // `mine` into its restore for exactly this reason. Trash is not a
        // permission boundary; a foreign id here restores another rep's lead.
        const restorable = await db
          .select({ id: leads.id })
          .from(leads)
          .where(
            and(
              inArray(leads.id, lead_ids),
              eq(leads.tenantId, ctx.tenantId),
              sql`${leads.deletedAt} IS NOT NULL`,
              mine
            )
          );
        const restorableIds = restorable.map(r => r.id);
        if (!restorableIds.length) {
          return NextResponse.json(apiFail('NOT_FOUND', 'No deleted leads found to restore'), { status: 404 });
        }

        // Plan limit check: restoring leads could push count over limit (leads share contacts pool)
        const [tenantWithPlan] = await db
          .select({
            currentContacts: tenants.currentContacts,
            maxContacts: plans.maxContacts,
          })
          .from(tenants)
          .innerJoin(plans, eq(plans.id, tenants.planId))
          .where(eq(tenants.id, ctx.tenantId));

        if (tenantWithPlan && tenantWithPlan.maxContacts != null && ((tenantWithPlan.currentContacts ?? 0) + restorableIds.length) > tenantWithPlan.maxContacts) {
          return NextResponse.json(apiFail('FORBIDDEN', `Restore would exceed plan limit of ${tenantWithPlan.maxContacts} contacts (leads share the contacts pool).`), { status: 403 });
        }

        const res = await db
          .update(leads)
          .set({
            isArchived: false,
            deletedAt: null,
            deletedBy: null,
            updatedAt: new Date(),
          })
          .where(
            and(
              inArray(leads.id, restorableIds),
              eq(leads.tenantId, ctx.tenantId),
              sql`${leads.deletedAt} IS NOT NULL`
            )
          );
        affected = res.rowCount ?? 0;
        auditIds = restorableIds;
        break;
      }
      case 'add_to_segment': {
        const deny = requirePerm(ctx, 'leads.edit');
        if (deny) return deny;
        const segId = payload['segment_id'] as string | undefined;
        if (!segId) return NextResponse.json(apiFail('BAD_REQUEST', 'segment_id required'), { status: 400 });
        const [seg] = await db.select({ id: segments.id }).from(segments)
          .where(and(eq(segments.id, segId), eq(segments.tenantId, ctx.tenantId), isNull(segments.deletedAt)))
          .limit(1);
        if (!seg) return NextResponse.json(apiFail('NOT_FOUND', 'Segment not found'), { status: 404 });
        const memberValues = validIds.map(entityId => ({ segmentId: segId, entityId, tenantId: ctx.tenantId }));
        // #3220 — RETURNING yields exactly the members this statement created; the
        // ids `onConflictDoNothing` skipped must not appear in the audit.
        const inserted = await db
          .insert(segmentMembers)
          .values(memberValues)
          .onConflictDoNothing()
          .returning({ entityId: segmentMembers.entityId });
        affected = inserted.length;
        auditIds = inserted.map(r => r.entityId);
        break;
      }
      case 'add_to_sequence': {
        const deny = requirePerm(ctx, 'automations.manage');
        if (deny) return deny;
        const sequenceId = payload['sequence_id'] as string | undefined;
        if (!sequenceId) return NextResponse.json(apiFail('BAD_REQUEST', 'sequence_id required'), { status: 400 });
        
        const [seq] = await db.select({ id: sequences.id }).from(sequences)
          .where(and(eq(sequences.id, sequenceId), eq(sequences.tenantId, ctx.tenantId), isNull(sequences.deletedAt)))
          .limit(1);
        if (!seq) return NextResponse.json(apiFail('NOT_FOUND', 'Sequence not found'), { status: 404 });
        
        const leadContacts = await db
          .select({ contactId: leads.contactId })
          .from(leads)
          .where(
            and(
              inArray(leads.id, validIds),
              eq(leads.tenantId, ctx.tenantId),
              sql`${leads.contactId} IS NOT NULL`
            )
          );
        
        const contactIds = [...new Set(leadContacts.map(l => l.contactId).filter(Boolean))] as string[];
        if (!contactIds.length)
          return NextResponse.json(apiFail('BAD_REQUEST', 'No leads with linked contacts found'), { status: 400 });
        
        await db.transaction(async (tx) => {
          // #2793: without a due date the row is `active` but the cron's due sweep
          // can never select it, so the lead's drip silently never sent.
          const nextStepAt = await firstStepDueAt(tx, ctx.tenantId, sequenceId);
          const enrollValues = contactIds.map(contactId => ({
            tenantId: ctx.tenantId,
            sequenceId,
            contactId,
            enrolledBy: ctx.userId,
            status: 'active',
            currentStep: 1,
            nextStepAt,
          }));
          
          const res = await tx.insert(sequenceEnrollments).values(enrollValues).onConflictDoNothing();
          affected = res.rowCount ?? enrollValues.length;
          
          await tx.update(sequences).set({ enrollCount: sql`COALESCE(${sequences.enrollCount}, 0) + ${affected}` })
            .where(eq(sequences.id, sequenceId));
        });
        
        break;
      }
      default:
        return NextResponse.json(apiFail('BAD_REQUEST', `Unknown action: ${action}`), { status: 400 });
    }

    await logAudit({
      tenantId: ctx.tenantId, userId: ctx.userId,
      action: `bulk_${action}`, entityType: 'lead',
      newData: bulkIdsAudit({ idsKey: 'lead_ids', ids: auditIds, affected, payload }),
    });

    return NextResponse.json({
      ok: true,
      affected,
      action,
      ...(action === 'status' && payload.lead_status === 'converted'
        ? { skipped_already_converted: skippedAlreadyConverted }
        : {}),
    });
 
 
  } catch (err) {
    await logError({ error: err, context: 'leads/bulk', tenantId: undefined });
    return apiError(err);
  }
});
