/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { db, type DbClient } from '@/drizzle/db';
import { withTenantContext, NO_USER_SENTINEL, isMockClient } from '@/lib/db/rls';
import { auditLogs } from '@/drizzle/schema';
import { logger } from '@/lib/logger';
import { eq, desc, sql } from 'drizzle-orm';
import { createHash } from 'crypto';
import { AUDIT_CHAIN_UNIQUE_INDEX } from '@/lib/audit-chain-constants';

/**
 * #1281: produce a deterministic, fully-canonical JSON string for hashing.
 *
 * `JSON.stringify(payload, Object.keys(payload).sort())` only sorted the
 * TOP-LEVEL keys — nested objects (oldData/newData/metadata) kept their
 * insertion order, so a reordered nested object produced a different hash for
 * identical data (false tamper alarms) and, worse, subtle nested differences
 * could collide. This recurses through objects/arrays, sorting every object's
 * keys, so semantically-equal payloads always hash identically.
 */
function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(obj).sort()) {
      // Normalise undefined to null so { a: undefined } and {} do not diverge
      // in a way that JSON.stringify would silently drop.
      sorted[key] = obj[key] === undefined ? null : canonicalize(obj[key]);
    }
    return sorted;
  }
  return value === undefined ? null : value;
}

export function computeHash(payload: Record<string, unknown>): string {
  const canonical = JSON.stringify(canonicalize(payload));
  return createHash('sha256').update(canonical).digest('hex');
}

/**
 * Legacy hash used before #1281. `JSON.stringify(payload, sortedTopLevelKeys)`
 * passed a replacer ARRAY, which filters keys at EVERY nesting level — so
 * nested oldData/newData/metadata content was effectively excluded from the
 * digest. Retained ONLY so verifyAuditChain can still validate entries written
 * before the fix; never used to write new entries.
 */
export function legacyComputeHash(payload: Record<string, unknown>): string {
  const canonical = JSON.stringify(payload, Object.keys(payload).sort());
  return createHash('sha256').update(canonical).digest('hex');
}

export function computeEntryHash(entry: {
  tenantId: string;
  userId: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  oldData: unknown;
  newData: unknown;
  metadata: Record<string, unknown>;
  ipAddress: string | null;
  userAgent: string | null;
  previousHash: string | null;
}): string {
  return computeHash(entryHashPayload(entry));
}

type AuditHashEntry = {
  tenantId: string;
  userId: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  oldData: unknown;
  newData: unknown;
  metadata: Record<string, unknown>;
  ipAddress: string | null;
  userAgent: string | null;
  previousHash: string | null;
};

function entryHashPayload(entry: AuditHashEntry): Record<string, unknown> {
  return {
    tenantId: entry.tenantId,
    userId: entry.userId,
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId,
    oldData: entry.oldData,
    newData: entry.newData,
    metadata: entry.metadata,
    ipAddress: entry.ipAddress,
    userAgent: entry.userAgent,
    previousHash: entry.previousHash,
  };
}

/** Legacy entry hash (pre-#1281) — used only for backward-compatible verification. */
export function legacyComputeEntryHash(entry: AuditHashEntry): string {
  return legacyComputeHash(entryHashPayload(entry));
}

async function getPreviousHash(tenantId: string, dbOrTx?: DbClient): Promise<string | null> {
  const client = dbOrTx ?? db;
  const latest = await client
    .select({ hash: auditLogs.hash })
    .from(auditLogs)
    .where(eq(auditLogs.tenantId, tenantId))
    // id breaks a created_at tie the same way the verifier orders the chain.
    .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
    .limit(1);
  return latest[0]?.hash ?? null;
}

type AuditEntryOpts = {
  tenantId?: string;
  userId?: string;
  action: string;
  entityType: string;
  entityId?: string;
  oldData?: unknown;
  newData?: unknown;
  metadata?: Record<string, unknown>;
  ipAddress?: string;
  userAgent?: string;
  dbOrTx?: DbClient;
};

/** How many times a write that lost a fork race re-reads the head and tries again. */
const CHAIN_WRITE_ATTEMPTS = 3;

/**
 * True when `err` is the unique-index rejection of a forked chain (#5184).
 * drizzle wraps the driver error, so walk `cause` for the Postgres code.
 */
export function isChainForkError(err: unknown): boolean {
  for (let e: unknown = err, depth = 0; e && depth < 5; depth++) {
    const o = e as { code?: unknown; constraint?: unknown; message?: unknown; cause?: unknown };
    if (o.code === '23505' && (o.constraint === AUDIT_CHAIN_UNIQUE_INDEX || String(o.message ?? '').includes(AUDIT_CHAIN_UNIQUE_INDEX))) {
      return true;
    }
    e = o.cause;
  }
  return false;
}

/**
 * Read the chain head and append one entry. The caller supplies a handle that is
 * inside a transaction, which is what makes the advisory lock below hold.
 */
async function appendChainedEntry(client: DbClient, opts: AuditEntryOpts): Promise<void> {
  // #4239 / #663: serialize per-tenant chain writes. getPreviousHash() reads the
  // current head and the insert below writes a new one; two concurrent calls
  // used to read the same head and insert forked entries with identical hashes.
  // The lock is transaction-scoped, so it only serializes anything when the
  // handle is in a transaction: writeAuditEntry guarantees that (#5184).
  if (!isMockClient(client)) {
    await client.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${opts.tenantId as string}))`);
  }

  const previousHash = await getPreviousHash(opts.tenantId as string, client);

  const entry = {
    tenantId: opts.tenantId as string,
    userId: opts.userId ?? null,
    action: opts.action,
    entityType: opts.entityType,
    entityId: opts.entityId ?? null,
    oldData: opts.oldData ?? null,
    newData: opts.newData ?? null,
    metadata: opts.metadata ?? {},
    ipAddress: opts.ipAddress ?? null,
    userAgent: opts.userAgent ?? null,
    previousHash,
  };

  const hash = computeEntryHash(entry);

  // #4239: assign the timestamp *after* the advisory lock. The column default
  // is now(), i.e. transaction start time — under concurrency that can order a
  // later-inserted row ahead of an earlier one and re-fork the chain even with
  // the write lock held.
  const createdAt = new Date();

  await client.insert(auditLogs).values({
    ...entry,
    hash,
    createdAt,
  });
}

async function writeAuditEntry(client: DbClient, opts: AuditEntryOpts): Promise<void> {
  // #5184: two things the advisory lock alone did not guarantee.
  //
  // 1. The lock is released at transaction end. A handle that is not in a
  //    transaction (the request's pinned client, or any future caller) held it
  //    for a single statement, so the head read and the insert were unserialized
  //    and the chain could fork. Running each attempt through client.transaction()
  //    makes it a real transaction on such a handle, and a SAVEPOINT inside a
  //    caller's transaction, where the lock then lasts until that caller commits.
  // 2. uq_audit_logs_chain now rejects a fork at the database. If a writer still
  //    loses a race (another process, other code version) the attempt rolls back
  //    to its savepoint, re-reads the head and tries again, a bounded number of
  //    times, instead of failing the caller's whole transaction.
  for (let attempt = 1; ; attempt++) {
    try {
      if (typeof (client as { transaction?: unknown }).transaction === 'function') {
        await client.transaction((tx) => appendChainedEntry(tx as unknown as DbClient, opts));
      } else {
        await appendChainedEntry(client, opts);
      }
      return;
    } catch (err) {
      if (!isChainForkError(err) || attempt >= CHAIN_WRITE_ATTEMPTS) throw err;
      logger.warn('[audit] Chain fork rejected by uq_audit_logs_chain; re-reading the head', {
        tenantId: opts.tenantId,
        attempt,
      });
    }
  }
}

export async function logAudit(opts: {
  tenantId?: string;
  userId?: string;
  action: string;
  entityType: string;
  entityId?: string;
  

  oldData?: unknown;
  newData?: unknown;
  

  metadata?: Record<string, unknown>;
  ipAddress?: string;
  userAgent?: string;
  dbOrTx?: DbClient;
}) {
  try {
    if (!opts.tenantId) return;

    // Standalone (fire-and-forget) path runs after the caller's transaction
    // has committed, so a bare pool connection carries no tenant GUC and RLS
    // rejects both the hash-chain read and the insert — every such audit row
    // was silently lost. Run both inside one tenant-scoped transaction.
    // (Callers that pass dbOrTx keep the all-or-nothing behaviour below.)
    if (!opts.dbOrTx) {
      if (!opts.userId) {
        // #2446: "no acting user" was read as "no identity to scope a context
        // to", so this branch wrote on the bare pool and `audit_logs`' policy —
        // which keys only on app.current_tenant — dropped the row silently. The
        // tenant IS known here (it is opts.tenantId, checked above), and
        // NO_USER_SENTINEL is the uuid-shaped "nobody is acting" value that
        // exists for exactly this; the row keeps user_id NULL either way.
        await withTenantContext(opts.tenantId, NO_USER_SENTINEL, (tx) => writeAuditEntry(tx, opts));
        return;
      }
      await withTenantContext(opts.tenantId, opts.userId, async (tx) => {
        await writeAuditEntry(tx, opts);
      });
      return;
    }

    await writeAuditEntry(opts.dbOrTx, opts);
  } catch (err) {
    logger.error('[audit] Failed to write audit log', {
      tenantId: opts.tenantId,
      userId: opts.userId,
      action: opts.action,
      entityType: opts.entityType,
      entityId: opts.entityId,
      transactional: Boolean(opts.dbOrTx),
      error: err instanceof Error ? err.message : String(err),
    });

    // If the caller handed us their transaction, they asked for the audit entry
    // and their write to succeed or fail together. Swallowing the error there
    // would commit the change with no audit record — the exact gap the hash
    // chain exists to prevent. Re-throw so their transaction rolls back.
    //
    // Standalone calls (no dbOrTx) stay non-fatal: the business write has
    // already committed by then, so throwing would turn a logging failure into
    // a failed request without undoing anything.
    if (opts.dbOrTx) {
      throw err;
    }
  }
}

/** How many ids a bulk audit row lists before the counts take over (#3220). */
export const BULK_AUDIT_ID_LIMIT = 20;

/**
 * #3220 — the `newData` a bulk operation writes about the ids it touched.
 *
 * Six routes (`app/api/tenant/{tasks,leads,deals,companies,contacts,notes}/bulk`) wrote
 * `{ count, <entity>_ids: ids.slice(0, 20), payload }` straight from whichever id array
 * was in scope at the top of the handler, and two things were wrong with that:
 *
 * 1. The set in scope is the request's *validated* set, not the set the action wrote.
 *    For `restore` the two are disjoint by construction — `valid` is filtered
 *    `deletedAt IS NULL`, and the case re-resolves its ids against the trash (#3154) —
 *    so a restore of three trashed leads audited up to twenty live leads it never
 *    touched and named none of the three it did. `add_to_segment` over-claims the same
 *    way: `onConflictDoNothing` skips ids that were already members.
 * 2. `slice(0, 20)` discards the rest of the list without recording that it did, so a
 *    reader of a 250-row entry sees `count: 250` beside a 20-element array and cannot
 *    tell a deliberately short list from a broken one. `MAX_BULK` makes that overflow
 *    reachable by design.
 *
 * Callers therefore pass the set their own write targeted, and the payload states how
 * much of it survived: `ids_listed < ids_total` reads as "this is a prefix", never as
 * "the log is corrupt". Both fields are always present, so their absence is what would
 * mean something went wrong. `contacts/bulk` already did (1) by hand as its own
 * `auditIds`; this is that doctrine for all six.
 *
 * Deliberately not an option on `logAudit`: the truncation belongs with the bulk payload
 * shape, and the hash chain must keep seeing a plain `newData` object.
 */
export function bulkIdsAudit(opts: {
  /** The jsonb key the list is filed under, e.g. `task_ids`. */
  idsKey: string;
  /** The ids THIS action wrote — not the ids the caller was handed back. */
  ids: readonly string[];
  /** Rows the write reported, so `count` and the list can be reconciled. */
  affected: number;
  /** Request payload echo, kept for the filters/segment_id it carries. */
  payload?: Record<string, unknown>;
}): Record<string, unknown> {
  const listed = opts.ids.slice(0, BULK_AUDIT_ID_LIMIT);
  return {
    count: opts.affected,
    [opts.idsKey]: listed,
    ids_listed: listed.length,
    ids_total: opts.ids.length,
    ...(opts.payload ? { payload: opts.payload } : {}),
  };
}

export interface HashVerificationResult {
  valid: boolean;
  totalChecked: number;
  brokenAtIndex: number | null;
  brokenEntryId: string | null;
  details: string;
}

export async function verifyAuditChain(tenantId: string, limit = 10000): Promise<HashVerificationResult> {
  const logs = await db
    .select({
      id: auditLogs.id,
      previousHash: auditLogs.previousHash,
      hash: auditLogs.hash,
      tenantId: auditLogs.tenantId,
      userId: auditLogs.userId,
      action: auditLogs.action,
      entityType: auditLogs.entityType,
      entityId: auditLogs.entityId,
      oldData: auditLogs.oldData,
      newData: auditLogs.newData,
      metadata: auditLogs.metadata,
      ipAddress: auditLogs.ipAddress,
      userAgent: auditLogs.userAgent,
      createdAt: auditLogs.createdAt,
    })
    .from(auditLogs)
    .where(eq(auditLogs.tenantId, tenantId))
    .orderBy(desc(auditLogs.createdAt))
    .limit(limit);

  if (logs.length === 0) {
    return { valid: true, totalChecked: 0, brokenAtIndex: null, brokenEntryId: null, details: 'No audit logs to verify' };
  }

  const reversed = [...logs].reverse();

  for (let i = 0; i < reversed.length; i++) {
    const entry = reversed[i]!;
    const expectedPrevious = i === 0 ? null : reversed[i - 1]!.hash;

    if (entry.previousHash !== expectedPrevious) {
      return {
        valid: false,
        totalChecked: i + 1,
        brokenAtIndex: i,
        brokenEntryId: entry.id,
        details: `Hash chain broken at entry ${i} (ID: ${entry.id}). Expected previousHash: ${expectedPrevious}, got: ${entry.previousHash}`,
      };
    }

    const hashInput = {
      tenantId: entry.tenantId,
      userId: entry.userId,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId,
      oldData: entry.oldData,
      newData: entry.newData,
      metadata: entry.metadata as Record<string, unknown>,
      ipAddress: entry.ipAddress,
      userAgent: entry.userAgent,
      previousHash: entry.previousHash,
    };
    const entryHash = computeEntryHash(hashInput);

    // #1281: accept either the new canonical hash or the pre-fix legacy hash
    // so entries written before the fix still verify (no forced re-hash of
    // historical logs). New entries always use computeEntryHash.
    if (entry.hash !== entryHash && entry.hash !== legacyComputeEntryHash(hashInput)) {
      return {
        valid: false,
        totalChecked: i + 1,
        brokenAtIndex: i,
        brokenEntryId: entry.id,
        details: `Entry hash mismatch at index ${i} (ID: ${entry.id}). Expected: ${entryHash}, got: ${entry.hash}`,
      };
    }
  }

  return {
    valid: true,
    totalChecked: reversed.length,
    brokenAtIndex: null,
    brokenEntryId: null,
    details: `All ${reversed.length} audit logs verified successfully`,
  };
}
