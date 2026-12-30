/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
// #5308 batch api-a-1: every handler below now parses its body with Zod.
// Each route gets one malformed body (400, nothing read or written) and one
// minimal valid body that must keep the status the handler answered before.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

const TENANT = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';

// ── db: every builder chain resolves to the next queued result ──
const dbResults: unknown[] = [];
const dbCalls: string[] = [];
function chain(kind: string): unknown {
  dbCalls.push(kind);
  const target = {
    then: (ok: (v: unknown) => unknown, err?: (e: unknown) => unknown) =>
      Promise.resolve(dbResults.length ? dbResults.shift() : []).then(ok, err),
  };
  const proxy: unknown = new Proxy(target, {
    get: (t, prop) => (prop === 'then' ? t.then : () => proxy),
  });
  return proxy;
}
const findFirst = vi.fn(async () => null as unknown);
vi.mock('@/drizzle/db', () => ({
  db: {
    select: () => chain('select'),
    insert: () => chain('insert'),
    update: () => chain('update'),
    delete: () => chain('delete'),
    query: { tenants: { findFirst: () => findFirst() }, users: { findFirst: () => findFirst() } },
  },
}));

vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: (h: unknown) => h }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn() }));
vi.mock('@/lib/audit/super-admin', () => ({ logSuperAdminAction: vi.fn() }));
vi.mock('@/lib/api/concurrency', () => ({ concurrencyGuard: vi.fn(async () => null) }));
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: vi.fn(async () => null) }));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => null),
  RateLimiter: class { async check() { return { allowed: true }; } },
}));

const authCtx = { tenantId: TENANT, userId: USER, isAdmin: true, isSuperAdmin: true, user: { email: 'a@b.c' } };
vi.mock('@/lib/auth/middleware', () => ({ requireAuth: vi.fn(async () => authCtx) }));

const setOverride = vi.fn();
vi.mock('@/lib/flags', () => ({
  getAllFlags: vi.fn(async () => []),
  isEnabled: vi.fn(async () => true),
  setOverride: (...a: unknown[]) => setOverride(...a),
  deleteOverride: vi.fn(),
  DEFINED_FLAGS: [{ key: 'dashboard-v2' }],
}));

const oauthLookup = vi.fn(async () => [] as unknown[]);
const withTenantContext = vi.fn(async () => true as unknown);
const withSecurityContext = vi.fn(async () => null as unknown);
vi.mock('@/lib/db/rls', () => ({
  withOAuthClientLookupContext: () => oauthLookup(),
  withTokenIssueContext: vi.fn(async () => 0),
  withAuthLookupContext: vi.fn(async () => []),
  setTokenIssueContext: vi.fn(),
  withTenantContext: () => withTenantContext(),
  withSecurityContext: () => withSecurityContext(),
  setTenantContext: vi.fn(),
  setUserContext: vi.fn(),
  NO_USER_SENTINEL: 'none',
}));

const handleSSOCallback = vi.fn(async () => ({ userId: USER, sessionId: 's', email: 'a@b.c', token: 't' }));
vi.mock('@/lib/auth/sso', () => ({ initiateSSO: vi.fn(), handleSSOCallback: () => handleSSOCallback() }));
vi.mock('@/lib/cache/sessions', () => ({ deleteUserSessions: vi.fn() }));
vi.mock('@/lib/portal-auth', () => ({ resolvePortalIdentity: vi.fn(async () => ({ tenantId: TENANT })) }));

const recordSigner = vi.fn(async () => ({ ok: true, status: 'declined' }));
vi.mock('@/lib/esignature', () => ({
  getInternalSigningByToken: vi.fn(),
  recordInternalSignerEvent: () => recordSigner(),
  writeInternalSignerEvent: vi.fn(),
  listSigningEvents: vi.fn(),
}));

const cronPost = vi.fn(async () => NextResponse.json({ ok: true }));
vi.mock('@/app/api/cron/cleanup/route', () => ({ POST: () => cronPost() }));
vi.mock('@/app/api/cron/backup-health/route', () => ({ POST: () => cronPost() }));
vi.mock('@/app/api/cron/usage-snapshot/route', () => ({ POST: () => cronPost() }));

vi.mock('@/lib/auth/session', () => ({
  createToken: vi.fn(), setSessionCookie: vi.fn(), setImpersonationTokenCookie: vi.fn(),
  getCurrentUserForToken: vi.fn(), hashToken: vi.fn(), IMPERSONATION_COOKIE_NAME: 'imp',
}));
vi.mock('fs/promises', () => ({ writeFile: vi.fn(), mkdir: vi.fn() }));
vi.mock('@/lib/restore/backup-parser', () => ({ parseBackupFile: vi.fn(), formatFileSize: vi.fn() }));

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
const json = (url: string, body: unknown, method = 'POST', headers: Record<string, string> = {}) =>
  new NextRequest(`http://localhost${url}`, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
const form = (url: string, fields: Record<string, string | Blob>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  return new NextRequest(`http://localhost${url}`, { method: 'POST', body: fd });
};
const call = (h: unknown, req: NextRequest, params: Record<string, string> = {}) =>
  (h as Handler)(req, { params: Promise.resolve(params) });

beforeEach(() => {
  vi.clearAllMocks();
  dbResults.length = 0;
  dbCalls.length = 0;
});

describe('admin/flags POST', () => {
  it('rejects a non-boolean enabled without storing an override', async () => {
    const { POST } = await import('@/app/api/admin/flags/route');
    const res = await call(POST, json('/api/admin/flags', { key: 'dashboard-v2', enabled: 'yes' }));
    expect(res.status).toBe(400);
    expect(setOverride).not.toHaveBeenCalled();
  });
  it('stores a valid override', async () => {
    const { POST } = await import('@/app/api/admin/flags/route');
    const res = await call(POST, json('/api/admin/flags', { key: 'dashboard-v2', enabled: true, percentage: 10 }));
    expect(res.status).toBe(200);
    expect(setOverride).toHaveBeenCalledWith('dashboard-v2', { enabled: true, tenantIds: undefined, userIds: undefined, percentage: 10 });
  });
});

describe('auth/oauth token + revoke', () => {
  for (const path of ['token', 'revoke'] as const) {
    it(`${path}: a file part is invalid_request and never reaches the client lookup`, async () => {
      const { POST } = await import(`@/app/api/auth/oauth/${path}/route`);
      const res = await call(POST, form(`/api/auth/oauth/${path}`, { client_id: new Blob(['x']), client_secret: 's' }));
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe('invalid_request');
      expect(oauthLookup).not.toHaveBeenCalled();
    });
    it(`${path}: missing credentials keep the old message`, async () => {
      const { POST } = await import(`@/app/api/auth/oauth/${path}/route`);
      const res = await call(POST, form(`/api/auth/oauth/${path}`, { client_id: 'c' }));
      expect(res.status).toBe(400);
      expect((await res.json()).error_description).toBe('Missing client credentials');
    });
    it(`${path}: well-formed credentials still reach the lookup (401 for an unknown client)`, async () => {
      const { POST } = await import(`@/app/api/auth/oauth/${path}/route`);
      const res = await call(POST, form(`/api/auth/oauth/${path}`, { client_id: 'c', client_secret: 's', grant_type: 'refresh_token' }));
      expect(res.status).toBe(401);
      expect(oauthLookup).toHaveBeenCalledTimes(1);
    });
  }
});

describe('auth/sso/[provider] POST', () => {
  const cookie = { cookie: 'sso_state=st' };
  it('rejects a non-string state before the callback runs', async () => {
    const { POST } = await import('@/app/api/auth/sso/[provider]/route');
    const res = await call(POST, json('/api/auth/sso/oidc', { tenant_id: TENANT, state: 42 }, 'POST', cookie), { provider: 'oidc' });
    expect(res.status).toBe(400);
    expect(handleSSOCallback).not.toHaveBeenCalled();
  });
  it('rejects a tenant_id that is not a UUID', async () => {
    const { POST } = await import('@/app/api/auth/sso/[provider]/route');
    const res = await call(POST, json('/api/auth/sso/oidc', { tenant_id: 'x', state: 'st' }, 'POST', cookie), { provider: 'oidc' });
    expect(res.status).toBe(400);
    expect(handleSSOCallback).not.toHaveBeenCalled();
  });
  it('completes a valid callback', async () => {
    const { POST } = await import('@/app/api/auth/sso/[provider]/route');
    const res = await call(POST, json('/api/auth/sso/oidc', { tenant_id: TENANT, state: 'st', code: 'c' }, 'POST', cookie), { provider: 'oidc' });
    expect(res.status).toBe(200);
    expect(handleSSOCallback).toHaveBeenCalledTimes(1);
  });
});

describe('emergency/recover POST', () => {
  beforeEach(() => { process.env['EMERGENCY_RECOVERY_KEY'] = 'k'.repeat(40); });
  it('rejects a non-boolean disable_2fa without touching users', async () => {
    const { POST } = await import('@/app/api/emergency/recover/route');
    const res = await call(POST, json('/api/emergency/recover', { emergency_key: 'k'.repeat(40), email: 'a@b.c', new_password: 'p'.repeat(12), disable_2fa: 'yes' }));
    expect(res.status).toBe(400);
    expect(withSecurityContext).not.toHaveBeenCalled();
  });
  it('keeps the generic 200 for a valid body with a wrong key', async () => {
    const { POST } = await import('@/app/api/emergency/recover/route');
    const res = await call(POST, json('/api/emergency/recover', { emergency_key: 'z'.repeat(40), email: 'a@b.c', new_password: 'p'.repeat(12) }));
    expect(res.status).toBe(200);
    expect(withSecurityContext).not.toHaveBeenCalled();
  });
});

describe('public/kb/articles/[id] POST', () => {
  it('rejects an unknown action with INVALID_ACTION', async () => {
    const { POST } = await import('@/app/api/public/kb/articles/[id]/route');
    const res = await call(POST, json('/api/public/kb/articles/x', { action: 'love' }), { id: TENANT });
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe('INVALID_ACTION');
    expect(withTenantContext).not.toHaveBeenCalled();
  });
  it('records valid feedback', async () => {
    const { POST } = await import('@/app/api/public/kb/articles/[id]/route');
    const res = await call(POST, json('/api/public/kb/articles/x', { action: 'helpful' }), { id: TENANT });
    expect(res.status).toBe(200);
  });
});

describe('public/sign/[token] POST', () => {
  const token = 'a'.repeat(43);
  it('rejects a non-string signature without recording an event', async () => {
    const { POST } = await import('@/app/api/public/sign/[token]/route');
    const res = await call(POST, json(`/api/public/sign/${token}`, { action: 'sign', signature: 7 }), { token });
    expect(res.status).toBe(400);
    expect(recordSigner).not.toHaveBeenCalled();
  });
  it('rejects an unknown action', async () => {
    const { POST } = await import('@/app/api/public/sign/[token]/route');
    const res = await call(POST, json(`/api/public/sign/${token}`, { action: 'approve' }), { token });
    expect(res.status).toBe(400);
    expect(recordSigner).not.toHaveBeenCalled();
  });
  it('records a decline', async () => {
    const { POST } = await import('@/app/api/public/sign/[token]/route');
    const res = await call(POST, json(`/api/public/sign/${token}`, { action: 'decline' }), { token });
    expect(res.status).toBe(200);
  });
});

describe('superadmin/cron POST', () => {
  beforeEach(() => { process.env.CRON_SECRET = 'test-secret'; });
  it('rejects an unknown job', async () => {
    const { POST } = await import('@/app/api/superadmin/cron/route');
    const res = await call(POST, json('/api/superadmin/cron', { job: 'nope' }));
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toBe('Unknown job: nope');
    expect(cronPost).not.toHaveBeenCalled();
  });
  it('runs a known job', async () => {
    const { POST } = await import('@/app/api/superadmin/cron/route');
    const res = await call(POST, json('/api/superadmin/cron', { job: 'cleanup' }));
    expect(res.status).toBe(200);
    expect(cronPost).toHaveBeenCalledTimes(1);
  });
});

describe('superadmin/impersonate POST', () => {
  it('rejects a tenantId that is not a UUID before any read', async () => {
    const { POST } = await import('@/app/api/superadmin/impersonate/route');
    const res = await call(POST, json('/api/superadmin/impersonate', { tenantId: 'acme' }));
    expect(res.status).toBe(400);
    expect(dbCalls).toEqual([]);
  });
  it('still looks up the named user (404 when absent)', async () => {
    const { POST } = await import('@/app/api/superadmin/impersonate/route');
    const res = await call(POST, json('/api/superadmin/impersonate', { tenantId: TENANT, userId: USER }));
    expect(res.status).toBe(404);
    expect(dbCalls).toEqual(['select']);
  });
});

describe('superadmin/plans/[id]/offerings PUT', () => {
  it('rejects a non-boolean enabled without writing', async () => {
    const { PUT } = await import('@/app/api/superadmin/plans/[id]/offerings/route');
    const res = await call(PUT, json('/api/superadmin/plans/free/offerings', { offerings: [{ module_id: 'm', enabled: 'yes' }] }, 'PUT'), { id: 'free' });
    expect(res.status).toBe(400);
    expect(dbCalls).toEqual([]);
  });
  it('accepts an empty batch', async () => {
    const { PUT } = await import('@/app/api/superadmin/plans/[id]/offerings/route');
    const res = await call(PUT, json('/api/superadmin/plans/free/offerings', { offerings: [] }, 'PUT'), { id: 'free' });
    expect(res.status).toBe(200);
  });
});

describe('superadmin/selective-restore/backups POST', () => {
  it('rejects a text part named file without inserting', async () => {
    const { POST } = await import('@/app/api/superadmin/selective-restore/backups/route');
    const res = await call(POST, form('/api/superadmin/selective-restore/backups', { file: 'not-a-file' }));
    expect(res.status).toBe(400);
    expect(dbCalls).toEqual([]);
  });
  it('passes a real file through to the extension check', async () => {
    const { POST } = await import('@/app/api/superadmin/selective-restore/backups/route');
    const res = await call(POST, form('/api/superadmin/selective-restore/backups', { file: new File(['x'], 'dump.txt') }));
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toContain('.sql');
  });
});

describe('superadmin/tenant-settings PATCH', () => {
  it('rejects a non-object sub-tree without reading the tenant', async () => {
    const { PATCH } = await import('@/app/api/superadmin/tenant-settings/route');
    const res = await call(PATCH, json('/api/superadmin/tenant-settings', { tenant_id: TENANT, settings: { picklists: 'x' } }, 'PATCH'));
    expect(res.status).toBe(400);
    expect(dbCalls).toEqual([]);
  });
  it('merges a valid sub-tree', async () => {
    dbResults.push([{ id: TENANT, name: 'Acme', settings: {} }], [{ id: TENANT }]);
    const { PATCH } = await import('@/app/api/superadmin/tenant-settings/route');
    const res = await call(PATCH, json('/api/superadmin/tenant-settings', { tenant_id: TENANT, settings: { localization: { tz: 'UTC' } } }, 'PATCH'));
    expect(res.status).toBe(200);
    expect(dbCalls).toEqual(['select', 'update']);
  });
});

describe('superadmin/tenants/[id]/limits PATCH', () => {
  it('rejects a non-scalar limit without reading the tenant', async () => {
    const { PATCH } = await import('@/app/api/superadmin/tenants/[id]/limits/route');
    const res = await call(PATCH, json(`/api/superadmin/tenants/${TENANT}/limits`, { maxUsers: { n: 1 } }, 'PATCH'), { id: TENANT });
    expect(res.status).toBe(400);
    expect(findFirst).not.toHaveBeenCalled();
  });
  it('still names unknown fields (passthrough)', async () => {
    findFirst.mockResolvedValueOnce({ settings: {}, metadata: {} });
    const { PATCH } = await import('@/app/api/superadmin/tenants/[id]/limits/route');
    const res = await call(PATCH, json(`/api/superadmin/tenants/${TENANT}/limits`, { maxUserz: 1 }, 'PATCH'), { id: TENANT });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain('maxUserz');
  });
  it('saves a valid limit', async () => {
    findFirst.mockResolvedValueOnce({ settings: {}, metadata: {} });
    dbResults.push([{ id: TENANT }]);
    const { PATCH } = await import('@/app/api/superadmin/tenants/[id]/limits/route');
    const res = await call(PATCH, json(`/api/superadmin/tenants/${TENANT}/limits`, { maxUsers: 5 }, 'PATCH'), { id: TENANT });
    expect(res.status).toBe(200);
    expect((await res.json()).limitOverrides).toEqual({ maxUsers: 5 });
  });
});
