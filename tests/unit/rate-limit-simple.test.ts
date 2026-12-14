/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4506: checkPublicRateLimit is no longer a process-local in-memory limiter.
 * It delegates to the Redis-backed checkRateLimit (lib/rate-limit.ts) so
 * anonymous-write endpoints share one budget across instances and restarts.
 * These tests pin the delegation contract: options mapping
 * (prefix → action, windowMs → windowMinutes), result passthrough, and the
 * async signature callers now await.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextResponse } from 'next/server';

const mockCheckRateLimit = vi.fn();

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: (...args: unknown[]) => mockCheckRateLimit(...args),
}));

import { checkPublicRateLimit } from '@/lib/rate-limit-simple';

function mockRequest() {
  return { headers: new Headers() } as never;
}

beforeEach(() => {
  mockCheckRateLimit.mockReset();
  mockCheckRateLimit.mockResolvedValue(null);
});

describe('checkPublicRateLimit (#4506 delegation)', () => {
  it('returns null when the shared limiter allows the request', async () => {
    await expect(checkPublicRateLimit(mockRequest(), { max: 5, windowMs: 60_000 })).resolves.toBeNull();
  });

  it('passes max through and converts windowMs to windowMinutes', async () => {
    await checkPublicRateLimit(mockRequest(), { max: 120, windowMs: 60_000, prefix: 'track-event' });
    expect(mockCheckRateLimit).toHaveBeenCalledWith(expect.anything(), {
      action: 'track-event',
      max: 120,
      windowMinutes: 1,
    });
  });

  it('defaults to max 100 / 1-minute window / public bucket', async () => {
    await checkPublicRateLimit(mockRequest());
    expect(mockCheckRateLimit).toHaveBeenCalledWith(expect.anything(), {
      action: 'public',
      max: 100,
      windowMinutes: 1,
    });
  });

  it('converts sub-minute and multi-minute windows proportionally', async () => {
    await checkPublicRateLimit(mockRequest(), { windowMs: 30_000, prefix: 'x' });
    expect(mockCheckRateLimit).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ windowMinutes: 0.5 }));
    await checkPublicRateLimit(mockRequest(), { windowMs: 300_000, prefix: 'x' });
    expect(mockCheckRateLimit).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ windowMinutes: 5 }));
  });

  it('passes a 429 response through untouched', async () => {
    const limited = NextResponse.json({ error: 'Rate limit exceeded. Try again later.' }, { status: 429 });
    mockCheckRateLimit.mockResolvedValue(limited);
    const result = await checkPublicRateLimit(mockRequest(), { max: 1 });
    expect(result).toBe(limited);
    expect(result!.status).toBe(429);
  });
});
