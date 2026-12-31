# Stripe: find tenants billed for two plan subscriptions

**Use when:** once per environment after the single-subscription fix
(`fix/stripe-upgrade-single-subscription-audit`) is deployed, and whenever a
customer says they were charged for two plans.

## Why

Before the fix, **Settings → Billing → Upgrade to X** always opened a new Stripe
Checkout Session in `mode: 'subscription'`. A tenant that already paid for
Starter and clicked "Upgrade to Pro" ended up with two live subscriptions on the
same Stripe customer, and Stripe charged both every month. The webhook also
applied the old subscription's renewals and cancellation to the tenant, so the
plan flipped back at each renewal, and cancelling the old subscription
downgraded the paying tenant to Free.

Since the fix:

- `POST /api/tenant/billing/checkout` re-prices the tenant's live subscription
  in place (prorated) and opens no new checkout
  (`lib/billing/stripe-plan-change.ts`).
- The webhook changes the tenant only for its current subscription
  (`tenants.stripe_subscription_id`) and keeps the tenant's `subscriptions` row
  (`lib/billing/stripe-subscription-webhook.ts`,
  `lib/billing/stripe-subscription-record.ts`).

Subscriptions duplicated before the fix are still being charged. Nothing
cancels them automatically, because which one to keep, and whether to refund,
is a decision for a person.

## What the script does

`scripts/report-duplicate-stripe-subscriptions.ts`:

- reads every tenant that has a Stripe customer id, in one read-only database
  transaction that is rolled back;
- lists each customer's subscriptions from Stripe with GET requests only;
- counts a subscription when its price is in the `STRIPE_PRICE_*` catalog and
  its status is `active`, `trialing`, `past_due`, `unpaid` or `paused`;
- prints each tenant with two or more such subscriptions, marking the current
  one (`CURRENT`) and the others (`cancel?`).

It never writes to the database and never calls a Stripe endpoint that changes
anything.

## Run it

```bash
# DATABASE_URL, STRIPE_SECRET_KEY and the STRIPE_PRICE_* variables must be set
# (the script also reads .env.local).
npx tsx scripts/report-duplicate-stripe-subscriptions.ts          # text report
npx tsx scripts/report-duplicate-stripe-subscriptions.ts --json   # machine-readable
```

Exit codes: 0 report printed (with or without duplicates), 2 missing
configuration or bad arguments, 1 a database or Stripe request failed.

## Then

For each tenant listed:

1. Check that the `CURRENT` subscription is the plan the customer wants.
2. Cancel each `cancel?` subscription in the Stripe Dashboard (Customers → the
   customer → Subscriptions → Cancel). Since the fix, cancelling a non-current
   subscription does not change the tenant's plan.
3. Decide on a refund for the overlapping charges.

If a tenant has no `CURRENT` row, its `stripe_subscription_id` does not match
any live subscription; check the tenant before cancelling anything.

## Stripe webhook events

The webhook endpoint should send `checkout.session.completed`,
`customer.subscription.created`, `customer.subscription.updated`,
`customer.subscription.deleted`, `invoice.payment_succeeded` and
`invoice.payment_failed`. `customer.subscription.created` is new with this fix
and only records the `subscriptions` row. The other events also fill in the row,
so leaving `created` off delays the row but loses nothing.
