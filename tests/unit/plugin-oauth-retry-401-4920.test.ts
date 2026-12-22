/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PluginDefinition } from '@/lib/plugins/types';

const { safeFetch, persisted, updates } = vi.hoisted(() => ({
  safeFetch: vi.fn(),
  persisted: [] as unknown[],
  updates: [] as unknown[],
}));

vi.mock('@/lib/security/ssrf', () => ({
  safeFetch,
  SsrfBlockedError: class SsrfBlockedError extends Error {},
}));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined) }));
vi.mock('@/lib/plugins/crypto', () => ({
  encryptAuthConfig: (value: unknown) => {
    persisted.push(value);
    return JSON.stringify(value);
  },
}));
vi.mock('@/lib/db', () => ({
  withTenantDb: async (_tenantId: string, _userId: string, fn: (tx: unknown) => Promise<unknown>) =>
    fn({
      insert: () => ({ values: async () => undefined }),
      update: () => ({ set: (patch: unknown) => ({ where: async () => { updates.push(patch); } }) }),
    }),
}));
vi.mock('@/drizzle/schema', () => ({
  pluginExecutionLogs: { __t: 'logs' },
  customPlugins: { __t: 'plugins', id: 'id' },
}));
vi.mock('drizzle-orm', () => ({ eq: (...args: unknown[]) => args }));

import { executePluginAction } from '@/lib/plugins/engine';

const response = (status: number, body: unknown) =>
  ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
    json: async () => body,
  }) as unknown as Response;

const plugin = (): PluginDefinition => ({
  id: 'p1',
  tenantId: 'tenant-1',
  userId: 'user-1',
  name: 'Provider',
  description: null,
  icon: null,
  baseUrl: 'https://api.example.com',
  authType: 'oauth2_authorization_code',
  authConfig: {
    type: 'oauth2_authorization_code',
    clientId: 'client-1',
    clientSecret: 'secret-1',
    authorizeUrl: 'https://provider.example/authorize',
    tokenUrl: 'https://provider.example/token',
    accessToken: 'old-at',
    refreshToken: 'rt-1',
    // Still "fresh", so only the provider's 401 can trigger the refresh.
    expiresAt: Date.now() + 3_600_000,
  },
  customHeaders: {},
  actions: [{ id: 'list', name: 'List', method: 'GET', path: '/items' }],
  webhookSecret: null,
  status: 'active',
  lastUsedAt: null,
  lastError: null,
  createdAt: '2026-12-22T00:00:00Z',
});

beforeEach(() => {
  safeFetch.mockReset();
  persisted.length = 0;
  updates.length = 0;
});

describe('a rejected OAuth token is refreshed and retried once (#4920)', () => {
  it('retries with the refreshed token and persists it', async () => {
    safeFetch
      .mockResolvedValueOnce(response(401, { error: 'expired' }))
      .mockResolvedValueOnce(response(200, { access_token: 'new-at', refresh_token: 'rt-2', expires_in: 3600 }))
      .mockResolvedValueOnce(response(200, { ok: true }));

    const result = await executePluginAction(plugin(), 'list', {});

    expect(result.success).toBe(true);
    expect(safeFetch).toHaveBeenCalledTimes(3);

    // The retry carried the refreshed bearer, not the rejected one.
    const retryInit = safeFetch.mock.calls[2]?.[1] as RequestInit;
    expect((retryInit.headers as Record<string, string>)['Authorization']).toBe('Bearer new-at');

    // The rotated pair is written back encrypted (crypto is mocked here).
    expect(persisted).toHaveLength(1);
    expect(persisted[0]).toMatchObject({ accessToken: 'new-at', refreshToken: 'rt-2' });
    // One update persists the rotated authConfig; the other is the execution log.
    expect(updates.some((u) => typeof u === 'object' && u !== null && 'authConfig' in u)).toBe(true);
  });

  it('does not loop: a second 401 is returned as the result', async () => {
    safeFetch
      .mockResolvedValueOnce(response(401, { error: 'expired' }))
      .mockResolvedValueOnce(response(200, { access_token: 'new-at', expires_in: 3600 }))
      .mockResolvedValueOnce(response(401, { error: 'still rejected' }));

    const result = await executePluginAction(plugin(), 'list', {});

    expect(result.success).toBe(false);
    expect(safeFetch).toHaveBeenCalledTimes(3);
  });
});
