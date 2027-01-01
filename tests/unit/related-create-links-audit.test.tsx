// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * UX audit (flow ★1) — "add related" entry points must create the record
 * already linked. The deal page's "Add task" linked to /tenant/tasks?deal=<id>
 * and the company page's "Add contact" to /tenant/contacts?company=<id>; neither
 * list page reads that parameter, so the user landed on an unfiltered list and
 * the new record was not linked. "Add lead" went to the bare leads list.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh }) }));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/client-logger', () => ({ clientLogError: vi.fn() }));
vi.mock('@/components/documents/documents-panel', () => ({ default: () => null }));
vi.mock('@/components/tenant/deal-related-panel', () => ({ default: () => null }));
vi.mock('@/components/tenant/deal-timeline', () => ({ default: () => null }));
vi.mock('@/components/tenant/deal-forecast', () => ({ default: () => null }));

import DealDetailClient from '@/components/tenant/deal-detail-client';
import { QuickAddTask, taskRelationFields } from '@/components/tenant/quick-add-task';
import { dealRelationFields } from '@/components/tenant/quick-add-deal';
import { CompanyQuickAddPerson, CompanyQuickAddDeal, companyPersonRequest } from '@/components/tenant/company-quick-add';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

type FetchCall = [string, RequestInit | undefined];
let fetchSpy: ReturnType<typeof vi.spyOn>;
const postsTo = (url: string) =>
  (fetchSpy.mock.calls as FetchCall[]).filter(([u, init]) => u === url && init?.method === 'POST');

beforeEach(() => {
  vi.clearAllMocks();
  // A fresh Response per call: the deal page also reads its stages on mount.
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
    new Response(JSON.stringify({ data: { id: 'NEW1', title: 'x' } }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
  );
});
afterEach(() => vi.restoreAllMocks());

describe('relation payload helpers', () => {
  it('taskRelationFields keeps the ids that are set and drops blanks', () => {
    expect(taskRelationFields({ deal_id: 'D1', contact_id: 'C1' })).toEqual({ deal_id: 'D1', contact_id: 'C1' });
    expect(taskRelationFields({ deal_id: 'D1', contact_id: null })).toEqual({ deal_id: 'D1' });
    expect(taskRelationFields({ contact_id: '' })).toEqual({});
  });

  it('dealRelationFields links the contact and/or the company', () => {
    expect(dealRelationFields('C1', 'CO1')).toEqual({ contact_id: 'C1', company_id: 'CO1' });
    expect(dealRelationFields(undefined, 'CO1')).toEqual({ company_id: 'CO1' });
    expect(dealRelationFields('C1', null)).toEqual({ contact_id: 'C1' });
  });

  it('companyPersonRequest targets the right API with company_id set', () => {
    const form = { first_name: ' Ada ', last_name: '', email: '' };
    expect(companyPersonRequest('contact', form, { id: 'CO1', name: 'Acme' })).toEqual({
      url: '/api/tenant/contacts',
      body: { first_name: 'Ada', last_name: null, email: null, company_id: 'CO1' },
    });
    expect(companyPersonRequest('lead', form, { id: 'CO1', name: 'Acme' })).toEqual({
      url: '/api/tenant/leads',
      body: { first_name: 'Ada', last_name: null, email: null, company_id: 'CO1', company: 'Acme' },
    });
  });
});

describe('deal page: "Add task" creates the task in place, linked to the deal', () => {
  const props = {
    deal: { id: 'D1', title: 'Renewal', contact_id: 'C1' },
    tasks: [],
    activities: [],
    permissions: { canEdit: true, canDelete: false, canViewValue: true },
    tenantId: 'T1',
    userId: 'U1',
  };

  it('no longer links to the tasks list with an ignored ?deal= parameter', () => {
    const { container } = render(<DealDetailClient {...props} />);
    expect(container.querySelector('a[href*="/tenant/tasks?deal="]')).toBeNull();
    expect(read('components/tenant/deal-detail-client.tsx')).not.toContain('/tenant/tasks?deal=');
  });

  it('posts deal_id and the deal contact, then refreshes the record', async () => {
    render(<DealDetailClient {...props} />);
    fireEvent.click(screen.getByRole('button', { name: /Add task/i }));
    fireEvent.change(screen.getByLabelText('Task title'), { target: { value: 'Send proposal' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Task' }));
    await waitFor(() => expect(postsTo('/api/tenant/tasks')).toHaveLength(1));
    const body = JSON.parse(String(postsTo('/api/tenant/tasks')[0][1]?.body));
    expect(body).toMatchObject({ title: 'Send proposal', deal_id: 'D1', contact_id: 'C1' });
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });
});

describe('contact page: the shared QuickAddTask still links the contact', () => {
  it('posts contact_id', async () => {
    const onAdded = vi.fn();
    render(<QuickAddTask relation={{ contact_id: 'C9' }} onAdded={onAdded} />);
    fireEvent.click(screen.getByRole('button', { name: /Add Task/ }));
    fireEvent.change(screen.getByLabelText('Task title'), { target: { value: 'Call back' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Task' }));
    await waitFor(() => expect(onAdded).toHaveBeenCalled());
    const body = JSON.parse(String(postsTo('/api/tenant/tasks')[0][1]?.body));
    expect(body).toMatchObject({ title: 'Call back', contact_id: 'C9' });
    expect(body).not.toHaveProperty('deal_id');
  });

  it('the contact page uses the shared form and links deals to the contact company', () => {
    const src = read('components/tenant/contact-detail-client.tsx');
    expect(src).toContain("from './quick-add-task'");
    expect(src).not.toMatch(/function QuickAddTask/);
    expect(src).toContain('companyId={contact.company_id}');
  });
});

describe('company page: add contact / lead / deal in place, linked to the company', () => {
  it.each([
    ['contact', '/api/tenant/contacts'],
    ['lead', '/api/tenant/leads'],
  ] as const)('"Add %s" posts company_id and refreshes the page', async (kind, url) => {
    render(<CompanyQuickAddPerson kind={kind} companyId="CO1" companyName="Acme" />);
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`Add ${kind}`) }));
    fireEvent.change(screen.getByLabelText('First name'), { target: { value: 'Ada' } });
    fireEvent.click(screen.getByRole('button', { name: `Create ${kind}` }));
    await waitFor(() => expect(postsTo(url)).toHaveLength(1));
    expect(JSON.parse(String(postsTo(url)[0][1]?.body))).toMatchObject({ first_name: 'Ada', company_id: 'CO1' });
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it('"Add Deal" posts company_id', async () => {
    render(<CompanyQuickAddDeal companyId="CO1" />);
    fireEvent.click(screen.getByRole('button', { name: /Add Deal/ }));
    fireEvent.change(screen.getByPlaceholderText('Deal title...'), { target: { value: 'Acme renewal' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Deal' }));
    await waitFor(() => expect(postsTo('/api/tenant/deals')).toHaveLength(1));
    expect(JSON.parse(String(postsTo('/api/tenant/deals')[0][1]?.body))).toMatchObject({ title: 'Acme renewal', company_id: 'CO1' });
  });

  it('the company page wires the in-place forms behind the create permissions', () => {
    const src = read('app/tenant/companies/[id]/page.tsx');
    expect(src).not.toContain('/tenant/contacts?company=');
    expect(src).not.toContain('href={`/tenant/leads`}');
    expect(src).toContain(`can(ctx, 'leads.create') && <CompanyQuickAddPerson kind="lead"`);
    expect(src).toContain(`can(ctx, 'contacts.create') && <CompanyQuickAddPerson kind="contact"`);
    expect(src).toContain(`can(ctx, 'deals.create') && <CompanyQuickAddDeal`);
    // The Deals card is always shown so a company with no deals can get one.
    expect(src).not.toContain('{deals.length > 0 && (');
  });
});
