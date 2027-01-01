// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Found by a browser crawl of a local production build (2026-12-31): a workspace
 * admin on /tenant/settings/backup got a "Run Backup Now" button whose POST always
 * answered 403, and a backup-history panel reading "Could not read this workspace's
 * backup history" with a Retry that could never succeed. GET and POST
 * /api/tenant/backup are super-admin only. The storage config form stays for admins.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const H = vi.hoisted(() => ({ me: { is_admin: true, is_super_admin: false } as Record<string, boolean>, urls: [] as string[], enabled: {} as Record<string, unknown> }));

vi.mock('@/lib/query/client', () => ({
  useApiQuery: (_key: unknown, url: string, opts?: { enabled?: boolean }) => {
    H.urls.push(url); H.enabled[url] = opts?.enabled;
    if (url === '/api/tenant/me') return { data: H.me, error: null, isLoading: false, refetch: vi.fn() };
    if (url === '/api/tenant/backup/config') return { data: { data: { tenant_id: 't', backup_type: 'full' } }, error: null, isLoading: false, refetch: vi.fn() };
    if (url === '/api/tenant/backup') {
      return opts?.enabled === false
        ? { data: undefined, error: null, isLoading: false, refetch: vi.fn() }
        : { data: undefined, error: new Error('Only super-admins can view database backup history.'), isLoading: false, refetch: vi.fn() };
    }
    return { data: undefined, error: null, isLoading: false, refetch: vi.fn() };
  },
}));
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn(), success: vi.fn() } }));

import BackupPage from '@/app/tenant/settings/backup/page';

const show = () => render(<QueryClientProvider client={new QueryClient()}><BackupPage /></QueryClientProvider>);

beforeEach(() => { cleanup(); H.urls = []; H.enabled = {}; });

describe('backup page for a workspace admin who is not a super admin', () => {
  beforeEach(() => { H.me = { is_admin: true, is_super_admin: false }; });

  it('keeps the storage configuration form', () => {
    show();
    expect(screen.getByText('Save Configuration')).toBeTruthy();
  });

  it('does not offer a backup run or a history that can only fail', () => {
    show();
    expect(screen.queryByText('Run Backup Now')).toBeNull();
    expect(screen.queryByText('Backup History')).toBeNull();
    expect(screen.queryByText(/Could not read this workspace/)).toBeNull();
    expect(screen.getByText(/limited to platform super admins/)).toBeTruthy();
  });

  it('does not issue the history read', () => {
    show();
    expect(H.enabled['/api/tenant/backup']).toBe(false);
  });
});

describe('backup page for a super admin', () => {
  beforeEach(() => { H.me = { is_admin: true, is_super_admin: true }; });

  it('shows the run button and history', () => {
    show();
    expect(screen.getByText('Run Backup Now')).toBeTruthy();
    expect(screen.getByText('Backup History')).toBeTruthy();
    expect(H.enabled['/api/tenant/backup']).toBe(true);
  });
});
