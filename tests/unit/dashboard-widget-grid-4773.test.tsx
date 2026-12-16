// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4773 — the dashboard layout API stored positions per user, but the grid
 * only rendered them: no reorder, no hide, no picker. These tests drive the new
 * UI controls against a mocked fetch and assert the exact PUT bodies.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('next/dynamic', () => ({ default: () => () => null }));
vi.mock('@/components/tenant/dashboard/widget-wrapper', () => ({
  LazyWidget: ({ children }: { children: (p: Record<string, unknown>) => React.ReactNode }) => <>{children({})}</>,
}));

const WIDGETS: Record<string, { name: string; defaultSize: string }> = {
  'stats-contacts': { name: 'Contacts', defaultSize: '1x1' },
  'stats-pipeline': { name: 'Pipeline', defaultSize: '2x1' },
  'tasks-list': { name: 'Tasks', defaultSize: '1x1' },
};
vi.mock('@/components/tenant/dashboard/widget-registry', () => ({
  getWidget: (id: string) => (WIDGETS[id] ? { id, ...WIDGETS[id], apiEndpoint: '/x', category: 'core', description: '', minPlan: 'free', refreshInterval: 0 } : undefined),
}));

const toastError = vi.fn();
vi.mock('react-hot-toast', () => ({ default: { error: (...a: unknown[]) => toastError(...a) } }));

const fetchJson = vi.fn();
vi.mock('@/lib/fetch-json', () => ({ fetchJsonOrThrow: (...a: unknown[]) => fetchJson(...a) }));

import { WidgetGrid } from '@/components/tenant/dashboard/widget-grid';
import type { DashboardLayoutItem } from '@/types/dashboard';

const LAYOUT: DashboardLayoutItem[] = [
  { widget: 'stats-contacts', position: 0, size: '1x1' },
  { widget: 'stats-pipeline', position: 1, size: '2x1' },
];

const renderGrid = (layout: DashboardLayoutItem[] = LAYOUT) =>
  render(<WidgetGrid layout={layout} tenantId="t1" userId="u1" isAdmin={false} />);

const putBody = () => {
  const call = fetchJson.mock.calls.find(([url, init]) => url === '/api/tenant/dashboard/layout' && (init as { method?: string })?.method === 'PUT');
  return call ? JSON.parse((call[1] as { body: string }).body) as { layout: DashboardLayoutItem[] } : null;
};

beforeEach(() => {
  fetchJson.mockReset();
  fetchJson.mockResolvedValue({ ok: true });
});

describe('dashboard widget customization (#4773)', () => {
  it('writes nothing until the user customizes', () => {
    renderGrid();
    expect(fetchJson).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Customize' })).toBeTruthy();
  });

  it('hides a widget by removing it from the layout and re-packing positions', async () => {
    renderGrid();
    fireEvent.click(screen.getByRole('button', { name: 'Customize' }));
    fireEvent.click(screen.getByRole('button', { name: 'Hide Contacts' }));

    await waitFor(() => expect(putBody()).not.toBeNull());
    expect(putBody()!.layout).toEqual([
      { widget: 'stats-pipeline', position: 0, size: '2x1' },
    ]);
  });

  it('re-adds a hidden widget from the picker', async () => {
    renderGrid([{ widget: 'stats-contacts', position: 0, size: '1x1' }]);
    fireEvent.click(screen.getByRole('button', { name: 'Customize' }));
    fireEvent.change(screen.getByLabelText('Add widget'), { target: { value: 'tasks-list' } });

    await waitFor(() => expect(putBody()).not.toBeNull());
    expect(putBody()!.layout).toEqual([
      { widget: 'stats-contacts', position: 0, size: '1x1' },
      { widget: 'tasks-list', position: 1, size: '1x1' },
    ]);
  });

  it('restores the API default layout on Reset', async () => {
    fetchJson.mockResolvedValueOnce({ layout: [{ widget: 'stats-pipeline', position: 0, size: '2x1' }] });
    renderGrid();
    fireEvent.click(screen.getByRole('button', { name: 'Customize' }));
    fireEvent.click(screen.getByRole('button', { name: /Reset/ }));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Hide Pipeline' })).toBeTruthy());
    expect(fetchJson).toHaveBeenCalledWith('/api/tenant/dashboard/layout', { method: 'POST' });
  });

  it('rolls back and warns when saving fails', async () => {
    fetchJson.mockRejectedValueOnce(new Error('nope'));
    renderGrid();
    fireEvent.click(screen.getByRole('button', { name: 'Customize' }));
    fireEvent.click(screen.getByRole('button', { name: 'Hide Contacts' }));

    await waitFor(() => expect(toastError).toHaveBeenCalled());
    // the hidden widget is back because the write was refused
    expect(screen.getByRole('button', { name: 'Hide Contacts' })).toBeTruthy();
  });
});
