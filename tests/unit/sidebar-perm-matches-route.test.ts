/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Found by a browser crawl as a sales rep (2026-12-31): Invoices, Orders, Quotes,
 * Offers, Products, Services, Subscriptions, Contracts, Documents, E-Signature and
 * Workflows and Run History were open sidebar links, but each page's first read is a list route that
 * requires a view permission the default sales_rep role does not hold, so each page
 * rendered only "Failed to load …: Request failed (403)".
 *
 * Pinned: every one of those nav items is locked on exactly the permission its list
 * route checks, read from the route source, so the two cannot drift apart.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { NAV_SECTIONS } from '@/components/tenant/layout/sidebar-nav';
import { navLockReason } from '@/lib/navigation/lock';

const PAGE_ROUTE: Record<string, string> = {
  '/tenant/quotes': 'quotes', '/tenant/offers': 'offers', '/tenant/products': 'products',
  '/tenant/services': 'services', '/tenant/orders': 'orders', '/tenant/invoices': 'invoices',
  '/tenant/subscriptions': 'subscriptions', '/tenant/contracts': 'contracts',
  '/tenant/documents': 'documents', '/tenant/esignature': 'esignature', '/tenant/automation': 'automations',
  '/tenant/automation/runs': 'automation/runs',
};
const items = NAV_SECTIONS.flatMap((s) => s.items);
const getPerm = (route: string) => {
  const src = readFileSync(`app/api/tenant/${route}/route.ts`, 'utf8');
  const get = src.slice(src.indexOf('export const GET'));
  return /requirePerm\(ctx, '([a-z_.]+)'\)/.exec(get)?.[1];
};

describe('sidebar locks match the list route\'s view permission', () => {
  for (const [href, route] of Object.entries(PAGE_ROUTE)) {
    it(href, () => {
      const item = items.find((i) => i.href === href)!;
      expect(item, href).toBeTruthy();
      expect(item.perm).toBe(getPerm(route));
    });
  }

  it('locks Invoices for the default sales rep and not for an admin', () => {
    const invoices = items.find((i) => i.href === '/tenant/invoices')!;
    const rep = { hasModule: () => true, isAdmin: false, permissions: { 'deals.view': true, 'contacts.view': true } };
    expect(navLockReason(invoices, rep)).toBe('permission');
    expect(navLockReason(invoices, { ...rep, isAdmin: true })).toBeNull();
    expect(navLockReason(invoices, { ...rep, permissions: { 'invoices.view': true } })).toBeNull();
  });
});
