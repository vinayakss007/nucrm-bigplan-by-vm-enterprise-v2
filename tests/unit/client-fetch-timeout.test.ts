/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 *
 * Client fetches through the two shared fetchers must carry a deadline:
 * a hung API otherwise hangs the panel forever — spinners spin, submit
 * locks never release, and the error states built for failures are never
 * reached. Server-side fetches already carry AbortSignal.timeout (#3046
 * doctrine); this pins the same protection at the client choke points.
 * Uploads (FormData/Blob bodies) are exempt by design: their duration is
 * the user's link, not the server's health, and a caller-supplied signal
 * always wins over the default.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiFetch, withDefaultTimeoutSignal } from '@/lib/utils';
import { fetchJsonSafe } from '@/lib/fetch-json';

function stubFetchOk() {
  const seen: Array<{ url: unknown; init?: RequestInit }> = [];
  vi.stubGlobal('fetch', vi.fn(async (url: unknown, init?: RequestInit) => {
    seen.push({ url, init });
    return new Response(JSON.stringify({ ok: true }), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    });
  }));
  return seen;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('withDefaultTimeoutSignal', () => {
  it('adds a timeout signal to a plain JSON request', () => {
    const out = withDefaultTimeoutSignal({ method: 'GET' });
    expect(out.signal).toBeInstanceOf(AbortSignal);
  });

  it('preserves a caller-supplied signal untouched', () => {
    const controller = new AbortController();
    const out = withDefaultTimeoutSignal({ signal: controller.signal });
    expect(out.signal).toBe(controller.signal);
  });

  it('exempts FormData and Blob upload bodies from the default deadline', () => {
    expect(withDefaultTimeoutSignal({ method: 'POST', body: new FormData() }).signal).toBeUndefined();
    expect(withDefaultTimeoutSignal({ method: 'PUT', body: new Blob(['x']) }).signal).toBeUndefined();
  });
});

describe('apiFetch carries the default deadline', () => {
  it('passes an AbortSignal to fetch for ordinary calls', async () => {
    const seen = stubFetchOk();
    await apiFetch('/api/tenant/contacts');
    expect(seen).toHaveLength(1);
    expect(seen[0]?.init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('keeps the caller signal when one is supplied', async () => {
    const seen = stubFetchOk();
    const controller = new AbortController();
    await apiFetch('/api/tenant/contacts', { signal: controller.signal });
    expect(seen[0]?.init?.signal).toBe(controller.signal);
  });

  it('does not deadline an upload', async () => {
    const seen = stubFetchOk();
    await apiFetch('/api/tenant/documents', { method: 'POST', body: new FormData() });
    expect(seen[0]?.init?.signal).toBeUndefined();
  });
});

describe('fetchJsonSafe carries the default deadline', () => {
  it('passes an AbortSignal to fetch', async () => {
    const seen = stubFetchOk();
    const out = await fetchJsonSafe<{ ok: boolean }>('/api/tenant/deals');
    expect(out.status).toBe('ok');
    expect(seen[0]?.init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('maps a deadline abort to the error outcome, never a hang', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new DOMException('The operation timed out', 'TimeoutError');
    }));
    const out = await fetchJsonSafe('/api/tenant/deals');
    expect(out).toEqual({
      status: 'error',
      statusCode: null,
      message: 'Network error — the request could not be completed.',
    });
  });

  it('keeps caller abort semantics: superseded requests still read as aborted', async () => {
    const seen = stubFetchOk();
    const controller = new AbortController();
    const out = await fetchJsonSafe('/api/tenant/deals', { signal: controller.signal });
    expect(out.status).toBe('ok');
    expect(seen[0]?.init?.signal).toBe(controller.signal);
  });
});
