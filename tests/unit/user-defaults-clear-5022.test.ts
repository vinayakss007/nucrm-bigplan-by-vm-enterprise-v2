/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #5022 — "User defaults: clearing a default never persists but toasts 'Saved'".
 *
 * The editor treats a select's "Unset (use platform default)" option as removing
 * the key from the map it sends, but the route's jsonb merge only ever *added*
 * keys (`||`), so the stored default came back on reload while the client
 * toasted "Saved". The PATCH now takes an explicit `clear_keys` list of known
 * keys and removes them from the stored `user_defaults` with a jsonb `-`
 * before the merge, so a clear-only save is a real clear.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  sqlVals: [] as unknown[][],
  setArgs: null as Record<string, unknown> | null,
  mockBody: {} as Record<string, unknown>,
  mockAuthResult: null as Record<string, unknown> | null,
  mockAuthIsResponse: false,
  logAudit: vi.fn(),
}));

vi.mock('@/drizzle/db', () => ({
  db: {
    update: () => ({
      set: (v: Record<string, unknown>) => {
        h.setArgs = v;
        return {
          where: () => ({
            returning: async () => [{ id: 'tenant-1' }],
          }),
        };
      },
    }),
  },
}));
vi.mock('@/drizzle/schema', () => ({ tenants: {} }));
vi.mock('drizzle-orm', () => ({
  and: (...a: unknown[]) => a,
  eq: (...a: unknown[]) => a,
  sql: (strings: unknown, ...vals: unknown[]) => {
    if (Array.isArray(strings)) { h.sqlVals.push(vals); return { text: 'sql' }; }
    return strings;
  },
}));
vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: () => h.mockAuthResult,
}));
vi.mock('@/lib/api/mutating-rate-limit', () => ({
  rateLimitMutating: async () => null,
}));
vi.mock('@/lib/api/concurrency', () => ({
  concurrencyGuard: async () => null,
  updatedAtMs: (c: unknown) => c,
}));
vi.mock('@/lib/errors-server', () => ({
  logError: () => undefined,
  tenantMeta: () => ({}),
}));
vi.mock('@/lib/api/validate', async () => ({
  ...(await vi.importActual<typeof import('@/lib/api/validate')>('@/lib/api/validate')),
  readJsonBody: async () => h.mockBody,
}));
vi.mock('@/lib/api/with-api-route', () => ({
  withApiRoute: <T>(fn: T) => fn,
}));
vi.mock('@/lib/api/api-envelope', () => ({
  apiFail: (code: string, message: string) => ({ ok: false, error: { code, message } }),
}));
vi.mock('@/lib/audit', () => ({
  logAudit: (...args: unknown[]) => h.logAudit(...args),
}));

const authCtx = { tenantId: 'tenant-1', userId: 'admin-1', isAdmin: true };

async function callPatch(body: Record<string, unknown>) {
  h.mockBody = body;
  h.mockAuthResult = authCtx;
  const { PATCH } = await import('@/app/api/tenant/admin/user-defaults/route');
  const req = new Request('http://localhost/api/tenant/admin/user-defaults', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }) as unknown as Request;
  return (PATCH as unknown as (req: Request) => Promise<Response>)(req);
}

beforeEach(() => {
  h.sqlVals = [];
  h.setArgs = null;
  h.logAudit.mockClear();
  h.mockBody = {};
});

describe('/api/tenant/admin/user-defaults PATCH — clear_keys (#5022)', () => {
  it('rejects an unknown clear key', async () => {
    const res = await callPatch({ user_defaults: {}, clear_keys: ['bogus'] });
    expect(res.status).toBe(400);
  });

  it('rejects a clear-only save when no key is cleared', async () => {
    const res = await callPatch({ user_defaults: {} });
    expect(res.status).toBe(400);
  });

  it('drops the cleared keys from the stored user_defaults map', async () => {
    const res = await callPatch({ user_defaults: { default_page_size: 25 }, clear_keys: ['theme'] });
    expect(res.status).toBe(200);
    const vals = h.sqlVals.flat();
    expect(vals).toContain('["theme"]');
    expect(vals).toContain('{"default_page_size":25}');
    expect(h.logAudit).toHaveBeenCalled();
  });

  it('allows a clear-only save (no other valid fields)', async () => {
    const res = await callPatch({ user_defaults: {}, clear_keys: ['show_tips'] });
    expect(res.status).toBe(200);
    const vals = h.sqlVals.flat();
    expect(vals).toContain('["show_tips"]');
  });
});
