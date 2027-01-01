/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
-- 0173: backfill options for option-less template select fields (#5624,
-- follow-up to #5622).
--
-- #5622 taught applyTemplate to store the builtin options for the twelve
-- select/multiselect fields the industry templates seed (real_estate property
-- type + buying timeframe, insurance coverage type, legal practice area,
-- healthcare treatment type, education program, automotive financing type,
-- financial risk profile + investment type, ecommerce customer tier, fitness
-- membership type, SaaS sub plan). Workspaces provisioned BEFORE #5622 still
-- carry custom_field_defs rows for those keys with field_options NULL or an
-- empty array, so their record Fields panel renders a select with nothing to
-- pick (and Settings refuses to save a select without options). The 2026-12-31
-- sim measured 7 such fields in 4 non-test workspaces, plus the sim ones.
--
-- The map below is the SQL copy of DEFAULT_SELECT_OPTIONS in
-- lib/templates/select-options.ts, which is what #5622 made applyTemplate use.
-- tests/unit/select-options-backfill-5624.test.ts parses this map and asserts it
-- stays byte-for-byte equal to the options templateFieldOptions() returns for
-- every select the builtin templates declare, so the two cannot drift.
--
-- Only an EMPTY option set is filled. A field that already carries a non-empty
-- array — because an admin edited it, or a blueprint supplied its own options —
-- is never overwritten. Rows are matched by (entity_type, field_key), the same
-- identity the live unique index idx_custom_fields_unique_key_live uses.
--
-- custom_field_defs has RLS enabled by 0031's tenant loop with policy
-- tenant_isolation on app.current_tenant, and 0068 FORCEs RLS on the owner too,
-- so the bare migration connection would otherwise match zero rows. The write
-- therefore runs per tenant with that GUC set inside the loop — the 0125/0171
-- pattern — and additionally scopes tenant_id explicitly.
--
-- Re-running is a no-op: once filled, every targeted row holds a non-empty
-- array and the WHERE predicate matches nothing.

DO $$
DECLARE
  t RECORD;
  option_map jsonb := '{
    "deal.property_type": ["House", "Apartment", "Condo", "Townhouse", "Land", "Commercial"],
    "contact.buying_timeframe": ["Immediately", "1-3 months", "3-6 months", "6-12 months", "12+ months"],
    "company.sub_plan": ["Free", "Starter", "Pro", "Business", "Enterprise"],
    "contact.coverage_type": ["Auto", "Home", "Life", "Health", "Business", "Travel"],
    "deal.treatment_type": ["Consultation", "Diagnostic", "Procedure", "Therapy", "Follow-up"],
    "contact.program": ["Short course", "Certificate", "Diploma", "Undergraduate", "Postgraduate"],
    "contact.customer_tier": ["Bronze", "Silver", "Gold", "Platinum"],
    "deal.practice_area": ["Corporate", "Litigation", "Family", "Real estate", "Employment", "Immigration", "Criminal", "Intellectual property"],
    "contact.membership_type": ["Drop-in", "Class pack", "Monthly", "Quarterly", "Annual"],
    "deal.financing_type": ["Cash", "Finance", "Lease", "Trade-in"],
    "contact.risk_profile": ["Conservative", "Moderate", "Balanced", "Growth", "Aggressive"],
    "deal.investment_type": ["Equities", "Bonds", "Mutual funds", "Retirement", "Real estate", "Insurance"]
  }'::jsonb;
BEGIN
  PERFORM set_config('app.is_super_admin', 'true', true);

  FOR t IN SELECT id FROM public.tenants LOOP
    PERFORM set_config('app.current_tenant', t.id::text, true);

    UPDATE custom_field_defs c
       SET field_options = option_map -> (c.entity_type || '.' || c.field_key),
           updated_at = now()
     WHERE c.tenant_id = t.id
       AND c.deleted_at IS NULL
       AND c.field_type IN ('select', 'multiselect')
       AND jsonb_exists(option_map, c.entity_type || '.' || c.field_key)
       AND CASE
             WHEN c.field_options IS NULL THEN true
             WHEN jsonb_typeof(c.field_options) <> 'array' THEN false
             WHEN jsonb_array_length(c.field_options) = 0 THEN true
             ELSE false
           END;
  END LOOP;
END $$;
