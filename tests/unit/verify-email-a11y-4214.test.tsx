// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const nav = vi.hoisted(() => ({ useSearchParams: vi.fn() }));
vi.mock('next/navigation', () => nav);
vi.mock('@/lib/fetch-json', () => ({ fetchJsonOrThrow: vi.fn() }));

import { fetchJsonOrThrow } from '@/lib/fetch-json';
import VerifyEmailPage from '@/app/auth/verify-email/page';

function renderVerifyEmail() {
  const queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false }, queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <VerifyEmailPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('#4214 verify-email feedback and focus', () => {
  it('announces success, focuses the heading, and does not auto-navigate', async () => {
    nav.useSearchParams.mockReturnValue(new URLSearchParams('token=abc'));
    vi.mocked(fetchJsonOrThrow).mockResolvedValue({ ok: true, email: 'person@example.com' });

    renderVerifyEmail();

    const heading = await screen.findByRole('heading', { name: 'Email verified!' });
    await waitFor(() => expect(document.activeElement).toBe(heading));

    const status = screen.getByRole('status');
    expect(status.getAttribute('aria-live')).toBe('polite');
    expect(status.getAttribute('aria-atomic')).toBe('true');
    expect(screen.getByText('person@example.com is now verified.')).toBeTruthy();
    expect(screen.queryByText(/redirecting/i)).toBeNull();

    const continueLink = screen.getByRole('link', { name: 'Continue to dashboard' });
    expect(continueLink.getAttribute('href')).toBe('/tenant/dashboard');
  });

  it('announces a missing token as an alert and focuses the error heading', async () => {
    nav.useSearchParams.mockReturnValue(new URLSearchParams(''));

    renderVerifyEmail();

    const heading = await screen.findByRole('heading', { name: 'Verification failed' });
    await waitFor(() => expect(document.activeElement).toBe(heading));

    const alert = screen.getByRole('alert');
    expect(alert.getAttribute('aria-live')).toBe('assertive');
    expect(alert.getAttribute('aria-atomic')).toBe('true');
    expect(screen.getByText('No verification token provided.')).toBeTruthy();
    expect(fetchJsonOrThrow).not.toHaveBeenCalled();
  });
});
