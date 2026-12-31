/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #5308 (batch rest-3): twelve tenant routes read `readJsonBody` straight into
 * their handlers. Each now parses the body with its Zod schema
 * (`lib/api/schemas/rest-3.ts`) through `validateBody`.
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
      roleSlug: 'admin', permissions: {}, authMethod: 'api_key',
    })),
    requireCsrf: vi.fn(() => null),
  };
});
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: (fn: unknown) => fn }));
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: vi.fn(async () => null) }));
vi.mock('@/lib/api/concurrency', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api/concurrency')>();
  return {
    ...actual,
    // The 2-argument overload builds a SQL fragment; the 5-argument one reads the row.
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
vi.mock('@/lib/realtime/publish', () => ({ publishUnreadCount: vi.fn(async () => undefined) }));
vi.mock('@/lib/db/soft-delete', () => ({ withSoftDelete: vi.fn((fn: (tx: unknown) => unknown) => fn(H.db)) }));
vi.mock('@/lib/partners', () => ({
  registerDeal: vi.fn((_p: string, tenantId: string) => ({ id: ID_B, tenantId, dealTitle: 'Big' })),
  getPartnerDealRegistrations: vi.fn(() => []),
  getPartnerById: vi.fn(() => ({ id: ID_A })),
  checkConflict: vi.fn(() => null),
}));
vi.mock('@/lib/integrations/registry', () => ({
  executeAction: vi.fn(async () => ({ success: true })),
  getAllProviders: vi.fn(() => []),
  getProviderDef: vi.fn(() => ({ id: 'slack', configFields: [] })),
}));
vi.mock('@/lib/integrations/config-policy', () => ({ integrationConfigResponse: vi.fn(() => null) }));
vi.mock('@/lib/integrations/config-credentials', () => ({
  splitConfigCredentials: vi.fn(() => ({ publicConfig: {}, credentialKeys: [] })),
  mergeKeepingSecretKeys: vi.fn((_a: unknown, b: unknown) => b),
}));
vi.mock('@/lib/plugins/engine', () => ({ executePluginAction: vi.fn(async () => ({ success: true })) }));
vi.mock('@/lib/crypto', () => ({ encrypt: vi.fn(() => 'enc') }));
vi.mock('@/lib/state/transition', () => ({ transitionStatus: vi.fn(async () => ({ ok: true })) }));
vi.mock('@/lib/email/service', () => ({ sendEmail: vi.fn(async () => ({ success: true, provider: 'smtp' })) }));

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

function jsonReq(path: string, body: unknown, method = 'POST'): NextRequest {
  return new NextRequest(`http://localhost${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

const params = { params: Promise.resolve({ id: ID_A, quoteId: ID_A }) };
const WRITES = new Set(['insert', 'update', 'delete', 'transaction', 'execute']);
const writes = () => H.state.calls.filter((c) => WRITES.has(c));

async function call(mod: string, verb: string, path: string, body: unknown): Promise<Response> {
  const route = (await import(mod)) as Record<string, Handler>;
  return route[verb]!(jsonReq(path, body, verb), params);
}

beforeEach(() => {
  H.state.calls = [];
  H.state.queue = [];
  process.env['ENCRYPTION_KEY'] = 'k'.repeat(64);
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

const NOW = new Date('2026-12-30T00:00:00Z');
const SSO_BODY = {
  name: 'Okta', issuer: 'https://acme.okta.com', client_id: 'cid', client_secret: 's3cret', email_domains: ['acme.com'],
};
const SSO_ROW = { id: ID_A, providerType: 'oidc', name: 'Okta', config: {}, isActive: false, createdAt: NOW, updatedAt: NOW };

const CASES: Case[] = [
  {
    name: 'notes/bulk POST',
    mod: '@/app/api/tenant/notes/bulk/route', path: '/api/tenant/notes/bulk',
    invalid: { entity_type: 'invoice', entity_ids: [ID_A], content: 'hi' },
    valid: { entity_type: 'contact', entity_ids: [ID_A], content: 'Called, left a message' }, validStatus: 200,
    queue: [[{ id: ID_A }]],
  },
  {
    name: 'notifications/matrix PATCH',
    mod: '@/app/api/tenant/notifications/matrix/route', verb: 'PATCH', path: '/api/tenant/notifications/matrix',
    invalid: { matrix: { deal_won: { email: 'yes' } } },
    valid: { matrix: { deal_won: { email: true } } }, validStatus: 200,
    queue: [[{ id: ID_A }]],
  },
  {
    name: 'notifications PATCH',
    mod: '@/app/api/tenant/notifications/route', verb: 'PATCH', path: '/api/tenant/notifications',
    invalid: { id: 'n1' },
    valid: { markAllRead: true }, validStatus: 200,
  },
  {
    name: 'notifications DELETE',
    mod: '@/app/api/tenant/notifications/route', verb: 'DELETE', path: '/api/tenant/notifications',
    invalid: { id: 42 },
    valid: { id: ID_A }, validStatus: 200,
    queue: [[{ id: ID_A }]],
  },
  {
    name: 'offers/[quoteId]/send POST',
    mod: '@/app/api/tenant/offers/[quoteId]/send/route', path: `/api/tenant/offers/${ID_A}/send`,
    invalid: { to_email: 'buyer-at-example' },
    valid: { to_email: 'buyer@example.com' }, validStatus: 200,
    invalidQueue: [{ id: ID_A, tenantId: TENANT, status: 'draft', contactId: null, metadata: {} }],
    queue: [{ id: ID_A, tenantId: TENANT, status: 'draft', contactId: null, metadata: {} }],
  },
  {
    name: 'orders/[id] PUT',
    mod: '@/app/api/tenant/orders/[id]/route', verb: 'PUT', path: `/api/tenant/orders/${ID_A}`,
    invalid: { status: 'teleported' },
    valid: { title: 'Rush order' }, validStatus: 200,
    queue: [[{ id: ID_A }], [{ id: ID_A, tenantId: TENANT, title: 'Rush order' }]],
  },
  {
    name: 'partners/[id]/deals POST',
    mod: '@/app/api/tenant/partners/[id]/deals/route', path: `/api/tenant/partners/${ID_A}/deals`,
    invalid: { dealTitle: 'Big', contactName: 'Ann', contactEmail: 'ann@example.com', expectedValue: '5000' },
    valid: { dealTitle: 'Big', contactName: 'Ann', contactEmail: 'ann@example.com', expectedValue: 5000 }, validStatus: 201,
  },
  {
    name: 'plugin-engine/actions POST',
    mod: '@/app/api/tenant/plugin-engine/actions/route', path: '/api/tenant/plugin-engine/actions',
    invalid: { instance_id: 'i1', action: 'send' },
    valid: { instance_id: ID_A, action: 'send' }, validStatus: 200,
    queue: [[{ id: ID_A, tenantId: TENANT, type: 'slack', name: 'S', config: {}, isActive: true, createdAt: NOW }]],
  },
  {
    name: 'plugin-engine POST',
    mod: '@/app/api/tenant/plugin-engine/route', path: '/api/tenant/plugin-engine',
    invalid: { provider_id: 'slack', name: 'S', config: 'token=x' },
    valid: { provider_id: 'slack', name: 'S', config: {} }, validStatus: 201,
    queue: [[{ id: ID_A, tenantId: TENANT, type: 'slack', name: 'S', config: {}, isActive: true, createdAt: NOW }]],
  },
  {
    name: 'plugin-engine PATCH',
    mod: '@/app/api/tenant/plugin-engine/route', verb: 'PATCH', path: '/api/tenant/plugin-engine',
    invalid: { id: ID_A, enabled: 'no' },
    valid: { id: ID_A, enabled: false }, validStatus: 200,
    queue: [[{ id: ID_A, updatedAt: NOW }]],
  },
  {
    name: 'plugins/[id]/execute POST',
    mod: '@/app/api/tenant/plugins/[id]/execute/route', path: `/api/tenant/plugins/${ID_A}/execute`,
    invalid: { action: 'ping', params: ['a'] },
    valid: { action: 'ping' }, validStatus: 200,
    queue: [[{ id: ID_A, tenantId: TENANT, status: 'active', createdAt: NOW, lastUsedAt: null }]],
  },
  {
    name: 'plugins/[id] PATCH',
    mod: '@/app/api/tenant/plugins/[id]/route', verb: 'PATCH', path: `/api/tenant/plugins/${ID_A}`,
    invalid: { baseUrl: 'not a url' },
    valid: { name: 'Renamed' }, validStatus: 200,
    queue: [[{ id: ID_A, name: 'Renamed', status: 'active' }]],
  },
  {
    name: 'sso/providers POST',
    mod: '@/app/api/tenant/sso/providers/route', path: '/api/tenant/sso/providers',
    invalid: { ...SSO_BODY, email_domains: 'acme.com' },
    valid: SSO_BODY, validStatus: 201,
    queue: [[SSO_ROW]],
  },
  {
    name: 'sso/providers/[id] PATCH',
    mod: '@/app/api/tenant/sso/providers/[id]/route', verb: 'PATCH', path: `/api/tenant/sso/providers/${ID_A}`,
    invalid: { ...SSO_BODY, is_active: 'true' },
    valid: SSO_BODY, validStatus: 200,
    invalidQueue: [[{ id: ID_A, tenantId: TENANT, config: {} }]],
    queue: [[{ id: ID_A, tenantId: TENANT, config: {} }], [SSO_ROW]],
  },
];

describe('rest-3 routes validate their bodies with Zod (#5308)', () => {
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

  it('sso/providers keeps its own required-field messages', async () => {
    const res = await call('@/app/api/tenant/sso/providers/route', 'POST', '/api/tenant/sso/providers', { ...SSO_BODY, name: '' });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { message: string } }).error.message).toBe('name is required');
    expect(writes()).toEqual([]);
  });

  it('notifications DELETE without a body still clears all', async () => {
    const { DELETE } = (await import('@/app/api/tenant/notifications/route')) as unknown as Record<string, Handler>;
    const res = await DELETE!(new NextRequest('http://localhost/api/tenant/notifications', { method: 'DELETE' }), params);
    expect(res.status).toBe(200);
  });

  it('partners/[id]/deals GET strips tenantId', async () => {
    const { getPartnerDealRegistrations } = await import('@/lib/partners');
    vi.mocked(getPartnerDealRegistrations).mockReturnValueOnce([{ id: ID_B, tenantId: TENANT } as never]);
    const { GET } = (await import('@/app/api/tenant/partners/[id]/deals/route')) as unknown as Record<string, Handler>;
    const res = await GET!(new NextRequest(`http://localhost/api/tenant/partners/${ID_A}/deals`), params);
    expect(res.status).toBe(200);
    expect(await res.text()).not.toContain(TENANT);
  });
});
