/* eslint-disable */
/**
 * NuCRM Development Seed Script (Orchestrator)
 *
 * Populates a local PostgreSQL database with comprehensive test data
 * for development. This script is idempotent and safe to run multiple times.
 *
 * #2628 — two guarantees make that true on an RLS-migrated database:
 *   - ONE transaction: cleanup and inserts share a single COMMIT/ROLLBACK,
 *     so a failure mid-way leaves the previous data intact instead of a
 *     half-wiped workspace.
 *   - ONE RLS context: the connection carries app.is_super_admin plus the
 *     demo tenant/user GUCs, so cleanup DELETEs actually match rows and the
 *     first INSERT is not rejected with 42501.
 * Rows whose tables have no DELETE policy (tenants, roles) are upserted
 * rather than deleted-and-reinserted.
 *
 * Domain-specific seed logic is extracted into scripts/seed/ modules:
 *   - seed/companies.ts  -- 30 companies across industries
 *   - seed/contacts.ts   -- 55 contacts with varied profiles
 *   - seed/deals.ts      -- 35 deals across two pipelines
 *
 * This file remains the orchestrator that imports and runs each module.
 *
 * Usage:
 *   npx tsx scripts/seed-dev.ts
 *   npm run seed:dev
 *
 * Requirements (#3281 — read this, the old list was the wrong two signals):
 *   - .env.local with DATABASE_URL set
 *   - PostgreSQL running with migrations applied
 *   - SEED_PASSWORD set to a password you own, that satisfies the app's own policy
 *     (lib/auth/session.ts:38-46). There is no committed default and the value is
 *     never echoed.
 *   - the TARGET DATABASE must be empty or carry only this script's own fixtures.
 *     That is decided from the data (scripts/seed/contents.ts), not from NODE_ENV or
 *     the hostname, because a production VM satisfies both of those: `.env.example`
 *     ships NODE_ENV=development and the launch runbook puts the data tier on
 *     127.0.0.1. SEED_ALLOW_POPULATED=true overrides it, on purpose.
 */

import dotenv from 'dotenv';
import path from 'path';

// Load .env.local
dotenv.config({ path: path.resolve(__dirname, '..', '.env.local') });

// Production guard
if (process.env.NODE_ENV === 'production') {
  console.error('\x1b[31m[ERROR] Cannot run seed script in production!\x1b[0m');
  process.exit(1);
}

// Safety check: only allow local database connections
const dbUrl = process.env.DATABASE_URL || '';
const isLocalDb = /localhost|127\.0\.0\.1|::1/.test(dbUrl);
if (dbUrl && !isLocalDb) {
  console.error('\x1b[31m[ERROR] DATABASE_URL does not point to localhost!\x1b[0m');
  console.error('This seed script is for local development only.');
  console.error('Set DATABASE_URL to a localhost connection or set SEED_ALLOW_REMOTE=true to override.');
  if (process.env.SEED_ALLOW_REMOTE !== 'true') {
    process.exit(1);
  }
}

// Both guards above are kept, and neither is the answer (#3281): `.env.example`
// ships NODE_ENV=development and the host install copies that template, while
// deploy/LAUNCH_RUNBOOK.md §1 puts the production data tier on 127.0.0.1 — so on a
// real VM they both pass. What actually decides whether this run is safe is the
// CONTENTS of the target database, read below inside the RLS context, and the
// credential, resolved now: a missing or policy-violating password must fail before
// a connection is opened, because the account this script writes is the platform
// bypass role (`is_super_admin` → the `app.is_super_admin` GUC → RLS does not apply).
const credential = resolveSeedPassword(process.env);
if (credential.error) {
  console.error(`\x1b[31m[ERROR] ${credential.error}\x1b[0m`);
  process.exit(1);
}
const seedPassword = credential.password as string;

import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { pgSslConfig } from '../lib/db/ssl-config';
import { sql } from 'drizzle-orm';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import * as schema from '../drizzle/schema';
// `documents` is re-exported from both schema/documents and schema/files
// (the latter is `storage_documents`); import the document-management table
// explicitly under an alias so there is no ambiguity. (#4308)
import { documents as documentRows } from '../drizzle/schema/documents';
import { seedCompanies, seedContacts, seedDeals } from './seed';
import { resolveSeedPassword, probeCounts, classify, refusal, formatVerdict } from './seed';

// ============================================================================
// FIXED UUIDs (for deterministic relationships)
// ============================================================================

const IDS = {
  tenant: '10000000-0000-0000-0000-000000000001',
  users: {
    admin: '20000000-0000-0000-0000-000000000001',
    manager: '20000000-0000-0000-0000-000000000002',
    rep1: '20000000-0000-0000-0000-000000000003',
    rep2: '20000000-0000-0000-0000-000000000004',
  },
  roles: {
    superAdmin: '30000000-0000-0000-0000-000000000001',
    admin: '30000000-0000-0000-0000-000000000002',
    salesRep: '30000000-0000-0000-0000-000000000003',
    member: '30000000-0000-0000-0000-000000000004',
  },
  pipelines: {
    sales: '40000000-0000-0000-0000-000000000001',
    enterprise: '40000000-0000-0000-0000-000000000002',
  },
  stages: {
    // Sales pipeline
    lead: '50000000-0000-0000-0000-000000000001',
    qualified: '50000000-0000-0000-0000-000000000002',
    proposal: '50000000-0000-0000-0000-000000000003',
    negotiation: '50000000-0000-0000-0000-000000000004',
    closedWon: '50000000-0000-0000-0000-000000000005',
    closedLost: '50000000-0000-0000-0000-000000000006',
    // Enterprise pipeline
    discovery: '50000000-0000-0000-0000-000000000011',
    evaluation: '50000000-0000-0000-0000-000000000012',
    poc: '50000000-0000-0000-0000-000000000013',
    contract: '50000000-0000-0000-0000-000000000014',
    entWon: '50000000-0000-0000-0000-000000000015',
    entLost: '50000000-0000-0000-0000-000000000016',
  },
  companies: Array.from({ length: 30 }, (_, i) =>
    `60000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}`
  ),
  contacts: Array.from({ length: 55 }, (_, i) =>
    `70000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}`
  ),
  leads: Array.from({ length: 25 }, (_, i) =>
    `71000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}`
  ),
  deals: Array.from({ length: 35 }, (_, i) =>
    `80000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}`
  ),
  tasks: Array.from({ length: 18 }, (_, i) =>
    `81000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}`
  ),
  tickets: Array.from({ length: 12 }, (_, i) =>
    `82000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}`
  ),
  products: Array.from({ length: 6 }, (_, i) =>
    `83000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}`
  ),
  quotes: Array.from({ length: 5 }, (_, i) =>
    `84000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}`
  ),
  forms: Array.from({ length: 3 }, (_, i) =>
    `85000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}`
  ),
  sequences: {
    onboarding: '86000000-0000-0000-0000-000000000001',
    reengagement: '86000000-0000-0000-0000-000000000002',
  },
  webhooks: {
    wh1: '87000000-0000-0000-0000-000000000001',
    wh2: '87000000-0000-0000-0000-000000000002',
  },
  automations: {
    auto1: '88000000-0000-0000-0000-000000000001',
    auto2: '88000000-0000-0000-0000-000000000002',
  },
  plugins: {
    slack: '89000000-0000-0000-0000-000000000001',
    zapier: '89000000-0000-0000-0000-000000000002',
  },
  apiKey: '8A000000-0000-0000-0000-000000000001',

  // #4308 — demo data for modules the seed previously left empty.
  services: Array.from({ length: 4 }, (_, i) =>
    `8B000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}`
  ),
  invoices: Array.from({ length: 3 }, (_, i) =>
    `8C000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}`
  ),
  contracts: Array.from({ length: 2 }, (_, i) =>
    `8D000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}`
  ),
  projects: Array.from({ length: 2 }, (_, i) =>
    `8E000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}`
  ),
  documents: Array.from({ length: 3 }, (_, i) =>
    `8F000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}`
  ),
  segments: Array.from({ length: 3 }, (_, i) =>
    `90000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}`
  ),
  kbCategories: Array.from({ length: 2 }, (_, i) =>
    `91000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}`
  ),
  kbArticles: Array.from({ length: 4 }, (_, i) =>
    `92000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}`
  ),
  meetings: Array.from({ length: 3 }, (_, i) =>
    `93000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}`
  ),
};

// ============================================================================
// HELPERS
// ============================================================================

const log = (emoji: string, msg: string) => console.log(`${emoji}  ${msg}`);
const logSection = (msg: string) => console.log(`\n\x1b[36m━━━ ${msg} ━━━\x1b[0m`);
const logDone = (table: string, count: number) =>
  console.log(`  \x1b[32m✓\x1b[0m ${table} (${count} rows)`);

function randomItem<T>(arr: T[]): T {
  if (arr.length === 0) {
    throw new Error('randomItem called with empty array');
  }
  const item = arr[Math.floor(Math.random() * arr.length)];
  if (item === undefined) {
    throw new Error('randomItem encountered undefined item');
  }
  return item;
}

function futureDate(daysAhead: number): Date {
  const d = new Date();
  d.setDate(d.getDate() + daysAhead);
  return d;
}

function pastDate(daysAgo: number): Date {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  return d;
}

// #2628 — hoisted so the seed can write plans BEFORE tenants: tenants.plan_id
// references plans, and the old end-of-script ordering only worked on a
// database someone had already seeded.
const PLAN_ROWS = [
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
    name: 'Starter',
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
    name: 'Professional',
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


// ============================================================================
// MAIN SEED FUNCTION
// ============================================================================

async function main() {
  console.log('\x1b[35m');
  console.log('╔══════════════════════════════════════════════════╗');
  console.log('║        NuCRM Development Seed Script            ║');
  console.log('╚══════════════════════════════════════════════════╝');
  console.log('\x1b[0m');

  if (!process.env.DATABASE_URL) {
    console.error('\x1b[31m[ERROR] DATABASE_URL not set. Create .env.local\x1b[0m');
    process.exit(1);
  }

  // #2628 — one pinned connection, one transaction, one RLS context. The pool
  // version ran with no GUCs at all: cleanup DELETEs matched zero rows, the
  // first INSERT aborted with 42501, and the deletes that HAD run stayed
  // committed — the issue's half-wiped workspace. SET LOCAL ties the context
  // to this transaction, so COMMIT/ROLLBACK ends it.
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1, ssl: pgSslConfig() });
  const client = await pool.connect();
  const db = drizzle(client, { schema });
  let failed = false;
  let seededApiKey: string | null = null;

  try {
    await client.query('BEGIN');
    // #4306: the cleanup below DELETEs audit_logs, which
    // audit_log_prevent_mutation() blocks unless app.allow_audit_purge='on'.
    // The seed already runs as super admin inside one transaction; the
    // trigger's own flag still applies to application code.
    await client.query(
      `SELECT set_config('app.is_super_admin', 'true', true),
              set_config('app.current_tenant', $1, true),
              set_config('app.current_user', $2, true),
              set_config('app.allow_audit_purge', 'on', true)`,
      [IDS.tenant, IDS.users.admin],
    );

    // #3281 — the guard that actually works: ask the database what is in it, and do
    // it with the bypass context already set. Counting as the bare app role under
    // FORCE RLS answers 0 for every table (#3280), which would report a populated
    // production database as EMPTY. Nothing has been written at this point, so a
    // refusal rolls back an empty transaction and changes no row.
    const verdict = classify(await probeCounts(client, IDS.tenant, Object.values(IDS.users)));
    log('🔎', formatVerdict(verdict));
    const blocked = refusal(verdict, process.env.SEED_ALLOW_POPULATED === 'true');
    if (blocked) throw new Error(blocked);

    // ========================================================================
    // PLANS — first, because tenants.plan_id references them
    // ========================================================================
    logSection('Seeding Plans');

    await db.insert(schema.plans).values(PLAN_ROWS).onConflictDoNothing();
    logDone('plans', PLAN_ROWS.length);

    // ========================================================================
    // CLEANUP - Delete existing seed data (idempotent)
    // ========================================================================
    logSection('Cleaning existing seed data');

    // Children before parents (FK order). Every fixed-ID table the seed writes
    // has to appear here: anything left over from a previous run either
    // crashes the next INSERT on a duplicate PK or silently accumulates a
    // second copy of the same rows (#2628).
    const CLEANUP_TABLES = [
      'quote_line_items', 'quotes', 'products',
      'automation_runs', 'automations',
      'sequence_steps', 'sequence_enrollments', 'sequences',
      // #4302: webhooks live in `integrations` (type='webhook') and their
      // deliveries in `webhook_queue`; the legacy `webhooks` /
      // `webhook_deliveries` pair is still cleaned so a re-run removes the
      // rows the old seed wrote.
      'webhook_queue', 'integrations',
      'webhook_deliveries', 'webhooks',
      'api_key_usage', 'api_keys',
      'ticket_replies', 'support_tickets',
      'plugin_execution_logs', 'custom_plugins',
      'form_submissions', 'forms',
      'tenant_modules',
      'email_log', 'email_templates',
      'custom_field_defs', 'tax_rates',
      'tasks', 'notifications', 'audit_logs', 'ai_activity', 'activities',
      'deals', 'deal_stages', 'pipelines',
      // #4308 — demo module tables; children before parents, and all before
      // contacts/companies which they reference.
      'invoice_line_items', 'invoices', 'contracts', 'projects', 'documents',
      'segments', 'kb_articles', 'kb_categories', 'meetings', 'services',
      'contacts', 'companies', 'leads',
    ];
    for (const table of CLEANUP_TABLES) {
      await db.execute(
        sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id = ${IDS.tenant}`
      );
    }
    // Rows keyed to the seeded people rather than to the tenant (sessions has
    // no tenant_id). The users themselves are upserted below, never deleted —
    // deleting them was the FK blocker that made the old cleanup abort.
    await db.execute(
      sql`DELETE FROM sessions WHERE user_id IN (${sql.join(
        Object.values(IDS.users).map((u) => sql`${u}`),
        sql`, `
      )})`
    );

    log('🧹', `Cleaned existing seed data (${CLEANUP_TABLES.length} tenant-scoped tables)`);

    // ========================================================================
    // USERS
    // ========================================================================
    logSection('Seeding Users');

    // #3281 — `password123` used to live here, in a public repository, hashed into a
    // platform super admin; `release.yml` then logged in with it as the release gate.
    // It is also 11 characters with no uppercase and no special, which
    // lib/auth/session.ts:38-46 rejects for any password change — the seeded account
    // could sign in but never be re-created with the same credential. The password now
    // comes from $SEED_PASSWORD and was validated before the connection opened.
    const passwordHash = await bcrypt.hash(seedPassword, 12);

    // #2628 — upsert, not delete+insert: users are the FK target of api_keys,
    // sessions, notifications and more, so deleting them was always the step
    // that blocked the old cleanup.
    await db.insert(schema.users).values([
      {
        id: IDS.users.admin,
        email: 'admin@test.com',
        passwordHash,
        fullName: 'Admin User',
        isSuperAdmin: true,
        emailVerified: true,
        timezone: 'America/New_York',
        lastTenantId: IDS.tenant,
        defaultTenantId: IDS.tenant,
      },
      {
        id: IDS.users.manager,
        email: 'manager@test.com',
        passwordHash,
        fullName: 'Sarah Manager',
        isSuperAdmin: false,
        emailVerified: true,
        timezone: 'America/Chicago',
        lastTenantId: IDS.tenant,
        defaultTenantId: IDS.tenant,
      },
      {
        id: IDS.users.rep1,
        email: 'rep1@test.com',
        passwordHash,
        fullName: 'Jake Sales',
        isSuperAdmin: false,
        emailVerified: true,
        timezone: 'America/Los_Angeles',
        lastTenantId: IDS.tenant,
        defaultTenantId: IDS.tenant,
      },
      {
        id: IDS.users.rep2,
        email: 'rep2@test.com',
        passwordHash,
        fullName: 'Mia Closer',
        isSuperAdmin: false,
        emailVerified: true,
        timezone: 'Europe/London',
        lastTenantId: IDS.tenant,
        defaultTenantId: IDS.tenant,
      },
    ]).onConflictDoUpdate({
      target: schema.users.id,
      set: {
        email: sql`excluded.email`,
        passwordHash: sql`excluded.password_hash`,
        fullName: sql`excluded.full_name`,
        timezone: sql`excluded.timezone`,
        isSuperAdmin: sql`excluded.is_super_admin`,
        emailVerified: sql`excluded.email_verified`,
        lastTenantId: sql`excluded.last_tenant_id`,
        defaultTenantId: sql`excluded.default_tenant_id`,
        deletedAt: null,
        updatedAt: new Date(),
      },
    });
    logDone('users', 4);

    // ========================================================================
    // TENANT
    // ========================================================================
    logSection('Seeding Tenant');

    await db.insert(schema.tenants).values({
      id: IDS.tenant,
      name: 'NuCRM Demo Workspace',
      slug: 'demo',
      status: 'active',
      planId: 'starter',
      ownerId: IDS.users.admin,
      primaryColor: '#7c3aed',
      billingEmail: 'billing@nucrm-demo.com',
      industry: 'Technology',
      companySize: '11-50',
      country: 'US',
    // #2628 — tenants has NO DELETE policy, so the old cleanup DELETE could
    // never remove this row: every re-run died on tenants_pkey regardless of
    // ordering. Upsert instead.
    }).onConflictDoUpdate({
      target: schema.tenants.id,
      set: {
        name: sql`excluded.name`,
        slug: sql`excluded.slug`,
        status: sql`excluded.status`,
        planId: sql`excluded.plan_id`,
        ownerId: sql`excluded.owner_id`,
        primaryColor: sql`excluded.primary_color`,
        billingEmail: sql`excluded.billing_email`,
        industry: sql`excluded.industry`,
        companySize: sql`excluded.company_size`,
        country: sql`excluded.country`,
        deletedAt: null,
        updatedAt: new Date(),
      },
    });
    logDone('tenants', 1);

    // ========================================================================
    // ROLES
    // ========================================================================
    // #2629: permissions MUST use the dotted-boolean vocabulary can() reads
    // (lib/auth/middleware.ts: ctx.permissions['deals.view'] === true, with
    // 'all' as the wildcard). Coarse strings like { deals: 'full' } were
    // silently ignored — seeded sales_rep/member roles 403'd on every API.
    logSection('Seeding Roles');

    await db.insert(schema.roles).values([
      {
        id: IDS.roles.superAdmin,
        tenantId: IDS.tenant,
        name: 'Super Admin',
        slug: 'super_admin',
        description: 'Full system access',
        isSystem: true,
        permissions: { 'all': true },
        sortOrder: 0,
      },
      {
        id: IDS.roles.admin,
        tenantId: IDS.tenant,
        name: 'Admin',
        slug: 'admin',
        description: 'Workspace admin access',
        isSystem: true,
        permissions: { 'all': true },
        sortOrder: 1,
      },
      {
        id: IDS.roles.salesRep,
        tenantId: IDS.tenant,
        name: 'Sales Rep',
        slug: 'sales_rep',
        description: 'Sales team member',
        isSystem: true,
        permissions: {
          'contacts.view': true, 'contacts.view_all': true, 'contacts.create': true, 'contacts.edit': true, 'contacts.assign': true,
          'companies.view': true, 'companies.create': true, 'companies.edit': true,
          'deals.view': true, 'deals.view_all': true, 'deals.create': true, 'deals.edit': true, 'deals.assign': true, 'deals.export': true, 'deals.import': true,
          'leads.view': true, 'leads.view_all': true, 'leads.create': true, 'leads.edit': true, 'leads.assign': true,
          'tasks.view': true, 'tasks.view_all': true, 'tasks.create': true, 'tasks.edit': true, 'tasks.assign': true,
          'reports.view': true, 'tickets.view': true, 'meetings.view': true, 'meetings.create': true, 'calendar.manage': true,
        },
        sortOrder: 2,
      },
      {
        id: IDS.roles.member,
        tenantId: IDS.tenant,
        name: 'Member',
        slug: 'member',
        description: 'Basic workspace member',
        isSystem: true,
        permissions: {
          'contacts.view': true, 'companies.view': true, 'deals.view': true,
          'leads.view': true, 'tasks.view': true, 'reports.view': true,
          'tickets.view': true, 'meetings.view': true,
        },
        sortOrder: 3,
      },
    // #2628 — roles has no DELETE policy either; upsert on the fixed seed id.
    ]).onConflictDoUpdate({
      target: schema.roles.id,
      set: {
        name: sql`excluded.name`,
        slug: sql`excluded.slug`,
        description: sql`excluded.description`,
        isSystem: sql`excluded.is_system`,
        permissions: sql`excluded.permissions`,
        sortOrder: sql`excluded.sort_order`,
        deletedAt: null,
        updatedAt: new Date(),
      },
    });
    logDone('roles', 4);

    // ========================================================================
    // TENANT MEMBERS
    // ========================================================================
    logSection('Seeding Tenant Members');

    await db.insert(schema.tenantMembers).values([
      { tenantId: IDS.tenant, userId: IDS.users.admin, roleId: IDS.roles.superAdmin, roleSlug: 'super_admin', status: 'active' },
      { tenantId: IDS.tenant, userId: IDS.users.manager, roleId: IDS.roles.admin, roleSlug: 'admin', status: 'active' },
      { tenantId: IDS.tenant, userId: IDS.users.rep1, roleId: IDS.roles.salesRep, roleSlug: 'sales_rep', status: 'active' },
      { tenantId: IDS.tenant, userId: IDS.users.rep2, roleId: IDS.roles.salesRep, roleSlug: 'sales_rep', status: 'active' },
    // (tenant_id, user_id) is unique *among live rows* (#3406), and requireAuth
    // resolves membership through these rows — a leftover pending row must be
    // re-activated. The predicate belongs in the conflict target: without
    // `targetWhere` Postgres cannot infer `idx_tenant_members_tenant_user_live`
    // and the upsert fails with 42P10.
    ]).onConflictDoUpdate({
      target: [schema.tenantMembers.tenantId, schema.tenantMembers.userId],
      targetWhere: sql`${schema.tenantMembers.deletedAt} IS NULL`,
      set: {
        roleId: sql`excluded.role_id`,
        roleSlug: sql`excluded.role_slug`,
        status: sql`excluded.status`,
        deletedAt: null,
        updatedAt: new Date(),
      },
    });
    logDone('tenant_members', 4);


    // ========================================================================
    // COMPANIES (30) - extracted to scripts/seed/companies.ts
    // ========================================================================
    await seedCompanies(db);

    // Import companiesData for use by leads seeding (companyName references)
    const { companiesData } = await import('./seed/companies');


    // ========================================================================
    // CONTACTS (55) - extracted to scripts/seed/contacts.ts
    // ========================================================================
    await seedContacts(db);

    // Import name arrays for leads seeding (references firstNames/lastNames)
    const { firstNames, lastNames } = await import('./seed/contacts');

    const userIds = Object.values(IDS.users);

    // ========================================================================
    // LEADS (25)
    // ========================================================================
    logSection('Seeding Leads');

    const leadStatusOptions = ['new', 'contacted', 'qualified', 'converted', 'rejected', 'unqualified'];
    const leadSources = ['website', 'referral', 'linkedin', 'cold_call', 'trade_show', 'webinar', 'partner'];

    const leadsValues = Array.from({ length: 25 }, (_, i) => ({
      id: IDS.leads[i]!,
      tenantId: IDS.tenant,
      firstName: firstNames[54 - i] || firstNames[i] || 'Lead',
      lastName: lastNames[54 - i] || lastNames[i] || 'Contact',
      email: `lead${i + 1}@example-${i % 10}.com`,
      phone: `+1${String(3000000000 + i * 1234567).slice(0, 10)}`,
      companyName: companiesData[(i + 15) % 30]?.name ?? 'Acme Corp',
      source: leadSources[i % leadSources.length] ?? 'website',
      leadStatus: leadStatusOptions[i % 6] ?? 'new',
      score: (i * 11 + 20) % 100,
      value: String((i + 1) * 5000),
      assignedTo: userIds[i % 4]!,
      tags: i % 3 === 0 ? ['hot', 'inbound'] : i % 3 === 1 ? ['cold'] : ['warm', 'referral'],
    }));

    await db.insert(schema.leads).values(leadsValues);
    logDone('leads', 25);

    // ========================================================================
    // PIPELINES & STAGES
    // ========================================================================
    logSection('Seeding Pipelines & Deal Stages');

    await db.insert(schema.pipelines).values([
      { id: IDS.pipelines.sales, tenantId: IDS.tenant, name: 'Sales Pipeline', description: 'Standard sales process', isDefault: true },
      { id: IDS.pipelines.enterprise, tenantId: IDS.tenant, name: 'Enterprise Pipeline', description: 'Enterprise deal flow' },
    ]);

    await db.insert(schema.dealStages).values([
      { id: IDS.stages.lead, tenantId: IDS.tenant, pipelineId: IDS.pipelines.sales, name: 'Lead', order: 1 },
      { id: IDS.stages.qualified, tenantId: IDS.tenant, pipelineId: IDS.pipelines.sales, name: 'Qualified', order: 2 },
      { id: IDS.stages.proposal, tenantId: IDS.tenant, pipelineId: IDS.pipelines.sales, name: 'Proposal', order: 3 },
      { id: IDS.stages.negotiation, tenantId: IDS.tenant, pipelineId: IDS.pipelines.sales, name: 'Negotiation', order: 4 },
      { id: IDS.stages.closedWon, tenantId: IDS.tenant, pipelineId: IDS.pipelines.sales, name: 'Closed Won', order: 5 },
      { id: IDS.stages.closedLost, tenantId: IDS.tenant, pipelineId: IDS.pipelines.sales, name: 'Closed Lost', order: 6 },
      { id: IDS.stages.discovery, tenantId: IDS.tenant, pipelineId: IDS.pipelines.enterprise, name: 'Discovery', order: 1 },
      { id: IDS.stages.evaluation, tenantId: IDS.tenant, pipelineId: IDS.pipelines.enterprise, name: 'Evaluation', order: 2 },
      { id: IDS.stages.poc, tenantId: IDS.tenant, pipelineId: IDS.pipelines.enterprise, name: 'POC', order: 3 },
      { id: IDS.stages.contract, tenantId: IDS.tenant, pipelineId: IDS.pipelines.enterprise, name: 'Contract', order: 4 },
      { id: IDS.stages.entWon, tenantId: IDS.tenant, pipelineId: IDS.pipelines.enterprise, name: 'Won', order: 5 },
      { id: IDS.stages.entLost, tenantId: IDS.tenant, pipelineId: IDS.pipelines.enterprise, name: 'Lost', order: 6 },
    ]);
    logDone('pipelines', 2);
    logDone('deal_stages', 12);


    // ========================================================================
    // DEALS (35) - extracted to scripts/seed/deals.ts
    // ========================================================================
    await seedDeals(db);

    // ========================================================================
    // TASKS (18)
    // ========================================================================
    logSection('Seeding Tasks');

    const taskPriorities = ['low', 'medium', 'high', 'urgent'] as const;
    const taskStatuses = ['pending', 'completed', 'cancelled'] as const;
    const taskTitles = [
      'Follow up with client', 'Send proposal', 'Schedule demo', 'Review contract',
      'Update CRM records', 'Prepare presentation', 'Call back lead', 'Send invoice',
      'Onboard new customer', 'Write case study', 'Team sync meeting', 'Pipeline review',
      'Qualify new leads', 'Set up integration', 'Train new rep', 'Renew subscription',
      'Negotiate terms', 'Close Q4 deals',
    ];

    const tasksValues = Array.from({ length: 18 }, (_, i) => ({
      id: IDS.tasks[i]!,
      tenantId: IDS.tenant,
      title: taskTitles[i] ?? 'Task',
      description: `Task details for: ${taskTitles[i] ?? 'Task'}`,
      priority: taskPriorities[i % 4] ?? 'medium',
      status: taskStatuses[i % 3] ?? 'pending',
      dueDate: i % 2 === 0 ? futureDate(i + 1) : pastDate(i),
      completed: taskStatuses[i % 3] === 'completed',
      completedAt: taskStatuses[i % 3] === 'completed' ? pastDate(1) : null,
      contactId: IDS.contacts[i % 55]!,
      dealId: IDS.deals[i % 35]!,
      assignedTo: userIds[i % 4]!,
    }));

    await db.insert(schema.tasks).values(tasksValues);
    logDone('tasks', 18);

    // ========================================================================
    // SUPPORT TICKETS (12) + REPLIES
    // ========================================================================
    logSection('Seeding Support Tickets');

    const ticketStatuses = ['open', 'in_progress', 'resolved', 'closed'] as const;
    const ticketPriorities = ['low', 'medium', 'high', 'urgent'] as const;
    const ticketCategories = ['general', 'billing', 'technical', 'feature_request'];
    const ticketSubjects = [
      'Cannot export contacts', 'Billing discrepancy', 'API rate limit reached',
      'Feature request: Bulk email', 'Login issues after update', 'Dashboard not loading',
      'Integration with Slack broken', 'Need help with automation', 'Custom field not saving',
      'Report generation timeout', 'Mobile app crash', 'Permission issue for team member',
    ];

    const ticketsValues = Array.from({ length: 12 }, (_, i) => ({
      id: IDS.tickets[i]!,
      tenantId: IDS.tenant,
      contactId: IDS.contacts[i % 55]!,
      subject: ticketSubjects[i] ?? 'Support Ticket',
      body: `Detailed description for ticket: ${ticketSubjects[i] ?? 'Support Ticket'}. This needs attention.`,
      status: ticketStatuses[i % 4] ?? 'open',
      priority: ticketPriorities[i % 4] ?? 'medium',
      category: ticketCategories[i % 4] ?? 'general',
      assignedTo: userIds[i % 4]!,
      resolvedAt: ticketStatuses[i % 4] === 'resolved' ? pastDate(2) : null,
    }));

    await db.insert(schema.supportTickets).values(ticketsValues);
    logDone('support_tickets', 12);

    // Ticket replies
    const repliesValues = Array.from({ length: 20 }, (_, i) => ({
      ticketId: IDS.tickets[i % 12]!,
      tenantId: IDS.tenant,
      userId: userIds[i % 4]!,
      body: `Reply #${i + 1}: Working on this issue. ${i % 2 === 0 ? 'Escalated to engineering.' : 'Will update shortly.'}`,
      isInternal: i % 3 === 0,
    }));

    await db.insert(schema.ticketReplies).values(repliesValues);
    logDone('ticket_replies', 20);


    // ========================================================================
    // ACTIVITIES (25)
    // ========================================================================
    logSection('Seeding Activities');

    const eventTypes = ['email_sent', 'call_made', 'meeting_scheduled', 'note_added', 'deal_updated', 'contact_created', 'task_completed'];
    const entityTypes = ['contact', 'deal', 'company'];

    const activitiesValues = Array.from({ length: 25 }, (_, i) => ({
      tenantId: IDS.tenant,
      userId: userIds[i % 4]!,
      entityType: entityTypes[i % 3] ?? 'contact',
      entityId: (entityTypes[i % 3] === 'contact' ? IDS.contacts[i % 55] : entityTypes[i % 3] === 'deal' ? IDS.deals[i % 35] : IDS.companies[i % 30])!,
      contactId: i % 3 === 0 ? IDS.contacts[i % 55]! : null,
      dealId: i % 3 === 1 ? IDS.deals[i % 35]! : null,
      companyId: i % 3 === 2 ? IDS.companies[i % 30]! : null,
      eventType: eventTypes[i % eventTypes.length] ?? 'note_added',
      description: `Activity: ${eventTypes[i % eventTypes.length] ?? 'note_added'} by user ${(i % 4) + 1}`,
    }));

    await db.insert(schema.activities).values(activitiesValues);
    logDone('activities', 25);

    // ========================================================================
    // EMAIL LOG (8) + EMAIL TEMPLATES (3)
    // ========================================================================
    logSection('Seeding Email Data');

    const emailLogValues = Array.from({ length: 8 }, (_, i) => ({
      tenantId: IDS.tenant,
      contactId: IDS.contacts[i % 55]!,
      fromEmail: 'noreply@nucrm-demo.com',
      toEmail: `${(firstNames[i] ?? 'contact').toLowerCase()}@${companiesData[i % 30]?.domain ?? 'example.com'}`,
      subject: `Follow up - ${companiesData[i % 30]?.name ?? 'Acme Corp'}`,
      body: `Hi ${firstNames[i] ?? 'there'}, just following up on our conversation...`,
      status: i % 3 === 0 ? 'failed' : 'sent',
      provider: 'resend',
      sentAt: i % 3 === 0 ? null : pastDate(i),
      errorMessage: i % 3 === 0 ? 'Recipient mailbox full' : null,
    }));

    await db.insert(schema.emailLog).values(emailLogValues);
    logDone('email_log', 8);

    await db.insert(schema.emailTemplates).values([
      {
        tenantId: IDS.tenant,
        name: 'Welcome Email',
        subject: 'Welcome to {{company_name}}!',
        bodyHtml: '<h1>Welcome!</h1><p>Thanks for joining us, {{first_name}}.</p>',
        bodyText: 'Welcome! Thanks for joining us.',
        category: 'onboarding',
      },
      {
        tenantId: IDS.tenant,
        name: 'Follow Up',
        subject: 'Following up on our conversation',
        bodyHtml: '<p>Hi {{first_name}},</p><p>Just wanted to follow up...</p>',
        bodyText: 'Hi, just wanted to follow up...',
        category: 'sales',
      },
      {
        tenantId: IDS.tenant,
        name: 'Deal Won Notification',
        subject: 'Congratulations! Deal Closed',
        bodyHtml: '<h2>Deal Closed!</h2><p>The deal "{{deal_title}}" has been marked as won.</p>',
        bodyText: 'Deal Closed! The deal has been marked as won.',
        category: 'notifications',
      },
    ]);
    logDone('email_templates', 3);

    // ========================================================================
    // FORMS (3) + SUBMISSIONS (8)
    // ========================================================================
    logSection('Seeding Forms');

    await db.insert(schema.forms).values([
      {
        id: IDS.forms[0],
        tenantId: IDS.tenant,
        name: 'Contact Us',
        slug: 'contact-us',
        title: 'Get in Touch',
        description: 'We would love to hear from you',
        fields: [
          { key: 'name', label: 'Full Name', type: 'text', required: true },
          { key: 'email', label: 'Email', type: 'email', required: true },
          { key: 'message', label: 'Message', type: 'textarea', required: true },
        ],
        isActive: true,
        submissionsCount: 3,
      },
      {
        id: IDS.forms[1],
        tenantId: IDS.tenant,
        name: 'Demo Request',
        slug: 'demo-request',
        title: 'Schedule a Demo',
        description: 'See NuCRM in action',
        fields: [
          { key: 'name', label: 'Name', type: 'text', required: true },
          { key: 'email', label: 'Work Email', type: 'email', required: true },
          { key: 'company', label: 'Company', type: 'text', required: true },
          { key: 'size', label: 'Team Size', type: 'select', options: ['1-10', '11-50', '51-200', '200+'] },
        ],
        isActive: true,
        submissionsCount: 3,
      },
      {
        id: IDS.forms[2],
        tenantId: IDS.tenant,
        name: 'Newsletter',
        slug: 'newsletter-signup',
        title: 'Subscribe to Our Newsletter',
        description: 'Get the latest updates',
        fields: [
          { key: 'email', label: 'Email Address', type: 'email', required: true },
          { key: 'interests', label: 'Interests', type: 'checkbox', options: ['Product Updates', 'Industry News', 'Tips & Tricks'] },
        ],
        isActive: true,
        submissionsCount: 2,
      },
    ]);
    logDone('forms', 3);

    const submissionsValues = Array.from({ length: 8 }, (_, i) => ({
      formId: IDS.forms[i % 3]!,
      tenantId: IDS.tenant,
      data: { name: `Submitter ${i + 1}`, email: `submitter${i + 1}@example.com`, message: `Form submission #${i + 1}` },
      submittedBy: `submitter${i + 1}@example.com`,
      sourceUrl: `https://nucrm-demo.com/forms/${['contact-us', 'demo-request', 'newsletter-signup'][i % 3]}`,
    }));

    await db.insert(schema.formSubmissions).values(submissionsValues);
    logDone('form_submissions', 8);


    // ========================================================================
    // SEQUENCES (2) + STEPS + ENROLLMENTS
    // ========================================================================
    logSection('Seeding Sequences');

    await db.insert(schema.sequences).values([
      { id: IDS.sequences.onboarding, tenantId: IDS.tenant, name: 'Onboarding Drip', description: 'Welcome sequence for new customers', status: 'active', enrollCount: 15 },
      { id: IDS.sequences.reengagement, tenantId: IDS.tenant, name: 'Re-engagement Campaign', description: 'Win back inactive contacts', status: 'active', enrollCount: 8 },
    ]);
    logDone('sequences', 2);

    const sequenceStepsValues = [
      { sequenceId: IDS.sequences.onboarding, tenantId: IDS.tenant, stepNumber: 1, stepType: 'email', delayDays: 0, subject: 'Welcome aboard!', body: 'Thanks for signing up...' },
      { sequenceId: IDS.sequences.onboarding, tenantId: IDS.tenant, stepNumber: 2, stepType: 'delay', delayDays: 2, subject: '', body: '' },
      { sequenceId: IDS.sequences.onboarding, tenantId: IDS.tenant, stepNumber: 3, stepType: 'email', delayDays: 0, subject: 'Getting started tips', body: 'Here are some tips...' },
      { sequenceId: IDS.sequences.onboarding, tenantId: IDS.tenant, stepNumber: 4, stepType: 'task', delayDays: 5, subject: 'Check-in call', body: 'Schedule a check-in call' },
      { sequenceId: IDS.sequences.reengagement, tenantId: IDS.tenant, stepNumber: 1, stepType: 'email', delayDays: 0, subject: 'We miss you!', body: 'It has been a while...' },
      { sequenceId: IDS.sequences.reengagement, tenantId: IDS.tenant, stepNumber: 2, stepType: 'delay', delayDays: 3, subject: '', body: '' },
      { sequenceId: IDS.sequences.reengagement, tenantId: IDS.tenant, stepNumber: 3, stepType: 'email', delayDays: 0, subject: 'Special offer inside', body: 'We have a special offer for you...' },
    ];

    await db.insert(schema.sequenceSteps).values(sequenceStepsValues);
    logDone('sequence_steps', 7);

    const enrollmentsValues = Array.from({ length: 8 }, (_, i) => ({
      tenantId: IDS.tenant,
      sequenceId: i < 5 ? IDS.sequences.onboarding : IDS.sequences.reengagement,
      contactId: IDS.contacts[i + 10]!,
      status: i % 3 === 0 ? 'completed' : 'active',
      currentStep: (i % 4) + 1,
      enrolledBy: userIds[i % 4]!,
    }));

    await db.insert(schema.sequenceEnrollments).values(enrollmentsValues);
    logDone('sequence_enrollments', 8);

    // ========================================================================
    // PRODUCTS (6) + QUOTES (5) + LINE ITEMS
    // ========================================================================
    logSection('Seeding Products & Quotes');

    const productsData = [
      { name: 'CRM License (Monthly)', sku: 'CRM-M-001', basePrice: '49.00' },
      { name: 'CRM License (Annual)', sku: 'CRM-A-001', basePrice: '490.00' },
      { name: 'Support Plan - Standard', sku: 'SUP-STD-001', basePrice: '199.00' },
      { name: 'Support Plan - Premium', sku: 'SUP-PRM-001', basePrice: '499.00' },
      { name: 'Custom Development (per hour)', sku: 'DEV-HR-001', basePrice: '150.00' },
      { name: 'Training Workshop', sku: 'TRN-WS-001', basePrice: '2500.00' },
    ];

    await db.insert(schema.products).values(
      productsData.map((p, i) => ({
        id: IDS.products[i],
        tenantId: IDS.tenant,
        name: p.name,
        sku: p.sku,
        basePrice: p.basePrice,
        description: `${p.name} - standard offering`,
      }))
    );
    logDone('products', 6);

    const quotesValues = Array.from({ length: 5 }, (_, i) => ({
      id: IDS.quotes[i]!,
      tenantId: IDS.tenant,
      contactId: IDS.contacts[i]!,
      dealId: IDS.deals[i]!,
      title: `Quote for ${companiesData[i]?.name ?? 'Acme Corp'}`,
      quoteNumber: `Q-2024-${String(i + 1).padStart(4, '0')}`,
      status: (['draft', 'sent', 'accepted', 'sent', 'declined'] as const)[i] ?? 'draft',
      subtotal: String(5000 + i * 3000),
      tax: String((5000 + i * 3000) * 0.08),
      totalAmount: String((5000 + i * 3000) * 1.08),
      expiresAt: futureDate(30),
    }));

    await db.insert(schema.quotes).values(quotesValues);
    logDone('quotes', 5);

    const lineItemsValues = Array.from({ length: 12 }, (_, i) => ({
      quoteId: IDS.quotes[i % 5]!,
      tenantId: IDS.tenant,
      productId: IDS.products[i % 6]!,
      description: productsData[i % 6]?.name ?? 'Product',
      quantity: String(Math.ceil((i + 1) / 2)),
      unitPrice: productsData[i % 6]?.basePrice ?? '0.00',
      total: String(parseFloat(productsData[i % 6]?.basePrice ?? '0') * Math.ceil((i + 1) / 2)),
    }));

    await db.insert(schema.quoteLineItems).values(lineItemsValues);
    logDone('quote_line_items', 12);

    // ========================================================================
    // FINANCIAL DATA
    // ========================================================================
    logSection('Seeding Financial Data');

    await db.insert(schema.taxRates).values([
      { tenantId: IDS.tenant, name: 'US Sales Tax', rate: '8.0000', type: 'percentage', country: 'US', state: 'CA', isDefault: true },
      { tenantId: IDS.tenant, name: 'US Sales Tax (NY)', rate: '8.8750', type: 'percentage', country: 'US', state: 'NY' },
      { tenantId: IDS.tenant, name: 'EU VAT', rate: '20.0000', type: 'percentage', country: 'EU' },
    ]);
    logDone('tax_rates', 3);

    await db.insert(schema.exchangeRates).values([
      { baseCurrency: 'USD', targetCurrency: 'EUR', rate: '0.92150000', source: 'exchangerate-api' },
      { baseCurrency: 'USD', targetCurrency: 'GBP', rate: '0.79230000', source: 'exchangerate-api' },
    ]).onConflictDoNothing();
    logDone('exchange_rates', 2);


    // ========================================================================
    // AI ACTIVITY (8)
    // ========================================================================
    logSection('Seeding AI Activity');

    const aiActions = ['draft', 'lead_scoring', 'predict_deal', 'enrich_contact', 'suggest_followup'];
    const aiProviders = ['anthropic', 'openai'];

    const aiActivityValues = Array.from({ length: 8 }, (_, i) => ({
      tenantId: IDS.tenant,
      userId: userIds[i % 4]!,
      action: aiActions[i % aiActions.length] ?? 'draft',
      provider: aiProviders[i % 2] ?? 'anthropic',
      model: i % 2 === 0 ? 'claude-3-5-sonnet' : 'gpt-4o-mini',
      status: i === 5 ? 'error' : 'success',
      tokensIn: 200 + i * 50,
      tokensOut: 300 + i * 80,
      tokensUsed: 500 + i * 130,
      latencyMs: 800 + i * 200,
      entityType: i % 2 === 0 ? 'contact' : 'deal',
      entityId: (i % 2 === 0 ? IDS.contacts[i] : IDS.deals[i])!,
      errorMessage: i === 5 ? 'Rate limit exceeded' : null,
      accepted: i % 3 !== 0,
    }));

    await db.insert(schema.aiActivity).values(aiActivityValues);
    logDone('ai_activity', 8);

    // ========================================================================
    // MODULES & TENANT MODULES
    // ========================================================================
    logSection('Seeding Modules');

    await db.insert(schema.modules).values([
      { id: 'core-crm', name: 'Core CRM', version: '1.0.0', description: 'Core CRM functionality', category: 'core' },
      { id: 'ai-assistant', name: 'AI Assistant', version: '1.0.0', description: 'AI-powered insights and automation', category: 'ai' },
      { id: 'forms-builder', name: 'Forms Builder', version: '1.0.0', description: 'Build and manage forms', category: 'marketing' },
      { id: 'automation-engine', name: 'Automation Engine', version: '1.0.0', description: 'Workflow automation', category: 'automation' },
      { id: 'automation-basic', name: 'Automation Basic', version: '1.0.0', description: 'Basic workflow automation', category: 'automation' },
      { id: 'automation-pro', name: 'Automation Pro', version: '1.0.0', description: 'Advanced workflow automation', category: 'automation' },
      { id: 'email-sequences', name: 'Email Sequences', version: '1.0.0', description: 'Drip campaign management', category: 'marketing' },
      { id: 'whatsapp-bot', name: 'WhatsApp Bot', version: '1.0.0', description: 'WhatsApp messaging and SMS', category: 'messaging' },
      { id: 'sales-quotes', name: 'Sales Quotes', version: '1.0.0', description: 'Quote generation and management', category: 'sales' },
      { id: 'analytics-pro', name: 'Analytics Pro', version: '1.0.0', description: 'Advanced analytics and leaderboards', category: 'analytics' },
      { id: 'service-helpdesk', name: 'Service Helpdesk', version: '1.0.0', description: 'Tickets, chat, and SLA management', category: 'service' },
      { id: 'compliance', name: 'Compliance', version: '1.0.0', description: 'GDPR and SOC2 compliance', category: 'compliance' },
    ]).onConflictDoNothing();
    logDone('modules', 12);

    await db.insert(schema.tenantModules).values([
      { tenantId: IDS.tenant, moduleId: 'core-crm', status: 'active', installedBy: IDS.users.admin },
      { tenantId: IDS.tenant, moduleId: 'ai-assistant', status: 'active', installedBy: IDS.users.admin },
      { tenantId: IDS.tenant, moduleId: 'forms-builder', status: 'active', installedBy: IDS.users.admin },
      { tenantId: IDS.tenant, moduleId: 'automation-engine', status: 'active', installedBy: IDS.users.admin },
      { tenantId: IDS.tenant, moduleId: 'automation-basic', status: 'active', installedBy: IDS.users.admin },
      { tenantId: IDS.tenant, moduleId: 'automation-pro', status: 'active', installedBy: IDS.users.admin },
      { tenantId: IDS.tenant, moduleId: 'whatsapp-bot', status: 'active', installedBy: IDS.users.admin },
      { tenantId: IDS.tenant, moduleId: 'sales-quotes', status: 'active', installedBy: IDS.users.admin },
      { tenantId: IDS.tenant, moduleId: 'analytics-pro', status: 'active', installedBy: IDS.users.admin },
      { tenantId: IDS.tenant, moduleId: 'service-helpdesk', status: 'active', installedBy: IDS.users.admin },
      { tenantId: IDS.tenant, moduleId: 'compliance', status: 'active', installedBy: IDS.users.admin },
    ]);
    logDone('tenant_modules', 11);

    // ========================================================================
    // CUSTOM PLUGINS (2) + EXECUTION LOGS
    // ========================================================================
    logSection('Seeding Plugins');

    await db.insert(schema.customPlugins).values([
      {
        id: IDS.plugins.slack,
        tenantId: IDS.tenant,
        userId: IDS.users.admin,
        name: 'Slack Notifier',
        description: 'Send deal notifications to Slack channels',
        baseUrl: 'https://hooks.slack.com/services/T00/B00/xxx',
        authType: 'bearer',
        actions: [
          { name: 'notify_deal_won', method: 'POST', path: '/webhook', description: 'Notify when a deal is won' },
          { name: 'notify_new_lead', method: 'POST', path: '/webhook', description: 'Notify on new lead' },
        ],
        status: 'active',
      },
      {
        id: IDS.plugins.zapier,
        tenantId: IDS.tenant,
        userId: IDS.users.admin,
        name: 'Zapier Integration',
        description: 'Connect with 5000+ apps via Zapier',
        baseUrl: 'https://hooks.zapier.com/hooks/catch/123456',
        authType: 'none',
        actions: [
          { name: 'trigger_zap', method: 'POST', path: '/trigger', description: 'Trigger a Zapier workflow' },
        ],
        status: 'active',
      },
    ]);
    logDone('custom_plugins', 2);

    const pluginLogsValues = Array.from({ length: 5 }, (_, i) => ({
      tenantId: IDS.tenant,
      pluginId: i < 3 ? IDS.plugins.slack : IDS.plugins.zapier,
      actionName: i < 3 ? 'notify_deal_won' : 'trigger_zap',
      method: 'POST',
      url: i < 3 ? 'https://hooks.slack.com/services/T00/B00/xxx/webhook' : 'https://hooks.zapier.com/hooks/catch/123456/trigger',
      responseStatus: i === 2 ? 500 : 200,
      durationMs: 150 + i * 50,
      success: i !== 2,
      errorMessage: i === 2 ? 'Internal server error from Slack' : null,
    }));

    await db.insert(schema.pluginExecutionLogs).values(pluginLogsValues);
    logDone('plugin_execution_logs', 5);

    // ========================================================================
    // CUSTOM FIELD DEFINITIONS (7)
    // ========================================================================
    logSection('Seeding Custom Fields');

    await db.insert(schema.customFieldDefs).values([
      { tenantId: IDS.tenant, entityType: 'contact', fieldKey: 'preferred_language', fieldLabel: 'Preferred Language', fieldType: 'select', fieldOptions: ['English', 'Spanish', 'French', 'German'], displayOrder: 1 },
      { tenantId: IDS.tenant, entityType: 'contact', fieldKey: 'nps_score', fieldLabel: 'NPS Score', fieldType: 'number', displayOrder: 2 },
      { tenantId: IDS.tenant, entityType: 'contact', fieldKey: 'contract_renewal', fieldLabel: 'Contract Renewal Date', fieldType: 'date', displayOrder: 3 },
      { tenantId: IDS.tenant, entityType: 'deal', fieldKey: 'competitor', fieldLabel: 'Main Competitor', fieldType: 'text', displayOrder: 1 },
      { tenantId: IDS.tenant, entityType: 'deal', fieldKey: 'decision_date', fieldLabel: 'Expected Decision Date', fieldType: 'date', displayOrder: 2 },
      { tenantId: IDS.tenant, entityType: 'deal', fieldKey: 'is_strategic', fieldLabel: 'Strategic Deal', fieldType: 'boolean', displayOrder: 3 },
      { tenantId: IDS.tenant, entityType: 'company', fieldKey: 'account_tier', fieldLabel: 'Account Tier', fieldType: 'select', fieldOptions: ['Bronze', 'Silver', 'Gold', 'Platinum'], displayOrder: 1 },
    ]);
    logDone('custom_field_defs', 7);


    // ========================================================================
    // API KEY + WEBHOOKS + DELIVERIES
    // ========================================================================
    logSection('Seeding API Keys & Webhooks');

    // Generate API key matching lib/auth/api-key.ts format: ak_live_<random hex>
    const apiKeyRandomPart = crypto.randomBytes(24).toString('hex');
    const apiKeyRaw = `ak_live_${apiKeyRandomPart}`;
    const apiKeyHash = crypto.createHash('sha256').update(apiKeyRaw).digest('hex');
    const apiKeyPrefix = `ak_live_${apiKeyRandomPart.slice(0, 6)}`;
    await db.insert(schema.apiKeys).values({
      id: IDS.apiKey,
      tenantId: IDS.tenant,
      userId: IDS.users.admin,
      name: 'Development API Key',
      keyHash: apiKeyHash,
      prefix: apiKeyPrefix,
      scopes: ['*'],
      isActive: true,
    // A re-run regenerates the raw key, so the hash/prefix must be refreshed
    // rather than left on the row from the previous run.
    }).onConflictDoUpdate({
      target: schema.apiKeys.id,
      set: {
        userId: sql`excluded.user_id`,
        name: sql`excluded.name`,
        keyHash: sql`excluded.key_hash`,
        prefix: sql`excluded.prefix`,
        scopes: sql`excluded.scopes`,
        isActive: sql`excluded.is_active`,
        deletedAt: null,
        updatedAt: new Date(),
      },
    });
    logDone('api_keys', 1);

    // #2628 — the raw key is only written after COMMIT (see below): a file is
    // not transactional, and a rolled-back run must not leave a key that the
    // database never accepted.
    seededApiKey = apiKeyRaw;

    // #4302: webhooks are `integrations` rows with type='webhook' — the table
    // every webhook API route and lib/webhooks.ts reads. The old seed wrote the
    // standalone `webhooks` table, which no CRUD path uses, so the settings page
    // showed "no webhooks" on a freshly seeded workspace while the database held
    // two. Deliveries likewise go to `webhook_queue`, the queue the delivery log
    // and retry endpoint read.
    await db.insert(schema.integrations).values([
      {
        id: IDS.webhooks.wh1,
        tenantId: IDS.tenant,
        userId: IDS.users.admin,
        type: 'webhook',
        name: 'Deal Events Webhook',
        config: {
          url: 'https://example.com/webhooks/deals',
          events: ['deal.created', 'deal.updated', 'deal.won', 'deal.lost'],
          secret: process.env.WEBHOOK_SECRET_1 || `whsec_dev_${crypto.randomUUID()}`,
        },
        isActive: true,
      },
      {
        id: IDS.webhooks.wh2,
        tenantId: IDS.tenant,
        userId: IDS.users.admin,
        type: 'webhook',
        name: 'Contact Events Webhook',
        config: {
          url: 'https://example.com/webhooks/contacts',
          events: ['contact.created', 'contact.updated'],
          secret: process.env.WEBHOOK_SECRET_2 || `whsec_dev_${crypto.randomUUID()}`,
        },
        isActive: true,
      },
    ]);
    logDone('integrations (webhooks)', 2);

    const deliveriesValues = Array.from({ length: 6 }, (_, i) => {
      const failed = i === 3 || i === 5;
      const event = i < 4 ? 'deal.updated' : 'contact.created';
      const url = i < 4
        ? 'https://example.com/webhooks/deals'
        : 'https://example.com/webhooks/contacts';
      return {
        tenantId: IDS.tenant,
        webhookId: i < 4 ? IDS.webhooks.wh1 : IDS.webhooks.wh2,
        url,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        payload: { event, data: { id: `entity-${i}` } },
        status: failed ? 'failed' : 'delivered',
        attempt: failed ? 2 : 0,
        maxRetries: 3,
        responseStatus: failed ? 500 : 200,
        responseBody: failed ? 'Internal Server Error' : '{"ok":true}',
        errorMessage: failed ? 'Target returned HTTP 500' : null,
        deliveredAt: failed ? null : pastDate(i + 1),
        failedAt: failed ? pastDate(i) : null,
      };
    });

    await db.insert(schema.webhookQueue).values(deliveriesValues);
    logDone('webhook_queue', 6);

    // ========================================================================
    // NOTIFICATIONS (12)
    // ========================================================================
    logSection('Seeding Notifications');

    const notifTypes = ['info', 'mention', 'deal_stage'];
    const notifTitles = [
      'New deal created', 'Task overdue', 'Contact imported', 'Deal won!',
      'New lead assigned', 'Meeting reminder', 'Report ready', 'System update',
      'Weekly summary', 'Quota alert', 'Integration connected', 'New team member',
    ];

    const notifsValues = Array.from({ length: 12 }, (_, i) => ({
      tenantId: IDS.tenant,
      userId: userIds[i % 4]!,
      title: notifTitles[i] ?? 'Notification',
      body: `Details about: ${notifTitles[i] ?? 'Notification'}`,
      type: notifTypes[i % 3] ?? 'info',
      link: i % 2 === 0 ? `/deals/${IDS.deals[i % 35]}` : null,
      readAt: i < 5 ? pastDate(i) : null,
    }));

    await db.insert(schema.notifications).values(notifsValues);
    logDone('notifications', 12);

    // ========================================================================
    // AUDIT LOGS (15)
    // ========================================================================
    logSection('Seeding Audit Logs');

    const auditActions = ['create', 'update', 'delete'];
    const auditEntityTypes = ['contact', 'deal', 'company', 'task', 'user'];

    const auditValues = Array.from({ length: 15 }, (_, i) => ({
      tenantId: IDS.tenant,
      userId: userIds[i % 4]!,
      action: auditActions[i % 3] ?? 'create',
      entityType: auditEntityTypes[i % 5] ?? 'contact',
      entityId: IDS.contacts[i % 55]!,
      oldData: i % 3 === 1 ? { status: 'old_value' } : null,
      newData: i % 3 !== 2 ? { status: 'new_value' } : null,
      ipAddress: '127.0.0.1',
      userAgent: 'Mozilla/5.0 (dev-seed)',
    }));

    await db.insert(schema.auditLogs).values(auditValues);
    logDone('audit_logs', 15);

    // ========================================================================
    // AUTOMATIONS (2) + RUNS
    // ========================================================================
    logSection('Seeding Automations');

    await db.insert(schema.automations).values([
      {
        id: IDS.automations.auto1,
        tenantId: IDS.tenant,
        name: 'Lead Auto-Assignment',
        description: 'Automatically assigns new leads to available reps using round-robin',
        isActive: true,
        triggerType: 'event',
        triggerConfig: { event: 'lead.created' },
        actions: [
          { type: 'assign', config: { method: 'round_robin', users: Object.values(IDS.users) } },
          { type: 'notify', config: { channel: 'in_app', message: 'New lead assigned to you' } },
        ],
        runCount: 45,
        lastRunAt: pastDate(1),
      },
      {
        id: IDS.automations.auto2,
        tenantId: IDS.tenant,
        name: 'Deal Stage Notification',
        description: 'Sends notifications when deals move to negotiation or closed stages',
        isActive: true,
        triggerType: 'event',
        triggerConfig: { event: 'deal.stage_changed', conditions: { stage: ['negotiation', 'closed_won', 'closed_lost'] } },
        actions: [
          { type: 'notify', config: { channel: 'email', template: 'deal_stage_change' } },
          { type: 'log', config: { message: 'Deal stage changed' } },
        ],
        runCount: 28,
        lastRunAt: pastDate(2),
      },
    ]);
    logDone('automations', 2);

    const runValues = Array.from({ length: 6 }, (_, i) => ({
      automationId: i < 3 ? IDS.automations.auto1 : IDS.automations.auto2,
      tenantId: IDS.tenant,
      status: i === 4 ? 'failed' : 'completed',
      triggerEvent: i < 3 ? 'lead.created' : 'deal.stage_changed',
      triggerEntity: i < 3 ? 'lead' : 'deal',
      triggerEntityId: i < 3 ? IDS.leads[i] : IDS.deals[i],
      finishedAt: pastDate(i),
      stepsCompleted: i === 4 ? 1 : 2,
      totalSteps: 2,
      errorMessage: i === 4 ? 'Failed to send email notification' : null,
    }));

    await db.insert(schema.automationRuns).values(runValues);
    logDone('automation_runs', 6);

    // ========================================================================
    // #4308 — DEMO DATA FOR EMPTY MODULES
    // ========================================================================
    logSection('Seeding services, invoices, contracts, projects, documents, segments, KB & meetings');

    await db.insert(schema.services).values([
      { id: IDS.services[0], tenantId: IDS.tenant, name: 'Onboarding Consulting', description: 'Guided workspace setup and data migration.', category: 'professional-services', pricingType: 'hourly', hourlyRate: '180.00', unitPrice: '180.00', durationMinutes: 60, isActive: true, createdBy: IDS.users.admin },
      { id: IDS.services[1], tenantId: IDS.tenant, name: 'Premium Support Plan', description: 'Priority response for business-critical issues.', category: 'support', pricingType: 'monthly', monthlyPrice: '250.00', isActive: true, createdBy: IDS.users.admin },
      { id: IDS.services[2], tenantId: IDS.tenant, name: 'Custom Integration', description: 'Connect NuCRM to your existing stack.', category: 'integrations', pricingType: 'fixed', unitPrice: '1200.00', durationHours: 8, isActive: true, createdBy: IDS.users.admin },
      { id: IDS.services[3], tenantId: IDS.tenant, name: 'Training Workshop', description: 'Hands-on training for your team.', category: 'training', pricingType: 'fixed', unitPrice: '600.00', durationHours: 2, isActive: true, createdBy: IDS.users.manager },
    ]);
    logDone('services', 4);

    await db.insert(schema.invoices).values([
      {
        id: IDS.invoices[0], tenantId: IDS.tenant, contactId: IDS.contacts[0], companyId: IDS.companies[0], dealId: IDS.deals[0],
        invoiceNumber: 'INV-2026-001', title: 'Onboarding Consulting — January', status: 'sent',
        issueDate: pastDate(10).toISOString().slice(0,10), dueDate: futureDate(20).toISOString().slice(0,10), subtotal: '2500.00', taxAmount: '200.00', taxRate: '8.00',
        totalAmount: '2700.00', balanceDue: '2700.00', amountPaid: '0.00', currency: 'USD',
        terms: 'Net 30', notes: 'Demo invoice.', createdBy: IDS.users.admin,
      },
      {
        id: IDS.invoices[1], tenantId: IDS.tenant, contactId: IDS.contacts[1], companyId: IDS.companies[1],
        invoiceNumber: 'INV-2026-002', title: 'Premium Support — Q4', status: 'paid',
        issueDate: pastDate(40).toISOString().slice(0,10), dueDate: pastDate(10).toISOString().slice(0,10), paidAt: pastDate(5), sentAt: pastDate(40),
        subtotal: '1200.00', totalAmount: '1200.00', amountPaid: '1200.00', balanceDue: '0.00', currency: 'USD',
        paymentMethod: 'bank_transfer', paymentReference: 'TXN-DEMO-4321', createdBy: IDS.users.admin,
      },
      {
        id: IDS.invoices[2], tenantId: IDS.tenant, contactId: IDS.contacts[2], companyId: IDS.companies[2],
        invoiceNumber: 'INV-2026-003', title: 'Custom Integration milestone', status: 'draft',
        issueDate: pastDate(5).toISOString().slice(0,10), dueDate: futureDate(25).toISOString().slice(0,10), subtotal: '750.00', totalAmount: '750.00', balanceDue: '750.00', currency: 'USD',
        createdBy: IDS.users.manager,
      },
    ]);
    logDone('invoices', 3);

    await db.insert(schema.invoiceLineItems).values([
      { tenantId: IDS.tenant, invoiceId: IDS.invoices[0]!, serviceId: IDS.services[0], description: 'Onboarding consulting — 12 hours', itemType: 'service', quantity: '12', unitPrice: '180.00', total: '2160.00', sortOrder: 0 },
      { tenantId: IDS.tenant, invoiceId: IDS.invoices[0]!, description: 'Workspace setup fee', itemType: 'fee', quantity: '1', unitPrice: '340.00', total: '340.00', sortOrder: 1 },
      { tenantId: IDS.tenant, invoiceId: IDS.invoices[1]!, serviceId: IDS.services[1], description: 'Premium Support Plan', itemType: 'service', quantity: '1', unitPrice: '1200.00', total: '1200.00', sortOrder: 0 },
      { tenantId: IDS.tenant, invoiceId: IDS.invoices[2]!, serviceId: IDS.services[2], description: 'Custom Integration milestone 1', itemType: 'service', quantity: '1', unitPrice: '750.00', total: '750.00', sortOrder: 0 },
    ]);
    logDone('invoice_line_items', 4);

    await db.insert(schema.contracts).values([
      { id: IDS.contracts[0], tenantId: IDS.tenant, contactId: IDS.contacts[0], companyId: IDS.companies[0], title: 'Master Service Agreement', contractNumber: 'CTR-2026-001', contractType: 'master_service', status: 'active', startDate: pastDate(30).toISOString().slice(0,10), endDate: futureDate(335).toISOString().slice(0,10), signedAt: pastDate(30), totalValue: '24000.00', billingFrequency: 'annual', terms: 'Standard MSA terms apply.', createdBy: IDS.users.admin },
      { id: IDS.contracts[1], tenantId: IDS.tenant, contactId: IDS.contacts[1], companyId: IDS.companies[1], title: 'Mutual Non-Disclosure Agreement', contractNumber: 'CTR-2026-002', contractType: 'nda', status: 'active', startDate: pastDate(10).toISOString().slice(0,10), endDate: futureDate(355).toISOString().slice(0,10), signedAt: pastDate(10), totalValue: '0.00', terms: 'Mutual confidentiality.', createdBy: IDS.users.admin },
    ]);
    logDone('contracts', 2);

    await db.insert(schema.projects).values([
      { id: IDS.projects[0], tenantId: IDS.tenant, name: 'Customer Onboarding Q1', description: 'Bring new accounts to value.', status: 'active', startDate: pastDate(15).toISOString().slice(0,10), endDate: futureDate(45).toISOString().slice(0,10), ownerId: IDS.users.admin, createdBy: IDS.users.admin },
      { id: IDS.projects[1], tenantId: IDS.tenant, name: 'CRM Data Cleanup', description: 'Dedupe contacts and standardize fields.', status: 'completed', startDate: pastDate(60).toISOString().slice(0,10), endDate: pastDate(10).toISOString().slice(0,10), ownerId: IDS.users.manager, createdBy: IDS.users.manager },
    ]);
    logDone('projects', 2);

    await db.insert(documentRows).values([
      { id: IDS.documents[0], tenantId: IDS.tenant, name: 'Master Service Agreement.pdf', mimeType: 'application/pdf', sizeBytes: 184320, s3Key: `documents/${IDS.tenant}/msa.pdf`, s3Bucket: 'nucrm-demo', entityType: 'company', entityId: IDS.companies[0], uploadedBy: IDS.users.admin },
      { id: IDS.documents[1], tenantId: IDS.tenant, name: 'Onboarding Checklist.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', sizeBytes: 32256, s3Key: `documents/${IDS.tenant}/checklist.docx`, s3Bucket: 'nucrm-demo', entityType: 'deal', entityId: IDS.deals[0], uploadedBy: IDS.users.manager },
      { id: IDS.documents[2], tenantId: IDS.tenant, name: 'Q4 Revenue Summary.csv', mimeType: 'text/csv', sizeBytes: 8192, s3Key: `documents/${IDS.tenant}/q4-revenue.csv`, s3Bucket: 'nucrm-demo', uploadedBy: IDS.users.rep1 },
    ]);
    logDone('documents', 3);

    await db.insert(schema.segments).values([
      { id: IDS.segments[0], tenantId: IDS.tenant, name: 'New Contacts (30d)', description: 'Contacts created in the last 30 days.', entityType: 'contact', config: { filters: [{ field: 'created_at', op: 'within_days', value: 30 }] }, queryLogic: {}, lastRefreshedAt: pastDate(1), createdBy: IDS.users.admin },
      { id: IDS.segments[1], tenantId: IDS.tenant, name: 'Won Deals', description: 'Deals in a won stage.', entityType: 'deal', config: { filters: [{ field: 'stage', op: 'eq', value: 'closed_won' }] }, queryLogic: {}, lastRefreshedAt: pastDate(1), createdBy: IDS.users.admin },
      { id: IDS.segments[2], tenantId: IDS.tenant, name: 'Technology Companies', description: 'Companies in the technology industry.', entityType: 'company', config: { filters: [{ field: 'industry', op: 'eq', value: 'Technology' }] }, queryLogic: {}, lastRefreshedAt: pastDate(1), createdBy: IDS.users.admin },
    ]);
    logDone('segments', 3);

    await db.insert(schema.kbCategories).values([
      { id: IDS.kbCategories[0], tenantId: IDS.tenant, name: 'Getting Started', slug: 'getting-started', description: 'Setup and first steps.', order: 0, createdBy: IDS.users.admin },
      { id: IDS.kbCategories[1], tenantId: IDS.tenant, name: 'Troubleshooting', slug: 'troubleshooting', description: 'Common problems and fixes.', order: 1, createdBy: IDS.users.admin },
    ]);
    logDone('kb_categories', 2);

    await db.insert(schema.kbArticles).values([
      { id: IDS.kbArticles[0], tenantId: IDS.tenant, categoryId: IDS.kbCategories[0], title: 'Welcome to NuCRM', slug: 'welcome-to-nucrm', content: '# Welcome\n\nThis workspace is seeded with demo data. Contacts, companies, deals, invoices, contracts, projects, documents, KB articles and meetings are populated for you to explore.', excerpt: 'Start here.', status: 'published', publishedAt: pastDate(30), tags: ['onboarding'], createdBy: IDS.users.admin },
      { id: IDS.kbArticles[1], tenantId: IDS.tenant, categoryId: IDS.kbCategories[0], title: 'Importing contacts', slug: 'importing-contacts', content: '# Importing contacts\n\nUse CSV import on the Contacts page. Map columns, review duplicates, then confirm.', excerpt: 'CSV import walkthrough.', status: 'published', publishedAt: pastDate(28), tags: ['contacts', 'import'], createdBy: IDS.users.admin },
      { id: IDS.kbArticles[2], tenantId: IDS.tenant, categoryId: IDS.kbCategories[1], title: 'Automations not firing', slug: 'automations-not-firing', content: '# Automations not firing\n\nCheck the trigger type, run logs, and that the automation is active.', excerpt: 'Diagnose automation runs.', status: 'published', publishedAt: pastDate(20), tags: ['automation'], createdBy: IDS.users.admin },
      { id: IDS.kbArticles[3], tenantId: IDS.tenant, categoryId: IDS.kbCategories[1], title: 'Webhook delivery failures', slug: 'webhook-delivery-failures', content: '# Webhook delivery failures\n\nVerify your endpoint returns 2xx and inspect the delivery log under Settings → Webhooks.', excerpt: 'Retry failed webhook deliveries.', status: 'published', publishedAt: pastDate(18), tags: ['webhooks'], createdBy: IDS.users.admin },
    ]);
    logDone('kb_articles', 4);

    const meetingStart = (offsetHours: number, daysAhead = 0) => {
      const d = futureDate(daysAhead);
      d.setHours(10 + offsetHours, 0, 0, 0);
      return d;
    };
    await db.insert(schema.meetings).values([
      { id: IDS.meetings[0], tenantId: IDS.tenant, userId: IDS.users.admin, contactId: IDS.contacts[0], title: 'Onboarding call', description: 'Kick off onboarding.', startTime: meetingStart(0, 1), endTime: meetingStart(1, 1), location: 'Video call', meetingUrl: 'https://meet.example.com/onboarding', status: 'scheduled', createdBy: IDS.users.admin },
      { id: IDS.meetings[1], tenantId: IDS.tenant, userId: IDS.users.manager, contactId: IDS.contacts[1], dealId: IDS.deals[0], title: 'Proposal review', description: 'Review proposal before sending.', startTime: meetingStart(2, 3), endTime: meetingStart(3, 3), status: 'scheduled', createdBy: IDS.users.manager },
      { id: IDS.meetings[2], tenantId: IDS.tenant, userId: IDS.users.rep1, contactId: IDS.contacts[2], title: 'Intro call', description: 'Initial introduction.', startTime: meetingStart(-24, -2), endTime: meetingStart(-23, -2), status: 'completed', createdBy: IDS.users.rep1 },
    ]);
    logDone('meetings', 3);



    // ========================================================================
    // DONE!
    // ========================================================================
    // #2628 — COMMIT before the success banner: nothing the script printed
    // above is durable until here, and a rolled-back run must not claim the
    // credentials work.
    await client.query('COMMIT');

    if (seededApiKey) {
      const apiKeyFile = '/tmp/nucrm-test-results/api_key.txt';
      try {
        const fs = await import('fs');
        fs.mkdirSync('/tmp/nucrm-test-results', { recursive: true });
        fs.writeFileSync(apiKeyFile, seededApiKey);
        log('🔑', `API key written to ${apiKeyFile}`);
      } catch {
        log('⚠️', `Could not write API key file — raw key: ${seededApiKey}`);
      }
    }

    console.log('\n\x1b[32m');
    console.log('╔══════════════════════════════════════════════════╗');
    console.log('║          Seed Complete!                         ║');
    console.log('╠══════════════════════════════════════════════════╣');
    console.log('║                                                  ║');
    console.log('║  Login Credentials:                             ║');
    console.log('║  ─────────────────                              ║');
    console.log('║  Super Admin:  admin@test.com                    ║');
    console.log('║  Admin:        manager@test.com                  ║');
    console.log('║  Sales Rep 1:  rep1@test.com                     ║');
    console.log('║  Sales Rep 2:  rep2@test.com                     ║');
    // #3281 — the password is the one you supplied, and it is not printed. Echoing
    // it here would put a live credential in the terminal scrollback, the CI log and
    // any `script`/`tee` capture of the seed run.
    console.log('║  Password:     $SEED_PASSWORD (not printed)      ║');
    console.log('║                                                  ║');
    console.log('║  Tenant: NuCRM Demo Workspace (slug: demo)      ║');
    console.log('║                                                  ║');
    console.log('╚══════════════════════════════════════════════════╝');
    console.log('\x1b[0m');

  } catch (error) {
    failed = true;
    console.error('\x1b[31m[ERROR] Seed failed — the whole run is rolled back,');
    console.error('        the database still holds its previous data:\x1b[0m', error);
    try {
      await client.query('ROLLBACK');
    } catch {
      // The connection is already unusable; pool.end() below closes it.
    }
  } finally {
    client.release();
    await pool.end();
  }
  if (failed) process.exit(1);
}

main();
