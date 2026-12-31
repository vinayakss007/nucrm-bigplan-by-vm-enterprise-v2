/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #5446 files anonymous public tickets unconfirmed until the submitter
 * confirms the emailed link. Agents could not tell them apart, and the ones
 * never confirmed stayed forever. Now the tickets list flags and filters them
 * (GET /api/tenant/tickets?confirmation=) and the weekly cleanup cron
 * soft-deletes those older than TICKET_CONFIRMATION_TTL_DAYS (default 7).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getTableName, type SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { NextRequest, NextResponse } from 'next/server';

const H = vi.hoisted(() => ({
  selects: [] as Array<{ fields: Record<string, unknown>; where?: unknown }>,
  updates: [] as Array<{ table: string; values: Record<string, unknown>; where?: unknown }>,
  includeDeleted: 0,
  expiredRows: [{ id: 'tk-1' }, { id: 'tk-2' }] as Array<{ id: string }>,
  logs: [] as Array<{ msg: string; meta: unknown }>,
}));

function fakeDb() {
  const select = (fields: Record<string, unknown>) => {
    const entry: { fields: Record<string, unknown>; where?: unknown } = { fields };
    H.selects.push(entry);
    const b: Record<string, unknown> = {};
    for (const k of ['from', 'leftJoin', 'orderBy', 'limit', 'offset']) b[k] = () => b;
    b['where'] = (w: unknown) => { entry.where = w; return b; };
    b['then'] = (res: (v: unknown) => unknown) => Promise.resolve('count' in fields ? [{ count: 1 }] : [{ id: 't', unconfirmed: true }]).then(res);
    return b;
  };
  const update = (t: object) => ({
    set: (values: Record<string, unknown>) => ({
      where: (where: unknown) => {
        H.updates.push({ table: getTableName(t as never), values, where });
        return { returning: async () => H.expiredRows };
      },
    }),
  });
  const del = () => ({ where: async () => ({ rowCount: 0 }) });
  const db: Record<string, unknown> = {
    select, update, delete: del,
    execute: async () => ({ rows: [{ n: 0 }], rowCount: 0 }),
  };
  db['transaction'] = async (fn: (tx: unknown) => unknown) => fn(db);
  return db;
}

vi.mock('@/drizzle/db', () => ({ db: fakeDb() }));
vi.mock('@/lib/db/rls', () => ({
  setIncludeDeleted: async () => { H.includeDeleted += 1; },
  withSecurityContext: async () => 0,
}));
vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: async () => ({ userId: 'u1', tenantId: 't1', isSuperAdmin: true }),
  requirePerm: () => null,
  requireModule: async () => null,
}));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: (h: unknown) => h }));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: async () => null }));
vi.mock('@/lib/errors-server', () => ({ logError: async () => undefined }));
vi.mock('@/lib/auth/cron', () => ({ verifyCronSecret: async () => true }));
vi.mock('@/lib/cron/cron-lock', () => ({
  refuseIfCronLockHeld: async () => null,
  instrumentCronRun: (_job: string, h: unknown) => h,
}));
vi.mock('@/lib/cron/tenant-scope', () => ({
  sweepTenants: async (_job: string, fn: (tenantId: string) => Promise<void>) => { await fn('t1'); return { visited: 1, skipped: [], failed: [] }; },
}));
vi.mock('@/lib/auth/impersonation-reconcile', () => ({ reconcileStaleImpersonations: async () => ({ reconciled: 0, failed: 0 }) }));
vi.mock('@/lib/logger', () => ({
  logger: { info: (msg: string, meta: unknown) => { H.logs.push({ msg, meta }); }, warn: () => undefined, error: () => undefined },
}));

import {
  confirmationFilterSql, DEFAULT_TICKET_CONFIRMATION_TTL_DAYS, parseConfirmationFilter, ticketConfirmationTtlDays, unconfirmedTicketSql,
} from '@/lib/tickets/unconfirmed';
import { supportTickets } from '@/drizzle/schema';

const render = (s: unknown) => new PgDialect().sqlToQuery(s as SQL);

beforeEach(() => {
  H.selects = [];
  H.updates = [];
  H.includeDeleted = 0;
  H.expiredRows = [{ id: 'tk-1' }, { id: 'tk-2' }];
  H.logs = [];
  delete process.env['TICKET_CONFIRMATION_TTL_DAYS'];
});

describe('helpers', () => {
  it('TICKET_CONFIRMATION_TTL_DAYS: a whole number of days in 1..365, else 7', () => {
    expect(ticketConfirmationTtlDays(undefined)).toBe(DEFAULT_TICKET_CONFIRMATION_TTL_DAYS);
    expect(DEFAULT_TICKET_CONFIRMATION_TTL_DAYS).toBe(7);
    expect(ticketConfirmationTtlDays('14')).toBe(14);
    expect(ticketConfirmationTtlDays(' 3 ')).toBe(3);
    for (const bad of ['0', '-1', '2.5', 'abc', '', '366']) expect(ticketConfirmationTtlDays(bad)).toBe(7);
  });

  it('the predicate reads metadata.public_submission.verified = false, and is false without one', () => {
    const q = render(unconfirmedTicketSql(supportTickets.metadata));
    expect(q.sql).toMatch(/coalesce\(\("support_tickets"\."metadata" -> \$1::text ->> 'verified'\) = 'false', false\)/);
    expect(q.params).toEqual(['public_submission']);
    expect(render(confirmationFilterSql(supportTickets.metadata, 'confirmed')).sql).toMatch(/^NOT coalesce/);
  });

  it('parses only the two filter values', () => {
    expect(parseConfirmationFilter('unconfirmed')).toBe('unconfirmed');
    expect(parseConfirmationFilter('confirmed')).toBe('confirmed');
    expect(parseConfirmationFilter('yes')).toBeNull();
    expect(parseConfirmationFilter(null)).toBeNull();
  });
});

describe('GET /api/tenant/tickets', () => {
  const list = async (qs: string) => {
    const { GET } = await import('@/app/api/tenant/tickets/route');
    const res = await (GET as (r: NextRequest) => Promise<NextResponse>)(new NextRequest(`https://app.test/api/tenant/tickets${qs}`));
    return res.json() as Promise<{ data: Array<Record<string, unknown>> }>;
  };
  const rowsQuery = () => H.selects.find((s) => 'subject' in s.fields)!;

  it('returns the unconfirmed flag (and not the submission metadata)', async () => {
    const body = await list('');
    expect(body.data[0]).toMatchObject({ unconfirmed: true });
    const fields = rowsQuery().fields;
    expect(fields).toHaveProperty('unconfirmed');
    expect(fields).not.toHaveProperty('metadata');
    expect(render(rowsQuery().where).params).not.toContain('public_submission');
  });

  it('?confirmation=unconfirmed narrows both the rows and the total', async () => {
    await list('?confirmation=unconfirmed');
    for (const s of H.selects) {
      const q = render(s.where);
      expect(q.params).toContain('public_submission');
      expect(q.sql).not.toMatch(/NOT coalesce/);
    }
  });

  it('?confirmation=confirmed excludes them', async () => {
    await list('?confirmation=confirmed');
    expect(render(rowsQuery().where).sql).toMatch(/NOT coalesce/);
  });
});

describe('POST /api/cron/cleanup', () => {
  const run = async () => {
    const { POST } = await import('@/app/api/cron/cleanup/route');
    const res = await (POST as (r: NextRequest) => Promise<NextResponse>)(new NextRequest('https://app.test/api/cron/cleanup', { method: 'POST', headers: { 'x-cron-secret': 's' } }));
    return res.json() as Promise<{ cleaned: Record<string, number> }>;
  };
  const ticketUpdate = () => H.updates.find((u) => u.table === 'support_tickets');

  it('soft-deletes still-unconfirmed tickets older than 7 days in the swept tenant, with a log line', async () => {
    const before = Date.now();
    const body = await run();
    const u = ticketUpdate();
    expect(u).toBeDefined();
    expect(u!.values['deletedAt']).toBeInstanceOf(Date);
    expect(H.includeDeleted).toBe(1);
    const q = render(u!.where);
    expect(q.sql).toContain('"support_tickets"."tenant_id" = $');
    expect(q.sql).toContain('"support_tickets"."deleted_at" is null');
    expect(q.sql).toContain("->> 'verified') = 'false'");
    expect(q.sql).toContain('"support_tickets"."created_at" < $');
    expect(q.params).toContain('t1');
    const cutoff = q.params.find((p) => p instanceof Date || (typeof p === 'string' && /^\d{4}-\d\d-\d\dT/.test(p)));
    const cutoffMs = new Date(cutoff as string | Date).getTime();
    expect(Math.round((before - cutoffMs) / 86_400_000)).toBe(7);
    expect(body.cleaned['unconfirmed_tickets_deleted']).toBe(2);
    expect(H.logs).toEqual([{ msg: '[cron/cleanup] soft-deleted unconfirmed public tickets', meta: { tenantId: 't1', count: 2, ttlDays: 7 } }]);
  });

  it('honours TICKET_CONFIRMATION_TTL_DAYS and logs nothing when nothing expired', async () => {
    process.env['TICKET_CONFIRMATION_TTL_DAYS'] = '30';
    H.expiredRows = [];
    const before = Date.now();
    const body = await run();
    const q = render(ticketUpdate()!.where);
    const cutoff = q.params.find((p) => p instanceof Date || (typeof p === 'string' && /^\d{4}-\d\d-\d\dT/.test(p)));
    expect(Math.round((before - new Date(cutoff as string | Date).getTime()) / 86_400_000)).toBe(30);
    expect(body.cleaned['unconfirmed_tickets_deleted']).toBe(0);
    expect(H.logs).toEqual([]);
  });
});

describe('tickets list page', () => {
  const page = readFileSync(join(import.meta.dirname!, '../../app/tenant/tickets/page.tsx'), 'utf8');
  it('shows the badge and offers the filter', () => {
    expect(page).toContain('{ticket.unconfirmed && <UnconfirmedTicketBadge />}');
    expect(page).toContain("['all', 'open', 'in_progress', 'resolved', 'unconfirmed']");
    expect(page).toContain("ticketsParams.set('confirmation', 'unconfirmed')");
  });
});
