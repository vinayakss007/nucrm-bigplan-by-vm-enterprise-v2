/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
/**
 * #4900 — an upstream AI timeout is not an app defect.
 *
 * The summarize route answered a provider failure with a 5xx but also logged
 * it at error level, so every timeout filed an error issue and a Sentry event.
 * It is a warning now (the 5xx response stays the operator-facing signal),
 * matching how the other AI routes treat the gateway's availability errors.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const h = vi.hoisted(() => ({
  logError: vi.fn(),
  summarizeEntity: vi.fn(),
}));

vi.mock('@/lib/errors-server', () => ({ logError: h.logError }));
vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: vi.fn(async () => ({
    userId: '77777777-7777-4777-8777-777777777777',
    tenantId: '11111111-1111-4111-8111-111111111111',
    isSuperAdmin: false, isAdmin: true, roleSlug: 'admin', permissions: {},
  })),
  requirePerm: vi.fn(() => null),
}));
vi.mock('@/lib/ai/plan-gate', () => ({ requireAiFeature: vi.fn(async () => null) }));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: vi.fn(async () => null) }));
vi.mock('@/drizzle/db', () => ({
  db: { query: { tenantModules: { findFirst: vi.fn(async () => ({ id: 'tm-1' })) } } },
}));
vi.mock('@/lib/ai/summarize', () => ({ summarizeEntity: h.summarizeEntity }));
vi.mock('@/lib/api/with-api-route', () => ({
  withApiRoute: <C>(fn: (request: NextRequest, context: C) => unknown) => fn,
}));

const { POST } = await import('@/app/api/tenant/ai/summarize/route');
const { GatewayError } = await import('@/lib/ai/gateway');

const request = () => new NextRequest('http://localhost/api/tenant/ai/summarize', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    entity_type: 'contact',
    entity_id: '33333333-3333-4333-8333-333333333333',
  }),
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe('tenant/ai/summarize gateway failures (#4900)', () => {
  it('logs a provider outage as a warning, never as a filed error', async () => {
    h.summarizeEntity.mockRejectedValueOnce(
      new GatewayError('all_providers_failed', 'All providers failed: The operation was aborted due to timeout'),
    );

    const res = await POST(request());

    expect(res.status).toBe(502);
    expect(h.logError).toHaveBeenCalledWith(expect.objectContaining({
      context: 'tenant/ai/summarize GatewayError',
      level: 'warning',
      captureToSentry: false,
    }));
  });

  it('keeps a missing provider/key a 503', async () => {
    h.summarizeEntity.mockRejectedValueOnce(new GatewayError('no_provider_enabled', 'none'));

    const res = await POST(request());

    expect(res.status).toBe(503);
    expect(h.logError).toHaveBeenCalledWith(expect.objectContaining({ level: 'warning' }));
  });

  it('still surfaces a non-gateway failure as a server error', async () => {
    h.summarizeEntity.mockRejectedValueOnce(new Error('boom'));

    const res = await POST(request());

    expect(res.status).toBe(500);
    expect(h.logError).toHaveBeenCalledWith(expect.objectContaining({
      context: 'tenant/ai/summarize POST',
    }));
  });
});
