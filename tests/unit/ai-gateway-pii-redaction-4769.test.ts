/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4769 — the AI gateway forwarded raw prompt text to the provider.
 *
 * Prompts are built from CRM records, so they carry customer emails, phones and
 * card-like numbers. The gateway now redacts them to stable placeholders before
 * the outbound call, keeps the mapping per call, and restores placeholders in
 * the answer. Only counts are logged.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/lib/errors-server', () => ({ logError: vi.fn().mockResolvedValue(undefined) }));

// The gateway's provider calls go through safeFetch; this suite stubs fetch and
// wants the stub reached (the SSRF guard has its own suite).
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

vi.mock('@/lib/ai/credits', () => ({
  reserveCredits: vi.fn(),
  checkCredits: vi.fn(),
  deductCredits: vi.fn(),
  releaseCredits: vi.fn(),
  isCentralizedProvider: vi.fn(async () => false),
}));
vi.mock('@/lib/ai/secrets', () => ({
  getProviderKey: vi.fn(async () => ({ plaintext: 'sk-test', baseUrl: null, modelOverride: null, keyType: 'tenant' })),
}));
vi.mock('@/drizzle/db', () => ({
  db: {
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => ({
          limit: vi.fn(async () => [{
            settings: {
              ai_providers: {
                openai: { enabled: true, default_model: 'gpt-4o-mini', temperature: 0.4, max_tokens: 1024, fallback_priority: 1 },
              },
            },
          }]),
        })),
      })),
    })),
    insert: vi.fn(() => ({
      values: vi.fn(() => ({ returning: vi.fn(async () => [{ id: 'act-1' }]) })),
    })),
  },
}));
vi.mock('@/drizzle/schema/core', () => ({ tenants: { id: 'id', settings: 'settings' } }));
vi.mock('@/drizzle/schema/ai', () => ({
  aiActivity: { id: 'id', tenantId: 'tenant_id' },
  tenantAiCredits: { tenantId: 'tenant_id' },
}));

const mockFetch = vi.fn();
global.fetch = mockFetch;

const { chat } = await import('@/lib/ai/gateway');
const { createRedactor } = await import('@/lib/ai/prompt-redaction');

const EMAIL = 'ann@example.com';
const PHONE = '+1 (555) 123-4567';
const CARD = '4111 1111 1111 1111';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('the AI gateway redacts PII before the provider call (#4769)', () => {
  it('replaces email, phone and card-like numbers with placeholders', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: `Reach [EMAIL_1] or [PHONE_1]; card [CARD_1]` } }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
        model: 'gpt-4o-mini',
      }),
    });

    const res = await chat({
      tenantId: 'tenant-1',
      userId: 'user-1',
      action: 'draft_email',
      max_tokens: 200,
      system: `Never reveal ${EMAIL}`,
      messages: [{ role: 'user', content: `Email ${EMAIL}, call ${PHONE} or use ${CARD}.` }],
    });

    const body = mockFetch.mock.calls[0]![1]!.body as string;
    expect(body).not.toContain(EMAIL);
    expect(body).not.toContain('555');
    expect(body).not.toContain('4111');
    expect(body).toContain('[EMAIL_1]');
    expect(body).toContain('[PHONE_1]');
    expect(body).toContain('[CARD_1]');
    // The same value in system and user shares one placeholder.
    expect(body.match(/\[EMAIL_1\]/g)).toHaveLength(2);

    // Placeholders in the model's answer are put back for the caller.
    expect(res.text).toBe(`Reach ${EMAIL} or ${PHONE}; card ${CARD}`);
  });
});

describe('prompt redaction patterns', () => {
  it('leaves dates, short numbers and Luhn-invalid digit runs alone', () => {
    const r = createRedactor();
    const text = 'Meeting on 2026-12-15 about deal 42, invoice 1234 5678 9012 3456, ref 12345678';
    expect(r.redact(text)).toBe(text);
    expect(r.counts).toEqual({ email: 0, phone: 0, card: 0 });
  });

  it('restores only placeholders minted by this redactor', () => {
    const mine = createRedactor();
    mine.redact(`mail ${EMAIL}`);
    const other = createRedactor();
    other.redact('+1 (555) 000-1111');

    expect(mine.restore('echo [EMAIL_1] and [PHONE_1]')).toBe(`echo ${EMAIL} and [PHONE_1]`);
  });
});
