/**
 * Runtime audit 2026-12-29: AI the super admin configured was never used.
 *
 * The gateway read only keys stored inside the calling workspace, so every
 * workspace without its own key failed with "No AI provider is enabled" while the
 * platform had a key (Token Control / ANTHROPIC_API_KEY). Platform keys now back
 * a workspace that has no working setup of its own, and only then.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const h = vi.hoisted(() => ({
  registryRows: [] as { service: string; encrypted_key: string | null }[],
  tenantProviders: {} as Record<string, unknown>,
  tenantKey: null as null | { plaintext: string; baseUrl: null; modelOverride: null; keyType: 'tenant' },
  executeFails: false,
  activity: [] as Record<string, unknown>[],
}));

vi.mock('@/lib/errors-server', () => ({ logError: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/security/ssrf', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/security/ssrf')>();
  return {
    ...actual,
    safeFetch: ((input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input as string, init)) as typeof actual.safeFetch,
    assertSafeUrl: () => undefined,
    resolveAndValidateIp: async () => undefined,
  };
});
vi.mock('@/lib/ai/credits', () => ({
  reserveCredits: vi.fn(), checkCredits: vi.fn(), deductCredits: vi.fn(), releaseCredits: vi.fn(),
  isCentralizedProvider: vi.fn(async () => false),
}));
vi.mock('@/lib/ai/secrets', () => ({
  getProviderKey: vi.fn(async () => h.tenantKey),
  getEncryptionKey: () => 'k',
}));
vi.mock('@/lib/crypto', () => ({ decrypt: (c: string) => `plain-${c}` }));
vi.mock('@/lib/ai/activity-log', () => ({
  logActivity: vi.fn(async (row: Record<string, unknown>) => { h.activity.push(row); return 'act-1'; }),
}));
vi.mock('@/drizzle/db', () => ({
  db: {
    execute: vi.fn(async () => {
      if (h.executeFails) throw new Error('db down');
      return { rows: h.registryRows };
    }),
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => ({ limit: vi.fn(async () => [{ settings: { ai_providers: h.tenantProviders } }]) })),
      })),
    })),
  },
}));
vi.mock('@/drizzle/schema/core', () => ({ tenants: { id: 'id', settings: 'settings' } }));

const mockFetch = vi.fn();
global.fetch = mockFetch;

const { chat, GatewayError } = await import('@/lib/ai/gateway');
const { loadPlatformKeys, resetPlatformKeyCache, ownSetupMissing } = await import('@/lib/ai/platform-fallback');
const { db } = await import('@/drizzle/db');

const okResponse = (content = 'hello') => ({
  ok: true,
  json: async () => ({
    choices: [{ message: { content } }],
    content: [{ type: 'text', text: content }],
    usage: { prompt_tokens: 3, completion_tokens: 2, input_tokens: 3, output_tokens: 2 },
    model: 'm',
  }),
});
const request = { tenantId: 't-1', userId: 'u-1', action: 'draft', messages: [{ role: 'user' as const, content: 'hi' }] };
const sentKeys = () => mockFetch.mock.calls.map(([, init]) => {
  const headers = (init as RequestInit).headers as Record<string, string>;
  return headers['Authorization'] ?? headers['authorization'] ?? headers['x-api-key'];
});

const savedEnv = process.env.ANTHROPIC_API_KEY;
beforeEach(() => {
  vi.clearAllMocks();
  resetPlatformKeyCache();
  h.registryRows = [];
  h.tenantProviders = {};
  h.tenantKey = null;
  h.executeFails = false;
  h.activity = [];
  delete process.env.ANTHROPIC_API_KEY;
  mockFetch.mockResolvedValue(okResponse());
});
afterEach(() => {
  if (savedEnv === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = savedEnv;
});

describe('loadPlatformKeys', () => {
  it('reads primary Token Control keys for callable providers, in gateway order', async () => {
    h.registryRows = [
      { service: 'Anthropic', encrypted_key: 'a' },
      { service: 'openai', encrypted_key: 'o' },
      { service: 'stripe', encrypted_key: 's' },
      { service: 'groq', encrypted_key: null },
    ];
    const keys = await loadPlatformKeys(db as never, ['openai', 'anthropic', 'groq']);
    expect(keys).toEqual([
      { provider: 'openai', apiKey: 'plain-o', source: 'token_control' },
      { provider: 'anthropic', apiKey: 'plain-a', source: 'token_control' },
    ]);
  });

  it('adds ANTHROPIC_API_KEY when Token Control has no anthropic key', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-ant-env';
    expect(await loadPlatformKeys(db as never, ['openai', 'anthropic']))
      .toEqual([{ provider: 'anthropic', apiKey: 'sk-ant-env', source: 'env' }]);
  });

  it('a registry outage yields the env key alone, not an error', async () => {
    h.executeFails = true;
    process.env.ANTHROPIC_API_KEY = 'sk-ant-env';
    expect((await loadPlatformKeys(db as never, ['anthropic'])).map((k) => k.provider)).toEqual(['anthropic']);
  });

  it('only filters live, primary, unexpired, in-budget rows in SQL', async () => {
    await loadPlatformKeys(db as never, ['openai']);
    const { PgDialect } = await import('drizzle-orm/pg-core');
    const q = new PgDialect().sqlToQuery((db.execute as ReturnType<typeof vi.fn>).mock.calls[0]![0]);
    for (const clause of ['is_active = true', 'is_primary = true', 'expires_at', 'monthly_budget_cents']) expect(q.sql).toContain(clause);
  });

  it('ownSetupMissing is true only when every failure was a missing key', () => {
    expect(ownSetupMissing([])).toBe(true);
    expect(ownSetupMissing([{ message: 'no API key stored' }, { message: 'secrets vault: x' }])).toBe(true);
    expect(ownSetupMissing([{ message: 'no API key stored' }, { message: 'HTTP 500' }])).toBe(false);
  });
});

describe('chat() uses platform keys for workspaces without their own', () => {
  it('a workspace with nothing enabled is served by the platform key', async () => {
    h.registryRows = [{ service: 'openai', encrypted_key: 'o' }];
    const res = await chat(request);
    expect(res.provider).toBe('openai');
    expect(res.text).toBe('hello');
    expect(sentKeys()).toEqual(['Bearer plain-o']);
    expect(h.activity.at(-1)?.metadata).toMatchObject({ key_type: 'system', key_source: 'token_control' });
  });

  it('a workspace that enabled a provider but stored no key falls through to the platform', async () => {
    h.tenantProviders = { groq: { enabled: true } };
    h.registryRows = [{ service: 'openai', encrypted_key: 'o' }];
    const res = await chat(request);
    expect(res.provider).toBe('openai');
    expect(res.fallbacksUsed).toBe(1);
  });

  it('a workspace whose own key fails keeps its error and does not spend the platform key', async () => {
    h.tenantProviders = { groq: { enabled: true } };
    h.tenantKey = { plaintext: 'own', baseUrl: null, modelOverride: null, keyType: 'tenant' };
    h.registryRows = [{ service: 'openai', encrypted_key: 'o' }];
    mockFetch.mockResolvedValue({ ok: false, status: 500, json: async () => ({ error: { message: 'boom' } }), text: async () => 'boom' });
    await expect(chat(request)).rejects.toBeInstanceOf(GatewayError);
    expect(sentKeys()).toEqual(['Bearer own']);
  });

  it('with neither a workspace nor a platform key, says where to configure one', async () => {
    await expect(chat(request)).rejects.toMatchObject({ code: 'no_provider_enabled', message: expect.stringContaining('Token Control') });
  });
});
