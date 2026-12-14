/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * A reply is the client's turn; the drip must wait for the human.
 *
 * The update is rendered through `PgDialect` and asserted on the bound VALUES
 * rather than the shape of the predicate: a status-blind or tenant-blind
 * UPDATE would pause another workspace's drip or one that already finished.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { PgDialect } from 'drizzle-orm/pg-core';
import { pauseSequencesForReply } from '@/lib/replies/stop-on-reply';

const TENANT = '11111111-1111-4111-8111-111111111111';
const CONTACT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const dialect = new PgDialect();

type Captured = { table: string; payload: Record<string, unknown>; where: unknown };
let updates: Captured[] = [];
let returningSets: Array<Array<{ id: string }>> = [];

function txMock() {
  return {
    update: (table: unknown) => {
      const name = String((table as Record<symbol, unknown>)?.[Symbol.for('drizzle:Name')] ?? table);
      const rec: Captured = { table: name, payload: {}, where: undefined };
      updates.push(rec);
      const chain = {
        set: (payload: Record<string, unknown>) => { Object.assign(rec.payload, payload); return chain; },
        where: (where: unknown) => { rec.where = where; return chain; },
        returning: async () => returningSets.shift() ?? [],
      };
      return chain;
    },
  };
}

beforeEach(() => {
  updates = [];
  returningSets = [];
});

describe('pauseSequencesForReply', () => {
  it('pauses the contact active drips in this tenant and reports how many', async () => {
    returningSets = [[{ id: randomUUID() }, { id: randomUUID() }]];
    const count = await pauseSequencesForReply(txMock() as never, TENANT, CONTACT);

    expect(count).toBe(2);
    expect(updates).toHaveLength(1);
    const update = updates[0]!;
    expect(update.table).toBe('sequence_enrollments');
    expect(update.payload.status).toBe('paused');
    expect(update.payload.updatedAt).toBeInstanceOf(Date);

    const query = dialect.sqlToQuery(update.where as never);
    expect(query.sql).toMatch(/"tenant_id"\s*=\s*\$/i);
    expect(query.sql).toMatch(/"contact_id"\s*=\s*\$/i);
    expect(query.sql).toMatch(/"status"\s*=\s*\$/i);
    expect(query.params).toEqual(expect.arrayContaining([TENANT, CONTACT, 'active']));
  });

  it('answers zero when the client has no active drip', async () => {
    returningSets = [[]];
    await expect(pauseSequencesForReply(txMock() as never, TENANT, CONTACT)).resolves.toBe(0);
  });
});
