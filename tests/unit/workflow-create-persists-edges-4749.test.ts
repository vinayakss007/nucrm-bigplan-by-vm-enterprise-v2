/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4749 — the workflow create route stored `nodes` but not `edges`, so a
 * workflow created over the API could only ever run its trigger. Found by a
 * live dry run against a real server + database.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  inserted: [] as Array<{ table: string; values: Record<string, unknown> }>,
  logError: vi.fn(async () => undefined),
}));

vi.mock('@/lib/db/request-connection', () => ({
  withPinnedConnection: <T>(fn: () => Promise<T>): Promise<T> => fn(),
  getPinnedClient: () => undefined,
}));

vi.mock('@/lib/auth/middleware', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth/middleware')>('@/lib/auth/middleware');
  return {
    ...actual,
    requireAuth: vi.fn(async () => ({
      tenantId: '11111111-1111-4111-8111-111111111111',
      userId: '22222222-2222-4222-8222-222222222222',
      isAdmin: true,
      isSuperAdmin: false,
      permissions: {},
    })),
    can: vi.fn(() => true),
  };
});

vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: vi.fn(async () => null) }));
vi.mock('@/lib/errors-server', () => ({ logError: h.logError }));

vi.mock('@/drizzle/db', () => {
  const insert = (table: unknown) => ({
    values: (values: Record<string, unknown>) => {
      const name = String((table as Record<symbol, unknown>)?.[Symbol.for('drizzle:Name')] ?? table);
      h.inserted.push({ table: name, values });
      return Object.assign(Promise.resolve(), { returning: async () => [{ id: 'wf-1', ...values }] });
    },
  });
  const tx = { insert };
  return { db: { transaction: async (fn: (t: unknown) => Promise<unknown>) => fn(tx), insert } };
});

beforeEach(() => {
  vi.clearAllMocks();
  h.inserted = [];
});

describe('POST /api/tenant/workflows (#4749)', () => {
  it('persists the posted edges with the workflow', async () => {
    const { POST } = await import('@/app/api/tenant/workflows/route');
    const edges = [{ id: 'e1', source: 'trg', target: 'a1' }];

    const request = new Request('http://localhost/api/tenant/workflows', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Edge keeper',
        trigger_type: 'event',
        trigger_config: { entity: 'lead', event: 'created' },
        nodes: [{ id: 'trg', type: 'trigger' }, { id: 'a1', type: 'action_send_notification' }],
        edges,
      }),
    });

    const res = await POST(request as never);
    expect(res.status).toBe(201);

    const workflowInsert = h.inserted.find((i) => i.table === 'workflows');
    expect(workflowInsert?.values.edges).toEqual(edges);
    expect(workflowInsert?.values.nodes).toHaveLength(2);
  });
});
