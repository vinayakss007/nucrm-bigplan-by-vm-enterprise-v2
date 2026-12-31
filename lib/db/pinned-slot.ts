/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * The pool client behind one pinned scope, and the ability to hand it back
 * to the pool in the middle of that scope (finder report finding 5).
 *
 * A pinned scope (withPinnedConnection) used to hold its client from the first
 * query to the end of the callback. That is right for a short request, and
 * wrong for work that waits: a workflow's inline wait slept up to 60 s, and an
 * AI call waits up to 30 s per provider, each with a pool client checked out
 * and idle. After #5269 a process gets about 6 clients, so a handful of waits
 * starved every other job or request in the process into checkout timeouts.
 *
 * `whileReleased(fn)` gives the client back before `fn` runs and takes a new
 * one on the next query. What the pinned client carried is its session state:
 * the `app.*` GUC list that RESET_TENANT_GUCS_SQL clears. So a release
 * snapshots those GUCs, resets and releases the client, and the next checkout
 * restores them before its first query. `app.include_deleted` is not on that
 * list and is not carried: after a release, tombstoned rows are hidden again
 * (fail closed). Session-level advisory locks and SET statements are taken on
 * dedicated clients (lib/cron, lib/tenant-restore-lock.ts), never on a pinned one. Inside `fn`, a query takes a client and gives it back once it is
 * idle again, so `fn` holds a client only while a query (or a transaction it
 * opened) runs.
 *
 * A client is only given back when Postgres reports it idle (transaction
 * status 'I'). A release asked for inside an open transaction keeps the
 * client: the work runs as before, holding it, and nothing breaks.
 */
import type { PoolClient } from 'pg';
import { getPool } from './pool';
import { trackClient, releaseClient } from './leak-detector';
import { releaseClean, inTransaction } from './release-clean';

export interface PinnedSlotDeps {
  /** Wrap a raw client so its queries queue one at a time. */
  serialize(client: PoolClient): PoolClient;
  /** Wait until the client's queued queries have settled. */
  drain(client: PoolClient): Promise<void>;
  /** The fail-closed reset run before every release. */
  resetSql: string;
}

interface GucSnapshot {
  names: string[];
  values: string[];
}

type QueryArgs = Parameters<PoolClient['query']>;

/** How long a closing scope waits for a detached transaction on its client to end. */
export const OPEN_TRANSACTION_WAIT_MS = 5_000;

const SNAPSHOT_SQL =
  'SELECT g.name, current_setting(g.name, true) AS value FROM unnest($1::text[]) AS g(name)';
const RESTORE_SQL =
  'SELECT set_config(g.name, g.value, false) FROM unnest($1::text[], $2::text[]) AS g(name, value)';

/** The GUC names a reset statement clears, in order. */
export function gucNamesOf(resetSql: string): string[] {
  return [...resetSql.matchAll(/set_config\('([^']+)'/g)].map((m) => m[1]!);
}

/** Values that differ from what the reset writes; only these need restoring. */
function toSnapshot(rows: Array<{ name?: unknown; value?: unknown }>): GucSnapshot {
  const snapshot: GucSnapshot = { names: [], values: [] };
  for (const row of rows) {
    if (typeof row.name !== 'string' || typeof row.value !== 'string' || row.value === '') continue;
    if (row.name === 'app.is_super_admin' && row.value === 'false') continue;
    snapshot.names.push(row.name);
    snapshot.values.push(row.value);
  }
  return snapshot;
}

export class PinnedSlot {
  private raw?: PoolClient;
  private serialized?: PoolClient;
  private leakId?: number;
  private acquiring?: Promise<PoolClient>;
  private releasing?: Promise<boolean>;
  private snapshot?: GucSnapshot;
  private releasedDepth = 0;
  private inFlight = 0;
  private closed = false;
  private readonly gucNames: string[];

  constructor(private readonly deps: PinnedSlotDeps) {
    this.gucNames = gucNamesOf(deps.resetSql);
  }

  /** The checked-out client, if one is held right now. */
  get current(): PoolClient | undefined {
    return this.raw;
  }

  /** Check out a client (once, even for concurrent callers) and restore any saved GUCs on it. */
  async acquire(): Promise<PoolClient> {
    while (this.releasing) await this.releasing;
    if (this.serialized) return this.serialized;
    if (!this.acquiring) {
      this.acquiring = this.connect().finally(() => {
        this.acquiring = undefined;
      });
    }
    return this.acquiring;
  }

  private async connect(): Promise<PoolClient> {
    const raw = await getPool().connect();
    const leakId = trackClient(new Error('pinned-connection acquired'));
    const saved = this.snapshot;
    if (saved && saved.names.length > 0) {
      try {
        await raw.query(RESTORE_SQL, [saved.names, saved.values]);
      } catch (err) {
        // A client that may carry half the context goes back destroyed, and
        // the snapshot stays for the next attempt.
        raw.release(err instanceof Error ? err : true);
        releaseClient(leakId);
        throw err;
      }
    }
    this.snapshot = undefined;
    this.raw = raw;
    this.leakId = leakId;
    this.serialized = this.deps.serialize(raw);
    return this.serialized;
  }

  /** Run one query on the slot's client, giving the client back after it when released. */
  async query(...args: QueryArgs): Promise<unknown> {
    // Detached work that outlives the scope gets a one-shot checkout with no
    // tenant context (fail closed under RLS), never a client nobody releases.
    if (this.closed) {
      // A detached transaction still open on the held client (BEGIN ran before the
      // scope closed) finishes on that client: its INSERT and its COMMIT/ROLLBACK
      // must not go to a fresh connection (2026-12-31 incident). close() waits
      // for it below.
      const held = this.serialized;
      if (held && this.raw && inTransaction(this.raw)) return this.runOnHeld(held, args);
      return this.queryAfterClose(args);
    }
    const client = await this.acquire();
    this.inFlight++;
    try {
      return await (client.query as (...a: QueryArgs) => Promise<unknown>)(...args);
    } finally {
      this.inFlight--;
      if (this.releasedDepth > 0 && this.inFlight === 0) {
        await this.release(true).catch(() => false);
      }
    }
  }

  private async runOnHeld(held: PoolClient, args: QueryArgs): Promise<unknown> {
    this.inFlight++;
    try {
      return await (held.query as (...a: QueryArgs) => Promise<unknown>)(...args);
    } finally {
      this.inFlight--;
    }
  }

  /**
   * Give the client back to the pool. With `keepContext`, only when it is idle
   * (no open transaction, no queued query), after saving its GUCs for the next
   * checkout. Resolves true when no client is held afterwards.
   */
  release(keepContext: boolean): Promise<boolean> {
    if (!this.releasing) {
      this.releasing = this.doRelease(keepContext).finally(() => {
        this.releasing = undefined;
      });
    }
    return this.releasing;
  }

  private async doRelease(keepContext: boolean): Promise<boolean> {
    if (this.acquiring) {
      try {
        await this.acquiring;
      } catch {
        return true;
      }
    }
    const raw = this.raw;
    if (!raw) return true;
    try {
      await this.deps.drain(raw);
    } catch {
      // Best effort, as at scope exit.
    }
    if (!keepContext) {
      // Scope exit with a detached transaction still open: give it a moment to
      // COMMIT or ROLLBACK on this client before the reset. The rollback below (#5595) rolls
      // back (or destroys the client) if it never does.
      const deadline = Date.now() + OPEN_TRANSACTION_WAIT_MS;
      while (inTransaction(raw) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 20));
        try { await this.deps.drain(raw); } catch { /* best effort */ }
      }
    }
    if (keepContext) {
      const status = (raw as { getTransactionStatus?: () => string | null }).getTransactionStatus?.();
      if (this.inFlight > 0 || status !== 'I') return false;
      try {
        const res = await raw.query(SNAPSHOT_SQL, [this.gucNames]);
        this.snapshot = toSnapshot((res.rows ?? []) as Array<{ name?: unknown; value?: unknown }>);
      } catch {
        return false;
      }
    } else {
      this.snapshot = undefined;
    }
    const leakId = this.leakId;
    this.raw = undefined;
    this.serialized = undefined;
    this.leakId = undefined;
    // A scope can end with its transaction still open or aborted (a handler
    // that threw past its rollback, a cancelled statement). Returning that
    // client poisoned the pool: every later request that drew it failed its
    // BEGIN with 25P02 "current transaction is aborted" (live sim 2026-12-31:
    // 1,475 of 4,345 calls were 500s, at 27 ms median latency). Roll it back;
    // a client that still isn't idle, or whose tenant reset fails, is
    // destroyed instead of being handed to the next request.
    const txStatus = (c: PoolClient) => (c as { getTransactionStatus?: () => string | null }).getTransactionStatus?.();
    let healthy = true;
    if (txStatus(raw) === 'T' || txStatus(raw) === 'E') {
      try { await raw.query('ROLLBACK'); } catch { healthy = false; }
    }
    if (healthy) {
      try {
        await raw.query(this.deps.resetSql);
      } catch {
        healthy = false;
      }
    }
    const status = txStatus(raw);
    if (status !== undefined && status !== null && status !== 'I') healthy = false;
    raw.release(healthy ? undefined : true);
    if (leakId !== undefined) releaseClient(leakId);
    return true;
  }

  /** Run `fn` with the client given back; queries inside it hold a client only while they run. */
  async whileReleased<T>(fn: () => Promise<T>): Promise<T> {
    this.releasedDepth++;
    try {
      await this.release(true);
      return await fn();
    } finally {
      this.releasedDepth--;
    }
  }

  private async queryAfterClose(args: QueryArgs): Promise<unknown> {
    const raw = await getPool().connect();
    try {
      await raw.query(this.deps.resetSql);
      return await (raw.query as (...a: QueryArgs) => Promise<unknown>)(...args);
    } finally {
      await releaseClean(raw, this.deps.resetSql);
    }
  }

  /** End of scope: drain, reset and release whatever is held. */
  async close(): Promise<void> {
    this.closed = true;
    this.releasedDepth = 0;
    for (let i = 0; i < 5 && (this.raw || this.acquiring || this.releasing); i++) {
      await this.release(false).catch(() => false);
    }
  }
}
