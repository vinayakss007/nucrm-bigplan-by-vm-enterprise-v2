/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { logError } from '@/lib/errors-server';
import {
  isRazorpayConfigured,
  verifyWebhookSignature,
  RazorpaySignatureError,
  normalizeRazorpayPlan,
} from '@/lib/razorpay';
import { tenants } from '@/drizzle/schema';
import { sql } from 'drizzle-orm';
import { apiError } from '@/lib/api-error';
import { acquireLock, releaseLock } from '@/lib/cache/index';
import { claimWebhookEvent, completeWebhookEvent, releaseWebhookEvent } from '@/lib/webhooks/idempotency';
import { createBillingWebhookReporter, withBillingWebhookContext } from '@/lib/db/billing-webhook-context';
import { applyOneTimePurchase, resolveOneTimePurchase } from '@/lib/billing/razorpay-one-time';
import { logger } from '@/lib/logger';
import { apiFail } from '@/lib/api/api-envelope';

/** Idempotency window: how long a processed event id blocks re-processing. */
const IDEMPOTENCY_TTL = 24 * 60 * 60; // 24h

// Structural views of the Razorpay webhook payload — only the fields this
// handler reads. JSON.parse output is validated by usage (guards on every
// dereference), not by a runtime schema.
interface RazorpayNotes {
  tenant_id?: string | null;
  plan_id?: string | null;
}
interface RazorpayEntityLike {
  id?: string;
  notes?: RazorpayNotes | null;
  // payment entity only
  order_id?: string | null;
  amount?: number | null;
  currency?: string | null;
}
interface RazorpayPayloadLike {
  payment?: { entity?: RazorpayEntityLike | null } | null;
  subscription?: { entity?: RazorpayEntityLike | null } | null;
}
interface RazorpayEventLike {
  event?: string;
  payload?: RazorpayPayloadLike | null;
}

/**
 * Razorpay Webhook Handler
 *
 * Processes Razorpay events for subscription lifecycle management.
 * Endpoint: POST /api/webhooks/razorpay
 *
 * Events handled:
 * - payment.captured      -> Activate the plan for the one period the order paid for
 *                            (lib/billing/razorpay-one-time.ts; read from the order)
 * - subscription.activated -> Update tenant plan
 * - subscription.cancelled -> Downgrade to free
 * - payment.failed         -> Flag tenant as past_due (not for a one-time order payment)
 */
export async function POST(request: NextRequest) {
  if (!isRazorpayConfigured()) {
    return NextResponse.json(apiFail('RAZORPAY_NOT_CONFIGURED', 'Razorpay not configured'), { status: 503 });
  }

  const signature = request.headers.get('x-razorpay-signature');
  if (!signature) {
    return NextResponse.json(apiFail('MISSING_X_RAZORPAY_SIGNATURE_HEADER', 'Missing x-razorpay-signature header'), { status: 400 });
  }

  let body: string;
  let event: RazorpayEventLike;

  try {
    body = await request.text();
    await verifyWebhookSignature(body, signature);
    event = JSON.parse(body);
  } catch (err) {
    void logError({ error: err, context: 'webhooks/razorpay signature verification', level: 'warning' });
    if (err instanceof RazorpaySignatureError) {
      return NextResponse.json(apiFail('INVALID_SIGNATURE', 'Invalid signature'), { status: 400 });
    }
    return apiError(err, 'Bad request', 400);
  }

  const eventType: string = event.event ?? '';
  const payload = event.payload;

  // L-F: idempotency. Razorpay delivers at-least-once, so a redelivered or
  // replayed event must not re-apply its side effect. Dedup on the delivery's
  // event id (falling back to the payment/subscription entity id), mirroring
  // the Stripe handler. Also enforces a replay window: an event older than the
  // idempotency TTL is refused.
  const razorpayEventId =
    request.headers.get('x-razorpay-event-id') ||
    payload?.payment?.entity?.id ||
    payload?.subscription?.entity?.id ||
    null;

  const lockKey = razorpayEventId ? `razorpay:evt:${razorpayEventId}` : null;
  let lockValue = '';
  if (lockKey) {
    const lock = await acquireLock(lockKey, IDEMPOTENCY_TTL);
    if (!lock.acquired) {
      logger.info(`[Razorpay Webhook] Duplicate event ${razorpayEventId} — skipping`);
      return NextResponse.json({ received: true, duplicate: true });
    }
    lockValue = lock.value;
  }

  // #1908: DB claim is the source of truth when Redis is down (see Stripe
  // handler). Skipped only when there is no event id to dedup on.
  let claimedDb = false;
  if (razorpayEventId) {
    claimedDb = await claimWebhookEvent({ provider: 'razorpay', eventId: razorpayEventId, eventType });
    if (!claimedDb) {
      logger.info(`[Razorpay Webhook] Duplicate event ${razorpayEventId} (ledger) — skipping`);
      return NextResponse.json({ received: true, duplicate: true });
    }
  }

  logger.info(`[Razorpay Webhook] Processing event: ${eventType}`);

  try {
    switch (eventType) {
      case 'payment.captured': {
        await handlePaymentCaptured(payload);
        break;
      }

      case 'subscription.activated': {
        await handleSubscriptionActivated(payload);
        break;
      }

      case 'subscription.cancelled': {
        await handleSubscriptionCancelled(payload);
        break;
      }

      case 'payment.failed': {
        await handlePaymentFailed(payload);
        break;
      }

      default:
        logger.info(`[Razorpay Webhook] Unhandled event: ${eventType}`);
    }

    if (claimedDb && razorpayEventId) await completeWebhookEvent('razorpay', razorpayEventId);
    return NextResponse.json({ received: true });
  } catch (err) {
    void logError({ error: err, context: 'webhooks/razorpay event processing', metadata: { eventType } });
    // Release both the Redis lock and the DB claim so Razorpay's retry of
    // THIS failed event is processed instead of being dropped as a duplicate,
    // then return 500 so Razorpay retries. Previously this returned 200
    // ("we logged the error"), which told Razorpay never to retry — a
    // transient failure (e.g. DB blip) in handlePaymentCaptured/
    // handleSubscriptionActivated permanently lost the event, leaving the
    // tenant un-activated/not-downgraded. Mirrors the Stripe handler's
    // retry-safe behavior.
    if (claimedDb && razorpayEventId) await releaseWebhookEvent('razorpay', razorpayEventId);
    if (lockKey) await releaseLock(lockKey, lockValue);
    return NextResponse.json(apiFail('PROCESSING_FAILED', 'Processing failed'), { status: 500 });
  }
}

// -- Event Handlers -----------------------------------------------------------

/**
 * #3403: `tenants` is FORCE-RLS (0088:70) and its only UPDATE arm opens on a non-empty
 * `app.current_user` (0054:151). All four handlers below used to `db.update(tenants)` on the bare
 * pool, where both reset-list GUCs are '', so each one matched zero rows, logged nothing, and
 * answered the 200 that stops Razorpay retrying — a `payment.captured` that activated nobody. The
 * reporter travels through the workspace this event names and reports a write that moved nothing
 * instead of assuming it; `lib/db/billing-webhook-context.ts` holds the reason for that context.
 */
const billing = createBillingWebhookReporter({ provider: '[Razorpay]', source: 'webhooks/razorpay' });

async function handlePaymentCaptured(payload: RazorpayPayloadLike | null | undefined) {
  const payment = payload?.payment?.entity;
  if (!payment) return;

  // finder3 #8: tenant, plan and interval come from the ORDER (fetched by id), never from the
  // payment's notes, and a payment buys one period. Fetched outside the transaction: a
  // network call does not belong inside a transaction holding SET LOCAL. A fetch failure
  // throws, so Razorpay retries.
  const resolution = await resolveOneTimePurchase(payment);
  if (!resolution.ok) {
    void logError({
      error: new Error(`[Razorpay] payment.captured ${payment.id ?? 'unknown'} not applied: ${resolution.reason}`),
      context: 'webhooks/razorpay unapplied payment',
      level: 'error',
      metadata: { paymentId: payment.id, orderId: resolution.orderId, reason: resolution.reason },
    });
    return;
  }

  const { purchase } = resolution;
  const result = await withBillingWebhookContext(purchase.tenantId, (tx) => applyOneTimePurchase(tx, purchase));
  if (result.outcome === 'unknown_tenant') {
    billing.report(purchase.tenantId, 'payment.captured', 'unknown_tenant');
    return;
  }
  if (result.outcome === 'duplicate') {
    logger.info(`[Razorpay] payment ${purchase.paymentId} already applied to tenant ${purchase.tenantId}`);
    return;
  }
  billing.report(purchase.tenantId, 'payment.captured', result.patch);
  logger.info(`[Razorpay] Tenant ${purchase.tenantId} on plan ${purchase.planId} until ${result.paidUntil.toISOString()} (order ${purchase.orderId})`);
}

async function handleSubscriptionActivated(payload: RazorpayPayloadLike | null | undefined) {
  const subscription = payload?.subscription?.entity;
  if (!subscription) return;

  const tenantId = billing.eventTenant(subscription.notes?.tenant_id, 'subscription.activated');
  if (!tenantId) return;

  // #1210: normalize Razorpay plan name to the canonical app plan id.
  const planId = normalizeRazorpayPlan(subscription.notes?.plan_id);

  await billing.patchTenant(tenantId, {
    planId,
    status: 'active',
    billingType: 'razorpay',
    subscriptionId: subscription.id ?? null,
    updatedAt: new Date(),
  }, 'subscription.activated');

  logger.info(`[Razorpay] Tenant ${tenantId} subscription activated: plan=${planId}`);
}

async function handleSubscriptionCancelled(payload: RazorpayPayloadLike | null | undefined) {
  const subscription = payload?.subscription?.entity;
  if (!subscription) return;

  const tenantId = billing.eventTenant(subscription.notes?.tenant_id, 'subscription.cancelled');
  if (!tenantId) return;

  // Downgrade to free plan and mark the subscription cancelled.
  // NOTE: tenants has no dedicated cancelled_at column, so the timestamp is
  // recorded under metadata.cancelled_at (tenants.status becomes 'cancelled').
  await billing.patchTenant(tenantId, {
    planId: 'free',
    status: 'cancelled',
    subscriptionId: null,
    billingType: 'trial',
    updatedAt: new Date(),
    metadata: sql`COALESCE(${tenants.metadata}, '{}'::jsonb) || ${JSON.stringify({ cancelled_at: new Date().toISOString() })}::jsonb`,
  }, 'subscription.cancelled');

  logger.info(`[Razorpay] Tenant ${tenantId} subscription cancelled - downgraded to free`);
}

async function handlePaymentFailed(payload: RazorpayPayloadLike | null | undefined) {
  const payment = payload?.payment?.entity;
  if (!payment) return;

  // finder3 #8: a failed attempt at a one-time order payment (a declined card at checkout)
  // leaves whatever period the tenant already paid for in place.
  if (payment.order_id) {
    logger.info(`[Razorpay] Payment ${payment.id ?? 'unknown'} for order ${payment.order_id} failed; tenant status unchanged`);
    return;
  }

  const tenantId = billing.eventTenant(payment.notes?.tenant_id, 'payment.failed');
  if (!tenantId) return;

  await billing.patchTenant(tenantId, {
    status: 'past_due',
    updatedAt: new Date(),
  }, 'payment.failed');

  logger.info(`[Razorpay] Payment failed for tenant ${tenantId} - marked as past_due`);
}
