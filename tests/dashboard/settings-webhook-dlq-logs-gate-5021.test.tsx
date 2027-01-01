// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #5021 — retrying a delivery and every dead-letter action (retry, retry all,
 * purge) need an admin. Since finder4 #7 reading the logs and the queue does too.
 *
 * Pins: a member sees an admin-only notice instead of the rows, an admin gets them, and
 * nothing is hidden before /api/tenant/me has answered.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const identity = vi.hoisted(() => ({ isAdmin: false, failed: false, ready: true, can: (_p: string) => false }));
const results = vi.hoisted(() => {
  const mk = (data: unknown) => ({ data, error: null, isLoading: false, refetch: () => undefined });
  return {
    logs: mk({
      data: [{ id: 'L1', url: 'https://hooks.example.com/zap', status: 'failed', attempt: 1, responseStatus: 500, deliveredAt: null, createdAt: '2026-01-01T00:00:00Z', errorMessage: 'upstream 500', eventType: 'contact.created' }],
      total: 1,
    }),
    dlq: mk({
      data: [{ id: 'D1', jobType: 'webhook.delivery', jobId: 'J1', queue: 'webhooks', payload: {}, errorMessage: 'boom', attempts: 5, maxAttempts: 5, status: 'pending', createdAt: '2026-01-01T00:00:00Z' }],
      total: 1,
    }),
  };
});

vi.mock('@/lib/query/client', () => ({
  useApiQuery: (_key: unknown, url: string) => (String(url).includes('/dlq') ? results.dlq : results.logs),
}));
vi.mock('@/components/tenant/settings/settings-identity', () => ({ useSettingsIdentity: () => identity }));
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn(), success: vi.fn() } }));

import LogsPage from '@/app/tenant/settings/webhooks/logs/page';
import DlqPage from '@/app/tenant/settings/webhooks/dlq/page';

const wrap = (ui: React.ReactNode) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>,
);

beforeEach(() => { Object.assign(identity, { isAdmin: false, ready: true }); });

describe('#5021 webhook logs', () => {
  it('a member sees the admin-only notice, not the deliveries (finder4 #7)', () => {
    wrap(<LogsPage />);
    expect(screen.getByText('Admin access required')).toBeTruthy();
    expect(screen.queryByText('upstream 500')).toBeNull();
    expect(screen.queryByText('https://hooks.example.com/zap')).toBeNull();
    expect(screen.queryByTitle('Send this delivery again')).toBeNull();
  });
  it('an admin gets Retry', () => {
    Object.assign(identity, { isAdmin: true });
    wrap(<LogsPage />);
    expect(screen.getByTitle('Send this delivery again')).toBeTruthy();
  });
  it('hides nothing before identity answers', () => {
    Object.assign(identity, { ready: false });
    wrap(<LogsPage />);
    expect(screen.getByTitle('Send this delivery again')).toBeTruthy();
  });
});

describe('#5021 webhook DLQ', () => {
  it('a member sees the admin-only notice, not the entries (finder4 #7)', () => {
    wrap(<DlqPage />);
    expect(screen.getByText('Admin access required')).toBeTruthy();
    expect(screen.queryByText(/boom/)).toBeNull();
    expect(screen.queryByText('Retry All Pending')).toBeNull();
    expect(screen.queryByText('Retry')).toBeNull();
    expect(screen.queryByText('Purge')).toBeNull();
  });
  it('an admin gets all three', () => {
    Object.assign(identity, { isAdmin: true });
    wrap(<DlqPage />);
    expect(screen.getByText('Retry All Pending')).toBeTruthy();
    expect(screen.getByText('Retry')).toBeTruthy();
    expect(screen.getByText('Purge')).toBeTruthy();
  });
  it('hides nothing before identity answers', () => {
    Object.assign(identity, { ready: false });
    wrap(<DlqPage />);
    expect(screen.getByText('Purge')).toBeTruthy();
  });
});
