// @vitest-environment jsdom
/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
/**
 * #4393 — the contacts mobile card (components/tenant/contacts-client.tsx,
 * the Swipeable list under `md:hidden`) navigated from a div onClick with
 * no keyboard path. The desktop list already has a name <Link> and the grid
 * cards are already <Link>s; the mobile card contains no nested
 * interactives (avatar/name/status/email/phone are static), so per the
 * #4481 precedent it is now a focusable button named "View contact <name>".
 * Mouse behaviour is unchanged.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ push: vi.fn() }));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: nav.push, replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/tenant/contacts',
}));
vi.mock('@/hooks/use-open-create-param', () => ({ useOpenCreateParam: () => {} }));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/components/tenant/import-modal', () => ({ default: () => null }));

import TenantContactsClient from '@/components/tenant/contacts-client';

const permissions = { canCreate: true, canEdit: true, canDelete: true, canViewAll: true };

function mount() {
  vi.stubGlobal('fetch', vi.fn(async () => ({
    ok: true, status: 200, json: async () => ({ data: [], total: 0 }),
  })));
  render(
    <TenantContactsClient
      initialContacts={[{ id: 'c1', first_name: 'Ada', last_name: 'Lovelace', email: 'ada@example.com' }]}
      companies={[]} teamMembers={[]} permissions={permissions}
      tenantId="t1" userId="u1" defaultView="list"
    />,
  );
}

beforeEach(() => { vi.clearAllMocks(); nav.push.mockClear(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('#4393: contacts mobile card is keyboard operable', () => {
  it('is a focusable "View contact" button opened by Enter, Space and click', () => {
    mount();
    const card = screen.getByRole('button', { name: 'View contact Ada Lovelace' });
    expect(card.tabIndex).toBe(0);
    expect(card.className).toContain('focus-visible:ring-2');

    fireEvent.keyDown(card, { key: 'Enter' });
    expect(nav.push).toHaveBeenCalledWith('/tenant/contacts/c1');
    nav.push.mockClear();

    // fireEvent returns false when the handler calls preventDefault().
    expect(fireEvent.keyDown(card, { key: ' ' })).toBe(false);
    expect(nav.push).toHaveBeenCalledWith('/tenant/contacts/c1');
    nav.push.mockClear();

    fireEvent.keyDown(card, { key: 'a' });
    expect(nav.push).not.toHaveBeenCalled();

    fireEvent.click(card);
    expect(nav.push).toHaveBeenCalledWith('/tenant/contacts/c1');
  });
});
