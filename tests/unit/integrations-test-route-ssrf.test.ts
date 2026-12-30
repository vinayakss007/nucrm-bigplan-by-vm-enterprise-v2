/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * The Connections test button goes through the server.
 *
 * A browser POST to Slack/Zapier/customer webhooks is blocked by CORS before
 * it leaves the page, so the modal reported a network error for a working
 * endpoint. This route makes the call with `safeFetch` (the SSRF screen real
 * deliveries use) and answers with the canonical envelope.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const TENANT = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';

const H = vi.hoisted(() => ({
  safeFetch: vi.fn(),
  isAdmin: true,
}));

vi.mock('@/lib/api/with-api-route', () => ({
  withApiRoute: <T>(handler: T): T => handler,
}));
vi.mock('@/lib/auth/middleware', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth/middleware')>('@/lib/auth/middleware');
  return {
    ...actual,
    requireAuth: async () => ({ tenantId: TENANT, userId: USER, isAdmin: H.isAdmin, permissions: {} }),
    requireCsrf: () => null,
  };
});
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: async () => null }));
vi.mock('@/lib/security/ssrf', () => ({ safeFetch: H.safeFetch }));

const { POST } = await import('@/app/api/tenant/integrations/test/route');

function call(body: unknown) {
  return (POST as (r: NextRequest) => Promise<Response>)(
    new NextRequest('http://localhost/api/tenant/integrations/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );
}

beforeEach(() => {
  H.isAdmin = true;
  vi.clearAllMocks();
});

describe('POST /api/tenant/integrations/test', () => {
  it('delivers a Slack test as its text message and reports the status', async () => {
    H.safeFetch.mockResolvedValue(new Response('ok', { status: 200 }));

    const res = await call({ url: 'https://hooks.slack.com/services/T/B/X', kind: 'slack' });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toMatchObject({ ok: true, data: { statusCode: 200 } });
    const [url, init] = H.safeFetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://hooks.slack.com/services/T/B/X');
    expect(JSON.parse(String(init.body))).toEqual({ text: expect.stringContaining('Slack integration test') });
  });

  it('sends the event payload for a generic webhook', async () => {
    H.safeFetch.mockResolvedValue(new Response(null, { status: 204 }));

    const res = await call({ url: 'https://example.com/hook', kind: 'webhook' });
    expect(res.status).toBe(200);

    const [, init] = H.safeFetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toMatchObject({ event: 'integration.test', tenant_id: TENANT });
  });

  it('refuses a non-admin before any outbound call', async () => {
    H.isAdmin = false;

    const res = await call({ url: 'https://example.com/hook' });

    expect(res.status).toBe(403);
    expect(H.safeFetch).not.toHaveBeenCalled();
  });

  it('turns a blocked or failed delivery into a canonical 502', async () => {
    H.safeFetch.mockRejectedValueOnce(new Error('Blocked: private address'));

    const res = await call({ url: 'http://169.254.169.254/latest/meta-data' });
    const body = await res.json();

    expect(res.status).toBe(502);
    // M1 (API audit): the raw error text is logged, never returned.
    expect(body).toMatchObject({ ok: false, error: { code: 'DELIVERY_FAILED', message: 'Could not connect to the endpoint' } });
    expect(JSON.stringify(body)).not.toContain('private address');
  });

  it('reports a non-2xx endpoint answer as a refusal', async () => {
    H.safeFetch.mockResolvedValueOnce(new Response('nope', { status: 404 }));

    const res = await call({ url: 'https://example.com/hook' });
    const body = await res.json();

    expect(res.status).toBe(502);
    expect(body).toMatchObject({ ok: false, error: { code: 'DELIVERY_REFUSED' } });
  });
});
