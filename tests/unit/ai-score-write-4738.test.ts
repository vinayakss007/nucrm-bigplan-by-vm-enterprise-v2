/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4738 — the one contact-score writer used by both the direct AI path and the
 * approval replay: tenant-scoped, row-locked, and compare-and-swap on the base
 * version so an approval staged against an old record never overwrites a newer
 * edit.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';

const TENANT = '11111111-1111-4111-8111-111111111111';
const OTHER_TENANT = '99999999-9999-4999-8999-999999999999';
const CONTACT = '22222222-2222-4222-8222-222222222222';
const BASE = '2026-01-01T00:00:00.000Z';

const dialect = new PgDialect({} as never);
const render = (predicate: unknown) => {
  const q = dialect.sqlToQuery(predicate as never);
  return { sql: q.sql, params: q.params as unknown[] };
};

const state = {
  contactRows: [] as { id: string; updatedAt: Date | null }[],
  lockWheres: [] as ReturnType<typeof render>[],
  updateWheres: [] as ReturnType<typeof render>[],
  scoreUpserts: 0,
  contactUpdates: 0,
};

vi.mock('@/drizzle/db', () => {
  const db: Record<string, unknown> = {
    select: () => {
      const b: Record<string, unknown> = {};
      b.from = () => b;
      b.where = (p: unknown) => { state.lockWheres.push(render(p)); return b; };
      b.for = () => b;
      b.limit = () => Promise.resolve(state.contactRows);
      return b;
    },
    insert: () => ({
      values: () => ({
        onConflictDoUpdate: () => { state.scoreUpserts++; return Promise.resolve(); },
      }),
    }),
    update: () => {
      const b: Record<string, unknown> = {};
      b.set = () => b;
      b.where = (p: unknown) => {
        state.updateWheres.push(render(p));
        state.contactUpdates++;
        return Promise.resolve();
      };
      return b;
    },
    transaction: (fn: (tx: unknown) => unknown) => fn(db),
  };
  return { db };
});

import { writeContactScore } from '@/lib/ai/score-write';

beforeEach(() => {
  state.contactRows = [{ id: CONTACT, updatedAt: new Date(BASE) }];
  state.lockWheres = [];
  state.updateWheres = [];
  state.scoreUpserts = 0;
  state.contactUpdates = 0;
});

describe('#4738 writeContactScore', () => {
  it('upserts the score and syncs the contact when the base version matches', async () => {
    expect(await writeContactScore({
      tenantId: TENANT, contactId: CONTACT, score: 82, factors: { fit: 4 }, baseUpdatedAt: BASE,
    })).toEqual({ applied: true });
    expect(state.scoreUpserts).toBe(1);
    expect(state.contactUpdates).toBe(1);
  });

  it('reports stale and writes nothing when the record moved on', async () => {
    state.contactRows = [{ id: CONTACT, updatedAt: new Date('2026-06-01T00:00:00Z') }];
    expect(await writeContactScore({
      tenantId: TENANT, contactId: CONTACT, score: 82, factors: {}, baseUpdatedAt: BASE,
    })).toEqual({ applied: false, reason: 'stale' });
    expect(state.scoreUpserts).toBe(0);
    expect(state.contactUpdates).toBe(0);
  });

  it('reports a missing contact instead of creating a detached score', async () => {
    state.contactRows = [];
    expect(await writeContactScore({
      tenantId: TENANT, contactId: CONTACT, score: 1, factors: {},
    })).toEqual({ applied: false, reason: 'contact_not_found' });
    expect(state.scoreUpserts).toBe(0);
  });

  it('scopes the lock and the sync to the caller tenant', async () => {
    await writeContactScore({ tenantId: TENANT, contactId: CONTACT, score: 50, factors: {} });
    expect(state.lockWheres[0]!.sql).toContain('tenant_id');
    expect(state.lockWheres[0]!.params).toContain(TENANT);
    expect(state.updateWheres[0]!.sql).toContain('tenant_id');
    expect(state.updateWheres[0]!.params).toContain(TENANT);
    for (const where of [...state.lockWheres, ...state.updateWheres]) {
      expect(where.params).not.toContain(OTHER_TENANT);
    }
  });
});
