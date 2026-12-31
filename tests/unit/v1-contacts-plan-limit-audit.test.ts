/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * finder3 #9 — `POST /api/v1/contacts` never read `maxContacts`, so an API key
 * could create contacts past the plan limit with `USAGE_LIMITS=on`, while
 * `POST /api/v1/deals` and the tenant contacts door checked. It now runs the
 * same two halves as `POST /api/tenant/contacts`: the `checkLimit` pre-flight
 * and a re-read of the ceiling under the tenant row lock.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';
import { getTableName } from 'drizzle-orm';

const H = vi.hoisted(() => ({
  ops: [] as string[],
  current: 5,
  max: 5 as number | null,
  enforce: true,
  gate: null as Response | null,
  checked: [] as string[],
}));

vi.mock('@/lib/auth/require-auth', () => ({
  requireAuth: vi.fn(async () => ({
    userId: '22222222-2222-4222-8222-222222222222', tenantId: '11111111-1111-4111-8111-111111111111',
    isAdmin: true, isSuperAdmin: false, roleSlug: 'admin', permissions: {}, authMethod: 'api_key',
  })),
}));
vi.mock('@/lib/auth/api-key', () => ({ requireApiKeyScope: vi.fn(() => null) }));
// finder4 #1: an API key is also held to its creator's role; this key's creator is an admin.
vi.mock('@/lib/auth/invite-role-ceiling', () => ({
  readInviterAuthority: vi.fn(async () => ({ roleSlug: 'admin', isAdmin: true, permissions: {} })),
}));
vi.mock('@/lib/db/rls', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/db/rls')>()),
  withTenantContext: async (_t: string, _u: string, fn: (tx: unknown) => unknown) => fn({}),
}));
vi.mock('@/lib/rate-limit', () => ({ limiters: { contacts: { check: vi.fn(async () => ({ allowed: true, reset: 0 })) } } }));
vi.mock('@/lib/usage/middleware', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/usage/middleware')>();
  return {
    ...actual,
    checkLimit: vi.fn(async (_ctx: unknown, kind: string) => { H.checked.push(kind); return H.gate; }),
    limitsEnforce: () => H.enforce,
  };
});
vi.mock('@/lib/api/validate', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api/validate')>();
  return { ...actual, readJsonBody: async (req: Request) => req.json() };
});
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: (fn: unknown) => fn }));
vi.mock('@/lib/rbac/enforce', () => ({
  enforceFieldWrite: (_ctx: unknown, _entity: string, body: unknown) => Promise.resolve({ body, stripped: [] }),
  enforceFieldRead: (_ctx: unknown, _entity: string, rows: unknown) => Promise.resolve(rows),
  attachStrippedFields: (res: unknown) => res,
}));
vi.mock('@/lib/formula/sync', () => ({ syncCalculatedFields: vi.fn(async () => undefined) }));
vi.mock('@/lib/dev-logger', () => ({ devLogger: { request: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));

const tx = {
  execute: async () => { H.ops.push('lock'); return []; },
  select: () => {
    const c: Record<string, unknown> = {};
    c['from'] = (t: object) => { H.ops.push(`select:${getTableName(t as never)}`); return c; };
    for (const k of ['innerJoin', 'where', 'limit']) c[k] = () => c;
    c['for'] = async (mode: string) => { H.ops.push(`for:${mode}`); return [{ currentContacts: H.current, maxContacts: H.max }]; };
    return c;
  },
  insert: (t: object) => ({
    values: () => ({
      returning: async () => {
        H.ops.push(`insert:${getTableName(t as never)}`);
        return [{ id: 'c-1', firstName: 'Ada', lastName: 'Lovelace', tenantId: 't' }];
      },
    }),
  }),
  update: (t: object) => ({ set: () => ({ where: async () => { H.ops.push(`update:${getTableName(t as never)}`); return []; } }) }),
};
vi.mock('@/drizzle/db', () => ({ db: { transaction: async (cb: (t: unknown) => unknown) => cb(tx) } }));

beforeEach(() => {
  H.ops = [];
  H.current = 5;
  H.max = 5;
  H.enforce = true;
  H.gate = null;
  H.checked = [];
});

async function create() {
  const { POST } = await import('@/app/api/v1/contacts/route');
  const res = await (POST as unknown as (r: NextRequest) => Promise<Response>)(new NextRequest('http://localhost/api/v1/contacts', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ first_name: 'Ada', last_name: 'Lovelace', email: 'ada@acme.test' }),
  }));
  return { status: res.status, body: await res.json() };
}

describe('POST /api/v1/contacts plan limit (finder3 #9)', () => {
  it('asks the same pre-flight as the tenant door, and returns its 402', async () => {
    H.gate = NextResponse.json({ error: 'Plan limit reached for contacts' }, { status: 402 });
    const res = await create();
    expect(H.checked).toEqual(['contacts']);
    expect(res.status).toBe(402);
    expect(H.ops).toEqual([]);
  });

  it('at the limit under the tenant lock: 402, no contact, no counter bump', async () => {
    const res = await create();
    expect(res.status).toBe(402);
    expect(res.body).toMatchObject({ kind: 'contacts', limit: 5, actual: 6 });
    expect(H.ops).toEqual(['lock', 'select:tenants', 'for:update']);
  });

  it('below the limit: the contact and the counter bump commit together', async () => {
    H.current = 4;
    const res = await create();
    expect(res.status).toBe(201);
    expect(H.ops).toEqual(['lock', 'select:tenants', 'for:update', 'insert:contacts', 'update:tenants']);
  });

  it('unlimited plan or enforcement off: no ceiling read', async () => {
    H.max = null;
    expect((await create()).status).toBe(201);
    H.enforce = false;
    H.ops = [];
    expect((await create()).status).toBe(201);
    expect(H.ops).toEqual(['lock', 'insert:contacts', 'update:tenants']);
  });
});
