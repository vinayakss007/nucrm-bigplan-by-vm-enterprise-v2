/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #5308 (batch rest-2): twelve tenant routes read `readJsonBody` straight into
 * their handlers. Each now parses the body with its Zod schema
 * (`lib/api/schemas/rest-2.ts`) through `validateBody`.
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
    requireModule: vi.fn(async () => null),
  };
});
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: (fn: unknown) => fn }));
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: vi.fn(async () => null) }));
vi.mock('@/lib/api/read-rate-limit', () => ({ rateLimitRead: vi.fn(async () => null) }));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: vi.fn(async () => null) }));
vi.mock('@/lib/api/concurrency', () => ({ concurrencyGuard: vi.fn(async () => null) }));
vi.mock('@/lib/ai/plan-gate', () => ({ requireAiFeature: vi.fn(async () => null) }));
vi.mock('@/lib/modules/gate', () => ({ requireModule: vi.fn(async () => null) }));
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
vi.mock('@/lib/ai/scoring', () => ({
  scoreLead: vi.fn(async () => ({ score: 50, reason: 'r', factors: [], applied: true, mode: 'auto' })),
  bulkScoreLeads: vi.fn(async () => []),
}));
vi.mock('@/lib/ai/sentiment', () => ({
  analyzeSentiment: vi.fn(async () => ({ sentiment: 'positive', score: 0.9, source: 'ai' })),
  updateDealSentiment: vi.fn(async () => undefined),
}));
vi.mock('@/lib/rbac/approval-workflows', () => ({
  approveRequest: vi.fn(async () => ({ status: 'approved' })),
  rejectRequest: vi.fn(async () => ({ status: 'rejected' })),
}));
vi.mock('@/lib/rbac/approval-producer', () => ({ applyApprovedChange: vi.fn(async () => ({ applied: true })) }));
vi.mock('@/lib/rbac/approval-notify', () => ({
  notifyApprovers: vi.fn(async () => undefined),
  notifyRequester: vi.fn(async () => undefined),
}));
vi.mock('@/lib/automation/workflow-executor', () => ({ resumeWaitingWorkflow: vi.fn(async () => undefined) }));
vi.mock('@/lib/calendar-sync/service', () => ({
  getProvider: vi.fn(() => null),
  getIntegrationConfig: vi.fn(async () => null),
  syncCalendarEvents: vi.fn(async () => ({ imported: 0 })),
}));
vi.mock('@/lib/import/limits', () => ({
  dataTransferRowLimit: vi.fn(async () => 10000),
  dataTransferLimitMessage: vi.fn(() => 'too many'),
}));
vi.mock('@/lib/modules/registry', () => ({
  ModuleRegistry: {
    install: vi.fn(async () => ({ ok: true })),
    disable: vi.fn(async () => undefined),
    updateSettings: vi.fn(async () => undefined),
  },
}));
vi.mock('@/lib/templates/resolve', () => ({ resolveTemplate: vi.fn(async () => ({ name: 'Real estate' })) }));
vi.mock('@/lib/templates/apply-template', () => ({ applyTemplate: vi.fn(async () => ({ created: {} })) }));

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
}

const CASES: Case[] = [
  {
    name: 'ai/score POST',
    mod: '@/app/api/tenant/ai/score/route', path: '/api/tenant/ai/score',
    invalid: { contact_id: 'c1' },
    valid: { contact_id: ID_A }, validStatus: 200,
  },
  {
    name: 'ai/sentiment POST',
    mod: '@/app/api/tenant/ai/sentiment/route', path: '/api/tenant/ai/sentiment',
    invalid: { text: 'great', deal_id: 'd1' },
    valid: { text: 'This is great' }, validStatus: 200,
  },
  {
    name: 'analytics/scheduled-reports POST',
    mod: '@/app/api/tenant/analytics/scheduled-reports/route', path: '/api/tenant/analytics/scheduled-reports',
    invalid: { name: 'Weekly', type: 'pipeline', frequency: 'fortnightly' },
    valid: { name: 'Weekly', type: 'pipeline', frequency: 'weekly' }, validStatus: 201,
    queue: [[{ id: ID_B, tenantId: TENANT, name: 'Weekly' }]],
  },
  {
    name: 'approvals/[id] PATCH',
    mod: '@/app/api/tenant/approvals/[id]/route', verb: 'PATCH', path: `/api/tenant/approvals/${ID_A}`,
    invalid: { action: 'escalate' },
    valid: { action: 'reject', reason: 'Too steep a discount' }, validStatus: 200,
    queue: [{ id: ID_A, tenantId: TENANT, status: 'pending', entityType: 'deal', entityId: ID_B, requestedBy: USER }],
  },
  {
    name: 'assignment-rules POST',
    mod: '@/app/api/tenant/assignment-rules/route', path: '/api/tenant/assignment-rules',
    invalid: { name: 'RR', type: 'random' },
    valid: { name: 'RR', type: 'round_robin' }, validStatus: 201,
    queue: [[{ id: ID_B, tenantId: TENANT, name: 'RR' }]],
  },
  {
    name: 'assignment-rules PUT',
    mod: '@/app/api/tenant/assignment-rules/route', verb: 'PUT', path: '/api/tenant/assignment-rules',
    invalid: { id: ID_A, priority: 'high' },
    valid: { id: ID_A, priority: 2 }, validStatus: 200,
    queue: [[{ id: ID_A, tenantId: TENANT, priority: 2 }]],
  },
  {
    name: 'automation/workflows PATCH',
    mod: '@/app/api/tenant/automation/workflows/route', verb: 'PATCH', path: '/api/tenant/automation/workflows',
    invalid: { workflow_id: 'welcome-email', enabled: 'on' },
    valid: { workflow_id: 'welcome-email', enabled: true }, validStatus: 200,
  },
  {
    name: 'calendar-sync POST',
    mod: '@/app/api/tenant/calendar-sync/route', path: '/api/tenant/calendar-sync',
    invalid: { provider: 'icloud', action: 'status' },
    valid: { provider: 'google', action: 'status' }, validStatus: 200,
  },
  {
    name: 'calendar-sync/sync POST',
    mod: '@/app/api/tenant/calendar-sync/sync/route', path: '/api/tenant/calendar-sync/sync',
    invalid: { provider: 'google', from: 'last tuesday' },
    valid: { provider: 'google' }, validStatus: 200,
  },
  {
    name: 'companies/bulk POST',
    mod: '@/app/api/tenant/companies/bulk/route', path: '/api/tenant/companies/bulk',
    invalid: { action: 'archive', company_ids: ['c1'] },
    valid: { action: 'archive', company_ids: [ID_A] }, validStatus: 200,
    queue: [[{ id: ID_A }], { rowCount: 1 }],
  },
  {
    name: 'companies/import POST',
    mod: '@/app/api/tenant/companies/import/route', path: '/api/tenant/companies/import',
    invalid: { csv: ['name', 'Acme'] },
    valid: { csv: 'name\nAcme' }, validStatus: 200,
  },
  {
    name: 'modules POST',
    mod: '@/app/api/tenant/modules/route', path: '/api/tenant/modules',
    invalid: { module_id: 'crm-core', settings: 'all' },
    valid: { module_id: 'mcp-server' }, validStatus: 200,
  },
  {
    name: 'modules PATCH',
    mod: '@/app/api/tenant/modules/route', verb: 'PATCH', path: '/api/tenant/modules',
    invalid: { action: 'disable' },
    valid: { module_id: 'mcp-server', action: 'disable' }, validStatus: 200,
  },
  {
    name: 'modules/setup POST',
    mod: '@/app/api/tenant/modules/setup/route', path: '/api/tenant/modules/setup',
    invalid: { template_id: { slug: 'x' } },
    valid: { template_id: 'real-estate' }, validStatus: 200,
  },
];

describe('rest-2 routes validate their bodies with Zod (#5308)', () => {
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

  it('ai/score still accepts a bulk run without a contact_id', async () => {
    const res = await call('@/app/api/tenant/ai/score/route', 'POST', '/api/tenant/ai/score', { bulk: true, limit: 5 });
    expect(res.status).toBe(200);
  });

  it('approvals/[id] keeps its own reject-needs-a-reason check', async () => {
    const res = await call('@/app/api/tenant/approvals/[id]/route', 'PATCH', `/api/tenant/approvals/${ID_A}`, { action: 'reject' });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { message: string } }).error.message).toContain('reason is required');
    expect(writes()).toEqual([]);
  });

  it('companies/bulk rejects a field_key that would break out of the jsonb path', async () => {
    const res = await call('@/app/api/tenant/companies/bulk/route', 'POST', '/api/tenant/companies/bulk', {
      action: 'update_field', company_ids: [ID_A], payload: { field_key: 'a"}', field_value: 1 },
    });
    expect(res.status).toBe(400);
    expect(H.state.calls).toEqual([]);
  });
});
