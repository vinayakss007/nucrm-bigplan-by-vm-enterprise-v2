// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { scopeForGatewayPath } from '@/app/api/v1/[...path]/route';

const m = vi.hoisted(() => ({
  resolution: null as null | { tenantId: string; authContext: unknown; source: string },
}));

vi.mock('@/lib/api/gateway', () => ({
  resolveGatewayTenant: vi.fn(async () => m.resolution),
  validateCORS: vi.fn(async () => true),
}));

vi.mock('@/lib/errors-server', () => ({ logError: vi.fn() }));

import { GET, POST, DELETE } from '@/app/api/v1/[...path]/route';

function keyCtx(permissions: Record<string, boolean>) {
  return {
    userId: 'u1', tenantId: 't1', roleSlug: 'api', authMethod: 'api_key',
    permissions, isAdmin: false, isSuperAdmin: false,
  };
}

const ctx = { params: Promise.resolve({ path: ['contacts'] }) };

async function call(handler: typeof GET, method: string) {
  const request = new NextRequest(`http://localhost/api/v1/contacts`, { method });
  return handler(request, ctx);
}

describe('v1 catch-all API key scope enforcement', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    m.resolution = { tenantId: 't1', authContext: keyCtx({ 'contacts:read': true }), source: 'api_key' };
    fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
  });

  it('maps paths to the same scope vocabulary as dedicated v1 routes', () => {
    expect(scopeForGatewayPath(['contacts'], 'GET')).toBe('contacts:read');
    expect(scopeForGatewayPath(['deals', 'id'], 'PATCH')).toBe('deals:write');
    expect(scopeForGatewayPath([], 'DELETE')).toBe('unknown:write');
  });

  it('allows a read key to read', async () => {
    const res = await call(GET, 'GET');
    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('denies a read key on a write without proxying', async () => {
    const res = await call(DELETE, 'DELETE');
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe('API_KEY_SCOPE_DENIED');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('allows wildcard keys to write', async () => {
    m.resolution = { tenantId: 't1', authContext: keyCtx({ 'scope:all': true }), source: 'api_key' };
    const res = await call(POST, 'POST');
    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('leaves JWT session callers untouched', async () => {
    m.resolution = { tenantId: 't1', authContext: null, source: 'header' };
    const res = await call(DELETE, 'DELETE');
    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
