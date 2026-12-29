-- 0162: rename the plan display names to Free / Pro / Business / Enterprise.
--
-- Names only. The ids `starter` and `pro` are stored on tenants and used by
-- checkout, Stripe/Razorpay price mapping and module gating, so they stay:
-- id `starter` is now shown as "Pro" and id `pro` as "Business"
-- (scripts/seed/plans.ts, lib/billing/plan-labels.ts).
--
-- A row is renamed only while it still carries the seeded default name, so a
-- name a super admin set in the plan editor is left alone. Idempotent.
--
-- `plans` is under RLS with a super-admin-only write policy (0088), and the
-- migration role does not bypass RLS, so the update runs with
-- app.is_super_admin set for this transaction (same shape as 0153).
DO $$
BEGIN
  PERFORM set_config('app.is_super_admin', 'true', true);
  UPDATE plans SET name = 'Pro', updated_at = now()
   WHERE id = 'starter' AND name = 'Starter';
  UPDATE plans SET name = 'Business', updated_at = now()
   WHERE id = 'pro' AND name = 'Professional';
END $$;
