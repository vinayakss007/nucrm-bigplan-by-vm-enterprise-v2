// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * UX audit (company related records, follow-up): the tasks, tickets and quotes
 * lists read `?company_id=`, pass it to their list APIs (which narrow by it
 * since #5328) and show a removable "Company: <name>" chip.
 *   - only a uuid counts; other params survive removing the filter;
 *   - the hook waits for the URL before a list may fetch (`ready`);
 *   - the chip names the company, falls back to a neutral label, and its
 *     labelled remove button drops the filter and the URL param;
 *   - the three pages wire it into their API reads; the company page's
 *     "View all" links carry the filter and tickets "Add" opens the form.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, renderHook, cleanup, waitFor, act } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import {
  companyIdFromSearch, searchWithoutCompany, useCompanyFilter, CompanyFilterChip,
} from '@/components/tenant/company-filter';
import { RELATED_DEFS } from '@/components/tenant/company-related-records';

const CO = '7d0f4b8e-2c1a-4f3b-9e6d-5a4c3b2a1f00';
const src = (p: string) => readFileSync(p, 'utf8');

function stubCompany(status: number, body: unknown) {
  const spy = vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
  vi.stubGlobal('fetch', spy);
  return spy;
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

describe('company_id parsing', () => {
  it('accepts a uuid only', () => {
    expect(companyIdFromSearch(`?company_id=${CO}`)).toBe(CO);
    expect(companyIdFromSearch('?company_id=acme')).toBeNull();
    expect(companyIdFromSearch('')).toBeNull();
  });
  it('removing the filter keeps other params', () => {
    expect(searchWithoutCompany(`?company_id=${CO}&q=x`)).toBe('?q=x');
    expect(searchWithoutCompany(`?company_id=${CO}`)).toBe('');
  });
});

describe('useCompanyFilter + chip', () => {
  it('reads the URL after mount, names the company, and the chip removes the filter', async () => {
    const spy = stubCompany(200, { data: { name: 'Acme Ltd' } });
    window.history.replaceState(null, '', `/tenant/tasks?company_id=${CO}&q=x`);
    function Harness() {
      const f = useCompanyFilter();
      return <><span data-testid="state">{`${f.ready}:${f.companyId ?? 'none'}`}</span><CompanyFilterChip filter={f} /></>;
    }
    render(<Harness />);
    await waitFor(() => expect(screen.getByTestId('state').textContent).toBe(`true:${CO}`));
    expect(await screen.findByText('Company: Acme Ltd')).toBeTruthy();
    expect(String((spy.mock.calls[0] as unknown[])[0])).toBe(`/api/tenant/companies/${CO}`);

    fireEvent.click(screen.getByRole('button', { name: 'Remove company filter: Acme Ltd' }));
    expect(screen.queryByTestId('company-filter-chip')).toBeNull();
    expect(screen.getByTestId('state').textContent).toBe('true:none');
    expect(window.location.pathname + window.location.search).toBe('/tenant/tasks?q=x');
  });

  it('keeps the filter with a neutral label when the name cannot be read', async () => {
    stubCompany(403, { error: 'Forbidden' });
    window.history.replaceState(null, '', `/tenant/quotes?company_id=${CO}`);
    function Harness() { return <CompanyFilterChip filter={useCompanyFilter()} />; }
    render(<Harness />);
    expect(await screen.findByText('Company: selected company')).toBeTruthy();
  });

  it('without the param: ready, no filter, no chip, no company read', async () => {
    const spy = stubCompany(200, {});
    const { result } = renderHook(() => useCompanyFilter());
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(result.current.companyId).toBeNull();
    act(() => { render(<CompanyFilterChip filter={result.current} />); });
    expect(screen.queryByTestId('company-filter-chip')).toBeNull();
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('list pages pass the filter to their APIs (source)', () => {
  it('tasks: company_id on the list read, re-read when the filter is known or cleared, chip shown', () => {
    const s = src('components/tenant/tasks-data-table.tsx');
    expect(s).toContain("params.set('company_id', companyFilter.companyId)");
    expect(s).toMatch(/\}, \[pagination\.pageSize, globalFilter, companyFilter\.companyId\]\)/);
    expect(s).toContain('lastCompany.current === companyFilter.companyId');
    expect(s).toContain('<CompanyFilterChip filter={companyFilter} />');
  });
  it('tickets: company_id in the params and the query key, no read before the URL is known, chip, ?action=create', () => {
    const s = src('app/tenant/tickets/page.tsx');
    expect(s).toContain("ticketsParams.set('company_id', companyFilter.companyId)");
    expect(s).toContain('company: companyFilter.companyId }]');
    expect(s).toContain('{ enabled: companyFilter.ready }');
    expect(s).toContain('<CompanyFilterChip filter={companyFilter} />');
    expect(s).toMatch(/useOpenCreateParam\(\(\) => setShowCreate\(true\)\)/);
  });
  it('quotes: company_id on the read, key still under QUOTES_QUERY, chip', () => {
    const s = src('app/tenant/quotes/page.tsx');
    expect(s).toContain('`/api/tenant/quotes${companyQs}`');
    expect(s).toContain('[...QUOTES_QUERY, { company: companyFilter.companyId }]');
    expect(s).toContain('{ enabled: companyFilter.ready }');
    expect(s).toContain('<CompanyFilterChip filter={companyFilter} />');
  });
  it('the APIs narrow by company_id (#5328, on main)', () => {
    for (const r of ['tasks', 'tickets', 'quotes']) {
      expect(src(`app/api/tenant/${r}/route.ts`), r).toContain("searchParams.get('company_id')");
    }
  });
  it('the company page links carry the filter; "Add ticket" opens the create form', () => {
    expect(src('components/tenant/company-related-records.tsx')).toContain('`${def.listHref}?company_id=${encodeURIComponent(companyId)}`');
    expect(RELATED_DEFS.tickets.addHref).toBe('/tenant/tickets?action=create');
  });
});
