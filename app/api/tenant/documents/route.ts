/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { logError } from '@/lib/errors-server';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { requireModule } from '@/lib/modules/gate';
import { checkLimit } from '@/lib/usage/middleware';
import { db } from '@/drizzle/db';
import { documents, documentFolders } from '@/drizzle/schema/documents';
import { eq, and, desc, isNull, sql, type SQL } from 'drizzle-orm';
import { getSignedPutUrl } from '@/lib/storage/s3';
import { withStorageDeletePending, removeDocumentObject, retryPendingDocumentDeletes } from '@/lib/storage/document-delete';
import { getS3Config } from '@/lib/storage/s3-config';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { documentCreateBodySchema } from '@/lib/api/schemas/api-b-1';
import { randomUUID } from 'crypto';
import { withApiRoute } from '@/lib/api/with-api-route';
import { apiFail } from '@/lib/api/api-envelope';
import { stripTenantId, stripTenantIdMany } from '@/lib/api/strip-tenant-id';

// H-C: upload validation, mirroring app/api/tenant/documents/upload-url.
// Allowlist (not blocklist): anything not listed is rejected, preventing stored
// XSS via text/html, script-bearing SVG, executables, etc.
const MAX_FILE_BYTES = Number(process.env['DOCUMENT_MAX_BYTES'] ?? 100 * 1024 * 1024); // 100 MB
const ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'image/png', 'image/jpeg', 'image/webp', 'image/gif',
  'text/plain', 'text/csv', 'application/json', 'application/zip',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.ms-excel', 'application/msword',
]);
const BLOCKED_EXTENSIONS = new Set([
  '.html', '.htm', '.svg', '.xhtml', '.exe', '.dll', '.bat', '.cmd',
  '.sh', '.ps1', '.js', '.mjs', '.php', '.jsp', '.asp', '.aspx', '.war',
]);

function extractExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  if (dot < 0 || dot === name.length - 1) return '';
  const ext = name.slice(dot).toLowerCase();
  if (!/^\.[a-z0-9]{1,12}$/.test(ext)) return '';
  return ext;
}

export const GET = withApiRoute(async (req: NextRequest) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    // #3402 — role gate on the catalog/document surface, checked before any DB work.
    const denied = requirePerm(ctx, 'documents.view');
    if (denied) return denied;

    const moduleGate = await requireModule(ctx.tenantId, 'core-crm', ctx.isSuperAdmin);
    if (moduleGate) return moduleGate;

    const { searchParams } = new URL(req.url);
    const entityType = searchParams.get('entityType');
    const entityId = searchParams.get('entityId');
    const folderId = searchParams.get('folderId');

    // Pagination (#1324): bounded page size so the response can never be unbounded.
    const page = Math.max(1, Number.parseInt(searchParams.get('page') ?? '', 10) || 1);
    const limit = Math.min(Math.max(1, Number.parseInt(searchParams.get('limit') ?? '', 10) || 50), 200);

 
 
    // #2785 — the DELETE in this file tombstones (`deletedAt`), it does not remove, and
    // every other reader of `documents` filters: `documents/[id]` GET/DELETE (:40, :88)
    // and `lib/esignature-internal.ts:98`. This list did not, so a deleted document
    // stayed in the page, stayed in `total` (same array), and 404s when clicked. Both
    // queries below share this array, so one term covers the page and the count.
    const filters: SQL[] = [eq(documents.tenantId, ctx.tenantId), isNull(documents.deletedAt)];

    if (entityType) filters.push(eq(documents.entityType, entityType));
    if (entityId) filters.push(eq(documents.entityId, entityId));
    if (folderId) {
      filters.push(eq(documents.folderId, folderId));
    } else if (!entityType) {
      filters.push(isNull(documents.folderId));
    }

    const [countRow] = await db
      .select({ total: sql<number>`count(*)::int` })
      .from(documents)
      .where(and(...filters));

    const docs = await db
      .select()
      .from(documents)
      .where(and(...filters))
      .orderBy(desc(documents.createdAt))
      .limit(limit)
      .offset((page - 1) * limit);

    // Also get folders at the same level
 
 
    const folderFilters: SQL[] = [eq(documentFolders.tenantId, ctx.tenantId)];
    if (folderId) {
      folderFilters.push(eq(documentFolders.parentId, folderId));
    } else {
      folderFilters.push(isNull(documentFolders.parentId));
    }

    const folders = await db
      .select()
      .from(documentFolders)
      .where(and(...folderFilters))
      .orderBy(desc(documentFolders.createdAt));

    return NextResponse.json({ data: { documents: stripTenantIdMany(docs), folders: stripTenantIdMany(folders) }, page, limit, total: Number(countRow?.total ?? 0) });
 
 
  } catch (err) { return apiError(err); }
});

export const POST = withApiRoute(async (req: NextRequest) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    // #3402 — role gate on the catalog/document surface, checked before any DB work.
    const denied = requirePerm(ctx, 'documents.manage');
    if (denied) return denied;

    const moduleGate = await requireModule(ctx.tenantId, 'core-crm', ctx.isSuperAdmin);
    if (moduleGate) return moduleGate;

    const parsed = validateBody(documentCreateBodySchema, await readJsonBody(req));
    if (parsed instanceof NextResponse) return parsed;
    const { name, mimeType, sizeBytes, folderId, entityType, entityId, createFolder } = parsed.data;

    // Handle folder creation
    if (createFolder) {
      if (!name) {
        return NextResponse.json(apiFail('FOLDER_NAME_REQUIRED', 'name is required for folder creation'), { status: 400 });
      }

      const [folder] = await db.insert(documentFolders).values({
        tenantId: ctx.tenantId,
        name,
        parentId: folderId || null,
      }).returning();

      return NextResponse.json({ data: { folder: stripTenantId(folder) } }, { status: 201 });
    }

    // Handle document upload - generate presigned URL
    if (!name || !mimeType || !sizeBytes) {
      return NextResponse.json(
        apiFail('UPLOAD_FIELDS_REQUIRED', 'name, mimeType, and sizeBytes are required'),
        { status: 400 }
      );
    }

    // H-C: reject oversized / disallowed content types and dangerous
    // extensions so an attacker can't stage stored XSS (text/html, SVG) or
    // upload executables that later download inline via the signed URL.
    if (typeof sizeBytes !== 'number' || sizeBytes <= 0) {
      return NextResponse.json(apiFail('INVALID_SIZE_BYTES', 'sizeBytes must be a positive number'), { status: 400 });
    }
    if (sizeBytes > MAX_FILE_BYTES) {
      return NextResponse.json(
        apiFail('FILE_TOO_LARGE', `File exceeds maximum size of ${Math.round(MAX_FILE_BYTES / 1024 / 1024)} MB`, { limit_bytes: MAX_FILE_BYTES }),
        { status: 413 },
      );
    }
    if (typeof mimeType !== 'string' || !ALLOWED_MIME_TYPES.has(mimeType.toLowerCase())) {
      return NextResponse.json(
        apiFail('UNSUPPORTED_FILE_TYPE', `File type ${mimeType} is not allowed. Permitted: documents, images, archives.`),
        { status: 415 },
      );
    }
    const ext = extractExtension(String(name));
    if (BLOCKED_EXTENSIONS.has(ext)) {
      return NextResponse.json(
        apiFail('BLOCKED_FILE_EXTENSION', 'This file extension is not allowed for security reasons'),
        { status: 415 },
      );
    }

    // #2432: the plan's `max_storage_gb` was configured and displayed but never
    // measured or checked, so a 1 GB workspace could upload unlimited 100 MB
    // objects. This is the byte-creating path (the folder branch above writes no
    // file row), so it is where the quota belongs. Records a violation + alerts
    // the owner either way; only blocks when USAGE_LIMITS=on.
    const overStorage = await checkLimit(ctx, 'storageGb');
    if (overStorage) return overStorage;

    // H-D: use the app's unified S3 config + user-files bucket so uploads and
    // the download route (lib/storage/s3.getSignedUrl) hit the SAME bucket.
    // The previous code uploaded to S3_DOCUMENTS_BUCKET via a separate client,
    // while downloads signed against getS3Config()'s bucket — so downloads
    // never resolved.
    const cfg = getS3Config();
    if (!cfg.configured || !cfg.bucket) {
      return NextResponse.json(apiFail('STORAGE_NOT_CONFIGURED', 'Document storage is not configured'), { status: 503 });
    }
    const bucket = cfg.bucket;
    // UUID-prefixed, tenant-scoped, extension-preserving key (collision-free).
    const s3Key = `documents/${ctx.tenantId}/${randomUUID()}${ext}`;

    let uploadUrl: string;
    try {
      uploadUrl = await getSignedPutUrl({
        key: s3Key,
        contentType: mimeType,
        contentLengthBytes: sizeBytes,
        expiresInSeconds: 3600,
        bucket,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not sign upload URL';
      await logError({ error: err, context: 'tenant/documents POST sign URL', requestMethod: 'POST' });
      return NextResponse.json(apiFail('UPLOAD_URL_SIGN_FAILED', msg), { status: 502 });
    }

    // Store document metadata
    // #3297: `sizeBytes` here is the client's claim, made before any byte moved, and
    // `max_storage_gb` is summed from this column. The row is corrected against the
    // object by `POST /api/tenant/documents/[id]/verify` once the PUT lands — every
    // uploader of a presigned URL has to call it, or the meter keeps reporting the
    // claim (`tests/unit/upload-presign-settle-screen-3297.test.ts` enforces that).
    const [doc] = await db.insert(documents).values({
      tenantId: ctx.tenantId,
      name,
      mimeType,
      sizeBytes,
      s3Key,
      s3Bucket: bucket,
      folderId: folderId || null,
      entityType: entityType || null,
      entityId: entityId || null,
      uploadedBy: ctx.userId,
    }).returning();

    return NextResponse.json({
      data: { document: stripTenantId(doc), uploadUrl },
    }, { status: 201 });
 
 
  } catch (err) { return apiError(err); }
});

export const DELETE = withApiRoute(async (req: NextRequest) => {
  try {
  const limited = await rateLimitMutating(req, 'documents', 'delete');
  if (limited) return limited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    // #3402 — role gate on the catalog/document surface, checked before any DB work.
    const denied = requirePerm(ctx, 'documents.manage');
    if (denied) return denied;

    const moduleGate = await requireModule(ctx.tenantId, 'core-crm', ctx.isSuperAdmin);
    if (moduleGate) return moduleGate;

    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id');

    if (!id) {
      return NextResponse.json(apiFail('DOCUMENT_ID_REQUIRED', 'id query parameter is required'), { status: 400 });
    }

    // Tombstone a live row and mark its object for deletion (finder2 #7). The
    // object goes after this write commits; see lib/storage/document-delete.ts.
    const [deleted] = await db.update(documents)
      .set({ deletedAt: new Date(), updatedAt: new Date(), metadata: withStorageDeletePending() })
      .where(and(eq(documents.id, id), eq(documents.tenantId, ctx.tenantId), isNull(documents.deletedAt)))
      .returning({ id: documents.id, s3Key: documents.s3Key, s3Bucket: documents.s3Bucket });

    if (!deleted) {
      return NextResponse.json(apiFail('DOCUMENT_NOT_FOUND', 'Document not found'), { status: 404 });
    }

    await removeDocumentObject(db, ctx.tenantId, deleted);
    await retryPendingDocumentDeletes(db, ctx.tenantId);

    return NextResponse.json({ data: { id, deleted: true } });
 
 
  } catch (err) { return apiError(err); }
});
