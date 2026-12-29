/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * GET /api/tenant/next-actions (#4708)
 *
 * One owner-scoped read model for "what needs me now". Each source keeps its
 * own route's permission and owner rule; a source that refuses or fails is
 * reported by name, never silently folded into zero.
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, can } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { approvalRequests, contacts, followUps, slaBreaches, supportTickets, tasks, quotes, invoices, orders } from '@/drizzle/schema';
import { leadWarmingReplies } from '@/drizzle/schema/lead-warming';
import { and, eq, gt, inArray, isNull, lt, lte, notInArray, sql } from 'drizzle-orm';
import { withApiRoute } from '@/lib/api/with-api-route';
import { ownerScope } from '@/lib/api/owner-scope';
import { logError } from '@/lib/errors-server';
import { getAtRiskDeals } from '@/lib/ai/at-risk';
import {
  buildResult,
  priorityFor,
  type NextAction,
  type NextActionKind,
  type SourceFailure,
} from '@/lib/next-actions/model';

const PER_KIND_LIMIT = 10;

/** Run one source; a throw becomes a NAMED failure instead of zero rows. */
async function source(
  kind: NextActionKind,
  failed: SourceFailure[],
  fn: () => Promise<NextAction[]>,
): Promise<NextAction[]> {
  try {
    return await fn();
  } catch (err) {
    void logError({ error: err, context: `next-actions ${kind}` });
    failed.push({ kind, message: err instanceof Error ? err.message : 'source failed' });
    return [];
  }
}

export const GET = withApiRoute(async (request: NextRequest) => {
  const ctx = await requireAuth(request);
  if (ctx instanceof NextResponse) return ctx;

  const now = new Date();
  const failed: SourceFailure[] = [];
  const actions: NextAction[] = [];

  // ── Follow-ups due in the next week ────────────────────────────────
  if (!can(ctx, 'tasks.view')) {
    failed.push({ kind: 'follow_up', message: 'tasks.view not granted' });
  } else {
    actions.push(...await source('follow_up', failed, async () => {
      const rows = await db.select({ id: followUps.id, title: followUps.title, dueDate: followUps.dueDate })
        .from(followUps)
        .where(and(
          eq(followUps.tenantId, ctx.tenantId),
          isNull(followUps.deletedAt),
          eq(followUps.status, 'pending'),
          lte(followUps.dueDate, sql`now() + interval '7 days'`),
          can(ctx, 'tasks.view_all') ? undefined : eq(followUps.assignedTo, ctx.userId),
        ))
        .orderBy(followUps.dueDate)
        .limit(PER_KIND_LIMIT);
      return rows.map((r) => ({
        id: r.id, kind: 'follow_up' as const, title: r.title, subtitle: 'Follow-up',
        href: '/tenant/follow-ups', dueAt: r.dueDate?.toISOString() ?? null, priority: priorityFor(r.dueDate, now),
      }));
    }));
  }

  // ── Tasks due within a day (or overdue) ────────────────────────────
  if (!can(ctx, 'tasks.view')) {
    failed.push({ kind: 'task', message: 'tasks.view not granted' });
  } else {
    actions.push(...await source('task', failed, async () => {
      const rows = await db.select({ id: tasks.id, title: tasks.title, dueDate: tasks.dueDate, priority: tasks.priority })
        .from(tasks)
        .where(and(
          eq(tasks.tenantId, ctx.tenantId),
          isNull(tasks.deletedAt),
          eq(tasks.completed, false),
          lte(tasks.dueDate, sql`now() + interval '1 day'`),
          ownerScope(ctx, 'tasks.view_all', tasks),
        ))
        .orderBy(tasks.dueDate)
        .limit(PER_KIND_LIMIT);
      return rows.map((r) => ({
        id: r.id, kind: 'task' as const, title: r.title, subtitle: `${r.priority ?? 'medium'} priority`,
        href: '/tenant/tasks', dueAt: r.dueDate?.toISOString() ?? null, priority: priorityFor(r.dueDate, now),
      }));
    }));
  }

  // ── Warming replies that need an answer ────────────────────────────
  if (!can(ctx, 'automations.view')) {
    failed.push({ kind: 'reply', message: 'automations.view not granted' });
  } else {
    actions.push(...await source('reply', failed, async () => {
      const rows = await db.select({
        id: leadWarmingReplies.id, intent: leadWarmingReplies.intent,
        receivedAt: leadWarmingReplies.receivedAt, contactId: contacts.id,
        firstName: contacts.firstName, lastName: contacts.lastName,
      })
        .from(leadWarmingReplies)
        .innerJoin(contacts, eq(contacts.id, leadWarmingReplies.contactId))
        .where(and(
          eq(leadWarmingReplies.tenantId, ctx.tenantId),
          eq(leadWarmingReplies.requiresFollowUp, true),
          eq(leadWarmingReplies.followUpCreated, false),
          can(ctx, 'contacts.view_all') ? undefined : eq(contacts.assignedTo, ctx.userId),
        ))
        .orderBy(leadWarmingReplies.receivedAt)
        .limit(PER_KIND_LIMIT);
      return rows.map((r) => {
        const name = [r.firstName, r.lastName].filter(Boolean).join(' ') || 'a contact';
        return {
          id: r.id, kind: 'reply' as const, title: `Reply from ${name}`, subtitle: r.intent ?? 'needs review',
          href: `/tenant/contacts/${r.contactId}`, dueAt: r.receivedAt?.toISOString() ?? null, priority: 'high' as const,
        };
      });
    }));
  }

  // ── Pending approvals (admins only: the approvals route is admin-only) ──
  if (ctx.isAdmin) {
    actions.push(...await source('approval', failed, async () => {
      const rows = await db.select({
        id: approvalRequests.id, entityType: approvalRequests.entityType,
        entityId: approvalRequests.entityId, createdAt: approvalRequests.createdAt,
      })
        .from(approvalRequests)
        .where(and(eq(approvalRequests.tenantId, ctx.tenantId), eq(approvalRequests.status, 'pending')))
        .orderBy(approvalRequests.createdAt)
        .limit(PER_KIND_LIMIT);
      return rows.map((r) => ({
        id: r.id, kind: 'approval' as const, title: `${r.entityType} approval pending`, subtitle: r.entityId.slice(0, 8),
        href: '/tenant/approvals', dueAt: r.createdAt?.toISOString() ?? null, priority: 'medium' as const,
      }));
    }));
  }

  // ── Tickets with an unresolved SLA breach ──────────────────────────
  if (!can(ctx, 'tickets.view')) {
    failed.push({ kind: 'sla', message: 'tickets.view not granted' });
  } else {
    actions.push(...await source('sla', failed, async () => {
      const rows = await db.select({
        id: slaBreaches.id, ticketId: supportTickets.id, subject: supportTickets.subject,
        breachedAt: slaBreaches.breachedAt, breachType: slaBreaches.breachType,
      })
        .from(slaBreaches)
        .innerJoin(supportTickets, eq(supportTickets.id, sql`${slaBreaches.entityId}::uuid`))
        .where(and(
          eq(slaBreaches.tenantId, ctx.tenantId),
          eq(slaBreaches.entityType, 'ticket'),
          isNull(slaBreaches.resolvedAt),
          notInArray(supportTickets.status, ['resolved', 'closed']),
        ))
        .orderBy(slaBreaches.breachedAt)
        .limit(PER_KIND_LIMIT);
      return rows.map((r) => ({
        id: r.id, kind: 'sla' as const, title: r.subject, subtitle: `${r.breachType} SLA breached`,
        href: `/tenant/tickets/${r.ticketId}`, dueAt: r.breachedAt?.toISOString() ?? null, priority: 'high' as const,
      }));
    }));
  }

  // ── At-risk open deals (rule-based engine, no AI call) ─────────────
  if (!can(ctx, 'deals.view')) {
    failed.push({ kind: 'at_risk', message: 'deals.view not granted' });
  } else {
    actions.push(...await source('at_risk', failed, async () => {
      const risky = await getAtRiskDeals(ctx.tenantId);
      const scoped = can(ctx, 'deals.view_all') ? risky : risky.filter((d) => d.assignedTo === ctx.userId);
      return scoped.slice(0, PER_KIND_LIMIT).map((d) => ({
        id: d.id, kind: 'at_risk' as const, title: d.title,
        subtitle: [d.stageName, d.atRisk.severity, d.atRisk.reasons[0]].filter(Boolean).join(' · '),
        href: `/tenant/deals/${d.id}`,
        dueAt: null,
        priority: d.atRisk.severity === 'high' ? 'high' as const : d.atRisk.severity === 'medium' ? 'medium' as const : 'low' as const,
      }));
    }));
  }

  // ── Stuck hand-offs (runtime audit G9) ────────────────────────────
  // An accepted quote with no invoice and no order, and an overdue invoice with a
  // balance: the two moments money is dropped. Non-admins see their own records.
  if (can(ctx, 'quotes.view')) {
    actions.push(...await source('handoff', failed, async () => {
      const rows = await db.select({ id: quotes.id, title: quotes.title, acceptedAt: quotes.acceptedAt })
        .from(quotes)
        .where(and(
          eq(quotes.tenantId, ctx.tenantId),
          isNull(quotes.deletedAt),
          eq(quotes.status, 'accepted'),
          sql`NOT EXISTS (SELECT 1 FROM ${invoices} i WHERE i.quote_id = ${quotes.id} AND i.tenant_id = ${ctx.tenantId} AND i.deleted_at IS NULL)`,
          sql`NOT EXISTS (SELECT 1 FROM ${orders} o WHERE o.quote_id = ${quotes.id} AND o.tenant_id = ${ctx.tenantId} AND o.deleted_at IS NULL)`,
          ctx.isAdmin ? undefined : eq(quotes.createdBy, ctx.userId),
        ))
        .orderBy(quotes.acceptedAt)
        .limit(PER_KIND_LIMIT);
      return rows.map((r) => ({
        id: r.id, kind: 'handoff' as const, title: `Accepted: ${r.title}`, subtitle: 'No invoice or order yet',
        href: `/tenant/quotes/${r.id}`, dueAt: r.acceptedAt?.toISOString() ?? null, priority: 'high' as const,
      }));
    }));
  }
  if (can(ctx, 'invoices.view')) {
    actions.push(...await source('handoff', failed, async () => {
      const rows = await db.select({
        id: invoices.id, invoiceNumber: invoices.invoiceNumber, dueDate: invoices.dueDate, balanceDue: invoices.balanceDue,
      })
        .from(invoices)
        .where(and(
          eq(invoices.tenantId, ctx.tenantId),
          isNull(invoices.deletedAt),
          inArray(invoices.status, ['sent', 'partially_paid', 'overdue', 'pending']),
          lt(invoices.dueDate, sql`CURRENT_DATE`),
          gt(invoices.balanceDue, '0'),
          ctx.isAdmin ? undefined : eq(invoices.createdBy, ctx.userId),
        ))
        .orderBy(invoices.dueDate)
        .limit(PER_KIND_LIMIT);
      return rows.map((r) => ({
        id: r.id, kind: 'handoff' as const, title: `Overdue: ${r.invoiceNumber ?? 'invoice'}`,
        subtitle: `Balance ${Number(r.balanceDue ?? 0).toFixed(2)} unpaid`,
        href: `/tenant/invoices/${r.id}`, dueAt: r.dueDate ? new Date(String(r.dueDate)).toISOString() : null, priority: 'high' as const,
      }));
    }));
  }

  return NextResponse.json({ data: buildResult(actions, failed) });
});
