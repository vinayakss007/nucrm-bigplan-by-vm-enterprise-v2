// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * UX audit ★3: header "+ New" quick-create menu.
 *   - entries are filtered by the same module/permission rules as the sidebar;
 *   - module-gated entries (Ticket, Quote) need the module AND the permission;
 *   - the menu is a real button with menu semantics;
 *   - choosing an entry navigates to `?action=create`, or, when already on the
 *     list page, asks the mounted page to open its form;
 *   - `n n` opens the menu.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, renderHook, cleanup } from '@testing-library/react';
import { readFileSync } from 'node:fs';

const push = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, refresh: vi.fn(), replace: vi.fn() }),
}));

let activeModules: string[] = [];
vi.mock('@/lib/modules/client-gate', () => ({
  useModules: () => ({ hasModule: (id: string) => activeModules.includes(id) }),
}));

import QuickCreateMenu from '@/components/tenant/layout/quick-create-menu';
import { QUICK_CREATE_ITEMS, visibleQuickCreateItems, quickCreateHref } from '@/lib/navigation/quick-create';
import { navLockReason } from '@/lib/navigation/lock';
import { useOpenCreateParam, OPEN_CREATE_EVENT } from '@/hooks/use-open-create-param';
import { useHotkeys, OPEN_QUICK_CREATE_EVENT } from '@/components/shared/use-hotkeys';

const ALL_CREATE = Object.fromEntries(QUICK_CREATE_ITEMS.map(i => [i.perm, true]));
const ids = (state: Parameters<typeof visibleQuickCreateItems>[0]) => visibleQuickCreateItems(state).map(i => i.id);

describe('quick-create permission filtering', () => {
  it('shows nothing to a user with no create permissions', () => {
    expect(ids({ hasModule: () => true, isAdmin: false, permissions: {} })).toEqual([]);
    expect(ids({ hasModule: () => true, isAdmin: false, permissions: null })).toEqual([]);
  });

  it('shows the core records to a rep with create permissions, and no module-gated ones while the modules are off', () => {
    expect(ids({ hasModule: () => false, isAdmin: false, permissions: ALL_CREATE }))
      .toEqual(['contact', 'company', 'deal', 'lead', 'task', 'invoice']);
  });

  it('needs both the module and the permission for Ticket and Quote', () => {
    const helpdeskOnly = (m: string) => m === 'service-helpdesk';
    expect(ids({ hasModule: helpdeskOnly, isAdmin: false, permissions: { 'tickets.manage': true } })).toEqual(['ticket']);
    // Module on, permission missing (tickets.view is not a create permission).
    expect(ids({ hasModule: helpdeskOnly, isAdmin: false, permissions: { 'tickets.view': true } })).toEqual([]);
    // Permission held, module off.
    expect(ids({ hasModule: () => false, isAdmin: false, permissions: { 'quotes.manage': true } })).toEqual([]);
  });

  it('drops a single missing permission and keeps the rest', () => {
    const { 'deals.create': _omit, ...noDeals } = ALL_CREATE;
    expect(ids({ hasModule: () => false, isAdmin: false, permissions: noDeals })).not.toContain('deal');
    expect(ids({ hasModule: () => false, isAdmin: false, permissions: noDeals })).toContain('contact');
  });

  it('gives admins and `all` holders every entry whose module is active', () => {
    expect(ids({ hasModule: () => true, isAdmin: true, permissions: {} })).toHaveLength(QUICK_CREATE_ITEMS.length);
    expect(ids({ hasModule: () => true, isAdmin: false, permissions: { all: true } })).toHaveLength(QUICK_CREATE_ITEMS.length);
    // Admin rights never bypass an inactive module.
    expect(ids({ hasModule: () => false, isAdmin: true, permissions: {} })).not.toContain('ticket');
  });

  it('uses the sidebar lock rule for every entry', () => {
    const state = { hasModule: (m: string) => m === 'sales-quotes', isAdmin: false, permissions: { 'quotes.manage': true, 'leads.create': true } };
    for (const item of QUICK_CREATE_ITEMS) {
      expect(visibleQuickCreateItems(state).includes(item)).toBe(navLockReason(item, state) === null);
    }
  });

  it('uses the same module ids as the sidebar', () => {
    const nav = readFileSync('components/tenant/layout/sidebar-nav.ts', 'utf8');
    expect(nav).toMatch(/href:'\/tenant\/tickets'.*module:'service-helpdesk'/);
    expect(nav).toMatch(/href:'\/tenant\/quotes'.*module:'sales-quotes'/);
  });

  it('every target list page opens its form from ?action=create', () => {
    const pageFor: Record<string, string> = {
      contact: 'components/tenant/contacts-client.tsx',
      company: 'components/tenant/companies-data-table.tsx',
      deal: 'components/tenant/deals-data-table.tsx',
      lead: 'components/tenant/leads-client-new.tsx',
      task: 'components/tenant/tasks-data-table.tsx',
      ticket: 'app/tenant/tickets/page.tsx',
      quote: 'app/tenant/quotes/page.tsx',
      invoice: 'app/tenant/invoices/page.tsx',
    };
    for (const item of QUICK_CREATE_ITEMS) {
      expect(quickCreateHref(item)).toBe(`${item.path}?action=create`);
      expect(readFileSync(pageFor[item.id]!, 'utf8')).toMatch(/useOpenCreateParam\(\(\) => set\w+\(true\)\)/);
    }
  });
});

describe('QuickCreateMenu', () => {
  beforeEach(() => { push.mockReset(); window.history.replaceState(null, '', '/tenant/dashboard'); activeModules = []; });
  afterEach(() => cleanup());

  const openMenu = () => {
    const trigger = screen.getByRole('button', { name: 'Create new record' });
    fireEvent.keyDown(trigger, { key: 'Enter' });
    return trigger;
  };

  it('renders nothing when the user can create nothing', () => {
    const { container } = render(<QuickCreateMenu permissions={{}} isAdmin={false} />);
    expect(container.innerHTML).toBe('');
  });

  it('is a menu button listing only permitted entries', () => {
    activeModules = ['service-helpdesk'];
    render(<QuickCreateMenu permissions={{ 'contacts.create': true, 'tickets.manage': true }} isAdmin={false} />);
    const trigger = openMenu();
    expect(trigger.getAttribute('aria-haspopup')).toBe('menu');
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const labels = screen.getAllByRole('menuitem').map(el => el.textContent);
    expect(labels).toEqual(['Contact', 'Ticket']);
  });

  it('navigates to the list with ?action=create', () => {
    render(<QuickCreateMenu permissions={{}} isAdmin />);
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Lead' }));
    expect(push).toHaveBeenCalledWith('/tenant/leads?action=create');
  });

  it('asks the mounted page to open its form when already on that list', () => {
    window.history.replaceState(null, '', '/tenant/leads');
    const onEvent = vi.fn();
    window.addEventListener(OPEN_CREATE_EVENT, onEvent);
    render(<QuickCreateMenu permissions={{}} isAdmin />);
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Lead' }));
    window.removeEventListener(OPEN_CREATE_EVENT, onEvent);
    expect(push).not.toHaveBeenCalled();
    expect((onEvent.mock.calls[0]![0] as CustomEvent).detail).toEqual({ path: '/tenant/leads' });
  });

  it('opens on the open-quick-create event', () => {
    render(<QuickCreateMenu permissions={{}} isAdmin />);
    act(() => { window.dispatchEvent(new CustomEvent(OPEN_QUICK_CREATE_EVENT)); });
    expect(screen.getAllByRole('menuitem').length).toBeGreaterThan(0);
  });
});

describe('same-page open and the n n hotkey', () => {
  afterEach(() => cleanup());

  it('useOpenCreateParam opens the form for an event aimed at the current path only', () => {
    window.history.replaceState(null, '', '/tenant/leads');
    const open = vi.fn();
    renderHook(() => useOpenCreateParam(open));
    act(() => { window.dispatchEvent(new CustomEvent(OPEN_CREATE_EVENT, { detail: { path: '/tenant/contacts' } })); });
    expect(open).not.toHaveBeenCalled();
    act(() => { window.dispatchEvent(new CustomEvent(OPEN_CREATE_EVENT, { detail: { path: '/tenant/leads' } })); });
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('an import-param listener ignores a create event', () => {
    window.history.replaceState(null, '', '/tenant/contacts');
    const open = vi.fn();
    renderHook(() => useOpenCreateParam(open, 'import'));
    act(() => { window.dispatchEvent(new CustomEvent(OPEN_CREATE_EVENT, { detail: { path: '/tenant/contacts' } })); });
    expect(open).not.toHaveBeenCalled();
  });

  it('n n dispatches open-quick-create and n c still navigates', () => {
    const onOpen = vi.fn();
    window.addEventListener(OPEN_QUICK_CREATE_EVENT, onOpen);
    renderHook(() => useHotkeys({ onOpenCommandPalette: vi.fn(), onToggleShortcutsDialog: vi.fn() }));
    fireEvent.keyDown(window, { key: 'n' });
    fireEvent.keyDown(window, { key: 'n' });
    expect(onOpen).toHaveBeenCalledTimes(1);
    push.mockReset();
    fireEvent.keyDown(window, { key: 'n' });
    fireEvent.keyDown(window, { key: 'c' });
    expect(push).toHaveBeenCalledWith('/tenant/contacts?action=create');
    window.removeEventListener(OPEN_QUICK_CREATE_EVENT, onOpen);
  });
});
