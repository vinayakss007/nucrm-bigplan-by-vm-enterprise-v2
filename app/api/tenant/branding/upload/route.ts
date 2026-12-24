/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * POST /api/tenant/branding/upload — multipart logo/favicon upload.
 *
 * Accepts `file` + `kind` (`logo` | `favicon`), validates raster image magic
 * bytes (SVG is refused to avoid stored XSS), stores under uploads/branding,
 * and returns a public URL the settings form persists with the workspace.
 */
import { NextRequest, NextResponse } from 'next/server';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { requireAuth, can } from '@/lib/auth/middleware';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { withApiRoute } from '@/lib/api/with-api-route';
import { apiError } from '@/lib/api-error';
import {
  BRANDING_EXTENSION,
  BRANDING_MAX_BYTES,
  brandingUploadRoot,
  detectBrandingImageMime,
  isSafeTenantSegment,
} from '@/lib/storage/branding-upload';

export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const limited = await rateLimitMutating(request, 'branding', 'post');
    if (limited) return limited;

    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    if (!can(ctx, 'settings.manage')) return NextResponse.json({ error: 'Permission denied' }, { status: 403 });

    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return NextResponse.json({ error: 'Invalid form data' }, { status: 400 });
    }

    const kind = form.get('kind');
    if (kind !== 'logo' && kind !== 'favicon') {
      return NextResponse.json({ error: 'kind must be logo or favicon' }, { status: 400 });
    }

    const file = form.get('file');
    if (!file || typeof file === 'string' || typeof (file as Blob).arrayBuffer !== 'function') {
      return NextResponse.json({ error: 'No file provided' }, { status: 400 });
    }
    const blob = file as Blob;
    if (blob.size <= 0) return NextResponse.json({ error: 'File is empty' }, { status: 400 });
    if (blob.size > BRANDING_MAX_BYTES) {
      return NextResponse.json({ error: 'Image too large (max 2 MB)' }, { status: 413 });
    }

    const buffer = Buffer.from(await blob.arrayBuffer());
    const mime = detectBrandingImageMime(buffer);
    if (!mime) {
      return NextResponse.json({ error: 'Only PNG, JPEG, GIF or WebP images are allowed' }, { status: 415 });
    }
    if (!isSafeTenantSegment(ctx.tenantId)) {
      return NextResponse.json({ error: 'Invalid workspace' }, { status: 400 });
    }

    const filename = `${randomBytes(16).toString('hex')}.${BRANDING_EXTENSION[mime]}`;
    const dir = join(brandingUploadRoot(), ctx.tenantId);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, filename), buffer);

    return NextResponse.json({
      data: {
        url: `/api/public/branding/${ctx.tenantId}/${filename}`,
        kind,
        mime_type: mime,
        size: buffer.length,
      },
    }, { status: 201 });
  } catch (err) {
    return apiError(err);
  }
});
