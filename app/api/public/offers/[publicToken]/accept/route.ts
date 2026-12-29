/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Buyer accepts an offer
 *
 *   POST /api/public/offers/[publicToken]/accept
 *   body: { email?: string, signature?: string }
 *
 * No auth — the token IS the credential. Rate-limited.
 *
 * On accept:
 *   - status → 'accepted'
 *   - acceptedAt set
 *   - metadata.offer.accepted_by_email + accepted_at recorded
 *   - activities row of `eventType='offer_accepted'`
 *   - audit log entry
 */
import { NextRequest, NextResponse } from 'next/server';
import { quotes, activities, deals } from '@/drizzle/schema';
import { and, eq, isNull } from 'drizzle-orm';
import { createNotification } from '@/lib/notifications';
import { emitQuoteAccepted } from '@/lib/quotes/accepted-events';
import { transitionStatus } from '@/lib/state/transition';
import { allowedFromStatus as transitionFrom } from '@/lib/state/transitions';
import { apiError } from '@/lib/api-error';
import { checkRateLimit } from '@/lib/rate-limit';
import { logAudit } from '@/lib/audit';
import { withTenantContext, NO_USER_SENTINEL } from '@/lib/db/rls';
import {
  findOfferByToken,
  patchOfferMetadata,
  canTransition,
} from '@/lib/offers';
import { z } from 'zod';
import { validateBody, readJsonBody } from '@/lib/api/validate';

const offerAcceptSchema = z.object({
  email: z.string().email().max(200).optional().nullable(),
  signature: z.string().max(200).optional().nullable(),
});

/**
 * What the one transaction decided, mapped to a response outside the RLS context
 * (#2446's K2 rule). Before #2468 these branches returned `NextResponse` from
 * inside a bare `db.transaction()`, so a pool connection could be handed to the
 * next request mid-accept; now they are data.
 */
type AcceptOutcome =
  | { kind: 'expired' }
  // #3159 — the guard lost: the row moved to a state this transition does not
  // admit between the read above and the write below. Reported as data, not by
  // throwing, so the pool gets a clean connection either way (#2446's K2 rule).
  | { kind: 'conflict' }
  | { kind: 'accepted'; acceptedAt: Date; dealOwnerId: string | null };

export async function POST(req: NextRequest, { params }: { params: Promise<{ publicToken: string }> }) {
  try {
    const limited = await checkRateLimit(req, { action: 'public_offer_accept', max: 5, windowMinutes: 60 });
    if (limited) return limited;

    const { publicToken } = await params;
    const offer = await findOfferByToken(publicToken);
    if (!offer) return NextResponse.json({ error: 'Offer not found' }, { status: 404 });

    if (!canTransition(offer.status ?? '', 'accepted')) {
      return NextResponse.json({ error: 'Offer cannot be accepted in its current state' }, { status: 409 });
    }

    let raw;
    try { raw = await readJsonBody(req); } catch { return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 }); }
    const parsed = validateBody(offerAcceptSchema, raw);
    if (parsed instanceof NextResponse) return parsed;
    const email = parsed.data.email?.trim() ?? null;
    const signature = parsed.data.signature?.trim() ?? null;

    // #2468: `quotes` and `activities` are both tenant-policyed and this handler
    // named no workspace for either — the expire write ran on the bare pool and
    // the accept wrote through a transaction with no GUCs. The whole lifecycle
    // write is now one transaction scoped to the tenant the credential resolved.
    // #2446's sibling (`app/api/public/quotes/[id]/accept`) is the shape copied.
    const outcome = await withTenantContext(offer.tenantId, NO_USER_SENTINEL, async (tx): Promise<AcceptOutcome> => {
      // #3159 — both writes below carried only `WHERE id = ...`. The check at the
      // top of this handler is against a row that can change while the buyer's
      // POST is in flight, so a seller's cancel landing after this read but
      // before the UPDATE used to be overwritten: a cancelled offer came back to
      // life as 'accepted', with a confirmation the seller never made. Postgres
      // re-evaluates the WHERE against the locked row version, so claiming the
      // transition's from-set in the write makes the loser return here instead
      // of winning. The auto-expire arm was the same problem in reverse — an
      // accept that committed first was being flattened to 'expired'.
      if (offer.expiresAt && new Date(offer.expiresAt).getTime() < Date.now()) {
        // #3407 PR-4A: the status claim belongs to the shared helper and the
        // registry, with the tenant scope and tombstone gate it adds.
        const expired = await transitionStatus(tx, {
          table: quotes,
          id: offer.id,
          tenantId: offer.tenantId,
          from: transitionFrom('quotes', 'expired'),
          to: 'expired',
          patch: { updatedAt: new Date() },
        });
        if (!expired.ok) return { kind: 'conflict' };
        return { kind: 'expired' };
      }

      const now = new Date();
      const accepted = await transitionStatus(tx, {
        table: quotes,
        id: offer.id,
        tenantId: offer.tenantId,
        from: transitionFrom('quotes', 'accepted'),
        to: 'accepted',
        patch: { acceptedAt: now, updatedAt: now },
      });
      if (!accepted.ok) return { kind: 'conflict' };

      // One jsonb merge through patchOfferMetadata instead of the second inline
      // jsonb_set this route used to run: same merge semantics as decline, and it
      // scopes the write to (id, tenantId) rather than to the id alone.
      await patchOfferMetadata(offer.id, offer.tenantId, {
        accepted_by_email: email ?? undefined,
        accepted_at: now.toISOString(),
      }, tx);

      if (offer.contactId) {
        await tx.insert(activities).values({
          tenantId: offer.tenantId,
          userId: null,
          entityType: 'quote',
          entityId: offer.id,
          contactId: offer.contactId,
          dealId: offer.dealId ?? null,
          eventType: 'offer_accepted',
          description: `Buyer accepted offer "${offer.title}"`,
          metadata: { offer_id: offer.id, total_amount: offer.totalAmount, accepted_by_email: email, signature },
        });
      }

      // Read the deal owner in the same tenant-scoped transaction so the hand-off
      // notification below reaches the person who has to act on the yes.
      let dealOwnerId: string | null = null;
      if (offer.dealId) {
        const [deal] = await tx.select({ assignedTo: deals.assignedTo }).from(deals)
          .where(and(eq(deals.id, offer.dealId), eq(deals.tenantId, offer.tenantId), isNull(deals.deletedAt)))
          .limit(1);
        dealOwnerId = deal?.assignedTo ?? null;
      }

      return { kind: 'accepted', acceptedAt: now, dealOwnerId };
    });

    if (outcome.kind === 'expired') return NextResponse.json({ error: 'Offer has expired' }, { status: 410 });
    // The offer moved under this request — nothing above was written, so no
    // metadata, no activity row, no audit entry, and no accept happened.
    if (outcome.kind === 'conflict') {
      return NextResponse.json({ error: 'Offer cannot be accepted in its current state' }, { status: 409 });
    }

    await logAudit({
      tenantId: offer.tenantId,
      action: 'offer_accepted',
      entityType: 'quote',
      entityId: offer.id,
      newData: { accepted_by_email: email },
    });

    // Workflow hand-off (runtime audit G2): the accept used to write one activity
    // and stop, so nobody learned the customer said yes. Tell the quote's creator
    // and the deal owner, pointing at the quote where invoice/order/deal-won are
    // one click away. Best-effort, after the commit: a notification failure must
    // never turn a recorded acceptance into an error for the buyer.
    const recipients = new Set([offer.createdBy, outcome.dealOwnerId].filter((id): id is string => Boolean(id)));
    // One at a time: parallel nested transactions on one connection share savepoint
    // names and abort each other (see lib/rbac/approval-notify.ts).
    for (const userId of recipients) {
      await createNotification({
        userId,
        tenantId: offer.tenantId,
        type: 'info',
        title: `Offer accepted: ${offer.title ?? 'quote'}`.slice(0, 200),
        body: `${email ?? 'The buyer'} accepted. Next: create the invoice or order and mark the deal won.`,
        link: `/tenant/quotes/${offer.id}`,
      }).catch(() => false);
    }

    await emitQuoteAccepted({
      tenantId: offer.tenantId, quoteId: offer.id, title: offer.title ?? null, totalAmount: offer.totalAmount ?? null,
      contactId: offer.contactId ?? null, dealId: offer.dealId ?? null, userId: null, source: 'offer_link',
    });

    return NextResponse.json({ ok: true, status: 'accepted', accepted_at: outcome.acceptedAt.toISOString() });
  } catch (err) {
    return apiError(err);
  }
}
