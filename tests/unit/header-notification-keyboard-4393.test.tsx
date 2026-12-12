// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4393 — a header notification row (components/tenant/layout/header.tsx) was
 * a mouse-only div onClick: mark-as-read + navigate were unreachable by
 * keyboard. The row contains no nested interactives, so per the #4481
 * precedent it is now a focusable button opened by Enter/Space, named
 * "Open notification: <title>". Mouse behaviour is unchanged.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const nav = vi.hoisted(() => ({ push: vi.fn() }));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: nav.push, refresh: vi.fn(), replace: vi.fn(), pathname: '/tenant' }),
}));
vi.mock('next-themes', () => ({
  useTheme: () => ({ theme: 'light', setTheme: vi.fn() }),
}));
vi.mock('@/components/shared/bug-report-button', () => ({ default: () => null }));
vi.mock('@/lib/use-notifications', () => ({
  useNotifications: () => ({ unreadCount: 1, connected: true, transport: 'socket' }),
}));
vi.mock('@/lib/i18n/provider', () => ({
  useTranslation: () => ({ locale: 'en', setLocale: vi.fn(), locales: { en: 'English' }, t: (k: string) => k }),
}));

import TenantHeader from '@/components/tenant/layout/header';
import type { TenantInfo, ProfileInfo } from '@/components/tenant/layout/types';

const tenant = { primary_color: '#7c3aed' } as unknown as TenantInfo;
const profile = { full_name: 'Test User', email: 't@t.com' } as unknown as ProfileInfo;
const notification = {
  id: 'n1', type: 'alert', title: 'Server rebooted', body: 'At 03:00 UTC',
  link: '/tenant/tickets', read_at: null, is_read: false, created_at: '2026-12-12T03:00:00Z',
};

const resp = (body: unknown, ok = true, status = 200) => ({ ok, status, json: async () => body }) as Response;

async function mountOpenPanel() {
  vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'PATCH') return resp({ ok: true });
    if (url.includes('/unread')) return resp({ count: 1 });
    return resp({ data: [notification] });
  }));
  render(<TenantHeader tenant={tenant} profile={profile} roleSlug="admin" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Notifications, 1 unread' }));
  return screen.findByRole('button', { name: 'Open notification: Server rebooted' });
}

const patchCalls = () =>
  vi.mocked(fetch).mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'PATCH');

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); nav.push.mockClear(); });

describe('#4393: header notification rows are keyboard operable', () => {
  it('Enter marks the notification read and navigates to its link', async () => {
    const row = await mountOpenPanel();
    expect(row.tabIndex).toBe(0);
    expect(row.className).toContain('focus-visible:ring-2');

    fireEvent.keyDown(row, { key: 'Enter' });
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/tenant/tickets'));
    expect(patchCalls().length).toBeGreaterThan(0);
    // Panel closes on activation, same as mouse click.
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Open notification: Server rebooted' })).toBeNull());
  });

  it('Space activates (defaultPrevented) and unrelated keys do not', async () => {
    const row = await mountOpenPanel();

    fireEvent.keyDown(row, { key: 'a' });
    expect(nav.push).not.toHaveBeenCalled();
    expect(patchCalls()).toHaveLength(0);

    // fireEvent returns false when the handler calls preventDefault().
    expect(fireEvent.keyDown(row, { key: ' ' })).toBe(false);
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/tenant/tickets'));
  });

  it('mouse click still marks read and navigates', async () => {
    const row = await mountOpenPanel();
    fireEvent.click(row);
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/tenant/tickets'));
    expect(patchCalls().length).toBeGreaterThan(0);
  });
});
