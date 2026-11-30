// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createCsrfFetch, CsrfRefreshError } from '@/components/shared/csrf-provider';

const API = 'http://localhost:3000/api/tenant/documents';

function setToken(value: string | null) {
  document.cookie = `nucrm_csrf_token=${value ?? ''}; path=/; max-age=${value ? 3600 : 0}`;
}

describe('CSRF token refresh failure (#4127)', () => {
  beforeEach(() => setToken(null));

  it('attaches the existing token to same-origin mutations', async () => {
    setToken('tok-1');
    const original = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    await createCsrfFetch(original)(API, { method: 'POST' });
    const headers = original.mock.calls[0]![1]!.headers as Headers;
    expect(headers.get('X-CSRF-Token')).toBe('tok-1');
  });

  it('rejects visibly instead of sending an unauthenticated write when refresh fails', async () => {
    const original = vi.fn().mockRejectedValue(new Error('network down'));
    await expect(createCsrfFetch(original)(API, { method: 'POST' }))
      .rejects.toBeInstanceOf(CsrfRefreshError);
    expect(original).toHaveBeenCalledTimes(1);
    expect(original.mock.calls[0]![0]).toBe('/api/auth/csrf-token');
  });

  it('rejects when refresh succeeds but no token was issued', async () => {
    const original = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    await expect(createCsrfFetch(original)(API, { method: 'DELETE' }))
      .rejects.toBeInstanceOf(CsrfRefreshError);
    expect(original).toHaveBeenCalledTimes(1);
  });

  it('leaves safe GET requests untouched', async () => {
    const original = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    await createCsrfFetch(original)(API, { method: 'GET' });
    expect(original).toHaveBeenCalledWith(API, { method: 'GET' });
  });
});
