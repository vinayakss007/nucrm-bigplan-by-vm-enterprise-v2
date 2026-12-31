/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * Finder report finding 10: portal login answered 401 "Invalid credentials"
 * for an unknown email and 401 "Token expired or invalid" for a known one, and
 * rate-limited only per (case-sensitive) email. Now every credential failure
 * answers the same body, the unknown-email path does the same hash work, and
 * attempts are limited per IP, per workspace and per lowercased email.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createHash } from 'node:crypto';
import type { NextRequest } from 'next/server';

const TOKEN = 'ptok-0123456789abcdef';
const TENANT = '11111111-1111-4111-8111-111111111111';

const H = vi.hoisted(() => ({
  client: null as Record<string, unknown> | null,
  checkRateLimit: vi.fn(),
  emailCheck: vi.fn(),
  hashCalls: [] as string[],
}));

vi.mock('@/lib/db/portal-lookup-context', () => ({
  withPortalLookupContext: vi.fn(async (_claims: unknown, fn: (tx: unknown) => unknown) => {
    let call = 0;
    const tx = {
      select: () => {
        call++;
        const rows = call === 1
          ? [{ value: { enabled: true } }]
          : (H.client ? [H.client] : []);
        const b: Record<string, unknown> = {};
        for (const m of ['from', 'where']) b[m] = () => b;
        b['limit'] = () => Promise.resolve(rows);
        return b;
      },
    };
    return fn(tx);
  }),
}));
vi.mock('@/lib/db/rls', () => ({
  withTenantContext: vi.fn(async () => undefined),
  NO_USER_SENTINEL: '00000000-0000-0000-0000-000000000000',
}));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: H.checkRateLimit,
  rateLimiter: { check: H.emailCheck },
}));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn() }));
vi.mock('@/lib/auth/token-hash', () => ({
  hashTokenCredential: (raw: string) => {
    H.hashCalls.push(raw);
    return createHash('sha256').update(raw).digest('hex');
  },
}));

const { POST } = await import('@/app/api/tenant/portal/login/route');

function post(body: Record<string, unknown>) {
  return POST(new Request('http://localhost/api/tenant/portal/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-real-ip': '203.0.113.9' },
    body: JSON.stringify(body),
  }) as unknown as NextRequest);
}

const liveClient = (expiresAt = new Date(Date.now() + 86_400_000)) => ({
  id: 'c1', name: 'Ada', email: 'ada@example.com',
  accessToken: createHash('sha256').update(TOKEN).digest('hex'), expiresAt,
});

beforeEach(() => {
  H.client = null;
  H.hashCalls.length = 0;
  H.checkRateLimit.mockReset().mockResolvedValue(null);
  H.emailCheck.mockReset().mockResolvedValue({ allowed: true });
});

describe('portal login enumeration (finding 10)', () => {
  it('answers unknown email, wrong token and expired token identically', async () => {
    const unknown = await post({ email: 'nobody@example.com', token: TOKEN, tenant_id: TENANT });

    H.client = liveClient();
    const wrong = await post({ email: 'ada@example.com', token: 'not-the-token', tenant_id: TENANT });

    H.client = liveClient(new Date(Date.now() - 1000));
    const expired = await post({ email: 'ada@example.com', token: TOKEN, tenant_id: TENANT });

    const bodies = await Promise.all([unknown, wrong, expired].map((r) => r.text()));
    expect([unknown.status, wrong.status, expired.status]).toEqual([401, 401, 401]);
    expect(new Set(bodies).size).toBe(1);
  });

  it('hashes the presented token even when the email is unknown', async () => {
    await post({ email: 'nobody@example.com', token: TOKEN, tenant_id: TENANT });
    expect(H.hashCalls).toContain(TOKEN);
  });

  it('still signs in a valid client', async () => {
    H.client = liveClient();
    const res = await post({ email: 'ada@example.com', token: TOKEN, tenant_id: TENANT });
    expect(res.status).toBe(200);
  });

  it('limits per IP and per workspace before any lookup, and keys the email bucket case-insensitively', async () => {
    await post({ email: '  Ada@Example.COM ', token: TOKEN, tenant_id: TENANT });
    const actions = H.checkRateLimit.mock.calls.map((c) => c[1]);
    expect(actions).toEqual([
      expect.objectContaining({ action: 'portal-login' }),
      expect.objectContaining({ action: 'portal-login-tenant', scopeKey: TENANT }),
    ]);
    expect(actions[0]).not.toHaveProperty('scopeKey');
    expect(H.emailCheck.mock.calls[0]![0]).toBe(`portal_login:${TENANT}:ada@example.com`);
    expect(H.emailCheck.mock.calls[0]![2]).toBe(15 * 60);
  });

  it('stops at the IP limit without reading anything', async () => {
    const { NextResponse } = await import('next/server');
    H.checkRateLimit.mockResolvedValueOnce(NextResponse.json({ error: 'Rate limit exceeded.' }, { status: 429 }));
    const { withPortalLookupContext } = await import('@/lib/db/portal-lookup-context');
    vi.mocked(withPortalLookupContext).mockClear();
    const res = await post({ email: 'ada@example.com', token: TOKEN, tenant_id: TENANT });
    expect(res.status).toBe(429);
    expect(withPortalLookupContext).not.toHaveBeenCalled();
    expect(H.emailCheck).not.toHaveBeenCalled();
  });
});
