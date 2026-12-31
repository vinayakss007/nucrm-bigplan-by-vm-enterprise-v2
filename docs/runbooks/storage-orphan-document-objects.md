# Storage: delete orphaned document objects

**Use when:** once per environment after #5398 is deployed, or whenever you suspect
the document bucket holds files whose documents were deleted.

## Why

Before #5398, deleting a document in **Documents** only marked the row deleted
(`deleted_at`). The file stayed in the bucket. The storage meter
(`lib/usage/tracker.ts`) skips deleted rows, so those bytes no longer counted
against the workspace's storage quota, and nothing would ever remove them.
Since #5398 every delete removes the object (`lib/storage/document-delete.ts`),
but rows deleted earlier still have their files. This sweep removes them.

## What the script does

`scripts/sweep-orphan-document-objects.ts`:

- walks each workspace (or one, with `--tenant`), reading its deleted documents
  in batches (`--batch-size`, default 100);
- asks the store (HEAD) whether each document's object still exists;
- skips a row whose key a live document still uses, or that has no bucket;
- leaves a row alone when the store answers with an error (only "not found"
  counts as gone);
- without `--apply` (the default) only prints what it would delete;
- with `--apply` deletes each object through `removeDocumentObject`, the same
  helper the delete routes use, which also clears a leftover
  `storage_delete_pending` flag.

It never changes `deleted_at`, the storage counters or any live document. The
quota is unaffected, because deleted rows were already not counted.

## Steps

Run on the app host, with the app's normal environment (`DATABASE_URL` and the
`S3_*` settings the app uses):

1. Dry-run and read the output:

   ```bash
   npx tsx scripts/sweep-orphan-document-objects.ts
   ```

   Each `would delete` line names the workspace, document id, key, bucket and
   size. The last line sums them up, for example
   `dry-run: 6 workspace(s), 40 soft-deleted document(s) scanned, 12 object(s) still stored (5242880 bytes), ...`.

2. Optional: try one workspace first.

   ```bash
   npx tsx scripts/sweep-orphan-document-objects.ts --apply --tenant <workspace-uuid>
   ```

3. Delete the rest:

   ```bash
   npx tsx scripts/sweep-orphan-document-objects.ts --apply
   ```

4. Run the dry-run again. It should report `0 object(s) still stored`.

**Exit codes:** 0 done; 1 some objects could not be checked or deleted (see the
`error` and `failed` lines, then rerun; the sweep is safe to repeat); 2 bad
arguments.

**Undo:** deleted objects cannot be restored from the app. If the bucket has
versioning or a backup, restore from there. That is why step 1 is a dry-run.
