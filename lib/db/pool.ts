/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { Pool } from 'pg'; import { inTransaction } from './release-clean';
import type { PoolConfig, PoolClient } from 'pg';
import { pgSslConfig } from './ssl-config';
import { resolveIdleTimeoutMs, resolvePoolSizing } from './pool-budget';
declare global { var __pgPool: Pool | undefined; var __pgPoolCreating: boolean | undefined; }

/**
 * Maximum number of clients waiting to acquire a connection from the pool.
 * If exceeded, new connection attempts are rejected immediately to prevent
 * cascading failures from unbounded queue growth.
 */
const MAX_WAITING_CLIENTS = 50;

// #1188: warn at most once per 30s instead of throwing for every caller —
// connection-level timeouts (connectionTimeoutMillis / statement_timeout)
// already guard against hangs, and idle capacity may free up.
let lastExhaustionWarnAt = 0;

// #1837: throttle the RLS-reset-on-release failure log so a persistently
// failing (e.g. tearing-down) client can't flood the logs while still making
// the failure observable rather than fully silent.
let lastRlsResetWarnAt = 0;

function warnPoolSaturation(waitingCount: number): void {
  const now = Date.now();
  if (now - lastExhaustionWarnAt >= 30_000) {
    lastExhaustionWarnAt = now;
    console.error(
      `[db-pool] WARNING: Connection pool saturated: ${waitingCount} requests waiting (max ${MAX_WAITING_CLIENTS}). ` +
      'Increase DATABASE_POOL_SIZE or reduce concurrent queries.',
    );
  }
}

function isPgBouncerEnabled(): boolean {
  return process.env['PGBOUNCER_ENABLED'] === 'true';
}

/**
 * Parse a positive integer from an env var, falling back to `fallback` when the
 * value is unset or non-numeric. Guards against parseInt() returning NaN for a
 * garbage value (e.g. DATABASE_POOL_SIZE="abc"), which would otherwise slip past
 * range checks and configure the pool with NaN (#1308).
 */
function parseIntEnv(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const parsed = parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/**
 * Extract the username from a PostgreSQL connection string, supporting both
 * standard TCP URLs and Unix-socket URLs.
 *
 * #1544 (F7): a Unix-socket connection string like
 * `postgresql://user@/db?host=/var/run/postgresql` has no host authority, so
 * the WHATWG `new URL()` parser throws `ERR_INVALID_URL` (a TypeError) and the
 * previous validation wrongly rejected it as "not a valid connection string".
 * The downstream `pg` Pool DOES support socket URLs, so we only need to parse
 * out the username here. We first try `new URL()` for standard TCP URLs, then
 * fall back to a manual parse of the `scheme://user[:pass]@` prefix for socket
 * URLs (and any other form `new URL()` cannot handle).
 *
 * Returns the decoded username, or `null` if no username can be determined.
 */
function extractUsername(cs: string): string | null {
  try {
    const parsed = new URL(cs);
    return parsed.username ? decodeURIComponent(parsed.username) : null;
  } catch {
    // Fall back to manual parse for socket URLs (no host authority) that the
    // WHATWG URL parser rejects. Match the userinfo component of the authority:
    //   scheme://USERINFO@...   where USERINFO is `user` or `user:pass`.
    const match = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/([^/@]+)@/.exec(cs);
    const userinfo = match?.[1];
    if (!userinfo) return null;
    // The username is everything before the first ':' (which separates the
    // optional password).
    const rawUser = userinfo.split(':', 1)[0];
    if (!rawUser) return null;
    try {
      return decodeURIComponent(rawUser);
    } catch {
      return rawUser;
    }
  }
}

export interface PoolStats {
  totalCount: number;
  idleCount: number;
  waitingCount: number;
  maxSize: number;
  exhausted: boolean;
}

/**
 * Returns current pool utilization statistics.
 */
export function getPoolStats(): PoolStats {
  const pool = global.__pgPool;
  if (!pool) {
    return { totalCount: 0, idleCount: 0, waitingCount: 0, maxSize: 0, exhausted: false };
  }
  const maxSize = (pool as Pool & { options?: { max?: number } }).options?.max ?? 20;
  const exhausted = pool.waitingCount > MAX_WAITING_CLIENTS;
  return {
    totalCount: pool.totalCount,
    idleCount: pool.idleCount,
    waitingCount: pool.waitingCount,
    maxSize,
    exhausted,
  };
}

/**
 * Get the singleton PostgreSQL connection pool.
 * #1188: when the waiting queue exceeds MAX_WAITING_CLIENTS, logs a
 * throttled warning and still returns the pool — connection-level
 * timeouts guard against hangs. Use getPoolStats().exhausted for
 * health-check signal.
 */
export function getPool(): Pool {
  if (global.__pgPool) {
    // Pool already exists — fast path
    const pool = global.__pgPool;
    if (pool.waitingCount > MAX_WAITING_CLIENTS) {
      warnPoolSaturation(pool.waitingCount);
    }
    return pool;
  }

  // Race-condition guard: only one caller creates the pool
  if (global.__pgPoolCreating) {
    // Another caller is currently creating the pool — spin briefly
    const start = Date.now();
    while (global.__pgPoolCreating && Date.now() - start < 30_000) {
      // busy-wait is fine here; pool creation takes <100ms
    }
    if (!global.__pgPool) {
      throw new Error('Pool creation timed out');
    }
    return global.__pgPool;
  }

  global.__pgPoolCreating = true;
  try {
    const pgBouncer = isPgBouncerEnabled();
    const cs = process.env.DATABASE_URL;
    if (!cs) throw new Error('DATABASE_URL is required');

    // Validate URL has explicit username (prevents pg library fallback to OS user "root").
    // #1544 (F7): extractUsername supports Unix-socket URLs (e.g.
    // postgresql://user@/db?host=/var/run/postgresql) which new URL() cannot parse.
    const username = extractUsername(cs);
    if (!username || username === 'root') {
      throw new Error(
        `DATABASE_URL must contain an explicit username (got "${username ?? ''}"). ` +
        'The pg library falls back to process.env.USER which may be "root" in CI.',
      );
    }

    const poolSize = resolvePoolSizing(process.env).size; // #5214: budget share, capped by DATABASE_POOL_SIZE
    // #5214/#5215/#5216: floor(DATABASE_POOL_BUDGET / DATABASE_POOL_PROCESSES), at most
    // DATABASE_POOL_SIZE (1-100, throws otherwise); DATABASE_POOL_MAX overrides both.
    // See lib/db/pool-budget.ts for why a fixed 20 per process overflowed max_connections.

    // Append pgbouncer=true to connection string when PgBouncer is active
    const stripSslMode = process.env['DATABASE_SSL_REJECT_UNAUTHORIZED'] === 'false';
    const csToUse = stripSslMode ? cs.replace(/[?&]sslmode=[^&]+/, '') : cs;
    const connectionString = pgBouncer
      ? csToUse + (csToUse.includes('?') ? '&' : '?') + 'pgbouncer=true'
      : csToUse;

    const poolConfig: PoolConfig = {
      connectionString,
      ssl: pgSslConfig(),
      max: poolSize,
      idleTimeoutMillis: resolveIdleTimeoutMs(pgBouncer, process.env), // #5215: 10 min default, outlives the 5-min cron tick
      // #2122: was 30_000. Under saturation requests queued a full 30s and
      // then died anyway (28% 5xx at ~100 concurrent DB requests in the
      // 2026-09-25 stress pass). Fail the checkout in 5s instead: withApiRoute
      // turns it into an immediate 503 + Retry-After, so clients back off
      // while the pool drains instead of piling on doomed requests.
      connectionTimeoutMillis: parseIntEnv(process.env['DATABASE_CONNECTION_TIMEOUT_MS'], 5_000),
      allowExitOnIdle: true,
      // TCP keepalive (Sentry 7786045318/7786045342): without it a peer-dropped
      // socket stays invisible in the idle pool until the NEXT borrower's first
      // query dies with "Client has encountered a connection error and is not
      // queryable" — seen killing the process-sequences cron on its tenant-GUC
      // set_config. With it the kernel probes idle connections, pg emits
      // 'error' on the dead client, and pg-pool removes it before reuse.
      keepAlive: true,
      keepAliveInitialDelayMillis: 10_000,
      statement_timeout: parseIntEnv(process.env['DATABASE_STATEMENT_TIMEOUT'], 10000),
    };

    global.__pgPool = new Pool(poolConfig);

    // RLS isolation guard (audit C-1).
    //
    // setTenantContext() sets app.current_tenant as a SESSION-scoped GUC
    // (is_local=false) so it survives across the multiple statements of one
    // request. On PgBouncer transaction-mode that GUC is cleared by
    // server_reset_query='DISCARD ALL' when the connection returns to the pool.
    // But this app talks to a plain node-postgres pool by default
    // (PGBOUNCER_ENABLED unset), so nothing clears it — a tenant-A GUC would
    // persist on the physical connection and could be observed by the next
    // request that checks that connection out before its own setTenantContext
    // runs.
    //
    // So when NOT behind PgBouncer we clear the GUCs on every release back to
    // the pool (our own lightweight DISCARD-ALL for just these settings). The
    // client is idle at this point and node-postgres serialises queries per
    // client, so the RESET completes before the connection is handed to the
    // next checkout. Combined with the fail-closed RLS policy (empty tenant GUC
    // => deny), a request can never inherit a previous request's tenant
    // context. (pg-pool's `verify` hook is NOT used: it only runs for brand-new
    // physical connections, not on reuse of idle ones — verified empirically.)
    //
    // #1615: as of the per-request connection pinning fix
    // (lib/db/request-connection.ts + drizzle/db.ts), a request now pins ONE
    // client for its whole lifetime and releases it exactly ONCE at request end
    // (not once per query). This 'release' handler still runs on that single
    // release and remains the defense-in-depth reset that prevents a stale
    // tenant GUC from leaking to the next checkout. withPinnedConnection() also
    // issues the same reset in its finally block; keeping both is intentional.
    if (!pgBouncer) {
      global.__pgPool.on('release', (err: Error | undefined, client: PoolClient) => {
        if (err) return; // destroyed, not reused
        // Non-blocking reset (#1837: a persistent failure is logged at most once a minute).
        // 2026-12-31 incident (lib/db/release-clean.ts): a client released inside a transaction
        // poisoned later checkouts with 25P02, so a ROLLBACK is queued ahead of the reset.
        if (inTransaction(client)) void client.query('ROLLBACK').catch(() => undefined);
        void client
          .query("SELECT set_config('app.current_tenant', '', false), set_config('app.current_user', '', false), set_config('app.is_super_admin', 'false', false), set_config('app.auth_lookup', '', false), set_config('app.tracking_lookup', '', false), set_config('app.portal_lookup_token', '', false), set_config('app.portal_lookup_tenant', '', false), set_config('app.portal_lookup_email', '', false), set_config('app.form_lookup_id', '', false), set_config('app.token_issue', '', false), set_config('app.token_credential', '', false), set_config('app.token_retire_user', '', false), set_config('app.oauth_client_id', '', false), set_config('app.unsubscribe_contact', '', false), set_config('app.plugin_webhook_id', '', false), set_config('app.quote_webhook_id', '', false), set_config('app.whatsapp_phone_number_id', '', false), set_config('app.scim_tenant', '', false), set_config('app.sso_lookup_domain', '', false), set_config('app.sso_provider_id', '', false), set_config('app.booking_lookup_slug', '', false)")
          .catch((err: unknown) => {
            const now = Date.now();
            if (now - lastRlsResetWarnAt >= 60_000) {
              lastRlsResetWarnAt = now;
              console.error(
                '[db-pool] WARNING: RLS GUC reset on release failed (next checkout will re-reset):',
                err instanceof Error ? err.message : String(err),
              );
            }
          });
      });
    }

    global.__pgPool.on('error', (err) => {
      const pool = global.__pgPool;
      if (pool && pool.waitingCount > pool.totalCount * 2) {
        console.error(
          `[db-pool] CRITICAL: Pool exhaustion detected! waiting=${pool.waitingCount} total=${pool.totalCount}`,
        );
      }
      console.error('[db-pool] error:', err.message);
    });

    // Warn (don't throw) if the waiting queue is deep — callers still get the pool
    const pool = global.__pgPool;
    if (pool.waitingCount > MAX_WAITING_CLIENTS) {
      warnPoolSaturation(pool.waitingCount);
    }

    return pool;
  } finally {
    global.__pgPoolCreating = false;
  }
}

export { pgSslConfig };

/**
 * Factory for creating PostgreSQL connection pools with unified defaults (#3501):
 * - Automatically injects TLS policy from `lib/db/ssl-config.ts` unless explicitly configured
 * - Sets TCP keepalive defaults (10s initial delay)
 * - Sets allowExitOnIdle: true
 * - Bounds checkout wait by default (see below)
 * - Attaches basic error logger to prevent uncaught exceptions on idle socket disconnect
 */
export function createPgPool(options: PoolConfig = {}): Pool {
  const mergedOptions: PoolConfig = {
    allowExitOnIdle: true,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
    // Bounded checkout by default: pg's own connectionTimeoutMillis default
    // is 0 — wait forever — so a factory pool pointed at an unreachable host
    // (a wrong scratch URL in backup-verify, a down replica) hangs its
    // caller instead of failing. Same env + default as the main pool (#2122).
    // statement_timeout deliberately has NO factory default: backup/restore
    // pools legitimately run long statements, so bounded-query callers set
    // it themselves (the read replica does).
    connectionTimeoutMillis: parseIntEnv(process.env['DATABASE_CONNECTION_TIMEOUT_MS'], 5_000),
    idleTimeoutMillis: 60_000,
    ...options,
    ssl: options.ssl !== undefined ? options.ssl : pgSslConfig(),
  };

  const pool = new Pool(mergedOptions);

  if (typeof pool?.on === 'function') {
    pool.on('error', (err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      console.error('[db-pool] error:', message);
    });
  }

  return pool;
}
