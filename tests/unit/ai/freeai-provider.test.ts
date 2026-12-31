/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * FreeAI provider wiring.
 *
 * Measured against the live API (2026-12-30): `www.freeai.com/api/v1` serves
 * OpenAI-compatible chat completions, and `auto/coding:free` / `auto/chat:free`
 * resolve to a reasoning model that spends 500-900 completion tokens thinking
 * before it writes any content. With the budgets the callers use (sentiment 256,
 * follow-up 300, summarize 500) every answer came back empty with
 * finish_reason 'length'. `reasoning: { enabled: false }` makes the same request
 * answer in 3-4 s with content. This pins the URL, the default model, and that
 * the switch is sent for FreeAI only.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/lib/errors-server', () => ({ logError: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/security/ssrf', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/security/ssrf')>();
  return {
    ...actual,
    safeFetch: ((input: RequestInfo | URL, init?: RequestInit) =>
      globalThis.fetch(input as string, init)) as typeof actual.safeFetch,
    assertSafeUrl: () => undefined,
    resolveAndValidateIp: async () => undefined,
  };
});

const mockGetProviderKey = vi.fn();
vi.mock('@/lib/ai/secrets', () => ({ getProviderKey: mockGetProviderKey }));
vi.mock('@/lib/ai/credits', () => ({
  reserveCredits: vi.fn(async () => ({ allowed: true, reserved: 0, balance: {} })),
  checkCredits: vi.fn(async () => ({ allowed: true, balance: {} })),
  deductCredits: vi.fn(async () => ({ success: true, balanceAfter: {} })),
  releaseCredits: vi.fn(async () => undefined),
  isCentralizedProvider: vi.fn(async () => false),
}));

const mockDbSelect = vi.fn();
vi.mock('@/drizzle/db', () => ({
  db: {
    select: vi.fn(() => ({
      from: vi.fn(() => ({ where: vi.fn(() => ({ limit: vi.fn(() => mockDbSelect()) })) })),
    })),
    insert: vi.fn(() => ({ values: vi.fn(() => ({ returning: vi.fn(async () => [{ id: 'act-1' }]) })) })),
    query: {
      aiProviderSecrets: { findFirst: vi.fn(async () => null) },
      tenantAiCredits: { findFirst: vi.fn(async () => null) },
    },
  },
}));
vi.mock('@/drizzle/schema/core', () => ({ tenants: { id: 'id', settings: 'settings' } }));
vi.mock('@/drizzle/schema/ai', () => ({
  aiActivity: { id: 'id', tenantId: 'tenant_id' },
  tenantAiCredits: { tenantId: 'tenant_id' },
}));

const mockFetch = vi.fn();
global.fetch = mockFetch;

const enabled = (id: string, extra: Record<string, unknown> = {}) => [{
  settings: { ai_providers: { [id]: { enabled: true, fallback_priority: 1, ...extra } } },
}];

const ok = (content: string) => ({
  ok: true,
  json: async () => ({
    choices: [{ message: { content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 40, completion_tokens: 5 },
    model: 'nemotron-3.5-lightning-free',
  }),
});

const request = { tenantId: 't1', userId: 'u1', action: 'sentiment', max_tokens: 256, messages: [{ role: 'user' as const, content: 'Thanks, but onboarding time worries us.' }] };
const sentUrl = () => String(mockFetch.mock.calls[0]![0]);
const sentBody = () => JSON.parse(String((mockFetch.mock.calls[0]![1] as RequestInit).body)) as Record<string, unknown>;

let chatFn: typeof import('@/lib/ai/gateway').chat;

beforeEach(async () => {
  vi.clearAllMocks();
  vi.resetModules();
  mockGetProviderKey.mockResolvedValue({ plaintext: 'fai_test', baseUrl: null, modelOverride: null, keyType: 'tenant' });
  mockFetch.mockResolvedValue(ok('negative'));
  chatFn = (await import('@/lib/ai/gateway')).chat;
});

describe('FreeAI provider', () => {
  it('posts to the FreeAI chat completions URL with the default free model', async () => {
    mockDbSelect.mockResolvedValue(enabled('freeai'));
    const res = await chatFn(request);
    expect(sentUrl()).toBe('https://www.freeai.com/api/v1/chat/completions');
    expect(sentBody()).toMatchObject({ model: 'auto/coding:free', max_tokens: 256 });
    expect(res).toMatchObject({ text: 'negative', provider: 'freeai' });
  });

  it('switches reasoning off so a short budget still gets an answer', async () => {
    mockDbSelect.mockResolvedValue(enabled('freeai'));
    await chatFn(request);
    expect(sentBody()['reasoning']).toEqual({ enabled: false });
  });

  it('keeps a model the admin chose', async () => {
    mockDbSelect.mockResolvedValue(enabled('freeai', { default_model: 'auto/chat:free' }));
    await chatFn(request);
    expect(sentBody()).toMatchObject({ model: 'auto/chat:free' });
  });

  it('does not send the reasoning switch to other OpenAI-compatible providers', async () => {
    mockDbSelect.mockResolvedValue(enabled('openai', { default_model: 'gpt-4o-mini' }));
    await chatFn(request);
    expect(sentBody()).not.toHaveProperty('reasoning');
  });
});

describe('FreeAI in the model picker', () => {
  it('lists models from the FreeAI /models URL without duplicating /v1', async () => {
    const { openAIModelsUrl } = await import('@/lib/ai/openai-url');
    expect(openAIModelsUrl('https://www.freeai.com/api/v1')).toBe('https://www.freeai.com/api/v1/models');
    const { readFileSync } = await import('node:fs');
    const src = readFileSync('app/api/tenant/ai/models/route.ts', 'utf8');
    expect(src).toContain("freeai: 'https://www.freeai.com/api/v1'");
  });
});
