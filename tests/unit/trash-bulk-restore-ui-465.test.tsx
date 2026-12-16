// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #465 — the trash page had one Restore button per row and no selection UI.
 *
 * These cases pin the page-level half of the bulk restore: row checkboxes,
 * select-all-on-page, the bulk bar's Restore N action, the PATCH body it sends,
 * the summary toast, the retry-friendly handling of partial failures, and the
 * disabled state while the request is in flight.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

const h = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  fetchMock: vi.fn(),
}));

vi.mock('@/lib/query/client', () => ({
  useApiQuery: () => ({
    data: { data: trashRows },
    isLoading: false,
    error: null,
    refetch: vi.fn(),
  }),
}));
vi.mock('@/components/ui/confirm-dialog', () => ({
  confirmThen: (_message: string, fn: () => unknown) => fn(),
}));
vi.mock('react-hot-toast', () => ({
  default: { success: h.toastSuccess, error: h.toastError },
}));

import TrashPage from '@/app/tenant/trash/page';

const trashRows = [
  { id: 't1', name: 'Northwind Trading', resource_type: 'company', email: null, extra: null, deleted_at: '2026-02-20T00:00:00.000Z', days_remaining: 16 },
  { id: 't2', name: 'Priya Raman', resource_type: 'contact', email: 'priya@corp.test', extra: null, deleted_at: '2026-03-01T00:00:00.000Z', days_remaining: 2 },
  { id: 't3', name: 'Big Deal', resource_type: 'deal', email: null, extra: null, deleted_at: '2026-03-02T00:00:00.000Z', days_remaining: 12 },
];

const tree = (node: ReactNode) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { mutations: { retry: false } } })}>
    {node}
  </QueryClientProvider>
);

const open = () => render(tree(<TrashPage />));

const okResponse = (results: Array<{ id: string; resource_type: string; status: string }>) => ({
  ok: true,
  status: 200,
  json: async () => ({ ok: true, results }),
});

beforeEach(() => {
  h.toastSuccess.mockClear();
  h.toastError.mockClear();
  h.fetchMock.mockReset();
  vi.stubGlobal('fetch', h.fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('trash bulk restore UI (#465)', () => {
  it('selects rows and shows the Restore N action', () => {
    open();
    expect(screen.queryByRole('button', { name: /^Restore \d/ })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Select Priya Raman' }));
    fireEvent.click(screen.getByRole('button', { name: 'Select Big Deal' }));

    expect(screen.getByText('2 selected')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Restore 2' })).toBeTruthy();
    expect(screen.getByText('2 of 3 selected')).toBeTruthy();
  });

  it('select-all-on-page selects every row in the filtered view', () => {
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Select all items on this page' }));
    expect(screen.getByText('3 selected')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Restore 3' })).toBeTruthy();

    // A second click is a deselect-all.
    fireEvent.click(screen.getByRole('button', { name: 'Deselect all items on this page' }));
    expect(screen.queryByRole('button', { name: /^Restore \d/ })).toBeNull();
  });

  it('sends id + resource_type pairs and summarizes the successes', async () => {
    h.fetchMock.mockResolvedValue(
      okResponse([
        { id: 't2', resource_type: 'contact', status: 'restored' },
        { id: 't3', resource_type: 'deal', status: 'restored' },
      ]),
    );
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Select Priya Raman' }));
    fireEvent.click(screen.getByRole('button', { name: 'Select Big Deal' }));
    fireEvent.click(screen.getByRole('button', { name: 'Restore 2' }));

    await waitFor(() => expect(h.fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = h.fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/tenant/trash');
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(String(init.body))).toEqual({
      items: [
        { id: 't2', resource_type: 'contact' },
        { id: 't3', resource_type: 'deal' },
      ],
    });
    await waitFor(() => expect(h.toastSuccess).toHaveBeenCalledWith('2 items restored'));
  });

  it('names the failure counts and keeps the failed rows selected for a retry', async () => {
    h.fetchMock.mockResolvedValue(
      okResponse([
        { id: 't2', resource_type: 'contact', status: 'restored' },
        { id: 't3', resource_type: 'deal', status: 'denied' },
      ]),
    );
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Select Priya Raman' }));
    fireEvent.click(screen.getByRole('button', { name: 'Select Big Deal' }));
    fireEvent.click(screen.getByRole('button', { name: 'Restore 2' }));

    await waitFor(() =>
      expect(h.toastError).toHaveBeenCalledWith('1 restored · 1 not restored · 1 denied'),
    );
    // The restored row leaves the selection; the denied one stays for a retry.
    expect(screen.getByText('1 selected')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Restore 1' })).toBeTruthy();
  });

  it('disables the restore action while the request is in flight', async () => {
    let resolveFetch: (value: unknown) => void = () => {};
    h.fetchMock.mockImplementation(() => new Promise((resolve) => { resolveFetch = resolve; }));
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Select Priya Raman' }));
    const restore = screen.getByRole('button', { name: 'Restore 1' }) as HTMLButtonElement;
    fireEvent.click(restore);

    await waitFor(() => expect(restore.disabled).toBe(true));

    resolveFetch(okResponse([{ id: 't2', resource_type: 'contact', status: 'restored' }]));
    await waitFor(() => expect(h.toastSuccess).toHaveBeenCalledWith('1 item restored'));
  });
});
