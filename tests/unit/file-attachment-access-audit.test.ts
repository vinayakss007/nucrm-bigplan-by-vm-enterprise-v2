/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * File attachments are only as visible as their parent record (finder2 #10).
 *
 * `GET /api/tenant/files?id=` signed a one-hour download URL, and
 * `?resource_type=&resource_id=` listed a record's files, after `requireAuth`
 * only: no `documents.view`, no owner scope on the parent. Both now require
 * `documents.view` and answer 404 for a parent the caller cannot see.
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
  /** Rows the parent lookups return, by table name. */
  parents: {} as Record<string, unknown[]>,
  file: undefined as unknown,
  grants: [] as unknown[][],
  signed: 0,
  listed: 0,
}));

vi.mock('@/drizzle/db', () => {
  const select = () => {
    let table = '';
    const b: Record<string, unknown> = {};
    b.from = (t: object) => { table = getTableName(t as never); return b; };
    for (const m of ['leftJoin', 'where']) b[m] = () => b;
    b.limit = () => Promise.resolve(h.parents[table] ?? []);
    b.orderBy = () => { h.listed += 1; return Promise.resolve([{ id: FILE }]); };
    return b;
  };
  return {
    db: {
      select,
      query: { fileAttachments: { findFirst: async () => h.file } },
    },
  };
});
vi.mock('@/lib/auth/middleware', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth/middleware')>('@/lib/auth/middleware');
  return { ...actual, requireAuth: async () => h.ctx };
});
vi.mock('@/lib/rbac/record-scope', () => ({
  hasRecordGrant: async (...args: unknown[]) => { h.grants.push(args.slice(1)); return false; },
}));
vi.mock('@/lib/storage/s3-config', () => ({ isS3Configured: () => true, getS3Config: () => ({ bucket: 'b' }) }));
vi.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: async () => { h.signed += 1; return 'https://signed'; } }));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: <T>(fn: T) => fn }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(() => Promise.resolve()) }));

const { GET } = await import('@/app/api/tenant/files/route');
const get = (qs: string) => (GET as (r: NextRequest) => Promise<Response>)(new NextRequest(new URL(`http://localhost/api/tenant/files?${qs}`)));

function role(perms: Record<string, boolean>): AuthContext {
  return { userId: ME, tenantId: TENANT, isAdmin: false, isSuperAdmin: false, roleSlug: 'sales_rep', permissions: perms } as unknown as AuthContext;
}
const REP = { 'documents.view': true, 'contacts.view': true };

beforeEach(() => {
  h.ctx = role(REP);
  h.parents = { contacts: [{ assignedTo: ME, createdBy: OTHER }] };
  h.file = { id: FILE, tenantId: TENANT, entityType: 'contact', entityId: CONTACT, filePath: 'k', mimeType: 'text/plain', fileName: 'f.txt' };
  h.grants = [];
  h.signed = 0;
  h.listed = 0;
});

describe.each([
  ['download', `id=${FILE}`],
  ['list', `resource_type=contact&resource_id=${CONTACT}`],
])('GET /api/tenant/files (%s)', (_name, qs) => {
  const reached = () => h.signed + h.listed;

  it('a caller without documents.view gets 403 and no URL or list', async () => {
    h.ctx = role({ 'contacts.view': true, 'contacts.view_all': true });
    expect((await get(qs)).status).toBe(403);
    expect(reached()).toBe(0);
  });

  it('the owner of the parent contact gets it', async () => {
    const res = await get(qs);
    expect(res.status, await res.text()).toBe(200);
    expect(reached()).toBe(1);
  });

  it("a rep without contacts.view_all asking about another owner's contact gets 404", async () => {
    h.parents.contacts = [{ assignedTo: OTHER, createdBy: OTHER }];
    expect((await get(qs)).status).toBe(404);
    expect(reached()).toBe(0);
    expect(h.grants).toEqual([['contacts', CONTACT, 'read']]);
  });

  it('contacts.view_all sees any contact in the tenant', async () => {
    h.ctx = role({ ...REP, 'contacts.view_all': true });
    h.parents.contacts = [{ assignedTo: OTHER, createdBy: OTHER }];
    expect((await get(qs)).status).toBe(200);
  });

  it('without contacts.view the parent is hidden even when owned', async () => {
    h.ctx = role({ 'documents.view': true });
    expect((await get(qs)).status).toBe(404);
  });

  it('a missing or deleted parent is a 404', async () => {
    h.parents.contacts = [];
    expect((await get(qs)).status).toBe(404);
  });
});

describe('a file on a note follows the note\'s parent', () => {
  beforeEach(() => {
    h.file = { id: FILE, tenantId: TENANT, entityType: 'note', entityId: NOTE, filePath: 'k', mimeType: null, fileName: 'n' };
    h.parents.notes = [{ entityType: 'contact', entityId: CONTACT }];
  });

  it('visible when the note\'s contact is', async () => {
    expect((await get(`id=${FILE}`)).status).toBe(200);
  });

  it('hidden when the note\'s contact is not', async () => {
    h.parents.contacts = [{ assignedTo: OTHER, createdBy: OTHER }];
    expect((await get(`id=${FILE}`)).status).toBe(404);
    expect(h.signed).toBe(0);
  });
});
