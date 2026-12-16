/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4055 — the dashboard batch endpoint ran its widget handlers through a
 * hand-rolled queue on the request's ONE pinned connection, so every widget's
 * auth re-check and reads queued one round trip at a time. It must dispatch
 * them through runParallelReads with the existing concurrency bound, keep
 * per-widget error isolation, and log a failed widget only after the
 * read-only fan-out (logError writes to error_logs).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const w = vi.hoisted(() => {
  const state = { fail: false, events: [] as string[] };
  const GET = async () => {
    if (state.fail) throw new Error('widget exploded');
    return new Response(JSON.stringify({ data: 'ok' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  const widget = () => ({ GET });
  return {
    state,
    GET,
    widget,
    runParallelReads: vi.fn(),
    logError: vi.fn(() => { state.events.push('log'); }),
  };
});

vi.mock('@/app/api/tenant/dashboard/widgets/activity/route', () => w.widget());
vi.mock('@/app/api/tenant/dashboard/widgets/contacts/recent/route', () => w.widget());
vi.mock('@/app/api/tenant/dashboard/widgets/deals/closing/route', () => w.widget());
vi.mock('@/app/api/tenant/dashboard/widgets/follow-ups/route', () => w.widget());
vi.mock('@/app/api/tenant/dashboard/widgets/invoices/route', () => w.widget());
vi.mock('@/app/api/tenant/dashboard/widgets/leads/route', () => w.widget());
vi.mock('@/app/api/tenant/dashboard/widgets/notifications/route', () => w.widget());
vi.mock('@/app/api/tenant/dashboard/widgets/stats/contacts/route', () => w.widget());
vi.mock('@/app/api/tenant/dashboard/widgets/stats/pipeline/route', () => w.widget());
vi.mock('@/app/api/tenant/dashboard/widgets/stats/revenue/route', () => w.widget());
vi.mock('@/app/api/tenant/dashboard/widgets/stats/tasks/route', () => w.widget());
vi.mock('@/app/api/tenant/dashboard/widgets/tasks/route', () => w.widget());
vi.mock('@/app/api/tenant/dashboard/widgets/tickets/route', () => w.widget());

vi.mock('@/lib/db/request-connection', () => ({ runParallelReads: w.runParallelReads }));
vi.mock('@/lib/errors-server', () => ({ logError: w.logError }));
vi.mock('@/lib/api/with-api-route', () => ({
  withApiRoute: <C>(fn: (request: NextRequest, context: C) => unknown) => fn,
}));

const { GET } = await import('@/app/api/tenant/dashboard/batch/route');

const PATHS = [
  '/api/tenant/dashboard/widgets/activity',
  '/api/tenant/dashboard/widgets/stats/pipeline',
  '/api/tenant/dashboard/widgets/tickets',
];
const url = (paths: string[]) =>
  new NextRequest(`http://localhost:3000/api/tenant/dashboard/batch?paths=${encodeURIComponent(paths.join(','))}`);

beforeEach(() => {
  w.state.fail = false;
  w.state.events = [];
  w.runParallelReads.mockReset();
  w.logError.mockClear();
  // Faithful stand-in for the primitive: run the thunks with the bound asked for.
  w.runParallelReads.mockImplementation(async (tasks: Array<() => Promise<unknown>>, opts?: { concurrency?: number }) => {
    w.state.events.push('fanout-start');
    const queue = [...tasks];
    const workers = Array.from({ length: Math.min(opts?.concurrency ?? 4, queue.length) }, async () => {
      for (let task = queue.shift(); task !== undefined; task = queue.shift()) await task();
    });
    await Promise.all(workers);
    w.state.events.push('fanout-end');
    return tasks.map(() => undefined);
  });
});

describe('dashboard batch dispatches widgets through runParallelReads (#4055)', () => {
  it('hands every widget to the bounded fan-out and returns each result', async () => {
    const res = await GET(url(PATHS));

    expect(res.status).toBe(200);
    expect(w.runParallelReads).toHaveBeenCalledTimes(1);
    const [tasks, options] = w.runParallelReads.mock.calls[0] as [Array<() => Promise<unknown>>, { concurrency?: number }];
    expect(tasks).toHaveLength(PATHS.length);
    expect(options).toEqual({ concurrency: 3 });

    const body = await res.json() as { data: { results: Record<string, { status: number; body: unknown }> } };
    for (const path of PATHS) {
      expect(body.data.results[path]).toMatchObject({ status: 200, body: { data: 'ok' } });
    }
  });

  it('isolates a failing widget and logs it only after the read-only fan-out', async () => {
    w.state.fail = true;

    const res = await GET(url([PATHS[0]!]));

    expect(res.status).toBe(200);
    const body = await res.json() as { data: { results: Record<string, { status: number; body: unknown }> } };
    expect(body.data.results[PATHS[0]!]).toMatchObject({ status: 500, body: { error: 'widget fetch failed' } });
    expect(w.logError).toHaveBeenCalledTimes(1);
    // The error_logs insert must not run inside a parallel-read worker task.
    expect(w.state.events).toEqual(['fanout-start', 'fanout-end', 'log']);
  });
});
