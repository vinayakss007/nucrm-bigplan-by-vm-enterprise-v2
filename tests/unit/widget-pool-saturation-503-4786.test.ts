/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4786 — the contacts widget turned a saturated DB pool into a 500 and an
 * auto-filed error issue. withApiRoute already owns the right answer for that
 * class (503 + Retry-After, #2122), so the widget must rethrow a pool
 * checkout timeout instead of swallowing it.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const m = vi.hoisted(() => ({
  execute: vi.fn(),
  logError: vi.fn(),
  requireAuth: vi.fn(),
}));

vi.mock('@/drizzle/db', () => ({ db: { execute: m.execute } }));
vi.mock('@/lib/auth/middleware', () => ({ requireAuth: m.requireAuth, can: () => true }));
vi.mock('@/lib/errors-server', () => ({ logError: m.logError, tenantMeta: () => ({}) }));
vi.mock('@/lib/dashboard/widget-cache', () => ({
  withCache: (_t: string, _k: string, _ttl: number, fetcher: () => Promise<Response>) => fetcher(),
}));
vi.mock('@/lib/api/with-api-route', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api/with-api-route')>('@/lib/api/with-api-route');
  return { ...actual, withApiRoute: <C>(fn: (request: NextRequest, context: C) => unknown) => fn };
});

const { GET } = await import('@/app/api/tenant/dashboard/widgets/stats/contacts/route');
const { isPoolSaturationError } = await import('@/lib/api/with-api-route');

const request = () =>
  new NextRequest('http://localhost:3000/api/tenant/dashboard/widgets/stats/contacts');

beforeEach(() => {
  vi.clearAllMocks();
  m.requireAuth.mockResolvedValue({
    userId: 'u1', tenantId: 't1', roleSlug: 'admin', permissions: { all: true },
    isAdmin: true, isSuperAdmin: false,
  });
});

describe('isPoolSaturationError (#4786)', () => {
  it('recognises the pg-pool checkout timeout and nothing else', () => {
    expect(isPoolSaturationError(new Error('timeout exceeded when trying to connect'))).toBe(true);
    expect(isPoolSaturationError(new Error('Failed query: begin'))).toBe(false);
    expect(isPoolSaturationError('timeout exceeded when trying to connect')).toBe(false);
    expect(isPoolSaturationError(undefined)).toBe(false);
  });
});

describe('contacts widget pool saturation (#4786)', () => {
  it('rethrows the checkout timeout from the auth path so withApiRoute can answer 503 + Retry-After', async () => {
    // #4786's "Failed query: begin | timeout exceeded when trying to connect"
    // is thrown by requireAuth (the session re-validation transaction), the one
    // part of the handler the route catch actually covers.
    m.requireAuth.mockRejectedValue(new Error('timeout exceeded when trying to connect'));

    await expect(GET(request())).rejects.toThrow(/timeout exceeded when trying to connect/);
    // Not filed as an application error: it is a capacity event, not a bug.
    expect(m.logError).not.toHaveBeenCalled();
  });

  it('still answers 500 and logs a real auth-path failure', async () => {
    m.requireAuth.mockRejectedValue(new Error('boom'));

    const res = await GET(request());

    expect(res.status).toBe(500);
    expect(m.logError).toHaveBeenCalledTimes(1);
  });
});

describe('pool saturation behind a drizzle wrapper (simulation load test, 2026-12-29)', () => {
  it('is recognised through the error cause chain', async () => {
    const { isPoolSaturationError } = await import('@/lib/db/pool-saturation');
    const pg = new Error('timeout exceeded when trying to connect');
    const wrapped = Object.assign(new Error('Failed query: begin\nparams: '), { cause: pg });
    expect(isPoolSaturationError(wrapped)).toBe(true);
    expect(isPoolSaturationError(new Error('Connection terminated due to connection timeout'))).toBe(true);
    expect(isPoolSaturationError(Object.assign(new Error('Failed query: select'), { cause: new Error('syntax error') }))).toBe(false);
  });
});
