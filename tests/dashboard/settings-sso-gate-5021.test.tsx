// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #5021 — every method on /api/tenant/sso (including the GET that returns IdP
 * configuration) requires an admin, so a member got a full SSO form over a 403.
 *
 * Pins: a member sees an access-required message and the provider list is not
 * requested; an admin sees the page and the list is requested; nothing is
 * decided before /api/tenant/me has answered.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const identity = vi.hoisted(() => ({ isAdmin: false, failed: false, ready: true, can: (_p: string) => false }));
const ssoOptions = vi.hoisted(() => ({ last: undefined as undefined | { enabled?: boolean } }));
const result = vi.hoisted(() => ({ data: { data: [] }, error: null, isLoading: false, refetch: () => undefined }));

vi.mock('@/lib/query/client', () => ({
  useApiQuery: (_key: unknown, _url: string, opts?: { enabled?: boolean }) => { ssoOptions.last = opts; return result; },
}));
vi.mock('@/components/tenant/settings/settings-identity', () => ({ useSettingsIdentity: () => identity }));
vi.mock('@/components/ui/confirm-dialog', () => ({ confirmThen: (_m: string, fn: () => unknown) => fn(), ConfirmDialog: () => null }));

import SSOPage from '@/app/tenant/settings/sso/page';

const wrap = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <SSOPage />
  </QueryClientProvider>,
);

beforeEach(() => { Object.assign(identity, { isAdmin: false, ready: true }); ssoOptions.last = undefined; });

describe('#5021 sso', () => {
  it('a member sees the access message and the provider read is not enabled', () => {
    wrap();
    expect(screen.getByText('Admin access required')).toBeTruthy();
    expect(ssoOptions.last?.enabled).toBe(false);
  });

  it('an admin sees the page and the read is enabled', () => {
    Object.assign(identity, { isAdmin: true });
    wrap();
    expect(screen.queryByText('Admin access required')).toBeNull();
    expect(ssoOptions.last?.enabled).toBe(true);
  });

  it('shows neither the form nor the gate before identity has answered', () => {
    Object.assign(identity, { ready: false });
    wrap();
    expect(screen.queryByText('Admin access required')).toBeNull();
    expect(screen.getByText(/Loading SSO settings/)).toBeTruthy();
  });
});
