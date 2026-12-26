import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const h = vi.hoisted(() => ({
  selectQueue: [] as unknown[][],
  updateReturning: [] as unknown[],
  auth: { tenantId: 'tenant-1', userId: 'user-1', isAdmin: true, isSuperAdmin: false, permissions: {} },
}));

vi.mock('@/drizzle/db', () => ({
  db: {
    select: () => {
      const chain: Record<string, unknown> = {};
      chain.from = () => chain;
      chain.where = () => chain;
      chain.limit = async () => (h.selectQueue.length ? h.selectQueue.shift() : []);
      return chain;
    },
    update: () => ({
      set: () => ({
        where: () => ({
          returning: async () => h.updateReturning,
        }),
      }),
    }),
  },
}));
vi.mock('@/drizzle/schema/territories', () => ({
  territories: { id: 'id', tenantId: 'tenant_id', parentId: 'parent_id' },
}));
vi.mock('drizzle-orm', () => ({
  eq: (...a: unknown[]) => a,
  and: (...a: unknown[]) => a,
}));
vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: async () => h.auth,
  requirePerm: () => null,
}));
vi.mock('@/lib/modules/gate', () => ({ requireModule: async () => null }));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: <T>(fn: T) => fn }));
vi.mock('@/lib/api/validate', () => ({
  readJsonBody: async (req: Request) => req.json(),
  validateBody: (_schema: unknown, body: unknown) => ({ data: body }),
}));
vi.mock('@/lib/api/concurrency', () => ({
  concurrencyGuard: () => null,
  checkStaleUpdate: () => null,
}));
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: async () => null }));
vi.mock('@/lib/api/api-envelope', () => ({
  apiFail: (code: string, message: string) => ({ ok: false, error: { code, message } }),
}));
vi.mock('@/lib/api-error', () => ({ apiError: () => new Response('err', { status: 500 }) }));

async function callPut(body: Record<string, unknown>) {
  const { PUT } = await import('@/app/api/tenant/territories/route');
  const req = new NextRequest('http://localhost/api/tenant/territories', {
    method: 'PUT',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  });
  return (PUT as unknown as (req: NextRequest) => Promise<Response>)(req);
}

describe('territories PUT parent cycle guard (#5022)', () => {
  beforeEach(() => {
    vi.resetModules();
    h.selectQueue = [];
    h.updateReturning = [];
  });

  it('rejects setting a territory as its own parent', async () => {
    const res = await callPut({ id: 't-1', parentId: 't-1' });
    expect(res.status).toBe(400);
    const json = await res.json() as { error: { message: string } };
    expect(json.error.message).toMatch(/own parent/);
  });

  it('rejects moving a territory under its own descendant', async () => {
    // parentId = t-2; walking up from t-2 -> t-1 (the node being moved)
    h.selectQueue = [[{ parentId: 't-1' }]];
    const res = await callPut({ id: 't-1', parentId: 't-2' });
    expect(res.status).toBe(400);
    const json = await res.json() as { error: { message: string } };
    expect(json.error.message).toMatch(/descendant/);
  });

  it('allows a normal parent assignment', async () => {
    // walk up from t-3 -> null
    h.selectQueue = [[{ parentId: null }]];
    h.updateReturning = [{ id: 't-1', parentId: 't-3' }];
    const res = await callPut({ id: 't-1', parentId: 't-3' });
    expect(res.status).toBe(200);
  });
});
