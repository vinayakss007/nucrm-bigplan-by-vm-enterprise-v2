// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render } from '@testing-library/react';
import CsrfProvider, { CSRF_REFRESH_FAILED } from '@/components/shared/csrf-provider';

vi.mock('@/lib/client-logger', () => ({ clientLogError: vi.fn() }));

beforeEach(() => { document.cookie = 'nucrm_csrf_token=; Max-Age=0'; });
afterEach(() => vi.unstubAllGlobals());

describe('#4127: a failed CSRF refresh does not send an unauthenticated write', () => {
  it('rejects with a clear message and never reaches the target endpoint', async () => {
    const original = vi.fn(async (input: unknown) => {
      if (String(input).includes('/api/auth/csrf-token')) throw new Error('network down');
      return { ok: true, status: 200 } as Response;
    });
    vi.stubGlobal('fetch', original);
    render(<CsrfProvider />);
    await expect(fetch('/api/tenant/notes/bulk', { method: 'POST' })).rejects.toThrow(CSRF_REFRESH_FAILED);
    expect(original.mock.calls.some(([url]) => String(url).includes('notes/bulk'))).toBe(false);
  });

  it('a healthy refresh still attaches the token and sends the write', async () => {
    document.cookie = 'nucrm_csrf_token=abc123';
    const original = vi.fn(async () => ({ ok: true, status: 200 }) as Response);
    vi.stubGlobal('fetch', original);
    render(<CsrfProvider />);
    await fetch('/api/tenant/notes/bulk', { method: 'POST' });
    expect(original.mock.calls.length).toBe(1);
    const headers = (original.mock.calls[0][1] as RequestInit).headers as Headers;
    expect(headers.get('x-csrf-token')).toBe('abc123');
  });
});
