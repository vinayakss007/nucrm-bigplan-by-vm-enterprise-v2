/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4749 — `POST /api/tenant/workflows` accepted `edges` in the schema but
 * destructured only `nodes`, so the insert stored `edges: []` and the executor
 * walked the trigger and stopped. Measured on a real dev server + Postgres:
 * a POST with one edge answered 201, the row held `edges = []`, and the dry run
 * logged only `Executing node: trigger`.
 *
 * These tests pin the value at the row the route writes, for create and for
 * the PATCH the builder uses to save an existing canvas. A workflow created
 * with edges must store them; an omitted `edges` keeps the column default.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const TENANT = '11111111-1111-4111-8111-111111111111';
const USER = '77777777-7777-4777-8777-777777777777';
const WF = '44444444-4444-4444-8444-444444444444';

type Row = Record<string, unknown>;
let inserted: Row[] = [];
let updated: Row[] = [];

function recorder() {
  return {
    insert: () => ({
      values: (rows: Row | Row[]) => {
        const batch = Array.isArray(rows) ? rows : [rows];
        inserted.push(...batch);
        return { returning: async () => [{ id: WF, ...batch[0] }] };
      },
    }),
    update: () => ({
      set: (values: Row) => {
        updated.push(values);
        return { where: () => ({ returning: async () => [{ id: WF }] }) };
      },
    }),
    delete: () => ({ where: async () => {} }),
  };
}

vi.mock('@/drizzle/db', () => ({
  db: {
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(recorder()),
    query: { workflows: { findFirst: async () => ({ nodes: [] }) } },
    select: () => ({ from: () => ({ where: async () => [{ count: 0 }] }) }),
  },
}));

vi.mock('@/lib/auth/middleware', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth/middleware')>('@/lib/auth/middleware');
  return { ...actual, requireAuth: vi.fn(), can: () => true };
});
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: async () => null }));
vi.mock('@/lib/api/with-api-route', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api/with-api-route')>('@/lib/api/with-api-route');
  return { ...actual, withApiRoute: <C>(fn: (request: NextRequest, context: C) => unknown) => fn };
});

const { requireAuth } = await import('@/lib/auth/middleware');
const { POST } = await import('@/app/api/tenant/workflows/route');
const { PATCH } = await import('@/app/api/tenant/workflows/[id]/route');

const request = (method: string, path: string, body: unknown) =>
  new NextRequest(new URL(path, 'http://localhost:3000'), {
    method,
    headers: { 'content-type': 'application/json', 'x-forwarded-for': '127.0.0.1' },
    body: JSON.stringify(body),
  });

async function post(body: unknown): Promise<Response> {
  inserted = [];
  updated = [];
  return POST(request('POST', '/api/tenant/workflows', body));
}

async function patch(body: unknown): Promise<Response> {
  inserted = [];
  updated = [];
  return PATCH(request('PATCH', `/api/tenant/workflows/${WF}`, body), { params: Promise.resolve({ id: WF }) });
}

const workflowRow = (): Row | undefined => inserted.find((r) => 'triggerType' in r);

const NODES = [
  { id: 'trg', type: 'workflowNode', data: { nodeType: 'trigger', config: {} } },
  { id: 'a1', type: 'workflowNode', data: { nodeType: 'action', config: { action_type: 'send_notification' } } },
];
const EDGES = [{ id: 'e1', source: 'trg', target: 'a1' }];

beforeEach(() => {
  (requireAuth as ReturnType<typeof vi.fn>).mockResolvedValue({
    userId: USER, tenantId: TENANT, roleSlug: 'admin',
    permissions: { all: true }, isAdmin: true, isSuperAdmin: false,
  });
});

describe('workflow create stores the canvas wiring (#4749)', () => {
  it('persists edges alongside nodes on POST', async () => {
    const res = await post({ name: 'Warm lead', trigger_type: 'manual', nodes: NODES, edges: EDGES });

    expect(res.status).toBe(201);
    expect(workflowRow()).toMatchObject({ nodes: NODES, edges: EDGES });
  });

  it('keeps the empty-array default when edges are omitted', async () => {
    const res = await post({ name: 'Trigger only', trigger_type: 'manual', nodes: NODES });

    expect(res.status).toBe(201);
    expect(workflowRow()).toMatchObject({ nodes: NODES, edges: [] });
  });
});

describe('workflow update stores the canvas wiring (#4749)', () => {
  it('writes edges on PATCH', async () => {
    const res = await patch({ nodes: NODES, edges: EDGES });

    expect(res.status).toBe(200);
    expect(updated).toContainEqual(expect.objectContaining({ nodes: NODES, edges: EDGES }));
  });
});
