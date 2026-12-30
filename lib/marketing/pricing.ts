/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Plans, the comparison matrix and pricing FAQ.
 *
 * The four tiers below match the plan keys the product gates modules against
 * (free / starter / pro / enterprise — see lib/modules/registry.ts). The ids
 * are not the display names: `starter` is sold as "Pro" and `pro` as
 * "Business" (scripts/seed/plans.ts). List
 * prices are commercial decisions and live only in this file, so they can be
 * changed without touching any page.
 *
 * Keep the copy honest to the code (marketing-claims audit):
 * - Plan checkout bills one unit per workspace (lib/stripe/checkout-line-item.ts,
 *   app/api/tenant/billing/checkout/route.ts), so prices are per workspace and
 *   the user count is an allowance (scripts/seed/plans.ts maxUsers).
 * - Signup creates a trial (DEFAULT_TRIAL_DAYS, 14 by default) and the app is
 *   locked to settings and billing once it ends (lib/tenant/context.ts).
 * - A module with a price above 0 on a plan in lib/modules/registry.ts is a
 *   paid add-on on that plan, so it is never listed under `includes`.
 */

export type Plan = {
  id: 'free' | 'starter' | 'pro' | 'enterprise';
  name: string;
  price: string;
  period: string;
  pitch: string;
  cta: { label: string; href: string };
  featured?: boolean;
  /** What you get, written as outcomes rather than checkbox names. */
  includes: string[];
  limits: { label: string; value: string }[];
};

export const PLANS: Plan[] = [
  {
    id: 'free',
    name: 'Free',
    price: '$0',
    period: 'for a 14-day trial',
    pitch: 'Try the core CRM with your own data for 14 days. No card needed. Choose a paid plan to keep using it.',
    cta: { label: 'Start free trial', href: '/auth/signup' },
    includes: [
      'Contacts, companies, deals and tasks',
      'Pipelines with drag-and-drop kanban',
      'Calendar, activities and notes',
      'Core dashboard widgets',
      'Five one-click automations',
      'CSV import and export',
    ],
    limits: [
      { label: 'Users', value: 'Up to 2' },
      { label: 'Trial length', value: '14 days' },
      { label: 'Records', value: 'Starter allowance' },
      { label: 'Support', value: 'Community' },
    ],
  },
  {
    id: 'starter',
    name: 'Pro',
    price: '$29',
    period: 'per workspace / month',
    pitch: 'For small teams that want a shared CRM and can add helpdesk, quotes or messaging when they need them.',
    cta: { label: 'Sign up, then upgrade', href: '/auth/signup' },
    includes: [
      'Everything in Free, for up to 5 users',
      'Unlimited pipelines and custom stages',
      'Leads and custom fields',
      'Lead, ticket and invoice dashboard widgets',
      'Helpdesk, quotes, forms and the automation builder available as add-ons',
      'Email sync, WhatsApp and smart segments available as add-ons',
    ],
    limits: [
      { label: 'Users', value: 'Up to 5' },
      { label: 'Pipelines', value: 'Unlimited' },
      { label: 'Custom fields', value: 'Included' },
      { label: 'Support', value: 'Email' },
    ],
  },
  {
    id: 'pro',
    name: 'Business',
    price: '$79',
    period: 'per workspace / month',
    featured: true,
    pitch: 'For revenue teams that want quote to cash, project management and access to the AI and analytics add-ons.',
    cta: { label: 'Sign up, then upgrade', href: '/auth/signup' },
    includes: [
      'Everything in Pro, for up to 25 users',
      'Invoices, orders, contracts and subscriptions',
      'Project management with milestones',
      'CSAT surveys and a branded customer portal',
      'AI assistant and lead warming available as add-ons',
      'Report builder, forecasting and calculated fields available as add-ons',
      'Industry blueprints and the compliance suite available as add-ons',
      'Every Pro add-on, at the same price',
    ],
    limits: [
      { label: 'Users', value: 'Up to 25' },
      { label: 'AI assistant', value: 'Add-on' },
      { label: 'Automations', value: 'Within plan allowance' },
      { label: 'Support', value: 'Priority' },
    ],
  },
  {
    id: 'enterprise',
    name: 'Enterprise',
    price: '$199',
    period: 'per workspace / month; annual billing available',
    pitch: 'For groups, agencies and regulated businesses that need every module and every control.',
    cta: { label: 'Talk to sales', href: '/contact' },
    includes: [
      'Every module included at no extra cost',
      'Multiple isolated workspaces under one account',
      'SSO with SAML and OpenID Connect',
      'Custom roles with record and field-level permissions',
      'White label: your logo and colours',
      'Territories, team hierarchy and approvals',
      'Automated backups, with restores run by our team on request',
      'Audit exports and IP allow-listing',
      'Dedicated onboarding, named contact and service-level agreement',
    ],
    limits: [
      { label: 'Workspaces', value: 'Multiple' },
      { label: 'Modules', value: 'All included' },
      { label: 'Deployment', value: 'Cloud or private' },
      { label: 'Support', value: 'SLA-backed' },
    ],
  },
];

/** Plan comparison matrix rendered on /pricing. */
export const PLAN_MATRIX: {
  group: string;
  rows: { label: string; free: string | boolean; starter: string | boolean; pro: string | boolean; enterprise: string | boolean }[];
}[] = [
  {
    group: 'Core CRM',
    rows: [
      { label: 'Contacts, companies, deals, tasks', free: true, starter: true, pro: true, enterprise: true },
      { label: 'Pipelines', free: 'Unlimited', starter: 'Unlimited', pro: 'Unlimited', enterprise: 'Unlimited' },
      { label: 'Kanban and table views', free: true, starter: true, pro: true, enterprise: true },
      { label: 'Leads with scoring and routing', free: false, starter: 'Add-on', pro: 'Add-on', enterprise: true },
      { label: 'Custom fields and picklists', free: false, starter: true, pro: true, enterprise: true },
      { label: 'Saved views and advanced search', free: true, starter: true, pro: true, enterprise: true },
      { label: 'Import, export and recoverable trash', free: true, starter: true, pro: true, enterprise: true },
    ],
  },
  {
    group: 'AI',
    rows: [
      { label: 'AI email drafting', free: false, starter: false, pro: 'Add-on', enterprise: true },
      { label: 'Lead scoring and deal prediction', free: false, starter: false, pro: 'Add-on', enterprise: true },
      { label: 'Summarisation and sentiment', free: false, starter: false, pro: 'Add-on', enterprise: true },
      { label: 'At-risk and churn detection', free: false, starter: false, pro: 'Add-on', enterprise: true },
      { label: 'Bring your own provider key', free: false, starter: false, pro: 'Add-on', enterprise: true },
      { label: 'AI credit budgets and usage logs', free: false, starter: false, pro: 'Add-on', enterprise: true },
    ],
  },
  {
    group: 'Automation',
    rows: [
      { label: 'One-click starter automations', free: true, starter: true, pro: true, enterprise: true },
      { label: 'Visual workflow builder', free: false, starter: 'Add-on', pro: 'Add-on', enterprise: true },
      { label: 'Conditional branching and delays', free: false, starter: 'Add-on', pro: 'Add-on', enterprise: true },
      { label: 'Email sequences', free: false, starter: 'Add-on', pro: 'Add-on', enterprise: true },
      { label: 'Lead warming with reply intent', free: false, starter: false, pro: 'Add-on', enterprise: true },
      { label: 'Webhooks with retries and dead-letter replay', free: 'Limited', starter: true, pro: true, enterprise: true },
    ],
  },
  {
    group: 'Conversations',
    rows: [
      { label: 'Email send, template and track', free: true, starter: true, pro: true, enterprise: true },
      { label: 'Gmail and Outlook mailbox sync (read and log)', free: false, starter: 'Add-on', pro: 'Add-on', enterprise: true },
      { label: 'WhatsApp Business messaging', free: false, starter: 'Add-on', pro: 'Add-on', enterprise: true },
      { label: 'SMS and live chat', free: false, starter: 'Add-on', pro: 'Add-on', enterprise: true },
      { label: 'Forms builder and embeddable forms', free: false, starter: 'Add-on', pro: 'Add-on', enterprise: true },
      { label: 'Sending-domain warmup', free: false, starter: false, pro: true, enterprise: true },
    ],
  },
  {
    group: 'Revenue operations',
    rows: [
      { label: 'Quotes and proposals (print-ready)', free: false, starter: 'Add-on', pro: 'Add-on', enterprise: true },
      { label: 'Public offer links with accept and decline', free: false, starter: true, pro: true, enterprise: true },
      { label: 'Invoices, orders and manual payment tracking', free: false, starter: false, pro: true, enterprise: true },
      { label: 'Contracts, subscriptions and renewals', free: false, starter: false, pro: true, enterprise: true },
      { label: 'E-signature', free: false, starter: false, pro: 'Add-on', enterprise: true },
      { label: 'Multi-currency and tax rules', free: false, starter: false, pro: 'Add-on', enterprise: true },
    ],
  },
  {
    group: 'Support',
    rows: [
      { label: 'Tickets with notes and assignment', free: false, starter: 'Add-on', pro: 'Add-on', enterprise: true },
      { label: 'SLA policies and breach alerts', free: false, starter: 'Add-on', pro: 'Add-on', enterprise: true },
      { label: 'CSAT surveys', free: false, starter: false, pro: true, enterprise: true },
      { label: 'Knowledge base', free: false, starter: true, pro: true, enterprise: true },
      { label: 'Branded customer portal', free: false, starter: false, pro: true, enterprise: true },
    ],
  },
  {
    group: 'Analytics',
    rows: [
      { label: 'Core dashboard widgets', free: true, starter: true, pro: true, enterprise: true },
      { label: 'Custom report builder', free: false, starter: false, pro: 'Add-on', enterprise: true },
      { label: 'Scheduled report delivery', free: false, starter: false, pro: 'Add-on', enterprise: true },
      { label: 'Revenue forecasting', free: false, starter: false, pro: 'Add-on', enterprise: true },
      { label: 'Team performance and leaderboards', free: false, starter: false, pro: 'Add-on', enterprise: true },
      { label: 'Calculated fields', free: false, starter: false, pro: 'Add-on', enterprise: true },
    ],
  },
  {
    group: 'Platform & security',
    rows: [
      { label: 'Two-factor authentication', free: true, starter: true, pro: true, enterprise: true },
      { label: 'Role-based access control', free: true, starter: true, pro: true, enterprise: true },
      { label: 'Custom roles, record and field permissions', free: false, starter: false, pro: true, enterprise: true },
      { label: 'SSO with SAML and OpenID Connect', free: false, starter: false, pro: false, enterprise: true },
      { label: 'Multiple isolated workspaces', free: false, starter: false, pro: false, enterprise: true },
      { label: 'White label branding (logo and colours)', free: false, starter: false, pro: 'Limited', enterprise: true },
      { label: 'Audit log and change history', free: false, starter: true, pro: true, enterprise: true },
      { label: 'Automated backups', free: false, starter: false, pro: true, enterprise: true },
      { label: 'GDPR requests and retention policies', free: false, starter: false, pro: 'Add-on', enterprise: true },
      { label: 'IP allow-listing', free: false, starter: false, pro: false, enterprise: true },
      { label: 'Full REST API', free: 'Limited', starter: true, pro: true, enterprise: true },
    ],
  },
];

export const PRICING_FAQ: { q: string; a: string }[] = [
  {
    q: 'Do I have to buy every module?',
    a: 'No. NuCRM ships as 20 modules and you switch on the ones you need. Core CRM, the default dashboard and the starter automations are included on every plan, including Free. Everything else is either bundled with your plan or available as a per-workspace add-on. Enterprise includes every module.',
  },
  {
    q: 'What happens when the free trial ends?',
    a: 'Every new workspace starts with a 14-day free trial. When it ends, the workspace is locked: you can still reach settings and billing, but the rest of the app is unavailable until you choose a paid plan. Nothing is deleted, and your data is there again as soon as you upgrade.',
  },
  {
    q: 'Can I move from another CRM without losing history?',
    a: 'Yes. Import contacts, companies, deals, notes and activities from CSV or over the API, map your fields to ours, and keep timestamps and ownership intact. Custom fields can be created during the import so nothing gets flattened into a notes field.',
  },
  {
    q: 'Is there a per-record or per-contact charge?',
    a: 'No. Pricing is per workspace, plus any add-on modules you switch on. Each plan carries a user and record allowance, and usage is visible in the workspace. There are no overage charges.',
  },
  {
    q: 'How does AI billing work?',
    a: 'The AI assistant is an add-on on Business and is included on Enterprise. It needs a provider key: add your own, or use a platform key if one has been set up for your workspace. Usage is logged per workspace, by user and feature.',
  },
  {
    q: 'Do you support single sign-on?',
    a: 'SAML and OpenID Connect single sign-on, session revocation, login policies and IP allow-listing are all part of Enterprise. Two-factor authentication is available on every plan.',
  },
  {
    q: 'Can one account run several brands or clients?',
    a: 'Yes. Enterprise supports multiple isolated workspaces under one account, each with its own data separation, users and branding. It is the reason agencies and groups pick NuCRM.',
  },
  {
    q: 'What does support actually look like?',
    a: 'Free is community-supported. Pro gets email support, Business gets priority response, and Enterprise gets a named contact, onboarding assistance and a contractual service-level agreement.',
  },
];
