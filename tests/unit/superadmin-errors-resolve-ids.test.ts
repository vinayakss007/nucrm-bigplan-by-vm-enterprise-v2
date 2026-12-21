/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * A grouped error row resolves by `ids`.
 *
 * The Error Logs page collapses repeated occurrences into one row, so its
 * Resolve button sends every loaded id of the group. The PATCH route must
 * answer that with one `error_logs.id IN (...)` update, not fall through to
 * the single-id branch (or resolve nothing).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { PgDialect } from 'drizzle-orm/pg-core';

const dialect = new PgDialect({} as never);
const USER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const updateWhere = vi.fn(async () => undefined);
const updateSet = vi.fn(() => ({ where: updateWhere }));
const update = vi.fn(() => ({ set: updateSet }));

const mockDb = {
  update,
  select: vi.fn(() => {
    const chain: Record<string, unknown> = {};
    for (const m of ['from', 'leftJoin', 'where', 'orderBy']) chain[m] = () => chain;
    chain.limit = () => Promise.resolve([]);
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
const { PATCH } = await import('@/app/api/superadmin/errors/route');

function patch(body: unknown) {
  (requireAuth as ReturnType<typeof vi.fn>).mockResolvedValue({
    userId: USER, tenantId: null, isSuperAdmin: true, isAdmin: true,
    roleSlug: 'super_admin', permissions: {},
  });
  return (PATCH as (r: NextRequest) => Promise<Response>)(
    new NextRequest('http://localhost/api/superadmin/errors', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('PATCH /api/superadmin/errors', () => {
  it('resolves a grouped row by every id it was given', async () => {
    const res = await patch({ id: 'e3', ids: ['e3', 'e2', 'e1'] });
    expect(res.status).toBe(200);
    expect(update).toHaveBeenCalledTimes(1);
    expect(updateSet).toHaveBeenCalledWith(expect.objectContaining({ resolved: true }));

    const rendered = dialect.sqlToQuery(updateWhere.mock.calls[0]?.[0] as never);
    expect(rendered.sql).toContain('"error_logs"."id" in');
    expect(rendered.params).toEqual(['e3', 'e2', 'e1']);
  });

  it('still resolves a single id', async () => {
    await patch({ id: 'e1' });
    const rendered = dialect.sqlToQuery(updateWhere.mock.calls[0]?.[0] as never);
    expect(rendered.sql).toContain('"error_logs"."id" =');
    expect(rendered.params).toEqual(['e1']);
  });

  it('refuses a group larger than the list page', async () => {
    const res = await patch({ ids: Array.from({ length: 201 }, (_, i) => `e${i}`) });
    expect(res.status).toBe(400);
    expect(update).not.toHaveBeenCalled();
  });
});
