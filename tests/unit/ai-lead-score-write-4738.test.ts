/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4738 follow-up — the one lead-score writer used by both the direct AI path
 * and the approval replay: tenant-scoped, row-locked, and compare-and-swap on
 * the base version so an approval staged against an old record never
 * overwrites a newer edit.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';

const TENANT = '11111111-1111-4111-8111-111111111111';
const OTHER_TENANT = '99999999-9999-4999-8999-999999999999';
const LEAD = '22222222-2222-4222-8222-222222222222';
const BASE = '2026-01-01T00:00:00.000Z';

const dialect = new PgDialect({} as never);
const render = (predicate: unknown) => {
  const q = dialect.sqlToQuery(predicate as never);
  return { sql: q.sql, params: q.params as unknown[] };
};

const state = {
  leadRows: [] as { id: string; updatedAt: Date | null }[],
  lockWheres: [] as ReturnType<typeof render>[],
  updateWheres: [] as ReturnType<typeof render>[],
  leadUpdates: 0,
};

vi.mock('@/drizzle/db', () => {
  const db: Record<string, unknown> = {
    select: () => {
      const b: Record<string, unknown> = {};
      b.from = () => b;
      b.where = (p: unknown) => { state.lockWheres.push(render(p)); return b; };
      b.for = () => b;
      b.limit = () => Promise.resolve(state.leadRows);
      return b;
    },
    update: () => {
      const b: Record<string, unknown> = {};
      b.set = () => b;
      b.where = (p: unknown) => {
        state.updateWheres.push(render(p));
        state.leadUpdates++;
        return Promise.resolve();
      };
      return b;
    },
    transaction: (fn: (tx: unknown) => unknown) => fn(db),
  };
  return { db };
});

import { writeLeadScore } from '@/lib/ai/lead-score-write';

beforeEach(() => {
  state.leadRows = [{ id: LEAD, updatedAt: new Date(BASE) }];
  state.lockWheres = [];
  state.updateWheres = [];
  state.leadUpdates = 0;
});

describe('#4738 writeLeadScore', () => {
  it('updates the lead score when the base version matches', async () => {
    expect(await writeLeadScore({
      tenantId: TENANT, leadId: LEAD, score: 82, aiAnalysis: { reason: 'hot' }, baseUpdatedAt: BASE,
    })).toEqual({ applied: true });
    expect(state.leadUpdates).toBe(1);
  });

  it('reports stale and writes nothing when the record moved on', async () => {
    state.leadRows = [{ id: LEAD, updatedAt: new Date('2026-06-01T00:00:00Z') }];
    expect(await writeLeadScore({
      tenantId: TENANT, leadId: LEAD, score: 82, baseUpdatedAt: BASE,
    })).toEqual({ applied: false, reason: 'stale' });
    expect(state.leadUpdates).toBe(0);
  });

  it('reports a missing lead instead of writing a detached score', async () => {
    state.leadRows = [];
    expect(await writeLeadScore({
      tenantId: TENANT, leadId: LEAD, score: 1,
    })).toEqual({ applied: false, reason: 'lead_not_found' });
    expect(state.leadUpdates).toBe(0);
  });

  it('scopes the lock and the update to the caller tenant', async () => {
    await writeLeadScore({ tenantId: TENANT, leadId: LEAD, score: 50 });
    expect(state.lockWheres[0]!.sql).toContain('tenant_id');
    expect(state.lockWheres[0]!.params).toContain(TENANT);
    expect(state.updateWheres[0]!.sql).toContain('tenant_id');
    expect(state.updateWheres[0]!.params).toContain(TENANT);
    for (const where of [...state.lockWheres, ...state.updateWheres]) {
      expect(where.params).not.toContain(OTHER_TENANT);
    }
  });
});
