/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #5308 (batch rest-4): twelve tenant routes read `readJsonBody` straight into
 * their handlers. Each now parses the body with its Zod schema
 * (`lib/api/schemas/rest-4.ts`) through `validateBody`.
 *
 * For every route this drives the real handler twice:
 *  - an invalid body answers 400 with no database write;
 *  - a minimal valid body still answers the status it did before.
 * Row-returning responses are also checked for `tenantId` (#5061).
 *
 * The database is a recording proxy: every chain resolves to the next queued
 * result (default `[]`), and every root call is logged, so "no DB write" is
 * "no insert/update/delete/transaction/execute call" (and no call at all
 * where the handler reads nothing before the body).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const TENANT = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const ID_A = '33333333-3333-4333-8333-333333333333';
const ID_B = '44444444-4444-4444-8444-444444444444';

const H = vi.hoisted(() => {
  const state = { calls: [] as string[], queue: [] as unknown[] };
  const chain = (): unknown => {
    const target = function () { /* callable chain node */ };
    const proxy: unknown = new Proxy(target, {
      get(_t, prop) {
        if (prop === 'then') {
          return (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
            Promise.resolve(state.queue.length ? state.queue.shift() : []).then(resolve, reject);
        }
        return proxy;
      },
      apply: () => proxy,
    });
    return proxy;
  };
  const db: Record<string, unknown> = new Proxy({}, {
    get(_t, prop) {
      if (prop === 'transaction') {
        return async (fn: (tx: unknown) => unknown) => { state.calls.push('transaction'); return fn(db); };
      }
      if (prop === 'query') { state.calls.push('query'); return chain(); }
      return () => { state.calls.push(String(prop)); return chain(); };
    },
  });
  return { state, db };
});

vi.mock('@/drizzle/db', () => ({ db: H.db }));
vi.mock('@/lib/auth/middleware', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/auth/middleware')>();
  return {
    ...actual,
    requireAuth: vi.fn(async () => ({
      userId: USER, tenantId: TENANT, isAdmin: true, isSuperAdmin: false,
      roleSlug: 'admin', permissions: {}, authMethod: 'jwt',
    })),
  };
});
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: (fn: unknown) => fn }));
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: vi.fn(async () => null) }));
vi.mock('@/lib/api/concurrency', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api/concurrency')>();
  return {
    ...actual,
    concurrencyGuard: vi.fn((...a: unknown[]) => (a.length > 2 ? Promise.resolve(null) : null)),
  };
});
vi.mock('@/lib/audit', () => ({
  logAudit: vi.fn(async () => undefined),
  bulkIdsAudit: vi.fn((x: unknown) => x),
}));
vi.mock('@/lib/errors-server', () => ({
  logError: vi.fn(async () => undefined),
  tenantMeta: vi.fn(() => ({})),
}));
vi.mock('@/lib/rbac/enforce', () => ({
  enforceFieldWrite: vi.fn(async (_c: unknown, _e: string, body: unknown) => ({ body, stripped: [] })),
}));
vi.mock('@/lib/db/rls', () => ({
  setIncludeDeleted: vi.fn(async () => undefined),
  clearIncludeDeleted: vi.fn(async () => undefined),
}));
vi.mock('@/lib/trash/restore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/trash/restore')>();
  return { ...actual, restoreTrashRow: vi.fn(async () => ({ status: 'restored' })) };
});
vi.mock('@/lib/webhooks/dlq', () => ({
  bulkRetryDLQ: vi.fn(async () => ({ succeeded: 1, failed: 0 })),
  listDLQEntries: vi.fn(async () => ({ entries: [] })),
  purgeDLQEntry: vi.fn(async () => true),
  purgeOldDLQEntries: vi.fn(async () => 0),
}));
vi.mock('@/lib/email/service', () => ({ sendEmail: vi.fn(async () => ({ success: true })) }));

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

function jsonReq(path: string, body: unknown, method = 'POST'): NextRequest {
  return new NextRequest(`http://localhost${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

const params = { params: Promise.resolve({ id: ID_A }) };
const WRITES = new Set(['insert', 'update', 'delete', 'transaction', 'execute']);
const writes = () => H.state.calls.filter((c) => WRITES.has(c));

async function call(mod: string, verb: string, path: string, body: unknown): Promise<Response> {
  const route = (await import(mod)) as Record<string, Handler>;
  return route[verb]!(jsonReq(path, body, verb), params);
}

beforeEach(() => {
  H.state.calls = [];
  H.state.queue = [];
});

interface Case {
  name: string;
  mod: string;
  verb?: string;
  path: string;
  invalid: unknown;
  valid: unknown;
  validStatus: number;
  queue?: unknown[];
  /** Routes that read a row before the body. */
  invalidQueue?: unknown[];
}

const CASES: Case[] = [
  {
    name: 'subscriptions/[id] PUT',
    mod: '@/app/api/tenant/subscriptions/[id]/route', verb: 'PUT', path: `/api/tenant/subscriptions/${ID_A}`,
    invalid: { autoRenew: 'yes' },
    valid: { name: 'Gold support' }, validStatus: 200,
    queue: [[{ id: ID_A, status: 'active' }], [{ id: ID_A, tenantId: TENANT, name: 'Gold support' }]],
  },
  {
    name: 'tasks/bulk POST',
    mod: '@/app/api/tenant/tasks/bulk/route', path: '/api/tenant/tasks/bulk',
    invalid: { action: 'archive', task_ids: ['t1'] },
    valid: { action: 'archive', task_ids: [ID_A] }, validStatus: 200,
    queue: [[{ id: ID_A }], { rowCount: 1 }],
  },
  {
    name: 'teams/[id]/members POST',
    mod: '@/app/api/tenant/teams/[id]/members/route', path: `/api/tenant/teams/${ID_A}/members`,
    invalid: { userId: 'u1' },
    valid: { userId: ID_B }, validStatus: 201,
    invalidQueue: [[{ id: ID_A }]],
    queue: [[{ id: ID_A }], [{ id: ID_B, tenantId: TENANT, teamId: ID_A, userId: ID_B, role: 'member' }]],
  },
  {
    name: 'teams/[id] PATCH',
    mod: '@/app/api/tenant/teams/[id]/route', verb: 'PATCH', path: `/api/tenant/teams/${ID_A}`,
    invalid: { managerId: 'boss' },
    valid: { name: 'Inside sales' }, validStatus: 200,
    queue: [[{ id: ID_A, tenantId: TENANT, name: 'Inside sales' }]],
  },
  {
    name: 'tickets/[id]/replies POST',
    mod: '@/app/api/tenant/tickets/[id]/replies/route', path: `/api/tenant/tickets/${ID_A}/replies`,
    invalid: { body: '   ' },
    valid: { body: 'Looking into it', is_internal: true }, validStatus: 201,
    queue: [[{ id: ID_A, subject: 'Help', firstResponseAt: null }], [{ id: ID_B, tenantId: TENANT, body: 'Looking into it' }]],
  },
  {
    name: 'tickets/bulk POST',
    mod: '@/app/api/tenant/tickets/bulk/route', path: '/api/tenant/tickets/bulk',
    invalid: { action: 'merge', ticket_ids: [ID_A] },
    valid: { action: 'priority', ticket_ids: [ID_A], payload: { priority: 'high' } }, validStatus: 200,
    queue: [[{ id: ID_A, status: 'open' }], [{ id: ID_A }]],
  },
  {
    name: 'trash PATCH',
    mod: '@/app/api/tenant/trash/route', verb: 'PATCH', path: '/api/tenant/trash',
    invalid: { id: 'x1', resource_type: 'contact' },
    valid: { id: ID_A, resource_type: 'contact' }, validStatus: 200,
  },
  {
    name: 'trash DELETE',
    mod: '@/app/api/tenant/trash/route', verb: 'DELETE', path: '/api/tenant/trash',
    invalid: { purge_all: 'yes' },
    valid: { id: ID_A, resource_type: 'contact' }, validStatus: 200,
    queue: [{ rowCount: 1 }],
  },
  {
    name: 'trash/settings PUT',
    mod: '@/app/api/tenant/trash/settings/route', verb: 'PUT', path: '/api/tenant/trash/settings',
    invalid: { retention_days: '30' },
    valid: { retention_days: 30 }, validStatus: 200,
  },
  {
    name: 'user/preferences PUT',
    mod: '@/app/api/tenant/user/preferences/route', verb: 'PUT', path: '/api/tenant/user/preferences',
    invalid: { pinned: 'contacts' },
    valid: { pinned: ['/tenant/contacts'] }, validStatus: 200,
    queue: [[{ metadata: {} }]],
  },
  {
    name: 'views POST',
    mod: '@/app/api/tenant/views/route', path: '/api/tenant/views',
    invalid: { name: 'Hot', entity_type: 'leads', filters: ['status'] },
    valid: { name: 'Hot', entity_type: 'leads', filters: { status: 'hot' } }, validStatus: 201,
    queue: [[{ id: ID_B, tenantId: TENANT, name: 'Hot' }]],
  },
  {
    name: 'views/[id] PATCH',
    mod: '@/app/api/tenant/views/[id]/route', verb: 'PATCH', path: `/api/tenant/views/${ID_A}`,
    invalid: { is_default: 'true' },
    valid: { name: 'Hotter' }, validStatus: 200,
    invalidQueue: [[{ id: ID_A, userId: USER, tenantId: TENANT }]],
    queue: [[{ id: ID_A, userId: USER, tenantId: TENANT }], [{ id: ID_A, tenantId: TENANT, name: 'Hotter' }]],
  },
  {
    name: 'webhooks/dlq POST',
    mod: '@/app/api/tenant/webhooks/dlq/route', path: '/api/tenant/webhooks/dlq',
    invalid: { action: 'retry', ids: ['d1'] },
    valid: { action: 'retry', ids: [ID_A] }, validStatus: 200,
  },
];

describe('rest-4 routes validate their bodies with Zod (#5308)', () => {
  for (const c of CASES) {
    it(`${c.name}: an invalid body is a 400 with no DB write`, async () => {
      H.state.queue = [...(c.invalidQueue ?? [])];
      const res = await call(c.mod, c.verb ?? 'POST', c.path, c.invalid);
      expect(res.status, await res.clone().text()).toBe(400);
      const body = (await res.json()) as { error?: unknown };
      expect(body.error).toBe('Validation failed');
      expect(writes()).toEqual([]);
      if (!c.invalidQueue) expect(H.state.calls).toEqual([]);
    });

    it(`${c.name}: a minimal valid body keeps its old status`, async () => {
      H.state.queue = [...(c.queue ?? [])];
      const res = await call(c.mod, c.verb ?? 'POST', c.path, c.valid);
      expect(res.status, await res.clone().text()).toBe(c.validStatus);
      // #5061: no row this batch returns carries the tenant key.
      expect(await res.text()).not.toContain(TENANT);
    });
  }

  it('tasks/bulk rejects a field_key that would break out of the jsonb path', async () => {
    const res = await call('@/app/api/tenant/tasks/bulk/route', 'POST', '/api/tenant/tasks/bulk', {
      action: 'update_field', task_ids: [ID_A], payload: { field_key: 'a"}', field_value: 1 },
    });
    expect(res.status).toBe(400);
    expect(H.state.calls).toEqual([]);
  });

  it('trash PATCH keeps its own per-item check for the bulk shape', async () => {
    const res = await call('@/app/api/tenant/trash/route', 'PATCH', '/api/tenant/trash', { items: [{ id: 7 }] });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('INVALID_BULK_ITEM');
    expect(writes()).toEqual([]);
  });

  it('subscriptions/[id] PUT accepts an ISO cancelledAt (parsed to a Date for the timestamp column)', async () => {
    H.state.queue = [[{ id: ID_A, status: 'active' }], [{ id: ID_A, name: 'Gold' }]];
    const res = await call('@/app/api/tenant/subscriptions/[id]/route', 'PUT', `/api/tenant/subscriptions/${ID_A}`, {
      cancelledAt: '2026-12-01T00:00:00Z',
    });
    expect(res.status).toBe(200);
  });
});
