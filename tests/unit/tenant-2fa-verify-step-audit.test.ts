/**
 * POST /api/tenant/2fa/verify enables TOTP and must stamp users.totp_verified_at,
 * like app/api/auth/2fa/verify. The sign-in replay guard (#5354) treats that
 * column as the last accepted TOTP step; without the stamp the code used to
 * enroll could be replayed once at login.
 *
 * Proprietary & confidential. NuCRM Enterprise — Property of abetworks.in.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const H = vi.hoisted(() => ({
  sets: [] as Record<string, unknown>[],
  valid: true,
}));

vi.mock('@/drizzle/db', () => ({
  db: {
    query: { users: { findFirst: vi.fn(async () => ({ totpSecret: 'SECRET' })) } },
    update: () => ({ set: (v: Record<string, unknown>) => { H.sets.push(v); return { where: async () => [] }; } }),
  },
}));
vi.mock('@/lib/auth/middleware', () => ({ requireAuth: vi.fn(async () => ({ userId: 'user-1', tenantId: 'tenant-1', isSuperAdmin: false })) }));
vi.mock('@/lib/auth/two-factor-policy', () => ({ twoFactorEnableRefusal: vi.fn(async () => null) }));
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: vi.fn(async () => null) }));
vi.mock('@/lib/auth/totp-lockout', () => ({ check2faLockout: vi.fn(async () => null), record2faFailure: vi.fn(), clear2faFailures: vi.fn() }));
vi.mock('@/lib/auth/totp', () => ({ verifyTOTP: vi.fn(() => H.valid) }));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: (fn: unknown) => fn }));

const req = () => new Request('http://localhost/api/tenant/2fa/verify', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ totp_code: '123456' }),
}) as never;

describe('tenant 2FA verify stamps totp_verified_at', () => {
  beforeEach(() => { H.sets = []; H.valid = true; });

  it('enables TOTP and records the verification time', async () => {
    const { POST } = await import('@/app/api/tenant/2fa/verify/route');
    const before = Date.now();
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(H.sets).toHaveLength(1);
    expect(H.sets[0]!['totpEnabled']).toBe(true);
    const stamp = H.sets[0]!['totpVerifiedAt'];
    expect(stamp).toBeInstanceOf(Date);
    expect((stamp as Date).getTime()).toBeGreaterThanOrEqual(before);
  });

  it('writes nothing on a wrong code', async () => {
    H.valid = false;
    const { POST } = await import('@/app/api/tenant/2fa/verify/route');
    const res = await POST(req());
    expect(res.status).toBe(400);
    expect(H.sets).toHaveLength(0);
  });
});
