// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4393 — on the tenant tickets list, the row's select toggle and its
 * trailing chevron were unnamed icon-only buttons, and the keyboard-
 * operable row content (#3857) announced its entire descendant text as its
 * name. Now: the toggle is "Select ticket <subject>" with aria-pressed,
 * the row content is "View ticket <subject>", and the chevron — a visual
 * duplicate of the row button immediately before it, same destination —
 * is aria-hidden + tabIndex={-1} so AT/keyboard users get exactly one
 * stops per row action (mouse hover/click unchanged).
 */
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const pushSpy = vi.hoisted(() => vi.fn());
const ROW = {
  id: 'tk-1', subject: 'Scanner pairs then drops', body: 'Reproducible on dock 3.',
  status: 'open', priority: 'urgent', category: 'hardware',
  created_at: '2026-10-01T00:00:00Z', first_name: 'Kestrel', last_name: 'Vane', assigned_name: null,
};

vi.mock('@/lib/query/client', () => ({
  useApiQuery: (_key: unknown, url: string) =>
    String(url).includes('/api/tenant/tickets?')
      ? { data: { data: [ROW], total: 1 }, error: null, isLoading: false, refetch: vi.fn() }
      : { data: undefined, error: null, isLoading: false, refetch: vi.fn() },
}));
vi.mock('react-hot-toast', () => ({
  default: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));
vi.mock('@/components/ui/confirm-dialog', () => ({
  confirmThen: (_message: string, fn: () => unknown) => fn(),
  ConfirmDialog: () => null,
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushSpy, replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/tenant/tickets',
}));
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => <a href={href}>{children}</a>,
}));

import TicketsPage from '@/app/tenant/tickets/page';

function mount() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}>
      <TicketsPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => { vi.clearAllMocks(); pushSpy.mockClear(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('#4393: ticket row controls are named', () => {
  it('select toggle is named per ticket and declares pressed state', () => {
    mount();
    const toggle = screen.getByRole('button', { name: 'Select ticket Scanner pairs then drops' });
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(toggle);
    expect(screen.getByRole('button', { name: 'Select ticket Scanner pairs then drops' }).getAttribute('aria-pressed')).toBe('true');
    expect(pushSpy).not.toHaveBeenCalled();
  });

  it('row content is a single "View ticket" button (chevron hidden from AT)', () => {
    mount();
    const viewButtons = screen.getAllByRole('button', { name: 'View ticket Scanner pairs then drops' });
    expect(viewButtons).toHaveLength(1);
    expect(viewButtons[0]!.tabIndex).toBe(0);

    fireEvent.keyDown(viewButtons[0]!, { key: 'Enter' });
    expect(pushSpy).toHaveBeenCalledWith('/tenant/tickets/tk-1');
  });

  it('chevron remains mouse-clickable but is not focusable', () => {
    mount();
    const hidden = document.querySelector<HTMLButtonElement>('button[aria-hidden="true"]');
    expect(hidden).toBeTruthy();
    expect(hidden!.tabIndex).toBe(-1);
    fireEvent.click(hidden!);
    expect(pushSpy).toHaveBeenCalledWith('/tenant/tickets/tk-1');
  });
});
