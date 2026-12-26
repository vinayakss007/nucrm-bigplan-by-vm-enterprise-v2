/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Regression coverage for the remaining settings audit batch:
 * - real branding upload persistence + magic-byte validation + public serving
 * - general settings subdomain reason/current handling and upload wiring
 * - workspace favicon read/write mapping
 * - legacy SSO update validation / soft delete and multi-provider UI
 * - AI provider key-presence normalization, mobile wrapping, cleanup/IP gates
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextRequest } from 'next/server';

const TENANT_ID = '10000000-0000-4000-8000-000000000001';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x00]);

const fsMock = vi.hoisted(() => ({
  mkdir: vi.fn(async () => undefined),
  writeFile: vi.fn(async () => undefined),
  readFile: vi.fn(async () => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
}));

const authMock = vi.hoisted(() => ({
  ctx: {
    tenantId: '10000000-0000-4000-8000-000000000001',
    userId: '20000000-0000-4000-8000-000000000001',
    isAdmin: true,
    isSuperAdmin: false,
    permissions: {} as Record<string, boolean>,
  },
  reset() {
    this.ctx = {
      tenantId: '10000000-0000-4000-8000-000000000001',
      userId: '20000000-0000-4000-8000-000000000001',
      isAdmin: true,
      isSuperAdmin: false,
      permissions: {},
    };
  },
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, ...fsMock };
});

vi.mock('@/lib/api/with-api-route', () => ({
  withApiRoute: <T,>(fn: T) => fn,
}));

vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: vi.fn(async () => authMock.ctx),
  can: vi.fn((ctx: { isAdmin?: boolean; isSuperAdmin?: boolean; permissions?: Record<string, boolean> }, perm: string) =>
    Boolean(ctx?.isAdmin || ctx?.isSuperAdmin || ctx?.permissions?.['all'] || ctx?.permissions?.[perm])),
}));

vi.mock('@/lib/api/mutating-rate-limit', () => ({
  rateLimitMutating: vi.fn(async () => null),
}));

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => null),
}));

import {
  detectBrandingImageMime,
  resolveStoredBrandingFile,
} from '@/lib/storage/branding-upload';
import { POST as uploadBranding } from '@/app/api/tenant/branding/upload/route';
import { GET as serveBranding } from '@/app/api/public/branding/[tenantId]/[file]/route';

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');

describe('branding storage helpers', () => {
  it('accepts raster image magic bytes and rejects SVG/other payloads', () => {
    expect(detectBrandingImageMime(PNG)).toBe('image/png');
    expect(detectBrandingImageMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(detectBrandingImageMime(Buffer.from('GIF89a......'))).toBe('image/gif');
    expect(detectBrandingImageMime(Buffer.from('RIFF\0\0\0\0WEBP'))).toBe('image/webp');
    expect(detectBrandingImageMime(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBeNull();
    expect(detectBrandingImageMime(Buffer.alloc(0))).toBeNull();
  });

  it('resolves only generated filenames inside uploads/branding/<tenant>', () => {
    const name = `${'a'.repeat(32)}.png`;
    const target = resolveStoredBrandingFile(TENANT_ID, name);
    expect(target).not.toBeNull();
    expect(target!.mime).toBe('image/png');
    expect(target!.path).toContain(join('uploads', 'branding', TENANT_ID, name));
    expect(resolveStoredBrandingFile(TENANT_ID, '../secret.png')).toBeNull();
    expect(resolveStoredBrandingFile('../other', name)).toBeNull();
    expect(resolveStoredBrandingFile(TENANT_ID, `${'a'.repeat(32)}.svg`)).toBeNull();
    expect(resolveStoredBrandingFile(TENANT_ID, 'logo.png')).toBeNull();
  });
});

describe('branding upload API', () => {
  beforeEach(() => {
    authMock.reset();
    fsMock.mkdir.mockClear();
    fsMock.writeFile.mockClear();
    fsMock.readFile.mockClear();
  });

  function uploadRequest(kind: string, name: string, type: string, bytes: Uint8Array): Request {
    const fd = new FormData();
    fd.append('file', new File([bytes], name, { type }));
    fd.append('kind', kind);
    return new Request('http://localhost/api/tenant/branding/upload', { method: 'POST', body: fd });
  }

  it('stores a valid PNG and returns the public URL', async () => {
    const res = await uploadBranding(
      uploadRequest('logo', 'logo.png', 'image/png', PNG) as unknown as NextRequest,
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.data.url).toMatch(new RegExp(`^/api/public/branding/${TENANT_ID}/[a-f0-9]{32}\\.png$`));
    expect(fsMock.mkdir).toHaveBeenCalledWith(expect.stringContaining(join('uploads', 'branding', TENANT_ID)), { recursive: true });
    expect(fsMock.writeFile).toHaveBeenCalledTimes(1);
  });

  it('rejects SVG (stored-XSS vector) and oversized uploads', async () => {
    const svg = await uploadBranding(
      uploadRequest('favicon', 'favicon.svg', 'image/svg+xml', Buffer.from('<svg></svg>')) as unknown as NextRequest,
    );
    expect(svg.status).toBe(415);
    expect((await svg.json()).ok).toBe(false);
    expect(fsMock.writeFile).not.toHaveBeenCalled();

    const huge = Buffer.alloc(2 * 1024 * 1024 + 1);
    PNG.copy(huge);
    const big = await uploadBranding(
      uploadRequest('logo', 'big.png', 'image/png', huge) as unknown as NextRequest,
    );
    expect(big.status).toBe(413);
    expect(fsMock.writeFile).not.toHaveBeenCalled();
  });

  it('requires settings.manage/admin', async () => {
    authMock.ctx.isAdmin = false;
    const res = await uploadBranding(
      uploadRequest('logo', 'logo.png', 'image/png', PNG) as unknown as NextRequest,
    );
    expect(res.status).toBe(403);
    expect(fsMock.writeFile).not.toHaveBeenCalled();
  });
});

describe('public branding serving route', () => {
  beforeEach(() => {
    fsMock.readFile.mockClear();
  });

  async function serve(tenantId: string, file: string) {
    return serveBranding(
      new Request('http://localhost/api/public/branding') as unknown as NextRequest,
      { params: Promise.resolve({ tenantId, file }) },
    );
  }

  it('serves generated rasters with nosniff and immutable caching', async () => {
    const name = `${'b'.repeat(32)}.png`;
    const res = await serve(TENANT_ID, name);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cache-control')).toContain('immutable');
    expect(fsMock.readFile).toHaveBeenCalledWith(expect.stringContaining(name));
  });

  it('404s traversal and unrecognized filenames without reading disk', async () => {
    expect((await serve(TENANT_ID, '../secret.png')).status).toBe(404);
    expect((await serve('../tenant', `${'b'.repeat(32)}.png`)).status).toBe(404);
    expect((await serve(TENANT_ID, `${'b'.repeat(32)}.svg`)).status).toBe(404);
    expect(fsMock.readFile).not.toHaveBeenCalled();
  });
});

describe('settings audit wiring', () => {
  it('workspace GET/PATCH round-trips favicon URLs', () => {
    const src = read('app/api/tenant/workspace/route.ts');
    expect(src).toContain('faviconUrl: tenants.faviconUrl');
    expect(src).toContain('updateData.faviconUrl = body.favicon_url');
  });

  it('general page persists uploads, reports current subdomain neutrally, and surfaces server reasons', () => {
    const src = read('app/tenant/settings/general/page.tsx');
    expect(src).toContain("'/api/tenant/branding/upload'");
    // Current subdomain is reported neutrally (no false "taken" error); a taken
    // subdomain surfaces the server's reason.
    expect(src).toContain('if (current)');
    expect(src).toContain('setSubdomainAvailable(null)');
    expect(src).toContain('setSubdomainReason(null)');
    expect(src).toContain('setSubdomainAvailable(Boolean(available))');
    expect(src).toContain("typeof reason === 'string' ? reason : null");
    expect(src).toContain("subdomainReason || 'This subdomain is already taken. Try another.'");
    expect(src).not.toContain('FileReader');
  });

  it('legacy SSO route validates PUT, filters soft-deleted rows, and supports DELETE', () => {
    const src = read('app/api/tenant/sso/route.ts');
    expect(src).toContain('ssoUpdateSchema');
    expect(src).toMatch(/isNull\(ssoProviders\.deletedAt\)/);
    expect(src).toContain('export const DELETE');
    expect(src).toContain('keepStoredSecret');
    expect(src).toContain("deletedAt: new Date()");
  });

  it('team role picker excludes soft-deleted roles', () => {
    const src = read('app/tenant/settings/team/page.tsx');
    expect(src).toMatch(/isNull\(rolesTable\.deletedAt\)[\s\S]*rolesTable\.tenantId/);
  });

  it('AI providers normalize api_key_present/api_key_prefix across read and save', () => {
    const src = read('app/tenant/settings/ai-providers/page.tsx');
    expect(src).toContain('const keyPresent = Boolean(cfg.api_key_set || cfg.api_key_present)');
    expect(src).toContain('api_key_present: typed ? true : providers[k]!.api_key_present');
  });

  it('settings surfaces keep mobile controls wrapped and destructive actions gated', () => {
    const webhooks = read('app/tenant/settings/webhooks/page.tsx');
    expect(webhooks).toContain('sm:flex-row sm:items-center sm:justify-between');
    expect(webhooks).toContain('flex flex-wrap items-center gap-1.5 sm:shrink-0');
    expect(read('app/tenant/settings/rbac/page.tsx')).toContain('gap-x-6 overflow-x-auto');
    const security = read('app/tenant/settings/security/page.tsx');
    // Destructive cleanup is gated behind an explicit confirmation (confirmThen),
    // and the action stays locked while the mutation is in flight.
    expect(security).toContain("confirmThen('Permanently delete all trash items past the retention period? This cannot be undone.'");
    expect(security).toContain('disabled={cleanupMutation.isPending}');
    expect(security).toContain('disabled={savingIp || Boolean(ipError)}');
    expect(read('proxy.ts')).toContain("'/api/public/branding'");
    expect(read('.gitignore')).toContain('/uploads/');
  });
});
