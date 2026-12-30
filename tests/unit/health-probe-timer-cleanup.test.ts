/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * The readiness probe races the DB query against a 3s timer. The timer used to
 * stay armed after the query won, so every probe left a live timer behind. The
 * timeout must still fire when the query hangs, and must be cleared when it does not.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@sentry/nextjs', () => ({ captureException: vi.fn() }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn() }));

const executeMock = vi.fn();
vi.mock('@/drizzle/db', () => ({ db: { execute: (...a: unknown[]) => executeMock(...a) } }));

const req = () => ({ nextUrl: { searchParams: new URLSearchParams() } });
const load = async () => (await import('@/app/api/health/route')).GET;

describe('/api/health probe timer', () => {
  beforeEach(() => { vi.resetModules(); executeMock.mockReset(); vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('leaves no timer armed after the query succeeds', async () => {
    executeMock.mockResolvedValue({ rowCount: 1 });
    const GET = await load();
    const res = await GET(req() as never);
    expect(res.status).toBe(200);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('leaves no timer armed after the query fails fast', async () => {
    executeMock.mockRejectedValue(new Error('connection refused'));
    const GET = await load();
    const res = await GET(req() as never);
    expect(res.status).toBe(503);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('still answers 503 when the query hangs past the 3s ceiling', async () => {
    executeMock.mockReturnValue(new Promise(() => undefined));
    const GET = await load();
    const pending = GET(req() as never);
    await vi.advanceTimersByTimeAsync(3_001);
    const res = await pending;
    expect(res.status).toBe(503);
    expect((await res.json()).db).toBe('error');
  });
});
