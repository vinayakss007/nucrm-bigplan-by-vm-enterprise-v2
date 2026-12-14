/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Route-level coverage for GET /api/tenant/ai/credits.
 *
 * The credit ledger itself is covered in ai-credits.test.ts; this pins the
 * handler's own contract: it answers { success, data: { balance, history } },
 * clamps the history limit through parseLimitOffset, and stops at the plan
 * gate without touching the ledger.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextResponse } from 'next/server';

const TENANT = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';

const h = vi.hoisted(() => ({
  getCreditBalance: vi.fn(),
  getCreditHistory: vi.fn(),
  requireAiFeature: vi.fn(),
}));

vi.mock('@/lib/db/request-connection', () => ({
  withPinnedConnection: <T>(fn: () => Promise<T>): Promise<T> => fn(),
  getPinnedClient: () => undefined,
}));

vi.mock('@/lib/auth/middleware', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth/middleware')>('@/lib/auth/middleware');
  return {
    ...actual,
    requireAuth: vi.fn(async () => ({
      tenantId: TENANT, userId: USER, isAdmin: true, isSuperAdmin: false,
    })),
  };
});

vi.mock('@/lib/ai/plan-gate', () => ({ requireAiFeature: h.requireAiFeature }));
vi.mock('@/lib/ai/credits', () => ({
  getCreditBalance: h.getCreditBalance,
  getCreditHistory: h.getCreditHistory,
}));

const request = (query = '') => new Request(`http://localhost/api/tenant/ai/credits${query}`) as never;

beforeEach(() => {
  vi.clearAllMocks();
  h.requireAiFeature.mockResolvedValue(null);
  h.getCreditBalance.mockResolvedValue({ allocated: 100, used: 10, remaining: 90 });
  h.getCreditHistory.mockResolvedValue([{ id: 'ledger-1', delta: -2 }]);
});

describe('GET /api/tenant/ai/credits', () => {
  it('answers the balance and a history clamped to the requested limit', async () => {
    const { GET } = await import('@/app/api/tenant/ai/credits/route');
    const res = await GET(request('?limit=5'));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      success: true,
      data: {
        balance: { allocated: 100, used: 10, remaining: 90 },
        history: [{ id: 'ledger-1', delta: -2 }],
      },
    });
    expect(h.getCreditHistory).toHaveBeenCalledWith(TENANT, 5);
  });

  it('stops at the plan gate without reading the ledger', async () => {
    h.requireAiFeature.mockResolvedValue(NextResponse.json({ error: 'upgrade' }, { status: 403 }));
    const { GET } = await import('@/app/api/tenant/ai/credits/route');
    const res = await GET(request());

    expect(res.status).toBe(403);
    expect(h.getCreditBalance).not.toHaveBeenCalled();
    expect(h.getCreditHistory).not.toHaveBeenCalled();
  });
});
