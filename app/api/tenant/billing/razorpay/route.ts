/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * POST /api/tenant/billing/razorpay
 *
 * Creates a ONE-TIME Razorpay order for one period of the requested plan (a
 * month or a year). It is not a Razorpay Subscription and does not renew: once
 * the payment is captured the webhook reads this order's notes and activates the
 * plan until the end of that period (lib/billing/razorpay-one-time.ts), and
 * cron/subscription-check moves the tenant off the plan after it (finder3 #8).
 *
 * Body: { plan: 'starter'|'pro'|'enterprise' (or the Razorpay names growth|scale), interval: 'month'|'year' }
 * Response: { orderId, amount, currency, key, oneTime: true, interval }
 */
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { isRazorpayConfigured, createOrder, getPlanAmount, razorpayPricingPlan } from '@/lib/razorpay';
import { z } from 'zod';
import { withApiRoute } from '@/lib/api/with-api-route';
import { apiFail } from '@/lib/api/api-envelope';
import { withTenantDb } from '@/lib/db';
import { tenants } from '@/drizzle/schema';
import { eq } from 'drizzle-orm';

const razorpayOrderSchema = z.object({
  // The billing page sends the app's plan ids; growth/scale are Razorpay's names for pro/enterprise.
  plan: z.enum(['starter', 'pro', 'enterprise', 'growth', 'scale'], {
    message: 'Invalid plan. Choose starter, pro, or enterprise.',
  }),
  interval: z.enum(['month', 'year'], {
    message: 'Invalid interval. Choose month or year.',
  }),
});

/**
 * POST /api/tenant/billing/razorpay
 * Creates a Razorpay order for subscription purchase.
 */
export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const rateLimited = await rateLimitMutating(request, 'billing', 'post');
    if (rateLimited) return rateLimited;
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    const permErr = requirePerm(ctx, 'billing.manage');
    if (permErr) return permErr;

    if (!isRazorpayConfigured()) {
      return NextResponse.json(
        { error: 'Razorpay is not configured. Contact support.' },
        { status: 503 },
      );
    }

    const raw = await readJsonBody(request);
    const parsed = validateBody(razorpayOrderSchema, raw);
    if (parsed instanceof NextResponse) return parsed;
    const { interval } = parsed.data;
    const plan = razorpayPricingPlan(parsed.data.plan);

    // A tenant Stripe is billing changes plan through Stripe: a Razorpay period on top would
    // charge twice for the same months.
    const [tenant] = await withTenantDb(ctx.tenantId, ctx.userId, (tdb) => tdb
      .select({ billingType: tenants.billingType, stripeSubscriptionId: tenants.stripeSubscriptionId })
      .from(tenants)
      .where(eq(tenants.id, ctx.tenantId))
      .limit(1));
    if (tenant?.billingType === 'stripe' && tenant.stripeSubscriptionId) {
      return NextResponse.json(apiFail('STRIPE_SUBSCRIPTION_ACTIVE',
        'This workspace pays through Stripe. Change the plan there, or cancel it before paying with Razorpay.'), { status: 409 });
    }

    const amount = getPlanAmount(plan, interval);
    if (!amount) {
      return NextResponse.json(
        { error: `Pricing not available for ${plan}/${interval}` },
        { status: 400 },
      );
    }

    const receipt = `nucrm_${ctx.tenantId}_${plan}_${Date.now()}`;

    const order = await createOrder(amount, 'INR', receipt, {
      tenant_id: ctx.tenantId,
      plan_id: plan,
      interval,
      user_id: ctx.userId,
    });

    return NextResponse.json({
      orderId: order.id,
      amount: order.amount,
      currency: order.currency,
      key: process.env['RAZORPAY_KEY_ID'],
      oneTime: true,
      interval,
    });
  } catch (err) {
    return apiError(err);
  }
});
