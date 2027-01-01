/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * The orphan document object sweep (#5403).
 *
 * Documents deleted before #5398 kept their stored objects, and the meter stopped
 * counting them. scripts/sweep-orphan-document-objects.ts lists soft-deleted
 * documents whose object still exists (dry-run by default) and, with --apply,
 * deletes them through removeDocumentObject. These tests drive the real storage
 * helpers (headObjectSize, deleteObject, removeDocumentObject) against a mocked
 * S3 client.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { DbClient } from '@/drizzle/db';
import type { DeletedDocument, SweepDeps } from '../../scripts/sweep-orphan-document-objects';

const h = vi.hoisted(() => ({
  /** Objects in the mocked store, keyed `${bucket}/${key}` → size. */
  store: new Map<string, number>(),
  /** Keys whose HEAD fails with a 503. */
  headFails: new Set<string>(),
  /** Keys whose DELETE fails. */
  deleteFails: new Set<string>(),
  sent: [] as string[],
  flagClears: 0,
}));

vi.mock('@aws-sdk/client-s3', () => {
  class Cmd { constructor(public input: { Bucket: string; Key: string }) {} }
  class HeadObjectCommand extends Cmd {}
  class DeleteObjectCommand extends Cmd {}
  class PutObjectCommand extends Cmd {}
  class GetObjectCommand extends Cmd {}
  class ListObjectsV2Command extends Cmd {}
  class S3Client {
    async send(c: Cmd) {
      const id = `${c.input.Bucket}/${c.input.Key}`;
      h.sent.push(`${c.constructor.name} ${id}`);
      if (c instanceof HeadObjectCommand) {
        if (h.headFails.has(c.input.Key)) throw Object.assign(new Error('SlowDown'), { name: 'SlowDown', $metadata: { httpStatusCode: 503 } });
        if (!h.store.has(id)) throw Object.assign(new Error('NotFound'), { name: 'NotFound', $metadata: { httpStatusCode: 404 } });
        return { ContentLength: h.store.get(id) };
      }
      if (c instanceof DeleteObjectCommand) {
        if (h.deleteFails.has(c.input.Key)) throw new Error('AccessDenied');
        h.store.delete(id);
        return {};
      }
      return {};
    }
  }
  return { S3Client, HeadObjectCommand, DeleteObjectCommand, PutObjectCommand, GetObjectCommand, ListObjectsV2Command };
});
vi.mock('@/lib/storage/s3-config', () => ({ getS3Config: () => ({ bucket: 'files', backupBucket: 'backups' }) }));
vi.mock('@/lib/storage/s3-client', () => ({ s3ClientOptions: () => ({}) }));
vi.mock('@/lib/storage/ensure-bucket', () => ({ ensureBucket: async () => undefined }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(() => Promise.resolve()) }));

const { headObjectSize } = await import('@/lib/storage/s3');
const { removeDocumentObject } = await import('@/lib/storage/document-delete');
const {
  sweepOrphanDocumentObjects, parseSweepArgs, formatSummary, DEFAULT_BATCH_SIZE,
} = await import('../../scripts/sweep-orphan-document-objects');

const TENANT = '11111111-1111-4111-8111-111111111111';
const fakeDb = {
  update: () => ({ set: () => ({ where: async () => { h.flagClears += 1; } }) }),
} as unknown as DbClient;

function doc(n: number, extra: Partial<DeletedDocument> = {}): DeletedDocument {
  return { id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, tenantId: TENANT, s3Key: `${TENANT}/doc-${n}`, s3Bucket: 'files', sizeBytes: 10, keyInUse: false, ...extra };
}

/** Deps over a fixed list of tombstoned rows, per tenant and paged by id like the real query. */
function deps(rows: DeletedDocument[], log: string[], pages: number[] = []): SweepDeps {
  return {
    listTenants: async () => [...new Set(rows.map((r) => r.tenantId))].sort(),
    listDeleted: async (tenantId, afterId, limit) => {
      pages.push(limit);
      return rows.filter((r) => r.tenantId === tenantId && (afterId === null || r.id > afterId)).slice(0, limit);
    },
    head: (key, bucket) => headObjectSize(key, bucket),
    remove: (row) => removeDocumentObject(fakeDb, row.tenantId, row),
    log: (l) => log.push(l),
  };
}

beforeEach(() => {
  h.store = new Map();
  h.headFails = new Set();
  h.deleteFails = new Set();
  h.sent = [];
  h.flagClears = 0;
});

describe('sweepOrphanDocumentObjects', () => {
  it('dry-run lists the objects still stored and deletes nothing', async () => {
    const rows = [doc(1), doc(2), doc(3)];
    h.store.set(`files/${rows[0]!.s3Key}`, 1000);
    h.store.set(`files/${rows[2]!.s3Key}`, 500);
    const log: string[] = [];
    const s = await sweepOrphanDocumentObjects(deps(rows, log), { apply: false, batchSize: 100 });
    expect(s).toMatchObject({ scanned: 3, orphans: 2, orphanBytes: 1500, deleted: 0, failed: 0 });
    expect(h.sent.filter((c) => c.startsWith('DeleteObjectCommand'))).toEqual([]);
    expect(h.store.size).toBe(2);
    expect(log.filter((l) => l.startsWith('would delete'))).toHaveLength(2);
    expect(formatSummary(s, false)).toMatch(/2 object\(s\) still stored \(1500 bytes\).*nothing deleted/);
  });

  it('--apply deletes each orphan from its own bucket and clears the pending flag', async () => {
    const rows = [doc(1), doc(2, { s3Bucket: 'other' })];
    h.store.set(`files/${rows[0]!.s3Key}`, 1000);
    h.store.set(`other/${rows[1]!.s3Key}`, 20);
    const s = await sweepOrphanDocumentObjects(deps(rows, []), { apply: true, batchSize: 100 });
    expect(s).toMatchObject({ orphans: 2, deleted: 2, failed: 0 });
    expect(h.store.size).toBe(0);
    expect(h.sent).toContain(`DeleteObjectCommand other/${rows[1]!.s3Key}`);
    expect(h.flagClears).toBe(2);
  });

  it('an object already gone (404) is not an orphan and is not deleted again', async () => {
    const s = await sweepOrphanDocumentObjects(deps([doc(1)], []), { apply: true, batchSize: 100 });
    expect(s).toMatchObject({ scanned: 1, orphans: 0, deleted: 0 });
    expect(h.sent).toEqual([`HeadObjectCommand files/${doc(1).s3Key}`]);
  });

  it('a store error on HEAD is reported and the row left alone', async () => {
    const rows = [doc(1), doc(2)];
    h.store.set(`files/${rows[0]!.s3Key}`, 1);
    h.store.set(`files/${rows[1]!.s3Key}`, 1);
    h.headFails.add(rows[0]!.s3Key);
    const log: string[] = [];
    const s = await sweepOrphanDocumentObjects(deps(rows, log), { apply: true, batchSize: 100 });
    expect(s).toMatchObject({ checkErrors: 1, orphans: 1, deleted: 1 });
    expect(h.store.has(`files/${rows[0]!.s3Key}`)).toBe(true);
    expect(log.some((l) => l.startsWith('error') && l.includes(rows[0]!.id))).toBe(true);
  });

  it('a failed delete is counted, logged, and keeps the flag', async () => {
    const row = doc(1);
    h.store.set(`files/${row.s3Key}`, 5);
    h.deleteFails.add(row.s3Key);
    const log: string[] = [];
    const s = await sweepOrphanDocumentObjects(deps([row], log), { apply: true, batchSize: 100 });
    expect(s).toMatchObject({ orphans: 1, deleted: 0, failed: 1 });
    expect(h.flagClears).toBe(0);
    expect(log.some((l) => l.startsWith('failed'))).toBe(true);
  });

  it('skips a key a live document still uses, and a row with no bucket', async () => {
    const rows = [doc(1, { keyInUse: true }), doc(2, { s3Bucket: '' })];
    for (const r of rows) h.store.set(`files/${r.s3Key}`, 5);
    const s = await sweepOrphanDocumentObjects(deps(rows, []), { apply: true, batchSize: 100 });
    expect(s).toMatchObject({ scanned: 2, skipped: 2, orphans: 0, deleted: 0 });
    expect(h.sent).toEqual([]);
  });

  it('walks each workspace on its own', async () => {
    const OTHER = '22222222-2222-4222-8222-222222222222';
    const rows = [doc(1), doc(2, { tenantId: OTHER, s3Key: `${OTHER}/doc-2` })];
    for (const r of rows) h.store.set(`files/${r.s3Key}`, 1);
    const log: string[] = [];
    const s = await sweepOrphanDocumentObjects(deps(rows, log), { apply: false, batchSize: 100 });
    expect(s).toMatchObject({ tenants: 2, scanned: 2, orphans: 2 });
    expect(log.map((l) => l.split(' ')[2])).toEqual([`tenant=${TENANT}`, `tenant=${OTHER}`]);
  });

  it('reads in batches until a short page', async () => {
    const rows = Array.from({ length: 7 }, (_, i) => doc(i + 1));
    for (const r of rows) h.store.set(`files/${r.s3Key}`, 1);
    const pages: number[] = [];
    const s = await sweepOrphanDocumentObjects(deps(rows, [], pages), { apply: true, batchSize: 3 });
    expect(pages).toEqual([3, 3, 3]);
    expect(s).toMatchObject({ scanned: 7, deleted: 7 });
  });
});

describe('parseSweepArgs', () => {
  it('is a dry-run by default', () => {
    expect(parseSweepArgs([])).toEqual({ apply: false, help: false, tenantId: null, batchSize: DEFAULT_BATCH_SIZE });
  });

  it('reads --apply, --tenant and --batch-size', () => {
    expect(parseSweepArgs(['--apply', '--tenant', TENANT, '--batch-size', '50'])).toEqual({ apply: true, help: false, tenantId: TENANT, batchSize: 50 });
  });

  it.each([
    [['--tenant', 'nope']],
    [['--batch-size', '0']],
    [['--batch-size', '5000']],
    [['--batch-size']],
    [['--yes-delete-everything']],
  ])('refuses %j', (argv) => {
    expect(() => parseSweepArgs(argv)).toThrow();
  });
});
