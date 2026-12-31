/**
 * finder4 #3 — contact CSV import "Update existing" (lib/import/contacts.ts).
 *
 * The update used to set every column from `mapped.x || null` or a default, so
 * a two-column file blanked company, phone, notes, tags, score and status on
 * every matched contact, a role-stripped field was cleared instead of kept, and
 * any owner's contact matched. These tests drive processContactImport against
 * a fake tenant transaction and assert exactly which columns the UPDATE sets.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';

const h = vi.hoisted(() => ({
  selectQueue: [] as unknown[][],
  wheres: [] as unknown[],
  updates: [] as Array<Record<string, unknown>>,
  inserts: [] as unknown[],
  members: new Set<string>(),
}));

vi.mock('@/lib/db', () => {
  const chain = () => {
    const c: Record<string, unknown> = {
      from: () => c,
      innerJoin: () => c,
      where: (w: unknown) => { h.wheres.push(w); return c; },
      limit: () => c,
      for: () => Promise.resolve(h.selectQueue.shift() ?? []),
      then: (res?: (v: unknown) => unknown, rej?: (r: unknown) => unknown) =>
        Promise.resolve(h.selectQueue.shift() ?? []).then(res, rej),
    };
    return c;
  };
  const tx = {
    select: () => chain(),
    update: () => {
      const c: Record<string, unknown> = {
        set: (p: Record<string, unknown>) => { h.updates.push(p); return c; },
        where: () => Promise.resolve(),
      };
      return c;
    },
    insert: () => {
      const c: Record<string, unknown> = {
        values: (v: unknown) => { h.inserts.push(v); return c; },
        returning: async () => [{ id: 'co-new' }],
        then: (res?: (v: unknown) => unknown) => Promise.resolve(undefined).then(res),
      };
      return c;
    },
  };
  return { withTenantDb: async (_t: string, _u: string, cb: (tx: unknown) => unknown) => cb(tx) };
});
vi.mock('@/lib/auth/api-key-membership', () => ({
  hasActiveMembership: async (_tx: unknown, _t: string, userId: string) => h.members.has(userId),
}));

const { processContactImport, parseContactsCsv } = await import('@/lib/import/contacts');

const USER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const PLAN = [{ currentContacts: 0, maxContacts: null }];

beforeEach(() => {
  h.selectQueue = [];
  h.wheres = [];
  h.updates = [];
  h.inserts = [];
  h.members = new Set([USER]);
});

const contactUpdates = () => h.updates.filter((u) => !('currentContacts' in u));
const keysOf = (u: Record<string, unknown> | undefined) => Object.keys(u ?? {}).sort();

describe('contact import update keeps fields the file does not set (finder4 #3)', () => {
  it('a two-column file updates only first_name', async () => {
    h.selectQueue = [PLAN, [{ id: 'c-1', assignedTo: USER, createdBy: USER }]];
    const rows = parseContactsCsv('email,first_name\nann@example.com,Ann');
    const out = await processContactImport('t-1', USER, rows, { updateExisting: true });
    expect(out.updated).toBe(1);
    const [u] = contactUpdates();
    // No companyId: null, phone: null, tags: [], score: 0, leadStatus: 'new' …
    expect(keysOf(u)).toEqual(['firstName', 'updatedAt']);
    expect(u!.firstName).toBe('Ann');
  });

  it('an explicitly empty cell leaves the stored value unchanged', async () => {
    h.selectQueue = [PLAN, [{ id: 'c-1', assignedTo: USER, createdBy: USER }]];
    const rows = parseContactsCsv('email,first_name,phone,notes,tags,score\nann@example.com,Ann,,,,');
    await processContactImport('t-1', USER, rows, { updateExisting: true });
    expect(keysOf(contactUpdates()[0])).toEqual(['firstName', 'updatedAt']);
  });

  it('sets the columns the row fills, and ignores an invalid status instead of resetting it', async () => {
    h.selectQueue = [PLAN, [{ id: 'c-1', assignedTo: USER, createdBy: USER }]];
    const rows = parseContactsCsv('email,first_name,phone,tags,score,status\nann@example.com,Ann,555,a;b,40,bogus');
    await processContactImport('t-1', USER, rows, { updateExisting: true });
    const [u] = contactUpdates();
    expect(keysOf(u)).toEqual(['firstName', 'phone', 'score', 'tags', 'updatedAt']);
    expect(u).toMatchObject({ phone: '555', score: 40, tags: ['a', 'b'] });
  });

  it('a field the role may not write is kept, not cleared', async () => {
    h.selectQueue = [PLAN, [{ id: 'c-1', assignedTo: USER, createdBy: USER }]];
    const rows = parseContactsCsv('email,first_name,phone\nann@example.com,Ann,555');
    const out = await processContactImport('t-1', USER, rows, {
      updateExisting: true,
      fieldGate: async (m) => {
        const { phone: _phone, ...kept } = m;
        return { kept, dropped: ['phone'] };
      },
    });
    expect(keysOf(contactUpdates()[0])).toEqual(['firstName', 'updatedAt']);
    expect(out.errors.join(' ')).toMatch(/role restrictions dropped phone/);
  });

  it('skips, with a reason, a match the route gate refuses', async () => {
    h.selectQueue = [PLAN, [{ id: 'c-1', assignedTo: OTHER, createdBy: OTHER }]];
    const rows = parseContactsCsv('email,first_name\nann@example.com,Ann');
    const out = await processContactImport('t-1', USER, rows, {
      updateExisting: true,
      updateGate: async () => 'the matching record belongs to another user, not updated',
    });
    expect(out).toMatchObject({ updated: 0, skipped: 1, imported: 0 });
    expect(out.errors.join(' ')).toMatch(/belongs to another user/);
    expect(contactUpdates()).toHaveLength(0);
  });

  it('without a route gate (queue worker) only the importing user’s contacts are updated', async () => {
    h.selectQueue = [
      PLAN,
      [{ id: 'c-1', assignedTo: OTHER, createdBy: OTHER }],
      [{ id: 'c-2', assignedTo: null, createdBy: USER }],
    ];
    const rows = parseContactsCsv('email,first_name\nann@example.com,Ann\nbob@example.com,Bob');
    const out = await processContactImport('t-1', USER, rows, { updateExisting: true });
    expect(out).toMatchObject({ updated: 1, skipped: 1 });
    expect(contactUpdates()).toHaveLength(1);
    expect(contactUpdates()[0]!.firstName).toBe('Bob');
  });

  it('matches the existing contact by email case-insensitively', async () => {
    h.selectQueue = [PLAN, [{ id: 'c-1', assignedTo: USER, createdBy: USER }]];
    const rows = parseContactsCsv('email,first_name\nAnn@Example.com,Ann');
    await processContactImport('t-1', USER, rows, { updateExisting: true });
    const lookup = new PgDialect().sqlToQuery(h.wheres[1] as SQL);
    expect(lookup.sql).toMatch(/lower\("?contacts"?\."?email"?\)\s*=\s*\$\d/);
    expect(lookup.params).toContain('ann@example.com');
  });

  it('refuses an assigned_to that is not an active member', async () => {
    h.selectQueue = [PLAN];
    const rows = parseContactsCsv(`first_name,assigned_to\nAnn,${OTHER}\nBob,${USER}\nCy,not-a-uuid`);
    const out = await processContactImport('t-1', USER, rows, {});
    expect(out).toMatchObject({ imported: 1, skipped: 2 });
    expect(out.errors.join(' ')).toMatch(/is not an active member/);
    const inserted = h.inserts.flat() as Array<Record<string, unknown>>;
    const contactRows = inserted.filter((r) => 'firstName' in r);
    expect(contactRows.map((r) => [r.firstName, r.assignedTo])).toEqual([['Bob', USER]]);
  });
});
