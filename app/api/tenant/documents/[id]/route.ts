/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * GET    /api/tenant/documents/[id]  — metadata + signed download URL
 * DELETE /api/tenant/documents/[id]  — soft-delete row + remove S3 object
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { documents } from '@/drizzle/schema';
import { eq, and, isNull } from 'drizzle-orm';
import { getSignedUrl } from '@/lib/storage/s3';
import { withStorageDeletePending, removeDocumentObject, retryPendingDocumentDeletes } from '@/lib/storage/document-delete';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { withApiRoute } from '@/lib/api/with-api-route';
import { apiFail } from '@/lib/api/api-envelope';
import { logError } from '@/lib/errors-server';

export const GET = withApiRoute(async (request: NextRequest,
  context: { params: Promise<{ id: string }> },) => {
  const ctx = await requireAuth(request);
  if (ctx instanceof NextResponse) return ctx;
  // #3402 — role gate on the catalog/document surface, checked before any DB work.
  const denied = requirePerm(ctx, 'documents.view');
  if (denied) return denied;

  const { id } = await context.params;

  const [row] = await db
    .select({
      id: documents.id,
      tenantId: documents.tenantId,
      name: documents.name,
      s3Key: documents.s3Key,
      s3Bucket: documents.s3Bucket,
      mimeType: documents.mimeType,
      sizeBytes: documents.sizeBytes,
      uploadedBy: documents.uploadedBy,
      createdAt: documents.createdAt,
    })
    .from(documents)
    .where(and(eq(documents.id, id), isNull(documents.deletedAt)))
    .limit(1);

  if (!row || row.tenantId !== ctx.tenantId) {
    return NextResponse.json(apiFail('DOCUMENT_NOT_FOUND', 'Not found'), { status: 404 });
  }

  let downloadUrl: string;
  try {
    // H-D: sign against the bucket the object was actually stored in
    // (getS3Config().bucket via the POST route), falling back to the default.
    downloadUrl = await getSignedUrl(row.s3Key, 600, row.s3Bucket || undefined);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Could not sign URL';
    await logError({ error: err, context: 'tenant/documents/[id] GET sign URL', requestMethod: 'GET' });
    return NextResponse.json(apiFail('DOWNLOAD_URL_SIGN_FAILED', msg), { status: 502 });
  }

  return NextResponse.json({
    data: {
      id: row.id,
      name: row.name,
      storage_key: row.s3Key,
      mime_type: row.mimeType,
      size_bytes: row.sizeBytes,
      uploaded_by: row.uploadedBy,
      created_at: row.createdAt,
      download_url: downloadUrl,
      download_url_expires_in_seconds: 600,
    },
  });
});

export const DELETE = withApiRoute(async (request: NextRequest,
  context: { params: Promise<{ id: string }> },) => {
  const limited = await rateLimitMutating(request, 'documents', 'delete');
  if (limited) return limited;
  const ctx = await requireAuth(request);
  if (ctx instanceof NextResponse) return ctx;
  // #3402 — role gate on the catalog/document surface, checked before any DB work.
  const denied = requirePerm(ctx, 'documents.manage');
  if (denied) return denied;

  const { id } = await context.params;

  // finder2 #7: tombstone first, with the object marked pending, and delete the
  // object only after that write has committed. The old order deleted the
  // object first and never retried a failure. A failed delete now stays
  // counted against the quota and is retried (lib/storage/document-delete.ts).
  const [row] = await db
    .update(documents)
    .set({ deletedAt: new Date(), updatedAt: new Date(), metadata: withStorageDeletePending() })
    .where(and(eq(documents.id, id), eq(documents.tenantId, ctx.tenantId), isNull(documents.deletedAt)))
    .returning({ id: documents.id, s3Key: documents.s3Key, s3Bucket: documents.s3Bucket });

  if (!row) {
    return NextResponse.json(apiFail('DOCUMENT_NOT_FOUND', 'Not found'), { status: 404 });
  }

  await removeDocumentObject(db, ctx.tenantId, row);
  await retryPendingDocumentDeletes(db, ctx.tenantId);

  return NextResponse.json({ ok: true });
});
