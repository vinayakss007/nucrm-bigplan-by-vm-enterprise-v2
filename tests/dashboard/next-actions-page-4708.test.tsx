// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4708 — the Next Actions page must group every kind, name a source it could
 * not read, and never render a refused read as "all caught up".
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { buildResult, type NextAction } from '@/lib/next-actions/model';

const query = vi.hoisted(() => ({
  data: undefined as unknown,
  error: null as Error | null,
  isLoading: false,
  refetch: vi.fn(),
}));

vi.mock('@/lib/query/client', () => ({
  useApiQuery: () => query,
}));

import NextActionsPage from '@/app/tenant/next/page';

const action = (over: Partial<NextAction> = {}): NextAction => ({
  id: 'a1', kind: 'task', title: 'Call the customer', subtitle: 'high priority',
  href: '/tenant/tasks', dueAt: '2026-12-15T10:00:00Z', priority: 'high', ...over,
});

afterEach(() => {
  query.data = undefined;
  query.error = null;
  query.isLoading = false;
});

describe('Next Actions page (#4708)', () => {
  it('groups entries by kind', () => {
    query.data = { data: buildResult([
      action({ id: 'f1', kind: 'follow_up', title: 'Follow up on quote', href: '/tenant/follow-ups' }),
      action({ id: 't1', kind: 'task', title: 'Call the customer' }),
      action({ id: 'r1', kind: 'reply', title: 'Reply from Skylar' }),
    ], []) };
    render(<NextActionsPage />);

    expect(screen.getByText('Follow-ups')).toBeTruthy();
    expect(screen.getByText('Tasks')).toBeTruthy();
    expect(screen.getByText('Replies waiting')).toBeTruthy();
    expect(screen.getByText('Follow up on quote').closest('a')?.getAttribute('href')).toBe('/tenant/follow-ups');
  });

  it('names a source that could not be read instead of showing zero', () => {
    query.data = { data: buildResult([action()], [{ kind: 'sla', message: 'tickets.view not granted' }]) };
    render(<NextActionsPage />);

    expect(screen.getByText(/Some sources could not be read/)).toBeTruthy();
    expect(screen.getByText(/SLA breaches: tickets.view not granted/)).toBeTruthy();
    expect(screen.getByText('Call the customer')).toBeTruthy();
  });

  it('shows the caught-up state only when the read succeeded with no actions', () => {
    query.data = { data: buildResult([], []) };
    render(<NextActionsPage />);

    expect(screen.getByText("You're all caught up")).toBeTruthy();
  });

  it('a refused read is a failure panel, not the caught-up state', () => {
    query.error = new Error('pool timeout');
    render(<NextActionsPage />);

    expect(screen.getByText(/Failed to load next actions/)).toBeTruthy();
    expect(screen.queryByText("You're all caught up")).toBeNull();
  });
});
