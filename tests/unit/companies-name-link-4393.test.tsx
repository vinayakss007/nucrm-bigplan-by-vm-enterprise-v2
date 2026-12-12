// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4393 — a company card (components/tenant/companies-client.tsx) navigates
 * via a div onClick, but the card also contains a Website link and
 * Edit/Delete buttons, so the card itself cannot become role="button"
 * (nested interactives, #4481 lesson). The company name is now a real
 * <Link> (mirroring the contacts list name link), giving keyboard users the
 * same destination; stopPropagation keeps the card handler from
 * double-navigating. Mouse card clicks are unchanged.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const nav = vi.hoisted(() => ({ push: vi.fn() }));

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: nav.push }) }));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/use-delete-with-undo', () => ({
  useDeleteWithUndo: () => ({ deleteEntity: vi.fn() }),
}));

import TenantCompaniesClient from '@/components/tenant/companies-client';

const resp = (body: unknown, ok = true, status = 200) => ({ ok, status, json: async () => body }) as Response;
const aCompany = { id: 'C1', name: 'Acme', industry: 'Software', website: 'https://acme.test', contact_count: 3 };

function mount() {
  vi.stubGlobal('fetch', vi.fn(async () => resp({ data: [aCompany] })));
  render(
    <TenantCompaniesClient
      initialCompanies={[aCompany]}
      permissions={{ canCreate: true, canEdit: true, canDelete: true }}
      tenantId="T1" userId="U1"
    />,
  );
}

beforeEach(() => { vi.clearAllMocks(); nav.push.mockClear(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('#4393: company card name is a keyboard-operable link', () => {
  it('name is a real link to the company, tabbable with a focus ring', () => {
    mount();
    const link = screen.getByRole('link', { name: 'Acme' });
    expect(link.tagName).toBe('A');
    expect(link.getAttribute('href')).toBe('/tenant/companies/C1');
    expect(link.tabIndex).toBe(0);
    expect(link.className).toContain('focus-visible:ring-2');
  });

  it('link click does not also fire the card navigation', () => {
    mount();
    fireEvent.click(screen.getByRole('link', { name: 'Acme' }));
    expect(nav.push).not.toHaveBeenCalled();
  });

  it('mouse click on the card body still navigates exactly once', () => {
    mount();
    fireEvent.click(screen.getByText('A'));
    expect(nav.push).toHaveBeenCalledTimes(1);
    expect(nav.push).toHaveBeenCalledWith('/tenant/companies/C1');
  });

  it('Edit button still opens the form without navigating', () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(screen.getByText('Edit Company')).toBeTruthy();
    expect(nav.push).not.toHaveBeenCalled();
  });
});
