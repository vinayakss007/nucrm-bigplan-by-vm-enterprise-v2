// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4723 — "Activities not working": the API answers camelCase rows
 * (`createdAt`, `entityType`, `userName`) with a nullable `action`, while the
 * page read snake_case and called `.includes()` on `action` directly. A single
 * offer activity (action = null) crashed the page, and every row showed no
 * actor, no entity badge and "Invalid Date".
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

const query = vi.hoisted(() => ({
  data: undefined as unknown,
  error: null as Error | null,
  isLoading: false,
  refetch: vi.fn(),
}));

vi.mock('@/lib/query/client', () => ({
  useApiQuery: () => query,
}));

import ActivitiesPage from '@/app/tenant/activities/page';
import { formatDateTimeShort } from '@/lib/utils';

afterEach(() => {
  query.data = undefined;
  query.error = null;
  query.isLoading = false;
});

const row = (over: Record<string, unknown> = {}) => ({
  id: 'a1',
  action: null,
  eventType: 'offer_sent',
  entityType: 'quote',
  entityId: 'q1',
  userId: 'u1',
  userName: 'Admin',
  description: 'Offer sent',
  metadata: {},
  createdAt: '2026-12-14T04:29:31.246Z',
  ...over,
});

describe('Activities page (#4723)', () => {
  it('renders camelCase rows with actor, entity and a real date', () => {
    query.data = { data: [row()], total: 1, limit: 50, offset: 0, hasMore: false };
    render(<ActivitiesPage />);

    expect(screen.getByText('offer_sent')).toBeTruthy(); // falls back from null action
    // the entity appears once as a row badge and once as a filter chip
    expect(screen.getAllByText('quote').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('Admin')).toBeTruthy();
    expect(screen.getByText(formatDateTimeShort('2026-12-14T04:29:31.246Z'))).toBeTruthy();
    expect(screen.queryByText(/Invalid Date/)).toBeNull();
  });

  it('does not crash when both action and eventType are null', () => {
    query.data = { data: [row({ action: null, eventType: null })], total: 1, limit: 50, offset: 0, hasMore: false };
    render(<ActivitiesPage />);

    expect(screen.getByText('activity')).toBeTruthy();
    expect(screen.queryByText(/Invalid Date/)).toBeNull();
  });

  it('shows the failure panel when the read is refused', () => {
    query.error = new Error('pool timeout');
    render(<ActivitiesPage />);

    expect(screen.getByText(/Failed to load the activity log/)).toBeTruthy();
    expect(screen.queryByText('No activity yet')).toBeNull();
  });

  it('shows the empty state only when the read succeeded with no rows', () => {
    query.data = { data: [], total: 0, limit: 50, offset: 0, hasMore: false };
    render(<ActivitiesPage />);

    expect(screen.getByText('No activity yet')).toBeTruthy();
  });

  it('groups entries under a day header', () => {
    query.data = {
      data: [row({ id: 'a1' }), row({ id: 'a2', createdAt: '2026-12-12T10:00:00.000Z' })],
      total: 2, limit: 50, offset: 0, hasMore: false,
    };
    render(<ActivitiesPage />);

    const label = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', {
      weekday: 'long', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
    });
    expect(screen.getByText(label('2026-12-14'))).toBeTruthy();
    expect(screen.getByText(label('2026-12-12'))).toBeTruthy();
  });

  it('filters by search text', () => {
    query.data = {
      data: [row({ id: 'a1', description: 'Offer sent to Skylar' }), row({ id: 'a2', description: 'Imported 100 leads' })],
      total: 2, limit: 50, offset: 0, hasMore: false,
    };
    render(<ActivitiesPage />);

    fireEvent.change(screen.getByRole('textbox', { name: 'Search activity' }), { target: { value: 'imported' } });
    expect(screen.queryByText('Offer sent to Skylar')).toBeNull();
    expect(screen.getByText('Imported 100 leads')).toBeTruthy();
  });

  it('does not offer a next page on a full last page (server hasMore wins over row count)', () => {
    // total = 50 = limit: the old `activities.length < limit` check enabled Next
    // and page 2 rendered the empty state. hasMore is the server's answer.
    query.data = {
      data: Array.from({ length: 50 }, (_, i) => row({ id: `a${i}` })),
      total: 50, limit: 50, offset: 0, hasMore: false,
    };
    render(<ActivitiesPage />);

    expect((screen.getByRole('button', { name: /Next/i }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('offers the next page when the server says there is more', () => {
    query.data = {
      data: Array.from({ length: 50 }, (_, i) => row({ id: `a${i}` })),
      total: 120, limit: 50, offset: 0, hasMore: true,
    };
    render(<ActivitiesPage />);

    expect((screen.getByRole('button', { name: /Next/i }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('filters by record type chip', () => {
    query.data = {
      data: [row({ id: 'a1', entityType: 'quote' }), row({ id: 'a2', entityType: 'bulk_import', description: 'Imported' })],
      total: 2, limit: 50, offset: 0, hasMore: false,
    };
    render(<ActivitiesPage />);

    fireEvent.click(screen.getByRole('button', { name: 'bulk_import' }));
    expect(screen.queryByText('Offer sent')).toBeNull();
    expect(screen.getByText('Imported')).toBeTruthy();
  });
});
