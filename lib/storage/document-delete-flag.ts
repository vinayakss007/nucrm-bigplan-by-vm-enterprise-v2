/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { sql, type SQL } from 'drizzle-orm';
import { documents } from '@/drizzle/schema/documents';

/**
 * The "object not deleted yet" marker on a tombstoned document (finder2 #7).
 * Kept free of the S3 client so the usage meter can import it.
 * See lib/storage/document-delete.ts for the delete order.
 */
export const STORAGE_DELETE_PENDING = 'storage_delete_pending';

/** `metadata` with the pending flag set, for the tombstoning UPDATE's `.set()`. */
export function withStorageDeletePending(): SQL {
  return sql`coalesce(${documents.metadata}, '{}'::jsonb) || jsonb_build_object(${STORAGE_DELETE_PENDING}::text, true)`;
}

/** Rows whose object may still be in the bucket (the meter's "still counts" half). */
export function storageDeletePending(): SQL {
  return sql`(${documents.metadata} ->> ${STORAGE_DELETE_PENDING}) = 'true'`;
}
