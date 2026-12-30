/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Database audit H5 — scheduled workflows check "no execution row since the
 * occurrence" and then execute. Two overlapping sweeps (Redis TTL lapsed under
 * a long sweep, or LOCK_FAIL_OPEN) both saw "not run" and both executed. The
 * route now runs the sweep under an atomic Postgres advisory claim.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const h = vi.hoisted(() => ({
  heldBy: null as object | null,
  unlockFails: false,
  release: vi.fn(),
  runDue: vi.fn(),
}));

function makeClient() {
  const self = {
    query: vi.fn(async (sql: string) => {
      if (sql.includes('pg_try_advisory_lock')) {
        if (h.heldBy && h.heldBy !== self) return { rows: [{ acquired: false }] };
        h.heldBy = self;
        return { rows: [{ acquired: true }] };
      }
      if (sql.includes('pg_advisory_unlock')) {
        if (h.unlockFails) throw new Error('connection lost');
        if (h.heldBy === self) h.heldBy = null;
        return { rows: [{ pg_advisory_unlock: true }] };
      }
      return { rows: [] };
    }),
    release: (err?: Error) => h.release(err),
  };
  return self;
}

vi.mock('@/lib/db/pool', () => ({ getPool: () => ({ connect: async () => makeClient() }) }));
vi.mock('@/lib/auth/cron', () => ({ verifyCronSecret: async () => true }));
vi.mock('@/lib/cache', () => ({
  acquireLock: async () => ({ acquired: true, value: '' }), // LOCK_FAIL_OPEN-style: Redis lets both in
  releaseLock: async () => undefined,
  refreshLock: async () => undefined,
}));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn() }));
vi.mock('@/drizzle/db', () => ({ db: { insert: () => ({ values: () => Promise.resolve() }) } }));
vi.mock('@/drizzle/schema', () => ({ cronRuns: {} }));
vi.mock('@/lib/automation/scheduled-workflows', () => ({ runDueScheduledWorkflows: h.runDue }));

import { runSweepExclusively, sweepClaimLockId } from '@/lib/cron/sweep-claim';
import { jobNameToLockId } from '@/lib/cron/distributed-lock';

const RESULT = { tenantsVisited: 1, tenantsSkipped: 0, tenantsFailed: 0, due: 1, ran: 1, alreadyRan: 0, failed: 0 };

beforeEach(() => {
  h.heldBy = null;
  h.unlockFails = false;
  h.release.mockReset();
  h.runDue.mockReset().mockResolvedValue(RESULT);
});

describe('runSweepExclusively', () => {
  it('runs the sweep, unlocks, and returns the client to the pool', async () => {
    const out = await runSweepExclusively('job', async () => 42);
    expect(out).toEqual({ acquired: true, value: 42 });
    expect(h.heldBy).toBeNull();
    expect(h.release).toHaveBeenCalledWith(undefined);
  });

  it('refuses a second sweep while the first holds the claim', async () => {
    let inner: unknown;
    const outer = await runSweepExclusively('job', async () => {
      inner = await runSweepExclusively('job', async () => 'second');
      return 'first';
    });
    expect(outer).toEqual({ acquired: true, value: 'first' });
    expect(inner).toEqual({ acquired: false });
  });

  it('unlocks when the sweep throws', async () => {
    await expect(runSweepExclusively('job', async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect(h.heldBy).toBeNull();
  });

  it('destroys the client when the unlock fails, so no pooled session keeps the lock', async () => {
    h.unlockFails = true;
    await runSweepExclusively('job', async () => 1);
    expect(h.release.mock.calls[0][0]).toBeInstanceOf(Error);
  });

  it('uses its own advisory key namespace', () => {
    expect(sweepClaimLockId('run-scheduled-workflows')).not.toBe(jobNameToLockId('run-scheduled-workflows'));
  });
});

describe('POST /api/cron/run-scheduled-workflows', () => {
  const req = () => new NextRequest('http://x/api/cron/run-scheduled-workflows', { method: 'POST' });

  it('two overlapping sweeps execute the scheduled workflows once', async () => {
    const { POST } = await import('@/app/api/cron/run-scheduled-workflows/route');
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    h.runDue.mockImplementationOnce(async () => { await gate; return RESULT; });

    const first = POST(req(), undefined as never);
    // Let the first request take the claim before the second arrives.
    await vi.waitFor(() => expect(h.runDue).toHaveBeenCalledTimes(1));
    const second = await POST(req(), undefined as never);
    release();
    const firstRes = await first;

    expect(h.runDue).toHaveBeenCalledTimes(1);
    expect(firstRes!.status).toBe(200);
    expect(second!.status).toBe(423);
    expect(await second!.json()).toMatchObject({ ok: false, skipped: 'lock-held' });
  });

  it('a later, non-overlapping sweep runs normally', async () => {
    const { POST } = await import('@/app/api/cron/run-scheduled-workflows/route');
    expect((await POST(req(), undefined as never))!.status).toBe(200);
    expect((await POST(req(), undefined as never))!.status).toBe(200);
    expect(h.runDue).toHaveBeenCalledTimes(2);
  });
});
