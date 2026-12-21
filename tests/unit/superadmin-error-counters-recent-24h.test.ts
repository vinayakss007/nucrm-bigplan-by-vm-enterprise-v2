/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * The Error Logs level cards count the last 24 hours, not the all-time backlog.
 *
 * `error_logs` has no dedupe and no retention: a cron failing every minute for a
 * week left thousands of unresolved rows, and the Fatal / Error / Warn cards
 * printed that pile as if it were happening now. The cards now read
 * `fatal_recent` / `error_recent` / `warn_recent`, which the summary query scopes
 * to the same 24-hour window as `last_day`. The all-time `*_unresolved` fields
 * stay in the payload for existing consumers, so this test also pins that they
 * were not the ones narrowed by accident.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { PgDialect } from 'drizzle-orm/pg-core';

const dialect = new PgDialect({} as never);

const USER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SUMMARY = {
  fatal_unresolved: 30, error_unresolved: 70, warn_unresolved: 110,
  fatal_recent: 3, error_recent: 7, warn_recent: 11,
  last_hour: 2, last_day: 26,
};

/** Every selection object the route handed to `db.select`, in call order. */
const selections: Record<string, unknown>[] = [];

/** Which read the next call should fail, so the failure paths are exercised. */
let summaryOutcome: 'ok' | 'fail' = 'ok';
let listOutcome: 'ok' | 'fail' = 'ok';

const mockDb = {
  select: vi.fn((fields: Record<string, unknown>) => {
    selections.push(fields);
    if ('fatal_recent' in fields) {
      return {
        from: () => ({
          then: (resolve: (rows: unknown[]) => unknown, reject: (err: unknown) => unknown) =>
            (summaryOutcome === 'fail'
              ? Promise.reject(new Error('counts unavailable'))
              : Promise.resolve([SUMMARY])
            ).then(resolve, reject),
        }),
      };
    }
    const chain: Record<string, unknown> = {};
    for (const m of ['from', 'leftJoin', 'where', 'orderBy']) chain[m] = () => chain;
    chain.limit = () =>
      listOutcome === 'fail' ? Promise.reject(new Error('list unavailable')) : Promise.resolve([]);
    return chain;
  }),
};

vi.mock('@/drizzle/db', () => ({ db: mockDb }));
vi.mock('@/lib/auth/middleware', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth/middleware')>('@/lib/auth/middleware');
  return { ...actual, requireAuth: vi.fn() };
});
vi.mock('@/lib/api/with-api-route', () => ({
  withApiRoute: <C>(fn: (request: NextRequest, context: C) => unknown) => fn,
}));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn() }));
vi.mock('@/lib/errors/github-issue', () => ({
  errorFingerprint: () => 'fingerprint',
  getCachedIssueUrl: () => null,
}));
vi.mock('@/lib/errors/github-config', () => ({
  getEffectiveGitHubIssueConfig: vi.fn(async () => null),
  rowToRouteErrorInput: (row: { message: string; context: unknown }) => ({ message: row.message, context: row.context }),
}));

const { requireAuth } = await import('@/lib/auth/middleware');
const { GET } = await import('@/app/api/superadmin/errors/route');

async function getErrors() {
  (requireAuth as ReturnType<typeof vi.fn>).mockResolvedValue({
    userId: USER, tenantId: null, isSuperAdmin: true, isAdmin: true,
    roleSlug: 'super_admin', permissions: {},
  });
  const res = await (GET as (r: NextRequest) => Promise<Response>)(
    new NextRequest('http://localhost/api/superadmin/errors?resolved=false'),
  );
  expect(res.status).toBe(200);
  return (await res.json()) as { summary?: typeof SUMMARY; summary_failed?: boolean };
}

beforeEach(() => {
  selections.length = 0;
  summaryOutcome = 'ok';
  listOutcome = 'ok';
  vi.clearAllMocks();
});

describe('Error Logs summary counters', () => {
  it('keeps the all-time backlog in the payload for existing consumers', async () => {
    const json = await getErrors();
    expect(json.summary?.fatal_unresolved).toBe(30);
    expect(json.summary?.error_unresolved).toBe(70);
    expect(json.summary?.warn_unresolved).toBe(110);
  });

  it('answers the level cards with the recent window', async () => {
    const json = await getErrors();
    expect(json.summary?.fatal_recent).toBe(3);
    expect(json.summary?.error_recent).toBe(7);
    expect(json.summary?.warn_recent).toBe(11);
  });

  it('renders the 24-hour window into each recent counter only', async () => {
    await getErrors();
    const summary = selections.find((s) => 'fatal_recent' in s);
    expect(summary).toBeDefined();

    for (const key of ['fatal_recent', 'error_recent', 'warn_recent']) {
      const { sql } = dialect.sqlToQuery(summary?.[key] as never);
      expect(sql, `${key} lost its 24-hour window`).toContain("interval '24 hours'");
      expect(sql, `${key} stopped excluding resolved rows`).toContain('"error_logs"."resolved"');
    }

    for (const key of ['fatal_unresolved', 'error_unresolved', 'warn_unresolved']) {
      const { sql } = dialect.sqlToQuery(summary?.[key] as never);
      expect(sql, `${key} is supposed to stay all-time`).not.toContain("interval '24 hours'");
    }
  });

  it('reports a failed counter read instead of five firm zeros', async () => {
    summaryOutcome = 'fail';
    const json = await getErrors();
    expect(json.summary_failed).toBe(true);
    expect(json.summary, 'a failed read must not arrive as a zeroed object').toBeUndefined();
  });

  it('fails the request when the list cannot be read, so the page cannot call it clean', async () => {
    listOutcome = 'fail';
    (requireAuth as ReturnType<typeof vi.fn>).mockResolvedValue({
      userId: USER, tenantId: null, isSuperAdmin: true, isAdmin: true,
      roleSlug: 'super_admin', permissions: {},
    });
    const res = await (GET as (r: NextRequest) => Promise<Response>)(
      new NextRequest('http://localhost/api/superadmin/errors?resolved=false'),
    );
    expect(res.status).toBe(500);
  });
});
