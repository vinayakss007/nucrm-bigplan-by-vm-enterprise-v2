/**
 * Flow review: GET /api/tenant/next-actions reported every source the caller's
 * role can't read as a failure ("tasks.view not granted"), so the page showed a
 * "could not be read" warning to every sales rep. Ungranted sources are now
 * left out silently, as approvals already were; `failed` holds real read errors.
 */
import { describe, it, expect, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: vi.fn(async () => ({ userId: 'u1', tenantId: 't1', isAdmin: false, permissions: {} })),
  can: () => false,
}));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: (fn: unknown) => fn }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined) }));
vi.mock('@/drizzle/db', () => ({ db: {} }));
vi.mock('@/lib/ai/at-risk', () => ({ getAtRiskDeals: vi.fn(async () => []) }));

describe('next actions leave out sources the role cannot read', () => {
  it('a member with none of the source permissions gets no failures and no actions', async () => {
    const { GET } = await import('@/app/api/tenant/next-actions/route');
    const res = await (GET as unknown as (r: NextRequest) => Promise<Response>)(new NextRequest('http://localhost/api/tenant/next-actions'));
    expect(res.status).toBe(200);
    const body = await res.json();
    const data = body.data ?? body;
    expect(data.failed).toEqual([]);
    expect(data.actions).toEqual([]);
  });

  it('the route no longer reports "not granted" as a failure', () => {
    const src = readFileSync(join(process.cwd(), 'app/api/tenant/next-actions/route.ts'), 'utf8');
    expect(src).not.toMatch(/message: '[a-z_.]+ not granted'/);
  });
});
