/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Send an offer (transitions a quote into a buyer-facing offer)
 *
 *   POST /api/tenant/offers/[quoteId]/send
 *   body: { to_email?, expires_at?, message? }
 *
 * - Issues a public_token if missing (so resend keeps the same URL).
 * - status: draft → sent (or sent → sent for resend).
 * - Writes activities row of `eventType='offer_sent'` so it lands on the
 *   contact timeline.
 * - Sends an email if `RESEND_API_KEY` / `SMTP_HOST` is configured (otherwise
 *   logs to console — same fallback the rest of the email pipe uses).
 *
 * Returns { public_url, public_token, status } so the seller UI can render
 * the link immediately.
 */
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { quotes, contacts, activities } from '@/drizzle/schema';
import { eq, and, isNull, sql } from 'drizzle-orm';
import { transitionStatus } from '@/lib/state/transition';
import { allowedFromStatus as transitionFrom } from '@/lib/state/transitions';
import { apiError } from '@/lib/api-error';
import { apiFail } from '@/lib/api/api-envelope';
import { logAudit } from '@/lib/audit';
import { sendEmail } from '@/lib/email/service';
import { renderEmailLayout } from '@/lib/email/layout';
import { sanitizeHTMLServer } from '@/lib/sanitize';
import {
  generatePublicToken,
  publicOfferUrl,
  patchOfferMetadata,
  readOfferMetadata,
  canTransition,
} from '@/lib/offers';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { offerSendBodySchema } from '@/lib/api/schemas/rest-3';
import { withApiRoute } from '@/lib/api/with-api-route';
import { logError } from '@/lib/errors-server';

export const POST = withApiRoute(async (req: NextRequest, { params }: { params: Promise<{ quoteId: string }> }) => {
  try {
    const rateLimited = await rateLimitMutating(req, 'offers', 'post');
    if (rateLimited) return rateLimited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'quotes.manage');
    if (deny) return deny;

    const { quoteId } = await params;
    if (!quoteId) return NextResponse.json(apiFail('BAD_REQUEST', 'quoteId required'), { status: 400 });

    const quote = await db.query.quotes.findFirst({
      where: and(eq(quotes.id, quoteId), eq(quotes.tenantId, ctx.tenantId), isNull(quotes.deletedAt)),
    });
    if (!quote) return NextResponse.json(apiFail('NOT_FOUND', 'Offer not found'), { status: 404 });

    if (!canTransition(quote.status ?? 'draft', 'sent')) {
      return NextResponse.json(apiFail('CONFLICT', `Cannot send offer in '${quote.status}' state`), { status: 409 });
    }

    let raw: unknown;
    try { raw = await readJsonBody(req); } catch { return NextResponse.json(apiFail('BAD_REQUEST', 'Invalid JSON'), { status: 400 }); }
    const parsedBody = validateBody(offerSendBodySchema, raw);
    if (parsedBody instanceof NextResponse) return parsedBody;
    const body = parsedBody.data;
    const meta = readOfferMetadata(quote);
    const publicToken = meta.public_token || generatePublicToken();

    // Resolve buyer email — explicit body wins, then contact lookup
    let toEmail = body.to_email?.trim() || null;
    let contactName = 'there';
    if (quote.contactId) {
      const contact = await db.query.contacts.findFirst({
        // #3228 — same shape as the invoice mailer: the quote is tombstone-guarded, the recipient
        // was not, so a contact the tenant deleted was still mailed the offer and its public link.
        where: and(eq(contacts.id, quote.contactId), isNull(contacts.deletedAt)),
        columns: { firstName: true, lastName: true, email: true },
      });
      if (!toEmail && contact?.email) toEmail = contact.email;
      if (contact?.firstName) contactName = contact.firstName;
    }
    if (!toEmail) {
      return NextResponse.json(apiFail('BAD_REQUEST', 'Buyer email required (provide to_email or attach a contact)'), { status: 400 });
    }

    // Validate expires_at if provided
    let expiresAt: Date | undefined;
    if (body.expires_at) {
      const parsed = new Date(body.expires_at);
      if (isNaN(parsed.getTime())) {
        return NextResponse.json(apiFail('BAD_REQUEST', 'expires_at must be a valid ISO date'), { status: 400 });
      }
      if (parsed.getTime() < Date.now()) {
        return NextResponse.json(apiFail('BAD_REQUEST', 'expires_at cannot be in the past'), { status: 400 });
      }
      expiresAt = parsed;
    }

    // Persist the lifecycle change: status + metadata (public_token/sent_to_email)
    // + timeline activity all in one db.transaction so the offer is never marked
    // 'sent' without its public_token metadata (H7). patchOfferMetadata now takes
    // the tx; the activity write participates so a failed timeline row rolls the
    // send back rather than leaving a half-sent offer.
    //
    // #3159 — the write is guarded by the transition it is claiming, because the
    // `canTransition` check above is against a row that can change before this
    // UPDATE does. A cancel landing in between used to be overwritten: the send
    // came back 200 with a link to a cancelled offer.
    //
    // The token is decided AFTER the row is locked, for the same reason. Two
    // concurrent sends of a fresh draft each minted their own `public_token`, and
    // the jsonb merge made the second clobber the first — the link in the email
    // the buyer received first then 404s. Holding the row means the other send has
    // either committed its token or is waiting for us, so re-reading the committed
    // metadata keeps one URL per offer.
    let committedToken = publicToken;
    const sendId = generatePublicToken();
    const sent = await db.transaction(async (tx) => {
      // #3407 PR-4A: the status claim belongs to the shared helper and the
      // quotes registry; the tenant scope and from-state it adds are the same
      // rule this route had inlined.
      const won = await transitionStatus(tx, {
        table: quotes,
        id: quoteId,
        tenantId: ctx.tenantId,
        from: transitionFrom('quotes', 'sent'),
        to: 'sent',
        patch: {
          sentAt: new Date(),
          ...(expiresAt ? { expiresAt } : {}),
          updatedAt: new Date(),
        },
      });
      if (!won.ok) return false;

      const fresh = await tx.query.quotes.findFirst({
        where: and(eq(quotes.id, quoteId), eq(quotes.tenantId, ctx.tenantId)),
        columns: { metadata: true },
      });
      committedToken = readOfferMetadata(fresh ?? quote).public_token || publicToken;

      await patchOfferMetadata(quoteId, ctx.tenantId, {
        public_token: committedToken,
        sent_to_email: toEmail,
      }, tx);

      // Activity row so the timeline reflects it
      if (quote.contactId) {
        await tx.insert(activities).values({
          tenantId: ctx.tenantId,
          userId: ctx.userId,
          entityType: 'quote',
          entityId: quoteId,
          contactId: quote.contactId,
          dealId: quote.dealId ?? null,
          eventType: 'offer_sent',
          description: `Offer "${quote.title}" sent to ${toEmail}`,
          metadata: {
            offer_id: quoteId,
            quote_number: quote.quoteNumber,
            total_amount: quote.totalAmount,
            to_email: toEmail,
            send_id: sendId,
          },
        });
      }
      return true;
    });

    // The guard lost: nothing was written, no email went out, no audit row.
    if (!sent) {
      return NextResponse.json(apiFail('CONFLICT', 'Cannot send offer in its current state'), { status: 409 });
    }

    // Outbound email — non-fatal if it fails
    const link = publicOfferUrl(committedToken);
    const safeContactName = sanitizeHTMLServer(contactName || '');
    const safeQuoteTitle = sanitizeHTMLServer(quote.title || '');
    let emailResult: { success: boolean; provider?: string; error?: string } | null = null;
    try {
      emailResult = await sendEmail({
        to: toEmail, tenantId: ctx.tenantId,
        subject: `Your offer: ${quote.title}`,
        html: renderEmailLayout({
          title: `Your offer: ${quote.title}`,
          bodyHtml: `
          <p>Hi ${safeContactName},</p>
          <p>Your offer for <strong>${safeQuoteTitle}</strong> is ready to review.</p>
          ${body.message ? `<p>${sanitizeHTMLServer(body.message)}</p>` : ''}
          <p><a href="${link}" style="display:inline-block;padding:10px 18px;background:#7c3aed;color:#fff;border-radius:8px;text-decoration:none;font-weight:600">View offer</a></p>
          <p style="color:#6b7280;font-size:13px;margin-top:24px">If the button doesn't work, paste this link into your browser:<br/>${link}</p>
        `,
        }),
        text: `Your offer "${quote.title}" is ready to review: ${link}`,
      });
    } catch (err) {
      void logError({ error: err, context: 'offers/send email', tenantId: ctx.tenantId, level: 'warning' });
      emailResult = { success: false, error: 'Email send failed' }; // #4504: raw err.message goes to logError above only, never to the client
    }

    if (!emailResult.success) {
      await db.transaction(async (tx) => {
        await tx.update(quotes)
          .set({ status: quote.status, sentAt: quote.sentAt ?? null, updatedAt: new Date() })
          .where(and(
            eq(quotes.id, quoteId),
            eq(quotes.tenantId, ctx.tenantId),
            eq(quotes.status, 'sent'),
          ));
        await tx.delete(activities).where(and(
          eq(activities.tenantId, ctx.tenantId),
          eq(activities.entityType, 'quote'),
          eq(activities.entityId, quoteId),
          eq(activities.eventType, 'offer_sent'),
          sql`${activities.metadata}->>'send_id' = ${sendId}`,
        ));
      });
      void logError({ error: new Error(`Offer email rejected: ${emailResult.error ?? 'provider failure'}`), context: 'offers/send delivery', tenantId: ctx.tenantId });
      return NextResponse.json(
        apiFail('OFFER_EMAIL_FAILED', 'The offer email was rejected; the quote was NOT marked as sent. Retry the send.', { public_url: link, email: { ...emailResult, error: 'Email delivery failed' } }), // #4504: provider error text stays in the logError above, not the response
        { status: 502 },
      );
    }

    await logAudit({
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      action: 'offer_sent',
      entityType: 'quote',
      entityId: quoteId,
      newData: { to_email: toEmail, public_token: committedToken, email_result: emailResult },
    });

    return NextResponse.json({
      ok: true,
      status: 'sent',
      public_token: committedToken,
      public_url: link,
      to_email: toEmail,
      email: emailResult,
    });
  } catch (err) {
    await logError({ error: err, context: 'offers/send POST', requestMethod: 'POST' });
    return apiError(err);
  }
});
