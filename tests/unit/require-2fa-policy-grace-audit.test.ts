/**
 * The login-policy route stamps two_factor.required_since when enforcement
 * becomes 'required', and keeps it across re-saves. Sign-in enforcement
 * (lib/auth/two-factor-enrollment.ts) counts grace_period_days from it.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const H = vi.hoisted(() => ({ stored: {} as Record<string, unknown> }));

vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: vi.fn(async () => ({ userId: 'admin-1', tenantId: 'tenant-1', isAdmin: true })),
}));
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: vi.fn(async () => null) }));
vi.mock('@/lib/api/concurrency', () => ({ concurrencyGuard: vi.fn(() => null) }));
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn(async () => undefined) }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined), tenantMeta: () => ({}) }));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: (h: unknown) => h }));
vi.mock('@/drizzle/db', () => ({
  db: {
    select: () => ({ from: () => ({ where: () => ({ limit: async () => [{ settings: H.stored }] }) }) }),
    update: () => ({ set: () => ({ where: () => ({ returning: async () => [{ id: 'tenant-1' }] }) }) }),
  },
}));

async function save(two_factor: Record<string, unknown>) {
  const { PATCH } = await import('@/app/api/tenant/admin/login-policy/route');
  const res = await PATCH(new Request('http://localhost/api/tenant/admin/login-policy', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ login_policy: { two_factor } }),
  }) as never);
  expect(res.status).toBe(200);
  return (await res.json()).login_policy.two_factor as Record<string, unknown>;
}

describe('login-policy PATCH stamps required_since', () => {
  beforeEach(() => { H.stored = {}; });

  it('stamps it when enforcement turns required', async () => {
    const before = Date.now();
    const tf = await save({ enforcement: 'required', grace_period_days: 7 });
    expect(Date.parse(String(tf['required_since']))).toBeGreaterThanOrEqual(before - 1000);
  });

  it('keeps the original stamp on a re-save, ignoring one sent by the client', async () => {
    H.stored = { login_policy: { two_factor: { enforcement: 'required', grace_period_days: 7, required_since: '2026-01-01T00:00:00.000Z' } } };
    const tf = await save({ enforcement: 'required', grace_period_days: 14, required_since: '2020-01-01T00:00:00.000Z' });
    expect(tf['required_since']).toBe('2026-01-01T00:00:00.000Z');
  });

  it('drops the stamp when enforcement is not required', async () => {
    H.stored = { login_policy: { two_factor: { enforcement: 'required', required_since: '2026-01-01T00:00:00.000Z' } } };
    const tf = await save({ enforcement: 'optional', grace_period_days: 7 });
    expect(tf['required_since']).toBeUndefined();
  });
});
