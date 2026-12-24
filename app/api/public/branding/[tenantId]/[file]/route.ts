/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * GET /api/public/branding/[tenantId]/[file] — serve uploaded logo/favicon.
 *
 * Public because branding appears on portal, forms and signing pages before a
 * session exists. Only the exact generated filenames are served; magic bytes
 * were checked at upload time and responses carry nosniff.
 */
import { NextRequest, NextResponse } from 'next/server';
import { readFile } from 'node:fs/promises';
import { resolveStoredBrandingFile } from '@/lib/storage/branding-upload';
import { apiFail } from '@/lib/api/api-envelope';

export const dynamic = 'force-dynamic';

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ tenantId: string; file: string }> },
) {
  const { tenantId, file } = await context.params;
  const target = resolveStoredBrandingFile(tenantId, file);
  if (!target) return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });

  try {
    const bytes = await readFile(target.path);
    return new NextResponse(new Uint8Array(bytes), {
      status: 200,
      headers: {
        'Content-Type': target.mime,
        'Content-Length': String(bytes.byteLength),
        'Cache-Control': 'public, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch {
    return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });
  }
}
