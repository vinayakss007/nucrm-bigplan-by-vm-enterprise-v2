/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
import { db } from '@/drizzle/db';
import { setIncludeDeleted } from '@/lib/db/rls';

export type DbTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Run a soft-delete write in the one transaction that can perform it (#4930).
 *
 * 0146 armed every RLS policy's WITH CHECK with its tombstone predicate
 * (`deleted_at IS NULL OR app.include_deleted = 'true'`). A soft delete flips
 * `deleted_at`, so the NEW row is a tombstone and the check refuses it with
 * 42501 unless the transaction opts in. `SET LOCAL` drops the opt-in at
 * COMMIT, so it cannot outlive the write it was for.
 *
 * Use it for any UPDATE that sets `deleted_at` on a tenant table; do NOT use it
 * for ordinary reads, which must stay blind to tombstones.
 */
export async function withSoftDelete<T>(fn: (tx: DbTransaction) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await setIncludeDeleted(tx);
    return fn(tx);
  });
}
