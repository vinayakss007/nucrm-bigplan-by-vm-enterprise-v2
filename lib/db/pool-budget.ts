/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Connection budget for the main pg pool (#5214, #5215, #5216).
 *
 * Every Node process that imports the app opens its own pool. Before this
 * change each one sized itself at DATABASE_POOL_SIZE (20), so the PM2 path
 * (web `instances: 'max'` + 2 workers + realtime) could ask Postgres for
 * 20 × (CPUs + 3) connections against `max_connections = 60`
 * (`deploy/postgres/postgresql.conf`, 3 of them reserved for superusers).
 * Postgres then refuses with 53300, and new physical connections queue behind
 * the fork/TLS handshake until they miss the 5 s connect deadline.
 *
 * Sizing rule, per process:
 *   1. DATABASE_POOL_MAX set      → use it as is (explicit override, 1-100).
 *   2. otherwise                  → min(DATABASE_POOL_SIZE ?? 20,
 *                                       floor(DATABASE_POOL_BUDGET / DATABASE_POOL_PROCESSES))
 *
 * DATABASE_POOL_BUDGET is the total number of app connections ALL processes
 * that share one database may hold together (default 40: 57 usable minus
 * headroom for migrations, pg_dump/pg_restore, psql, the health probe and the
 * cron/realtime sidecars). DATABASE_POOL_PROCESSES is how many processes split
 * it; `ecosystem.config.cjs` sets it from the resolved PM2 instance counts.
 * A single process (Docker, `next start`, tests) keeps the old 20.
 *
 * DATABASE_POOL_SIZE stays a per-process ceiling rather than an override on
 * purpose: `scripts/deploy-vm.sh` and `.env.example` write
 * `DATABASE_POOL_SIZE=20` into every `.env.local`, so treating it as an
 * override would silently switch the budget off on exactly the hosts it is for.
 */

export const DEFAULT_POOL_SIZE = 20;
export const DEFAULT_POOL_BUDGET = 40;
/**
 * Idle reap delay for direct (non-PgBouncer) pools. The old 60 s was shorter
 * than the 5-minute cron period, so every 5-minute tick found a cold pool and
 * opened dozens of TCP+TLS+SCRAM handshakes at once. 10 minutes keeps the
 * connections a tick used alive until the next tick.
 */
export const DEFAULT_IDLE_TIMEOUT_MS = 600_000;
/** PgBouncer owns the server connections, so the client side can reap fast. */
export const PGBOUNCER_IDLE_TIMEOUT_MS = 10_000;

const MAX_POOL_SIZE = 100;
const MAX_POOL_BUDGET = 10_000;

type Env = Record<string, string | undefined>;

/** Same semantics as pool.ts's parseIntEnv: unset or non-numeric → fallback (#1308). */
function intEnv(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const parsed = parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function isSet(value: string | undefined): boolean {
  return value !== undefined && Number.isFinite(parseInt(value, 10));
}

export interface PoolSizing {
  /** The `max` handed to pg's Pool. */
  size: number;
  /** Which rule produced `size`. */
  source: 'override' | 'budget' | 'ceiling';
  budget: number;
  processes: number;
}

export function resolvePoolSizing(env: Env = process.env): PoolSizing {
  const budget = intEnv(env['DATABASE_POOL_BUDGET'], DEFAULT_POOL_BUDGET);
  if (budget < 1 || budget > MAX_POOL_BUDGET) {
    throw new Error(`DATABASE_POOL_BUDGET must be between 1 and ${MAX_POOL_BUDGET}`);
  }
  const processes = intEnv(env['DATABASE_POOL_PROCESSES'], 1);
  if (processes < 1) {
    throw new Error('DATABASE_POOL_PROCESSES must be at least 1');
  }

  if (isSet(env['DATABASE_POOL_MAX'])) {
    const override = intEnv(env['DATABASE_POOL_MAX'], DEFAULT_POOL_SIZE);
    if (override < 1 || override > MAX_POOL_SIZE) {
      throw new Error(`DATABASE_POOL_MAX must be between 1 and ${MAX_POOL_SIZE}`);
    }
    return { size: override, source: 'override', budget, processes };
  }

  const ceiling = intEnv(env['DATABASE_POOL_SIZE'], DEFAULT_POOL_SIZE);
  if (ceiling < 1 || ceiling > MAX_POOL_SIZE) {
    throw new Error(`DATABASE_POOL_SIZE must be between 1 and ${MAX_POOL_SIZE}`);
  }
  const share = Math.max(1, Math.floor(budget / processes));
  return share < ceiling
    ? { size: share, source: 'budget', budget, processes }
    : { size: ceiling, source: 'ceiling', budget, processes };
}

export function resolveIdleTimeoutMs(pgBouncer: boolean, env: Env = process.env): number {
  if (pgBouncer) return PGBOUNCER_IDLE_TIMEOUT_MS;
  const value = intEnv(env['DATABASE_POOL_IDLE_TIMEOUT_MS'], DEFAULT_IDLE_TIMEOUT_MS);
  return value >= 0 ? value : DEFAULT_IDLE_TIMEOUT_MS;
}
