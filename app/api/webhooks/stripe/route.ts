/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { verifyWebhookSignature, isStripeConfigured, StripeError, type StripeWebhookEvent } from '@/lib/stripe';
import { db } from '@/drizzle/db';
import { tenants } from '@/drizzle/schema';
import { eq } from 'drizzle-orm';
import {
  applyTenantBillingPatch,
  billingWebhookTenant,
  createBillingWebhookReporter,
  withBillingWebhookContext,
} from '@/lib/db/billing-webhook-context';
import { syncSubscriptionRow, markSubscriptionCanceled } from '@/lib/stripe-subscription-sync';
import { apiError } from '@/lib/api-error';
import { sendAdminTelegram } from '@/lib/telegram-admin';
import { logger } from '@/lib/logger';
import { acquireLock, releaseLock } from '@/lib/cache/index';
import { claimWebhookEvent, completeWebhookEvent, releaseWebhookEvent } from '@/lib/webhooks/idempotency';
import { fireWebhooks } from '@/lib/webhooks';
import { logError } from '@/lib/errors-server';
import {
  resolveCheckoutPlan,
  planFromPriceId,
  priceIdFromSubscription,
  type CheckoutSessionLike,
} from '@/lib/stripe-plan-resolution';
import { apiFail } from '@/lib/api/api-envelope';
import { addonModuleFromMetadata, handleAddonInvoice, applyAddonSubscriptionEvent, recordAddonCheckout, type AddonInvoiceLike } from '@/lib/billing/addon-subscriptions';

const IDEMPOTENCY_TTL = 3600 * 24; // 24 hours

// Structural shapes for Stripe objects read out of the verified webhook JSON.
// Only the fields these handlers actually consume are declared (Issue #1341).
interface StripeMetadata { tenant_id?: string; type?: string; module_id?: string }

interface StripeSubscriptionLike {
  id?: string;
  status?: string;
  customer?: string | { id?: string } | null;
  metadata?: StripeMetadata;
  items?: { data?: Array<{ price?: { id?: string } } | null> } | null;
  cancel_at_period_end?: boolean;
  current_period_start?: number | null;
  current_period_end?: number | null;
}

interface StripeSessionLike {
  id?: string;
  customer?: string | null;
  subscription?: string | StripeSubscriptionLike | null;
  metadata?: StripeMetadata;
  amount_total?: number | null;
  line_items?: { data?: Array<{ price?: { id?: string } } | null> } | null;
}

interface StripeInvoiceLike extends AddonInvoiceLike {
  id?: string;
  customer?: string | null;
  amount_paid?: number | null;
  currency?: string | null;
}

/**
 * Stripe Webhook Handler
 *
 * Processes Stripe events for subscription lifecycle management.
 * Endpoint: POST /api/webhooks/stripe
 *
 * Events handled:
 * - checkout.session.completed → Activate subscription
 * - customer.subscription.updated → Sync plan changes
 * - customer.subscription.deleted → Downgrade to free
 * - invoice.payment_succeeded → Record payment
 * - invoice.payment_failed → Flag tenant as past_due (plan invoices only; add-on invoices leave the status)
 */
export async function POST(request: NextRequest) {
  if (!isStripeConfigured()) {
    return NextResponse.json(apiFail('STRIPE_NOT_CONFIGURED', 'Stripe not configured'), { status: 503 });
  }

  const signature = request.headers.get('stripe-signature');
  if (!signature) {
    return NextResponse.json(apiFail('MISSING_STRIPE_SIGNATURE_HEADER', 'Missing stripe-signature header'), { status: 400 });
  }

  // #1287: verifyWebhookSignature returns a typed StripeWebhookEvent, so the
  // envelope fields (id/type/data.object) are checked rather than bare `any`.
  let event: StripeWebhookEvent;

  try {
    const body = await request.text();
    event = await verifyWebhookSignature(body, signature);
  } catch (err) {
    void logError({ error: err, context: 'webhooks/stripe signature verification', level: 'warning' });
    if (err instanceof StripeError) {
      return apiError(err, "Bad request", 400);
    }
    return NextResponse.json(apiFail('INVALID_SIGNATURE', 'Invalid signature'), { status: 400 });
  }

  const eventType = event.type;
  const data = event.data?.object;
  const eventId = event.id;

  // ── Idempotency check ──────────────────────────────────────────────────────
  // Stripe guarantees at-least-once delivery; prevent duplicate processing.
  // The lock is held for its full TTL only when processing SUCCEEDS. If
  // processing throws we release it before returning 500 — otherwise the very
  // retry the 500 is meant to trigger would hit the still-held lock and be
  // discarded as a "duplicate", permanently losing e.g. a subscription
  // activation. (Redis is optional here; acquireLock fails open without it,
  // trading dedup for never dropping a real event — the safer default for
  // money-affecting webhooks.)
  const lockKey = `stripe:evt:${eventId}`;
  const { acquired, value: lockValue } = await acquireLock(lockKey, IDEMPOTENCY_TTL);
  if (!acquired) {
    logger.info(`[Stripe Webhook] Duplicate event ${eventId} — skipping`);
    return NextResponse.json({ received: true, duplicate: true });
  }

  // #1908: the Redis lock fails OPEN without Redis, so it cannot be the only
  // dedup. The DB claim is the source of truth — exactly one concurrent
  // delivery wins, with or without Redis.
  const claimed = await claimWebhookEvent({ provider: 'stripe', eventId, eventType });
  if (!claimed) {
    logger.info(`[Stripe Webhook] Duplicate event ${eventId} (ledger) — skipping`);
    return NextResponse.json({ received: true, duplicate: true });
  }

  logger.info(`[Stripe Webhook] Processing event: ${eventType} (${eventId})`);

  try {
    switch (eventType) {
      case 'checkout.session.completed': {
        await handleCheckoutCompleted(data as unknown as StripeSessionLike);
        break;
      }

      case 'customer.subscription.updated': {
        await handleSubscriptionUpdated(data as unknown as StripeSubscriptionLike);
        break;
      }

      case 'customer.subscription.deleted': {
        await handleSubscriptionDeleted(data as unknown as StripeSubscriptionLike);
        break;
      }

      case 'invoice.payment_succeeded': {
        await handlePaymentSucceeded(data as unknown as StripeInvoiceLike);
        break;
      }

      case 'invoice.payment_failed': {
        await handlePaymentFailed(data as unknown as StripeInvoiceLike);
        break;
      }

      default:
        logger.info(`[Stripe Webhook] Unhandled event: ${eventType}`);
    }

    await completeWebhookEvent('stripe', eventId);
    return NextResponse.json({ received: true });
  } catch (err) {
    void logError({ error: err, context: 'webhooks/stripe event processing', metadata: { eventType } });
    // Release both the Redis lock and the DB claim so Stripe's retry of THIS
    // failed event is processed instead of being dropped as a duplicate.
    // Then return 500 so Stripe retries — critical for subscription activations.
    await releaseWebhookEvent('stripe', eventId);
    await releaseLock(lockKey, lockValue);
    return NextResponse.json(apiFail('PROCESSING_FAILED', 'Processing failed'), { status: 500 });
  }
}

// ── Event Handlers ───────────────────────────────────────────────────────────

/**
 * #3403: every write below used to be a `db.update(tenants)` on the bare pool, where
 * `lib/db/pool.ts` has already normalised `app.current_user` to '' — so the statement matched zero
 * rows, zero rows is not an error, and the route returned the 200 that tells Stripe to stop
 * redelivering. The reporter opens the payload's own workspace and treats a write that moved
 * nothing as news; `lib/db/billing-webhook-context.ts` says why that context and not
 * `app.is_super_admin`. Reads of `tenants` stay on the pool: `tenants_read_all` (0054:147) is
 * `USING (true)`, so finding out whose event this is needs no privilege — only writing does.
 */
const billing = createBillingWebhookReporter({ provider: '[Stripe]', source: 'webhooks/stripe' });

async function handleCheckoutCompleted(session: StripeSessionLike) {
  const tenantId = billing.eventTenant(session.metadata?.tenant_id, 'Checkout completed');
  if (!tenantId) return;
  if (addonModuleFromMetadata(session.metadata)) return recordAddonCheckout(tenantId, session); // add-on, not a plan

  const customerId = session.customer;
  const subscriptionId = typeof session.subscription === 'string'
    ? session.subscription
    : session.subscription?.id;

  // #2303: plan resolution is FAIL CLOSED. The price id — from the expanded
  // subscription item, expanded line_items, or a fresh API retrieval of the
  // session — is mapped against the env STRIPE_PRICE_* catalog. There is no
  // amount heuristic and no `|| 'starter'` default: an unknown/unmapped price
  // must NEVER activate a tenant with a guessed tier.
  // Resolved OUTSIDE the context: it may retrieve from Stripe's API, and a
  // network call does not belong inside a transaction holding SET LOCAL.
  const resolution = await resolveCheckoutPlan(session as CheckoutSessionLike);

  if (!resolution.ok) {
    // Record the billing identifiers so ops can reconcile, but keep the tenant
    // in the non-entitled 'past_due' state (never 'active', planId untouched).
    await billing.patchTenant(tenantId, {
      stripeCustomerId: customerId,
      stripeSubscriptionId: subscriptionId,
      status: 'past_due',
      billingType: 'stripe',
      updatedAt: new Date(),
    }, 'checkout.session.completed (fail closed)');

    const detail = resolution.error.priceId
      ? `price '${resolution.error.priceId}' is not in the STRIPE_PRICE_* catalog`
      : `no price id available (reason: ${resolution.error.reason})`;
    void logError({
      error: new Error(`[Stripe] checkout.session.completed fail-closed for tenant ${tenantId}: ${detail}`),
      context: 'webhooks/stripe unmapped checkout price',
      metadata: { tenantId, sessionId: session.id, subscriptionId, reason: resolution.error.reason, priceId: resolution.error.priceId },
      level: 'error',
    });
    // Admin alert — the repo's established admin path (sendAdminTelegram).
    sendAdminTelegram({
      icon: '⚠️',
      title: 'Stripe plan NOT activated (fail-closed)',
      message:
        `Tenant: \`${tenantId}\`\nSession: \`${session.id ?? 'unknown'}\`\n` +
        `Reason: ${resolution.error.reason}\nPrice: \`${resolution.error.priceId ?? 'n/a'}\`\n` +
        'Tenant kept past_due — verify STRIPE_PRICE_* config or the Stripe price, then re-deliver the event.',
    }).catch((e) => void logError({ error: e, context: 'webhooks/stripe fail-closed admin telegram', level: 'warning' }));

    logger.warn(`[Stripe] Tenant ${tenantId} checkout NOT activated (fail closed): ${detail}`);
    return;
  }

  await billing.patchTenant(tenantId, {
    stripeCustomerId: customerId,
    stripeSubscriptionId: subscriptionId,
    planId: resolution.data.planId,
    status: 'active',
    billingType: 'stripe',
    updatedAt: new Date(),
  }, 'checkout.session.completed');

  logger.info(`[Stripe] Tenant ${tenantId} activated with plan ${resolution.data.planId} (price ${resolution.data.priceId}, source ${resolution.data.source})`);
}

async function handleSubscriptionUpdated(subscription: StripeSubscriptionLike) {
  // #1640: Stripe does not guarantee metadata.tenant_id on every
  // customer.subscription.* event. Prefer the fast metadata path, but fall
  // back to resolving the tenant by Stripe customer id (as the invoice
  // handlers do) so genuine status transitions are never silently dropped.
  const tenantId = await resolveTenantId(subscription);
  if (!tenantId) {
    void logError({ error: new Error(`[Stripe] subscription.updated: could not resolve tenant from metadata or customer — skipping`), context: 'webhooks/stripe subscription.updated tenant resolution', level: 'warning' });
    return;
  }
  if (await applyAddonSubscriptionEvent(tenantId, subscription, false)) return;

  const status = subscription.status;
  const cancelAtPeriodEnd = subscription.cancel_at_period_end;

  // #1463: Map Stripe subscription statuses EXPLICITLY with a safe default.
  // Previously the default was 'active', so any unhandled Stripe status —
  // notably 'incomplete', 'incomplete_expired' (payment never completed) and
  // 'paused' — silently granted the tenant full paid access. Only genuinely
  // paying/trialing states may elevate a tenant to 'active'.
  let nuCrmStatus: string;
  switch (status) {
    case 'active':
    case 'trialing':
      // 'cancel_at_period_end' subscriptions are still active until the period ends.
      nuCrmStatus = 'active';
      break;
    case 'past_due':
      nuCrmStatus = 'past_due';
      break;
    case 'canceled':
    case 'unpaid':
    case 'incomplete_expired':
      nuCrmStatus = 'cancelled';
      break;
    case 'incomplete':
    case 'paused':
      // Not yet paying / temporarily halted — do NOT grant active access.
      nuCrmStatus = 'past_due';
      break;
    default:
      // Unknown future Stripe status: fail safe, never auto-activate.
      nuCrmStatus = 'past_due';
      break;
  }
  // cancelAtPeriodEnd only matters while the sub is otherwise active/trialing,
  // which is already handled above; keep it referenced for clarity.
  void cancelAtPeriodEnd;

  // #2303: single price-id catalog (STRIPE_PRICE_* env) — an unmapped price
  // yields null, which leaves planId untouched below (never coerced to a tier).
  const planId = planFromPriceId(priceIdFromSubscription(subscription));

  // Do not resurrect a tenant that an admin (or a prior terminal event) has
  // already put into a terminal state. A routine metadata-only
  // 'subscription.updated' must not silently undo a suspension/cancellation.
  const existing = await db.query.tenants.findFirst({
    where: eq(tenants.id, tenantId),
    columns: { status: true },
  });
  const terminalStatuses = new Set(['suspended', 'deleted', 'cancelled']);
  if (existing && terminalStatuses.has(existing.status) && nuCrmStatus === 'active') {
    logger.info(`[Stripe] Tenant ${tenantId} is '${existing.status}'; not re-activating from subscription.updated`);
    // #2530: these two writes are one statement about the world — "this
    // tenant's plan moved, and the billing row reflects it". Committed
    // separately, a throw below left the tenant moved with a stale
    // `subscriptions` row, which is the permanent drift #2228 exists to remove.
    // #3403: that one statement also has to name a workspace, because neither
    // table moves on the bare pool.
    await withBillingWebhookContext(tenantId, async (tx) => {
      billing.report(tenantId, 'customer.subscription.updated (terminal)',
        await applyTenantBillingPatch(tx, tenantId, { planId: planId || undefined, updatedAt: new Date() }));
      // #2228: still reconcile the subscriptions ROW from Stripe truth (the
      // tenant-level terminal guard above is about ACCESS, not about the
      // billing record), otherwise the row stays on the pre-upgrade plan
      // forever when the upgrade route's local tx failed after charging.
      await syncSubscriptionRow(subscription, planId, nuCrmStatus, tx);
    });
    return;
  }

  // #2530: same pair, same reason — see the comment above.
  await withBillingWebhookContext(tenantId, async (tx) => {
    billing.report(tenantId, 'customer.subscription.updated',
      await applyTenantBillingPatch(tx, tenantId, {
        planId: planId || undefined,
        status: nuCrmStatus,
        updatedAt: new Date(),
      }));

    // #2228: the subscriptions row used to be touched ONLY by app routes — the
    // webhook synced tenants.status/planId but never subscriptions, so any
    // Stripe-first/DB-second drift in the upgrade flow was permanent. Re-sync
    // it from the event payload (Stripe is the source of truth here).
    await syncSubscriptionRow(subscription, planId, nuCrmStatus, tx);
  });

  logger.info(`[Stripe] Tenant ${tenantId} subscription updated: stripeStatus=${status} -> status=${nuCrmStatus}, plan=${planId}`);
}

async function handleSubscriptionDeleted(subscription: StripeSubscriptionLike) {
  // #1640: mirror handleSubscriptionUpdated — resolve the tenant by metadata
  // first, then fall back to the Stripe customer id so genuine cancellations
  // without metadata are not silently dropped.
  const tenantId = await resolveTenantId(subscription);
  if (!tenantId) {
    void logError({ error: new Error(`[Stripe] subscription.deleted: could not resolve tenant from metadata or customer — skipping`), context: 'webhooks/stripe subscription.deleted tenant resolution', level: 'warning' });
    return;
  }
  if (await applyAddonSubscriptionEvent(tenantId, subscription, true)) return;

  // #2530: the downgrade and the row retirement commit together, or a throw
  // between them leaves the tenant on 'free' with a `subscriptions` row still
  // saying otherwise — which is what the upgrade/cancel routes then read.
  // #3403: together, and inside the workspace the event names — on the bare
  // pool both halves moved nothing and the route still acked 200.
  await withBillingWebhookContext(tenantId, async (tx) => {
    // Downgrade to free plan
    billing.report(tenantId, 'customer.subscription.deleted',
      await applyTenantBillingPatch(tx, tenantId, {
        planId: 'free',
        status: 'active', // Don't suspend — just downgrade
        stripeSubscriptionId: null,
        billingType: 'trial',
        updatedAt: new Date(),
      }));

    // #2228: close the loop — the subscriptions row must reach 'canceled' too,
    // otherwise the upgrade/cancel routes keep operating on a stale row.
    await markSubscriptionCanceled(subscription.id, tx);
  });

  logger.info(`[Stripe] Tenant ${tenantId} subscription cancelled — downgraded to free`);
}

// #1909: Stripe reports amounts in the smallest currency unit (integer
// cents); the internal ledger and outbound webhook/automation payloads use
// decimal. Normalize once here so integrations never see a 100× amount.
function stripeCentsToDecimal(amount: unknown): number {
  const cents = typeof amount === 'number' ? amount : parseFloat(String(amount ?? '0'));
  return Number.isFinite(cents) ? Math.round(cents) / 100 : 0;
}

async function handlePaymentSucceeded(invoice: StripeInvoiceLike) {
  const customerId = invoice.customer;
  if (!customerId) return;

  // Find tenant by Stripe customer ID
  const tenant = await db.query.tenants.findFirst({
    where: eq(tenants.stripeCustomerId, customerId),
    columns: { id: true },
  });

  if (tenant) {
    // Ensure status is active after successful payment (the lookup above is a context-free
    // read; the write is not). #5305: an add-on invoice says nothing about the plan.
    if (!(await handleAddonInvoice(tenant.id, invoice, 'payment_succeeded'))) await billing.patchTenant(tenant.id, { status: 'active', updatedAt: new Date() }, 'invoice.payment_succeeded');

    // #1909: normalize Stripe's smallest-unit amount to decimal before
    // emitting to webhooks/automations, and include the real currency.
    const amountPaidDecimal = stripeCentsToDecimal(invoice.amount_paid);
    const currency = typeof invoice.currency === 'string' ? invoice.currency : 'usd';

    fireWebhooks(tenant.id, 'invoice.paid', {
      stripe_invoice_id: invoice.id,
      amount_paid: amountPaidDecimal,
      currency,
      customer: invoice.customer,
    }).catch((err) => logError({ error: err, context: 'webhooks/stripe async side-effect' }));

    try {
      const { scheduleAutomations } = await import('@/lib/automation/schedule');
      scheduleAutomations({
        tenantId: tenant.id,
        event: 'invoice.paid',
        data: {
          stripe_invoice_id: invoice.id,
          amount_paid: amountPaidDecimal,
          currency,
          customer: invoice.customer,
        },
      }).catch(err => void logError({ error: err, context: 'webhooks/stripe invoice.paid automation', level: 'warning' }));
    } catch (e) {
      void logError({ error: e, context: 'webhooks/stripe automation import', level: 'warning' });
    }

    logger.info(`[Stripe] Payment succeeded for tenant ${tenant.id}`);
  }
}

async function handlePaymentFailed(invoice: StripeInvoiceLike) {
  const customerId = invoice.customer;
  if (!customerId) return;

  const tenant = await db.query.tenants.findFirst({
    where: eq(tenants.stripeCustomerId, customerId),
    columns: { id: true },
  });

  if (tenant) {
    if (await handleAddonInvoice(tenant.id, invoice, 'payment_failed')) return; // #5305: add-on, status unchanged
    await billing.patchTenant(tenant.id, { status: 'past_due', updatedAt: new Date() }, 'invoice.payment_failed');

    logger.warn(`[Stripe] Payment failed for tenant ${tenant.id} — marked as past_due`);

    sendAdminTelegram({
      icon: '💳',
      title: 'Payment Failed',
      message: `Tenant: \`${tenant.id}\`\nAmount: ${invoice.amount_paid ? `$${(invoice.amount_paid / 100).toFixed(2)}` : 'N/A'}\nStatus: past_due`,
    }).catch((e) => void logError({ error: e, context: 'webhooks/stripe payment-failed admin telegram', level: 'warning' }));
  }
}

// ── Helpers ──────────────────────────────────────────────────────────────────

/**
 * #1640: Resolve the NuCRM tenant id for a subscription event.
 *
 * Stripe only populates `metadata.tenant_id` when we set it at creation time;
 * it is NOT echoed onto every `customer.subscription.*` event. When it is
 * missing we fall back to the Stripe customer id (mirroring the invoice
 * handlers) so that genuine updates/cancellations are not silently dropped.
 * Returns null only when NEITHER metadata NOR the customer lookup resolves.
 */
async function resolveTenantId(subscription: StripeSubscriptionLike): Promise<string | null> {
  // #3403: the metadata value is a claim until it is a uuid. Every policy downstream casts
  // it, so a stray string here would either abort the statement (22P02) or, once it reaches
  // `app.current_tenant`, name no workspace at all. Falling through to the customer lookup
  // keeps a genuine event alive when Stripe echoes back something we did not put there.
  const fromMetadata = billingWebhookTenant(subscription.metadata?.tenant_id);
  if (fromMetadata) return fromMetadata;

  // `subscription.customer` is a string id, or an expanded object with `.id`.
  const rawCustomer = subscription.customer;
  const customerId = typeof rawCustomer === 'string' ? rawCustomer : rawCustomer?.id;
  if (!customerId) return null;

  const tenant = await db.query.tenants.findFirst({
    where: eq(tenants.stripeCustomerId, customerId),
    columns: { id: true },
  });
  return billingWebhookTenant(tenant?.id);
}
