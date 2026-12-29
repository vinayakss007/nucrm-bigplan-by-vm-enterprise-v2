import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/lib/usage/tracker', () => ({
  getUsageReport: vi.fn(),
  recordViolation: vi.fn(),
}));
// The limit-hit notification runs detached on its own connection; run it inline here.
vi.mock('@/lib/db/rls', async (orig) => ({
  ...(await orig<typeof import('@/lib/db/rls')>()),
  withFreshTenantPin: vi.fn(async (_t: string, _u: string | undefined, fn: () => Promise<unknown>) => fn()),
}));
vi.mock('@/lib/usage/notifications', () => ({
  notifyLimitHit: vi.fn(() => Promise.resolve()),
}));
vi.mock('next/server', () => ({
  NextResponse: {
    json: vi.fn((body: unknown, init?: { status?: number }) => ({
      _body: body,
      _status: init?.status ?? 200,
      json: async () => body,
    })),
  },
}));

// NOTE: checkLimit is imported dynamically in tests that need to control USAGE_LIMITS env
import { getUsageReport, recordViolation } from '@/lib/usage/tracker';
import { notifyLimitHit } from '@/lib/usage/notifications';

function ctx(overrides: Record<string, unknown> = {}) {
  return {
    userId: 'u1',
    tenantId: 't1',
    roleSlug: 'user',
    permissions: {},
    isAdmin: false,
    isSuperAdmin: false,
    ...overrides,
  } as never;
}

beforeEach(() => {
  vi.clearAllMocks();
  // Re-apply mock implementation for notifyLimitHit since clearAllMocks resets it
  vi.mocked(notifyLimitHit).mockImplementation(() => Promise.resolve());
});

describe('checkLimit', () => {
  it('returns null for super admins', async () => {
    const { checkLimit } = await import('@/lib/usage/middleware');
    const result = await checkLimit(ctx({ isSuperAdmin: true }), 'contacts');
    expect(result).toBeNull();
    expect(getUsageReport).not.toHaveBeenCalled();
  });

  it('returns null when tenantId is missing', async () => {
    const { checkLimit } = await import('@/lib/usage/middleware');
    const result = await checkLimit(ctx({ tenantId: undefined }), 'contacts');
    expect(result).toBeNull();
  });

  it('returns null when tenantId is the no-workspace sentinel', async () => {
    const { checkLimit } = await import('@/lib/usage/middleware');
    const { NO_TENANT_SENTINEL } = await import('@/lib/db/rls');
    const result = await checkLimit(ctx({ tenantId: NO_TENANT_SENTINEL }), 'contacts');
    expect(result).toBeNull();
  });

  it('returns null when usage not exceeded', async () => {
    const { checkLimit } = await import('@/lib/usage/middleware');
    vi.mocked(getUsageReport).mockResolvedValue({
      kind: 'contacts',
      actual: 5,
      limit: 10,
      exceeded: false,
    });
    const result = await checkLimit(ctx(), 'contacts');
    expect(result).toBeNull();
  });

  it('returns null when limit is null (unlimited)', async () => {
    const { checkLimit } = await import('@/lib/usage/middleware');
    vi.mocked(getUsageReport).mockResolvedValue({
      kind: 'contacts',
      actual: 100,
      limit: null,
      exceeded: true,
    });
    const result = await checkLimit(ctx(), 'contacts');
    expect(result).toBeNull();
  });

  it('returns null when enforcement is off (default)', async () => {
    process.env['USAGE_LIMITS'] = 'off';
    vi.resetModules();
    const { checkLimit } = await import('@/lib/usage/middleware');
    vi.mocked(getUsageReport).mockResolvedValue({
      kind: 'contacts',
      actual: 15,
      limit: 10,
      exceeded: true,
    });
    vi.mocked(recordViolation).mockResolvedValue({ created: false });
    const result = await checkLimit(ctx(), 'contacts');
    expect(result).toBeNull();
    expect(recordViolation).toHaveBeenCalledWith('t1', 'contacts', 10, 15);
    delete process.env['USAGE_LIMITS'];
  });

  it('returns 402 response when enforcement is on', async () => {
    const { checkLimit } = await import('@/lib/usage/middleware');
    vi.mocked(getUsageReport).mockResolvedValue({
      kind: 'contacts',
      actual: 15,
      limit: 10,
      exceeded: true,
    });
    vi.mocked(recordViolation).mockResolvedValue({ created: true });
    const result = await checkLimit(ctx(), 'contacts', { enforce: true });
    expect(result).not.toBeNull();
    expect(result._status).toBe(402);
    expect(result._body.error).toContain('contacts');
    expect(result._body.kind).toBe('contacts');
    expect(result._body.upgradeUrl).toBe('/tenant/settings/billing');
  });

  it('calls notifyLimitHit when violation is newly created', async () => {
    const { checkLimit } = await import('@/lib/usage/middleware');
    vi.mocked(getUsageReport).mockResolvedValue({
      kind: 'deals',
      actual: 20,
      limit: 15,
      exceeded: true,
    });
    vi.mocked(recordViolation).mockResolvedValue({ created: true });
    await checkLimit(ctx(), 'deals', { enforce: false });
    await vi.waitFor(() => expect(notifyLimitHit).toHaveBeenCalled());
    // On its own connection, never the request's pinned one (simulation finding).
    const { withFreshTenantPin } = await import('@/lib/db/rls');
    expect(withFreshTenantPin).toHaveBeenCalledWith('t1', undefined, expect.any(Function));
    expect(notifyLimitHit).toHaveBeenCalledWith({
      tenantId: 't1',
      kind: 'deals',
      limit: 15,
      actual: 20,
    });
  });

  it('does not call notifyLimitHit when violation already exists', async () => {
    const { checkLimit } = await import('@/lib/usage/middleware');
    vi.mocked(getUsageReport).mockResolvedValue({
      kind: 'deals',
      actual: 20,
      limit: 15,
      exceeded: true,
    });
    vi.mocked(recordViolation).mockResolvedValue({ created: false });
    await checkLimit(ctx(), 'deals', { enforce: true });
    expect(notifyLimitHit).not.toHaveBeenCalled();
  });

  it('opts.enforce overrides env USAGE_LIMITS', async () => {
    process.env['USAGE_LIMITS'] = 'on';
    const { checkLimit } = await import('@/lib/usage/middleware');
    vi.mocked(getUsageReport).mockResolvedValue({
      kind: 'contacts',
      actual: 15,
      limit: 10,
      exceeded: true,
    });
    vi.mocked(recordViolation).mockResolvedValue({ created: false });
    const result = await checkLimit(ctx(), 'contacts', { enforce: false });
    expect(result).toBeNull();
    delete process.env['USAGE_LIMITS'];
  });

  // #3409: a route that re-decides the limit inside its own write transaction
  // has to hand the user the *same* refusal `checkLimit` hands. Two hand-rolled
  // 402 bodies is how one policy grows two shapes.
  it('planLimitReachedResponse is the 402 body checkLimit returns', async () => {
    const { planLimitReachedResponse, checkLimit } = await import('@/lib/usage/middleware');
    const built = planLimitReachedResponse('contacts', 10, 11) as { _body: Record<string, unknown>; _status: number };
    expect(built._status).toBe(402);
    expect(built._body).toEqual({
      error: 'Plan limit reached for contacts',
      kind: 'contacts',
      limit: 10,
      actual: 11,
      upgradeUrl: '/tenant/settings/billing',
    });

    vi.mocked(getUsageReport).mockResolvedValue({ kind: 'contacts', actual: 11, limit: 10, exceeded: true });
    vi.mocked(recordViolation).mockResolvedValue({ created: false });
    const fromCheckLimit = await checkLimit(ctx(), 'contacts', { enforce: true });
    expect(fromCheckLimit._body).toEqual(built._body);
  });
});
