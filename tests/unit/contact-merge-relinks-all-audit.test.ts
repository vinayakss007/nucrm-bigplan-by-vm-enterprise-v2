/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Contact merge re-points every reference to the duplicate (finder2 #2).
 *
 * The merge used to move eight tables and leave invoices, quotes, tickets,
 * contracts, emails, calls and WhatsApp on the trashed duplicate, where
 * `purge_trash()` later NULLed them (SET NULL) or deleted them (CASCADE).
 *
 * The schema walk below is the guard: a new `.references(() => contacts.id)`
 * fails this file until the merge either moves it or names why it doesn't.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PgDialect, getTableConfig, PgTable } from 'drizzle-orm/pg-core';
import { getTableName, is } from 'drizzle-orm';
import * as schema from '@/drizzle/schema';
import {
  CONTACT_FK_RELINKS,
  CONTACT_FK_RELINKS_UNIQUE,
  CONTACT_ENTITY_RELINKS,
  CONTACT_FK_NOT_RELINKED,
  relinkContactReferences,
} from '@/app/api/tenant/contacts/merge/relink';

const dialect = new PgDialect({} as never);
const TENANT = '11111111-1111-4111-8111-111111111111';
const PRIMARY = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const DUPLICATE = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

/** Every `table.column` in drizzle/schema with a foreign key to contacts.id. */
function contactForeignKeys(): string[] {
  const seen = new Set<string>();
  for (const value of Object.values(schema)) {
    if (!is(value, PgTable)) continue;
    const config = getTableConfig(value);
    for (const fk of config.foreignKeys) {
      const ref = fk.reference();
      if (getTableName(ref.foreignTable) !== 'contacts') continue;
      for (const col of ref.columns) seen.add(`${config.name}.${col.name}`);
    }
  }
  return [...seen].sort();
}

const key = (r: { table: PgTable; column: { name: string } }) => `${getTableName(r.table)}.${r.column.name}`;
const moved = [...CONTACT_FK_RELINKS, ...CONTACT_FK_RELINKS_UNIQUE].map(key);

describe('every foreign key to contacts.id has a merge rule', () => {
  it('the schema walk finds the keys it guards', () => {
    const fks = contactForeignKeys();
    // Sanity: the tables the finding named are among them.
    for (const k of ['invoices.contact_id', 'quotes.contact_id', 'support_tickets.contact_id',
      'contracts.contact_id', 'email_threads.contact_id', 'whatsapp_conversations.contact_id']) {
      expect(fks).toContain(k);
    }
    expect(fks.length).toBeGreaterThanOrEqual(45);
  });

  it('each key is moved by relink.ts or listed with a reason', () => {
    const handled = new Set([...moved, ...Object.keys(CONTACT_FK_NOT_RELINKED)]);
    const missing = contactForeignKeys().filter((k) => !handled.has(k));
    expect(missing, 'add these to app/api/tenant/contacts/merge/relink.ts').toEqual([]);
  });

  it('the lists name only real foreign keys, once each', () => {
    const fks = new Set(contactForeignKeys());
    const listed = [...moved, ...Object.keys(CONTACT_FK_NOT_RELINKED)];
    expect(listed.filter((k) => !fks.has(k))).toEqual([]);
    expect(new Set(listed).size).toBe(listed.length);
  });

  it('the polymorphic references target contact rows only', () => {
    expect(CONTACT_ENTITY_RELINKS.map(key).sort()).toEqual([
      'activities.entity_id', 'documents.entity_id', 'file_attachments.entity_id', 'notes.entity_id',
    ]);
  });
});

describe('relinkContactReferences', () => {
  function recordingTx() {
    const writes: { table: string; set: Record<string, unknown>; sql: string; params: unknown[] }[] = [];
    const tx = {
      update: (table: PgTable) => ({
        set: (set: Record<string, unknown>) => ({
          where: (predicate: unknown) => {
            const q = dialect.sqlToQuery(predicate as never);
            writes.push({ table: getTableName(table), set, sql: q.sql, params: q.params as unknown[] });
            return Promise.resolve([]);
          },
        }),
      }),
    };
    return { tx, writes };
  }

  it('moves every listed table from the duplicate to the primary, tenant-scoped', async () => {
    const { tx, writes } = recordingTx();
    await relinkContactReferences(tx as never, TENANT, DUPLICATE, PRIMARY);
    const moves = writes.filter((w) => !('deletedAt' in w.set));
    const all = [...CONTACT_FK_RELINKS, ...CONTACT_FK_RELINKS_UNIQUE, ...CONTACT_ENTITY_RELINKS];
    expect(moves).toHaveLength(all.length);
    for (const w of writes) {
      expect(w.params, `${w.table}: ${w.sql}`).toContain(TENANT);
      expect(w.params).toContain(DUPLICATE);
      expect(w.sql).toMatch(/"tenant_id" = \$/);
    }
    for (const w of moves) expect(Object.values(w.set)).toEqual([PRIMARY]);
    expect(moves.map((w) => w.table)).toEqual(expect.arrayContaining([
      'invoices', 'quotes', 'support_tickets', 'contracts', 'whatsapp_conversations', 'email_threads', 'email_log',
    ]));
  });

  it('polymorphic moves are narrowed to entity_type = contact', async () => {
    const { tx, writes } = recordingTx();
    await relinkContactReferences(tx as never, TENANT, DUPLICATE, PRIMARY);
    for (const table of ['notes', 'documents', 'file_attachments', 'activities']) {
      const w = writes.find((x) => x.table === table)!;
      expect(w.sql).toMatch(/"entity_type" = \$/);
      expect(w.params).toContain('contact');
    }
  });

  it('a row whose unique key is already live on the primary is tombstoned before the move', async () => {
    const { tx, writes } = recordingTx();
    await relinkContactReferences(tx as never, TENANT, DUPLICATE, PRIMARY);
    for (const table of ['contact_emails', 'lead_warming_schedule']) {
      const mine = writes.filter((w) => w.table === table);
      expect(mine).toHaveLength(2);
      expect(mine[0]!.set).toHaveProperty('deletedAt');
      expect(mine[0]!.sql).toMatch(/EXISTS \(SELECT 1 FROM "\w+" AS keep/);
      expect(mine[0]!.params).toContain(PRIMARY);
      expect(mine[1]!.set).toEqual({ contactId: PRIMARY });
    }
  });
});

describe('the merge route wires it in', () => {
  const src = readFileSync(join(process.cwd(), 'app/api/tenant/contacts/merge/route.ts'), 'utf8');

  it('relinks inside the merge transaction, before the duplicate is tombstoned', () => {
    const tx = src.indexOf('db.transaction(');
    const relink = src.indexOf('relinkContactReferences(tx, ctx.tenantId, duplicate_id, primary_id)');
    const tomb = src.indexOf('deletedAt: new Date()');
    expect(tx).toBeGreaterThan(-1);
    expect(relink).toBeGreaterThan(tx);
    expect(tomb).toBeGreaterThan(relink);
  });

  it('drops the duplicate score when the primary has one, so the unique index cannot fail the merge', () => {
    const del = src.indexOf('await tx.delete(contactScores)');
    const move = src.indexOf('await tx.update(contactScores)');
    expect(del).toBeGreaterThan(-1);
    expect(move).toBeGreaterThan(del);
  });
});
