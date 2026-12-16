/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4055 — the combined dashboard stats route used to run its six independent
 * reads as two sequential Promise.all waves on the request's ONE pinned
 * connection, so node-postgres executed them one round trip at a time. It must
 * hand all six to runParallelReads in a single call, and the response shape
 * must not change.
 */
import { describe, it, expect, vi } from 'vitest';
import { NextRequest } from 'next/server';

const m = vi.hoisted(() => {
  const selectResults: unknown[][] = [];
  const chain: Record<string, unknown> = {};
  chain.select = vi.fn(() => chain);
  chain.from = vi.fn(() => chain);
  chain.innerJoin = vi.fn(() => chain);
  chain.leftJoin = vi.fn(() => chain);
  chain.where = vi.fn(() => chain);
  chain.groupBy = vi.fn(() => chain);
  chain.orderBy = vi.fn(() => chain);
  chain.limit = vi.fn(() => chain);
  chain.then = (onOk?: (v: unknown) => unknown) =>
    Promise.resolve(selectResults.shift() ?? []).then(onOk);

  return {
    db: { select: vi.fn(() => chain), execute: vi.fn() },
    chain,
    requireAuth: vi.fn(),
    runParallelReads: vi.fn(),
  };
});

vi.mock('@/drizzle/db', () => ({ db: m.db }));
vi.mock('@/lib/auth/middleware', () => ({ requireAuth: m.requireAuth, can: () => true }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(), tenantMeta: () => ({}) }));
vi.mock('@/lib/api/with-api-route', () => ({
  withApiRoute: <C>(fn: (request: NextRequest, context: C) => unknown) => fn,
}));
vi.mock('@/lib/db/request-connection', () => ({ runParallelReads: m.runParallelReads }));
vi.mock('@/lib/deals/won-stage-ids', () => ({
  resolveDealStageIds: async () => ({ won: ['won-1'], lost: ['lost-1'], terminal: ['won-1', 'lost-1'] }),
}));

const { GET } = await import('@/app/api/tenant/dashboard/stats/route');

describe('dashboard stats reads fan out through runParallelReads (#4055)', () => {
  it('passes all six independent reads in one bounded call', async () => {
    m.requireAuth.mockResolvedValue({
      userId: 'u1', tenantId: 't1', roleSlug: 'admin', permissions: { all: true },
      isAdmin: true, isSuperAdmin: false,
    });
    m.db.execute.mockResolvedValue({
      rows: [{
        contact_count: 2, company_count: 3, pending_tasks: 4, pipeline_total: 5,
        total_deals: 6, deals_this_month_value: 7, new_contacts_this_month: 8, won_this_month: 9,
      }],
    });
    m.runParallelReads.mockImplementation(async (tasks: Array<() => Promise<unknown>>) =>
      Promise.all(tasks.map((task) => task())));

    const res = await GET(new NextRequest('http://localhost:3000/api/tenant/dashboard/stats'));

    expect(res.status).toBe(200);
    expect(m.runParallelReads).toHaveBeenCalledTimes(1);
    const [tasks, options] = m.runParallelReads.mock.calls[0] as [Array<() => Promise<unknown>>, { concurrency?: number }];
    // The six reads: combined counts, deals by stage, and the four recent lists.
    expect(tasks).toHaveLength(6);
    expect(options).toEqual({ concurrency: 4 });

    const body = await res.json() as { data: Record<string, unknown> };
    expect(body.data).toMatchObject({
      contactCount: 2, companyCount: 3, pendingTasks: 4, pipeline: 5,
      totalDeals: 6, dealsThisMonthValue: 7, newContactsThisMonth: 8, wonThisMonth: 9,
    });
  });
});
