/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Uploading or deleting an attachment needs edit access to the parent (#5403).
 *
 * POST and DELETE on `/api/tenant/files` checked `documents.manage` only, so a
 * rep could attach files to, or delete files from, a record they cannot edit
 * (or even see). Both now apply the parent's PATCH rule: the entity's `edit`
 * permission, then `view_all`, ownership, or a record grant of `write`. A
 * parent the caller cannot edit answers 404 and nothing is stored or removed.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { getTableName } from 'drizzle-orm';
import type { AuthContext } from '@/lib/auth/middleware';

const TENANT = '11111111-1111-4111-8111-111111111111';
const ME = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CONTACT = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const NOTE = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const FILE = 'ffffffff-ffff-4fff-8fff-ffffffffffff';

const h = vi.hoisted(() => ({
  ctx: null as unknown as AuthContext,
  parents: {} as Record<string, unknown[]>,
  file: undefined as unknown,
  grants: [] as unknown[][],
  grantResult: false,
  s3: [] as string[],
  inserted: 0,
  deleted: 0,
}));

vi.mock('@/drizzle/db', () => {
  const select = () => {
    let table = '';
    const b: Record<string, unknown> = {};
    b.from = (t: object) => { table = getTableName(t as never); return b; };
    for (const m of ['leftJoin', 'innerJoin', 'where']) b[m] = () => b;
    b.limit = () => Promise.resolve(
      table === 'tenants' ? [{ storageUsedBytes: 0, maxStorageGb: 10 }] : (h.parents[table] ?? []),
    );
    return b;
  };
  const tx = {
    insert: () => ({ values: () => ({ returning: async () => { h.inserted += 1; return [{ id: FILE, tenantId: TENANT, filePath: 'k' }]; } }) }),
    delete: () => ({ where: () => ({ returning: async () => { h.deleted += 1; return [{ id: FILE }]; } }) }),
    update: () => ({ set: () => ({ where: async () => undefined }) }),
  };
  return {
    db: {
      select,
      query: { fileAttachments: { findFirst: async () => h.file } },
      transaction: async (fn: (t: typeof tx) => unknown) => fn(tx),
    },
  };
});
vi.mock('@/lib/auth/middleware', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth/middleware')>('@/lib/auth/middleware');
  return { ...actual, requireAuth: async () => h.ctx };
});
vi.mock('@/lib/rbac/record-scope', () => ({
  hasRecordGrant: async (...args: unknown[]) => { h.grants.push(args.slice(1)); return h.grantResult; },
}));
vi.mock('@aws-sdk/client-s3', () => {
  class Cmd { constructor(public input: { Key: string }) {} }
  class PutObjectCommand extends Cmd {}
  class DeleteObjectCommand extends Cmd {}
  class GetObjectCommand extends Cmd {}
  class S3Client { async send(c: Cmd) { h.s3.push(`${c.constructor.name}:${c.input.Key}`); return {}; } }
  return { S3Client, PutObjectCommand, DeleteObjectCommand, GetObjectCommand };
});
vi.mock('@/lib/storage/s3-config', () => ({ isS3Configured: () => true, getS3Config: () => ({ bucket: 'b' }) }));
vi.mock('@/lib/storage/s3-client', () => ({ s3ClientOptions: () => ({}) }));
vi.mock('@/lib/storage/ensure-bucket', () => ({ ensureBucket: async () => undefined }));
vi.mock('@/lib/usage/middleware', () => ({ checkLimit: async () => null }));
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: async () => null }));
vi.mock('@/lib/audit', () => ({ logAudit: async () => undefined }));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: <T>(fn: T) => fn }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(() => Promise.resolve()) }));

const { POST, DELETE } = await import('@/app/api/tenant/files/route');
type Handler = (r: NextRequest) => Promise<Response>;

function upload(resourceType = 'contact', resourceId = CONTACT) {
  const fd = new FormData();
  fd.set('file', new File(['hello'], 'hello.txt', { type: 'text/plain' }));
  fd.set('resource_type', resourceType);
  fd.set('resource_id', resourceId);
  return (POST as Handler)(new NextRequest(new URL('http://localhost/api/tenant/files'), { method: 'POST', body: fd }));
}
const remove = () => (DELETE as Handler)(new NextRequest(new URL(`http://localhost/api/tenant/files?id=${FILE}`), { method: 'DELETE' }));

function role(perms: Record<string, boolean>): AuthContext {
  return { userId: ME, tenantId: TENANT, isAdmin: false, isSuperAdmin: false, roleSlug: 'sales_rep', permissions: perms } as unknown as AuthContext;
}
const REP = { 'documents.manage': true, 'contacts.view': true, 'contacts.edit': true };

beforeEach(() => {
  h.ctx = role(REP);
  h.parents = { contacts: [{ assignedTo: ME, createdBy: OTHER }] };
  h.file = { id: FILE, tenantId: TENANT, entityType: 'contact', entityId: CONTACT, filePath: 'k', fileSize: 5 };
  h.grants = [];
  h.grantResult = false;
  h.s3 = [];
  h.inserted = 0;
  h.deleted = 0;
});

describe.each([
  ['POST (upload)', () => upload(), () => h.inserted + h.s3.length],
  ['DELETE', () => remove(), () => h.deleted + h.s3.length],
])('%s /api/tenant/files', (_name, call, touched) => {
  it('the owner of the parent contact may', async () => {
    const res = await call();
    expect(res.status, await res.text()).toBeLessThan(300);
    expect(touched()).toBeGreaterThan(0);
  });

  it("a rep without contacts.view_all on another owner's contact gets 404 and nothing changes", async () => {
    h.parents.contacts = [{ assignedTo: OTHER, createdBy: OTHER }];
    expect((await call()).status).toBe(404);
    expect(touched()).toBe(0);
    expect(h.grants).toEqual([['contacts', CONTACT, 'write']]);
  });

  it('a write record grant on that contact is enough', async () => {
    h.parents.contacts = [{ assignedTo: OTHER, createdBy: OTHER }];
    h.grantResult = true;
    expect((await call()).status).toBeLessThan(300);
  });

  it('contacts.view_all reaches any contact in the tenant', async () => {
    h.ctx = role({ ...REP, 'contacts.view_all': true });
    h.parents.contacts = [{ assignedTo: OTHER, createdBy: OTHER }];
    expect((await call()).status).toBeLessThan(300);
  });

  it('without contacts.edit the parent cannot be changed, even when owned', async () => {
    h.ctx = role({ 'documents.manage': true, 'contacts.view': true, 'contacts.view_all': true });
    expect((await call()).status).toBe(404);
    expect(touched()).toBe(0);
  });

  it('a missing or deleted parent is a 404', async () => {
    h.parents.contacts = [];
    expect((await call()).status).toBe(404);
    expect(touched()).toBe(0);
  });

  it('documents.manage is still required first', async () => {
    h.ctx = role({ 'contacts.view': true, 'contacts.edit': true });
    expect((await call()).status).toBe(403);
    expect(touched()).toBe(0);
  });
});

describe("a file on a note follows the note's parent", () => {
  beforeEach(() => {
    h.parents.notes = [{ entityType: 'contact', entityId: CONTACT }];
    h.file = { id: FILE, tenantId: TENANT, entityType: 'note', entityId: NOTE, filePath: 'k', fileSize: 5 };
  });

  it("upload and delete work when the note's contact is editable", async () => {
    expect((await upload('note', NOTE)).status).toBe(201);
    expect((await remove()).status).toBe(200);
  });

  it("both answer 404 when the note's contact is not", async () => {
    h.parents.contacts = [{ assignedTo: OTHER, createdBy: OTHER }];
    expect((await upload('note', NOTE)).status).toBe(404);
    expect((await remove()).status).toBe(404);
    expect(h.s3).toEqual([]);
  });
});
