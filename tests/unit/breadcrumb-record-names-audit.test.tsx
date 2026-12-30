// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * UX audit: the global breadcrumb rendered record ids as "Detail", and
 * settings pages showed two breadcrumbs.
 *   - a detail page names its crumb; the name applies to that path only and
 *     is cleared on unmount, with "Detail" as the fallback;
 *   - the global breadcrumb steps aside under /tenant/settings, where
 *     SettingsBreadcrumb renders the trail.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, act } from '@testing-library/react';
import { readFileSync } from 'node:fs';

let pathname = '/tenant/deals/0b7c6a1e-1111-4222-8333-944445555666';
vi.mock('next/navigation', () => ({ usePathname: () => pathname }));

import {
  Breadcrumb, BreadcrumbLabel, resolveBreadcrumbs, setBreadcrumbLabel, clearBreadcrumbLabel, hasOwnBreadcrumb,
} from '@/components/shared/breadcrumb';

const ID = '0b7c6a1e-1111-4222-8333-944445555666';
const DEAL = `/tenant/deals/${ID}`;

describe('breadcrumb label resolution', () => {
  it('falls back to "Detail" for an id with no override', () => {
    expect(resolveBreadcrumbs(DEAL, null).map(i => i.label)).toEqual(['Deals', 'Detail']);
  });

  it('uses the record name for the matching crumb', () => {
    expect(resolveBreadcrumbs(DEAL, { path: DEAL, label: 'Acme renewal' }))
      .toEqual([{ label: 'Deals', href: '/tenant/deals' }, { label: 'Acme renewal', href: DEAL }]);
  });

  it('ignores an override that belongs to another path', () => {
    expect(resolveBreadcrumbs(DEAL, { path: '/tenant/deals/other', label: 'Stale' }).map(i => i.label)).toEqual(['Deals', 'Detail']);
  });

  it('names a parent crumb on a nested route of the same record', () => {
    expect(resolveBreadcrumbs(`${DEAL}/edit`, { path: DEAL, label: 'Acme renewal' }).map(i => i.label))
      .toEqual(['Deals', 'Acme renewal', 'Edit']);
  });

  it('only settings routes have their own breadcrumb', () => {
    expect(hasOwnBreadcrumb('/tenant/settings/team')).toBe(true);
    expect(hasOwnBreadcrumb('/tenant/settings/webhooks/logs')).toBe(true);
    expect(hasOwnBreadcrumb('/tenant/settings')).toBe(true);
    expect(hasOwnBreadcrumb('/tenant/settings-like')).toBe(false);
    expect(hasOwnBreadcrumb('/tenant/deals')).toBe(false);
  });
});

describe('<Breadcrumb /> with a detail page label', () => {
  afterEach(() => { cleanup(); clearBreadcrumbLabel(DEAL); pathname = DEAL; });

  it('shows the record name while the detail page is mounted, then falls back', () => {
    pathname = DEAL;
    render(<Breadcrumb />);
    expect(screen.getByText('Detail')).toBeTruthy();
    const page = render(<BreadcrumbLabel label="  Acme   renewal " />);
    expect(screen.getByText('Acme renewal')).toBeTruthy();
    expect(screen.queryByText('Detail')).toBeNull();
    page.unmount();
    expect(screen.getByText('Detail')).toBeTruthy();
  });

  it('keeps "Detail" when the page has no name to give', () => {
    pathname = DEAL;
    render(<><Breadcrumb /><BreadcrumbLabel label="   " /></>);
    expect(screen.getByText('Detail')).toBeTruthy();
  });

  it('does not show one page\'s label on another route', () => {
    act(() => setBreadcrumbLabel(DEAL, 'Acme renewal'));
    pathname = '/tenant/contacts/9f1c2d3e-aaaa-4bbb-8ccc-0ddddeeeefff';
    render(<Breadcrumb />);
    expect(screen.queryByText('Acme renewal')).toBeNull();
    expect(screen.getByText('Detail')).toBeTruthy();
  });

  it('a late clear from a previous page does not wipe the current page\'s label', () => {
    act(() => setBreadcrumbLabel(DEAL, 'Acme renewal'));
    act(() => clearBreadcrumbLabel('/tenant/deals/previous'));
    pathname = DEAL;
    render(<Breadcrumb />);
    expect(screen.getByText('Acme renewal')).toBeTruthy();
  });

  it('renders nothing under /tenant/settings so the settings trail is the only one', () => {
    pathname = '/tenant/settings/team';
    const { container } = render(<Breadcrumb />);
    expect(container.innerHTML).toBe('');
  });

  it('is wired into the contact, company, deal and lead detail pages', () => {
    for (const file of [
      'app/tenant/contacts/[id]/page.tsx',
      'app/tenant/companies/[id]/page.tsx',
      'app/tenant/deals/[id]/page.tsx',
      'app/tenant/leads/[id]/page.tsx',
    ]) {
      expect(readFileSync(file, 'utf8')).toMatch(/<BreadcrumbLabel label=\{/);
    }
  });
});
