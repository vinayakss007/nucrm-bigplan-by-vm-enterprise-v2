/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * Finder report finding 7: the WhatsApp conversation and message APIs filtered
 * by tenant only, so a rep limited to their own contacts (or a role without
 * `contacts.view`) could read every customer's WhatsApp history. Both routes
 * now require `contacts.view` (like the email inbox) and, without
 * `contacts.view_all`, narrow to contacts assigned to or created by the caller.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { AuthContext } from '@/lib/auth/middleware';

const TENANT = '11111111-1111-4111-8111-111111111111';
const USER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CONV = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const dialect = new PgDialect({} as never);

let queries: { sql: string; params: unknown[] }[] = [];

function chain(rows: unknown[]) {
  const b: Record<string, unknown> = {};
  for (const m of ['from', 'leftJoin', 'innerJoin', 'orderBy', 'groupBy', 'limit', 'offset']) {
    b[m] = () => b;
  }
  b['where'] = (predicate: unknown) => {
    queries.push(dialect.sqlToQuery(predicate as never));
    return b;
  };
  b['then'] = (ok: (v: unknown) => unknown, err?: (e: unknown) => unknown) =>
    Promise.resolve(rows).then(ok, err);
  return b;
}

vi.mock('@/drizzle/db', () => ({ db: { select: vi.fn() } }));
vi.mock('@/lib/auth/middleware', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth/middleware')>('@/lib/auth/middleware');
  return { ...actual, requireAuth: vi.fn() };
});
vi.mock('@/lib/api/with-api-route', () => ({
  withApiRoute: <C>(fn: (request: NextRequest, context: C) => unknown) => fn,
}));

const { requireAuth } = await import('@/lib/auth/middleware');
const { db } = await import('@/drizzle/db');
const conversations = await import('@/app/api/tenant/whatsapp/conversations/route');
const messages = await import('@/app/api/tenant/whatsapp/messages/route');

function auth(permissions: Record<string, boolean>): AuthContext {
  return {
    userId: USER, tenantId: TENANT, roleSlug: 'sales_rep', permissions,
    isAdmin: false, isSuperAdmin: false,
  } as unknown as AuthContext;
}

const REP = auth({ 'contacts.view': true });
const MANAGER = auth({ 'contacts.view': true, 'contacts.view_all': true });
const NO_VIEW = auth({ 'deals.view': true });

const listReq = () => new NextRequest('http://x/api/tenant/whatsapp/conversations');
const msgReq = () => new NextRequest(`http://x/api/tenant/whatsapp/messages?conversation_id=${CONV}`);
const call = (handler: unknown, req: NextRequest) =>
  (handler as (r: NextRequest, c: unknown) => Promise<Response>)(req, {});

const ownerPredicate = /"contacts"\."assigned_to" = \$\d+ or "contacts"\."created_by" = \$\d+/;

beforeEach(() => {
  queries = [];
  vi.mocked(db.select).mockReset();
  vi.mocked(db.select).mockImplementation((() => chain([])) as never);
});

describe('WhatsApp record permissions (finding 7)', () => {
  it('refuses both routes without contacts.view, before any read', async () => {
    vi.mocked(requireAuth).mockResolvedValue(NO_VIEW);
    expect((await call(conversations.GET, listReq())).status).toBe(403);
    expect((await call(messages.GET, msgReq())).status).toBe(403);
    expect(db.select).not.toHaveBeenCalled();
  });

  it('narrows the conversation list to the rep’s own or assigned contacts', async () => {
    vi.mocked(requireAuth).mockResolvedValue(REP);
    const res = await call(conversations.GET, listReq());
    expect(res.status).toBe(200);
    expect(queries[0]!.sql).toMatch(ownerPredicate);
    expect(queries[0]!.params.filter((p) => p === USER)).toHaveLength(2);
  });

  it('narrows the message thread to the rep’s own or assigned contacts', async () => {
    vi.mocked(requireAuth).mockResolvedValue(REP);
    const res = await call(messages.GET, msgReq());
    expect(res.status).toBe(200);
    expect(queries[0]!.sql).toMatch(ownerPredicate);
    expect(queries[0]!.sql).toContain('"whatsapp_messages"."tenant_id"');
  });

  it('leaves view_all holders tenant-wide', async () => {
    vi.mocked(requireAuth).mockResolvedValue(MANAGER);
    await call(conversations.GET, listReq());
    await call(messages.GET, msgReq());
    expect(queries).toHaveLength(2);
    for (const q of queries) expect(q.sql).not.toMatch(/assigned_to/);
  });
});
