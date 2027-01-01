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
  type TenantBillingPatch,
} from '@/lib/db/billing-webhook-context';
import { recordStripeSubscription } from '@/lib/billing/stripe-subscription-record';
import { isOperatorHeld } from '@/lib/billing/tenant-status-guard';
import {
  handleSubscriptionEvent,
  isCurrentSubscription,
  type StripeSubscriptionLike,
  type SubscriptionEvent,
  type TenantBillingState,
} from '@/lib/billing/stripe-subscription-webhook';
import { apiError } from '@/lib/api-error';
import { sendAdminTelegram } from '@/lib/telegram-admin';
import { logger } from '@/lib/logger';
import { acquireLock, releaseLock } from '@/lib/cache/index';
import { claimWebhookEvent, completeWebhookEvent, releaseWebhookEvent } from '@/lib/webhooks/idempotency';
import { fireWebhooks } from '@/lib/webhooks';
import { logError } from '@/lib/errors-server';
import { resolveCheckoutPlan, type CheckoutSessionLike } from '@/lib/stripe-plan-resolution';
import { apiFail } from '@/lib/api/api-envelope';
import { addonModuleFromMetadata, handleAddonInvoice, applyAddonSubscriptionEvent, recordAddonCheckout, type AddonInvoiceLike } from '@/lib/billing/addon-subscriptions';

const IDEMPOTENCY_TTL = 3600 * 24; // 24 hours

// Structural shapes for Stripe objects read out of the verified webhook JSON.
// Only the fields these handlers actually consume are declared (Issue #1341).
interface StripeMetadata { tenant_id?: string; type?: string; module_id?: string }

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
  subscription?: string | { id?: string } | null;
  // API 2025+: the subscription moved under parent.subscription_details.
  parent?: { subscription_details?: { subscription?: string | { id?: string } | null } | null } | null;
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
 * - checkout.session.completed → Activate subscription (it becomes the tenant's current one)
 * - customer.subscription.created → Record the subscriptions row
 * - customer.subscription.updated → Sync plan changes (current subscription only)
 * - customer.subscription.deleted → Downgrade to free (current subscription only)
 * - invoice.payment_succeeded → Record payment
 * - invoice.payment_failed → Flag tenant as past_due (plan invoices only; add-on invoices leave the status)
 * No event changes the status of an operator-suspended workspace.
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
  // Stripe's `created` (unix seconds) orders deliveries per subscription; see stripe-subscription-record.
  const rawCreated = (event as { created?: unknown }).created;
  const eventCreated = typeof rawCreated === 'number' ? rawCreated : undefined;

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
        await handleCheckoutCompleted(data as unknown as StripeSessionLike, eventCreated);
        break;
      }

      case 'customer.subscription.created': {
        await handleSubscription('created', data as unknown as StripeSubscriptionLike, eventCreated);
        break;
      }

      case 'customer.subscription.updated': {
        await handleSubscription('updated', data as unknown as StripeSubscriptionLike, eventCreated);
        break;
      }

      case 'customer.subscription.deleted': {
        await handleSubscription('deleted', data as unknown as StripeSubscriptionLike, eventCreated);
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

/** The context-free tenant read (`tenants_read_all` is USING (true)) every handler decides on. */
async function loadTenantBillingState(tenantId: string): Promise<TenantBillingState | null> {
  const row = await db.query.tenants.findFirst({
    where: eq(tenants.id, tenantId),
    columns: { id: true, status: true, deletedAt: true, stripeSubscriptionId: true },
  });
  return (row as TenantBillingState | undefined) ?? null;
}


/**
 * #1640: Stripe does not echo `metadata.tenant_id` onto every subscription event, so fall
 * back to the Stripe customer id. #3403: the metadata value counts only as a uuid.
 */
async function resolveSubscriptionTenant(subscription: StripeSubscriptionLike): Promise<string | null> {
  const fromMetadata = billingWebhookTenant(subscription.metadata?.tenant_id);
  if (fromMetadata) return fromMetadata;
  const rawCustomer = subscription.customer;
  const customerId = typeof rawCustomer === 'string' ? rawCustomer : rawCustomer?.id;
  if (!customerId) return null;
  const tenant = await db.query.tenants.findFirst({
    where: eq(tenants.stripeCustomerId, customerId),
    columns: { id: true },
  });
  return billingWebhookTenant(tenant?.id);
}

/** customer.subscription.*: resolve the tenant here, apply in lib/billing/stripe-subscription-webhook.ts. */
async function handleSubscription(kind: SubscriptionEvent, subscription: StripeSubscriptionLike, eventCreated: number | undefined) {
  const tenantId = await resolveSubscriptionTenant(subscription);
  if (!tenantId) {
    void logError({
      error: new Error(`[Stripe] subscription.${kind}: could not resolve tenant from metadata or customer — skipping`),
      context: `webhooks/stripe subscription.${kind} tenant resolution`,
      level: 'warning',
    });
    return;
  }
  // #5305: an add-on subscription's lifecycle moves only its module entitlement and the
  // billing_events ledger; skip plan status/downgrade handling for it.
  if (kind === 'updated' || kind === 'deleted') {
    if (await applyAddonSubscriptionEvent(tenantId, subscription, kind === 'deleted')) return;
  }

  await handleSubscriptionEvent(kind, tenantId, await loadTenantBillingState(tenantId), subscription, eventCreated, billing);
}

/**
 * checkout.session.completed: the new subscription becomes the tenant's current one, in the
 * tenant row and its `subscriptions` row together (lib/billing/stripe-subscription-record.ts).
 * An operator suspension keeps its status (lib/billing/tenant-status-guard.ts).
 */
async function applyCheckout(
  tenantId: string,
  state: TenantBillingState,
  session: StripeSessionLike,
  patch: TenantBillingPatch & { status: string },
  eventCreated: number | undefined,
  label: string,
): Promise<void> {
  const expanded = typeof session.subscription === 'object' && session.subscription ? session.subscription : {};
  const subscription = { ...expanded, id: patch.stripeSubscriptionId ?? undefined, customer: patch.stripeCustomerId ?? undefined };
  const { status, ...rest } = patch;
  await withBillingWebhookContext(tenantId, async (tx) => {
    await recordStripeSubscription(tx, tenantId, {
      subscription,
      planId: typeof patch.planId === 'string' ? patch.planId : null,
      status,
      eventCreated,
      makeCurrent: true,
    });
    // An operator's suspension keeps its status; the billing identifiers are still recorded.
    billing.report(tenantId, label, await applyTenantBillingPatch(tx, tenantId, isOperatorHeld(state) ? rest : patch));
  });

  // The old checkout opened a second subscription per upgrade, and two checkouts can still
  // race. Say so: both are being charged until an operator cancels one
  // (scripts/report-duplicate-stripe-subscriptions.ts lists them).
  const previous = state.stripeSubscriptionId;
  if (previous && patch.stripeSubscriptionId && previous !== patch.stripeSubscriptionId) {
    void logError({
      error: new Error(`[Stripe] tenant ${tenantId} replaced subscription ${previous} with ${patch.stripeSubscriptionId}; the old one may still be billing`),
      context: 'webhooks/stripe duplicate subscription',
      level: 'error',
      metadata: { tenantId, previous, current: patch.stripeSubscriptionId },
    });
    sendAdminTelegram({
      icon: '⚠',
      title: 'Stripe: tenant has a second subscription',
      message: `Tenant: \`${tenantId}\`\nOld: \`${previous}\`\nNew: \`${patch.stripeSubscriptionId}\`\nCancel the old one in Stripe if it is still active.`,
    }).catch((e) => void logError({ error: e, context: 'webhooks/stripe duplicate subscription telegram', level: 'warning' }));
  }
}

async function handleCheckoutCompleted(session: StripeSessionLike, eventCreated: number | undefined) {
  const tenantId = billing.eventTenant(session.metadata?.tenant_id, 'Checkout completed');
  if (!tenantId) return;
  // #5305: an add-on checkout records the purchase in the billing_events ledger and never
  // enters plan price resolution (which would fail closed and mark the tenant past_due).
  if (addonModuleFromMetadata(session.metadata)) return recordAddonCheckout(tenantId, session); // add-on, not a plan
  const state = await loadTenantBillingState(tenantId);
  if (!state) {
    billing.report(tenantId, 'checkout.session.completed', 'unknown_tenant');
    return;
  }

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
    await applyCheckout(tenantId, state, session, {
      stripeCustomerId: customerId,
      stripeSubscriptionId: subscriptionId,
      status: 'past_due',
      billingType: 'stripe',
      updatedAt: new Date(),
    }, eventCreated, 'checkout.session.completed (fail closed)');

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

  await applyCheckout(tenantId, state, session, {
    stripeCustomerId: customerId,
    stripeSubscriptionId: subscriptionId,
    planId: resolution.data.planId,
    status: 'active',
    billingType: 'stripe',
    updatedAt: new Date(),
  }, eventCreated, 'checkout.session.completed');

  logger.info(`[Stripe] Tenant ${tenantId} activated with plan ${resolution.data.planId} (price ${resolution.data.priceId}, source ${resolution.data.source})`);
}

// #1909: Stripe reports amounts in the smallest currency unit (integer
// cents); the internal ledger and outbound webhook/automation payloads use
// decimal. Normalize once here so integrations never see a 100× amount.
function stripeCentsToDecimal(amount: unknown): number {
  const cents = typeof amount === 'number' ? amount : parseFloat(String(amount ?? '0'));
  return Number.isFinite(cents) ? Math.round(cents) / 100 : 0;
}

/**
 * The tenant an invoice event names (context-free read, `tenants_read_all` is USING(true)),
 * and whether the event may change its status: never for an operator-suspended workspace,
 * and never for an invoice of a subscription that is not the tenant's current one (a
 * superseded subscription's renewal must not reactivate or lock the tenant).
 */
async function invoiceTenant(invoice: StripeInvoiceLike): Promise<{ tenant: TenantBillingState & { id: string }; mayChangeStatus: boolean } | null> {
  if (!invoice.customer) return null;
  const tenant = await db.query.tenants.findFirst({
    where: eq(tenants.stripeCustomerId, invoice.customer),
    columns: { id: true, status: true, deletedAt: true, stripeSubscriptionId: true },
  });
  if (!tenant?.id) return null;
  const raw = invoice.subscription ?? invoice.parent?.subscription_details?.subscription;
  const subscriptionId = typeof raw === 'string' ? raw : raw?.id;
  const current = !subscriptionId || isCurrentSubscription(tenant, subscriptionId);
  return { tenant: tenant as TenantBillingState & { id: string }, mayChangeStatus: current && !isOperatorHeld(tenant) };
}

async function handlePaymentSucceeded(invoice: StripeInvoiceLike) {
  const found = await invoiceTenant(invoice);

  if (found) {
    const { tenant } = found;
    // #5305: an add-on invoice records no plan payment and never moves the tenant status.
    const addonInvoice = await handleAddonInvoice(tenant.id, invoice, 'payment_succeeded');
    if (!addonInvoice) {
      // A paid plan invoice clears past_due, but must not lift an operator's suspension.
      if (found.mayChangeStatus) {
        await billing.patchTenant(tenant.id, { status: 'active', updatedAt: new Date() }, 'invoice.payment_succeeded');
      } else {
        logger.info(`[Stripe] invoice.payment_succeeded for tenant ${tenant.id}: status '${tenant.status}' left unchanged`);
      }
    }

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
  const found = await invoiceTenant(invoice);

  if (found) {
    const { tenant } = found;
    // #5305: an add-on failure alerts but never marks the tenant past_due.
    if (await handleAddonInvoice(tenant.id, invoice, 'payment_failed')) return;
    // past_due over a suspension (or a superseded subscription) must not change status.
    if (!found.mayChangeStatus) return;
    await billing.patchTenant(tenant.id, { status: 'past_due', updatedAt: new Date() }, 'invoice.payment_failed');

    logger.warn(`[Stripe] Payment failed for tenant ${tenant.id} — marked as past_due`);

    sendAdminTelegram({
      icon: '💳',
      title: 'Payment Failed',
      message: `Tenant: \`${tenant.id}\`\nAmount: ${invoice.amount_paid ? `$${(invoice.amount_paid / 100).toFixed(2)}` : 'N/A'}\nStatus: past_due`,
    }).catch((e) => void logError({ error: e, context: 'webhooks/stripe payment-failed admin telegram', level: 'warning' }));
  }
}
