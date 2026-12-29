/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4825 — a workflow created or edited through the API could never run
 * automatically.
 *
 * Automatic dispatch requires BOTH `workflows.status = 'active'` AND
 * `workflows.is_active = true` (`lib/automation/dispatch.ts:63`, `:111`;
 * `lib/automation/scheduled-workflows.ts:64`), but only `status` was ever
 * written: POST dropped the schema's `is_active`, and PATCH destructured
 * `status` without touching the boolean. Manual Run/Test still worked because
 * they call the executor directly.
 *
 * The decided semantics: `status` is canonical, `is_active` is its derived
 * mirror (`is_active === (status === 'active')`). These tests pin the row each
 * route writes, so the pair cannot drift apart again.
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
    // Only consulted by PATCH when it activates: it re-reads the stored graph.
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

// real builder shapes: an untyped node is rejected (it could never run)
const NODES = [{ id: 'trg', type: 'trigger' }, { id: 'a1', type: 'action_send_email' }];
const ACTIONS = [{ action_type: 'send_email' }];

/** The `workflows` row POST inserted, or undefined when it never got there. */
const createdWorkflowRow = (): Row | undefined => inserted.find((r) => 'triggerType' in r);
/** The `workflows` row PATCH wrote, or undefined when the update was skipped. */
const updatedWorkflowRow = (): Row | undefined =>
  updated.find((r) => 'status' in r || 'isActive' in r);

beforeEach(() => {
  (requireAuth as ReturnType<typeof vi.fn>).mockResolvedValue({
    userId: USER, tenantId: TENANT, roleSlug: 'admin',
    permissions: { all: true }, isAdmin: true, isSuperAdmin: false,
  });
});

describe('workflow creation persists one lifecycle (#4825)', () => {
  it('honours an explicit is_active:true by writing status active and the mirror', async () => {
    const res = await post({ name: 'Warm lead', trigger_type: 'event', is_active: true, nodes: NODES, actions: ACTIONS });

    expect(res.status).toBe(201);
    expect(createdWorkflowRow()).toMatchObject({ status: 'active', isActive: true });
  });

  it('honours an explicit status:active', async () => {
    const res = await post({ name: 'Warm lead', trigger_type: 'event', status: 'active', nodes: NODES, actions: ACTIONS });

    expect(res.status).toBe(201);
    expect(createdWorkflowRow()).toMatchObject({ status: 'active', isActive: true });
  });

  it('keeps an is_active:false workflow a draft, not an active one', async () => {
    const res = await post({ name: 'Warm lead', trigger_type: 'event', is_active: false });

    expect(res.status).toBe(201);
    expect(createdWorkflowRow()).toMatchObject({ status: 'draft', isActive: false });
  });

  it('defaults an omitted lifecycle to draft/inactive instead of the schema default true', async () => {
    const res = await post({ name: 'Warm lead', trigger_type: 'manual' });

    expect(res.status).toBe(201);
    expect(createdWorkflowRow()).toMatchObject({ status: 'draft', isActive: false });
  });

  it('lets status win when both spellings disagree', async () => {
    const res = await post({ name: 'Warm lead', trigger_type: 'event', status: 'draft', is_active: true });

    expect(res.status).toBe(201);
    expect(createdWorkflowRow()).toMatchObject({ status: 'draft', isActive: false });
  });

  it('refuses an unknown status with a 400 instead of a CHECK violation', async () => {
    const res = await post({ name: 'Warm lead', trigger_type: 'event', status: 'enabled' });

    expect(res.status).toBe(400);
    expect(createdWorkflowRow()).toBeUndefined();
  });

  it('applies the activation preconditions to a create that activates', async () => {
    const res = await post({ name: 'Empty', trigger_type: 'event', is_active: true });

    expect(res.status).toBe(400);
    expect(createdWorkflowRow()).toBeUndefined();
  });
});

describe('workflow update persists one lifecycle (#4825)', () => {
  it('writes is_active:true when status is set to active', async () => {
    const res = await patch({ status: 'active', nodes: NODES, actions: ACTIONS });

    expect(res.status).toBe(200);
    expect(updatedWorkflowRow()).toMatchObject({ status: 'active', isActive: true });
  });

  it('maps is_active:true onto status active', async () => {
    const res = await patch({ is_active: true, nodes: NODES, actions: ACTIONS });

    expect(res.status).toBe(200);
    expect(updatedWorkflowRow()).toMatchObject({ status: 'active', isActive: true });
  });

  it('clears the mirror when the workflow is paused', async () => {
    const res = await patch({ status: 'paused' });

    expect(res.status).toBe(200);
    expect(updatedWorkflowRow()).toMatchObject({ status: 'paused', isActive: false });
  });

  it('maps is_active:false onto status paused', async () => {
    const res = await patch({ is_active: false });

    expect(res.status).toBe(200);
    expect(updatedWorkflowRow()).toMatchObject({ status: 'paused', isActive: false });
  });

  it('lets status win when both spellings disagree', async () => {
    const res = await patch({ status: 'draft', is_active: true });

    expect(res.status).toBe(200);
    expect(updatedWorkflowRow()).toMatchObject({ status: 'draft', isActive: false });
  });

  it('refuses an unknown status with a 400 and writes nothing', async () => {
    const res = await patch({ status: 'enabled' });

    expect(res.status).toBe(400);
    expect(updatedWorkflowRow()).toBeUndefined();
  });

  it('applies the activation preconditions to is_active:true too', async () => {
    const res = await patch({ is_active: true });

    expect(res.status).toBe(400);
    expect(updatedWorkflowRow()).toBeUndefined();
  });
});

describe('unknown node kinds are rejected on save', () => {
  it('POST with a node the executor cannot run -> 400 naming the node, nothing written', async () => {
    const res = await post({ name: 'Broken', trigger_type: 'manual', nodes: [{ id: 'trg', type: 'trigger' }, { id: 'n1', type: 'action' }] });
    expect(res.status).toBe(400);
    expect(await res.text()).toMatch(/node n1: unknown type/);
    expect(inserted).toEqual([]);
  });
});
