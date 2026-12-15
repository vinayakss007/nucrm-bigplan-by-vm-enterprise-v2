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
import { render, screen } from '@testing-library/react';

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
    expect(screen.getByText('quote')).toBeTruthy();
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
});
