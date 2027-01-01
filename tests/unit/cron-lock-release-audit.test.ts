/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Database audit M3 — cron dedup locks were never released and their TTL was
 * at least the job interval, so about half of the 5-minute runs answered 423
 * and sla-check (every 10 min, TTL 30 min) really ran every 30 minutes.
 * instrumentCronRun now settles the locks a run took: owner-checked, deleted
 * once half the interval has passed since the start, shortened otherwise.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextResponse } from 'next/server';

const h = vi.hoisted(() => ({
  acquireLock: vi.fn(),
  releaseLock: vi.fn(),
  refreshLock: vi.fn(),
}));

vi.mock('@/lib/cache', () => ({
  acquireLock: h.acquireLock,
  releaseLock: h.releaseLock,
  refreshLock: h.refreshLock,
}));
vi.mock('@/drizzle/db', () => ({ db: { insert: () => ({ values: () => Promise.resolve() }) } }));
vi.mock('@/drizzle/schema', () => ({ cronRuns: {} }));

import { instrumentCronRun, refuseIfCronLockHeld, cronLockSpacingMs } from '@/lib/cron/cron-lock';

const MIN = 60_000;

function route(job: string, ttlSeconds: number, bodyMs = 0, fail = false) {
  return instrumentCronRun(job, async () => {
    const refusal = await refuseIfCronLockHeld(`cron:${job}`, ttlSeconds);
    if (refusal) return refusal;
    if (bodyMs) vi.advanceTimersByTime(bodyMs);
    if (fail) throw new Error('body failed');
    return NextResponse.json({ ok: true });
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-30T10:00:00Z'));
  h.acquireLock.mockReset().mockResolvedValue({ acquired: true, value: 'owner-1' });
  h.releaseLock.mockReset().mockResolvedValue(undefined);
  h.refreshLock.mockReset().mockResolvedValue(undefined);
});
afterEach(() => {
  vi.useRealTimers();
});

describe('cronLockSpacingMs', () => {
  it('is half the interval, capped by the TTL', () => {
    expect(cronLockSpacingMs('run-scheduled-workflows', 300)).toBe(2.5 * MIN);
    expect(cronLockSpacingMs('sla-check', 1800)).toBe(5 * MIN);
    // Daily jobs keep their full TTL as the double-fire guard.
    expect(cronLockSpacingMs('notification-digest', 3600)).toBe(60 * MIN);
    // Unknown job: old behaviour, the TTL.
    expect(cronLockSpacingMs('not-a-job', 120)).toBe(2 * MIN);
  });
});

describe('instrumentCronRun settles the lock', () => {
  it('deletes the lock (owner-checked) when the run outlasted the spacing window', async () => {
    await route('sla-check', 1800, 6 * MIN)(new Request('http://x'));
    expect(h.releaseLock).toHaveBeenCalledWith('cron:sla-check', 'owner-1');
    expect(h.refreshLock).not.toHaveBeenCalled();
  });

  it('shortens the lock to the end of the window for a quick run, so the next tick is free', async () => {
    await route('run-scheduled-workflows', 300, 30_000)(new Request('http://x'));
    expect(h.releaseLock).not.toHaveBeenCalled();
    // 150 s window - 30 s run = 120 s left, well before the next 5-minute tick.
    expect(h.refreshLock).toHaveBeenCalledWith('cron:run-scheduled-workflows', 'owner-1', 120);
  });

  it('releases even when the body throws', async () => {
    await expect(route('sla-check', 1800, 6 * MIN, true)(new Request('http://x'))).rejects.toThrow('body failed');
    expect(h.releaseLock).toHaveBeenCalledWith('cron:sla-check', 'owner-1');
  });

  it('does not touch a lock it did not acquire', async () => {
    h.acquireLock.mockResolvedValue({ acquired: false, value: 'owner-2', reason: 'held' });
    const res = await route('sla-check', 1800, 6 * MIN)(new Request('http://x'));
    expect(res!.status).toBe(423);
    expect(h.releaseLock).not.toHaveBeenCalled();
    expect(h.refreshLock).not.toHaveBeenCalled();
  });

  it('leaves a daily job locked for its TTL (double-fire guard kept)', async () => {
    await route('notification-digest', 3600, 2 * MIN)(new Request('http://x'));
    expect(h.releaseLock).not.toHaveBeenCalled();
    expect(h.refreshLock).toHaveBeenCalledWith('cron:notification-digest', 'owner-1', 58 * 60);
  });

  it('a 5-minute job is no longer refused on the next tick', async () => {
    // Simulate Redis: the key exists until released or expired.
    let held: { value: string; expiresAt: number } | null = null;
    let n = 0;
    h.acquireLock.mockImplementation(async (_key: string, ttl: number) => {
      if (held && held.expiresAt > Date.now()) return { acquired: false, value: '', reason: 'held' };
      held = { value: `v${++n}`, expiresAt: Date.now() + ttl * 1000 };
      return { acquired: true, value: held.value };
    });
    h.releaseLock.mockImplementation(async (_k: string, v: string) => {
      if (held?.value === v) held = null;
    });
    h.refreshLock.mockImplementation(async (_k: string, v: string, ttl: number) => {
      if (held?.value === v) held.expiresAt = Date.now() + ttl * 1000;
    });

    const statuses: number[] = [];
    for (let tick = 0; tick < 6; tick++) {
      vi.setSystemTime(new Date(Date.parse('2026-12-30T10:00:00Z') + tick * 5 * MIN + (tick % 2 === 0 ? 2_000 : 0)));
      const res = await route('run-scheduled-workflows', 300, 3 * MIN)(new Request('http://x'));
      statuses.push(res!.status);
    }
    expect(statuses).toEqual([200, 200, 200, 200, 200, 200]);
  });
});
