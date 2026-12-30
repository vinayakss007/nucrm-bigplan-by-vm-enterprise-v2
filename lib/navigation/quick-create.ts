/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Entries of the header "+ New" quick-create menu.
 *
 * Each entry names the create permission its POST route checks
 * (`requirePerm` in app/api/tenant/<entity>/route.ts) and, where the route or
 * the sidebar gates it, the module that must be active. Visibility reuses the
 * sidebar's `navLockReason`, so the menu and the sidebar agree on what a user
 * can reach. Unlike the sidebar, a locked entry is hidden rather than shown
 * with a padlock: a create menu should only offer what will work.
 *
 * No list page exposes its create dialog outside the page (each dialog needs
 * page-local data such as companies or team members), so every entry
 * navigates to the list with `?action=create`, which the page's
 * `useOpenCreateParam` turns into an open form.
 */
import { navLockReason, type NavLockItem, type NavLockState } from './lock';

export interface QuickCreateItem extends NavLockItem {
  id: string;
  label: string;
  /** List page that opens its create form for `?action=create`. */
  path: string;
  /** Create permission enforced by the entity's POST route. */
  perm: string;
}

export const QUICK_CREATE_ITEMS: readonly QuickCreateItem[] = [
  { id: 'contact', label: 'Contact', path: '/tenant/contacts',  perm: 'contacts.create' },
  { id: 'company', label: 'Company', path: '/tenant/companies', perm: 'companies.create' },
  { id: 'deal',    label: 'Deal',    path: '/tenant/deals',     perm: 'deals.create' },
  { id: 'lead',    label: 'Lead',    path: '/tenant/leads',     perm: 'leads.create' },
  { id: 'task',    label: 'Task',    path: '/tenant/tasks',     perm: 'tasks.create' },
  // Module-gated entries: same module ids as the sidebar (sidebar-nav.ts) and
  // the routes' requireModule calls.
  { id: 'ticket',  label: 'Ticket',  path: '/tenant/tickets',   perm: 'tickets.manage', module: 'service-helpdesk' },
  { id: 'quote',   label: 'Quote',   path: '/tenant/quotes',    perm: 'quotes.manage',  module: 'sales-quotes' },
  // Invoices have no module gate in the sidebar or in POST /api/tenant/invoices.
  { id: 'invoice', label: 'Invoice', path: '/tenant/invoices',  perm: 'invoices.create' },
];

/** The URL an entry navigates to. */
export function quickCreateHref(item: Pick<QuickCreateItem, 'path'>): string {
  return `${item.path}?action=create`;
}

/** Entries this user can actually create: module active and permission held. */
export function visibleQuickCreateItems(
  state: NavLockState,
  items: readonly QuickCreateItem[] = QUICK_CREATE_ITEMS,
): QuickCreateItem[] {
  return items.filter(item => navLockReason(item, state) === null);
}
