/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { checkRateLimit } from '@/lib/rate-limit';
import { apiError } from '@/lib/api-error';
import { validateBody, validateQuery, readJsonBody } from '@/lib/api/validate';
import { createTicketSchema, ticketBodyText, ticketQuerySchema } from '@/lib/api/schemas';
import { requireAuth, requirePerm, requireModule } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { supportTickets, contacts, users, activities } from '@/drizzle/schema';
import { eq, and, or, desc, sql, isNull, inArray } from 'drizzle-orm';
import { isUuid } from '@/lib/id';
import { apiFail } from '@/lib/api/api-envelope';
import { fireWebhooks } from '@/lib/webhooks';
import { resolveAssignee } from '@/lib/assignment-resolver';
import { logError } from '@/lib/errors-server';
import { withApiRoute } from '@/lib/api/with-api-route';
import { confirmationFilterSql, parseConfirmationFilter, unconfirmedTicketSql } from '@/lib/tickets/unconfirmed';

/**
 * Tenant Ticket Management
 * Restricted to Organizations with the 'service-helpdesk' module active.
 */
export const GET = withApiRoute(async (request: NextRequest) => {
  const limited = await checkRateLimit(request, { action: 'get', max: 120, windowMinutes: 1 }); if (limited) return limited;
  return _GET(request);
});

async function _GET(request: NextRequest) {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const modErr = await requireModule(ctx, 'service-helpdesk');
    if (modErr) return modErr;

    const permErr = requirePerm(ctx, 'tickets.view');
    if (permErr) return permErr;

    const { searchParams } = new URL(request.url);
    const qParams = Object.fromEntries(searchParams.entries());
    const qValidated = validateQuery(ticketQuerySchema, qParams);
    const q = qValidated instanceof NextResponse
      ? { offset: 0, limit: 50 }
      : qValidated.data;
    const status = searchParams.get('status');
    const contactId = searchParams.get('contact_id');
    const companyId = searchParams.get('company_id');
    if (companyId && !isUuid(companyId)) return NextResponse.json(apiFail('BAD_REQUEST', 'Invalid company_id'), { status: 400 });
    // #5446: anonymous tickets awaiting email confirmation (lib/tickets/unconfirmed.ts).
    const confirmation = parseConfirmationFilter(searchParams.get('confirmation'));
    const limit = Math.min(100, q.limit);
    const offset = q.offset;

    const filters = [
      eq(supportTickets.tenantId, ctx.tenantId),
      isNull(supportTickets.deletedAt),
      status ? eq(supportTickets.status, status) : null,
      contactId ? eq(supportTickets.contactId, contactId) : null,
      confirmation ? confirmationFilterSql(supportTickets.metadata, confirmation) : null,
      // UX audit (company related records): the company's own tickets plus
      // those of its contacts, same tenant only.
      companyId ? or(
        eq(supportTickets.companyId, companyId),
        inArray(supportTickets.contactId, db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.tenantId, ctx.tenantId), eq(contacts.companyId, companyId), isNull(contacts.deletedAt)))),
      ) : null,
    ].filter((x): x is NonNullable<typeof x> => x != null);

    const [countResult] = await db.select({ count: sql<number>`count(*)::int` })
      .from(supportTickets)
      .where(and(...filters));

    const query = db.select({
      id: supportTickets.id,
      tenantId: supportTickets.tenantId,
      contactId: supportTickets.contactId,
      subject: supportTickets.subject,
      body: supportTickets.body,
      status: supportTickets.status,
      priority: supportTickets.priority,
      category: supportTickets.category,
      assignedTo: supportTickets.assignedTo,
      createdAt: supportTickets.createdAt,
      // The flag only, never the submission's token hash.
      unconfirmed: sql<boolean>`${unconfirmedTicketSql(supportTickets.metadata)}`,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      assignedName: users.fullName,
    })
    .from(supportTickets)
    .leftJoin(contacts, eq(contacts.id, supportTickets.contactId))
    .leftJoin(users, eq(users.id, supportTickets.assignedTo))
    .where(and(...filters))
    .orderBy(desc(supportTickets.createdAt))
    .limit(limit)
    .offset(offset);

    const data = await query;

    return NextResponse.json({ data, total: countResult?.count ?? 0, limit, offset });
 
 
  } catch (err) {
    await logError({ error: err, context: 'tenant tickets GET', requestMethod: 'GET' });
    return apiError(err);
  }
}

export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const modErr = await requireModule(ctx, 'service-helpdesk');
    if (modErr) return modErr;

    const permErr = requirePerm(ctx, 'tickets.manage');
    if (permErr) return permErr;

    const body = await readJsonBody(request);
    const validated = validateBody(createTicketSchema, body);
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;

    const row = await db.transaction(async (tx) => {
      const [inserted] = await tx.insert(supportTickets)
        .values({
          tenantId: ctx.tenantId,
          createdBy: ctx.userId,
          contactId: v.contact_id || null,
          subject: v.subject,
          body: ticketBodyText(v),
          category: v.category || 'general',
          priority: v.priority,
          status: v.status,
        } as typeof supportTickets.$inferInsert)
        // #2498: name the returned columns. `.returning()` echoed all 23 columns —
        // the live `portal_token` bearer credential in the response AND, through
        // the automation payload below, copied into automation_runs.metadata
        // where DROP COLUMN cannot reach it. Same fix shape as #2440/#2443.
        .returning({
          id: supportTickets.id,
          tenantId: supportTickets.tenantId,
          contactId: supportTickets.contactId,
          subject: supportTickets.subject,
          body: supportTickets.body,
          status: supportTickets.status,
          priority: supportTickets.priority,
          category: supportTickets.category,
          assignedTo: supportTickets.assignedTo,
          createdAt: supportTickets.createdAt,
          updatedAt: supportTickets.updatedAt,
        });

      if (!inserted) throw new Error('Failed to create ticket');

      // #4761: assignment rules were only consulted for leads. When the caller
      // did not set an owner, resolve one here so the round-robin cursor and the
      // audit log commit atomically with the ticket.
      if (!inserted.assignedTo) {
        const resolved = await resolveAssignee(tx, {
          tenantId: ctx.tenantId,
          entityType: 'ticket',
          entityId: inserted.id,
          context: { skills: inserted.category ? [inserted.category] : null },
        });
        if (resolved) {
          await tx.update(supportTickets)
            .set({ assignedTo: resolved.assignedTo })
            .where(eq(supportTickets.id, inserted.id));
          inserted.assignedTo = resolved.assignedTo;
        }
      }

      return inserted;
    });

    // Show the ticket on the customer's timeline (best-effort: the ticket is already committed).
    if (row.contactId) {
      await db.insert(activities).values({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        contactId: row.contactId,
        entityType: 'ticket',
        entityId: row.id,
        eventType: 'ticket_created',
        description: `Support ticket opened: ${row.subject}`,
        metadata: { ticket_id: row.id, priority: row.priority },
      }).catch((err) => void logError({ error: err, context: 'ticket created activity', tenantId: ctx.tenantId, level: 'warning' }));
    }

    fireWebhooks(ctx.tenantId, 'ticket.created', {
      id: row.id,
      subject: row.subject,
      priority: row.priority,
      contact_id: row.contactId,
    }).catch((err) => logError({ error: err, context: 'tickets POST ticket.created webhook failed', tenantId: ctx.tenantId, userId: ctx.userId, requestMethod: 'POST' }));

    try {
      const { scheduleAutomations } = await import('@/lib/automation/schedule');
      scheduleAutomations({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        event: 'ticket.created',
        data: { ...row, id: row.id },
      }).catch(err => logError({ error: err, context: 'tickets POST ticket.created automation failed', tenantId: ctx.tenantId, userId: ctx.userId, requestMethod: 'POST' }));
    } catch (e) {
      await logError({ error: e, context: 'tickets POST automation import failed', tenantId: ctx.tenantId, userId: ctx.userId, requestMethod: 'POST' });
    }

    // #5061: this named .returning() selection still carried the tenant key.
    const { tenantId: _tenantId, ...safeRow } = row as typeof row & { tenantId?: string };
    return NextResponse.json({ data: safeRow }, { status: 201 });
 
 
  } catch (err) {
    await logError({ error: err, context: 'tenant tickets POST', requestMethod: 'POST' });
    // #2285: the insert used to fail on a NOT NULL column and this returned 500.
    // The client message is now this route's fixed text in EVERY environment —
    // `apiError()` scrubs the SQL statement, bound values and even the
    // SQLSTATE/constraint a drizzle query failure carries, in and out of dev.
    return apiError(err, 'Failed to create ticket', 500);
  }
});
