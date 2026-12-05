/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4299 — API key expiry is stored from the validated body.
 *
 * Before the fix the canvas was three different field names that never met:
 * the settings page sent `expires_days` (a string), this route read the raw
 * `expires_in_days` and only accepted a number, and the Zod schema accepted
 * `expires_at` which the handler then ignored. A key created from the UI
 * therefore never expired, while the API docs promised it would.
 *
 * These tests drive the real route with the real schema and assert on the
 * `expiresAt` argument handed to `generateApiKey`, so a regression that goes
 * back to reading the raw body (or to a different field name) fails here.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const h = vi.hoisted(() => ({
  expiresArgs: [] as (string | null | undefined)[],
}));

vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: <T,>(fn: T) => fn }));
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: async () => null }));
vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: async () => ({
    userId: 'user-1',
    tenantId: 'tenant-1',
    isAdmin: true,
    isSuperAdmin: false,
    roleSlug: 'admin',
    permissions: { all: true },
  }),
  can: () => true,
}));
vi.mock('@/lib/auth/api-key', () => ({
  generateApiKey: async (
    _tenantId: string,
    _userId: string,
    _name: string,
    _scopes: string[],
    expiresAt?: string | null,
  ) => {
    h.expiresArgs.push(expiresAt);
    return { key: 'ak_live_test', prefix: 'ak_live_test' };
  },
}));
vi.mock('@/drizzle/db', () => ({ db: {} }));
vi.mock('@/lib/errors-server', () => ({ logError: async () => {} }));

function post(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/tenant/api-keys', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

const BASE = { name: 'CI key', scopes: ['contacts:read'] };

describe('#4299 POST /api/tenant/api-keys expiry', () => {
  beforeEach(() => {
    h.expiresArgs.length = 0;
  });

  it('turns expires_in_days into an absolute expiry ~N days from now', async () => {
    const route = await import('../../app/api/tenant/api-keys/route');
    const before = Date.now();
    const res = await route.POST(post({ ...BASE, expires_in_days: 30 }));
    const after = Date.now();

    expect(res.status).toBe(201);
    expect(h.expiresArgs).toHaveLength(1);
    const got = new Date(h.expiresArgs[0] as string).getTime();
    expect(got).toBeGreaterThanOrEqual(before + 30 * 86_400_000 - 1000);
    expect(got).toBeLessThanOrEqual(after + 30 * 86_400_000 + 1000);
  });

  it('honours an absolute expires_at', async () => {
    const route = await import('../../app/api/tenant/api-keys/route');
    const res = await route.POST(
      post({ ...BASE, expires_at: '2030-01-02T03:04:05.000Z' }),
    );

    expect(res.status).toBe(201);
    expect(h.expiresArgs[0]).toBe('2030-01-02T03:04:05.000Z');
  });

  it('prefers expires_at when both forms are supplied', async () => {
    const route = await import('../../app/api/tenant/api-keys/route');
    const res = await route.POST(
      post({ ...BASE, expires_in_days: 30, expires_at: '2030-01-02T03:04:05.000Z' }),
    );

    expect(res.status).toBe(201);
    expect(h.expiresArgs[0]).toBe('2030-01-02T03:04:05.000Z');
  });

  it('stores NULL when no expiry is requested', async () => {
    const route = await import('../../app/api/tenant/api-keys/route');
    const res = await route.POST(post(BASE));

    expect(res.status).toBe(201);
    expect(h.expiresArgs[0]).toBeNull();
  });

  it.each([
    ['a string', '30'],
    ['zero', 0],
    ['negative', -5],
    ['fractional', 1.5],
    ['beyond the cap', 3651],
  ])('rejects expires_in_days as %s', async (_label, value) => {
    const route = await import('../../app/api/tenant/api-keys/route');
    const res = await route.POST(post({ ...BASE, expires_in_days: value }));

    expect(res.status).toBe(400);
    expect(h.expiresArgs).toHaveLength(0);
  });
});
