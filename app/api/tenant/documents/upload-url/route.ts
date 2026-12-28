/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * POST /api/tenant/documents/upload-url
 *
 * Step 1 of the two-step direct-upload flow:
 *   1. Client POSTs { name, mime_type, size_bytes } here; server returns a
 *      presigned PUT URL plus the storage key it expects.
 *   2. Browser PUTs the bytes directly to S3 with that URL.
 *   3. Client POSTs { name, storage_key, mime_type, size_bytes } to
 *      /api/tenant/documents to create the metadata row.
 *
 * This route does NOT write to the database — only the metadata POST
 * does — so a failed/aborted upload leaves no orphan rows. Orphan S3
 * objects are cheap and can be swept later if the prefix grows.
 */
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { checkLimit } from '@/lib/usage/middleware';
import { getSignedPutUrl } from '@/lib/storage/s3';
import { getS3Config } from '@/lib/storage/s3-config';
import { randomUUID } from 'crypto';
import { z } from 'zod';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { withApiRoute } from '@/lib/api/with-api-route';
import { apiFail } from '@/lib/api/api-envelope';
import { logError } from '@/lib/errors-server';

const uploadUrlSchema = z.object({
  name: z.string().min(1, 'name is required'),
  mime_type: z.string().min(1, 'mime_type is required'),
  size_bytes: z.number().positive('size_bytes must be a positive integer'),
});

const MAX_FILE_BYTES = Number(process.env['DOCUMENT_MAX_BYTES'] ?? 100 * 1024 * 1024); // 100 MB default

// Allowlist (not blocklist): anything not listed is rejected. Prevents
// stored XSS via text/html, script-bearing SVG, executables, etc. (#1162)
const ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'text/plain',
  'text/csv',
  'application/json',
  'application/zip',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.ms-excel',
  'application/msword',
]);

// Extensions that must never be uploaded regardless of claimed MIME type
const BLOCKED_EXTENSIONS = new Set([
  '.html', '.htm', '.svg', '.xhtml', '.exe', '.dll', '.bat', '.cmd',
  '.sh', '.ps1', '.js', '.mjs', '.php', '.jsp', '.asp', '.aspx', '.war',
]);

export const POST = withApiRoute(async (request: NextRequest) => {
  const ctx = await requireAuth(request);
  if (ctx instanceof NextResponse) return ctx;
  // #3402 — role gate on the catalog/document surface, checked before any DB work.
  const denied = requirePerm(ctx, 'documents.manage');
  if (denied) return denied;

  let raw;
  try {
    const rateLimited = await rateLimitMutating(request, 'documents', 'post');
    if (rateLimited) return rateLimited; raw = await readJsonBody(request); } catch { return NextResponse.json(apiFail('INVALID_JSON_BODY', 'Invalid JSON body'), { status: 400 }); }
  const parsed = validateBody(uploadUrlSchema, raw);
  if (parsed instanceof NextResponse) return parsed;
  const { name: nameRaw, mime_type: mimeType, size_bytes: sizeBytes } = parsed.data;
  const name = nameRaw.trim();

  if (sizeBytes > MAX_FILE_BYTES) {
    return NextResponse.json(
      apiFail('FILE_TOO_LARGE', `File exceeds maximum size of ${Math.round(MAX_FILE_BYTES / 1024 / 1024)} MB`, { limit_bytes: MAX_FILE_BYTES }),
      { status: 413 },
    );
  }
  if (!ALLOWED_MIME_TYPES.has(mimeType.toLowerCase())) {
    return NextResponse.json(
      apiFail('UNSUPPORTED_FILE_TYPE', `File type ${mimeType} is not allowed. Permitted: documents, images, archives.`),
      { status: 415 },
    );
  }

  const ext = extractExtension(name);
  if (BLOCKED_EXTENSIONS.has(ext)) {
    return NextResponse.json(
      apiFail('BLOCKED_FILE_EXTENSION', 'This file extension is not allowed for security reasons'),
      { status: 415 },
    );
  }

  // #2432: this route writes no row, but it hands out the PUT that puts bytes in
  // the bucket, so an over-quota workspace must not be able to stage an upload
  // here only to have POST /api/tenant/documents reject it afterwards.
  const overStorage = await checkLimit(ctx, 'storageGb');
  if (overStorage) return overStorage;

  // Build a tenant-scoped storage key. Including the original extension
  // helps S3 console previews; the UUID prefix keeps keys collision-free.
  const storageKey = `documents/${ctx.tenantId}/${randomUUID()}${ext}`;

  // Customer files belong in the user-files bucket (S3_BUCKET), the same one POST /documents and the
  // download route use. lib/storage/s3 defaults to the BACKUP bucket, so omitting this put customer
  // documents next to database dumps (and under any backup retention/lifecycle rule).
  const cfg = getS3Config();
  if (!cfg.configured || !cfg.bucket) {
    return NextResponse.json(apiFail('STORAGE_NOT_CONFIGURED', 'Document storage is not configured'), { status: 503 });
  }

  let url: string;
  try {
    url = await getSignedPutUrl({
      key: storageKey,
      contentType: mimeType,
      contentLengthBytes: sizeBytes,
      expiresInSeconds: 600,
      bucket: cfg.bucket,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Could not sign upload URL';
    await logError({ error: err, context: 'tenant/documents/upload-url sign URL' });
    return NextResponse.json(apiFail('UPLOAD_URL_SIGN_FAILED', msg), { status: 502 });
  }

  return NextResponse.json({
    upload_url: url,
    storage_key: storageKey,
    bucket: cfg.bucket,
    expires_in_seconds: 600,
    required_headers: {
      'Content-Type': mimeType,
    },
  });
});

function extractExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  if (dot < 0 || dot === name.length - 1) return '';
  const ext = name.slice(dot).toLowerCase();
  // Reject anything weird in the extension (querystrings etc.)
  if (!/^\.[a-z0-9]{1,12}$/.test(ext)) return '';
  return ext;
}
