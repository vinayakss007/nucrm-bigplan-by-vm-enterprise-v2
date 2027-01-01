#!/usr/bin/env npx tsx
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * One-off sweep: stored objects of documents deleted before #5398 (#5403).
 *
 * Until #5398, deleting a document only set `deleted_at`. The object stayed in
 * the bucket, and the storage meter (lib/usage/tracker.ts) skips tombstoned
 * rows, so those bytes stopped counting against the workspace quota. #5398
 * deletes the object on every new delete (lib/storage/document-delete.ts) but
 * does nothing for rows tombstoned earlier. This script finds them.
 *
 * For every soft-deleted document it asks the store whether the object still
 * exists (headObjectSize). It skips a row whose key is still used by a live
 * document, or that records no bucket. A store error is reported and the row
 * is left alone: only a positive "not found" counts as gone.
 *
 * Dry-run by default: it lists each orphan (tenant, document, key, bytes) and a
 * summary, and writes nothing. With --apply it deletes each orphan through
 * removeDocumentObject, the same helper the delete routes use, which also
 * clears a leftover `storage_delete_pending` flag. It walks one workspace at a
 * time (or only --tenant) and reads rows in batches of --batch-size (keyset on
 * id). Each read and each delete runs in one short transaction armed with that
 * workspace's tenant context and the include-deleted GUC: the documents policy
 * admits only the current tenant's rows, and only live ones unless
 * `app.include_deleted` is set (migration 0145). The live-key check runs in the
 * same context, which is enough because every document key starts with its
 * tenant id.
 *
 * Usage:
 *   npx tsx scripts/sweep-orphan-document-objects.ts                 # dry-run
 *   npx tsx scripts/sweep-orphan-document-objects.ts --apply         # delete
 *     [--tenant <uuid>] [--batch-size <1..1000>, default 100]
 * Exit codes: 0 done, 1 some objects could not be checked or deleted, 2 usage.
 * Runbook: docs/runbooks/storage-orphan-document-objects.md.
 */
import { pathToFileURL } from 'node:url';
import { and, asc, eq, gt, isNotNull, sql, type SQL } from 'drizzle-orm';

export interface SweepArgs {
  apply: boolean;
  help: boolean;
  tenantId: string | null;
  batchSize: number;
}

/** One soft-deleted document, as the sweep reads it. */
export interface DeletedDocument {
  id: string;
  tenantId: string;
  s3Key: string;
  s3Bucket: string | null;
  sizeBytes: number;
  /** True when a live document row still points at the same key. */
  keyInUse: boolean;
}

export interface SweepDeps {
  /** Workspaces to sweep. */
  listTenants(): Promise<string[]>;
  /** Next batch of this workspace's soft-deleted documents with id > afterId, ordered by id. */
  listDeleted(tenantId: string, afterId: string | null, limit: number): Promise<DeletedDocument[]>;
  /** Object size, null when the store positively says it is absent; throws when unknown. */
  head(key: string, bucket: string): Promise<number | null>;
  /** Delete the object and clear the pending flag; false when the delete failed. */
  remove(row: DeletedDocument): Promise<boolean>;
  log(line: string): void;
}

export interface SweepSummary {
  tenants: number;
  scanned: number;
  orphans: number;
  orphanBytes: number;
  deleted: number;
  failed: number;
  checkErrors: number;
  skipped: number;
}

export const DEFAULT_BATCH_SIZE = 100;
export const MAX_BATCH_SIZE = 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const USAGE = 'usage: npx tsx scripts/sweep-orphan-document-objects.ts [--apply] '
  + `[--tenant <uuid>] [--batch-size <1..${MAX_BATCH_SIZE}>]  (dry-run unless --apply) (#5403)`;

export function parseSweepArgs(argv: readonly string[]): SweepArgs {
  const args: SweepArgs = { apply: false, help: false, tenantId: null, batchSize: DEFAULT_BATCH_SIZE };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const value = (): string => {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) throw new Error(`${a} needs a value`);
      i += 1;
      return v;
    };
    switch (a) {
      case '--apply': args.apply = true; break;
      case '--dry-run': case '-n': args.apply = false; break;
      case '--help': case '-h': args.help = true; break;
      case '--tenant': {
        const v = value();
        if (!UUID_RE.test(v)) throw new Error(`--tenant must be a uuid, got "${v}"`);
        args.tenantId = v;
        break;
      }
      case '--batch-size': {
        const v = value();
        const n = Number(v);
        if (!Number.isInteger(n) || n < 1 || n > MAX_BATCH_SIZE) {
          throw new Error(`--batch-size must be an integer from 1 to ${MAX_BATCH_SIZE}, got "${v}"`);
        }
        args.batchSize = n;
        break;
      }
      default: throw new Error(`unknown argument: ${a}`);
    }
  }
  return args;
}

/** Check one tombstoned row; with apply, delete its object when it is still stored. */
async function sweepRow(deps: SweepDeps, row: DeletedDocument, apply: boolean, s: SweepSummary): Promise<void> {
  s.scanned += 1;
  const where = `tenant=${row.tenantId} document=${row.id} key=${row.s3Key}`;
  if (row.keyInUse) {
    s.skipped += 1;
    deps.log(`skip   ${where} (a live document uses this key)`);
    return;
  }
  if (!row.s3Bucket) {
    s.skipped += 1;
    deps.log(`skip   ${where} (no bucket recorded)`);
    return;
  }
  let size: number | null;
  try {
    size = await deps.head(row.s3Key, row.s3Bucket);
  } catch (e) {
    s.checkErrors += 1;
    deps.log(`error  ${where} (could not check: ${e instanceof Error ? e.message : String(e)})`);
    return;
  }
  if (size === null) return;
  s.orphans += 1;
  s.orphanBytes += size;
  deps.log(`${apply ? 'delete' : 'would delete'} ${where} bucket=${row.s3Bucket} bytes=${size}`);
  if (!apply) return;
  if (await deps.remove(row)) {
    s.deleted += 1;
  } else {
    s.failed += 1;
    deps.log(`failed ${where} (delete failed, see error log)`);
  }
}

/** Walk every workspace's soft-deleted documents in batches; list (and with apply, delete) objects still stored. */
export async function sweepOrphanDocumentObjects(
  deps: SweepDeps,
  opts: { apply: boolean; batchSize: number },
): Promise<SweepSummary> {
  const s: SweepSummary = { tenants: 0, scanned: 0, orphans: 0, orphanBytes: 0, deleted: 0, failed: 0, checkErrors: 0, skipped: 0 };
  for (const tenantId of await deps.listTenants()) {
    s.tenants += 1;
    let afterId: string | null = null;
    for (;;) {
      const batch = await deps.listDeleted(tenantId, afterId, opts.batchSize);
      for (const row of batch) await sweepRow(deps, row, opts.apply, s);
      if (batch.length < opts.batchSize) break;
      afterId = batch[batch.length - 1]!.id;
    }
  }
  return s;
}

export function formatSummary(s: SweepSummary, apply: boolean): string {
  const head = apply ? 'apply' : 'dry-run';
  const tail = apply
    ? `${s.deleted} deleted, ${s.failed} failed`
    : 'nothing deleted (run with --apply to delete them)';
  return `[orphan-sweep] ${head}: ${s.tenants} workspace(s), ${s.scanned} soft-deleted document(s) scanned, `
    + `${s.orphans} object(s) still stored (${s.orphanBytes} bytes), ${s.skipped} skipped, `
    + `${s.checkErrors} could not be checked; ${tail}.`;
}

async function main(): Promise<void> {
  let args: SweepArgs;
  try {
    args = parseSweepArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`[orphan-sweep] ${e instanceof Error ? e.message : String(e)}\n[orphan-sweep] ${USAGE}`);
    process.exit(2);
  }
  if (args.help) {
    console.log(USAGE);
    return;
  }

  const { db } = await import('@/drizzle/db');
  const { documents } = await import('@/drizzle/schema/documents');
  const { tenants } = await import('@/drizzle/schema');
  const { NO_USER_SENTINEL, setIncludeDeleted, withTenantContext } = await import('@/lib/db/rls');
  const { headObjectSize } = await import('@/lib/storage/s3');
  const { removeDocumentObject } = await import('@/lib/storage/document-delete');
  const { getPool } = await import('@/lib/db/pool');

  const tenantId = args.tenantId;

  const deps: SweepDeps = {
    // tenants is readable from any session (tenants_read_all).
    listTenants: async () => tenantId
      ? [tenantId]
      : (await db.select({ id: tenants.id }).from(tenants).orderBy(asc(tenants.id))).map((t) => t.id),
    // Tenant context + include-deleted, SET LOCAL inside one short transaction per
    // batch: the app role sees neither other tenants' rows nor tombstones otherwise.
    listDeleted: (tid, afterId, limit) => withTenantContext(tid, NO_USER_SENTINEL, async (tx) => {
      await setIncludeDeleted(tx);
      const conds: SQL[] = [eq(documents.tenantId, tid), isNotNull(documents.deletedAt)];
      if (afterId) conds.push(gt(documents.id, afterId));
      return tx
        .select({
          id: documents.id,
          tenantId: documents.tenantId,
          s3Key: documents.s3Key,
          s3Bucket: documents.s3Bucket,
          sizeBytes: documents.sizeBytes,
          // Written out: Drizzle leaves columns unqualified in a one-table select.
          keyInUse: sql<boolean>`exists (select 1 from documents live where live.s3_key = documents.s3_key and live.deleted_at is null)`,
        })
        .from(documents)
        .where(and(...conds))
        .orderBy(asc(documents.id))
        .limit(limit);
    }),
    head: (key, bucket) => headObjectSize(key, bucket),
    remove: (row) => withTenantContext(row.tenantId, NO_USER_SENTINEL, async (tx) => {
      await setIncludeDeleted(tx);
      return removeDocumentObject(tx, row.tenantId, { id: row.id, s3Key: row.s3Key, s3Bucket: row.s3Bucket });
    }),
    log: (line) => console.log(`[orphan-sweep] ${line}`),
  };

  let code = 0;
  try {
    const summary = await sweepOrphanDocumentObjects(deps, { apply: args.apply, batchSize: args.batchSize });
    console.log(formatSummary(summary, args.apply));
    if (summary.failed > 0 || summary.checkErrors > 0) code = 1;
  } catch (e) {
    console.error(`[orphan-sweep] failed: ${e instanceof Error ? e.message : String(e)}`);
    code = 1;
  } finally {
    await getPool().end().catch(() => undefined);
  }
  process.exit(code);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main();
}
