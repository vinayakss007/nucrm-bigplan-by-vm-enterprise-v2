/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4623 — after lead → contact conversion the contact timeline is not empty.
 *
 * `convertLeadCore` merges notes but the history stayed on the lead:
 * unified activities kept `contact_id` null, `lead_activities` were never
 * copied and tasks stayed reachable only from the lead. This holds the move
 * helper that runs inside the conversion transaction.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const T = {
  activities: { __t: 'activities', id: 'id', tenantId: 'tenant_id', leadId: 'lead_id', contactId: 'contact_id' },
  leadActivities: { __t: 'leadActivities', id: 'id', tenantId: 'tenant_id', leadId: 'lead_id', deletedAt: 'deleted_at', activityType: 'activity_type', description: 'description', subject: 'subject', body: 'body', activityData: 'activity_data', performedBy: 'performed_by', performedAt: 'performed_at' },
  tasks: { __t: 'tasks', id: 'id', tenantId: 'tenant_id', leadId: 'lead_id', contactId: 'contact_id' },
};

vi.mock('@/drizzle/schema', () => T);

vi.mock('drizzle-orm', () => ({
  eq: (...a: unknown[]) => ['eq', ...a],
  and: (...a: unknown[]) => ['and', ...a],
  isNull: (c: unknown) => ['isNull', c],
}));

vi.mock('@/drizzle/db', () => ({ db: {} }));

interface UpdateRecord { table: string; patch: Record<string, unknown>; whereText: string }

function makeFakeTx(historyRows: Array<Record<string, unknown>>) {
  const state = {
    updates: [] as UpdateRecord[],
    inserted: [] as Array<{ table: string; rows: Array<Record<string, unknown>> }>,
    selectWhereTexts: [] as string[],
  };

  const tx = {
    update: (table: { __t: string }) => ({
      set: (patch: Record<string, unknown>) => ({
        where: async (where: unknown) => {
          state.updates.push({ table: table.__t, patch, whereText: JSON.stringify(where) });
          return { rowCount: 2 };
        },
      }),
    }),
    select: () => ({
      from: () => ({
        where: async (where: unknown) => {
          state.selectWhereTexts.push(JSON.stringify(where));
          return historyRows;
        },
      }),
    }),
    insert: (table: { __t: string }) => ({
      values: async (rows: Array<Record<string, unknown>> | Record<string, unknown>) => {
        state.inserted.push({ table: table.__t, rows: Array.isArray(rows) ? rows : [rows] });
      },
    }),
  };

  return { state, tx };
}

const TENANT = '10000000-0000-4000-8000-000000000001';
const LEAD = '50000000-0000-4000-8000-000000000001';
const CONTACT = 'c0000000-0000-4000-8000-000000000001';
const ACTOR = '20000000-0000-4000-8000-000000000001';

describe('#4623 moveLeadHistoryToContact', () => {
  beforeEach(() => vi.clearAllMocks());

  it('re-points unified activities and tasks, and copies lead activities onto the contact', async () => {
    const { moveLeadHistoryToContact } = await import('@/lib/leads/conversion-history');
    const { state, tx } = makeFakeTx([
      { id: 'la-1', activityType: 'note', description: 'Called back', subject: null, body: 'voicemail', activityData: { channel: 'phone' }, performedBy: null, performedAt: new Date('2026-01-02T00:00:00Z') },
      { id: 'la-2', activityType: 'email', description: 'Sent quote', subject: 'Quote', body: null, activityData: {}, performedBy: ACTOR, performedAt: null },
    ]);

    const result = await moveLeadHistoryToContact(tx as never, {
      tenantId: TENANT,
      leadId: LEAD,
      contactId: CONTACT,
      actorId: ACTOR,
    });

    expect(result.copied).toBe(2);

    // Both relation columns are moved under the tenant predicate.
    const repoint = state.updates.find(u => u.table === 'activities');
    expect(repoint?.patch).toEqual({ contactId: CONTACT });
    expect(repoint?.whereText).toContain(TENANT);
    expect(repoint?.whereText).toContain(LEAD);

    const taskMove = state.updates.find(u => u.table === 'tasks');
    expect(taskMove?.patch).toEqual({ contactId: CONTACT });
    expect(taskMove?.whereText).toContain(TENANT);

    // The read that feeds the copy is tenant- and lead-scoped.
    expect(state.selectWhereTexts[0]).toContain(TENANT);
    expect(state.selectWhereTexts[0]).toContain(LEAD);

    const copies = state.inserted.filter(i => i.table === 'activities').flatMap(i => i.rows);
    expect(copies).toHaveLength(3); // two history rows + the conversion entry
    expect(copies[0]).toMatchObject({
      tenantId: TENANT,
      contactId: CONTACT,
      leadId: LEAD,
      eventType: 'note',
      action: 'lead_history',
      description: 'Called back',
    });
    expect(copies[0]!.metadata).toMatchObject({ migrated_from_lead_activity_id: 'la-1', channel: 'phone', body: 'voicemail' });
    // Anonymous lead history rows still land on a real actor column.
    expect(copies[0]!.userId).toBe(ACTOR);
    expect(copies[1]!.userId).toBe(ACTOR);
    expect(copies[2]).toMatchObject({ eventType: 'converted', action: 'convert', contactId: CONTACT });
  });

  it('does nothing beyond the merge entry when the lead has no history', async () => {
    const { moveLeadHistoryToContact } = await import('@/lib/leads/conversion-history');
    const { state, tx } = makeFakeTx([]);

    const result = await moveLeadHistoryToContact(tx as never, {
      tenantId: TENANT, leadId: LEAD, contactId: CONTACT, actorId: ACTOR,
    });

    expect(result.copied).toBe(0);
    expect(state.inserted.find(i => i.table === 'activities')?.rows).toHaveLength(1);
  });
});
