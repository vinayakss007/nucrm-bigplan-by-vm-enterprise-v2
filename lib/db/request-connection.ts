/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Per-request connection pinning for RLS tenant isolation (#1615).
 *
 * PROBLEM (default, non-PgBouncer deploy):
 * The global `db` (drizzle/db.ts) is a Proxy over drizzle(getPool()). Every
 * top-level db.execute/db.select checks out a FRESH pooled connection and
 * releases it immediately — there is NO connection affinity across a request.
 * setTenantContext(no tx) sets app.current_tenant as a SESSION GUC
 * (is_local=false) on whatever connection that one statement grabbed, which is
 * then released (and reset by pool.on('release')). The request's later data
 * queries run on DIFFERENT connections whose GUC is empty, so the fail-closed
 * RLS policy denies every row. RLS is effectively non-functional as
 * defense-in-depth.
 *
 * FIX:
 * Pin exactly ONE PoolClient per request in an AsyncLocalStorage scope. The
 * tenant GUC is set on THAT client, and the global `db` proxy routes all
 * queries to it for the request's lifetime (see drizzle/db.ts), so the SESSION GUC persists across
 * every query (withConnectionReleased hands the client back during a wait and restores those GUCs
 * on the next checkout). On scope exit the GUCs are reset and the client released. This pins one connection per
 * request (no pool-wide serialization) and requires NO changes to the route handlers that use `db` directly.
 *
 * PgBouncer path (PGBOUNCER_ENABLED==='true'): pinning APPLIES here too.
 * Pre-prod runs PgBouncer in SESSION pooling (see
 * deploy/docker-compose.preprod.yml: POOL_MODE=session, ADR-0003). Session
 * pooling binds a server connection to the pool-client connection, but the
 * app-level pool still checks out a DIFFERENT pool-client per query — so a
 * SESSION-scoped tenant GUC set on one checkout is invisible to the next
 * checkout, and the fail-closed RLS policy denies every row (reads return
 * empty, writes fail with "new row violates row-level security policy").
 * Holding ONE pool-client for the whole request is exactly what session
 * pooling is designed for, and it makes the tenant GUC visible to every
 * query in the request. (An earlier revision of this comment claimed pinning
 * was unnecessary under PgBouncer because of "transaction-mode semantics" —
 * wrong for session pooling, which is what this deployment actually uses.)
 *
 * SCOPE BOUNDARY (honest residual — #1615):
 * AsyncLocalStorage scopes are strictly lexical: the pin is active only for the
 * duration of the callback passed to withPinnedConnection(). It is applied
 * inside requireAuth() (lib/auth/middleware.ts) and requireTenantCtx()
 * (lib/tenant/context.ts), so it covers the auth + setTenantContext +
 * auth/membership lookups. Those helpers RETURN before the route handler (or
 * Server Component page) runs its own data queries in the same function scope,
 * and Next.js App Router exposes no global per-request wrapper user code can
 * hook. So handler-level `db` queries that run AFTER requireAuth()/
 * requireTenantCtx() return are OUTSIDE the pinned scope and fall back to the
 * pool-bound db. Application-level tenant_id filters remain the primary scoping
 * mechanism for those; the fail-closed RLS policy is preserved as
 * defense-in-depth and is now functional on the pinned scope (it was inert on
 * the non-PgBouncer path before this fix). A route/page can opt into
 * full-request pinning by wrapping its body in withPinnedConnection(...).
 * Extending pinning to every handler query would require editing every route
 * (out of scope for this bug fix) or a framework hook Next.js does not provide.
 */

import { AsyncLocalStorage } from 'async_hooks';
import { Client, type PoolClient } from 'pg';
import { getPool } from './pool';
import { trackClient, releaseClient } from './leak-detector'; import { releaseClean } from './release-clean';
import { getTenantCarrier } from './tenant-carrier';
import { PinnedSlot } from './pinned-slot';

interface PinnedConnectionStore {
  client: PoolClient;
  slot?: PinnedSlot; // withPinnedConnection scopes only; a parallel-read worker has none
}

const pinnedConnectionStorage = new AsyncLocalStorage<PinnedConnectionStore>();

/**
 * Returns the PoolClient pinned to the current async request scope, or
 * undefined when no connection is pinned (e.g. background jobs or code that
 * runs outside withPinnedConnection). Callers that get undefined should fall
 * back to the pool-bound db (drizzle/db.ts does this automatically).
 */
export function getPinnedClient(): PoolClient | undefined {
  return pinnedConnectionStorage.getStore()?.client;
}

/**
 * Run `fn` outside any inherited pinned-connection scope.
 *
 * Long-lived callbacks created inside a request (an SSE stream's setInterval is
 * the case this exists for) keep the AsyncLocalStorage store of the scope that
 * created them. The request releases its client when the handler returns, so a
 * later tick that ran through the inherited store would query a connection the
 * request no longer owns. Use this for work that outlives the request, then
 * open a fresh tenant scope (withTenantDb) for any RLS-bound reads.
 */
export function withoutPinnedConnection<T>(fn: () => T): T {
  return pinnedConnectionStorage.exit(fn);
}

/**
 * SQL that resets the tenant GUCs to empty (fail-closed) on a client. Kept in
 * sync with the pool.on('release') reset in lib/db/pool.ts.
 */
// app.is_super_admin, app.auth_lookup, app.tracking_lookup and the three
// app.portal_lookup_* GUCs are reset here too: all are transaction-local by
// intent (SET LOCAL via with*Context) but the helpers accept a bare client, and
// a privilege GUC that survives a checkout is handed to an unrelated request under
// PgBouncer — #2446: the portal ones name a bearer credential, not a workspace.
// #3218 adds two more of that kind: app.token_credential names the bearer value
// the pre-auth redemption policies match (it carries credential material, so it is
// cleared to '' — no hash equals the empty string) and app.token_retire_user names
// the user whose outstanding tokens a retire write may tombstone.
// #3225 adds app.oauth_client_id, which names the OAuth client whose row
// oauth_clients_client_lookup admits — the client id is public but the row it selects
// carries the client_secret, so a value left on the connection picks a victim's
// client for whatever request inherits the checkout. #3237 adds app.unsubscribe_contact, naming the one
// contact 0138's claim arm admits a write to; left set, the next checkout could opt out a stranger. #3246 adds app.plugin_webhook_id the same way — it names the plugin row 0139 admits a pre-auth read of — and steps 4c/4d add app.quote_webhook_id (the quote 0141 admits a pre-auth read of) and app.whatsapp_phone_number_id (the integration 0142 admits). Step 3 adds the two SSO lookups. #3303 adds app.scim_tenant, the workspace 0143's two narrow `users` arms admit a SCIM bearer to read and update; left set, the next anonymous checkout could read a directory.
// #2446's rule is that every privilege GUC is on both lists, which is what this line is for.
const RESET_TENANT_GUCS_SQL =
  "SELECT set_config('app.current_tenant', '', false), set_config('app.current_user', '', false), set_config('app.is_super_admin', 'false', false), set_config('app.auth_lookup', '', false), set_config('app.tracking_lookup', '', false), set_config('app.portal_lookup_token', '', false), set_config('app.portal_lookup_tenant', '', false), set_config('app.portal_lookup_email', '', false), set_config('app.form_lookup_id', '', false), set_config('app.token_issue', '', false), set_config('app.token_credential', '', false), set_config('app.token_retire_user', '', false), set_config('app.oauth_client_id', '', false), set_config('app.unsubscribe_contact', '', false), set_config('app.plugin_webhook_id', '', false), set_config('app.quote_webhook_id', '', false), set_config('app.whatsapp_phone_number_id', '', false), set_config('app.scim_tenant', '', false), set_config('app.sso_lookup_domain', '', false), set_config('app.sso_provider_id', '', false), set_config('app.booking_lookup_slug', '', false)";

/**
 * Per-pinned-client query serialization (#pinned-client-query-serialization).
 *
 * WHY
 * ---
 * withApiRoute() pins ONE PoolClient for the whole request and the `db` proxy
 * (drizzle/db.ts) routes EVERY db.* call to it. node-postgres allows only ONE
 * in-flight query per client. Handlers routinely launch fire-and-forget work
 * (e.g. `fireWebhooks(...).catch(...)`, `evaluateAutomations(...).catch(...)`)
 * that is NOT awaited before the handler returns. Those detached promises still
 * run inside the pinned async scope, so their db queries land on the SAME
 * pinned client — concurrently with each other and with the teardown reset —
 * violating the one-query-per-client rule. That surfaces as:
 *   "Calling client.query() when the client is already executing a query is
 *    deprecated and will be removed in pg@9.0"
 * and, worse, can collide with the client.release() at scope exit.
 *
 * FIX (primitive-level, zero route edits)
 * ---------------------------------------
 * Wrap the pinned client so every `.query()` is chained onto a per-client tail
 * promise. Overlapping callers are transparently serialized (queued) instead of
 * racing the single connection. Teardown waits for the queue to drain before
 * resetting GUCs and releasing the client, so no detached query can outlive the
 * connection. This covers ALL routes that use withApiRoute without touching any
 * handler, on every deploy path including behind PgBouncer (session pooling).
 *
 * Ordering note: chaining preserves submission order for queries issued from
 * the same synchronous tick (the normal request flow). It intentionally does
 * NOT change transaction semantics — db.transaction() already issues its
 * BEGIN/…/COMMIT sequentially on the one client; serialization only prevents an
 * unrelated fire-and-forget query from interleaving mid-transaction.
 */
const clientQueryTail = new WeakMap<PoolClient, Promise<unknown>>();

/**
 * Return a Proxy over `client` whose `.query(...)` calls are serialized through
 * a per-client promise chain. All other properties/methods pass through to the
 * real client unchanged. Idempotent-safe: the tail is keyed on the underlying
 * client, so wrapping the same client twice shares one queue.
 */
function serializeClientQueries(client: PoolClient): PoolClient {
  return new Proxy(client, {
    get(target, prop, receiver) {
      if (prop === 'query') {
        type QueryArgs = Parameters<PoolClient['query']>;
        return (...args: QueryArgs) => {
          const prior = clientQueryTail.get(target) ?? Promise.resolve();
          // Chain on the SETTLED prior query (success OR failure) so one
          // rejected query never poisons the queue for later ones.
          const run = prior
            .catch(() => undefined)
            .then(() => (target.query as (...a: QueryArgs) => Promise<unknown>)(...args));
          // The tail tracks completion (settled) so the next query waits for
          // this one; swallow here to avoid an unhandled rejection on the tail
          // itself — the real result/rejection is returned to the caller via
          // `run`.
          clientQueryTail.set(target, run.catch(() => undefined));
          return run;
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }) as PoolClient;
}

/**
 * Await the pinned client's outstanding serialized queries (queue drain), so
 * teardown never resets GUCs or releases the client while a detached
 * fire-and-forget query is still in flight on it.
 */
async function drainClientQueries(client: PoolClient): Promise<void> {
  // Loop because a draining query may itself enqueue another (rare, but the
  // tail can advance while we await). Bounded by a small iteration cap so a
  // pathological self-perpetuating chain can't hang teardown forever.
  for (let i = 0; i < 100; i++) {
    const tail = clientQueryTail.get(client);
    if (!tail) return;
    await tail.catch(() => undefined);
    // If no new work was enqueued while awaiting, we're drained.
    if (clientQueryTail.get(client) === tail) {
      clientQueryTail.delete(client);
      return;
    }
  }
}

/**
 * Run `fn` with a single PoolClient pinned to the async request scope.
 *
 * - Acquires ONE client from getPool(), wraps it so its queries are serialized
 *   (see serializeClientQueries), and enters an AsyncLocalStorage scope so
 *   getPinnedClient() (and therefore the `db` proxy) route queries to it.
 * - When `options.lazy` is true (#3538), pool checkout is deferred until the first
 *   query actually executes. Handlers that return early (e.g. 401 Unauthorized
 *   from requireAuth or 400 validation error) never check out a connection.
 * - In a finally block, DRAINS any outstanding serialized queries, resets the
 *   tenant GUCs on the client (defense-in-depth, in addition to the pool's own
 *   release handler) and releases the client back to the pool.
 * - If acquiring the client fails, the error is propagated and no scope is
 *   entered (the request falls back to the pool-bound db, which is fail-closed
 *   under RLS).
 *
 * Applies on every deploy path, INCLUDING behind PgBouncer: pre-prod uses
 * session pooling, where per-query checkouts land on different server
 * connections and lose SESSION-scoped GUCs. Pinning one pool-client per
 * request is what session pooling expects and is the only way the tenant
 * context survives the whole request.
 */
export interface PinnedConnectionOptions {
  /**
   * When true (#3538), defer pool checkout until client.query() is invoked.
   * Prevents connection exhaustion on unauthenticated / early-rejection requests.
   */
  lazy?: boolean;
  /**
   * When true (#4055), acquire a FRESH client even inside an existing pinned
   * scope (the ALS store is shadowed for this scope only, then restored).
   * For detached dispatch work that must not serialize on — or drain at —
   * the request's pinned connection. Default false keeps the one-connection
   * -per-request reuse above.
   */
  force?: boolean;
}

export async function withPinnedConnection<T>(
  fn: () => Promise<T>,
  options?: PinnedConnectionOptions
): Promise<T> {
  // If a client is already pinned for this scope (e.g. nested wrapping), reuse
  // it rather than acquiring a second connection — keeps the "one connection
  // per request" guarantee.
  const existing = getPinnedClient();
  if (existing && !options?.force) {
    return fn();
  }

  // The slot owns the checkout (pinned-slot.ts). Every query is serialized on
  // its client, and withConnectionReleased can hand that client back mid-scope.
  const slot = new PinnedSlot({
    serialize: serializeClientQueries,
    drain: drainClientQueries,
    resetSql: RESET_TENANT_GUCS_SQL,
  });
  // Eager by default: a failed checkout propagates before any scope is entered.
  // #674: the slot registers each checkout with the leak detector.
  if (!options?.lazy) await slot.acquire();

  const target = Object.create(Client.prototype) as PoolClient;
  const client = new Proxy(target, {
    get(target, prop, receiver) {
      if (prop === 'query') {
        return (...args: Parameters<PoolClient['query']>) => slot.query(...args);
      }
      // The scope releases the client; a caller must not release it under us.
      if (prop === 'release') return () => undefined;
      const raw = slot.current;
      if (raw) {
        const val = Reflect.get(raw, prop, raw);
        return typeof val === 'function' ? val.bind(raw) : val;
      }
      return Reflect.get(target, prop, receiver);
    },
  });

  try {
    return await pinnedConnectionStorage.run({ client, slot }, fn);
  } finally {
    // Drain still-in-flight serialized queries (fire-and-forget webhook or
    // automation work launched by the handler), reset the tenant GUCs as
    // defense-in-depth on top of the pool's release handler, then release.
    await slot.close();
  }
}

/**
 * Run `fn` with the current pinned client handed back to the pool (finding 5).
 *
 * For waits that need no database: a workflow's inline-wait sleep, an AI
 * provider call, an outbound send. The scope's `app.*` GUCs are saved and put
 * back on the next checkout, so RLS sees the same tenant afterwards. Queries
 * that `fn` itself runs take a client and give it back once idle. Inside an
 * open transaction nothing is released and `fn` runs as before. Outside a
 * pinned scope this is just `fn()`: the pool-bound db holds nothing between
 * queries.
 */
export async function withConnectionReleased<T>(fn: () => Promise<T>): Promise<T> {
  const slot = pinnedConnectionStorage.getStore()?.slot;
  if (!slot) return fn();
  return slot.whileReleased(fn);
}

/**
 * Parallel-read escape hatch (#4055).
 *
 * The pin above serializes every query on one client (serializeClientQueries),
 * so `Promise.all([db.select… ×10])` runs one round trip at a time. That is
 * load-bearing for writes — the tenant GUC lives on that one connection — so
 * the pin stays. For READ-ONLY fan-outs this runs thunks across a few
 * short-lived clients instead, each carrying the same tenant identity
 * snapshot from the pinned client (carrier first, then the session GUCs), so
 * RLS admits exactly what the pinned client admits. Tasks MUST be read-only
 * (no writes); a task's nested withPinnedConnection reuses its worker
 * client, so even a read transaction via withTenantDb stays correct there,
 * as it was on the pinned client. Outside a pinned scope the pool-bound db
 * already runs
 * queries in parallel, so this degrades to a plain Promise.all with no
 * extra checkouts. Thunks (not promises) so each query starts inside its
 * worker's scope, where the db proxy resolves to the worker client.
 */
export interface ParallelReadsOptions {
  /** Worker clients to run concurrently. Default 4, capped at task count. */
  concurrency?: number;
}

const SNAPSHOT_GUCS_SQL =
  "SELECT current_setting('app.current_tenant', true) AS current_tenant, " +
  "current_setting('app.current_user', true) AS current_user, " +
  "current_setting('app.is_super_admin', true) AS is_super_admin";

/**
 * How many more connections the pool could hand out right now without making
 * anyone wait, or undefined when the pool does not expose its counters.
 *
 * Why this exists (#5177): the request already HOLDS its pinned client while it
 * waits for these workers. Under load every in-flight request does the same, so
 * a pool of N is fully held by requests that are each waiting for a second (or
 * fifth) connection that only another waiting request could release. Nothing
 * makes progress until connectionTimeoutMillis fires and the request 500s.
 * Fanning out is only worth it when connections are actually spare.
 */
function spareConnections(pool: ReturnType<typeof getPool>): number | undefined {
  const p = pool as unknown as {
    options?: { max?: number };
    totalCount?: number;
    idleCount?: number;
    waitingCount?: number;
  };
  const max = p.options?.max;
  if (typeof max !== 'number' || typeof p.totalCount !== 'number') return undefined;
  const idle = p.idleCount ?? 0;
  const waiting = p.waitingCount ?? 0;
  // Idle clients plus room to open new ones, minus callers already queued, and
  // one kept back so a fan-out never takes the last connection in the pool.
  return Math.max(0, idle + (max - p.totalCount) - waiting - 1);
}

export async function runParallelReads<T extends readonly unknown[]>(
  tasks: { [K in keyof T]: () => Promise<T[K]> },
  options?: ParallelReadsOptions,
): Promise<T> {
  const fns = tasks as unknown as ReadonlyArray<() => Promise<unknown>>;
  if (fns.length === 0) return [] as unknown as T;
  const pinned = getPinnedClient();
  if (!pinned) return Promise.all(fns.map((t) => t())) as unknown as Promise<T>;

  const carrier = getTenantCarrier();
  let tenantId = carrier?.tenantId ?? '';
  let userId = carrier?.userId ?? '';
  let isSuperAdmin = 'false';
  try {
    const res = await pinned.query(SNAPSHOT_GUCS_SQL);
    const row = (res.rows as Array<Record<string, string>> | undefined)?.[0];
    if (row) {
      tenantId ||= row['current_tenant'] ?? '';
      userId ||= row['current_user'] ?? '';
      isSuperAdmin = row['is_super_admin'] || 'false';
    }
  } catch {
    // Carrier-only snapshot (or empty fail-closed GUCs) still steps below.
  }

  let workers = Math.max(1, Math.min(options?.concurrency ?? 4, fns.length));
  const spare = spareConnections(getPool());
  if (spare !== undefined) workers = Math.min(workers, spare);
  const done: boolean[] = new Array(fns.length).fill(false);
  const results: unknown[] = new Array(fns.length);
  let next = 0;
  let failed = false;

  const worker = async (): Promise<void> => {
    let raw: PoolClient;
    try {
      raw = await getPool().connect();
    } catch {
      // No connection to spare after all: leave the work for the fallback below
      // instead of failing a read the pinned client can run itself.
      return;
    }
    const leakId = trackClient(new Error('parallel-read client acquired (#4055)'));
    try {
      await raw.query(
        "SELECT set_config('app.current_tenant', $1, false), set_config('app.current_user', $2, false), set_config('app.is_super_admin', $3, false)",
        [tenantId, userId, isSuperAdmin],
      );
      const client = serializeClientQueries(raw);
      await pinnedConnectionStorage.run({ client }, async () => {
        while (!failed) {
          const i = next++;
          if (i >= fns.length) return;
          try {
            results[i] = await fns[i]!();
            done[i] = true;
          } catch (err) {
            failed = true;
            throw err;
          }
        }
      });
    } finally {
      try { await drainClientQueries(raw); } catch { /* best-effort drain */ }
      await releaseClean(raw, RESET_TENANT_GUCS_SQL); // rolls back or destroys a dirty client
      releaseClient(leakId);
    }
  };

  await Promise.all(Array.from({ length: workers }, () => worker()));

  // Whatever no worker ran (no spare connections, or a worker could not check one
  // out) runs one at a time on the connection this request already holds.
  for (let i = 0; i < fns.length && !failed; i++) {
    if (!done[i]) {
      results[i] = await fns[i]!();
      done[i] = true;
    }
  }
  return results as unknown as T;
}
