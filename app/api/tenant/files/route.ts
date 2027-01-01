/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * File Attachments API
 * POST /api/tenant/files  (multipart/form-data) — upload to S3
 * GET  /api/tenant/files?id=... — presigned download URL
 * GET  /api/tenant/files?resource_type=...&resource_id=... — list attachments
 * DELETE /api/tenant/files?id=... — delete from S3 + DB
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { checkLimit } from '@/lib/usage/middleware';
import { db } from '@/drizzle/db';
import { fileAttachments, tenants, plans, users } from '@/drizzle/schema';
import { eq, and, desc, sql } from 'drizzle-orm';
import { logAudit } from '@/lib/audit';
import { extname } from 'path';
import { randomBytes } from 'crypto';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { getS3Config, isS3Configured } from '@/lib/storage/s3-config';
import { ensureBucket } from '@/lib/storage/ensure-bucket';
import { s3ClientOptions } from '@/lib/storage/s3-client';
import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { logError } from '@/lib/errors-server';
import { withApiRoute } from '@/lib/api/with-api-route';
import { apiFail } from '@/lib/api/api-envelope';
import { validateBody } from '@/lib/api/validate';
import { fileUploadFieldsSchema, FILE_RESOURCE_TYPES } from '@/lib/api/schemas/api-b-1';
import { canEditAttachmentParent, canSeeAttachmentParent } from './parent-access';

function getS3Client() {
  const cfg = getS3Config();
  const bucket = cfg.bucket || 'nucrm-files';
  return {
    client: new S3Client(s3ClientOptions(cfg)),
    bucket,
    cfg,
  };
}

async function s3Upload(data: Buffer, key: string, contentType: string) {
  const { client, bucket, cfg } = getS3Client();
  await ensureBucket(bucket, cfg, client);
  await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: data, ContentType: contentType }));
}

async function s3SignedUrl(key: string, expiresIn: number) {
  const { client, bucket } = getS3Client();
  const { getSignedUrl } = await import('@aws-sdk/s3-request-presigner');
  return getSignedUrl(client, new GetObjectCommand({ Bucket: bucket, Key: key }), { expiresIn });
}

async function s3Delete(key: string) {
  const { client, bucket } = getS3Client();
  await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
}

// #M2: SVG is intentionally NOT allowed. SVGs can embed inline <script> and
// on-* event handlers, so an uploaded .svg served inline is a stored-XSS
// vector. The newer documents/upload-url route already blocks SVG; this keeps
// the two upload paths consistent. Raster images + documents only.
const ALLOWED_TYPES = new Set([
  'image/jpeg','image/png','image/gif','image/webp',
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'text/plain','text/csv',
]);

const EXT_MIME_MAP: Record<string, string> = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp',
  '.pdf': 'application/pdf',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.txt': 'text/plain', '.csv': 'text/csv',
};

function detectMimeFromBuffer(buf: Buffer): string | null {
  const head = buf.subarray(0, 8);
  if (head[0] === 0xFF && head[1] === 0xD8 && head[2] === 0xFF) return 'image/jpeg';
  if (head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4E && head[3] === 0x47) return 'image/png';
  if (head[0] === 0x47 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x38) return 'image/gif';
  if (head[0] === 0x52 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x46 &&
      head[8] === 0x57 && head[9] === 0x45 && head[10] === 0x42 && head[11] === 0x50) return 'image/webp';
  if (head[0] === 0x25 && head[1] === 0x50 && head[2] === 0x44 && head[3] === 0x46) return 'application/pdf';
  if (head[0] === 0x50 && head[1] === 0x4B && head[2] === 0x03 && head[3] === 0x04) return 'application/zip';
  if (head[0] === 0xD0 && head[1] === 0xCF && head[2] === 0x11 && head[3] === 0xE0) return 'application/msword';
  if (buf.length > 0) {
    let isText = true;
    for (let i = 0; i < Math.min(buf.length, 512); i++) {
      if (buf[i] === 0) { isText = false; break; }
    }
    if (isText) return 'text/plain';
  }
  return null;
}

const MAX_FILE_SIZE = 25 * 1024 * 1024;
const RESOURCE_TYPES: readonly string[] = FILE_RESOURCE_TYPES;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const GET = withApiRoute(async (req: NextRequest) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    // finder2 #10: reading attachments needs documents.view, and each file is
    // only as visible as its parent record (./parent-access.ts). A parent the
    // caller cannot see answers 404, like the parent's own detail route.
    const denied = requirePerm(ctx, 'documents.view');
    if (denied) return denied;
    const { searchParams } = new URL(req.url);

    const id = searchParams.get('id');
    if (id) {
      if (!UUID_RE.test(id)) return NextResponse.json(apiFail('BAD_REQUEST', 'Invalid id format'), { status: 400 });

      const file = await db.query.fileAttachments.findFirst({
        where: and(eq(fileAttachments.id, id), eq(fileAttachments.tenantId, ctx.tenantId)),
      });
      if (!file || !(await canSeeAttachmentParent(db, ctx, file.entityType, file.entityId))) {
        return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });
      }

      if (!isS3Configured()) {
        return NextResponse.json(apiFail('SERVICE_UNAVAILABLE', 'S3 storage not configured'), { status: 503 });
      }

      const url = await s3SignedUrl(file.filePath, 3600);
      return NextResponse.json({ data: { url, expires_in: 3600, mime_type: file.mimeType, file_name: file.fileName } });
    }

    const resource_type = searchParams.get('resource_type');
    const resource_id   = searchParams.get('resource_id');
    if (!resource_type || !resource_id) return NextResponse.json(apiFail('BAD_REQUEST', 'resource_type and resource_id required'), { status: 400 });
    if (!UUID_RE.test(resource_id)) return NextResponse.json(apiFail('BAD_REQUEST', 'Invalid resource_id format'), { status: 400 });
    if (!(await canSeeAttachmentParent(db, ctx, resource_type, resource_id))) {
      return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });
    }

    const files = await db
      .select({
        id: fileAttachments.id,
        filename: fileAttachments.fileName,
        original_name: fileAttachments.fileName,
        mime_type: fileAttachments.mimeType,
        size_bytes: fileAttachments.fileSize,
        created_at: fileAttachments.createdAt,
        uploaded_by_name: users.fullName
      })
      .from(fileAttachments)
      .leftJoin(users, eq(users.id, fileAttachments.uploadedBy))
      .where(and(
        eq(fileAttachments.tenantId, ctx.tenantId),
        eq(fileAttachments.entityType, resource_type),
        eq(fileAttachments.entityId, resource_id)
      ))
      .orderBy(desc(fileAttachments.createdAt));

    return NextResponse.json({ data: files });

  } catch (err) {
    await logError({ error: err, context: 'files GET', requestMethod: 'GET' });
    return NextResponse.json(apiFail('INTERNAL_ERROR', 'Internal server error'), { status: 500 });
  }
});

export const POST = withApiRoute(async (req: NextRequest) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    const denied = requirePerm(ctx, 'documents.manage');
    if (denied) return denied;

    if (!isS3Configured()) {
      return NextResponse.json(apiFail('SERVICE_UNAVAILABLE', 'S3 storage not configured'), { status: 503 });
    }

    let formData: FormData;
    try {
      formData = await req.formData();
    } catch {
      return NextResponse.json(apiFail('BAD_REQUEST', 'Expected a multipart/form-data body'), { status: 400 });
    }
    const fileEntry = formData.get('file');
    const file = fileEntry instanceof File ? fileEntry : null;

    if (!file) return NextResponse.json(apiFail('BAD_REQUEST', 'No file provided'), { status: 400 });
    const rawType = formData.get('resource_type');
    if (typeof rawType !== 'string' || !RESOURCE_TYPES.includes(rawType)) {
      return NextResponse.json(apiFail('BAD_REQUEST', `resource_type must be one of: ${RESOURCE_TYPES.join(', ')}`), { status: 400 });
    }
    const rawId = formData.get('resource_id');
    if (typeof rawId !== 'string' || !rawId) return NextResponse.json(apiFail('BAD_REQUEST', 'resource_id required'), { status: 400 });
    // #5308: the text fields go through the shared schema too (enum + UUID).
    const fields = validateBody(fileUploadFieldsSchema, { resource_type: rawType, resource_id: rawId });
    if (fields instanceof NextResponse) return fields;
    const { resource_type, resource_id } = fields.data;
    // #5403: attaching a file changes the parent record, so the caller needs
    // the parent's edit rule too (./parent-access.ts). A parent the caller
    // cannot edit answers 404, like the parent's own PATCH route.
    if (!(await canEditAttachmentParent(db, ctx, resource_type, resource_id))) {
      return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });
    }
    if (file.size > MAX_FILE_SIZE) return NextResponse.json(apiFail('PAYLOAD_TOO_LARGE', 'File too large (max 25 MB)'), { status: 413 });

    // #2432: MAX_FILE_SIZE is a per-file cap shared by every workspace; the
    // tenant's own `max_storage_gb` was never consulted, so "1 GB" plans could
    // attach files without limit. file_attachments is one of the two tables the
    // storage meter sums, so this is the gate that makes the plan real.
    const overStorage = await checkLimit(ctx, 'storageGb');
    if (overStorage) return overStorage;

    const bytes = await file.arrayBuffer();
    const buffer = Buffer.from(bytes);

    const ext = extname(file.name).toLowerCase();
    const detectedMime = detectMimeFromBuffer(buffer);
    const extensionMime = EXT_MIME_MAP[ext];

    let finalMime: string | null = detectedMime;
    if (detectedMime === 'application/zip' && extensionMime) finalMime = extensionMime;
    if (!finalMime && extensionMime) finalMime = extensionMime;

    if (!finalMime || !ALLOWED_TYPES.has(finalMime)) {
      return NextResponse.json(apiFail('UNSUPPORTED_MEDIA_TYPE', 'File type not allowed', { detected: finalMime || 'unknown' }), { status: 415 });
    }

    const DANGEROUS_EXTS = new Set(['.exe','.bat','.cmd','.com','.msi','.scr','.pif','.vbs','.js','.ws','.wsf','.ps1','.sh','.bash','.csh','.ksh','.rb','.py','.pl','.php','.jsp','.asp','.aspx','.jar','.class','.war','.ear','.dll','.so','.dylib','.bin']);
    if (DANGEROUS_EXTS.has(ext)) {
      return NextResponse.json(apiFail('UNSUPPORTED_MEDIA_TYPE', 'File extension not allowed'), { status: 415 });
    }

    const [tenantWithPlan] = await db
      .select({
        storageUsedBytes: tenants.storageUsedBytes,
        maxStorageGb: plans.maxStorageGb
      })
      .from(tenants)
      .innerJoin(plans, eq(plans.id, tenants.planId))
      .where(eq(tenants.id, ctx.tenantId))
      .limit(1);

    const usedGb = (Number(tenantWithPlan?.storageUsedBytes) ?? 0) / (1024 ** 3);
    const maxGb = Number(tenantWithPlan?.maxStorageGb) ?? 0;
    if (tenantWithPlan && maxGb > 0 && usedGb >= maxGb) {
      return NextResponse.json(apiFail('FORBIDDEN', `Storage limit (${maxGb} GB) reached. Upgrade your plan.`), { status: 403 });
    }

    const s3Key = `${ctx.tenantId}/${resource_type}/${resource_id}/${randomBytes(16).toString('hex')}${ext || '.bin'}`;
    await s3Upload(buffer, s3Key, finalMime);

    const attachment = await db.transaction(async (tx) => {
      const [newAttachment] = await tx.insert(fileAttachments)
        .values({
          tenantId: ctx.tenantId,
          uploadedBy: ctx.userId,
          entityType: resource_type,
          entityId: resource_id,
          fileName: file.name.slice(0, 255),
          filePath: s3Key,
          fileSize: file.size,
          mimeType: finalMime,
        })
        .returning();

      if (!newAttachment) throw new Error('Failed to create file attachment record');

      await tx.update(tenants)
        .set({ storageUsedBytes: sql`${tenants.storageUsedBytes} + ${file.size}` })
        .where(eq(tenants.id, ctx.tenantId));

      return newAttachment;
    });

    await logAudit({
      tenantId: ctx.tenantId, userId: ctx.userId,
      action: 'upload', entityType: 'file', entityId: attachment.id,
      newData: { original_name: file.name, size: file.size, resource_type, resource_id },
    });

    // #5061: the row carries `tenantId` and the storage key (which is prefixed with the tenant id).
    const { tenantId: _tenantId, filePath: _filePath, ...safeAttachment } = attachment;
    return NextResponse.json({ data: safeAttachment }, { status: 201 });

  } catch (err) {
    await logError({ error: err, context: 'files POST', requestMethod: 'POST' });
    return NextResponse.json(apiFail('INTERNAL_ERROR', 'Internal server error'), { status: 500 });
  }
});

export const DELETE = withApiRoute(async (req: NextRequest) => {
  try {
    const limited = await rateLimitMutating(req, 'documents', 'delete');
    if (limited) return limited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    const denied = requirePerm(ctx, 'documents.manage');
    if (denied) return denied;
    const id = new URL(req.url).searchParams.get('id');
    if (!id) return NextResponse.json(apiFail('BAD_REQUEST', 'id required'), { status: 400 });
    if (!UUID_RE.test(id)) return NextResponse.json(apiFail('BAD_REQUEST', 'Invalid id format'), { status: 400 });

    const file = await db.query.fileAttachments.findFirst({
      where: and(eq(fileAttachments.id, id), eq(fileAttachments.tenantId, ctx.tenantId))
    });

    // #5403: deleting needs the parent's edit rule, checked before the object goes.
    if (!file || !(await canEditAttachmentParent(db, ctx, file.entityType, file.entityId))) {
      return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });
    }

    if (isS3Configured()) {
      try {
        await s3Delete(file.filePath);
      } catch (e) {
        await logError({ error: e, context: 'files DELETE S3 delete failed, continuing with DB cleanup', tenantId: ctx.tenantId, userId: ctx.userId, requestMethod: 'DELETE' });
      }
    }

    // #3194: this is a hard DELETE that used to name only the row id and ignore
    // whether it landed, so the counter half and the `{ ok: true }` claimed success
    // for a row this statement never removed. Postgres re-evaluates the WHERE under
    // the row lock, so the tenant the read above proved now lives in the clause too
    // (every sibling write in this family already says so — #2383/#3159/#3189), and
    // the delete is read back. The S3 object is already gone above — that half is
    // honestly irrecoverable — but the DB/counter half answers 404 rather than
    // reporting a removal it did not make.
    const deleted = await db.transaction(async (tx) => {
      const [removed] = await tx
        .delete(fileAttachments)
        .where(and(eq(fileAttachments.id, id), eq(fileAttachments.tenantId, ctx.tenantId)))
        .returning({ id: fileAttachments.id });
      if (!removed) return null;
      await tx.update(tenants)
        .set({ storageUsedBytes: sql`GREATEST(0, ${tenants.storageUsedBytes} - ${file.fileSize || 0})` })
        .where(eq(tenants.id, ctx.tenantId));
      return removed;
    });

    if (!deleted) return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });

    await logAudit({ tenantId: ctx.tenantId, userId: ctx.userId, action:'delete', entityType:'file', entityId: id });
    return NextResponse.json({ ok: true });

  } catch (err) {
    await logError({ error: err, context: 'files DELETE', requestMethod: 'DELETE' });
    return NextResponse.json(apiFail('INTERNAL_ERROR', 'Internal server error'), { status: 500 });
  }
});
