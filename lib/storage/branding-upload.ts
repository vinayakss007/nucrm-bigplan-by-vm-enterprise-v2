/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { join, resolve } from 'node:path';

/** Maximum size of a logo/favicon upload (2 MB). */
export const BRANDING_MAX_BYTES = 2 * 1024 * 1024;

export type BrandingImageMime = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';

export const BRANDING_EXTENSION: Record<BrandingImageMime, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
};

export const BRANDING_MIME_BY_EXT: Record<string, BrandingImageMime> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
};

const TENANT_SEGMENT_RE = /^[A-Za-z0-9-]{1,64}$/;
const STORED_FILE_RE = /^[a-f0-9]{32}\.([a-z0-9]+)$/;

export function isSafeTenantSegment(tenantId: string): boolean {
  return TENANT_SEGMENT_RE.test(tenantId);
}

/**
 * Branding images are written to local disk when object storage is unavailable.
 * The path is resolved against the running app's cwd and documented by the
 * pre-existing `uploads/backups` route pattern.
 */
export function brandingUploadRoot(): string {
  return join(process.cwd(), 'uploads', 'branding');
}

/**
 * Sniff raster image magic bytes. SVG is intentionally not accepted: an
 * uploaded SVG served inline is a stored-XSS vector.
 */
export function detectBrandingImageMime(buf: Buffer): BrandingImageMime | null {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47
    && buf[4] === 0x0D && buf[5] === 0x0A && buf[6] === 0x1A && buf[7] === 0x0A) {
    return 'image/png';
  }
  if (buf.length >= 3 && buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) {
    return 'image/jpeg';
  }
  if (buf.length >= 6) {
    const gif = buf.toString('ascii', 0, 6);
    if (gif === 'GIF87a' || gif === 'GIF89a') return 'image/gif';
  }
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    return 'image/webp';
  }
  return null;
}

/** Resolve a persisted branding file, refusing traversal and unknown names. */
export function resolveStoredBrandingFile(tenantId: string, file: string): { path: string; mime: BrandingImageMime } | null {
  if (!isSafeTenantSegment(tenantId)) return null;
  const match = STORED_FILE_RE.exec(file);
  if (!match) return null;
  const mime = BRANDING_MIME_BY_EXT[match[1]!];
  if (!mime) return null;
  const root = resolve(brandingUploadRoot());
  const path = resolve(root, tenantId, file);
  if (!path.startsWith(root + '/') && !path.startsWith(root + '\\')) return null;
  return { path, mime };
}
