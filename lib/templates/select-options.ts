/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Options for the builtin industry templates' select fields.
 *
 * The seeded templates (migration 0128) declare 12 select fields with no
 * options at all, so every new industry workspace got dropdowns with nothing to
 * pick (2026-12-31 multi-user sim, 10 of 13 templates), and Settings refuses to
 * save a select field without options. A blueprint's own `options` win; these
 * fill the gap until the template rows carry them. Admins can edit them in
 * Settings > Custom fields.
 */
const DEFAULT_SELECT_OPTIONS: Record<string, string[]> = {
  'deal.financing_type': ['Cash', 'Finance', 'Lease', 'Trade-in'],
  'contact.customer_tier': ['Bronze', 'Silver', 'Gold', 'Platinum'],
  'contact.program': ['Short course', 'Certificate', 'Diploma', 'Undergraduate', 'Postgraduate'],
  'deal.investment_type': ['Equities', 'Bonds', 'Mutual funds', 'Retirement', 'Real estate', 'Insurance'],
  'contact.risk_profile': ['Conservative', 'Moderate', 'Balanced', 'Growth', 'Aggressive'],
  'contact.membership_type': ['Drop-in', 'Class pack', 'Monthly', 'Quarterly', 'Annual'],
  'deal.treatment_type': ['Consultation', 'Diagnostic', 'Procedure', 'Therapy', 'Follow-up'],
  'contact.coverage_type': ['Auto', 'Home', 'Life', 'Health', 'Business', 'Travel'],
  'deal.practice_area': ['Corporate', 'Litigation', 'Family', 'Real estate', 'Employment', 'Immigration', 'Criminal', 'Intellectual property'],
  'contact.buying_timeframe': ['Immediately', '1-3 months', '3-6 months', '6-12 months', '12+ months'],
  'deal.property_type': ['House', 'Apartment', 'Condo', 'Townhouse', 'Land', 'Commercial'],
  'company.sub_plan': ['Free', 'Starter', 'Pro', 'Business', 'Enterprise'],
};

/** Options to store for a template field: its own, else the builtin default, else none. */
export function templateFieldOptions(field: { entity: string; key: string; type: string; options?: unknown }): string[] | undefined {
  if (field.type !== 'select' && field.type !== 'multiselect') return undefined;
  const own = Array.isArray(field.options) ? field.options.filter((o): o is string => typeof o === 'string' && o.trim() !== '') : [];
  if (own.length > 0) return own;
  return DEFAULT_SELECT_OPTIONS[`${field.entity}.${field.key}`];
}
