# Razorpay: one-time payments for one period

**Use when:** deploying the Razorpay fix (`fix/razorpay-recurring-audit`), or when a
customer asks why their Razorpay plan ended.

## What changed

"Pay with Razorpay" on **Settings → Billing** creates a one-time Razorpay order
for one month of the plan. It is not a Razorpay Subscription and does not renew.

- `POST /api/tenant/billing/razorpay` creates the order with notes
  `{ tenant_id, plan_id, interval }` and accepts the app's plan ids
  (`starter`, `pro`, `enterprise`). It refuses a workspace that Stripe is billing
  (409).
- The `payment.captured` webhook fetches the order by `payment.order_id` and reads
  tenant, plan and interval from the order. It does not use the payment's notes,
  because Checkout is opened without notes. The payment's amount and currency must
  match the order's.
- The payment activates the plan until **now + 1 month** (or + 1 year). Paying
  again for the same plan before that date adds a month to the end of the paid
  period. Paying for a different plan starts a new month now, and the unused part
  of the old plan is not credited.
- The paid-through date is stored on the workspace's `subscriptions` row as
  `current_period_end`, with `cancel_at_period_end = true` and
  `metadata.provider = 'razorpay'`.
- `cron/subscription-check` (daily) already moves a workspace off its paid plan
  one hour after `current_period_end` when `cancel_at_period_end` is true. It sets
  the plan to `free` and the status to `cancelled`.
- A failed payment attempt for an order (`payment.failed` with an `order_id`) no
  longer marks the workspace `past_due`.
- The billing page labels the payment "one month (does not renew)" and shows
  "Pay another month with Razorpay" on a paid plan without Stripe.

## Operator steps

1. In the Razorpay Dashboard, make sure the webhook sends `payment.captured` and
   `payment.failed`.
2. Workspaces activated through Razorpay before this fix have no end date and
   will keep the plan until someone acts. List them (read-only):

   ```sql
   SELECT t.id, t.name, t.plan_id, t.status, t.updated_at
     FROM tenants t
    WHERE t.billing_type = 'razorpay'
      AND t.plan_id <> 'free'
      AND NOT EXISTS (
        SELECT 1 FROM subscriptions s
         WHERE s.tenant_id = t.id AND s.metadata->>'provider' = 'razorpay'
      );
   ```

   Run it as a role that can read every tenant's rows (for example with
   `SELECT set_config('app.is_super_admin', 'true', true);` in the same
   transaction). Then check each one's Razorpay payments and decide on an end
   date.
3. Be aware that expiry sets the workspace status to `cancelled`, which closes the
   workspace (only the owner's account pages stay reachable). A customer whose
   month ran out needs an operator to re-open the workspace before they can pay
   again. If that is not the behaviour you want, `cron/subscription-check` should
   downgrade Razorpay rows to `free` without cancelling. That is a product
   decision and is not part of this fix.
