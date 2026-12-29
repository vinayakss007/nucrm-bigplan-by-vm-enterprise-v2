// @vitest-environment jsdom
/**
 * Runtime audit 2026-12-29: module-gated pages showed "Request failed (403)" with a
 * "Try again" button that could never succeed, and TanStack retried every 4xx.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import InlineErrorState from '@/components/shared/inline-error-state';
import { apiFetcher, ApiQueryError, makeQueryClient } from '@/lib/query/client';

function mockFetch(status: number, body: unknown) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status })));
}

afterEach(() => vi.unstubAllGlobals());

describe('apiFetcher keeps the module-not-active reason', () => {
  it('uses the server text for a module-gated 403', async () => {
    mockFetch(403, { error: 'Module not active: sales-quotes' });
    await expect(apiFetcher('/api/tenant/quotes')).rejects.toMatchObject({
      message: 'Module not active: sales-quotes',
      status: 403,
    });
  });

  it('keeps the generic text for other failures', async () => {
    mockFetch(403, { error: 'Forbidden' });
    await expect(apiFetcher('/x')).rejects.toMatchObject({ message: 'Request failed (403)' });
    mockFetch(500, { error: 'Module not active: x' });
    await expect(apiFetcher('/x')).rejects.toMatchObject({ message: 'Request failed (500)' });
  });
});

describe('query retry policy', () => {
  const retry = makeQueryClient().getDefaultOptions().queries!.retry as (n: number, e: unknown) => boolean;

  it('does not retry a 4xx', () => {
    for (const s of [400, 403, 404, 429]) expect(retry(0, new ApiQueryError('x', s, {}))).toBe(false);
  });

  it('retries a 5xx or network error twice', () => {
    expect(retry(0, new ApiQueryError('x', 500, {}))).toBe(true);
    expect(retry(1, new Error('network'))).toBe(true);
    expect(retry(2, new Error('network'))).toBe(false);
  });
});

describe('InlineErrorState', () => {
  it('offers Open Modules instead of a futile retry', () => {
    render(<InlineErrorState message="Failed to load quotes: Module not active: sales-quotes" onRetry={() => {}} />);
    expect(screen.getByRole('link', { name: /Open Modules/ }).getAttribute('href')).toBe('/tenant/modules');
    expect(screen.queryByRole('button', { name: /Try again/ })).toBeNull();
  });

  it('keeps Try again for other errors', () => {
    render(<InlineErrorState message="Failed to load quotes: Request failed (500)" onRetry={() => {}} />);
    expect(screen.getByRole('button', { name: /Try again/ })).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Open Modules/ })).toBeNull();
  });
});
