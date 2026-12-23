/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * The tenant announcement read: active, time-valid, audience-scoped.
 *
 * Announcements had no reader, so this route is what makes the composer
 * meaningful. The predicate is graded through PgDialect rather than by
 * inspecting drizzle internals.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { PgDialect } from 'drizzle-orm/pg-core';

const TENANT = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const dialect = new PgDialect({} as never);

const H = vi.hoisted(() => ({
  rows: [] as unknown[],
  where: null as unknown,
  isSuperAdmin: false,
}));

vi.mock('@/lib/api/with-api-route', () => ({
  withApiRoute: <T>(handler: T): T => handler,
}));
vi.mock('@/lib/auth/middleware', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth/middleware')>('@/lib/auth/middleware');
  return {
    ...actual,
    requireAuth: async () => ({ tenantId: TENANT, userId: USER, isSuperAdmin: H.isSuperAdmin, permissions: {} }),
  };
});
vi.mock('@/drizzle/db', () => ({
  db: {
    select: () => {
      const chain: Record<string, unknown> = {};
      chain['from'] = () => chain;
      chain['where'] = (predicate: unknown) => { H.where = predicate; return chain; };
      chain['orderBy'] = () => chain;
      chain['limit'] = () => Promise.resolve(H.rows);
      return chain;
    },
  },
}));

const { GET } = await import('@/app/api/tenant/announcements/route');

const call = () => (GET as (r: NextRequest) => Promise<Response>)(
  new NextRequest('http://localhost/api/tenant/announcements'),
);

beforeEach(() => {
  H.rows = [];
  H.where = null;
  H.isSuperAdmin = false;
  vi.clearAllMocks();
});

describe('GET /api/tenant/announcements', () => {
  it('reads only live, active, time-valid rows', async () => {
    const res = await call();
    expect(res.status).toBe(200);

    const q = dialect.sqlToQuery(H.where as never);
    expect(q.sql).toContain('"announcements"."is_active" =');
    expect(q.sql).toContain('"announcements"."deleted_at" is null');
    expect(q.sql).toContain('"announcements"."starts_at"');
    expect(q.sql).toContain('"announcements"."ends_at"');
  });

  it('scopes a tenant user to all/tenants audiences', async () => {
    await call();
    const q = dialect.sqlToQuery(H.where as never);
    expect(q.params).toContain('all');
    expect(q.params).toContain('tenants');
    expect(q.params).not.toContain('super_admins');
  });

  it('adds the super-admin audience for a super admin', async () => {
    H.isSuperAdmin = true;
    await call();
    expect(dialect.sqlToQuery(H.where as never).params).toContain('super_admins');
  });
});
