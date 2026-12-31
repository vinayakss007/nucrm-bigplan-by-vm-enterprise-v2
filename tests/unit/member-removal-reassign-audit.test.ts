/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Removing a member hands everything they still own to the heir (finder2 #4).
 *
 * `PATCH /api/tenant/members {action:'remove', reassignTo}` used to move
 * contacts, deals and tasks with status 'pending' only. Leads, support tickets
 * and tasks in any other open status (in_progress, on_hold, …) stayed on the
 * removed user. The heir was also never checked: any uuid, including the
 * departing member's own, was accepted.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextResponse, type NextRequest } from 'next/server';
import { PgDialect } from 'drizzle-orm/pg-core';
import { getTableName } from 'drizzle-orm';

const dialect = new PgDialect({} as never);

const h = vi.hoisted(() => ({
  txDepth: 0,
  updates: [] as { table: string; set: Record<string, unknown>; sql: string; params: unknown[]; depth: number }[],
  limitRows: [] as unknown[][],
  audits: [] as Record<string, unknown>[],
}));

function render(p: unknown) {
  const q = dialect.sqlToQuery(p as never);
  return { sql: q.sql, params: q.params as unknown[] };
}

function mkQuery(kind: 'select' | 'update' | 'insert', table: string) {
  let set: Record<string, unknown> = {};
  let rows: unknown[] | undefined;
  const self: Record<string, unknown> = new Proxy({}, {
    get(_t, prop: string) {
      if (prop === 'then') {
        return (resolve: (v: unknown) => void) => resolve(rows ?? (kind === 'select' ? [{ n: 0, count: 1 }] : [{ id: 'm-1' }]));
      }
      if (prop === 'set') return (s: Record<string, unknown>) => { set = s; return self; };
      if (prop === 'where') {
        return (p: unknown) => {
          if (kind === 'update') h.updates.push({ table, set, ...render(p), depth: h.txDepth });
          return self;
        };
      }
      if (prop === 'limit') return async () => { rows = h.limitRows.shift() ?? []; return rows; };
      return () => self;
    },
  });
  return self;
}

vi.mock('@/drizzle/db', () => {
  const db: Record<string, unknown> = {
    select: () => mkQuery('select', 'select'),
    update: (t: object) => mkQuery('update', getTableName(t as never)),
    insert: (t: object) => mkQuery('insert', getTableName(t as never)),
    transaction: async (cb: (tx: unknown) => unknown) => {
      h.txDepth += 1;
      try { return await cb(db); } finally { h.txDepth -= 1; }
    },
  };
  return { db };
});
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: <T>(fn: T) => fn }));
vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: () => Promise.resolve({
    userId: 'user-admin', tenantId: 'tenant-1', email: 'a@b.com', isAdmin: true, isSuperAdmin: false,
  }),
  can: () => true,
  requirePerm: () => null,
  requireRole: () => null,
  requireCsrf: () => null,
}));
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: () => Promise.resolve(null) }));
vi.mock('@/lib/cache/sessions', () => ({ deleteUserSessions: () => Promise.resolve() }));
vi.mock('@/lib/audit', () => ({ logAudit: (r: Record<string, unknown>) => { h.audits.push(r); return Promise.resolve(); } }));
vi.mock('@/lib/notifications', () => ({ createNotification: () => Promise.resolve() }));
vi.mock('@/lib/errors-server', () => ({ logError: () => Promise.resolve() }));
vi.mock('@/lib/auth/api-key', () => ({ revokeUserApiKeys: async () => [] }));
vi.mock('@/lib/api-error', () => ({
  apiError: (err: unknown) => NextResponse.json({ error: `apiError: ${String(err)}` }, { status: 500 }),
}));

const TARGET = { userId: 'user-target', roleSlug: 'sales_rep', fullName: 'T', email: 't@b.com' };
const HEIR = 'user-heir';

async function remove(body: Record<string, unknown>, heirRow: unknown[] = [{ userId: HEIR }]) {
  h.limitRows = [[TARGET], heirRow];
  const { PATCH } = await import('@/app/api/tenant/members/route');
  return PATCH(new Request('http://localhost/api/tenant/members', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ memberId: 'm-1', action: 'remove', ...body }),
  }) as unknown as NextRequest);
}

const reassigns = () => h.updates.filter((u) => 'assignedTo' in u.set);

beforeEach(() => {
  h.txDepth = 0;
  h.updates = [];
  h.limitRows = [];
  h.audits = [];
});

describe('member removal reassigns everything open (finder2 #4)', () => {
  it('moves contacts, deals, leads, open tasks and open tickets to the heir in the removal transaction', async () => {
    const res = await remove({ reassignTo: HEIR });
    expect(res.status, await res.text()).toBe(200);
    expect(reassigns().map((u) => u.table).sort()).toEqual(['contacts', 'deals', 'leads', 'support_tickets', 'tasks']);
    for (const u of reassigns()) {
      expect(u.set.assignedTo).toBe(HEIR);
      expect(u.depth, u.table).toBe(1);
      expect(u.params, u.sql).toEqual(expect.arrayContaining(['user-target', 'tenant-1']));
      expect(u.sql).toMatch(/"deleted_at" is null/i);
    }
  });

  it('tasks: every open status, not just pending', () => {
    return remove({ reassignTo: HEIR }).then(() => {
      const t = reassigns().find((u) => u.table === 'tasks')!;
      expect(t.sql).toMatch(/"status" not in/i);
      expect(t.params).toEqual(expect.arrayContaining(['completed', 'cancelled']));
      expect(t.params).not.toContain('pending');
      expect(t.sql).toMatch(/"completed" IS NOT TRUE/);
    });
  });

  it('tickets: open ones only; closed and resolved keep their historical assignee', async () => {
    await remove({ reassignTo: HEIR });
    const k = reassigns().find((u) => u.table === 'support_tickets')!;
    expect(k.sql).toMatch(/"status" not in/i);
    expect(k.params).toEqual(expect.arrayContaining(['closed', 'resolved']));
  });

  it('without reassignTo the records go to the acting admin', async () => {
    h.limitRows = [[TARGET]];
    const res = await remove({}, []);
    expect(res.status).toBe(200);
    expect(reassigns()).toHaveLength(5);
    for (const u of reassigns()) expect(u.set.assignedTo).toBe('user-admin');
    expect(h.audits.find((a) => a.action === 'member_removed')?.newData).toMatchObject({ reassigned_to: 'user-admin' });
  });

  it('refuses an heir who is not an active member of the workspace, before any write', async () => {
    const res = await remove({ reassignTo: 'user-stranger' }, []);
    expect(res.status).toBe(400);
    expect(h.updates).toEqual([]);
  });

  it('refuses the departing member as their own heir', async () => {
    const res = await remove({ reassignTo: 'user-target' });
    expect(res.status).toBe(400);
    expect(h.updates).toEqual([]);
  });
});
