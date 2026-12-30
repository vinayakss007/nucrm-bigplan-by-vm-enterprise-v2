/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #4841 — "Clear all" sends a bodyless DELETE, and the handler read it with
 * readJsonBody, which throws on an empty body (it re-reads an already consumed
 * request). The button could never delete anything.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockCtx = { tenantId: 'tenant-1', userId: 'user-1' };
const mockRequireAuth = vi.fn();
const mockPublishUnread = vi.fn();
let updateResult: unknown[] = [];

function makeUpdateBuilder() {
  const builder: Record<string, unknown> = {};
  builder.set = () => builder;
  builder.where = () => builder;
  builder.returning = () => Promise.resolve(updateResult);
  return builder;
}

const mockDb: Record<string, unknown> = {
  update: vi.fn(() => makeUpdateBuilder()),
  // withSoftDelete opens a transaction; this handle has no execute(), so
  // setIncludeDeleted() is the documented no-op.
  transaction: async (cb: (tx: unknown) => unknown) => cb(mockDb),
};

vi.mock('@/lib/auth/middleware', () => ({ requireAuth: (...a: unknown[]) => mockRequireAuth(...a) }));
vi.mock('@/drizzle/db', () => ({ db: mockDb }));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: <T,>(fn: T) => fn }));
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: async () => null }));
vi.mock('@/lib/api/concurrency', () => ({ concurrencyGuard: () => undefined, checkStaleUpdate: () => null }));
vi.mock('@/lib/realtime/publish', () => ({ publishUnreadCount: (...a: unknown[]) => mockPublishUnread(...a) }));

const { DELETE } = await import('@/app/api/tenant/notifications/route');

type Req = import('next/server').NextRequest;
function request(body?: string): Req {
  return new Request('http://localhost/api/tenant/notifications', {
    method: 'DELETE',
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body,
  }) as unknown as Req;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireAuth.mockResolvedValue(mockCtx);
  updateResult = [{ id: 'n1' }];
});

describe('#4841 DELETE /api/tenant/notifications', () => {
  it('accepts the bodyless clear-all DELETE', async () => {
    const res = await DELETE(request());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, deleted: 1 });
    expect(mockPublishUnread).toHaveBeenCalledWith('tenant-1', 'user-1', 0);
  });

  it('still rejects malformed JSON', async () => {
    const res = await DELETE(request('{'));
    expect(res.status).toBe(400);
  });

  it('deletes one notification when an id is sent', async () => {
    const res = await DELETE(request(JSON.stringify({ id: '33333333-3333-4333-8333-333333333333' })));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
  });

  it('answers 404 when the notification was not deleted', async () => {
    updateResult = [];
    const res = await DELETE(request(JSON.stringify({ id: '44444444-4444-4444-8444-444444444444' })));
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
  });
});
