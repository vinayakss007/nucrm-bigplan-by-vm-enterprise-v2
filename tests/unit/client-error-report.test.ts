import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

const logError = vi.fn().mockResolvedValue(undefined);
const requireAuth = vi.fn();
const checkRateLimit = vi.fn().mockResolvedValue(null);
vi.mock('@/lib/errors-server', () => ({ logError: (...a: unknown[]) => logError(...a) }));
vi.mock('@/lib/auth/middleware', () => ({ requireAuth: (...a: unknown[]) => requireAuth(...a) }));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: (...a: unknown[]) => checkRateLimit(...a) }));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: (h: unknown) => h }));

import { POST } from '@/app/api/errors/client/route';

const req = (body: unknown) =>
  new NextRequest('http://localhost/api/errors/client', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

describe('POST /api/errors/client', () => {
  beforeEach(() => {
    logError.mockClear();
    checkRateLimit.mockResolvedValue(null);
    requireAuth.mockResolvedValue({ userId: 'u1', tenantId: 't1' });
  });

  it('rejects unauthenticated callers without logging', async () => {
    requireAuth.mockResolvedValue(NextResponse.json({ error: 'no' }, { status: 401 }));
    const res = await POST(req({ message: 'x', context: 'c' }), {} as never);
    expect(res.status).toBe(401);
    expect(logError).not.toHaveBeenCalled();
  });

  it('records a valid report with user, tenant, digest and path without query', async () => {
    const res = await POST(
      req({ message: 'boom', stack: 'at x', context: 'superadmin-audit', digest: 'd1', path: '/superadmin/audit?t=secret' }),
      {} as never,
    );
    expect(res.status).toBe(201);
    const arg = logError.mock.calls[0]![0];
    expect(arg.context).toBe('client:superadmin-audit');
    expect(arg.userId).toBe('u1');
    expect(arg.tenantId).toBe('t1');
    expect(arg.requestUrl).toBe('/superadmin/audit');
    expect(arg.metadata).toEqual({ source: 'client', digest: 'd1' });
    expect(arg.captureToSentry).toBe(false);
    expect(JSON.stringify(arg)).not.toContain('secret');
  });

  it('rejects oversize and missing fields with 400', async () => {
    expect((await POST(req({ message: 'a'.repeat(1001), context: 'c' }), {} as never)).status).toBe(400);
    expect((await POST(req({ context: 'c' }), {} as never)).status).toBe(400);
    expect(logError).not.toHaveBeenCalled();
  });

  it('returns the limiter response when rate limited', async () => {
    checkRateLimit.mockResolvedValue(NextResponse.json({ error: 'slow' }, { status: 429 }));
    const res = await POST(req({ message: 'x', context: 'c' }), {} as never);
    expect(res.status).toBe(429);
    expect(logError).not.toHaveBeenCalled();
  });
});
