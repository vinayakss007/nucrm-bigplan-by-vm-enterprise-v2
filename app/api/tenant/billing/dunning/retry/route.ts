/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { subscriptions, dunningAttempts, dunningSettings, billingEvents } from '@/drizzle/schema';
import { eq, and, sql, ne } from 'drizzle-orm';
import { z } from 'zod';
import { uuidIdSchemaWith } from '@/lib/validation/uuid';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { isStripeConfigured, stripeFetch } from '@/lib/stripe';
import { currencyFromProvider } from '@/lib/billing-currency';
import { withApiRoute } from '@/lib/api/with-api-route';
import { stripTenantIdMany } from '@/lib/api/strip-tenant-id';

const retrySchema = z.object({
  subscriptionId: uuidIdSchemaWith('Invalid subscription ID'),
});

/** Thrown inside the retry transaction when the dunning retry cap is hit. */
class DunningCapReached extends Error {
  constructor(public readonly maxRetries: number) {
    super(`Maximum retry attempts (${maxRetries}) reached`);
    this.name = 'DunningCapReached';
  }
}

/**
 * POST /api/tenant/billing/dunning/retry
 * Manually retry a failed payment for a subscription.
 * 
 * Body: { subscriptionId: string }
 */
export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const rateLimited = await rateLimitMutating(request, 'billing', 'post');
    if (rateLimited) return rateLimited;
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    const permErr = requirePerm(ctx, 'billing.manage');
    if (permErr) return permErr;

    if (!isStripeConfigured()) {
      return NextResponse.json({ error: 'Payment processing is not configured.' }, { status: 503 });
    }

    const raw = await readJsonBody(request);
    const parsed = validateBody(retrySchema, raw);
    if (parsed instanceof NextResponse) return parsed;
    const { subscriptionId } = parsed.data;

    // Get subscription
    const subscription = await db.query.subscriptions.findFirst({
      where: eq(subscriptions.id, subscriptionId),
    });

    if (!subscription) {
      return NextResponse.json({ error: 'Subscription not found' }, { status: 404 });
    }

    if (subscription.tenantId !== ctx.tenantId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
    }

    if (!subscription.stripeSubscriptionId) {
      return NextResponse.json({ error: 'No Stripe subscription found' }, { status: 400 });
    }

    // #1909: record the event with the subscription's REAL currency and amount
    // instead of hardcoded usd/'0' — the latter corrupts revenue reporting and
    // reconciliation for every non-USD tenant. #2551: a failed lookup leaves
    // currency NULL (unknown) instead of guessing usd again.
    let billingAmount = '0';
    let billingCurrency: string | null = null;
    try {
      const { getSubscription } = await import('@/lib/stripe');
      const stripeSub = await getSubscription(subscription.stripeSubscriptionId);
      billingCurrency = currencyFromProvider(stripeSub);
      const cents = (stripeSub.items?.data ?? []).reduce((sum, item) => {
        const unit = (item.price as { unit_amount?: unknown } | undefined)?.unit_amount;
        return sum + (typeof unit === 'number' ? unit : 0);
      }, 0);
      if (cents > 0) {
        billingAmount = (cents / 100).toFixed(2);
      }
    } catch {
      // keep fallback values; dunning must not fail because Stripe is slow
    }

    // Get dunning settings
    const settings = await db.query.dunningSettings.findFirst({
      where: eq(dunningSettings.tenantId, ctx.tenantId),
    });

    const maxRetries = settings?.maxRetries || 3;

    // #1464: The retry cap and the next attemptNumber must be derived from ALL
    // attempts in the current dunning cycle, not just those still 'pending'.
    // The old code counted only status='pending'; once earlier attempts
    // transitioned to 'failed', they stopped counting, so the cap was never
    // enforced and attemptNumber reset to 1/2/3... producing collisions.
    // A 'succeeded' attempt closes the cycle, so it (and everything before it)
    // is excluded from the cap while still being counted for attemptNumber.
    // Do the count + number allocation inside a transaction that locks the
    // subscription row so two concurrent retries cannot allocate the same slot.
    const [attempt, allocatedNumber] = await db.transaction(async (tx) => {
      // Serialize retries for this subscription.
      await tx.execute(sql`SELECT id FROM subscriptions WHERE id = ${subscriptionId} FOR UPDATE`);

      // Count active (non-succeeded) attempts toward the retry cap.
      const [capRow] = await tx.select({ c: sql<number>`count(*)::int` })
        .from(dunningAttempts)
        .where(and(
          eq(dunningAttempts.tenantId, ctx.tenantId),
          eq(dunningAttempts.subscriptionId, subscriptionId),
          ne(dunningAttempts.status, 'succeeded'),
        ));
      const activeAttempts = capRow?.c ?? 0;

      if (activeAttempts >= maxRetries) {
        throw new DunningCapReached(maxRetries);
      }

      // Next attemptNumber = MAX(existing) + 1 across ALL attempts (monotonic,
      // never collides even after attempts change status).
      const [maxRow] = await tx.select({
        maxNum: sql<number>`COALESCE(MAX(${dunningAttempts.attemptNumber}), 0)::int`,
      })
        .from(dunningAttempts)
        .where(and(
          eq(dunningAttempts.tenantId, ctx.tenantId),
          eq(dunningAttempts.subscriptionId, subscriptionId),
        ));
      const nextNumber = (maxRow?.maxNum ?? 0) + 1;

      const [a] = await tx.insert(dunningAttempts).values({
        tenantId: ctx.tenantId,
        subscriptionId: subscriptionId,
        attemptNumber: nextNumber,
        status: 'pending',
        scheduledAt: new Date(),
        paymentAmount: billingAmount, // #1909: real amount from Stripe subscription
        metadata: {
          created_by: ctx.userId,
          manual_retry: true,
        },
      }).returning();

      if (!a) {
        throw new Error('Failed to create dunning attempt');
      }
      const attemptNumber = nextNumber;

      // Record billing event (initiation provenance; the settlement event is
      // appended after the synchronous execution below).
      await tx.insert(billingEvents).values({
        tenantId: ctx.tenantId,
        eventType: 'dunning.retry_initiated',
        amount: billingAmount, // #1909: no more hardcoded usd/'0'
        currency: billingCurrency,
        metadata: {
          subscription_id: subscriptionId,
          attempt_id: a.id,
          attempt_number: attemptNumber,
          initiated_by: ctx.userId,
        },
      });

      // #2961: there is no worker that drains 'pending' attempts — nothing
      // selects them, ever. The attempt is committed as 'pending' by the
      // transaction, then executed below synchronously against Stripe, and the
      // row is settled to succeeded/failed in its own update. A queued retry
      // that nothing runs is indistinguishable from a silent billing failure.
      return [a, attemptNumber] as const;
    });

    // Execute the retry: pay the subscription's open invoice via Stripe.
    let execStatus: 'succeeded' | 'failed' = 'failed';
    let execError: string | null = null;
    let stripeInvoiceId: string | null = null;
    let stripePaymentIntentId: string | null = null;
    try {
      const listed = await stripeFetch<{
        data: { id: string; status?: string }[];
      }>(`/invoices?subscription=${subscription.stripeSubscriptionId}&status=open&limit=1`);
      const openInvoice = listed.data?.[0];
      if (!openInvoice) throw new Error('No open invoice for this subscription');
      stripeInvoiceId = openInvoice.id;
      const paid = await stripeFetch<{
        status?: string;
        payment_intent?: string | null;
      }>(`/invoices/${openInvoice.id}/pay`, { method: 'POST', params: {} });
      if (typeof paid.payment_intent === 'string') stripePaymentIntentId = paid.payment_intent;
      if (paid.status === 'paid') {
        execStatus = 'succeeded';
      } else {
        throw new Error(`Invoice returned status ${String(paid.status)}`);
      }
    } catch (err: unknown) {
      execError = err instanceof Error ? err.message : String(err);
    }

    await db.update(dunningAttempts).set({
      status: execStatus,
      executedAt: new Date(),
      errorMessage: execError,
      stripeInvoiceId,
      stripePaymentIntentId,
      updatedAt: new Date(),
    }).where(and(
      // #3407/#3405: the from-state and tenant belong in the write, not just
      // the read. RLS is the backstop, not the only thing standing between this
      // settlement and another tenant's attempt. Pin the 'pending' state we
      // created above so a concurrent settlement cannot be silently overwritten.
      eq(dunningAttempts.id, attempt.id),
      eq(dunningAttempts.tenantId, ctx.tenantId),
      eq(dunningAttempts.status, 'pending')
    ));

    await db.insert(billingEvents).values({
      tenantId: ctx.tenantId,
      eventType: execStatus === 'succeeded' ? 'dunning.retry_succeeded' : 'dunning.retry_failed',
      amount: billingAmount,
      currency: billingCurrency,
      metadata: {
        subscription_id: subscriptionId,
        attempt_id: attempt.id,
        attempt_number: allocatedNumber,
        stripe_invoice_id: stripeInvoiceId,
        error: execError,
      },
    });

    return NextResponse.json({
      data: {
        attemptId: attempt.id,
        attemptNumber: allocatedNumber,
        status: execStatus,
        scheduledAt: attempt.scheduledAt,
        error: execError,
        message: execStatus === 'succeeded'
          ? `Payment retry attempt ${allocatedNumber} succeeded`
          : `Payment retry attempt ${allocatedNumber} failed: ${execError ?? 'unknown error'}`,
      },
    });
  } catch (err: unknown) {
    if (err instanceof DunningCapReached) {
      return NextResponse.json({
        error: `Maximum retry attempts (${err.maxRetries}) reached. Contact support to override.`,
      }, { status: 400 });
    }
    return apiError(err);
  }
});

/**
 * GET /api/tenant/billing/dunning/retry
 * Get dunning attempts for a subscription.
 */
export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    const permErr = requirePerm(ctx, 'billing.view');
    if (permErr) return permErr;

    const { searchParams } = new URL(request.url);
    const subscriptionId = searchParams.get('subscriptionId');

    if (!subscriptionId) {
      return NextResponse.json({ error: 'subscriptionId is required' }, { status: 400 });
    }

    const attempts = await db.query.dunningAttempts.findMany({
      where: and(
        eq(dunningAttempts.tenantId, ctx.tenantId),
        eq(dunningAttempts.subscriptionId, subscriptionId),
      ),
      orderBy: (dunningAttempts, { desc }) => [desc(dunningAttempts.attemptNumber)],
    });

    return NextResponse.json({ data: stripTenantIdMany(attempts) });
  } catch (err: unknown) {
    return apiError(err);
  }
});
