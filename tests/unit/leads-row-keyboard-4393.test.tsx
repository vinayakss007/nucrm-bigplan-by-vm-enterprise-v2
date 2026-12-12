// @vitest-environment jsdom
/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
/**
 * #4393 — both leads-list navigation surfaces in leads-client-new.tsx were
 * mouse-only div onClicks: the table row's name cell (router.push to the
 * lead) and the kanban card (onNavigate). Neither contained nested
 * interactives, so following the #4481 audit-row precedent each is now a
 * focusable button (Enter/Space) named "View lead <name>". Mouse clicks
 * are unchanged.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ push: vi.fn() }));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: nav.push, replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/tenant/leads',
}));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

import LeadsClientNew from '@/components/tenant/leads-client-new';

const lead = {
  id: 'lead-1', first_name: 'Ada', last_name: 'Lovelace', email: 'ada@x.io', phone: '555-1',
  company_name: 'Analytical Ltd', title: 'CTO', lead_status: 'new', lead_source: 'web',
  score: 80, lifecycle_stage: '', budget: 1200, authority_level: '', assigned_to: '',
  assigned_name: '', tags: [], created_at: '2026-12-01T00:00:00Z',
};

const resp = (body: unknown, ok = true, status = 200) => ({ ok, status, json: async () => body }) as Response;

function mount() {
  vi.stubGlobal('fetch', vi.fn(async (input: unknown) =>
    String(input).includes('/api/tenant/leads?') ? resp({ data: [lead], total: 1 }) : resp({ data: [] })));
  render(<LeadsClientNew
    permissions={{ canCreate: true, canEdit: true, canDelete: true }}
    teamMembers={[]} companies={[]} contacts={[]} stats={[]} sources={[]}
    tenantId="t1" userId="u1"
  />);
}

beforeEach(() => { vi.clearAllMocks(); nav.push.mockClear(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('#4393: leads table name cell is keyboard operable', () => {
  it('is a focusable "View lead" button opened by Enter, Space and click', async () => {
    mount();
    const nameCell = await screen.findByRole('button', { name: 'View lead Ada Lovelace' });
    expect(nameCell.tabIndex).toBe(0);
    expect(nameCell.className).toContain('focus-visible:ring-2');

    fireEvent.keyDown(nameCell, { key: 'Enter' });
    expect(nav.push).toHaveBeenCalledTimes(1);
    expect(nav.push).toHaveBeenCalledWith('/tenant/leads/lead-1');
    nav.push.mockClear();

    // fireEvent returns false when the handler calls preventDefault().
    expect(fireEvent.keyDown(nameCell, { key: ' ' })).toBe(false);
    expect(nav.push).toHaveBeenCalledWith('/tenant/leads/lead-1');
    nav.push.mockClear();

    fireEvent.keyDown(nameCell, { key: 'a' });
    expect(nav.push).not.toHaveBeenCalled();

    fireEvent.click(nameCell);
    expect(nav.push).toHaveBeenCalledWith('/tenant/leads/lead-1');
  });
});

describe('#4393: leads kanban card is keyboard operable', () => {
  it('is a focusable "View lead" button opened by Enter and Space', async () => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: /Board/ }));

    const card = await screen.findByRole('button', { name: 'View lead Ada Lovelace' });
    expect(card.tabIndex).toBe(0);
    expect(card.className).toContain('focus-visible:ring-2');

    fireEvent.keyDown(card, { key: 'Enter' });
    expect(nav.push).toHaveBeenCalledWith('/tenant/leads/lead-1');
    nav.push.mockClear();

    expect(fireEvent.keyDown(card, { key: ' ' })).toBe(false);
    expect(nav.push).toHaveBeenCalledWith('/tenant/leads/lead-1');
    nav.push.mockClear();

    fireEvent.keyDown(card, { key: 'a' });
    expect(nav.push).not.toHaveBeenCalled();
  });
});
