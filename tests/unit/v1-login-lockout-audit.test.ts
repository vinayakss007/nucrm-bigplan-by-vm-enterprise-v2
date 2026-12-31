/**
 * C1 (API audit): POST /api/v1/auth/login skipped the per-account brute-force
 * lockout and the tenant sign-in IP allow-list that the canonical login
 * (lib/auth/api-handlers.ts POST_login) applies. These tests drive the handler
 * with the security stores mocked and assert each control now fires.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const USER_ID = '11111111-1111-1111-1111-111111111111';
const TENANT_ID = '22222222-2222-2222-2222-222222222222';
const EMAIL = 'person@acme.test';

const H = vi.hoisted(() => ({
  user: null as Record<string, unknown> | null,
  passwordOk: true,
  blocks: { ip: { blocked: false }, email: { blocked: false } } as {
    ip: { blocked: boolean; blockedUntil?: Date };
    email: { blocked: boolean; blockedUntil?: Date };
  },
  ipAllowed: true,
}));

const findLoginBlocks = vi.fn(async () => H.blocks);
const recordFailedAttempt = vi.fn(async () => undefined);
const recordSuccessfulLogin = vi.fn(async () => undefined);
const checkLoginIpAllowed = vi.fn(async () => ({ allowed: H.ipAllowed, reason: H.ipAllowed ? 'no-whitelist' : 'not-matched' }));

vi.mock('@/lib/security/brute-force', () => ({
  findLoginBlocks: (...a: unknown[]) => findLoginBlocks(...(a as [])),
  recordFailedAttempt: (...a: unknown[]) => recordFailedAttempt(...(a as [])),
  recordSuccessfulLogin: (...a: unknown[]) => recordSuccessfulLogin(...(a as [])),
}));
vi.mock('@/lib/ip-whitelist', () => ({
  checkLoginIpAllowed: (...a: unknown[]) => checkLoginIpAllowed(...(a as [])),
}));
vi.mock('@/lib/db/rls', () => {
  const chain = {
    select: () => chain,
    from: () => chain,
    innerJoin: () => chain,
    where: () => chain,
    orderBy: () => chain,
    limit: async () => (H.user ? [H.user] : []),
    insert: () => ({ values: async () => ({}) }),
    update: () => ({ set: () => ({ where: async () => ({}) }) }),
  };
  return {
    withAuthLookupContext: async (cb: (tx: unknown) => unknown) => cb(chain),
    withUserContext: async (_id: string, cb: (tx: unknown) => unknown) => cb(chain),
  };
});
vi.mock('@/lib/rate-limit', () => ({
  limiters: { auth: { check: async () => ({ allowed: true, reset: 1 }) } },
}));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined) }));
vi.mock('@/lib/client-ip', () => ({ getClientIp: () => '203.0.113.9' }));
vi.mock('@/lib/dev-logger', () => ({
  devLogger: { auth: vi.fn(), warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock('@/lib/auth/session', () => ({
  verifyPassword: vi.fn(async () => H.passwordOk),
  createToken: vi.fn(async () => 'signed.jwt.value'),
  hashToken: vi.fn(async () => 'a'.repeat(64)),
  setSessionCookie: vi.fn(async () => undefined),
  getCurrentUser: vi.fn(async () => null),
}));

const post = async (body: unknown) => {
  const mod = await import('@/app/api/v1/auth/route');
  const request = new Request('http://localhost/api/v1/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': 'vitest' },
    body: JSON.stringify(body),
  });
  return mod.POST(request as never);
};

beforeEach(() => {
  vi.clearAllMocks();
  H.user = {
    id: USER_ID,
    email: EMAIL,
    passwordHash: 'hash',
    isSuperAdmin: false,
    emailVerified: true,
    totpEnabled: false,
    totpSecret: null,
    totpBackupCodes: null,
    lastTenantId: TENANT_ID,
  };
  H.passwordOk = true;
  H.blocks = { ip: { blocked: false }, email: { blocked: false } };
  H.ipAllowed = true;
});

describe('POST /api/v1/auth/login brute-force lockout (C1)', () => {
  it('checks the lockout with the normalised email before reading the user', async () => {
    await post({ email: '  Person@ACME.test ', password: 'pw' });
    expect(findLoginBlocks).toHaveBeenCalledWith('203.0.113.9', EMAIL);
  });

  it('refuses a locked account with 429 and never verifies the password', async () => {
    H.blocks.email = { blocked: true, blockedUntil: new Date(Date.now() + 60_000) };
    const { verifyPassword } = await import('@/lib/auth/session');
    const res = await post({ email: EMAIL, password: 'pw' });
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('Retry-After'))).toBeGreaterThan(0);
    expect(vi.mocked(verifyPassword)).not.toHaveBeenCalled();
  });

  it('refuses a blocked IP with 429', async () => {
    H.blocks.ip = { blocked: true, blockedUntil: new Date(Date.now() + 60_000) };
    const res = await post({ email: EMAIL, password: 'pw' });
    expect(res.status).toBe(429);
  });

  it('records a failed attempt for a wrong password', async () => {
    H.passwordOk = false;
    const res = await post({ email: EMAIL, password: 'wrong' });
    expect(res.status).toBe(401);
    expect(recordFailedAttempt).toHaveBeenCalledWith(EMAIL, '203.0.113.9', 'vitest', 'Invalid credentials');
    expect(recordSuccessfulLogin).not.toHaveBeenCalled();
  });

  it('records a failed attempt for an unknown email', async () => {
    H.user = null;
    const res = await post({ email: EMAIL, password: 'pw' });
    expect(res.status).toBe(401);
    expect(recordFailedAttempt).toHaveBeenCalledTimes(1);
  });

  it('records a successful login and issues a session', async () => {
    const res = await post({ email: EMAIL, password: 'pw' });
    expect(res.status).toBe(200);
    expect(recordSuccessfulLogin).toHaveBeenCalledWith(EMAIL, '203.0.113.9', 'vitest');
    expect(recordFailedAttempt).not.toHaveBeenCalled();
  });
});

describe('POST /api/v1/auth/login tenant IP allow-list (C1, #15)', () => {
  it('denies sign-in from an address outside the allow-list with 403 and no session', async () => {
    H.ipAllowed = false;
    const { createToken } = await import('@/lib/auth/session');
    const res = await post({ email: EMAIL, password: 'pw' });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error?: { code?: string } }).error?.code).toBe('ERR_IP_NOT_ALLOWED');
    expect(checkLoginIpAllowed).toHaveBeenCalledWith(TENANT_ID, USER_ID, '203.0.113.9');
    expect(recordFailedAttempt).toHaveBeenCalledWith(EMAIL, '203.0.113.9', 'vitest', 'IP not in tenant allow list');
    expect(vi.mocked(createToken)).not.toHaveBeenCalled();
  });

  it('skips the allow-list for a user with no tenant yet', async () => {
    H.user = { ...H.user!, lastTenantId: null };
    const res = await post({ email: EMAIL, password: 'pw' });
    expect(res.status).toBe(200);
    expect(checkLoginIpAllowed).not.toHaveBeenCalled();
  });
});
