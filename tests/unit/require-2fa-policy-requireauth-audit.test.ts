/**
 * requireAuth half of the tenant "2FA required" enforcement
 * (fix/require-2fa-policy-audit). proxy.ts blocks an enrollment-only session
 * at the edge, but some routes are public there (/api/auth/2fa/*, /api/v2/*),
 * so requireAuth refuses the scoped token itself on every path except the
 * enrollment APIs.
 */
import { describe, it, expect, vi } from 'vitest';

const H = vi.hoisted(() => ({ payload: null as { userId: string; scope?: string } | null }));

vi.mock('next/headers', () => ({
  cookies: vi.fn().mockResolvedValue({ get: vi.fn().mockReturnValue({ value: 'session-token' }) }),
}));
vi.mock('@/drizzle/db', () => ({ db: {} }));
vi.mock('@/lib/auth/session', () => ({
  verifyToken: vi.fn(async () => H.payload),
  hashToken: vi.fn().mockResolvedValue('hashed-token'),
}));
vi.mock('@/lib/db/rls', () => ({
  NO_TENANT_SENTINEL: '00000000-0000-0000-0000-000000000000',
  setTenantContext: vi.fn().mockResolvedValue(undefined),
  setSuperAdminContext: vi.fn().mockResolvedValue(undefined),
  withUserContext: vi.fn(async () => ({
    userRecord: { id: 'user-1', email: 'u@acme.test', fullName: 'U', isSuperAdmin: false, lastTenantId: 'tenant-1' },
    member: { id: 'user-1', email: 'u@acme.test', fullName: 'U', isSuperAdmin: false, tenantId: 'tenant-1', roleSlug: 'admin', permissions: {}, roleUpdatedAt: null },
  })),
}));
vi.mock('@/lib/auth/api-key', () => ({ tryApiKeyAuth: vi.fn().mockResolvedValue(null) }));
vi.mock('@/lib/usage/api-key-quota', () => ({ checkApiKeyCallQuota: vi.fn() }));
vi.mock('@/lib/in-flight', () => ({ shareInFlight: (_k: string, fn: () => unknown) => fn() }));
vi.mock('@/lib/db/request-connection', () => ({ withPinnedConnection: (fn: () => unknown) => fn() }));
vi.mock('@/lib/modules/registry', () => ({ ModuleRegistry: {} }));
vi.mock('@/lib/tenant/request-context', () => ({
  withRequestId: (_id: string, fn: () => unknown) => fn(),
  requestContext: {
    generateId: vi.fn().mockReturnValue('req-1'),
    set: vi.fn(),
    getCached: vi.fn().mockResolvedValue(null),
    cache: vi.fn(),
    invalidate: vi.fn(),
  },
}));

function req(path: string) {
  const url = `http://localhost${path}`;
  return { headers: new Headers(), url, nextUrl: new URL(url), cookies: { get: () => undefined } } as never;
}

describe('requireAuth and enrollment-only sessions', () => {
  it('refuses a scoped session on a data route with 403 TWO_FACTOR_ENROLLMENT_REQUIRED', async () => {
    H.payload = { userId: 'user-1', scope: 'two_factor_enrollment' };
    const { requireAuth } = await import('@/lib/auth/middleware');
    const res = await requireAuth(req('/api/tenant/contacts'));
    expect(res).toBeInstanceOf(Response);
    const r = res as Response;
    expect(r.status).toBe(403);
    const body = await r.json();
    expect(body.error.code).toBe('TWO_FACTOR_ENROLLMENT_REQUIRED');
    expect(body.error.details).toEqual({ redirect: '/auth/two-factor-setup' });
  });

  it('refuses a scoped session on routes the proxy treats as public (/api/v2)', async () => {
    H.payload = { userId: 'user-1', scope: 'two_factor_enrollment' };
    const { requireAuth } = await import('@/lib/auth/middleware');
    expect(((await requireAuth(req('/api/v2/contacts'))) as Response).status).toBe(403);
    expect(((await requireAuth(req('/api/tenant/2fa/disable'))) as Response).status).toBe(403);
  });

  it('lets a scoped session reach the enrollment API', async () => {
    H.payload = { userId: 'user-1', scope: 'two_factor_enrollment' };
    const { requireAuth } = await import('@/lib/auth/middleware');
    const ctx = await requireAuth(req('/api/tenant/2fa/setup'));
    expect(ctx).not.toBeInstanceOf(Response);
    expect((ctx as { userId: string }).userId).toBe('user-1');
  });

  it('refuses an unknown scope even on the enrollment API', async () => {
    H.payload = { userId: 'user-1', scope: 'other' };
    const { requireAuth } = await import('@/lib/auth/middleware');
    expect(((await requireAuth(req('/api/tenant/2fa/setup'))) as Response).status).toBe(403);
  });

  it('leaves an unscoped session unchanged', async () => {
    H.payload = { userId: 'user-1' };
    const { requireAuth } = await import('@/lib/auth/middleware');
    const ctx = await requireAuth(req('/api/tenant/contacts'));
    expect(ctx).not.toBeInstanceOf(Response);
    expect((ctx as { tenantId: string }).tenantId).toBe('tenant-1');
  });
});
