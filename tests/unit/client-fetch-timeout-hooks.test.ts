// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 *
 * The last raw client fetch sites outside apiFetch/fetchJsonSafe also carry
 * deadlines now (widget coordinator, SWR fetcher, module gate, delete-with-
 * undo, mark-all-read): each is awaited on a user-action path, so a hung
 * endpoint previously froze the action instead of reaching its error path.
 * Same policy as client-fetch-timeout.test.ts — signal present, caller's
 * other init fields preserved.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, renderHook, act, waitFor } from '@testing-library/react';
import { createElement } from 'react';

const undoCallback: { fn: (() => Promise<void>) | null } = { fn: null };
vi.mock('@/components/ui/confirm-dialog', () => ({
  confirmThen: async (_msg: string, fn: () => Promise<void>) => { await fn(); },
}));
vi.mock('@/lib/undo', () => ({
  showUndoToast: (_msg: string, fn: () => Promise<void>) => { undoCallback.fn = fn; },
}));
vi.mock('react-hot-toast', () => ({
  default: { error: vi.fn(), success: vi.fn() },
}));

import { fetchWidgetData } from '@/hooks/widget-fetch-coordinator';
import { defaultFetcher } from '@/lib/swr-config';
import { markAllRead } from '@/lib/use-notifications';
import { ModuleProvider } from '@/lib/modules/client-gate';
import { useDeleteWithUndo } from '@/lib/use-delete-with-undo';

type Seen = Array<{ url: unknown; init?: RequestInit }>;

function stubFetch(handler: (url: string) => Response) {
  const seen: Seen = [];
  vi.stubGlobal('fetch', vi.fn(async (url: unknown, init?: RequestInit) => {
    seen.push({ url, init });
    return handler(String(url));
  }));
  return seen;
}

const okJson = (body: unknown) => new Response(JSON.stringify(body), {
  status: 200, headers: { 'Content-Type': 'application/json' },
});

afterEach(() => {
  vi.unstubAllGlobals();
  undoCallback.fn = null;
});

describe('widget fetch coordinator deadlines', () => {
  it('direct (non-batch) fetch carries the deadline', async () => {
    const seen = stubFetch(() => okJson({ hello: 'world' }));
    const out = await fetchWidgetData('/api/tenant/some-widget');
    expect(out.status).toBe(200);
    expect(seen[0]?.init?.signal).toBeInstanceOf(AbortSignal);
    expect(seen[0]?.init?.credentials).toBe('include');
  });

  it('batch fetch carries the deadline', async () => {
    const path = '/api/tenant/dashboard/widgets/stats';
    const seen = stubFetch(() => okJson({ data: { results: { [path]: { status: 200, body: { n: 1 } } } } }));
    const out = await fetchWidgetData(path);
    expect(out).toEqual({ status: 200, json: { n: 1 } });
    expect(String(seen[0]?.url)).toContain('/api/tenant/dashboard/batch?paths=');
    expect(seen[0]?.init?.signal).toBeInstanceOf(AbortSignal);
  });
});

describe('SWR defaultFetcher carries the deadline', () => {
  it('passes a signal and still resolves parsed JSON', async () => {
    const seen = stubFetch(() => okJson({ data: [1] }));
    await expect(defaultFetcher('/api/tenant/deals')).resolves.toEqual({ data: [1] });
    expect(seen[0]?.init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('still throws the typed FetchError on non-2xx', async () => {
    stubFetch(() => new Response(JSON.stringify({ error: 'no' }), { status: 500 }));
    await expect(defaultFetcher('/api/tenant/deals')).rejects.toMatchObject({ status: 500 });
  });
});

describe('markAllRead carries the deadline', () => {
  it('PATCHes with a signal', async () => {
    const seen = stubFetch(() => okJson({ ok: true }));
    await markAllRead();
    expect(seen[0]?.init?.method).toBe('PATCH');
    expect(seen[0]?.init?.signal).toBeInstanceOf(AbortSignal);
  });
});

describe('ModuleProvider fetch carries the deadline', () => {
  it('mount-time module load is bounded', async () => {
    const seen = stubFetch(() => okJson({ data: [] }));
    render(createElement(ModuleProvider, null, createElement('span', null, 'x')));
    await waitFor(() => expect(seen.length).toBeGreaterThan(0));
    expect(seen[0]?.url).toBe('/api/tenant/modules');
    expect(seen[0]?.init?.signal).toBeInstanceOf(AbortSignal);
    expect(seen[0]?.init?.credentials).toBe('include');
  });
});

describe('delete-with-undo deadlines both calls', () => {
  it('DELETE and the undo PATCH both carry signals', async () => {
    const seen = stubFetch(() => okJson({ ok: true }));
    const onRefresh = vi.fn();
    const { result } = renderHook(() => useDeleteWithUndo('contact', onRefresh));

    await act(async () => { await result.current.deleteEntity('c1', 'Delete?'); });
    expect(seen[0]?.url).toBe('/api/tenant/contacts/c1');
    expect(seen[0]?.init?.method).toBe('DELETE');
    expect(seen[0]?.init?.signal).toBeInstanceOf(AbortSignal);
    expect(undoCallback.fn).not.toBeNull();

    await act(async () => { await undoCallback.fn?.(); });
    expect(seen[1]?.url).toBe('/api/tenant/trash');
    expect(seen[1]?.init?.method).toBe('PATCH');
    expect(seen[1]?.init?.signal).toBeInstanceOf(AbortSignal);
  });
});
