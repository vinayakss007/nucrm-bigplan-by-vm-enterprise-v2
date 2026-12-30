// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #5342 — every tenant list page built its own title row (29 class strings
 * across ~170 `<h1>`s). `PageHeader` is the one shared title row: a single
 * `<h1>`, optional description, icon tile, count badge, actions and breadcrumb,
 * coloured only through theme tokens.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { render, screen, cleanup } from '@testing-library/react';
import { Users } from 'lucide-react';
import { PageHeader } from '@/components/shared/page-header';

afterEach(cleanup);

describe('PageHeader', () => {
  it('renders the title as the only h1, with description, badge and actions', () => {
    render(
      <PageHeader
        icon={Users}
        title="Contacts"
        description="Your contact database"
        badge="1,204"
        actions={<button type="button">New Contact</button>}
        breadcrumb={<nav aria-label="Breadcrumb">Home</nav>}
      />,
    );
    const headings = screen.getAllByRole('heading', { level: 1 });
    expect(headings).toHaveLength(1);
    expect(headings[0]!.textContent).toBe('Contacts');
    expect(screen.getByText('Your contact database')).toBeTruthy();
    expect(screen.getByText('1,204')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'New Contact' })).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Breadcrumb' })).toBeTruthy();
  });

  it('marks the icon decorative and colours it with theme tokens only', () => {
    const { container } = render(<PageHeader icon={Users} title="Contacts" />);
    const tile = screen.getByTestId('page-header-icon');
    expect(tile.className).toContain('bg-primary/10');
    expect(tile.className).toContain('text-primary');
    expect(tile.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(container.innerHTML).not.toMatch(/(violet|indigo|purple|sky|emerald)-\d{2,3}/);
  });

  it('omits the optional parts when they are not given', () => {
    const { container } = render(<PageHeader title="Reports" />);
    expect(screen.queryByTestId('page-header-icon')).toBeNull();
    expect(container.querySelectorAll('p')).toHaveLength(0);
    expect(container.querySelectorAll('span')).toHaveLength(0);
  });

  it('renders children (e.g. a read error) under the title row', () => {
    render(<PageHeader title="Deals"><p role="alert">Failed to load deals</p></PageHeader>);
    expect(screen.getByRole('alert').textContent).toBe('Failed to load deals');
  });
});

// The most-visited tenant list pages use the shared header and no longer hand-roll an <h1>.
const MIGRATED = [
  'components/tenant/dashboard-client.tsx',
  'components/tenant/contacts-client.tsx',
  'components/tenant/companies-data-table.tsx',
  'components/tenant/deals-data-table.tsx',
  'components/tenant/leads-client-new.tsx',
  'components/tenant/projects-data-table.tsx',
  'app/tenant/invoices/page.tsx',
  'app/tenant/products/page.tsx',
  'app/tenant/reports/page.tsx',
  'app/tenant/calendar/page.tsx',
  'app/tenant/activities/page.tsx',
  'app/tenant/automation/page.tsx',
  'app/tenant/meetings/page.tsx',
  'app/tenant/follow-ups/page.tsx',
  'app/tenant/orders/page.tsx',
  'app/tenant/contracts/page.tsx',
  'app/tenant/subscriptions/page.tsx',
  'app/tenant/emails/page.tsx',
  'app/tenant/calls/page.tsx',
  'app/tenant/segments/page.tsx',
  'app/tenant/forms/page.tsx',
];

describe('migrated tenant pages use PageHeader', () => {
  it.each(MIGRATED)('%s', (file) => {
    const src = readFileSync(file, 'utf8');
    expect(src).toContain("from '@/components/shared/page-header'");
    expect(src).toMatch(/<PageHeader\b/);
    expect(src).not.toMatch(/<h1\b/);
  });
});
