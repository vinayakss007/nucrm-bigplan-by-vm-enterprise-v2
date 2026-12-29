/**
 * A malformed id on a portal route is "not found", not a server error.
 * /api/public/invoices/:id/pdf and /api/public/kb/articles/:id sent the raw path
 * segment to a uuid column, so `not-a-uuid` answered 500 and logged an error
 * (which in production files a GitHub issue) for any portal user who typed it.
 */
import { describe, it, expect, vi } from 'vitest';
import type { NextRequest } from 'next/server';

const h = vi.hoisted(() => ({ tx: vi.fn() }));

vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: vi.fn(async () => null) }));
vi.mock('@/lib/portal-auth', () => ({
  resolvePortalIdentity: vi.fn(async () => ({ email: 'c@x.example', tenantId: '11111111-1111-4111-8111-111111111111' })),
  resolvePortalContact: vi.fn(async () => ({ id: 'c1', tenantId: 't1' })),
}));
vi.mock('@/lib/db/rls', () => ({
  NO_USER_SENTINEL: 'none',
  withTenantContext: (...a: unknown[]) => { h.tx(...a); throw new Error('the database must not be reached for a malformed id'); },
}));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined) }));

const req = (method = 'GET', body?: unknown) => new Request('http://localhost/x', {
  method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
}) as unknown as NextRequest;
const params = (id: string) => ({ params: Promise.resolve({ id }) });

describe('portal routes answer 404 for a malformed id', () => {
  it('invoice PDF', async () => {
    const { GET } = await import('@/app/api/public/invoices/[id]/pdf/route');
    const res = await GET(req(), params('not-a-uuid'));
    expect(res.status).toBe(404);
  });

  it('KB article view and feedback', async () => {
    const { GET, POST } = await import('@/app/api/public/kb/articles/[id]/route');
    expect((await GET(req(), params('undefined'))).status).toBe(404);
    expect((await POST(req('POST', { action: 'helpful' }), params('1 OR 1=1'))).status).toBe(404);
    expect(h.tx).not.toHaveBeenCalled();
  });
});
