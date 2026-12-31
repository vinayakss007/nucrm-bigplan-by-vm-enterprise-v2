/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * POST /api/tenant/billing/checkout
 *
 * A tenant with no live Stripe subscription gets a Checkout Session and the
 * hosted URL. The billing page redirects the browser to that URL; once the
 * user completes payment Stripe fires `checkout.session.completed` and the
 * webhook persists the customer + subscription IDs.
 *
 * A tenant that already has a live subscription is re-priced in place
 * (prorated) and gets no checkout: a second Checkout Session would open a
 * second subscription and bill both plans every month (finder3 #2). The
 * `customer.subscription.updated` webhook then moves the tenant's plan.
 *
 * Body: { plan: string, interval?: 'month' | 'year' }
 * Response: { url, sessionId } or { url: null, changed: true, plan, interval, status }
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { createCheckoutSession, createPortalSession, getPriceId, isStripeConfigured } from '@/lib/stripe';
import { changeSubscriptionPlan, findLiveSubscription } from '@/lib/billing/stripe-plan-change';
import { db } from '@/drizzle/db';
import { tenants } from '@/drizzle/schema';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { withApiRoute } from '@/lib/api/with-api-route';
import { apiFail } from '@/lib/api/api-envelope';

const checkoutSchema = z.object({
  plan: z.enum(['starter', 'pro', 'enterprise'], { message: 'Invalid plan. Choose starter, pro, or enterprise.' }),
  interval: z.enum(['month', 'year']).optional().default('month'),
});

/**
 * POST /api/tenant/billing/checkout
 * Creates a Stripe Checkout session for subscription upgrade.
 *
 * Body: { plan: 'starter' | 'pro' | 'enterprise', interval?: 'month' | 'year' }
 */
export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const limited = await rateLimitMutating(request, 'billing', 'post');
    if (limited) return limited;

    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    const permErr = requirePerm(ctx, 'billing.manage');
    if (permErr) return permErr;

    if (!isStripeConfigured()) {
      return NextResponse.json({ error: 'Payment processing is not configured. Contact support.' }, { status: 503 });
    }

    const raw = await readJsonBody(request);
    const parsed = validateBody(checkoutSchema, raw);
    if (parsed instanceof NextResponse) return parsed;
    const { plan, interval } = parsed.data;

    const priceId = getPriceId(plan, interval);
    if (!priceId) {
      return NextResponse.json({ error: `Price not configured for ${plan}/${interval}. Contact support.` }, { status: 500 });
    }

    // Get tenant info for checkout
    const tenant = await db.query.tenants.findFirst({
      where: eq(tenants.id, ctx.tenantId),
      columns: { id: true, stripeCustomerId: true, stripeSubscriptionId: true, billingEmail: true, name: true },
    });

    if (!tenant) {
      return NextResponse.json({ error: 'Tenant not found' }, { status: 404 });
    }

    const live = await findLiveSubscription(tenant.stripeSubscriptionId);
    if (live.kind === 'pending') {
      return NextResponse.json(apiFail('SUBSCRIPTION_INCOMPLETE',
        'Your subscription is waiting for its first payment. Complete or cancel it before changing plan.'), { status: 409 });
    }
    if (live.kind === 'live') {
      const changed = await changeSubscriptionPlan({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        subscription: live.subscription,
        plan,
        interval,
        priceId,
      });
      if (!changed.ok) {
        return NextResponse.json(apiFail('ALREADY_ON_PLAN', 'You are already on this plan.'), { status: 409 });
      }
      return NextResponse.json({
        url: null,
        changed: true,
        plan,
        interval,
        status: changed.subscription.status ?? null,
      });
    }

    const session = await createCheckoutSession({
      tenantId: ctx.tenantId,
      customerId: tenant.stripeCustomerId || undefined,
      customerEmail: !tenant.stripeCustomerId ? (tenant.billingEmail || undefined) : undefined,
      priceId,
      mode: 'subscription',
      trialDays: undefined, // No trial for plan upgrades
      metadata: { plan, interval, user_id: ctx.userId },
    });

    return NextResponse.json({ url: session.url, sessionId: session.id });
 
 
  } catch (err) {
    return apiError(err);
  }
});

/**
 * GET /api/tenant/billing/checkout?action=portal
 * Creates a Stripe Customer Portal session for managing billing.
 */
export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    const permErr = requirePerm(ctx, 'billing.view');
    if (permErr) return permErr;

    if (!isStripeConfigured()) {
      return NextResponse.json({ error: 'Payment processing is not configured.' }, { status: 503 });
    }

    const tenant = await db.query.tenants.findFirst({
      where: eq(tenants.id, ctx.tenantId),
      columns: { stripeCustomerId: true },
    });

    if (!tenant?.stripeCustomerId) {
      return NextResponse.json({ error: 'No billing account found. Subscribe to a plan first.' }, { status: 400 });
    }

    const session = await createPortalSession(tenant.stripeCustomerId);
    return NextResponse.json({ url: session.url });
 
 
  } catch (err) {
    return apiError(err);
  }
});
