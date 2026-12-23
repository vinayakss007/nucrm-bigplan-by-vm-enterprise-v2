// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #4990 — the data explorer renders the fields its API returns.
 *
 * Tenants rendered `subdomain` (the search returns `slug`), leads rendered
 * `name` (returns first/last), deals rendered `value`/`stage` (returns
 * `amount`/`stage_id` + the joined `stage_name`), and users rendered a
 * `last_login_at` no query selects. Prev/Next only relabelled the page, and a
 * collapsed table rendered no rows at all.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import type { ReactNode } from 'react';

const H = vi.hoisted(() => ({
  search: vi.fn(),
}));

vi.mock('@/lib/query/client', () => ({
  useApiQuery: () => ({ data: { summary: null }, error: null, refetch: vi.fn() }),
}));
vi.mock('@/lib/fetch-json', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/fetch-json')>()),
  fetchJsonSafe: (...args: unknown[]) => H.search(...args),
}));
vi.mock('@/components/ui/confirm-dialog', () => ({
  confirmThen: (_message: string, fn: () => unknown) => fn(),
  ConfirmDialog: () => null,
}));

import SuperAdminDataExplorer from '@/app/superadmin/data-explorer/page';

const wrapped = (node: ReactNode) => render(node);
const NOW = new Date('2026-12-23T10:00:00Z').toISOString();

function pageData() {
  return {
    results: {
      tenants: { data: [{ id: 'tenant-1', name: 'Acme', slug: 'acme', status: 'active', plan: 'pro', created_at: NOW }], total: 1, page: 1, limit: 50 },
      leads: { data: [{ id: 'lead-1', first_name: 'Ada', last_name: 'Lovelace', email: 'ada@example.com', phone: null, lead_status: 'new', tenant_name: 'Acme', created_at: NOW }], total: 1, page: 1, limit: 50 },
      deals: { data: [{ id: 'deal-1', title: 'Big deal', amount: 1200, stage_id: 'stage-1', stage_name: 'Won', close_date: null, tenant_name: 'Acme', contact_name: 'Ada', created_at: NOW }], total: 1, page: 1, limit: 50 },
      users: { data: [{ id: 'user-1', email: 'admin@example.com', full_name: 'Admin', is_super_admin: true, tenant_name: 'Acme', tenant_role: 'admin', created_at: NOW }], total: 1, page: 1, limit: 50 },
    },
    totalAcrossAll: 4,
    query: '',
  };
}

beforeEach(() => {
  H.search.mockResolvedValue({ status: 'ok', data: pageData() });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

async function search() {
  wrapped(<SuperAdminDataExplorer />);
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  await waitFor(() => expect(screen.getByText('Ada Lovelace')).toBeTruthy());
}

describe('superadmin data explorer (#4990)', () => {
  it('renders the columns the API actually returns', async () => {
    await search();

    expect(screen.getByText('acme')).toBeTruthy();               // slug, not subdomain
    expect(screen.getByText('Ada Lovelace')).toBeTruthy();       // first + last
    expect(screen.getByText('$1,200')).toBeTruthy();             // amount, not value
    expect(screen.getByText('Won')).toBeTruthy();                // joined stage name
    expect(screen.queryByText('Last Login')).toBeNull();         // never selected
  });

  it('shows the preview rows while collapsed', async () => {
    await search();

    // The tenants table is collapsed by default and must still list its row.
    // 'Acme' is also a tenant badge in other tables, hence getAllByText.
    expect(screen.getAllByText('Acme').length).toBeGreaterThan(0);
    expect(screen.getByText(/tenant-1/)).toBeTruthy();
  });

  it('re-runs the search on Prev/Next instead of relabelling the page', async () => {
    await search();

    fireEvent.click(screen.getByRole('button', { name: /next/i }));

    await waitFor(() => expect(H.search).toHaveBeenCalledTimes(2));
    expect(String(H.search.mock.calls[1]?.[0])).toContain('page=2');
  });
});
