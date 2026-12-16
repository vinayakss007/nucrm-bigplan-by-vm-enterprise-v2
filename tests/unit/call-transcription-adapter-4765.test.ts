/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4765 — speech-to-text adapter and conversation-intelligence fallback.
 *
 * The recording URL is tenant data (SSRF-guarded fetch), the provider call
 * carries the tenant's stored key, and every failure is a typed result. No
 * test reaches a live provider: `safeFetch` is routed to a stubbed `fetch`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/lib/errors-server', () => ({ logError: vi.fn().mockResolvedValue(undefined) }));

vi.mock('@/lib/security/ssrf', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/security/ssrf')>();
  return {
    ...actual,
    safeFetch: ((input: RequestInfo | URL, init?: RequestInit) =>
      globalThis.fetch(input as string, init)) as typeof actual.safeFetch,
  };
});

vi.mock('@/lib/ai/secrets', () => ({ getProviderKey: vi.fn() }));
vi.mock('@/lib/ai/gateway', () => ({ chat: vi.fn() }));

const mockFetch = vi.fn();
global.fetch = mockFetch;

const { transcribeRecording, STT_MAX_RECORDING_BYTES } = await import('@/lib/ai/speech-to-text');
const { getProviderKey } = await import('@/lib/ai/secrets');
const { chat } = await import('@/lib/ai/gateway');
const { deterministicIntelligence, analyzeConversation } = await import('@/lib/ai/conversation-intelligence');
const { SsrfBlockedError } = await import('@/lib/security/ssrf');
const { logError } = await import('@/lib/errors-server');

const RECORDING = 'https://recordings.example.test/call-1.mp3';

const audioResponse = (bytes = new Uint8Array([1, 2, 3, 4]), contentType = 'audio/mpeg') => ({
  ok: true,
  status: 200,
  headers: new Headers({ 'content-type': contentType, 'content-length': String(bytes.byteLength) }),
  arrayBuffer: async () => bytes.buffer,
});

const providerResponse = (body: unknown, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: new Headers({ 'content-type': 'application/json' }),
  json: async () => body,
  text: async () => JSON.stringify(body),
});

const key = (overrides: Partial<{ plaintext: string; baseUrl: string | null; modelOverride: string | null }> = {}) => ({
  plaintext: 'sk-tenant-test', baseUrl: null, modelOverride: null, keyType: 'tenant' as const, ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
  (getProviderKey as ReturnType<typeof vi.fn>).mockResolvedValue(key());
});

describe('speech-to-text adapter maps the provider call (#4765)', () => {
  it('downloads the recording and posts it to the OpenAI-compatible transcriptions endpoint', async () => {
    mockFetch
      .mockResolvedValueOnce(audioResponse())
      .mockResolvedValueOnce(providerResponse({ text: '  Hello from the call.  ' }));

    const result = await transcribeRecording({ tenantId: 'tenant-1', userId: 'user-1', recordingUrl: RECORDING });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.text).toBe('Hello from the call.');
    expect(result.model).toBe('whisper-1');

    expect(mockFetch.mock.calls[0]![0]).toBe(RECORDING);
    expect(mockFetch.mock.calls[0]![1]!.signal).toBeInstanceOf(AbortSignal);

    const [url, init] = mockFetch.mock.calls[1]! as [string, RequestInit];
    expect(url).toBe('https://api.openai.com/v1/audio/transcriptions');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer sk-tenant-test');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    const form = init.body as FormData;
    expect(form).toBeInstanceOf(FormData);
    expect(form.get('model')).toBe('whisper-1');
    expect(form.get('file')).toBeInstanceOf(Blob);
  });

  it('honours the stored base URL and model override', async () => {
    (getProviderKey as ReturnType<typeof vi.fn>).mockResolvedValue(
      key({ baseUrl: 'https://api.groq.com/openai/v1', modelOverride: 'whisper-large-v3' }),
    );
    mockFetch
      .mockResolvedValueOnce(audioResponse())
      .mockResolvedValueOnce(providerResponse({ text: 'ok' }));

    const result = await transcribeRecording({ tenantId: 'tenant-1', userId: null, recordingUrl: RECORDING });

    expect(result.ok).toBe(true);
    const [url, init] = mockFetch.mock.calls[1]! as [string, RequestInit];
    expect(url).toBe('https://api.groq.com/openai/v1/audio/transcriptions');
    expect((init.body as FormData).get('model')).toBe('whisper-large-v3');
  });

  it('answers no_provider_key without touching the network when the tenant has no key', async () => {
    (getProviderKey as ReturnType<typeof vi.fn>).mockResolvedValue(null);

    const result = await transcribeRecording({ tenantId: 'tenant-1', userId: 'user-1', recordingUrl: RECORDING });

    expect(result).toMatchObject({ ok: false, code: 'no_provider_key', retryable: false });
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('refuses an SSRF-blocked recording URL with a clear code', async () => {
    mockFetch.mockRejectedValueOnce(new SsrfBlockedError('host "localhost" resolves to a private network'));

    const result = await transcribeRecording({ tenantId: 'tenant-1', userId: 'user-1', recordingUrl: 'http://localhost/x.mp3' });

    expect(result).toMatchObject({ ok: false, code: 'unsafe_url', retryable: false });
    expect(!result.ok && result.message).toContain('SSRF');
  });

  it('maps a timeout to a retryable timeout result', async () => {
    const timeout = Object.assign(new Error('The operation was aborted'), { name: 'TimeoutError' });
    mockFetch.mockRejectedValue(timeout);

    const result = await transcribeRecording({ tenantId: 'tenant-1', userId: 'user-1', recordingUrl: RECORDING, maxAttempts: 1 });

    expect(result).toMatchObject({ ok: false, code: 'timeout', retryable: true });
  });

  it('refuses a recording over the transcription size limit before calling the provider', async () => {
    mockFetch.mockResolvedValueOnce({
      ...audioResponse(),
      headers: new Headers({ 'content-type': 'audio/mpeg', 'content-length': String(STT_MAX_RECORDING_BYTES + 1) }),
    });

    const result = await transcribeRecording({ tenantId: 'tenant-1', userId: 'user-1', recordingUrl: RECORDING });

    expect(result).toMatchObject({ ok: false, code: 'recording_too_large', retryable: false });
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('retries a transient provider 500 once, then succeeds', async () => {
    mockFetch
      .mockResolvedValueOnce(audioResponse())
      .mockResolvedValueOnce(providerResponse({ error: 'upstream' }, 500))
      .mockResolvedValueOnce(audioResponse())
      .mockResolvedValueOnce(providerResponse({ text: 'second attempt' }));

    const result = await transcribeRecording({ tenantId: 'tenant-1', userId: 'user-1', recordingUrl: RECORDING });

    expect(result).toMatchObject({ ok: true, text: 'second attempt' });
    expect(mockFetch).toHaveBeenCalledTimes(4);
  });

  it('reports a persistent provider error instead of an empty transcript', async () => {
    mockFetch
      .mockResolvedValueOnce(audioResponse())
      .mockResolvedValueOnce(providerResponse({ error: 'boom' }, 500))
      .mockResolvedValueOnce(audioResponse())
      .mockResolvedValueOnce(providerResponse({ error: 'boom' }, 500));

    const result = await transcribeRecording({ tenantId: 'tenant-1', userId: 'user-1', recordingUrl: RECORDING });

    expect(result).toMatchObject({ ok: false, code: 'provider_error', retryable: true });
  });

  it('does not retry an auth failure', async () => {
    mockFetch
      .mockResolvedValueOnce(audioResponse())
      .mockResolvedValueOnce(providerResponse({ error: 'bad key' }, 401));

    const result = await transcribeRecording({ tenantId: 'tenant-1', userId: 'user-1', recordingUrl: RECORDING });

    expect(result).toMatchObject({ ok: false, code: 'no_provider_key', retryable: false });
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('treats a blank provider answer as a retryable empty_transcript', async () => {
    mockFetch
      .mockResolvedValueOnce(audioResponse())
      .mockResolvedValueOnce(providerResponse({ text: '   ' }))
      .mockResolvedValueOnce(audioResponse())
      .mockResolvedValueOnce(providerResponse({ text: '' }));

    const result = await transcribeRecording({ tenantId: 'tenant-1', userId: 'user-1', recordingUrl: RECORDING });

    expect(result).toMatchObject({ ok: false, code: 'empty_transcript', retryable: true });
  });
});

describe('deterministic conversation intelligence (#4765)', () => {
  const transcript =
    'Thanks for taking the call. The renewal price looks great and I am happy with it. ' +
    'I will send the signed order tomorrow. Please schedule the onboarding session next week. ' +
    'The invoice was incorrect, which was frustrating.';

  it('summarizes, scores and extracts action items with no provider', () => {
    const result = deterministicIntelligence(transcript);

    expect(result.source).toBe('fallback');
    expect(result.summary.length).toBeGreaterThan(0);
    expect(result.summary.length).toBeLessThanOrEqual(280);
    expect(result.sentiment.label).toBe('positive');
    expect(result.sentiment.score).toBeGreaterThan(0);
    expect(result.nextSteps).toEqual(
      expect.arrayContaining([expect.stringContaining('send the signed order')]),
    );
    expect(result.nextSteps.length).toBeLessThanOrEqual(3);
  });

  it('is neutral and empty-handed on a transcript with no cues', () => {
    const result = deterministicIntelligence('Hello. The weather is cloudy.');
    expect(result.sentiment.label).toBe('neutral');
    expect(result.sentiment.score).toBe(0);
    expect(result.nextSteps).toEqual([]);
  });

  it('uses the gateway answer when it is valid JSON', async () => {
    (chat as ReturnType<typeof vi.fn>).mockResolvedValue({
      text: '```json\n{"summary":"Renewal call.","sentiment":"positive","sentiment_score":0.8,"next_steps":["Send order"]}\n```',
      provider: 'openai', model: 'gpt-4o-mini',
    });

    const result = await analyzeConversation({ tenantId: 'tenant-1', userId: 'user-1', transcript, callId: 'call-1' });

    expect(result).toMatchObject({ source: 'ai', summary: 'Renewal call.', provider: 'openai' });
    expect(result.sentiment).toEqual({ score: 0.8, label: 'positive' });
    expect(result.nextSteps).toEqual(['Send order']);
  });

  it('falls back when the gateway throws', async () => {
    (chat as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('no provider enabled'));

    const result = await analyzeConversation({ tenantId: 'tenant-1', userId: 'user-1', transcript, callId: 'call-1' });

    expect(result.source).toBe('fallback');
    expect(result.summary.length).toBeGreaterThan(0);
    expect(logError).toHaveBeenCalled();
  });

  it('falls back when the gateway answer is not valid JSON', async () => {
    (chat as ReturnType<typeof vi.fn>).mockResolvedValue({ text: 'I am not JSON', provider: 'openai', model: 'm' });

    const result = await analyzeConversation({ tenantId: 'tenant-1', userId: 'user-1', transcript, callId: 'call-1' });

    expect(result.source).toBe('fallback');
  });
});
