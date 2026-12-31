/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #5308 (batch rest-5): test-email and webhooks/retry read `readJsonBody`
 * straight into their handlers. Each now parses the body with its Zod schema
 * (`lib/api/schemas/rest-5.ts`) through `validateBody`: an invalid body is a
 * 400 before any send or database call, and a valid one keeps its old status.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const TENANT = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const DELIVERY = '33333333-3333-4333-8333-333333333333';

const H = vi.hoisted(() => ({ dbCalls: [] as string[] }));

vi.mock('@/drizzle/db', () => ({
  db: new Proxy({}, { get: (_t, prop) => () => { H.dbCalls.push(String(prop)); throw new Error('no db in this test'); } }),
}));
vi.mock('@/lib/auth/middleware', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/auth/middleware')>();
  return {
    ...actual,
    requireAuth: vi.fn(async () => ({
      userId: USER, tenantId: TENANT, isAdmin: true, isSuperAdmin: true,
      roleSlug: 'admin', permissions: {}, authMethod: 'jwt',
    })),
  };
});
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: (fn: unknown) => fn }));
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: vi.fn(async () => null) }));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: vi.fn(async () => null) }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined) }));
vi.mock('@/lib/email/service', () => ({ sendEmail: vi.fn(async () => ({ success: true, provider: 'smtp' })) }));

type Handler = (req: NextRequest) => Promise<Response>;

function jsonReq(path: string, body: unknown): NextRequest {
  return new NextRequest(`http://localhost${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  H.dbCalls = [];
  delete process.env['SETUP_KEY'];
  vi.clearAllMocks();
});

describe('rest-5 routes validate their bodies with Zod (#5308)', () => {
  it('test-email: a malformed address is a 400 and nothing is sent', async () => {
    const { sendEmail } = await import('@/lib/email/service');
    const { POST } = (await import('@/app/api/test-email/route')) as unknown as Record<string, Handler>;
    const res = await POST!(jsonReq('/api/test-email', { to: 'not-an-email' }));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe('Validation failed');
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('test-email: a valid address still sends (200)', async () => {
    const { sendEmail } = await import('@/lib/email/service');
    const { POST } = (await import('@/app/api/test-email/route')) as unknown as Record<string, Handler>;
    const res = await POST!(jsonReq('/api/test-email', { to: 'ops@example.com' }));
    expect(res.status, await res.clone().text()).toBe(200);
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it('webhooks/retry: a non-UUID delivery_id is a 400 with no DB call', async () => {
    const { POST } = (await import('@/app/api/tenant/webhooks/retry/route')) as unknown as Record<string, Handler>;
    const res = await POST!(jsonReq('/api/tenant/webhooks/retry', { delivery_id: 'd-1' }));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe('Validation failed');
    expect(H.dbCalls).toEqual([]);
  });

  it('webhooks/retry: a missing delivery_id is a 400 with no DB call', async () => {
    const { POST } = (await import('@/app/api/tenant/webhooks/retry/route')) as unknown as Record<string, Handler>;
    const res = await POST!(jsonReq('/api/tenant/webhooks/retry', {}));
    expect(res.status).toBe(400);
    expect(H.dbCalls).toEqual([]);
  });

  it('webhooks/retry: a valid delivery_id reaches the queue lookup', async () => {
    const { POST } = (await import('@/app/api/tenant/webhooks/retry/route')) as unknown as Record<string, Handler>;
    await POST!(jsonReq('/api/tenant/webhooks/retry', { delivery_id: DELIVERY })).catch(() => undefined);
    // The happy path (200) is covered by webhook-retry-schema-2391 with the real validate module.
    expect(H.dbCalls).toContain('select');
  });
});
