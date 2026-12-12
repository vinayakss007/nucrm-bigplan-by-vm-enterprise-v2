/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextRequest } from 'next/server';

const h = vi.hoisted(() => ({
  safeFetch: vi.fn(),
  getProviderKey: vi.fn(async () => ({
    plaintext: 'stored-key',
    baseUrl: null,
    modelOverride: null,
    keyType: 'tenant' as const,
  })),
}));

vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: <T>(handler: T): T => handler }));
vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: vi.fn(async () => ({ tenantId: 'tenant-1', userId: 'user-1' })),
  requirePerm: vi.fn(() => null),
}));
vi.mock('@/lib/api-error', () => ({
  apiError: vi.fn((err: unknown) => new Response(String(err), { status: 500 })),
}));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined) }));
vi.mock('@/lib/security/ssrf', () => ({
  safeFetch: h.safeFetch,
  SsrfBlockedError: class SsrfBlockedError extends Error {},
}));
vi.mock('@/lib/ai/secrets', () => ({ getProviderKey: h.getProviderKey }));
vi.mock('@/lib/ai/gateway', () => ({
  openAIModelsUrl: (baseUrl: string) => {
    const base = baseUrl.trim().replace(/\/+$/, '');
    if (base.endsWith('/models')) return base;
    if (base.endsWith('/chat/completions')) return `${base.slice(0, -'/chat/completions'.length)}/models`;
    if (/\/v\d+$/.test(base)) return `${base}/models`;
    return `${base}/v1/models`;
  },
}));

import { GET } from '@/app/api/tenant/ai/models/route';

function request(params: Record<string, string>, headers: Record<string, string> = {}) {
  const search = new URLSearchParams(params);
  return {
    nextUrl: { searchParams: search },
    headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
  } as unknown as NextRequest;
}

function okModels() {
  return {
    ok: true,
    status: 200,
    json: async () => ({ data: [{ id: 'glm-4', owned_by: 'zi' }] }),
    text: async () => '',
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.getProviderKey.mockResolvedValue({
    plaintext: 'stored-key', baseUrl: null, modelOverride: null, keyType: 'tenant',
  });
});

describe('GET /api/tenant/ai/models', () => {
  it('uses the stored key and preserves a /v4 base URL', async () => {
    h.safeFetch.mockResolvedValue(okModels());

    const response = await GET(request({ provider: 'zi', base_url: 'https://api.example.com/v4' }));
    const body = await response.json() as { models: Array<{ id: string }> };

    expect(response.status).toBe(200);
    expect(body.models).toEqual([{ id: 'glm-4', name: 'glm-4', owned_by: 'zi' }]);
    expect(h.getProviderKey).toHaveBeenCalledWith('tenant-1', 'zi', 'user-1');
    expect(h.safeFetch.mock.calls[0]![0]).toBe('https://api.example.com/v4/models');
    expect(h.safeFetch.mock.calls[0]![1].headers.Authorization).toBe('Bearer stored-key');
  });

  it('prefers an explicitly supplied header key over the stored key', async () => {
    h.safeFetch.mockResolvedValue(okModels());

    const response = await GET(
      request({ provider: 'zi', base_url: 'https://api.example.com/v1/' }, { 'x-api-key': 'header-key' }),
    );

    expect(response.status).toBe(200);
    expect(h.getProviderKey).not.toHaveBeenCalled();
    expect(h.safeFetch.mock.calls[0]![0]).toBe('https://api.example.com/v1/models');
    expect(h.safeFetch.mock.calls[0]![1].headers.Authorization).toBe('Bearer header-key');
  });
});
