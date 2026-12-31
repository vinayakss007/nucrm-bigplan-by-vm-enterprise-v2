// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * UX audit plan item 7: next-step prompts after a lead converts and after a
 * deal is won or lost.
 *   - lead converted: "Open deal" (only when a deal was created), "Open contact",
 *     "Add follow-up task"; the existing redirect to the contact is kept;
 *   - deal won: "Create invoice" only with invoices.create, prefilled with the contact;
 *   - deal lost: "Log reason" writes metadata.loss_reason via the bulk update_field action;
 *   - the toast is dismissible (labelled button, Escape) and its actions are buttons;
 *   - the task form reads ?deal_id=&contact_id= only for ids it can show;
 *   - the convert route still returns deal_id; the three stage-move call sites use the prompt.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, renderHook, cleanup, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { Toaster } from 'react-hot-toast';
import toast from 'react-hot-toast';

const push = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, refresh: vi.fn(), replace: vi.fn() }),
}));

import {
  leadConvertedActions, dealClosedActions, closedByMove, dealOutcome, taskCreateHref,
  invoiceCreateHref, taskPrefillFromSearch, promptLeadConverted, showNextStepToast,
} from '@/components/tenant/next-step-prompts';
import { useDealClosePrompt, canCreateInvoices, LOSS_REASON_FIELD } from '@/components/tenant/use-deal-close-prompt';

const labels = (a: { label: string }[]) => a.map(x => x.label);
const src = (p: string) => readFileSync(p, 'utf8');

function mockFetch(routes: Record<string, unknown>) {
  const calls: { url: string; init?: RequestInit }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const key = Object.keys(routes).find(k => url.startsWith(k));
    const body = key ? routes[key] : { error: 'nope' };
    return new Response(JSON.stringify(body), { status: key ? 200 : 404, headers: { 'Content-Type': 'application/json' } });
  }));
  return calls;
}

beforeEach(() => { push.mockReset(); });
afterEach(() => { act(() => toast.remove()); cleanup(); vi.unstubAllGlobals(); });

describe('lead converted actions', () => {
  it('offers the deal, the contact and a follow-up task linked to both', () => {
    const a = leadConvertedActions({ contactId: 'c1', dealId: 'd1' });
    expect(labels(a)).toEqual(['Open deal', 'Open contact', 'Add follow-up task']);
    expect(a[0]!.href).toBe('/tenant/deals/d1');
    expect(a[1]!.href).toBe('/tenant/contacts/c1');
    expect(a[2]!.href).toBe('/tenant/tasks?action=create&deal_id=d1&contact_id=c1');
  });

  it('drops "Open deal" when the conversion created no deal', () => {
    expect(labels(leadConvertedActions({ contactId: 'c1', dealId: null }))).toEqual(['Open contact', 'Add follow-up task']);
  });

  it('keeps the redirect to the contact and shows the prompt', async () => {
    render(<Toaster />);
    const nav = vi.fn();
    act(() => promptLeadConverted({ contact_id: 'c1', deal_id: 'd1', message: 'Lead converted to new contact.' }, nav));
    expect(nav).toHaveBeenCalledWith('/tenant/contacts/c1');
    expect(await screen.findByText('Lead converted to new contact. What next?')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open deal' }));
    expect(nav).toHaveBeenLastCalledWith('/tenant/deals/d1');
  });
});

describe('deal closed actions', () => {
  it('won: invoice (prefilled with the contact) only with invoices.create', () => {
    const base = { outcome: 'won' as const, dealId: 'd1', contactId: 'c1' };
    expect(labels(dealClosedActions({ ...base, canCreateInvoice: true }))).toEqual(['Create invoice', 'Add follow-up task', 'Open contact']);
    expect(dealClosedActions({ ...base, canCreateInvoice: true })[0]!.href).toBe('/tenant/invoices?action=create&contactId=c1');
    expect(labels(dealClosedActions({ ...base, canCreateInvoice: false }))).toEqual(['Add follow-up task', 'Open contact']);
  });

  it('lost: "Log reason" and never an invoice', () => {
    const onLogReason = vi.fn();
    const a = dealClosedActions({ outcome: 'lost', dealId: 'd1', contactId: null, canCreateInvoice: true, onLogReason });
    expect(labels(a)).toEqual(['Log reason', 'Add follow-up task']);
    a[0]!.onClick!();
    expect(onLogReason).toHaveBeenCalled();
  });

  it('only a move INTO won/lost counts as a close', () => {
    expect(dealOutcome('Closed Won')).toBe('won');
    expect(dealOutcome('Lost')).toBe('lost');
    expect(dealOutcome('Proposal')).toBeNull();
    expect(closedByMove('Proposal', 'Won')).toBe('won');
    expect(closedByMove('Proposal', 'Closed Lost')).toBe('lost');
    expect(closedByMove('Won', 'Won')).toBeNull();
    expect(closedByMove('Won', 'Proposal')).toBeNull();
  });

  it('hrefs', () => {
    expect(taskCreateHref({})).toBe('/tenant/tasks?action=create');
    expect(invoiceCreateHref(null)).toBe('/tenant/invoices?action=create');
  });
});

describe('next-step toast accessibility', () => {
  it('has a labelled dismiss button, a named action group, and Escape closes it', async () => {
    render(<Toaster />);
    act(() => { showNextStepToast({ id: 't1', title: 'Deal won. What next?', actions: [{ label: 'Open contact', href: '/x' }], navigate: vi.fn() }); });
    expect(await screen.findByRole('group', { name: 'Next steps' })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('Deal won. What next?');
    fireEvent.keyDown(screen.getByTestId('next-step-toast'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('next-step-toast')).toBeNull(), { timeout: 3000 });

    act(() => { showNextStepToast({ id: 't2', title: 'Again', actions: [], navigate: vi.fn() }); });
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss' }));
    await waitFor(() => expect(screen.queryByText('Again')).toBeNull(), { timeout: 3000 });
  });
});

describe('invoice permission check', () => {
  it('needs invoices.create (or admin); a failed /me read hides the action', async () => {
    mockFetch({ '/api/tenant/me': { permissions: { 'invoices.create': true } } });
    expect(await canCreateInvoices()).toBe(true);
    mockFetch({ '/api/tenant/me': { permissions: { 'invoices.view': true } } });
    expect(await canCreateInvoices()).toBe(false);
    mockFetch({ '/api/tenant/me': { is_admin: true, permissions: {} } });
    expect(await canCreateInvoices()).toBe(true);
    mockFetch({});
    expect(await canCreateInvoices()).toBe(false);
  });
});

describe('useDealClosePrompt', () => {
  it('returns false and shows nothing for a non-closing move', () => {
    const { result } = renderHook(() => useDealClosePrompt(push));
    expect(result.current.promptStageMove({ id: 'd1' }, 'Lead', 'Proposal')).toBe(false);
  });

  it('lost → "Log reason" opens the dialog and saves metadata.loss_reason via update_field', async () => {
    const calls = mockFetch({
      '/api/tenant/admin/picklists': { picklists: { loss_reasons: [{ value: 'price', label: 'Price' }] } },
      '/api/tenant/deals/bulk': { ok: true },
    });
    function Harness() {
      const p = useDealClosePrompt();
      return <><Toaster />{p.dialog}<button onClick={() => p.promptStageMove({ id: 'd1', title: 'Acme' }, 'Proposal', 'Lost')}>move</button></>;
    }
    render(<Harness />);
    fireEvent.click(screen.getByText('move'));
    fireEvent.click(await screen.findByRole('button', { name: 'Log reason' }));
    const select = await screen.findByLabelText('Loss reason');
    await screen.findByRole('option', { name: 'Price' });
    fireEvent.change(select, { target: { value: 'price' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save reason' }));
    await waitFor(() => expect(calls.some(c => c.url === '/api/tenant/deals/bulk')).toBe(true));
    const body = JSON.parse(String(calls.find(c => c.url === '/api/tenant/deals/bulk')!.init!.body));
    expect(body).toEqual({ action: 'update_field', deal_ids: ['d1'], payload: { field_key: LOSS_REASON_FIELD, field_value: 'price' } });
    expect(src('app/api/tenant/deals/bulk/route.ts')).toContain("'loss_reason'");
  });

  it('won → actions navigate through the caller\'s router', async () => {
    mockFetch({ '/api/tenant/me': { permissions: { 'invoices.create': true } } });
    function Harness() {
      const p = useDealClosePrompt(push);
      return <><Toaster /><button onClick={() => p.promptStageMove({ id: 'd1', contactId: 'c1' }, 'Proposal', 'Won')}>move</button></>;
    }
    render(<Harness />);
    fireEvent.click(screen.getByText('move'));
    fireEvent.click(await screen.findByRole('button', { name: 'Create invoice' }));
    expect(push).toHaveBeenCalledWith('/tenant/invoices?action=create&contactId=c1');
  });
});

describe('task form prefill', () => {
  it('reads deal_id and contact_id only from a create link, and only ids the form can show', () => {
    const opts = { contactIds: ['c1'], dealIds: ['d1'] };
    expect(taskPrefillFromSearch('?action=create&deal_id=d1&contact_id=c1', opts)).toEqual({ deal_id: 'd1', contact_id: 'c1' });
    expect(taskPrefillFromSearch('?action=create&deal_id=zz&contact_id=c1', opts)).toEqual({ contact_id: 'c1' });
    // a filtered list URL without action=create does not prefill
    expect(taskPrefillFromSearch('?deal_id=d1', opts)).toEqual({});
    expect(taskPrefillFromSearch('', opts)).toEqual({});
  });
});

describe('wiring (source)', () => {
  it('the convert route still returns deal_id', () => {
    expect(src('app/api/tenant/leads/[id]/convert/route.ts')).toMatch(/deal_id: result\.dealId/);
  });
  it('lead detail uses the prompt; the three stage-move sites use useDealClosePrompt', () => {
    expect(src('components/tenant/lead-detail-client.tsx')).toContain('promptLeadConverted(data');
    for (const f of ['components/tenant/deal-detail-client.tsx', 'components/tenant/deals-kanban.tsx', 'app/tenant/deals/kanban/kanban-client.tsx']) {
      const s = src(f);
      expect(s, f).toMatch(/useDealClosePrompt\(/);
      expect(s, f).toContain('promptStageMove(');
      expect(s, f).toContain('{closePromptDialog}');
    }
    const tasks = src('components/tenant/tasks-data-table.tsx');
    expect(tasks).toContain('taskPrefillFromSearch(typeof window');
    expect(tasks).toContain('useOpenCreateParam(() => setShowAdd(true))');
  });
});
