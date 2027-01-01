/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #5308 (batch api-b-1): twelve tenant routes read `readJsonBody` straight into
 * their handlers. Each now parses the body with its Zod schema
 * (`lib/api/schemas/api-b-1.ts`) through `validateBody`.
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
        return () => proxy;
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
vi.mock('@/lib/modules/gate', () => ({ requireModule: vi.fn(async () => null) }));
vi.mock('@/lib/usage/middleware', () => ({
  checkLimit: vi.fn(async () => null),
  limitsEnforce: vi.fn(() => false),
  planLimitReachedResponse: vi.fn(),
}));
vi.mock('@/lib/audit', () => ({
  logAudit: vi.fn(async () => undefined),
  bulkIdsAudit: vi.fn((x: unknown) => x),
}));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined) }));
vi.mock('@/lib/queue', () => ({ addJob: vi.fn(async () => undefined) }));
vi.mock('@/lib/rbac/enforce', () => ({
  enforceFieldWrite: vi.fn(async (_c: unknown, _e: string, body: unknown) => ({ body, stripped: [] })),
}));
vi.mock('@/lib/cron/sequence-steps', () => ({ cancelOpenEnrollments: vi.fn(async () => 0) }));
vi.mock('@/lib/compliance/gdpr', () => ({
  exportTenantData: vi.fn(async () => ({ categories: {} })),
  anonymizeTenantData: vi.fn(async () => ({ categories: {} })),
}));
vi.mock('@/lib/compliance/soc2', () => ({ generateSOC2Report: vi.fn(async () => ({ controls: [] })) }));
vi.mock('@/lib/compliance/request-lifecycle', () => ({
  markRequestCompleted: vi.fn(async () => true),
  markRequestFailed: vi.fn(async () => undefined),
  reapStaleProcessing: vi.fn(async ({ rows }: { rows: unknown[] }) => ({ rows })),
}));
vi.mock('@/lib/compliance/stale-requests', () => ({ reapStaleProcessingRequests: vi.fn(async () => undefined) }));
vi.mock('@/lib/esignature', () => ({
  createSigningRequest: vi.fn(async (input: Record<string, unknown>) => ({
    id: ID_B, tenantId: TENANT, provider: input['provider'], signers: [], signerTokens: [],
  })),
}));
vi.mock('@/lib/esignature-invite-email', () => ({ emailSignerLinks: vi.fn(async () => []) }));
vi.mock('@/lib/import/limits', () => ({
  dataTransferRowLimit: vi.fn(async () => 10000),
  dataTransferLimitMessage: vi.fn(() => 'too many'),
}));
vi.mock('@/lib/storage/s3-config', () => ({
  getS3Config: vi.fn(() => ({ configured: true, bucket: 'b' })),
  isS3Configured: vi.fn(() => true),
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

async function call(mod: string, verb: string, path: string, body: unknown, method = 'POST'): Promise<Response> {
  const route = (await import(mod)) as Record<string, Handler>;
  return route[verb]!(jsonReq(path, body, method), params);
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
    name: 'compliance/gdpr POST',
    mod: '@/app/api/tenant/compliance/gdpr/route', path: '/api/tenant/compliance/gdpr',
    invalid: { type: 'purge' },
    valid: { type: 'export' }, validStatus: 201,
    queue: [[{ id: ID_B }]],
  },
  {
    name: 'compliance/soc2 POST',
    mod: '@/app/api/tenant/compliance/soc2/route', path: '/api/tenant/compliance/soc2',
    invalid: { periodDays: 'ninety' },
    valid: { periodDays: 30 }, validStatus: 201,
    queue: [[{ id: ID_B }]],
  },
  {
    name: 'contacts/merge POST',
    mod: '@/app/api/tenant/contacts/merge/route', path: '/api/tenant/contacts/merge',
    invalid: { primary_id: 'not-a-uuid', duplicate_id: ID_B },
    valid: { primary_id: ID_A, duplicate_id: ID_B }, validStatus: 200,
    queue: [
      [{ id: ID_A, firstName: 'P', lastName: 'One', tags: [], customFields: {} }],
      [{ id: ID_B, firstName: 'D', lastName: 'Two', tags: [], customFields: {} }],
    ],
  },
  {
    name: 'contracts/[id] PUT',
    mod: '@/app/api/tenant/contracts/[id]/route', verb: 'PUT', path: `/api/tenant/contracts/${ID_A}`,
    invalid: { status: 'bogus' },
    valid: { title: 'Renamed' }, validStatus: 200,
    queue: [[{ id: ID_A, status: 'active' }], [{ id: ID_A, tenantId: TENANT, title: 'Renamed' }]],
  },
  {
    name: 'deals/bulk POST',
    mod: '@/app/api/tenant/deals/bulk/route', path: '/api/tenant/deals/bulk',
    invalid: { action: 'archive', deal_ids: ['d1'] },
    valid: { action: 'archive', deal_ids: [ID_A] }, validStatus: 200,
    queue: [[{ id: ID_A }], { rowCount: 1 }],
  },
  {
    name: 'documents POST',
    mod: '@/app/api/tenant/documents/route', path: '/api/tenant/documents',
    invalid: { createFolder: true, name: 42 },
    valid: { createFolder: true, name: 'Contracts' }, validStatus: 201,
    queue: [[{ id: ID_B, tenantId: TENANT, name: 'Contracts' }]],
  },
  {
    name: 'email/bulk POST',
    mod: '@/app/api/tenant/email/bulk/route', path: '/api/tenant/email/bulk',
    invalid: { entity_type: 'contact', entity_ids: [ID_A] },
    valid: { entity_type: 'contact', entity_ids: [ID_A], template_id: ID_B }, validStatus: 200,
    queue: [
      [{ id: ID_B, subject: 'Hi', bodyHtml: '<p>Hi {{first_name}}</p>' }],
      [{ id: ID_A, email: 'a@example.com', firstName: 'A', lastName: 'B', unsubscribed: false }],
    ],
  },
  {
    name: 'email/templates/bulk-send POST',
    mod: '@/app/api/tenant/email/templates/bulk-send/route', path: '/api/tenant/email/templates/bulk-send',
    invalid: { template_id: ID_B, contact_ids: Array.from({ length: 51 }, () => ID_A) },
    valid: { template_id: ID_B, contact_ids: [ID_A], variables: { company: 'Acme' } }, validStatus: 200,
    queue: [
      [{ id: ID_B, subject: 'Hi', bodyHtml: '<p>{{company}}</p>' }],
      [{ id: ID_A, email: 'a@example.com', firstName: 'A', lastName: 'B', unsubscribed: false }],
    ],
  },
  {
    name: 'esignature POST',
    mod: '@/app/api/tenant/esignature/route', path: '/api/tenant/esignature',
    invalid: { documentId: ID_A, signers: [{ name: 'Alice', email: 'not-an-email' }] },
    valid: { documentId: ID_A, signers: [{ name: 'Alice', email: 'alice@example.com' }] }, validStatus: 201,
  },
  {
    name: 'export POST',
    mod: '@/app/api/tenant/export/route', path: '/api/tenant/export',
    invalid: { entity: 'users' },
    valid: { entity: 'contacts', format: 'csv' }, validStatus: 200,
  },
  {
    name: 'import POST',
    mod: '@/app/api/tenant/import/route', path: '/api/tenant/import',
    invalid: { entity: 'contacts', records: 'first_name\nAda' },
    valid: { entity: 'contacts', records: [] }, validStatus: 200,
  },
];

describe('api-b-1 routes validate their bodies with Zod (#5308)', () => {
  for (const c of CASES) {
    it(`${c.name}: an invalid body is a 400 with no DB call`, async () => {
      const res = await call(c.mod, c.verb ?? 'POST', c.path, c.invalid, c.verb ?? 'POST');
      expect(res.status, await res.clone().text()).toBe(400);
      const body = (await res.json()) as { error?: unknown; details?: unknown[] };
      expect(body.error).toBe('Validation failed');
      expect(H.state.calls).toEqual([]);
    });

    it(`${c.name}: a minimal valid body keeps its old status`, async () => {
      H.state.queue = [...(c.queue ?? [])];
      const res = await call(c.mod, c.verb ?? 'POST', c.path, c.valid, c.verb ?? 'POST');
      expect(res.status, await res.clone().text()).toBe(c.validStatus);
      // #5061: no row this batch returns carries the tenant key.
      expect(await res.text()).not.toContain(TENANT);
    });
  }

  it('deals/bulk rejects an unknown action before any DB call', async () => {
    const res = await call('@/app/api/tenant/deals/bulk/route', 'POST', '/api/tenant/deals/bulk', { action: 'nuke', deal_ids: [ID_A] });
    expect(res.status).toBe(400);
    expect(H.state.calls).toEqual([]);
  });

  it('contracts/[id] PUT keeps its own non-negative totalValue check', async () => {
    const res = await call('@/app/api/tenant/contracts/[id]/route', 'PUT', `/api/tenant/contracts/${ID_A}`, { totalValue: '-5' }, 'PUT');
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { message: string } }).error.message).toContain('non-negative');
    expect(H.state.calls).toEqual([]);
  });

  it('esignature stores only the declared signer keys', async () => {
    const { createSigningRequest } = await import('@/lib/esignature');
    const res = await call('@/app/api/tenant/esignature/route', 'POST', '/api/tenant/esignature', {
      documentId: ID_A, provider: 'docusign',
      signers: [{ name: 'Alice', email: 'alice@example.com', token: 'forged', signedAt: '2026-01-01' }],
    });
    expect(res.status).toBe(201);
    const input = vi.mocked(createSigningRequest).mock.calls.at(-1)![0];
    expect(input.signers).toEqual([{ name: 'Alice', email: 'alice@example.com' }]);
  });

  it('compliance GETs strip tenantId from the request rows', async () => {
    H.state.queue = [[{ id: ID_A, tenantId: TENANT, type: 'soc2_report' }]];
    const soc2 = (await import('@/app/api/tenant/compliance/soc2/route')) as unknown as Record<string, Handler>;
    const res = await soc2['GET']!(new NextRequest('http://localhost/api/tenant/compliance/soc2'), params);
    expect(res.status).toBe(200);
    expect(await res.text()).not.toContain(TENANT);

    H.state.queue = [[{ id: ID_A, tenantId: TENANT }], [{ id: ID_B, tenantId: TENANT }]];
    const gdpr = (await import('@/app/api/tenant/compliance/gdpr/route')) as unknown as Record<string, Handler>;
    const res2 = await gdpr['GET']!(new NextRequest('http://localhost/api/tenant/compliance/gdpr'), params);
    expect(res2.status).toBe(200);
    expect(await res2.text()).not.toContain(TENANT);
  });

  it('files POST validates resource_id with the shared schema before any DB call', async () => {
    const form = new FormData();
    form.append('file', new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], 'a.pdf', { type: 'application/pdf' }));
    form.append('resource_type', 'deal');
    form.append('resource_id', 'abc');
    const { POST } = (await import('@/app/api/tenant/files/route')) as unknown as Record<string, Handler>;
    const res = await POST!(new NextRequest('http://localhost/api/tenant/files', { method: 'POST', body: form }), params);
    expect(res.status).toBe(400);
    expect(H.state.calls).toEqual([]);
  });

  it('files POST answers 400, not 500, to a body that is not multipart', async () => {
    const { POST } = (await import('@/app/api/tenant/files/route')) as unknown as Record<string, Handler>;
    const res = await POST!(jsonReq('/api/tenant/files', { resource_type: 'deal' }), params);
    expect(res.status).toBe(400);
    expect(H.state.calls).toEqual([]);
  });
});
