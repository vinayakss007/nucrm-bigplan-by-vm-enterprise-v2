/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextRequest } from 'next/server';

const h = vi.hoisted(() => ({
  chat: vi.fn(async () => ({
    text: 'Draft ready',
    provider: 'as',
    model: 'auto/coding:free',
    tokensIn: 1,
    tokensOut: 1,
    latencyMs: 1,
    fallbacksUsed: 0,
    activityId: 'activity-1',
  })),
}));

vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: <T>(handler: T): T => handler }));
vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: vi.fn(async () => ({ tenantId: 'tenant-1', userId: 'user-1' })),
  requireModule: vi.fn(async () => null),
  requirePerm: vi.fn(() => null),
}));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: vi.fn(async () => null) }));
vi.mock('@/lib/ai/common', () => ({
  checkTokenAndLimits: vi.fn(async () => ({ allowed: true })),
  recordUsage: vi.fn(async () => undefined),
}));
vi.mock('@/lib/ai/gateway', () => ({
  chat: h.chat,
  GatewayError: class GatewayError extends Error {},
}));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined) }));
vi.mock('@/lib/api-error', () => ({ apiError: vi.fn((err: unknown) => new Response(String(err), { status: 500 })) }));
vi.mock('@/drizzle/db', () => ({
  db: { query: { tenantModules: { findFirst: vi.fn(async () => ({ settings: {} })) } } },
}));
vi.mock('@/lib/api/validate', () => ({
  readJsonBody: vi.fn(async (req: { json(): Promise<unknown> }) => req.json()),
  validateBody: vi.fn((_schema: unknown, value: unknown) => ({ data: value })),
}));

import { POST } from '@/app/api/tenant/ai/route';

function request() {
  return new Request('http://localhost/api/tenant/ai', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'draft_email', contact: { first_name: 'Ada' } }),
  }) as unknown as NextRequest;
}

beforeEach(() => {
  vi.clearAllMocks();
  delete process.env['ANTHROPIC_API_KEY'];
});

describe('multi-provider AI assistant', () => {
  it('does not require Anthropic when another provider is enabled', async () => {
    const response = await POST(request());
    const body = await response.json() as { provider?: string; error?: string };

    expect(response.status).toBe(200);
    expect(body.error).toBeUndefined();
    expect(body.provider).toBe('as');
    expect(h.chat).toHaveBeenCalledTimes(1);
    expect(h.chat).toHaveBeenCalledWith(expect.objectContaining({ action: 'draft' }));
  });
});
