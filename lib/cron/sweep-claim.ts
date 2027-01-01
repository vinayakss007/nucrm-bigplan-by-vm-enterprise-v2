/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Atomic single-runner claim for a cron sweep (database audit H5).
 *
 * The Redis dedup lock in `cron-lock.ts` is a TTL key: a sweep that outlives
 * its TTL, a Redis flush, or `LOCK_FAIL_OPEN=true` lets a second sweep start
 * while the first is still running. Sweeps that check-then-act (for example
 * scheduled workflows: "no execution row since the occurrence → execute")
 * then both see "not done" and both act.
 *
 * This takes a session-level PostgreSQL advisory lock on a dedicated pooled
 * connection for the length of the sweep. `pg_try_advisory_lock` is atomic,
 * never waits, and is tied to the session, so it cannot expire under a
 * running sweep and is freed by Postgres if the process dies. With it, two
 * sweeps never overlap, so the per-item check inside a sweep cannot race.
 *
 * Cost: one extra connection held while the sweep runs, idle (not inside a
 * transaction). If the unlock fails, the client is destroyed instead of being
 * returned to the pool, because a pooled session that still holds the lock
 * would block the job until that connection happened to close.
 *
 * Deliberately not `withCronLock` from `distributed-lock.ts`: that wrapper
 * answers 409, leaves a session-level `statement_timeout` on the pooled
 * client, and (per the note in cron-lock.ts) is not the cron lock routes use.
 * This helper only reports whether it ran; the route answers a refusal with
 * the shared 423 from `cronLockRefusalResponse`.
 */
import type { PoolClient } from 'pg';
import { getPool } from '@/lib/db/pool';
import { jobNameToLockId } from './distributed-lock';

/** Separates sweep claims from the other single-key advisory locks in the app. */
const SWEEP_CLAIM_PREFIX = 'cron-sweep:';

export function sweepClaimLockId(name: string): number {
  return jobNameToLockId(`${SWEEP_CLAIM_PREFIX}${name}`);
}

export type SweepClaimResult<T> = { acquired: true; value: T } | { acquired: false };

export async function runSweepExclusively<T>(
  name: string,
  sweep: () => Promise<T>,
): Promise<SweepClaimResult<T>> {
  const lockId = sweepClaimLockId(name);
  const client: PoolClient = await getPool().connect();
  let destroy: Error | undefined;
  let held = false;
  try {
    const { rows } = await client.query<{ acquired: boolean }>(
      'SELECT pg_try_advisory_lock($1) AS acquired',
      [lockId],
    );
    held = rows[0]?.acquired === true;
    if (!held) return { acquired: false };
    return { acquired: true, value: await sweep() };
  } catch (err) {
    if (!held) destroy = err instanceof Error ? err : new Error(String(err));
    throw err;
  } finally {
    if (held) {
      try {
        await client.query('SELECT pg_advisory_unlock($1)', [lockId]);
      } catch (err) {
        destroy = err instanceof Error ? err : new Error(String(err));
      }
    }
    client.release(destroy);
  }
}
