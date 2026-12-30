// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #5021 — POST, PATCH and DELETE on /api/tenant/pipelines all require an admin,
 * but the settings page rendered New / Save / Delete / stage editing to every
 * member and answered 403 only after the click.
 *
 * Pins: a member sees the pipeline read-only, an admin gets every control, and
 * nothing is hidden before /api/tenant/me has answered.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const identity = vi.hoisted(() => ({ isAdmin: false, failed: false, ready: true, can: (_p: string) => false }));

const pipelinesResult = vi.hoisted(() => ({
  data: {
    data: [{
      id: 'P1', name: 'Sales', is_default: false,
      stages: [
        { id: 's1', label: 'Lead', probability: 10 },
        { id: 's2', label: 'Won', probability: 100 },
        { id: 's3', label: 'Lost', probability: 0 },
      ],
    }],
  },
  error: null,
  isLoading: false,
  refetch: () => undefined,
}));

vi.mock('@/lib/query/client', () => ({ useApiQuery: () => pipelinesResult }));
vi.mock('@/components/tenant/settings/settings-identity', () => ({ useSettingsIdentity: () => identity }));
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/components/ui/confirm-dialog', () => ({ confirmThen: (_m: string, fn: () => unknown) => fn(), ConfirmDialog: () => null }));

import PipelinesSettingsPage from '@/app/tenant/settings/pipelines/page';

const wrap = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <PipelinesSettingsPage />
  </QueryClientProvider>,
);

beforeEach(() => { Object.assign(identity, { isAdmin: false, ready: true }); });

describe('#5021 pipelines', () => {
  it('a member sees the stages but no create, save, delete or stage editing', () => {
    wrap();
    expect(screen.getByDisplayValue('Lead')).toBeTruthy();
    expect((screen.getByDisplayValue('Lead') as HTMLInputElement).disabled).toBe(true);
    expect(screen.queryByText('New Pipeline')).toBeNull();
    expect(screen.queryByText('Save Pipeline')).toBeNull();
    expect(screen.queryByText('Add stage')).toBeNull();
    expect(screen.queryByLabelText('Delete pipeline')).toBeNull();
    expect(screen.queryByLabelText('Remove stage')).toBeNull();
    expect(screen.queryByLabelText('Move Lead down')).toBeNull();
  });

  it('an admin gets every control', () => {
    Object.assign(identity, { isAdmin: true });
    wrap();
    expect(screen.getByText('New Pipeline')).toBeTruthy();
    expect(screen.getByText('Save Pipeline')).toBeTruthy();
    expect(screen.getByText('Add stage')).toBeTruthy();
    expect(screen.getByLabelText('Delete pipeline')).toBeTruthy();
    expect((screen.getByDisplayValue('Lead') as HTMLInputElement).disabled).toBe(false);
  });

  it('hides nothing before the identity read has answered', () => {
    Object.assign(identity, { ready: false });
    wrap();
    expect(screen.getByText('New Pipeline')).toBeTruthy();
    expect(screen.getByText('Save Pipeline')).toBeTruthy();
  });
});
