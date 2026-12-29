/**
 * Runtime audit 2026-12-29, gaps G3/G4/G6 (migration 0162): projects, contracts and
 * subscriptions can name the deal (and contracts the quote) they came from.
 *
 * Linked ids are plain FKs, so the API must refuse an id that is not a live record of
 * the caller's tenant, and a record started from a deal inherits the deal's customer.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { PgDialect } from 'drizzle-orm/pg-core';

const TENANT = 'a1111111-1111-4111-8111-111111111111';
const DEAL = 'd4444444-4444-4444-8444-444444444444';
const CONTACT = 'c5555555-5555-4555-8555-555555555555';
const COMPANY = 'e6666666-6666-4666-8666-666666666666';
const FOREIGN = 'f7777777-7777-4777-8777-777777777777';
const dialect = new PgDialect({} as never);

const h = vi.hoisted(() => {
  const state = {
    /** ids that exist in TENANT, by table */
    live: {} as Record<string, Set<string>>,
    deal: null as { contact_id: string | null; company_id: string | null } | null,
    inserted: [] as Record<string, unknown>[],
    executed: [] as { sql: string; params: unknown[] }[],
  };
  return { state };
});

vi.mock('@/drizzle/db', () => ({
  db: {
    execute: vi.fn(async (q: unknown) => {
      const r = dialect.sqlToQuery(q as never);
      h.state.executed.push({ sql: r.sql, params: r.params });
      if (r.sql.includes('SELECT contact_id, company_id FROM deals')) {
        return { rows: h.state.deal && r.params.includes(TENANT) ? [h.state.deal] : [] };
      }
      const table = /FROM "(\w+)"/.exec(r.sql)?.[1] ?? '';
      const [id, tenant] = r.params as string[];
      const found = tenant === TENANT && Boolean(h.state.live[table]?.has(id!));
      return { rows: [{ found }] };
    }),
    insert: vi.fn(() => ({
      values: (v: Record<string, unknown>) => {
        h.state.inserted.push(v);
        return { returning: async () => [{ id: 'new-id', tenantId: TENANT, ...v }] };
      },
    })),
  },
}));
vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: vi.fn(async () => ({ tenantId: TENANT, userId: 'u-1', permissions: {} })),
  requirePerm: vi.fn(() => undefined),
}));
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: vi.fn(async () => null) }));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: <H>(fn: H): H => fn }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined) }));
vi.mock('@/lib/modules/registry', () => ({ ModuleRegistry: { checkPlanGate: vi.fn(async () => ({ ok: true })) } }));

import { firstForeignRef, dealParties } from '@/lib/records/tenant-refs';
import { db } from '@/drizzle/db';

function post(url: string, body: unknown) {
  return new NextRequest(new URL(url, 'http://localhost:3000'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  h.state.live = { deals: new Set([DEAL]), contacts: new Set([CONTACT]), companies: new Set([COMPANY]), quotes: new Set() };
  h.state.deal = { contact_id: CONTACT, company_id: COMPANY };
  h.state.inserted = [];
  h.state.executed = [];
});

describe('firstForeignRef', () => {
  it('accepts live ids of this tenant and skips empty values', async () => {
    expect(await firstForeignRef(db as never, TENANT, { deal_id: DEAL, contact_id: CONTACT, company_id: null, quote_id: '' })).toBeNull();
  });

  it('names the first id that is not this tenant\'s', async () => {
    expect(await firstForeignRef(db as never, TENANT, { deal_id: DEAL, contact_id: FOREIGN })).toBe('contact_id');
  });

  it('scopes every lookup to the tenant and to live rows', async () => {
    await firstForeignRef(db as never, TENANT, { deal_id: DEAL });
    const q = h.state.executed[0]!;
    expect(q.sql).toContain('tenant_id = $2');
    expect(q.sql).toContain('deleted_at IS NULL');
    expect(q.params).toEqual([DEAL, TENANT]);
  });

  it('dealParties returns the deal\'s customer, or null outside the tenant', async () => {
    expect(await dealParties(db as never, TENANT, DEAL)).toEqual({ contactId: CONTACT, companyId: COMPANY });
    expect(await dealParties(db as never, 'b0000000-0000-4000-8000-000000000000', DEAL)).toBeNull();
  });
});

describe('POST /api/tenant/projects with deal_id', () => {
  it('links the deal and inherits its contact and company', async () => {
    const { POST } = await import('@/app/api/tenant/projects/route');
    const res = await (POST as unknown as (r: NextRequest) => Promise<Response>)(post('/api/tenant/projects', { name: 'Rollout', deal_id: DEAL }));
    expect(res.status, await res.clone().text()).toBe(201);
    expect(h.state.inserted[0]).toMatchObject({ tenantId: TENANT, dealId: DEAL, contactId: CONTACT, companyId: COMPANY });
  });

  it('an explicit contact wins over the deal\'s', async () => {
    h.state.live.contacts!.add(FOREIGN.replace('f777', 'c999'));
    const other = FOREIGN.replace('f777', 'c999');
    const { POST } = await import('@/app/api/tenant/projects/route');
    const res = await (POST as unknown as (r: NextRequest) => Promise<Response>)(post('/api/tenant/projects', { name: 'Rollout', deal_id: DEAL, contact_id: other }));
    expect(res.status).toBe(201);
    expect(h.state.inserted[0]).toMatchObject({ contactId: other, companyId: COMPANY });
  });

  it('refuses a deal from another tenant and writes nothing', async () => {
    const { POST } = await import('@/app/api/tenant/projects/route');
    const res = await (POST as unknown as (r: NextRequest) => Promise<Response>)(post('/api/tenant/projects', { name: 'Rollout', deal_id: FOREIGN }));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ ok: false, error: { code: 'INVALID_REFERENCE', message: expect.stringContaining('deal_id') } });
    expect(h.state.inserted).toHaveLength(0);
  });

  it('a project without links stays unlinked', async () => {
    const { POST } = await import('@/app/api/tenant/projects/route');
    const res = await (POST as unknown as (r: NextRequest) => Promise<Response>)(post('/api/tenant/projects', { name: 'Internal' }));
    expect(res.status).toBe(201);
    expect(h.state.inserted[0]).toMatchObject({ dealId: null, contactId: null, companyId: null });
  });
});

describe('POST /api/tenant/contracts with deal_id / quote_id', () => {
  it('links the deal and inherits its customer', async () => {
    const { POST } = await import('@/app/api/tenant/contracts/route');
    const res = await (POST as unknown as (r: NextRequest) => Promise<Response>)(post('/api/tenant/contracts', { title: 'MSA', deal_id: DEAL }));
    expect(res.status, await res.clone().text()).toBe(201);
    expect(h.state.inserted[0]).toMatchObject({ tenantId: TENANT, dealId: DEAL, quoteId: null, contactId: CONTACT, companyId: COMPANY });
  });

  it('refuses a quote that is not this tenant\'s', async () => {
    const { POST } = await import('@/app/api/tenant/contracts/route');
    const res = await (POST as unknown as (r: NextRequest) => Promise<Response>)(post('/api/tenant/contracts', { title: 'MSA', quote_id: FOREIGN }));
    expect(res.status).toBe(400);
    expect(h.state.inserted).toHaveLength(0);
  });
});
