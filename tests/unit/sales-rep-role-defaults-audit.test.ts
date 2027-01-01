/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * The provisioned sales rep role (sales-rep flow review, finding 1).
 *
 * Signup, first-run setup and super-admin provisioning each wrote a hand copy
 * of a nine-key sales_rep set with no lead, company, ticket, quote or meeting
 * access, and `tasks.manage`, an id no route checks. A rep got 403 on opening
 * a lead, converting it, opening a company or ticket, replying to an email and
 * marking a task done. They now seed manager, sales_rep and viewer from
 * DEFAULT_ROLE_PERMISSIONS through lib/tenants/default-roles.ts, and
 * migration 0171 brings existing workspaces up to the same sets.
 *
 * Usage: npx vitest run tests/unit/sales-rep-role-defaults-audit.test.ts
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { DEFAULT_ROLE_PERMISSIONS, PERMISSIONS } from '@/lib/permissions/definitions';
import { DEFAULT_TENANT_ROLES, ensureDefaultTenantRoles } from '@/lib/tenants/default-roles';
import { can, requirePerm, type AuthContext } from '@/lib/auth/middleware';
import { collectChecks, dynamicSuffixes } from '../../scripts/check-permission-vocabulary.mjs';

const ROOT = resolve(__dirname, '../..');
const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf8');

const PROVISIONING_PATHS = [
  'lib/tenants/provision.ts',
  'lib/auth/api-handlers.ts',
  'app/api/setup/create-admin/route.ts',
];

const CATALOG = new Set(PERMISSIONS.map((p) => p.id));

function checkedIds(): { literal: Set<string>; suffixes: string[] } {
  const files = execFileSync('git', ['ls-files', 'app', 'lib'], { cwd: ROOT, encoding: 'utf8' })
    .split('\n').filter((f) => /\.tsx?$/.test(f));
  const checks = files.flatMap((f) => collectChecks(read(f), f) as { id: string; dynamic?: boolean }[]);
  return {
    literal: new Set(checks.filter((c) => !c.dynamic).map((c) => c.id)),
    suffixes: dynamicSuffixes(checks) as string[],
  };
}

const repCtx = (): AuthContext => ({
  userId: 'rep-user', tenantId: 'tenant-1', roleSlug: 'sales_rep', authMethod: 'jwt',
  permissions: { ...DEFAULT_ROLE_PERMISSIONS['sales_rep']! }, isAdmin: false, isSuperAdmin: false,
} as AuthContext);

describe('one source of truth for the default roles', () => {
  it('seeds manager, sales_rep and viewer from DEFAULT_ROLE_PERMISSIONS', () => {
    expect(DEFAULT_TENANT_ROLES.map((r) => r.slug)).toEqual(['manager', 'sales_rep', 'viewer']);
    for (const r of DEFAULT_TENANT_ROLES) expect(r.permissions).toBe(DEFAULT_ROLE_PERMISSIONS[r.slug]);
  });

  it.each(PROVISIONING_PATHS)('%s seeds through ensureDefaultTenantRoles and has no hand copy', (path) => {
    const src = read(path);
    expect(src).toMatch(/import \{ ensureDefaultTenantRoles \} from '@\/lib\/tenants\/default-roles'/);
    expect(src).toMatch(/await ensureDefaultTenantRoles\(tx, (t\.id|tenantId)\)/);
    expect(src).not.toContain("'tasks.manage'");
    expect(src).not.toContain("slug: 'sales_rep'");
  });

  it('ensureDefaultTenantRoles inserts exactly the missing roles with the definitions sets', async () => {
    const inserted: Record<string, unknown>[][] = [];
    let conflictGuard = false;
    const tx = {
      select: () => ({ from: () => ({ where: async () => [{ slug: 'sales_rep' }] }) }),
      insert: () => ({
        values: (rows: Record<string, unknown>[]) => {
          inserted.push(rows);
          return { onConflictDoNothing: async () => { conflictGuard = true; } };
        },
      }),
    };
    await ensureDefaultTenantRoles(tx as never, 'tenant-1');
    expect(conflictGuard).toBe(true);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]!.map((r) => r['slug'])).toEqual(['manager', 'viewer']);
    for (const row of inserted[0]!) {
      expect(row['tenantId']).toBe('tenant-1');
      expect(row['permissions']).toEqual(DEFAULT_ROLE_PERMISSIONS[row['slug'] as string]);
    }
  });

  it('inserts nothing when every default role already exists', async () => {
    let inserts = 0;
    const tx = {
      select: () => ({ from: () => ({ where: async () => [{ slug: 'manager' }, { slug: 'sales_rep' }, { slug: 'viewer' }] }) }),
      insert: () => { inserts++; return { values: () => ({ onConflictDoNothing: async () => {} }) }; },
    };
    await ensureDefaultTenantRoles(tx as never, 'tenant-1');
    expect(inserts).toBe(0);
  });

  it('grants only ids that are in the catalog and checked by some route', () => {
    const { literal, suffixes } = checkedIds();
    for (const slug of ['manager', 'sales_rep', 'viewer']) {
      for (const [id, on] of Object.entries(DEFAULT_ROLE_PERMISSIONS[slug]!)) {
        expect(CATALOG.has(id), `${slug}: ${id} is not in the catalog`).toBe(true);
        if (on) {
          const checked = literal.has(id) || suffixes.some((s) => id.endsWith(s));
          expect(checked, `${slug}: ${id} is granted but no route checks it`).toBe(true);
        }
      }
    }
    expect(literal.has('tasks.manage')).toBe(false);
  });
});

/** [what the rep does, permission, route file that checks it] */
const JOURNEY: [string, string, string][] = [
  ['open one of their leads', 'leads.view', 'app/api/tenant/leads/[id]/route.ts'],
  ['create a lead', 'leads.create', 'app/api/tenant/leads/route.ts'],
  ['edit a lead', 'leads.edit', 'app/api/tenant/leads/[id]/route.ts'],
  ['convert a lead', 'leads.edit', 'app/api/tenant/leads/[id]/convert/route.ts'],
  ['open a contact', 'contacts.view', 'app/api/tenant/contacts/[id]/route.ts'],
  ['create a contact', 'contacts.create', 'app/api/tenant/contacts/route.ts'],
  ['add a note to a contact', 'contacts.edit', 'app/api/tenant/contacts/[id]/notes/route.ts'],
  ['log a call', 'contacts.edit', 'app/api/tenant/calls/[id]/route.ts'],
  ['reply to a customer email', 'contacts.email', 'app/api/tenant/inbox/[threadId]/route.ts'],
  ['list companies', 'companies.view', 'app/api/tenant/companies/route.ts'],
  ['create a company', 'companies.create', 'app/api/tenant/companies/route.ts'],
  ['open a deal', 'deals.view', 'app/api/tenant/deals/[id]/route.ts'],
  ['create a deal', 'deals.create', 'app/api/tenant/deals/route.ts'],
  ['move a deal stage', 'deals.edit', 'app/api/tenant/deals/[id]/route.ts'],
  ['open a task', 'tasks.view', 'app/api/tenant/tasks/[id]/route.ts'],
  ['create a task', 'tasks.create', 'app/api/tenant/tasks/route.ts'],
  ['edit or complete a task', 'tasks.edit', 'app/api/tenant/tasks/[id]/route.ts'],
  ['schedule a follow-up', 'tasks.create', 'app/api/tenant/follow-ups/route.ts'],
  ['list meetings', 'meetings.view', 'app/api/tenant/meetings/route.ts'],
  ['schedule a meeting', 'meetings.create', 'app/api/tenant/meetings/route.ts'],
  ['open a ticket', 'tickets.view', 'app/api/tenant/tickets/[id]/route.ts'],
  ['create a ticket', 'tickets.manage', 'app/api/tenant/tickets/route.ts'],
  ['reply to a ticket', 'tickets.manage', 'app/api/tenant/tickets/[id]/replies/route.ts'],
  ['update a ticket', 'tickets.manage', 'app/api/tenant/tickets/[id]/route.ts'],
  ['list quotes', 'quotes.view', 'app/api/tenant/quotes/route.ts'],
  ['create a quote', 'quotes.manage', 'app/api/tenant/quotes/route.ts'],
  ['edit or send a quote', 'quotes.edit', 'app/api/tenant/quotes/[id]/route.ts'],
  ['open an offer', 'quotes.view', 'app/api/tenant/offers/route.ts'],
  ['convert a quote to an invoice', 'invoices.create', 'app/api/tenant/quotes/[id]/convert-to-invoice/route.ts'],
  ['see invoices', 'invoices.view', 'app/api/tenant/invoices/route.ts'],
];

/** Admin or manager only: a rep must not hold any of these. */
const NOT_FOR_REPS = [
  'contacts.view_all', 'leads.view_all', 'deals.view_all', 'tasks.view_all', 'companies.view_all',
  'contacts.delete', 'leads.delete', 'deals.delete', 'tasks.delete', 'companies.delete', 'quotes.delete', 'invoices.delete',
  'contacts.export', 'leads.export', 'deals.export', 'companies.export', 'reports.export',
  'contacts.import', 'leads.import', 'deals.import', 'companies.import',
  'contacts.merge', 'contacts.assign', 'leads.assign', 'deals.assign', 'tasks.assign', 'companies.assign',
  'settings.view', 'settings.manage', 'billing.view', 'billing.manage',
  'team.invite', 'team.remove', 'team.manage_roles',
  'automations.manage', 'invoices.edit', 'invoices.send', 'products.manage', 'documents.manage',
];

describe('a default sales rep can work their own customers end to end', () => {
  it.each(JOURNEY)('%s (%s)', (_what, perm, file) => {
    const ids = (collectChecks(read(file), file) as { id: string }[]).map((c) => c.id);
    expect(ids, `${file} no longer checks ${perm}`).toContain(perm);
    expect(requirePerm(repCtx(), perm)).toBeNull();
  });

  it.each(NOT_FOR_REPS)('is refused %s', (perm) => {
    expect(can(repCtx(), perm)).toBe(false);
    expect(requirePerm(repCtx(), perm)?.status).toBe(403);
  });

  it('owner scope still applies: the list and detail routes narrow on .view_all, which reps lack', () => {
    for (const [file, perm] of [
      ['app/api/tenant/leads/route.ts', 'leads.view_all'],
      ['app/api/tenant/leads/[id]/route.ts', 'leads.view_all'],
      ['app/api/tenant/tasks/[id]/route.ts', 'tasks.view_all'],
      ['app/api/tenant/contacts/[id]/route.ts', 'contacts.view_all'],
    ] as const) {
      expect((collectChecks(read(file), file) as { id: string }[]).map((c) => c.id)).toContain(perm);
    }
  });
});

describe('migration 0171 brings existing workspaces to the same sets', () => {
  const up = read('drizzle/migrations/0171_default_role_permissions.sql');
  const down = read('drizzle/migrations/0171_default_role_permissions.down.sql');
  const literal = (name: string) => {
    const m = up.match(new RegExp(`${name} jsonb := '([^']+)'::jsonb;`));
    expect(m, name).not.toBeNull();
    return JSON.parse(m![1]!);
  };

  // If a default set changes, ship a new data migration for existing workspaces;
  // do not edit 0171.
  it('carries the definitions sets verbatim', () => {
    expect(literal('rep_perms')).toEqual(DEFAULT_ROLE_PERMISSIONS['sales_rep']);
    expect(literal('manager_perms')).toEqual(DEFAULT_ROLE_PERMISSIONS['manager']);
    expect(literal('viewer_perms')).toEqual(DEFAULT_ROLE_PERMISSIONS['viewer']);
  });

  it('upgrades only never-edited seeded roles, and every seed is a subset of the new set minus tasks.manage', () => {
    expect(up).toMatch(/slug = 'sales_rep'[\s\S]*?AND permissions IN \(/);
    const seeds = [...up.matchAll(/(?<!:= )'(\{"contacts\.view"[^']*)'::jsonb/g)].map((m) => JSON.parse(m[1]!) as Record<string, boolean>);
    expect(seeds.length).toBe(4); // three sales_rep seeds, one manager seed
    const rep = DEFAULT_ROLE_PERMISSIONS['sales_rep']!;
    for (const seed of seeds.slice(0, 3)) {
      for (const [id, on] of Object.entries(seed)) {
        if (id === 'tasks.manage') continue;
        expect(rep[id], `seeded ${id} must stay granted`).toBe(on);
      }
    }
  });

  it('maps tasks.manage to tasks.edit without overriding an explicit tasks.edit, and drops the dead key', () => {
    expect(up).toContain(`WHEN permissions->'tasks.manage' = 'true'::jsonb AND NOT permissions ? 'tasks.edit'`);
    expect(up).toContain(`ELSE permissions - 'tasks.manage'`);
  });

  it('creates manager and viewer only where no live role has the slug', () => {
    expect(up).toMatch(/WHERE NOT EXISTS \([\s\S]*r\.slug = v\.slug AND r\.deleted_at IS NULL/);
  });

  it('writes per tenant under the RLS context and bumps updated_at for the roleVersion check', () => {
    expect(up).toContain(`PERFORM set_config('app.current_tenant', t.id::text, true);`);
    expect(up.match(/updated_at = now\(\)/g)).toHaveLength(3);
    expect(up).not.toMatch(/\bDELETE\b/);
  });

  it('has a no-op down', () => {
    expect(down.replace(/\/\*[\s\S]*?\*\//, '').replace(/--.*$/gm, '').trim()).toBe('SELECT 1;');
  });

  it('is journaled once, after the migrations before it', () => {
    const journal = JSON.parse(read('drizzle/migrations/meta/_journal.json')) as { entries: { idx: number; tag: string }[] };
    const at = journal.entries.findIndex((e) => e.tag === '0171_default_role_permissions');
    expect(at).toBeGreaterThan(0);
    expect(journal.entries.filter((e) => e.tag === '0171_default_role_permissions')).toHaveLength(1);
    // 0170 is reserved by another branch, so the predecessor is only pinned by order.
    expect(journal.entries[at - 1]!.tag < '0171').toBe(true);
    expect(journal.entries[at]!.idx).toBe(journal.entries[at - 1]!.idx + 1);
  });
});
