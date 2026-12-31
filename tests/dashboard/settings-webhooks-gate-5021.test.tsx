// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #5021 — creating, editing, pausing, testing and deleting a webhook all need an
 * admin. The page offered all of them to every member. Since finder4 #7 the list
 * read is admin-only too (target URLs are credentials).
 *
 * Pins: a member sees an admin-only notice instead of the list, an admin gets them all,
 * and nothing is hidden before /api/tenant/me has answered.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const identity = vi.hoisted(() => ({ isAdmin: false, failed: false, ready: true, can: (_p: string) => false }));
const result = vi.hoisted(() => ({
  data: { data: [{ id: 'W1', name: 'Zap', url: 'https://example.com/h', events: ['contact.created'], is_active: true, failed_count: 0 }] },
  error: null, isLoading: false, refetch: () => undefined,
}));

vi.mock('@/lib/query/client', () => ({ useApiQuery: () => result }));
vi.mock('@/components/tenant/settings/settings-identity', () => ({ useSettingsIdentity: () => identity }));
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/components/ui/confirm-dialog', () => ({ confirmThen: (_m: string, fn: () => unknown) => fn(), ConfirmDialog: () => null }));

import WebhooksPage from '@/app/tenant/settings/webhooks/page';

const wrap = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <WebhooksPage />
  </QueryClientProvider>,
);

beforeEach(() => { Object.assign(identity, { isAdmin: false, ready: true }); });

describe('#5021 webhooks', () => {
  it('a member sees the admin-only notice, not the webhooks (finder4 #7)', () => {
    wrap();
    expect(screen.getByText('Admin access required')).toBeTruthy();
    expect(screen.queryByText('Zap')).toBeNull();
    expect(screen.queryByText('https://example.com/h')).toBeNull();
    expect(screen.queryByText('Add Webhook')).toBeNull();
  });

  it('an admin gets every control', () => {
    Object.assign(identity, { isAdmin: true });
    wrap();
    expect(screen.getByText('Add Webhook')).toBeTruthy();
    expect(screen.getByText('Edit')).toBeTruthy();
    expect(screen.getByText('Pause')).toBeTruthy();
    expect(screen.getByTitle('Send test event')).toBeTruthy();
    expect(screen.getByLabelText('Delete webhook Zap')).toBeTruthy();
  });

  it('hides nothing before the identity read has answered', () => {
    Object.assign(identity, { ready: false });
    wrap();
    expect(screen.getByText('Add Webhook')).toBeTruthy();
  });
});
