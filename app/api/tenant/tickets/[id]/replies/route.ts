/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { NextRequest, NextResponse } from 'next/server';
import { logError } from '@/lib/errors-server';
import { apiError } from '@/lib/api-error';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { ticketReplies, supportTickets, contacts } from '@/drizzle/schema';
import { eq, and, isNull } from 'drizzle-orm';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { ticketReplyBodySchema } from '@/lib/api/schemas/rest-4';
import { withApiRoute } from '@/lib/api/with-api-route';
import { interpolateTemplate } from '@/lib/sms';
import { sendEmail } from '@/lib/email/service';
import { escapeHtml } from '@/lib/email/escape-html';
import { renderEmailLayout } from '@/lib/email/layout';

export const POST = withApiRoute(async (request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
    const rateLimited = await rateLimitMutating(request, 'tickets', 'post');
    if (rateLimited) return rateLimited;
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    const { id } = await params;

    const permErr = requirePerm(ctx, 'tickets.manage');
    if (permErr) return permErr;

    const parsed = validateBody(ticketReplyBodySchema, await readJsonBody(request));
    if (parsed instanceof NextResponse) return parsed;
    const body = parsed.data;

    // Load the ticket (+ its contact) for SLA tracking AND merge-field
    // interpolation. Reply bodies (including those inserted from a canned
    // response) may contain {{contact.first_name}}, {{ticket.subject}}, etc.;
    // resolve them server-side so the recipient never sees raw placeholders.
    const [ticket] = await db.select({
      firstResponseAt: supportTickets.firstResponseAt,
      subject: supportTickets.subject,
      status: supportTickets.status,
      priority: supportTickets.priority,
      contactFirstName: contacts.firstName,
      contactLastName: contacts.lastName,
      contactEmail: contacts.email,
    })
      .from(supportTickets)
      .leftJoin(contacts, eq(contacts.id, supportTickets.contactId))
      // #2525: scoped by tenant. Unscoped, this read leaked another tenant's
      // subject/status/priority and its contact's name and email into
      // `mergeVars`, which are then interpolated into the stored reply body.
      .where(and(
        eq(supportTickets.tenantId, ctx.tenantId),
        eq(supportTickets.id, id),
        isNull(supportTickets.deletedAt),
      ))
      .limit(1);

    if (!ticket) return NextResponse.json({ error: 'Ticket not found' }, { status: 404 });

    const contactName = [ticket.contactFirstName, ticket.contactLastName].filter(Boolean).join(' ').trim();
    const mergeVars: Record<string, string> = {
      'contact.first_name': ticket.contactFirstName ?? '',
      'contact.last_name': ticket.contactLastName ?? '',
      'contact.name': contactName,
      'contact.email': ticket.contactEmail ?? '',
      'ticket.subject': ticket.subject ?? '',
      'ticket.status': ticket.status ?? '',
      'ticket.priority': ticket.priority ?? '',
      'agent.name': ctx.user?.full_name ?? '',
      'agent.email': ctx.user?.email ?? '',
    };
    const renderedBody = interpolateTemplate(String(body.body), mergeVars);

    const isFirstResponse = ticket && !ticket.firstResponseAt && !body.is_internal;

    await db.transaction(async (tx) => {
      await tx.insert(ticketReplies).values({
        tenantId: ctx.tenantId,
        ticketId: id,
        userId: ctx.userId,
        body: renderedBody,
        isInternal: body.is_internal || false,
      });

      if (isFirstResponse) {
        // #2525: the write had the same missing scope as the read — a foreign
        // id could have another tenant's ticket marked as first-responded,
        // which is SLA/metric tampering, not just a leak.
        await tx.update(supportTickets)
          .set({ firstResponseAt: new Date() })
          .where(and(eq(supportTickets.tenantId, ctx.tenantId), eq(supportTickets.id, id)));
      }
    });

    // Deliver the reply to the customer AFTER the reply is safely stored.
    // sendEmail never throws: it resolves { success, error }, so a provider
    // rejection is reported instead of being mistaken for a delivery.
    let emailSent = false;
    let emailError: string | undefined;
    if (!body.is_internal) {
      if (!ticket.contactEmail) {
        emailError = 'the ticket has no linked contact email';
      } else {
        const result = await sendEmail({
          to: ticket.contactEmail, tenantId: ctx.tenantId,
          subject: `Re: ${ticket.subject ?? 'your support ticket'}`,
          html: renderEmailLayout({
            bodyHtml: escapeHtml(renderedBody).replace(/\n/g, '<br>'),
            title: `Re: ${ticket.subject ?? 'your support ticket'}`,
          }),
        });
        if (result.success) emailSent = true;
        else emailError = result.error ?? 'the email provider rejected the message';
      }
    }

    return NextResponse.json(
      { success: true, email_sent: emailSent, ...(emailError ? { email_error: emailError } : {}) },
      { status: 201 },
    );
 
 
  } catch (err) {
    void logError({ error: err, context: 'tenant/tickets/[id]/replies POST' });
    return apiError(err);
  }
});
