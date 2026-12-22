/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * A tenant's own Resend account is a provider.
 *
 * Connections → Resend stored `api_key` / `from_email` in `integrations.config`
 * and nothing read it: `sendViaResend` only looked at the process env, so a
 * tenant that connected its account saw no effect. These pin the precedence
 * (env key wins), the tenant fallback (used only when the env key is absent)
 * and the from-address the tenant configured.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const TENANT = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';

const H = vi.hoisted(() => ({
  findFirst: vi.fn(),
  fetch: vi.fn(),
  boundFor: vi.fn(),
}));

vi.mock('@/lib/db/tenant-carrier', () => ({ getTenantCarrier: () => ({ tenantId: TENANT, userId: USER }) }));
// The real withTenantDb opens a transaction and sets the tenant GUCs; here the
// callback just receives the mock client, and the binding arguments are recorded.
vi.mock('@/lib/db', () => ({
  withTenantDb: async (tenantId: string, userId: string, fn: (db: unknown) => unknown) => {
    H.boundFor(tenantId, userId);
    return fn({ query: { integrations: { findFirst: H.findFirst } } });
  },
}));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined) }));

const ENV_KEYS = ['RESEND_API_KEY', 'SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'NODE_ENV'] as const;
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const k of ENV_KEYS) { saved[k] = process.env[k]; delete process.env[k]; }
  process.env.NODE_ENV = 'production';
  vi.resetModules();
  vi.clearAllMocks();
  H.findFirst.mockResolvedValue(null);
  H.fetch.mockResolvedValue(new Response(JSON.stringify({ id: 'msg_1' }), { status: 200 }));
  vi.stubGlobal('fetch', H.fetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

const payload = { to: 'ada@example.com', subject: 'Hello', html: '<p>Hi</p>' };

describe('sendEmail with a tenant Resend integration', () => {
  it('uses the tenant key and from-address when the process has no Resend key', async () => {
    H.findFirst.mockResolvedValue({ config: { api_key: 're_tenant_key', from_email: 'billing@acme.test' } });
    const { sendEmail } = await import('@/lib/email/service');

    const result = await sendEmail(payload);

    expect(result).toMatchObject({ success: true, provider: 'resend' });
    expect(H.boundFor).toHaveBeenCalledWith(TENANT, USER);
    expect(H.findFirst).toHaveBeenCalledTimes(1);
    const [url, init] = H.fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.resend.com/emails');
    expect((init.headers as Record<string, string>)['Authorization']).toBe('Bearer re_tenant_key');
    expect(JSON.parse(String(init.body))).toMatchObject({ from: 'billing@acme.test' });
  });

  it('keeps the env key winning and does not even read integrations', async () => {
    process.env.RESEND_API_KEY = 're_env_key';
    const { sendEmail } = await import('@/lib/email/service');

    await sendEmail(payload);

    expect(H.findFirst).not.toHaveBeenCalled();
    const [, init] = H.fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>)['Authorization']).toBe('Bearer re_env_key');
  });

  it('is still provider-less when the tenant has no Resend row', async () => {
    process.env.NODE_ENV = 'development';
    const { sendEmail } = await import('@/lib/email/service');

    const result = await sendEmail(payload);

    expect(result.provider).toBe('console (dev)');
    expect(H.fetch).not.toHaveBeenCalled();
  });
});
