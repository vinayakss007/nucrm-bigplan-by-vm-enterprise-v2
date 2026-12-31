/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { and, eq, isNotNull, sql } from 'drizzle-orm';
import type { DbClient } from '@/drizzle/db';
import { documents } from '@/drizzle/schema/documents';
import { deleteObject } from '@/lib/storage/s3';
import { logError } from '@/lib/errors-server';
import { STORAGE_DELETE_PENDING, storageDeletePending } from '@/lib/storage/document-delete-flag';

export { STORAGE_DELETE_PENDING, storageDeletePending, withStorageDeletePending } from '@/lib/storage/document-delete-flag';

/**
 * Deleting a document deletes its stored object (finder2 #7).
 *
 * `DELETE /api/tenant/documents?id=` used to tombstone the row and keep the
 * object, while the storage meter (`lib/usage/tracker.ts`, `storageGb`) skips
 * tombstoned rows: the bytes stayed in the bucket and left the quota.
 *
 * The order is: the route tombstones the row and sets
 * `metadata.storage_delete_pending` in the same UPDATE, then — after that write
 * has committed — calls `removeDocumentObject`. On success the flag is cleared.
 * On failure the flag stays, the meter keeps counting the row, and the next
 * document delete in the tenant retries it (`retryPendingDocumentDeletes`). A
 * crash between the two steps leaves the same retryable state, never an
 * uncounted object.
 */
/** How many earlier failures one delete request retries. */
export const RETRY_BATCH = 5;

interface StoredDocument { id: string; s3Key: string; s3Bucket: string | null }

/** Delete the object, then clear the pending flag. Returns false (logged) on failure. */
export async function removeDocumentObject(client: DbClient, tenantId: string, row: StoredDocument): Promise<boolean> {
  try {
    await deleteObject(row.s3Key, row.s3Bucket || undefined);
  } catch (error) {
    void logError({ error, context: 'documents DELETE storage object (will retry)', level: 'warning', tenantId });
    return false;
  }
  await client.update(documents)
    .set({ metadata: sql`${documents.metadata} - ${STORAGE_DELETE_PENDING}::text` })
    .where(and(eq(documents.id, row.id), eq(documents.tenantId, tenantId)));
  return true;
}

/** Retry up to RETRY_BATCH earlier object deletes for this tenant. Never throws. */
export async function retryPendingDocumentDeletes(client: DbClient, tenantId: string): Promise<number> {
  try {
    const pending = await client
      .select({ id: documents.id, s3Key: documents.s3Key, s3Bucket: documents.s3Bucket })
      .from(documents)
      .where(and(eq(documents.tenantId, tenantId), isNotNull(documents.deletedAt), storageDeletePending()))
      .limit(RETRY_BATCH);
    let done = 0;
    for (const row of pending) if (await removeDocumentObject(client, tenantId, row)) done += 1;
    return done;
  } catch (error) {
    void logError({ error, context: 'documents DELETE retry pending objects', level: 'warning', tenantId });
    return 0;
  }
}
