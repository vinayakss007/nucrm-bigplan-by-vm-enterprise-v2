/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #4900 — a provider outage on summarize is a warning, not a platform error.
 *
 * The route already answers GatewayError with 502/503 and the attempt is
 * recorded in ai_activity. Logging it at error level filed an auto-issue for
 * upstream timeouts. The log keeps the failure visible at warning level.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const TENANT = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';

const state = vi.hoisted(() => ({
  logError: vi.fn(async () => undefined),
  summarize: vi.fn(),
}));

vi.mock('@/lib/api/with-api-route', () => ({
  withApiRoute: <C>(fn: (request: NextRequest, context: C) => unknown) => fn,
}));
vi.mock('@/lib/auth/middleware', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth/middleware')>('@/lib/auth/middleware');
  return { ...actual, requireAuth: vi.fn(), requirePerm: vi.fn(() => null) };
});
vi.mock('@/lib/ai/plan-gate', () => ({ requireAiFeature: vi.fn(async () => null) }));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: vi.fn(async () => null) }));
vi.mock('@/lib/errors-server', () => ({ logError: state.logError }));
vi.mock('@/lib/ai/summarize', () => ({ summarizeEntity: state.summarize }));
vi.mock('@/drizzle/db', () => ({
  db: {
    query: { tenantModules: { findFirst: vi.fn(async () => ({ id: 'mod-1' })) } },
    // finder4 #2: the route now checks the record exists and the caller may open it.
    select: () => ({ from: () => ({ where: () => ({ limit: async () => [{ assignedTo: '22222222-2222-4222-8222-222222222222', createdBy: null }] }) }) }),
  },
}));

const { requireAuth } = await import('@/lib/auth/middleware');
const { GatewayError } = await import('@/lib/ai/gateway');
const { POST } = await import('@/app/api/tenant/ai/summarize/route');

function request() {
  (requireAuth as ReturnType<typeof vi.fn>).mockResolvedValue({
    tenantId: TENANT, userId: USER, isSuperAdmin: false, isAdmin: true,
    roleSlug: 'admin', permissions: { 'ai.use': true },
  });
  return new NextRequest('http://localhost/api/tenant/ai/summarize', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ entity_type: 'contact', entity_id: '33333333-3333-4333-8333-333333333333' }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('POST /api/tenant/ai/summarize', () => {
  it('answers a provider failure with 502 and logs it as a warning', async () => {
    state.summarize.mockRejectedValueOnce(new GatewayError('all_providers_failed', 'All providers failed: as(timeout)'));

    const res = await (POST as (r: NextRequest) => Promise<Response>)(request());

    expect(res.status).toBe(502);
    expect(state.logError).toHaveBeenCalledWith(expect.objectContaining({
      context: 'tenant/ai/summarize GatewayError',
      level: 'warning',
      captureToSentry: false,
    }));
  });

  it('answers a missing provider with 503', async () => {
    state.summarize.mockRejectedValueOnce(new GatewayError('no_provider_enabled', 'none'));

    const res = await (POST as (r: NextRequest) => Promise<Response>)(request());

    expect(res.status).toBe(503);
  });

  it('returns the summary when the gateway succeeds', async () => {
    state.summarize.mockResolvedValueOnce({ summary: 'Ada is a hot lead.' });

    const res = await (POST as (r: NextRequest) => Promise<Response>)(request());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ summary: 'Ada is a hot lead.' });
    expect(state.logError).not.toHaveBeenCalled();
  });
});
