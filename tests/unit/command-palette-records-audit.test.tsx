// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * UX audit ★3: the ⌘K palette finds records and lists recently viewed ones.
 *   - record search reuses GET /api/tenant/search, debounced, min 2 chars,
 *     and aborts superseded or abandoned requests;
 *   - the recent list is per tenant and user, capped at 8, stores only
 *     type/id/label/url/time, evicts expired and malformed entries;
 *   - detail pages record a visit.
 */
import React from 'react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, renderHook, cleanup, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
}));

import {
  RECENT_RECORDS_MAX, RECENT_RECORDS_TTL_MS, addRecentRecord, parseRecentRecords, readRecentRecords,
  recentRecordsKey, saveRecentRecord, toRecentRecord, type RecentRecord,
} from '@/lib/recent-records';
import { useRecordSearch, toRecordHits, RECORD_SEARCH_DEBOUNCE_MS } from '@/hooks/use-record-search';
import { useRecordVisit, RecentRecordsScope } from '@/hooks/use-record-visit';
import { CommandPalette } from '@/components/shared/command-palette';

const NOW = 1_800_000_000_000;
const rec = (i: number, at = NOW - i): RecentRecord => toRecentRecord({ type: 'contact', id: `c${i}`, label: `Person ${i}`, at }, NOW)!;

function memoryStorage(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: vi.fn((k: string, v: string) => { m.set(k, v); }),
    dump: (k: string) => m.get(k),
  };
}

function jsonResponse(body: unknown, ok = true, status = 200): Response {
  return { ok, status, json: async () => body } as unknown as Response;
}

describe('recent records list', () => {
  it('is keyed per tenant and user, and refuses to key without both', () => {
    expect(recentRecordsKey('t1', 'u1')).toBe('nucrm_recent_records:t1:u1');
    expect(recentRecordsKey('t1', 'u2')).not.toBe(recentRecordsKey('t1', 'u1'));
    expect(recentRecordsKey('t1', '')).toBeNull();
    expect(recentRecordsKey(undefined, 'u1')).toBeNull();
  });

  it('caps at 8, newest first, one entry per record', () => {
    let list: RecentRecord[] = [];
    for (let i = 0; i < 12; i++) list = addRecentRecord(list, rec(i, NOW + i));
    expect(list).toHaveLength(RECENT_RECORDS_MAX);
    expect(list[0]!.id).toBe('c11');
    list = addRecentRecord(list, rec(5, NOW + 100));
    expect(list.filter(r => r.id === 'c5')).toHaveLength(1);
    expect(list[0]!.id).toBe('c5');
    expect(list).toHaveLength(RECENT_RECORDS_MAX);
  });

  it('caps an oversized stored list and drops malformed, unsafe and expired entries', () => {
    const stored = [
      ...Array.from({ length: 20 }, (_, i) => rec(i)),
      { type: 'invoice', id: 'x', label: 'Not a record type', at: NOW },
      { type: 'deal', id: '../../admin', label: 'Path escape', at: NOW },
      { type: 'deal', id: 'd1', label: '   ', at: NOW },
      { type: 'company', id: 'old', label: 'Expired', at: NOW - RECENT_RECORDS_TTL_MS - 1 },
      null, 'junk',
    ];
    const list = parseRecentRecords(JSON.stringify(stored), NOW);
    expect(list).toHaveLength(RECENT_RECORDS_MAX);
    expect(list.map(r => r.id)).toEqual(['c0', 'c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7']);
    expect(parseRecentRecords('{not json', NOW)).toEqual([]);
    expect(parseRecentRecords('{"a":1}', NOW)).toEqual([]);
  });

  it('stores only type, id, label, url and time, with the url derived from type and id', () => {
    const r = toRecentRecord({ type: 'deal', id: 'd1', label: 'Acme  renewal', at: NOW, email: 'x@y.z', url: 'https://evil' } as never, NOW)!;
    expect(Object.keys(r).sort()).toEqual(['at', 'id', 'label', 'type', 'url']);
    expect(r).toEqual({ type: 'deal', id: 'd1', label: 'Acme renewal', url: '/tenant/deals/d1', at: NOW });
    expect(toRecentRecord({ type: 'lead', id: 'l1', label: 'x'.repeat(500) }, NOW)!.label).toHaveLength(120);
  });

  it('evicts expired entries from storage on read', () => {
    const key = 'k';
    const s = memoryStorage({ [key]: JSON.stringify([rec(1), { ...rec(2), at: NOW - RECENT_RECORDS_TTL_MS - 5 }]) });
    expect(readRecentRecords(s, key, NOW).map(r => r.id)).toEqual(['c1']);
    expect(JSON.parse(s.dump(key)!)).toHaveLength(1);
  });

  it('saveRecentRecord writes the capped list and ignores invalid visits', () => {
    const s = memoryStorage();
    for (let i = 0; i < 10; i++) saveRecentRecord(s, 'k', { type: 'company', id: `co${i}`, label: `Co ${i}` }, NOW + i);
    expect(JSON.parse(s.dump('k')!)).toHaveLength(RECENT_RECORDS_MAX);
    expect(saveRecentRecord(s, 'k', { type: 'company', id: 'a/b', label: 'bad' }, NOW)).toBeNull();
  });
});

describe('useRecordSearch', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    vi.useFakeTimers();
    fetchMock = vi.fn(async () => jsonResponse({ contacts: [{ id: 'c1', first_name: 'Ada', last_name: 'Lovelace', email: 'ada@x.io' }], companies: [], deals: [], leads: [], tasks: [{ id: 't1', title: 'not a record' }] }));
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); cleanup(); });

  it('does not search below 2 characters', async () => {
    const { result } = renderHook(() => useRecordSearch('a'));
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.current.status).toBe('idle');
  });

  it('debounces: rapid typing sends one request for the final query', async () => {
    const { rerender, result } = renderHook(({ q }) => useRecordSearch(q), { initialProps: { q: 'ad' } });
    await act(async () => { vi.advanceTimersByTime(RECORD_SEARCH_DEBOUNCE_MS - 50); });
    rerender({ q: 'ada' });
    await act(async () => { vi.advanceTimersByTime(RECORD_SEARCH_DEBOUNCE_MS - 50); });
    rerender({ q: 'ada l' });
    expect(fetchMock).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(RECORD_SEARCH_DEBOUNCE_MS); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]![0])).toBe('/api/tenant/search?q=ada%20l&limit=5');
    await act(async () => { await Promise.resolve(); });
    await vi.waitFor(() => expect(result.current.status).toBe('ok'));
    expect(result.current).toEqual({ status: 'ok', hits: [{ type: 'contact', id: 'c1', label: 'Ada Lovelace', detail: 'ada@x.io', url: '/tenant/contacts/c1' }] });
  });

  it('aborts the in-flight request when the query changes, and on unmount', async () => {
    const signals: AbortSignal[] = [];
    fetchMock.mockImplementation((_u: unknown, init?: RequestInit) => {
      signals.push(init!.signal!);
      return new Promise<Response>(() => {});
    });
    const { rerender, unmount } = renderHook(({ q }) => useRecordSearch(q), { initialProps: { q: 'acme' } });
    await act(async () => { vi.advanceTimersByTime(RECORD_SEARCH_DEBOUNCE_MS); });
    expect(signals).toHaveLength(1);
    rerender({ q: 'acme corp' });
    expect(signals[0]!.aborted).toBe(true);
    await act(async () => { vi.advanceTimersByTime(RECORD_SEARCH_DEBOUNCE_MS); });
    expect(signals).toHaveLength(2);
    unmount();
    expect(signals[1]!.aborted).toBe(true);
  });

  it('reports a failed search as an error, not as no results', async () => {
    fetchMock.mockImplementation(async () => jsonResponse({ error: 'boom' }, false, 500));
    const { result } = renderHook(() => useRecordSearch('acme'));
    await act(async () => { vi.advanceTimersByTime(RECORD_SEARCH_DEBOUNCE_MS); });
    await vi.waitFor(() => expect(result.current.status).toBe('error'));
  });

  it('maps all four record types and skips tasks', () => {
    const hits = toRecordHits({
      contacts: [{ id: 'c', first_name: null, last_name: null, email: 'e@x' }],
      companies: [{ id: 'co', name: 'Acme' }],
      deals: [{ id: 'd', title: 'Renewal' }],
      leads: [{ id: 'l', first_name: 'Lee', company_name: 'Beta' }],
      tasks: [{ id: 't', title: 'Call' }],
    });
    expect(hits.map(h => `${h.type}:${h.label}:${h.url}`)).toEqual([
      'contact:e@x:/tenant/contacts/c', 'company:Acme:/tenant/companies/co', 'deal:Renewal:/tenant/deals/d', 'lead:Lee:/tenant/leads/l',
    ]);
  });
});

describe('document hits in the palette (flow review finding 8)', () => {
  it('maps tickets, invoices and quotes after the four record types, linking to their pages', () => {
    const hits = toRecordHits({
      contacts: [{ id: 'c', first_name: 'Ada', last_name: null, email: null }],
      tickets: [{ id: 't', subject: 'Printer jam', status: 'open' }],
      invoices: [{ id: 'i', invoice_number: 'INV-0042', title: 'Retainer', status: 'paid', first_name: 'Ada', last_name: 'L' }],
      quotes: [{ id: 'q', quote_number: null, title: 'Renewal', status: 'draft' }],
    });
    expect(hits.map(h => `${h.type}:${h.label}:${h.url}`)).toEqual([
      'contact:Ada:/tenant/contacts/c', 'ticket:Printer jam:/tenant/tickets/t',
      'invoice:INV-0042:/tenant/invoices/i', 'quote:Renewal:/tenant/quotes/q',
    ]);
    expect(hits[2]!.detail).toBe('Retainer · paid · Ada L');
    // A quote with no number shows its title as the label, not twice.
    expect(hits[3]!.detail).toBe('draft');
  });
});

describe('recording visits', () => {
  afterEach(() => { cleanup(); window.localStorage.clear(); });

  it('useRecordVisit stores the visit under the shell-provided tenant and user', () => {
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <RecentRecordsScope.Provider value={{ tenantId: 't1', userId: 'u1' }}>{children}</RecentRecordsScope.Provider>
    );
    renderHook(() => useRecordVisit('deal', 'd1', 'Acme renewal'), { wrapper });
    const stored = JSON.parse(window.localStorage.getItem('nucrm_recent_records:t1:u1')!);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ type: 'deal', id: 'd1', label: 'Acme renewal', url: '/tenant/deals/d1' });
  });

  it('does nothing outside the shell', () => {
    renderHook(() => useRecordVisit('deal', 'd1', 'Acme'));
    expect(window.localStorage.length).toBe(0);
  });

  it('is used by the contact, company, deal and lead detail pages', () => {
    for (const [file, type] of [
      ['app/tenant/contacts/[id]/page.tsx', 'contact'],
      ['app/tenant/companies/[id]/page.tsx', 'company'],
      ['app/tenant/deals/[id]/page.tsx', 'deal'],
      ['app/tenant/leads/[id]/page.tsx', 'lead'],
    ]) {
      expect(readFileSync(file!, 'utf8')).toContain(`<RecordVisit type="${type}"`);
    }
    expect(readFileSync('components/shared/record-visit.tsx', 'utf8')).toMatch(/useRecordVisit\(type, id, label\)/);
    expect(readFileSync('components/tenant/layout/shell.tsx', 'utf8')).toMatch(/<RecentRecordsScope\.Provider value=\{recentScope\}>\{children\}/);
  });
});

describe('CommandPalette record groups', () => {
  afterEach(() => { cleanup(); window.localStorage.clear(); vi.unstubAllGlobals(); });

  it('shows the recently viewed records for this tenant and user only', () => {
    window.localStorage.setItem('nucrm_recent_records:t1:u1', JSON.stringify([rec(1, Date.now())]));
    window.localStorage.setItem('nucrm_recent_records:t1:u2', JSON.stringify([{ ...rec(2, Date.now()), label: 'Someone else' }]));
    render(<CommandPalette open onOpenChange={vi.fn()} isSuperAdmin={false} tenantId="t1" userId="u1" />);
    expect(screen.getByText('Recent')).toBeTruthy();
    expect(screen.getByText('Person 1')).toBeTruthy();
    expect(screen.queryByText('Someone else')).toBeNull();
  });

  it('lists record hits from the search endpoint under Records', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ contacts: [], companies: [{ id: 'co1', name: 'Globex Corporation' }], deals: [], leads: [] })));
    render(<CommandPalette open onOpenChange={vi.fn()} isSuperAdmin={false} tenantId="t1" userId="u1" />);
    fireEvent.change(screen.getByLabelText('Type a command or search...'), { target: { value: 'globex' } });
    await waitFor(() => expect(screen.getByText('Globex Corporation')).toBeTruthy(), { timeout: 2000 });
    expect(screen.getByText('Records')).toBeTruthy();
    expect(screen.queryByText('No results found')).toBeNull();
  });
});
