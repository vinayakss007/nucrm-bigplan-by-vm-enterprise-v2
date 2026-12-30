// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * UX audit (company related records) — a company page showed no tasks,
 * tickets or quotes for the account. It now has a compact section for each,
 * read from the existing list APIs with a new `company_id` filter, and shown
 * only when the module is installed and the viewer has the view permission.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import CompanyRelatedRecords, { relatedUrl, toRelatedRows, RELATED_LIMIT } from '@/components/tenant/company-related-records';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const CO = '11111111-1111-4111-8111-111111111111';

let fetchSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => { fetchSpy = vi.spyOn(globalThis, 'fetch'); });
afterEach(() => vi.restoreAllMocks());

describe('pure helpers', () => {
  it('relatedUrl asks the list API for this company, capped at 5', () => {
    expect(relatedUrl('tasks', CO)).toBe(`/api/tenant/tasks?company_id=${CO}&limit=5`);
    expect(relatedUrl('tickets', CO)).toBe(`/api/tenant/tickets?company_id=${CO}&limit=5`);
    expect(relatedUrl('quotes', CO)).toBe(`/api/tenant/quotes?company_id=${CO}&limit=5`);
  });

  it('toRelatedRows maps each API shape to record links and keeps the total', () => {
    const tasks = toRelatedRows('tasks', { data: [{ id: 't1', title: 'Call', status: 'pending', due_date: '2026-03-01T00:00:00Z' }], total: 9 });
    expect(tasks.total).toBe(9);
    expect(tasks.rows[0]).toMatchObject({ title: 'Call', badge: 'pending', href: '/tenant/tasks/t1' });
    expect(tasks.rows[0].meta).toMatch(/^Due /);

    const tickets = toRelatedRows('tickets', { data: [{ id: 'k1', subject: 'Broken', status: 'open', createdAt: '2026-03-01T00:00:00Z' }], total: 1 });
    expect(tickets.rows[0]).toMatchObject({ title: 'Broken', badge: 'open', href: '/tenant/tickets/k1' });

    // The quotes API answers { quotes, total }, not { data }.
    const quotes = toRelatedRows('quotes', { quotes: [{ id: 'q1', title: 'Q', quoteNumber: 'Q-7', status: 'sent' }], total: 3 });
    expect(quotes.rows[0]).toMatchObject({ title: 'Q', meta: 'Q-7', badge: 'sent', href: '/tenant/quotes/q1' });
    expect(quotes.total).toBe(3);
  });

  it('never renders more than the limit', () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ id: `t${i}`, title: `T${i}` }));
    expect(toRelatedRows('tasks', { data: many, total: 8 }).rows).toHaveLength(RELATED_LIMIT);
  });
});

describe('<CompanyRelatedRecords>', () => {
  it('renders only the sections it is given, with count, record links, View all and Add', async () => {
    fetchSpy.mockImplementation(async (url) => {
      if (String(url).startsWith('/api/tenant/tasks')) return json({ data: [{ id: 't1', title: 'Send contract' }], total: 7 });
      return json({ quotes: [], total: 0 });
    });
    render(<CompanyRelatedRecords companyId={CO} sections={{ tasks: { canAdd: true }, quotes: { canAdd: false } }} />);

    expect(screen.queryByTestId('company-related-tickets')).toBeNull();
    await waitFor(() => expect(screen.getByText('Tasks (7)')).toBeTruthy());
    expect(screen.getByText('Send contract').closest('a')?.getAttribute('href')).toBe('/tenant/tasks/t1');
    expect(screen.getByRole('link', { name: /Add task/ }).getAttribute('href')).toBe('/tenant/tasks?action=create');

    await waitFor(() => expect(screen.getByText('Quotes (0)')).toBeTruthy());
    expect(screen.getByText('No quotes for this company')).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Add quote/ })).toBeNull();

    const viewAll = screen.getAllByRole('link', { name: 'View all' }).map((a) => a.getAttribute('href'));
    // The list pages read ?company_id= and show a removable chip (list company filter audit).
    expect(viewAll).toEqual([`/tenant/tasks?company_id=${CO}`, `/tenant/quotes?company_id=${CO}`]);
    expect(fetchSpy.mock.calls.map(([u]) => String(u))).toEqual([relatedUrl('tasks', CO), relatedUrl('quotes', CO)]);
  });

  it('a failed read shows an alert with retry, not an empty list (#3408)', async () => {
    fetchSpy.mockResolvedValueOnce(json({ error: 'Module not active: service-helpdesk' }, 403));
    render(<CompanyRelatedRecords companyId={CO} sections={{ tickets: { canAdd: false } }} />);
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/Tickets could not be loaded/));
    expect(screen.queryByText('No tickets for this company')).toBeNull();

    fetchSpy.mockResolvedValueOnce(json({ data: [], total: 0 }));
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getByText('No tickets for this company')).toBeTruthy());
  });

  it('renders nothing when no section is visible', () => {
    const { container } = render(<CompanyRelatedRecords companyId={CO} sections={{}} />);
    expect(container.innerHTML).toBe('');
  });
});

describe('server gating and API filters', () => {
  const page = read('app/tenant/companies/[id]/page.tsx');

  it('the company page gates tickets and quotes on view permission and module', () => {
    expect(page).toContain(`can(ctx, 'tickets.view') && await ModuleRegistry.hasModule(tid, 'service-helpdesk')`);
    expect(page).toContain(`can(ctx, 'quotes.view') && await ModuleRegistry.hasModule(tid, 'sales-quotes')`);
    expect(page).toContain(`tickets: { canAdd: can(ctx, 'tickets.manage') }`);
    expect(page).toContain(`quotes: { canAdd: can(ctx, 'quotes.manage') }`);
    expect(page).toContain(`tasks: { canAdd: can(ctx, 'tasks.create') }`);
    expect(page).toContain('<CompanyRelatedRecords companyId={company.id} sections={relatedSections} />');
  });

  it.each([
    ['app/api/tenant/tasks/route.ts', 'tasks', 'ctx.tenantId'],
    ['app/api/tenant/tickets/route.ts', 'supportTickets', 'ctx.tenantId'],
    ['app/api/tenant/quotes/route.ts', 'quotes', 'tenantId'],
  ])('%s filters by company_id through tenant-scoped contacts', (file, table, tenant) => {
    const src = read(file);
    expect(src).toContain(`searchParams.get('company_id')`);
    expect(src).toContain(`if (companyId && !isUuid(companyId)) return NextResponse.json(apiFail('BAD_REQUEST', 'Invalid company_id'), { status: 400 });`);
    expect(src).toContain(`eq(${table}.companyId, companyId)`);
    expect(src).toContain(`inArray(${table}.contactId, db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.tenantId, ${tenant}), eq(contacts.companyId, companyId), isNull(contacts.deletedAt))))`);
  });

  it('tasks also include the company deals; the existing owner scope still applies', () => {
    const src = read('app/api/tenant/tasks/route.ts');
    expect(src).toContain('inArray(tasks.dealId, db.select({ id: deals.id }).from(deals).where(and(eq(deals.tenantId, ctx.tenantId), eq(deals.companyId, companyId), isNull(deals.deletedAt))))');
    expect(src).toContain(`if (!can(ctx, 'tasks.view_all')) {`);
  });

  it('the quotes total is counted with the company filter only when it is set', () => {
    expect(read('app/api/tenant/quotes/route.ts')).toContain('.where(companyId ? whereClause : and(eq(quotes.tenantId, tenantId), isNull(quotes.deletedAt)))');
  });
});
