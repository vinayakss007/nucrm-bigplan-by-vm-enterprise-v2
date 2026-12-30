import { describe, it, expect, vi, afterEach } from 'vitest';
import { apiFetcher, ApiQueryError, makeQueryClient } from '@/lib/query/client';

afterEach(() => vi.unstubAllGlobals());

const respond = (status: number, body: unknown) =>
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })));

describe('#5369 apiFetcher error message', () => {
  it("uses the server's explanation when the body has one", async () => {
    respond(403, { error: 'Module not active: forms-builder' });
    await expect(apiFetcher('/api/tenant/forms')).rejects.toMatchObject({ message: 'Module not active: forms-builder', status: 403 });
  });
  it('also reads { error: { message } } and { message }', async () => {
    respond(400, { error: { code: 'X', message: 'Nope' } });
    await expect(apiFetcher('/x')).rejects.toMatchObject({ message: 'Nope' });
    respond(500, { message: 'Boom' });
    await expect(apiFetcher('/x')).rejects.toMatchObject({ message: 'Boom' });
  });
  it('falls back to the status code when the body says nothing', async () => {
    respond(502, {});
    await expect(apiFetcher('/x')).rejects.toMatchObject({ message: 'Request failed (502)', status: 502 });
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
