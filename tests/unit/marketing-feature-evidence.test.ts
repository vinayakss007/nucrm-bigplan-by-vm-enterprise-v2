/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Every capability named on /features (FEATURE_CATALOG) must be backed by shipped code.
 * Each claim maps to evidence paths that must exist in the repo (a page, an API route,
 * a library module or a schema file). `checks` additionally pin a specific phrase in the
 * claim to a fact in the source. A new catalogue row with no entry here fails the suite.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FEATURE_CATALOG } from '@/lib/marketing/features/catalog';

const ROOT = process.cwd();
const has = (p: string) => existsSync(join(ROOT, p));
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

type Evidence = { paths: string[]; checks?: { file: string; pattern: RegExp; why: string }[] };

const T = (p: string) => `app/tenant/${p}`;
const A = (p: string) => `app/api/tenant/${p}`;

const EVIDENCE: Record<string, Evidence> = {
  // Core CRM
  Contacts: { paths: [T('contacts'), A('contacts'), A('import'), A('export')] },
  Companies: { paths: [T('companies'), A('companies'), A('hierarchy')] },
  Deals: { paths: [T('deals'), A('deals'), A('pipelines')] },
  Leads: { paths: [T('leads'), A('leads'), A('assignment-rules')] },
  Tasks: { paths: [T('tasks'), A('tasks')] },
  'Calendar & meetings': { paths: [T('calendar'), T('meetings'), A('calendar-sync'), A('meetings')] },
  'Activities & notes': { paths: [T('activities'), A('activities'), A('notes')] },
  'Follow-ups': { paths: [T('follow-ups'), A('follow-ups')] },
  Segments: { paths: [T('segments'), A('segments')] },
  'Search & data explorer': { paths: [T('search'), T('data-explorer'), A('search'), A('data-explorer'), A('views')] },

  // Sales, billing & documents
  Quotes: { paths: [T('quotes'), A('quotes'), A('approvals')] },
  Offers: { paths: [T('offers'), A('offers'), 'lib/offers.ts'] },
  Invoices: { paths: [T('invoices'), A('invoices')] },
  Orders: { paths: [T('orders'), A('orders')] },
  Contracts: { paths: [T('contracts'), A('contracts')] },
  Subscriptions: { paths: [T('subscriptions'), A('subscriptions')] },
  'Products & price books': { paths: [T('products'), A('products')] },
  'Tax & currency': { paths: [A('tax'), A('currency'), 'lib/tax', 'lib/currency.ts', T('settings/tax')] },
  'E-signature': { paths: [T('esignature'), A('esignature'), 'drizzle/schema/esignature.ts'] },
  Documents: { paths: [T('documents'), A('documents'), 'drizzle/schema/documents.ts'] },

  // AI
  'Email drafting': { paths: [A('ai/email-draft')] },
  'Content generation': { paths: [T('ai'), A('ai')] },
  'Lead scoring': { paths: ['lib/lead-scoring', T('settings/lead-scoring')] },
  'Sentiment analysis': { paths: [A('ai')] },
  Summarisation: { paths: [A('ai')] },
  'At-risk detection': { paths: [T('settings/at-risk-rules')] },
  'Activity insights': { paths: [A('next-actions'), 'lib/next-actions'] },
  'Credits & governance': { paths: [A('ai-keys'), T('settings/ai-templates'), T('settings/ai-providers'), T('settings/ai-activity')] },

  // Automation
  'Visual workflow builder': { paths: [T('workflows'), A('workflows')] },
  'Event triggers': { paths: ['lib/automation', A('automation')] },
  'Email sequences': { paths: [T('sequences'), A('sequences')] },
  'Assignment rules': { paths: [A('assignment-rules'), T('settings/assignment-rules'), 'lib/assignment.ts'] },
  'Lead warming': { paths: [A('lead-warming'), 'lib/lead-warming', 'drizzle/schema/lead-warming.ts'] },
  Approvals: { paths: [T('approvals'), A('approvals')] },
  Webhooks: { paths: [A('webhooks'), A('webhooks/dlq'), A('webhooks/retry'), A('webhooks/logs'), 'app/api/webhooks/inbound'] },
  'Scheduled jobs': { paths: ['lib/cron', 'app/api/cron', 'worker.ts'] },

  // Communication
  Email: { paths: [T('emails'), A('email'), A('email-warmup'), 'app/api/track/open', 'app/api/track/click'] },
  WhatsApp: { paths: [T('whatsapp'), A('whatsapp'), 'app/api/webhooks/whatsapp'] },
  SMS: { paths: [T('sms'), A('sms'), 'app/api/webhooks/twilio', 'lib/sms.ts'] },
  'Live chat': { paths: [T('chat'), A('chat'), 'app/api/embed/chat.js'] },
  Calls: { paths: [T('calls'), A('calls')] },
  Forms: { paths: [T('forms'), A('forms'), 'app/api/embed/form.js', 'app/api/forms'] },
  'Visitor tracking': { paths: [T('visitors'), A('visitors'), 'public/visitor-tracker.js'] },
  Notifications: { paths: [T('notifications'), A('notifications'), A('notification-prefs'), A('notifications/stream')] },

  // Support
  Tickets: { paths: [T('tickets'), A('tickets')] },
  'SLA management': { paths: [A('sla'), T('settings/sla'), 'lib/sla.ts'] },
  CSAT: { paths: [A('csat'), T('settings/csat')] },
  'Knowledge base': { paths: [T('kb'), A('kb')] },
  'Canned responses': { paths: [A('canned-responses'), T('settings/canned-responses')] },
  'Customer portal': { paths: ['app/portal', A('portal'), T('settings/portal'), 'lib/portal-auth.ts'] },

  // Analytics
  'Report builder': { paths: [T('reports/builder'), A('reports')] },
  Dashboards: { paths: [T('dashboard'), A('dashboard')] },
  'Scheduled reports': { paths: [T('reports/scheduled')] },
  Forecasting: { paths: [T('analytics/forecast'), 'lib/forecast.ts'] },
  'Team performance': { paths: [T('reports/team-performance')] },
  'Email analytics': { paths: [T('analytics/email')] },
  'Calculated fields': { paths: ['lib/formula'] },

  // Platform
  'Multi-workspace': { paths: ['lib/tenants', 'lib/tenant', 'drizzle/schema/core.ts'] },
  'Roles & permissions': { paths: [A('roles'), A('rbac'), A('permissions'), T('settings/roles'), T('settings/rbac')] },
  'Custom fields & pipelines': { paths: [A('custom-fields'), A('pipelines'), T('settings/custom-fields'), T('settings/picklists'), T('settings/pipelines')] },
  'Industry blueprints': {
    paths: [A('industry-templates'), T('settings/industry-templates'), 'lib/modules/industry-templates.ts'],
  },
  'Audit & history': { paths: [A('audit'), A('history'), T('settings/audit'), 'lib/history.ts', 'lib/audit'] },
  'Backup & restore': { paths: [A('backup'), T('settings/backup'), 'lib/restore', 'lib/backups', A('trash'), T('trash')] },
  'Usage & limits': { paths: [A('usage-status'), T('settings/usage'), 'lib/usage'] },
  'White label': { paths: [A('branding'), T('settings/branding'), 'lib/branding.ts'] },
  Authentication: { paths: [A('2fa'), T('settings/login-policy'), 'app/api/auth', 'app/auth'] },
  'Single sign-on': {
    paths: [A('sso'), T('settings/sso'), 'app/api/auth/sso', 'app/api/scim'],
    checks: [
      { file: 'app/tenant/settings/sso/page.tsx', pattern: /saml/i, why: 'SAML provider option' },
      { file: 'app/tenant/settings/sso/page.tsx', pattern: /oidc|openid/i, why: 'OpenID Connect provider option' },
    ],
  },
  'Access control': { paths: ['lib/security/brute-force.ts', 'lib/ip-whitelist.ts', T('settings/sessions')] },
  'Data protection': { paths: ['lib/field-encryption.ts', 'lib/sanitize.ts', 'lib/dlp.ts'] },
  Compliance: { paths: ['lib/compliance/gdpr.ts', 'lib/compliance/soc2.ts', A('compliance'), T('settings/compliance')] },
  Monitoring: { paths: ['lib/rate-limit.ts', 'lib/metrics.ts', 'sentry.server.config.ts'] },

  // Integrations & developer
  'Integration engine': { paths: [T('integrations'), A('integrations'), 'lib/integrations/registry.ts', 'lib/plugins/engine.ts'] },
  'Built-in connectors': { paths: ['lib/integrations/providers', 'lib/stripe.ts', 'lib/razorpay.ts', 'lib/telegram-admin.ts'] },
  'REST API': { paths: ['app/api/v1', 'app/api/openapi', 'app/api-docs'] },
  'OAuth 2.0': { paths: [A('oauth-clients'), T('settings/oauth-clients'), 'lib/plugins/oauth.ts'] },
  'Module SDK': { paths: ['lib/sdk', 'lib/modules/sdk', 'lib/modules/registry.ts'] },
  'Embeddable widgets': { paths: ['app/api/embed/chat.js', 'app/api/embed/form.js'] },

  // Experience
  'Command palette': { paths: ['components/shared/command-palette.tsx'] },
  'Keyboard shortcuts': { paths: ['components/shared/use-hotkeys.ts', 'lib/use-keyboard.ts'] },
  'Inline editing': { paths: ['components/ui/inline-edit.tsx'] },
  Undo: {
    paths: ['lib/undo.tsx', 'lib/use-delete-with-undo.tsx'],
    checks: [{ file: 'lib/undo.tsx', pattern: /10\s*s|10000|10_000|10\s*\*\s*1000/i, why: 'ten-second window' }],
  },
  'Dark mode': {
    paths: ['components/shared/theme-provider.tsx'],
    checks: [{ file: 'components/tenant/layout/header.tsx', pattern: /resolvedTheme/, why: 'manual toggle in header' }],
  },
  'Mobile & offline': {
    paths: ['public/manifest.json', 'public/sw.js', 'components/ui/bottom-sheet.tsx', 'components/ui/swipeable.tsx', 'components/ui/pull-to-refresh.tsx', 'app/offline'],
  },
  Accessibility: {
    paths: ['components/ui/skip-link.tsx', 'lib/a11y.ts'],
    checks: [
      { file: 'app/globals.css', pattern: /prefers-reduced-motion/, why: 'reduced motion' },
      { file: 'app/globals.css', pattern: /data-high-contrast|prefers-contrast/, why: 'high contrast' },
    ],
  },
  Localisation: { paths: ['lib/i18n/index.ts', 'lib/i18n/provider.tsx', 'components/ui/language-switcher.tsx', T('settings/localization')] },
};

const rows = FEATURE_CATALOG.flatMap((g) => g.rows.map((r) => ({ group: g.group, ...r })));

describe('marketing feature claims are backed by shipped code', () => {
  it('has an evidence entry for every catalogue row and no orphans', () => {
    const names = new Set(rows.map((r) => r.name));
    expect(rows.filter((r) => !EVIDENCE[r.name]).map((r) => r.name)).toEqual([]);
    expect(Object.keys(EVIDENCE).filter((k) => !names.has(k))).toEqual([]);
  });

  for (const [name, ev] of Object.entries(EVIDENCE)) {
    it(`${name}: evidence exists`, () => {
      const missing = ev.paths.filter((p) => !has(p));
      expect(missing, `missing evidence for "${name}"`).toEqual([]);
      for (const c of ev.checks ?? []) {
        expect(read(c.file), `${name}: ${c.why} (${c.file})`).toMatch(c.pattern);
      }
    });
  }

  it('13 industry blueprints are actually defined', () => {
    const src = read('lib/modules/industry-templates.ts');
    const ids = src.match(/^\s{2,4}id:\s*['"][a-z0-9_-]+['"]/gm) ?? [];
    expect(ids.length).toBeGreaterThanOrEqual(13);
  });
});
