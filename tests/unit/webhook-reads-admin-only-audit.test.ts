/**
 * finder4 #7: webhook target URLs are credentials (catch-hook URLs carry tokens in
 * the path or query string, which is why the worker redacts them in logs), and
 * delivery logs and dead letters carry event payloads. The writes already needed an
 * admin; the reads were open to every member. All five reads are admin-only now.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const H = vi.hoisted(() => ({ isAdmin: false, dbTouched: 0 }));

vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: vi.fn(async () => ({ userId: 'u1', tenantId: '11111111-1111-4111-8111-111111111111', isAdmin: H.isAdmin })),
  requirePerm: vi.fn(() => null),
}));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: (fn: unknown) => fn }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined), tenantMeta: () => ({}) }));
vi.mock('@/drizzle/db', () => {
  const chain: Record<string, unknown> = {};
  const touch = () => { H.dbTouched++; return chain; };
  for (const m of ['select', 'from', 'where', 'innerJoin', 'orderBy', 'limit', 'offset']) chain[m] = touch;
  chain['then'] = (res: (v: unknown) => void) => res([]);
  return { db: chain };
});
vi.mock('@/lib/webhooks/dlq', () => ({
  listDLQEntries: vi.fn(async () => { H.dbTouched++; return { entries: [], total: 0 }; }),
  getDLQStats: vi.fn(async () => ({})),
}));

type Handler = (req: NextRequest, ctx?: unknown) => Promise<Response>;

const routes: Array<[string, () => Promise<Handler>, string, unknown?]> = [
  ['GET /api/tenant/webhooks', async () => (await import('@/app/api/tenant/webhooks/route')).GET as unknown as Handler, '/api/tenant/webhooks'],
  ['GET /api/tenant/webhooks/[id]/deliveries', async () => (await import('@/app/api/tenant/webhooks/[id]/deliveries/route')).GET as unknown as Handler, '/api/tenant/webhooks/w1/deliveries', { params: Promise.resolve({ id: 'w1' }) }],
  ['GET /api/tenant/webhooks/dlq', async () => (await import('@/app/api/tenant/webhooks/dlq/route')).GET as unknown as Handler, '/api/tenant/webhooks/dlq'],
  ['GET /api/tenant/webhooks/logs', async () => (await import('@/app/api/tenant/webhooks/logs/route')).GET as unknown as Handler, '/api/tenant/webhooks/logs'],
  ['GET /api/tenant/jobs/dead-letter', async () => (await import('@/app/api/tenant/jobs/dead-letter/route')).GET as unknown as Handler, '/api/tenant/jobs/dead-letter'],
];

beforeEach(() => {
  H.isAdmin = false;
  H.dbTouched = 0;
});

describe('webhook and dead-letter reads need an admin (finder4 #7)', () => {
  for (const [name, load, path, ctx] of routes) {
    it(`${name}: a member gets 403 and nothing is read`, async () => {
      const GET = await load();
      const res = await GET(new NextRequest(`http://localhost${path}`), ctx);
      expect(res.status).toBe(403);
      const body = await res.json();
      expect(body.ok).toBe(false);
      expect(body.error?.code).toBe('FORBIDDEN');
      expect(H.dbTouched).toBe(0);
    });
  }

  it('an admin still reads the webhook list', async () => {
    H.isAdmin = true;
    const GET = await routes[0]![1]();
    const res = await GET(new NextRequest('http://localhost/api/tenant/webhooks'));
    expect(res.status).toBe(200);
    expect(H.dbTouched).toBeGreaterThan(0);
  });
});
