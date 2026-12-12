// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4393 — a task row (components/tenant/tasks-client.tsx) navigates from a
 * div onClick, but the row also contains a checkbox, a complete-toggle
 * button and a delete button, so the row itself cannot become role="button"
 * (the #4481 nested-interactive lesson). Instead the title is now a real
 * <button> (keyboard path to the same destination, stopPropagation so the
 * row handler doesn't double-navigate), and the two icon-only row buttons
 * gain accessible names. Mouse row clicks are unchanged.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({ push: vi.fn(), deleteEntity: vi.fn() }));

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/undo', () => ({ showUndoToast: vi.fn() }));
vi.mock('@/lib/use-delete-with-undo', () => ({
  useDeleteWithUndo: () => ({ deleteEntity: mocks.deleteEntity }),
}));

import TenantTasksClient from '@/components/tenant/tasks-client';

const resp = (body: unknown, ok = true, status = 200) => ({ ok, status, json: async () => body }) as Response;
const aTask = { id: 'T1', title: 'Buy milk', description: '2 litres', completed: false, priority: 'medium' };

function mount() {
  vi.stubGlobal('fetch', vi.fn(async () => resp({ data: aTask })));
  render(
    <TenantTasksClient
      initialTasks={[aTask]} contacts={[]} teamMembers={[]}
      permissions={{ canCreate: true, canEdit: true, canDelete: true, canAssign: true }}
    />,
  );
}

beforeEach(() => { vi.clearAllMocks(); mocks.push.mockClear(); mocks.deleteEntity.mockClear(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('#4393: task row title and icon buttons are keyboard operable', () => {
  it('title is a native button that navigates once (no row double-fire, no toggle)', async () => {
    mount();
    const titleButton = screen.getByRole('button', { name: 'View task Buy milk' });
    expect(titleButton.tagName).toBe('BUTTON');
    expect(titleButton.className).toContain('focus-visible:ring-2');

    fireEvent.click(titleButton);
    expect(mocks.push).toHaveBeenCalledTimes(1);
    expect(mocks.push).toHaveBeenCalledWith('/tenant/tasks/T1');
    expect(vi.mocked(fetch).mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === 'PATCH')).toBe(false);
  });

  it('mouse click on the row body still navigates', () => {
    mount();
    fireEvent.click(screen.getByText('2 litres'));
    expect(mocks.push).toHaveBeenCalledWith('/tenant/tasks/T1');
  });

  it('complete toggle is named for its action and flips its name after toggling', async () => {
    mount();
    // Default filter is Open, which would hide the row once completed.
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    const toggle = screen.getByRole('button', { name: 'Mark complete: Buy milk' });
    fireEvent.click(toggle);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Mark incomplete: Buy milk' })).toBeTruthy());
    expect(vi.mocked(fetch).mock.calls.some(([url, init]) =>
      String(url).includes('/api/tenant/tasks/T1') && (init as RequestInit | undefined)?.method === 'PATCH')).toBe(true);
    // Toggle must not navigate.
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it('delete button is named and routes through deleteEntity', () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Delete task Buy milk' }));
    expect(mocks.deleteEntity).toHaveBeenCalledTimes(1);
    expect(mocks.deleteEntity.mock.calls[0]?.[0]).toBe('T1');
    expect(mocks.push).not.toHaveBeenCalled();
  });
});
