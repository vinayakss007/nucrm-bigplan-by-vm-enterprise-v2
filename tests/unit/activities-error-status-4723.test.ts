/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4723 — a failed activity read answered HTTP 200.
 *
 * `GET /api/tenant/activities` ended its catch with
 * `apiError(err, "Internal server error", 200)`, so a pool timeout or any other
 * server failure came back as a *successful* response carrying
 * `{ error: "Internal server error" }`. `apiFetcher` deliberately does not treat
 * a bare `{ error }` body as a transport failure (29 panels read that shape as a
 * body-level refusal), so TanStack Query resolved, the page mapped the body to
 * zero rows, and rendered "No activity yet" instead of its failure card.
 *
 * The status is the signal the page's `failed` state depends on, so this pins
 * it at the route.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const failure = vi.hoisted(() => ({ message: 'relation "activities" does not exist' }));
vi.mock('@/drizzle/db', () => ({
  db: {
    select: () => {
      throw new Error(failure.message);
    },
  },
}));

vi.mock('@/lib/auth/middleware', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth/middleware')>('@/lib/auth/middleware');
  return { ...actual, requireAuth: vi.fn(), can: () => true };
});

vi.mock('@/lib/api/with-api-route', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api/with-api-route')>('@/lib/api/with-api-route');
  return { ...actual, withApiRoute: <C>(fn: (request: NextRequest, context: C) => unknown) => fn };
});

vi.mock('@/lib/errors-server', () => ({
  logError: vi.fn().mockResolvedValue(undefined),
  tenantMeta: () => ({}),
}));

vi.mock('@/lib/errors', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/errors')>()),
  logError: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@sentry/nextjs', () => ({ captureException: vi.fn() }));
vi.mock('@/lib/critical-error-alert', () => ({ sendCriticalErrorAlert: vi.fn().mockResolvedValue(undefined) }));

const { requireAuth } = await import('@/lib/auth/middleware');
const { GET } = await import('@/app/api/tenant/activities/route');

beforeEach(() => {
  (requireAuth as ReturnType<typeof vi.fn>).mockResolvedValue({
    userId: '77777777-7777-4777-8777-777777777777',
    tenantId: '11111111-1111-4111-8111-111111111111',
    roleSlug: 'admin',
    permissions: { all: true },
    isAdmin: true,
    isSuperAdmin: false,
  });
});

describe('GET /api/tenant/activities failure status (#4723)', () => {
  it('answers 500, not 200, when the read throws', async () => {
    const res = await GET(new NextRequest(new URL('/api/tenant/activities', 'http://localhost:3000'), {
      method: 'GET',
      headers: { 'x-forwarded-for': '127.0.0.1' },
    }));

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Internal server error' });
  });

  it('answers 503 + Retry-After (still not 200) when the pool is saturated', async () => {
    failure.message = 'timeout exceeded when trying to connect';
    const res = await GET(new NextRequest(new URL('/api/tenant/activities', 'http://localhost:3000'), {
      method: 'GET',
      headers: { 'x-forwarded-for': '127.0.0.1' },
    }));
    expect(res.status).toBe(503);
    expect(res.headers.get('Retry-After')).toBe('2');
  });
});
