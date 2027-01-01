/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #5308 (batch api-b-2): twelve tenant routes read `readJsonBody` straight into
 * their handlers. Each now parses the body with its Zod schema
 * (`lib/api/schemas/api-b-2.ts`) through `validateBody`.
 *
 * For every route this drives the real handler twice:
 *  - an invalid body answers 400 before any database call;
 *  - a minimal valid body still answers the status it did before.
 * Row-returning responses are also checked for `tenantId` (#5061).
 *
 * The database is a recording proxy: every chain resolves to the next queued
 * result (default `[]`), and every root call is logged, so "no DB write" is
 * "no DB call at all".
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
    requireCsrf: vi.fn(() => null),
  };
});
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: (fn: unknown) => fn }));
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: vi.fn(async () => null) }));
vi.mock('@/lib/ai/plan-gate', () => ({ requireAiFeature: vi.fn(async () => null) }));
vi.mock('@/lib/usage/middleware', () => ({ limitsEnforce: vi.fn(() => false) }));
vi.mock('@/lib/audit', () => ({
  logAudit: vi.fn(async () => undefined),
  bulkIdsAudit: vi.fn((x: unknown) => x),
}));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined) }));
vi.mock('@/lib/rbac/enforce', () => ({
  enforceFieldWrite: vi.fn(async (_c: unknown, _e: string, body: unknown) => ({ body, stripped: [] })),
}));
vi.mock('@/lib/templates/resolve', () => ({
  resolveTemplate: vi.fn(async () => ({ name: 'Real estate' })),
  listActiveTemplates: vi.fn(async () => []),
}));
vi.mock('@/lib/templates/apply-template', () => ({ applyTemplate: vi.fn(async () => ({ created: {} })) }));
vi.mock('@/lib/email/service', () => ({ sendEmail: vi.fn(async () => ({ success: true, provider: 'smtp' })) }));
vi.mock('@/lib/lead-warming/reply-analyzer', () => ({
  processIncomingReply: vi.fn(async () => ({ intent: 'positive' })),
}));

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

function jsonReq(path: string, body: unknown, method = 'POST'): NextRequest {
  return new NextRequest(`http://localhost${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

const params = { params: Promise.resolve({ id: ID_A }) };

async function call(mod: string, verb: string, path: string, body: unknown): Promise<Response> {
  const route = (await import(mod)) as Record<string, Handler>;
  return route[verb]!(jsonReq(path, body, verb), params);
}

const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));

beforeEach(() => {
  H.state.calls = [];
  H.state.queue = [];
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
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
}

const CAMPAIGN_ROW = { id: ID_A, tenantId: TENANT, name: 'Diwali', status: 'draft' };

const CASES: Case[] = [
  {
    name: 'industry-templates POST',
    mod: '@/app/api/tenant/industry-templates/route', path: '/api/tenant/industry-templates',
    invalid: { templateId: 42 },
    valid: { templateId: 'real-estate' }, validStatus: 200,
  },
  {
    name: 'integrations/[id] PATCH',
    mod: '@/app/api/tenant/integrations/[id]/route', verb: 'PATCH', path: `/api/tenant/integrations/${ID_A}`,
    invalid: { is_active: 'yes' },
    valid: { is_active: false }, validStatus: 200,
    queue: [[{ id: ID_A, is_active: false }]],
  },
  {
    name: 'integrations/telegram/test POST',
    mod: '@/app/api/tenant/integrations/telegram/test/route', path: '/api/tenant/integrations/telegram/test',
    invalid: { bot_token: '../../evil', chat_id: '1' },
    valid: { bot_token: '123456:ABCDEFGHIJKLMNOPQRSTUVWXYZ_abc', chat_id: -100123 }, validStatus: 200,
  },
  {
    name: 'invoices/[id]/send POST',
    mod: '@/app/api/tenant/invoices/[id]/send/route', path: `/api/tenant/invoices/${ID_A}/send`,
    invalid: { to_email: 'not-an-email' },
    valid: { to_email: 'billing@example.com' }, validStatus: 200,
    queue: [
      { id: ID_A, tenantId: TENANT, status: 'draft', contactId: null, title: 'T', invoiceNumber: 'INV-1', totalAmount: '10' },
      [{ id: ID_A }],
    ],
  },
  {
    name: 'jobs/dead-letter PATCH',
    mod: '@/app/api/tenant/jobs/dead-letter/route', verb: 'PATCH', path: '/api/tenant/jobs/dead-letter',
    invalid: { id: ID_A, action: 'purge' },
    valid: { id: ID_A, action: 'retry' }, validStatus: 200,
    queue: [[{ status: 'failed' }], [{ id: ID_A }]],
  },
  {
    name: 'kb/articles/[id] PATCH',
    mod: '@/app/api/tenant/kb/articles/[id]/route', verb: 'PATCH', path: `/api/tenant/kb/articles/${ID_A}`,
    invalid: { status: 'live' },
    valid: { title: 'Renamed' }, validStatus: 200,
    queue: [[{ id: ID_A, tenantId: TENANT, title: 'Renamed' }]],
  },
  {
    name: 'kb/articles/[id] POST (feedback)',
    mod: '@/app/api/tenant/kb/articles/[id]/route', path: `/api/tenant/kb/articles/${ID_A}`,
    invalid: { action: 'love' },
    valid: { action: 'helpful' }, validStatus: 200,
  },
  {
    name: 'kb/categories/[id] PATCH',
    mod: '@/app/api/tenant/kb/categories/[id]/route', verb: 'PATCH', path: `/api/tenant/kb/categories/${ID_A}`,
    invalid: { name: 'x'.repeat(101) },
    valid: { name: 'Billing' }, validStatus: 200,
    queue: [[{ id: ID_A, tenantId: TENANT, name: 'Billing' }]],
  },
  {
    name: 'lead-warming/campaigns POST',
    mod: '@/app/api/tenant/lead-warming/campaigns/route', path: '/api/tenant/lead-warming/campaigns',
    invalid: { name: '   ' },
    valid: { name: 'Diwali' }, validStatus: 201,
    queue: [[CAMPAIGN_ROW]],
  },
  {
    name: 'lead-warming/campaigns/[id] PATCH',
    mod: '@/app/api/tenant/lead-warming/campaigns/[id]/route', verb: 'PATCH', path: `/api/tenant/lead-warming/campaigns/${ID_A}`,
    invalid: { status: 'running' },
    valid: { status: 'active' }, validStatus: 200,
    queue: [[{ id: ID_A, status: 'draft' }], [{ ...CAMPAIGN_ROW, status: 'active' }]],
  },
  {
    name: 'lead-warming/events POST',
    mod: '@/app/api/tenant/lead-warming/events/route', path: '/api/tenant/lead-warming/events',
    invalid: { name: 'Holi', event_month: 13, event_day: 1 },
    valid: { name: 'Holi', event_month: 3, event_day: 14 }, validStatus: 201,
    queue: [[{ id: ID_B, tenantId: TENANT, name: 'Holi' }]],
  },
  {
    name: 'lead-warming/replies POST',
    mod: '@/app/api/tenant/lead-warming/replies/route', path: '/api/tenant/lead-warming/replies',
    invalid: { message_id: 'm1', reply_content: 'Thanks!' },
    valid: { message_id: ID_A, reply_content: 'Thanks!' }, validStatus: 201,
    queue: [[{ id: ID_A }]],
  },
  {
    name: 'leads/bulk POST',
    mod: '@/app/api/tenant/leads/bulk/route', path: '/api/tenant/leads/bulk',
    invalid: { action: 'archive', lead_ids: ['l1'] },
    valid: { action: 'archive', lead_ids: [ID_A] }, validStatus: 200,
    queue: [[{ id: ID_A }], { rowCount: 1 }],
  },
];

describe('api-b-2 routes validate their bodies with Zod (#5308)', () => {
  for (const c of CASES) {
    it(`${c.name}: an invalid body is a 400 with no DB call`, async () => {
      const res = await call(c.mod, c.verb ?? 'POST', c.path, c.invalid);
      expect(res.status, await res.clone().text()).toBe(400);
      const body = (await res.json()) as { error?: unknown };
      expect(body.error).toBe('Validation failed');
      expect(H.state.calls).toEqual([]);
    });

    it(`${c.name}: a minimal valid body keeps its old status`, async () => {
      H.state.queue = [...(c.queue ?? [])];
      const res = await call(c.mod, c.verb ?? 'POST', c.path, c.valid);
      expect(res.status, await res.clone().text()).toBe(c.validStatus);
      // #5061: no row this batch returns carries the tenant key.
      expect(await res.text()).not.toContain(TENANT);
    });
  }

  it('telegram test never calls Telegram with a malformed token', async () => {
    const res = await call('@/app/api/tenant/integrations/telegram/test/route', 'POST',
      '/api/tenant/integrations/telegram/test', { bot_token: '1:short', chat_id: 1 });
    expect(res.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('leads/bulk rejects a field_key that would break out of the jsonb path', async () => {
    const res = await call('@/app/api/tenant/leads/bulk/route', 'POST', '/api/tenant/leads/bulk', {
      action: 'update_field', lead_ids: [ID_A], payload: { field_key: 'a"}', field_value: 1 },
    });
    expect(res.status).toBe(400);
    expect(H.state.calls).toEqual([]);
  });

  it('invoices/[id]/send still accepts an empty body', async () => {
    H.state.queue = [{ id: ID_A, status: 'draft', contactId: null, title: 'T', invoiceNumber: 'INV-1', totalAmount: '10' }];
    const { POST } = (await import('@/app/api/tenant/invoices/[id]/send/route')) as unknown as Record<string, Handler>;
    const res = await POST!(new NextRequest(`http://localhost/api/tenant/invoices/${ID_A}/send`, { method: 'POST' }), params);
    // No to_email and no contact: the handler's own refusal, not a validation error.
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain('Email required');
  });

  it('jobs/dead-letter GET strips tenantId', async () => {
    H.state.queue = [[{ id: ID_A, tenantId: TENANT }], [{ count: 1 }]];
    const { GET } = (await import('@/app/api/tenant/jobs/dead-letter/route')) as unknown as Record<string, Handler>;
    const res = await GET!(new NextRequest('http://localhost/api/tenant/jobs/dead-letter'), params);
    expect(res.status).toBe(200);
    expect(await res.text()).not.toContain(TENANT);
  });
});
