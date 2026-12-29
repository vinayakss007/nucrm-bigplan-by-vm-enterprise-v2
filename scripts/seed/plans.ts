/**
 * Canonical plan catalogue. Single source of truth for the dev seed (scripts/seed-dev.ts) and the
 * production-safe seed (scripts/seed-plans.ts).
 *
 * Prices match the public pricing page (/pricing): Free $0 (up to 2 users), Pro $29,
 * Business $79, Enterprise $199, per user per month.
 *
 * Display names and ids differ on purpose. The ids `starter` and `pro` are stored on tenants and
 * used by checkout, the modules registry, the Stripe price catalog and the billing UI (#3592), so
 * they stay. Only the names changed: id `starter` is shown as "Pro" and id `pro` as "Business".
 * Record/contact allowances are soft allowances: they only block when USAGE_LIMITS=on.
 */
export const PLAN_ROWS = [
  {
    id: 'free',
    name: 'Free',
    slug: 'free',
    description: 'Get started with basic CRM features',
    priceMonthly: '0',
    priceYearly: '0',
    maxUsers: 2,
    maxContacts: 100,
    maxDeals: 50,
    features: ['basic_crm', 'email_log'],
    sortOrder: 0,
  },
  {
    id: 'starter',
    name: 'Pro',
    slug: 'starter',
    description: 'For growing teams',
    priceMonthly: '29',
    priceYearly: '290',
    maxUsers: 5,
    maxContacts: 1000,
    maxDeals: 500,
    features: ['basic_crm', 'email_log', 'forms', 'automations', 'reports'],
    sortOrder: 1,
  },
  {
    // #3592: the canonical plan id is `pro` everywhere (checkout enum,
    // modules registry pricing, Stripe price catalog, billing UI). Seeding
    // `professional` created a plan the app could never resolve.
    id: 'pro',
    name: 'Business',
    slug: 'pro',
    description: 'For scaling businesses',
    priceMonthly: '79',
    priceYearly: '790',
    maxUsers: 25,
    maxContacts: 10000,
    maxDeals: 5000,
    features: ['basic_crm', 'email_log', 'forms', 'automations', 'reports', 'ai_assistant', 'sequences', 'api_access'],
    sortOrder: 2,
  },
  {
    id: 'enterprise',
    name: 'Enterprise',
    slug: 'enterprise',
    description: 'For large organizations',
    priceMonthly: '199',
    priceYearly: '1990',
    maxUsers: 100,
    maxContacts: 100000,
    maxDeals: 50000,
    features: ['basic_crm', 'email_log', 'forms', 'automations', 'reports', 'ai_assistant', 'sequences', 'api_access', 'sso', 'custom_plugins', 'white_label'],
    sortOrder: 3,
  },
];
