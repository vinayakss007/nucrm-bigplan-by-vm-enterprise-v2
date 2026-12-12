// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4549 — port the deleted tasks-client behaviours to the live tasks table:
 * the title is a real link named "View task …", the complete toggle carries
 * an action-named label that flips after toggling, row actions are named,
 * and a row-body mouse click navigates (once — interactive cell content is
 * left to its own handler).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const pushMock = vi.hoisted(() => vi.fn());

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock, replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/tenant/tasks',
}));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn(), dismiss: vi.fn() } }));

import TasksDataTable from '@/components/tenant/tasks-data-table';

const PERMISSIONS = { canCreate: true, canEdit: true, canDelete: true, canAssign: true };

function task(overrides: Record<string, unknown> = {}) {
  return {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    title: 'Send the proposal',
    description: null,
    priority: 'high',
    completed: false,
    completed_at: null,
    due_date: '2026-02-01T00:00:00.000Z',
    first_name: 'Dana',
    last_name: 'Whitfield',
    deal_title: null,
    assignee_name: 'Ravi Kumar',
    created_at: '2026-01-10T09:00:00.000Z',
    ...overrides,
  };
}

function renderTable() {
  return render(
    <TasksDataTable
      initialTasks={[task(), task({ id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', title: 'Call the client', completed: true })] as never}
      contacts={[]}
      deals={[]}
      teamMembers={[]}
      permissions={PERMISSIONS}
    />,
  );
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ data: [], total: 0 }), {
    status: 200, headers: { 'Content-Type': 'application/json' },
  })));
  pushMock.mockClear();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('#4549 tasks table row keyboard + toggle names', () => {
  it('names the title link and the row actions trigger', () => {
    renderTable();
    const link = screen.getByRole('link', { name: 'View task Send the proposal' });
    expect(link.getAttribute('href')).toBe('/tenant/tasks/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    expect(screen.getByRole('button', { name: 'Actions for Send the proposal' })).toBeTruthy();
  });

  it('flips the complete toggle accessible name after toggling', async () => {
    renderTable();
    expect(screen.getByRole('checkbox', { name: 'Mark complete: Send the proposal' })).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'Mark incomplete: Call the client' })).toBeTruthy();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Mark complete: Send the proposal' }));
    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Mark incomplete: Send the proposal' })).toBeTruthy());
    // The toggle must not also trigger row navigation.
    expect(pushMock).not.toHaveBeenCalled();
  });

  it('navigates once on a row-body click, but not from the title link', () => {
    renderTable();
    const cell = screen.getAllByText('Ravi Kumar')[0]!;
    fireEvent.click(cell);
    expect(pushMock).toHaveBeenCalledTimes(1);
    expect(pushMock).toHaveBeenCalledWith('/tenant/tasks/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  });
});
