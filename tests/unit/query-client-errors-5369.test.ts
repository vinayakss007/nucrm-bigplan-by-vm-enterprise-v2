import { describe, it, expect, vi, afterEach } from 'vitest';
import { apiFetcher, ApiQueryError, makeQueryClient } from '@/lib/query/client';

afterEach(() => vi.unstubAllGlobals());

const respond = (status: number, body: unknown) =>
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })));

describe('#5369 apiFetcher keeps the status-code message and exposes the server reason', () => {
  it('message stays "Request failed (N)" (pages and tests rely on it); serverMessage carries the reason', async () => {
    respond(403, { error: 'Module not active: forms-builder' });
    await expect(apiFetcher('/api/tenant/forms')).rejects.toMatchObject({
      message: 'Request failed (403)', status: 403, serverMessage: 'Module not active: forms-builder',
    });
  });
});

describe('#5369 retry policy', () => {
  const retry = makeQueryClient().getDefaultOptions().queries!.retry as (n: number, e: unknown) => boolean;
  it('does not retry 4xx, except 408 and 429', () => {
    for (const status of [400, 401, 403, 404, 409]) expect(retry(0, new ApiQueryError('x', status, {}))).toBe(false);
    for (const status of [408, 429]) expect(retry(0, new ApiQueryError('x', status, {}))).toBe(true);
  });
  it('still retries 5xx and network errors twice, then stops', () => {
    expect(retry(0, new ApiQueryError('x', 503, {}))).toBe(true);
    expect(retry(1, new TypeError('network'))).toBe(true);
    expect(retry(2, new ApiQueryError('x', 503, {}))).toBe(false);
  });
});

describe('#5369 the forms page leads with the server reason', () => {
  it('prefers serverMessage over the bare status message', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync('app/tenant/forms/page.tsx', 'utf8');
    expect(src).toContain("formsError?.serverMessage || formsError?.message");
  });
});
