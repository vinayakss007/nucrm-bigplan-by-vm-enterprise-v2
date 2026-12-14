// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4393 — deals-kanban cards (components/tenant/deals-kanban.tsx, both the
 * desktop column cards and the touch column cards) navigated from a
 * draggable div onClick with the deal title as plain text, and their
 * icon-only menu triggers had no accessible name. The cards contain
 * buttons (stage picker, dropdown menu), so the card cannot become
 * role="button" (nested interactives, #4481 lesson); instead the title is
 * now a real <button> to the same destination (stopPropagation, so the
 * drag card's click handler doesn't double-navigate and drag behaviour is
 * untouched), the dropdown triggers are named "Deal actions for <title>",
 * and the mobile stage button is named per-deal.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const nav = vi.hoisted(() => ({ push: vi.fn() }));

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: nav.push }) }));
vi.mock('@/hooks/use-open-create-param', () => ({ useOpenCreateParam: () => {} }));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

import DealsKanban from '@/components/tenant/deals-kanban';

const resp = (body: unknown, ok = true, status = 200) => ({ ok, status, json: async () => body }) as Response;
const aDeal = {
  id: 'D1', title: 'Existing deal', amount: 1000, stageId: 'lead', stage_name: 'lead',
  close_date: null, contact_id: null, company_id: null, first_name: null, last_name: null,
  company_name: null, assigned_to: null, created_at: '2026-11-18T00:00:00Z',
};
const stage = { id: 'lead', name: 'Lead', order: 1, pipelineId: 'P1' };

function mount() {
  vi.stubGlobal('fetch', vi.fn(async () => resp({ data: [aDeal] })));
  render(
    <DealsKanban
      initialDeals={[aDeal]} stages={[stage]} contacts={[]} companies={[]} teamMembers={[]}
      permissions={{ canCreate: true, canEdit: true, canDelete: true }}
    />,
  );
}

beforeEach(() => { vi.clearAllMocks(); nav.push.mockClear(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('#4393: deals kanban card titles and menu triggers are keyboard operable', () => {
  it('card titles are native buttons navigating exactly once', () => {
    mount();
    const titles = screen.getAllByRole('button', { name: 'View deal Existing deal' });
    expect(titles.length).toBeGreaterThan(0);
    for (const t of titles) {
      expect(t.tagName).toBe('BUTTON');
      expect(t.className).toContain('focus-visible:ring-2');
    }
    fireEvent.click(titles[0]!);
    expect(nav.push).toHaveBeenCalledTimes(1);
    expect(nav.push).toHaveBeenCalledWith('/tenant/deals/D1');
  });

  it('dropdown triggers are named per deal', () => {
    mount();
    const triggers = screen.getAllByRole('button', { name: 'Deal actions for Existing deal' });
    expect(triggers.length).toBeGreaterThan(0);
  });

  it('mobile stage button is named per deal', () => {
    mount();
    expect(screen.getByRole('button', { name: 'Change stage for Existing deal' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Change stage' })).toBeNull();
  });
});
