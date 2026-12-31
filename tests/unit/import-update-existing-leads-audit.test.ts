/**
 * finder4 #3 — lead (and task) CSV import "Update existing".
 *
 * The lead UPDATE used to set every column from `mapped.x || null` or a
 * default (tags [], score 0, leadStatus 'new', budgetCurrency 'USD' …) and
 * matched any owner's lead by email. These tests drive the real route with a
 * fake db and assert the columns written and the owner-scope skip.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NextResponse, type NextRequest } from 'next/server';

const USER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

const h = vi.hoisted(() => ({
  selectQueue: [] as unknown[][],
  updates: [] as Array<Record<string, unknown>>,
  ctx: {} as Record<string, unknown>,
  stripped: [] as string[],
  grant: false,
  members: new Set<string>(),
}));

vi.mock('@/drizzle/db', () => {
  const chain = () => {
    const c: Record<string, unknown> = {
      from: () => c,
      innerJoin: () => c,
      where: () => c,
      limit: () => c,
      for: () => Promise.resolve(h.selectQueue.shift() ?? []),
      then: (res?: (v: unknown) => unknown, rej?: (r: unknown) => unknown) =>
        Promise.resolve(h.selectQueue.shift() ?? []).then(res, rej),
    };
    return c;
  };
  const db: Record<string, unknown> = {
    select: () => chain(),
    update: () => {
      const c: Record<string, unknown> = {
        set: (p: Record<string, unknown>) => { h.updates.push(p); return c; },
        where: () => Promise.resolve(),
      };
      return c;
    },
    insert: () => {
      const c: Record<string, unknown> = { values: () => Promise.resolve() };
      return c;
    },
    transaction: async (cb: (tx: unknown) => unknown) => cb(db),
  };
  return { db };
});
vi.mock('@/lib/db/rls', () => ({
  withTenantContext: async (_t: string, _u: string, cb: (tx: unknown) => unknown) => cb({}),
}));
vi.mock('@/lib/auth/api-key-membership', () => ({
  hasActiveMembership: async (_tx: unknown, _t: string, userId: string) => h.members.has(userId),
}));
vi.mock('@/lib/rbac/record-scope', () => ({ hasRecordGrant: async () => h.grant }));
vi.mock('@/lib/api/validate', () => ({
  readJsonBody: async (req: Request) => JSON.parse(await req.text()),
  validateBody: (_s: unknown, body: unknown) => ({ data: body as object }),
}));
vi.mock('@/lib/rbac/enforce', () => ({
  enforceFieldWrite: async (_ctx: unknown, _entity: unknown, body: Record<string, unknown>) => {
    const kept = Object.fromEntries(Object.entries(body).filter(([k]) => !h.stripped.includes(k)));
    return { body: kept, stripped: h.stripped.filter((k) => k in body) };
  },
}));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: <T>(fn: T) => fn }));
vi.mock('@/lib/auth/middleware', () => {
  const can = (ctx: { isAdmin?: boolean; permissions?: Record<string, boolean> }, perm: string) =>
    Boolean(ctx.isAdmin || ctx.permissions?.[perm]);
  return {
    requireAuth: () => Promise.resolve(h.ctx),
    requirePerm: () => null,
    can,
  };
});
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: () => Promise.resolve(null) }));
vi.mock('@/lib/audit', () => ({ logAudit: () => Promise.resolve() }));
vi.mock('@/lib/errors-server', () => ({ logError: () => Promise.resolve() }));
vi.mock('@/lib/api-error', () => ({
  apiError: (err: unknown) => NextResponse.json({ error: `apiError: ${String(err)}` }, { status: 500 }),
}));
vi.mock('@/lib/import/limits', () => ({
  dataTransferRowLimit: async () => 50000,
  dataTransferLimitMessage: (entity: string, n: number) => `${entity} ${n}`,
}));

const PLAN = [{ currentContacts: 0, maxContacts: null }];

function req(csv: string) {
  return new Request('http://localhost/api/tenant/leads/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ csv, updateExisting: true, skipDuplicates: true }),
  }) as unknown as NextRequest;
}

async function run(csv: string) {
  const { POST } = await import('@/app/api/tenant/leads/import/route');
  const res = await POST(req(csv));
  expect(res.status).toBe(200);
  return (await res.json() as { results: { imported: number; updated: number; skipped: number; errors: string[] } }).results;
}

const leadUpdates = () => h.updates;
const keysOf = (u: Record<string, unknown> | undefined) => Object.keys(u ?? {}).sort();

beforeEach(() => {
  h.selectQueue = [];
  h.updates = [];
  h.stripped = [];
  h.grant = false;
  h.members = new Set([USER]);
  h.ctx = { userId: USER, tenantId: 't-1', isAdmin: true, isSuperAdmin: false, permissions: {} };
});

describe('lead import update keeps fields the file does not set (finder4 #3)', () => {
  it('a two-column file updates only first_name', async () => {
    h.selectQueue = [PLAN, [{ id: 'l-1', assignedTo: OTHER, createdBy: OTHER }]];
    const out = await run('first_name,email\nAda,ada@example.com');
    expect(out.updated).toBe(1);
    expect(keysOf(leadUpdates()[0])).toEqual(['firstName', 'updatedAt']);
  });

  it('sets filled columns and leaves invalid enum values alone', async () => {
    h.selectQueue = [PLAN, [{ id: 'l-1', assignedTo: USER, createdBy: USER }]];
    const out = await run('first_name,email,phone,status,score,tags,budget\nAda,ADA@example.com,555,bogus,120,x|y,');
    expect(out.updated).toBe(1);
    const [u] = leadUpdates();
    expect(keysOf(u)).toEqual(['firstName', 'phone', 'score', 'tags', 'updatedAt']);
    expect(u).toMatchObject({ phone: '555', score: 100, tags: ['x', 'y'] });
  });

  it('a field the role may not write is kept, not cleared', async () => {
    h.stripped = ['phone'];
    h.selectQueue = [PLAN, [{ id: 'l-1', assignedTo: USER, createdBy: USER }]];
    const out = await run('first_name,email,phone\nAda,ada@example.com,555');
    expect(keysOf(leadUpdates()[0])).toEqual(['firstName', 'updatedAt']);
    expect(out.errors.join(' ')).toMatch(/role restrictions dropped phone/);
  });

  it('skips another user’s lead for a role without leads.view_all', async () => {
    h.ctx = { userId: USER, tenantId: 't-1', isAdmin: false, isSuperAdmin: false,
      permissions: { 'leads.import': true, 'leads.edit': true } };
    h.selectQueue = [PLAN, [{ id: 'l-1', assignedTo: OTHER, createdBy: OTHER }]];
    const out = await run('first_name,email\nAda,ada@example.com');
    expect(out).toMatchObject({ updated: 0, skipped: 1, imported: 0 });
    expect(out.errors.join(' ')).toMatch(/belongs to another user/);
    expect(leadUpdates()).toHaveLength(0);
  });

  it('updates another user’s lead when the role holds a write grant on it', async () => {
    h.ctx = { userId: USER, tenantId: 't-1', isAdmin: false, isSuperAdmin: false,
      permissions: { 'leads.import': true, 'leads.edit': true } };
    h.grant = true;
    h.selectQueue = [PLAN, [{ id: 'l-1', assignedTo: OTHER, createdBy: OTHER }]];
    const out = await run('first_name,email\nAda,ada@example.com');
    expect(out.updated).toBe(1);
  });

  it('skips the update when the role lacks leads.edit, even on its own lead', async () => {
    h.ctx = { userId: USER, tenantId: 't-1', isAdmin: false, isSuperAdmin: false,
      permissions: { 'leads.import': true, 'leads.view_all': true } };
    h.selectQueue = [PLAN, [{ id: 'l-1', assignedTo: USER, createdBy: USER }]];
    const out = await run('first_name,email\nAda,ada@example.com');
    expect(out).toMatchObject({ updated: 0, skipped: 1 });
    expect(out.errors.join(' ')).toMatch(/needs leads\.edit/);
  });

  it('refuses an assigned_to that is not an active member', async () => {
    h.selectQueue = [PLAN];
    const out = await run(`first_name,email,assigned_to\nAda,ada@example.com,${OTHER}`);
    expect(out).toMatchObject({ imported: 0, skipped: 1 });
    expect(out.errors.join(' ')).toMatch(/is not an active member/);
  });
});

describe('task import update sets only filled columns (finder4 #3)', () => {
  const src = readFileSync(join(process.cwd(), 'app/api/tenant/tasks/import/route.ts'), 'utf8');
  const update = src.slice(src.indexOf('if (updateExisting) {'), src.indexOf('results.updated++'));

  it('no longer writes description null / completed false / priority medium on update', () => {
    expect(update).not.toMatch(/description: mapped\.description \?\? null/);
    expect(update).toMatch(/presentOnly\(\{/);
    expect(update).toMatch(/completed: mapped\.completed !== undefined \? completed : undefined/);
  });

  it('checks the PATCH owner rule and the assignee membership', () => {
    expect(update).toMatch(/importUpdateDenial\(ctx, 'tasks', existing\)/);
    expect(src).toMatch(/assigneeChecker\(tx, ctx\.tenantId\)/);
  });
});
