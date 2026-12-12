// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4492: fetchJsonSafe attaches the CSRF token itself for same-origin
 * mutating API calls, instead of relying solely on CsrfProvider's global
 * fetch monkey-patch (which is installed in an effect — child effects run
 * first, so early requests used to go out token-less and 403 at the proxy).
 * These tests call the helper with NO provider mounted: the header must
 * come from fetch-json alone.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fetchJsonSafe } from '@/lib/fetch-json';

function okResponse(): Response {
  return {
    ok: true,
    status: 200,
    json: async () => ({ ok: true }),
  } as unknown as Response;
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  document.cookie = 'nucrm_csrf_token=test-csrf-123';
  fetchMock = vi.fn(async () => okResponse());
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.cookie = 'nucrm_csrf_token=; Max-Age=0';
});

function sentInit(): RequestInit {
  return (fetchMock.mock.calls[0]?.[1] ?? {}) as RequestInit;
}

describe('fetchJsonSafe CSRF attach (#4492)', () => {
  it('attaches X-CSRF-Token from the cookie on POST /api calls', async () => {
    const out = await fetchJsonSafe('/api/tenant/notes', { method: 'POST', body: '{}' });
    expect(out.status).toBe('ok');
    expect(new Headers(sentInit().headers).get('X-CSRF-Token')).toBe('test-csrf-123');
  });

  it('attaches on PUT/PATCH/DELETE too', async () => {
    for (const method of ['PUT', 'PATCH', 'DELETE']) {
      fetchMock.mockClear();
      await fetchJsonSafe('/api/tenant/notes/1', { method });
      expect(new Headers(sentInit().headers).get('X-CSRF-Token'), method).toBe('test-csrf-123');
    }
  });

  it('does not attach on GET', async () => {
    await fetchJsonSafe('/api/tenant/notes');
    expect(new Headers(sentInit().headers).get('X-CSRF-Token')).toBeNull();
  });

  it('does not attach to cross-origin URLs', async () => {
    await fetchJsonSafe('https://hooks.example.com/notify', { method: 'POST', body: '{}' });
    expect(new Headers(sentInit().headers).get('X-CSRF-Token')).toBeNull();
  });

  it('does not attach outside /api/', async () => {
    await fetchJsonSafe('/portal/login', { method: 'POST', body: '{}' });
    expect(new Headers(sentInit().headers).get('X-CSRF-Token')).toBeNull();
  });

  it('respects a caller-supplied X-CSRF-Token', async () => {
    await fetchJsonSafe('/api/tenant/notes', {
      method: 'POST',
      headers: { 'X-CSRF-Token': 'caller-value' },
    });
    expect(new Headers(sentInit().headers).get('X-CSRF-Token')).toBe('caller-value');
  });

  it('sends without the header when no cookie exists (provider patch may still recover it)', async () => {
    document.cookie = 'nucrm_csrf_token=; Max-Age=0';
    const out = await fetchJsonSafe('/api/tenant/notes', { method: 'POST', body: '{}' });
    expect(out.status).toBe('ok');
    expect(new Headers(sentInit().headers).get('X-CSRF-Token')).toBeNull();
  });

  it('preserves caller headers and body when attaching', async () => {
    await fetchJsonSafe('/api/tenant/notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"title":"x"}',
    });
    const init = sentInit();
    const headers = new Headers(init.headers);
    expect(headers.get('Content-Type')).toBe('application/json');
    expect(headers.get('X-CSRF-Token')).toBe('test-csrf-123');
    expect(init.body).toBe('{"title":"x"}');
  });
});
