// @vitest-environment jsdom
/**
 * #5303 (d): while a workspace's "2FA required" grace period runs, members
 * without TOTP get a dismissible banner with the deadline and a link to the
 * setup page. /api/tenant/me reports two_factor_required(_by); dismissal is
 * remembered per user and deadline.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { render, screen, waitFor, fireEvent, cleanup } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import TwoFactorRequiredBanner, { twoFactorBannerText } from '@/components/tenant/two-factor-required-banner';

const resp = (body: unknown) => ({ ok: true, status: 200, json: async () => body, headers: new Headers({ 'content-type': 'application/json' }) }) as Response;
const DEADLINE = '2027-01-06T12:00:00.000Z';

function mount(me: unknown) {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(resp(me)));
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><TwoFactorRequiredBanner /></QueryClientProvider>);
}

beforeEach(() => localStorage.clear());
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('2FA grace-period banner (#5303 d)', () => {
  it('shows the deadline and links to the setup page', async () => {
    mount({ user_id: 'u1', two_factor_required: true, two_factor_required_by: DEADLINE });
    const text = twoFactorBannerText(DEADLINE);
    expect(text).toMatch(/requires two-factor sign-in by .*2027/);
    await waitFor(() => expect(screen.getByText(text, { exact: false })).toBeTruthy());
    expect(screen.getByRole('link', { name: 'Set it up now' }).getAttribute('href')).toBe('/auth/two-factor-setup');
  });

  it('dismissing hides it and is remembered for that deadline only', async () => {
    const view = mount({ user_id: 'u1', two_factor_required: true, two_factor_required_by: DEADLINE });
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss two-factor reminder' }));
    expect(screen.queryByRole('link', { name: 'Set it up now' })).toBeNull();
    expect(localStorage.getItem(`two_factor_banner_dismissed_u1_${DEADLINE}`)).toBe('true');
    view.unmount();

    mount({ user_id: 'u1', two_factor_required: true, two_factor_required_by: DEADLINE });
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole('link', { name: 'Set it up now' })).toBeNull();
    cleanup();

    mount({ user_id: 'u1', two_factor_required: true, two_factor_required_by: '2027-02-01T00:00:00.000Z' });
    expect(await screen.findByRole('link', { name: 'Set it up now' })).toBeTruthy();
  });

  it('renders nothing when the policy does not apply', async () => {
    mount({ user_id: 'u1', two_factor_required: false, two_factor_required_by: null });
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole('link', { name: 'Set it up now' })).toBeNull();
  });

  it('falls back to undated text without a deadline', () => {
    expect(twoFactorBannerText(null)).toBe('Your workspace requires two-factor sign-in.');
    expect(twoFactorBannerText('not a date')).toBe('Your workspace requires two-factor sign-in.');
  });

  it('is mounted in the tenant shell', () => {
    expect(readFileSync('components/tenant/layout/shell.tsx', 'utf8')).toContain('<TwoFactorRequiredBanner/>');
  });
});
