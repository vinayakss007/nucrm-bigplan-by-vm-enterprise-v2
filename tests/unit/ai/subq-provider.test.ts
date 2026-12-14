/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * SubQ provider wiring.
 *
 * Measured against the live API (2026-12-14): `api.subq.ai` serves
 * OpenAI-compatible chat completions at `/v1/chat/completions`, but it answers
 *
 *   400 {"error":{"message":"Unsupported value: 'temperature' must be 1.", …}}
 *
 * for any temperature other than 1 (or an omitted one). The gateway sends
 * `req.temperature ?? cfg.temperature` for every provider, and several call
 * sites pass their own determinism values (sentiment 0.1, summarize 0.3) — so
 * SubQ would fail on every call unless the field is omitted for it, not merely
 * defaulted to 1. This pins that, plus the base URL and default model.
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

const SUBQ_SETTINGS = [{
  settings: {
    ai_providers: {
      subq: { enabled: true, default_model: 'subq-savant-1.4', temperature: 1, max_tokens: 1024, fallback_priority: 1 },
    },
  },
}];

let chatFn: typeof import('@/lib/ai/gateway').chat;

beforeEach(async () => {
  vi.clearAllMocks();
  vi.resetModules();
  chatFn = (await import('@/lib/ai/gateway')).chat;
  mockGetProviderKey.mockResolvedValue({ plaintext: 'sk-test', baseUrl: null, modelOverride: null, keyType: 'tenant' });
  mockDbSelect.mockResolvedValue(SUBQ_SETTINGS);
  mockFetch.mockResolvedValue({
    ok: true,
    json: async () => ({
      choices: [{ message: { content: 'Hi there' } }],
      usage: { prompt_tokens: 10, completion_tokens: 5 },
      model: 'subq-savant-1.4',
    }),
  });
});

const request = (extra: Record<string, unknown> = {}) => ({
  tenantId: 'tenant-1',
  userId: 'user-1',
  action: 'draft_email',
  messages: [{ role: 'user' as const, content: 'Hello' }],
  ...extra,
});

function sentBody(): Record<string, unknown> {
  const init = mockFetch.mock.calls[0]![1] as RequestInit;
  return JSON.parse(String(init.body));
}

describe('SubQ provider', () => {
  it('calls the OpenAI-compatible chat endpoint at api.subq.ai', async () => {
    await chatFn(request());
    expect(mockFetch.mock.calls[0]![0]).toBe('https://api.subq.ai/v1/chat/completions');
  });

  it('omits temperature even when the request asks for one (provider accepts only 1)', async () => {
    // sentiment.ts passes 0.1, summarize.ts 0.3, auto-followup 0.7.
    await chatFn(request({ temperature: 0.1 }));
    expect(sentBody()).not.toHaveProperty('temperature');
  });

  it('omits temperature when the stored config carries one', async () => {
    mockDbSelect.mockResolvedValue([{
      settings: { ai_providers: { subq: { enabled: true, default_model: 'subq-savant-1.4', temperature: 0.4, max_tokens: 1024, fallback_priority: 1 } } },
    }]);
    await chatFn(request());
    expect(sentBody()).not.toHaveProperty('temperature');
  });

  it('keeps sending model, messages and max_tokens', async () => {
    await chatFn(request({ max_tokens: 200 }));
    expect(sentBody()).toMatchObject({
      model: 'subq-savant-1.4',
      max_tokens: 200,
      messages: [{ role: 'user', content: 'Hello' }],
    });
  });

  it('still sends temperature for other OpenAI-compatible providers', async () => {
    mockDbSelect.mockResolvedValue([{
      settings: { ai_providers: { openai: { enabled: true, default_model: 'gpt-4o-mini', temperature: 0.4, max_tokens: 1024, fallback_priority: 1 } } },
    }]);
    await chatFn(request({ temperature: 0.2 }));
    expect(sentBody()).toMatchObject({ temperature: 0.2 });
  });

  // #4702: reasoning can consume the whole budget before any content exists.
  // Returning '' reported that as success and callers stored an empty answer.
  it('fails instead of returning empty text when the budget was exhausted by reasoning', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: null }, finish_reason: 'length' }],
        usage: { prompt_tokens: 50, completion_tokens: 256 },
        model: 'subq-savant-1.4',
      }),
    });
    await expect(chatFn(request({ max_tokens: 256 }))).rejects.toMatchObject({ code: 'all_providers_failed' });
  });

  it('keeps returning partial text when a truncated answer did produce content', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: 'Hello! I am' }, finish_reason: 'length' }],
        usage: { prompt_tokens: 50, completion_tokens: 10 },
        model: 'subq-savant-1.4',
      }),
    });
    await expect(chatFn(request({ max_tokens: 10 }))).resolves.toMatchObject({ text: 'Hello! I am' });
  });
});
