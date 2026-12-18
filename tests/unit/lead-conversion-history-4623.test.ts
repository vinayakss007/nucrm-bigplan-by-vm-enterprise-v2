/**
 * #4623 — conversion history follows the customer.
 *
 * `lead_activities.lead_id` is NOT NULL/FK-bound to `leads`, so conversion
 * cannot re-point the rows. It mirrors them onto the contact timeline
 * (`activities`, which carries both lead_id and contact_id) exactly once,
 * marker-guarded so a retry does not duplicate the timeline.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { copyLeadHistoryToContact, LEAD_HISTORY_EVENT } from '@/lib/leads/convert-history';

const TENANT = '10000000-0000-4000-8000-000000000001';
const LEAD = '40000000-0000-4000-8000-000000000001';
const CONTACT = 'c0000000-0000-4000-8000-000000000001';
const ACTOR = '20000000-0000-4000-8000-000000000001';

function makeHarness() {
  let marker: { id: string } | null = null;
  const inserts: Array<Record<string, unknown>> = [];
  const history = [
    {
      id: 'la-1', activityType: 'created', description: 'Lead captured via Form',
      subject: null, body: null, activityData: { form_id: 'f-1' },
      performedBy: ACTOR, performedAt: new Date('2026-01-01T10:00:00Z'), createdAt: new Date('2026-01-01T10:00:00Z'),
    },
    {
      id: 'la-2', activityType: 'note', description: null,
      subject: 'Called back', body: null, activityData: null,
      performedBy: null, performedAt: null, createdAt: new Date('2026-01-02T10:00:00Z'),
    },
  ];

  const tx = {
    query: {
      activities: {
        findFirst: async () => marker,
      },
      leadActivities: {
        findMany: async () => history,
      },
    },
    insert: () => ({
      values: (rows: Array<Record<string, unknown>>) => {
        inserts.push(...rows);
        marker = { id: 'marker-1' };
        return { then: (res?: (v: unknown) => unknown) => Promise.resolve(undefined).then(res) };
      },
    }),
  };

  return { tx, inserts, history };
}

describe('#4623 copyLeadHistoryToContact', () => {
  let h: ReturnType<typeof makeHarness>;

  beforeEach(() => {
    h = makeHarness();
  });

  it('mirrors every lead activity onto the contact timeline', async () => {
    const copied = await copyLeadHistoryToContact(h.tx as never, {
      tenantId: TENANT, leadId: LEAD, contactId: CONTACT, actorId: ACTOR,
    });

    expect(copied).toBe(2);
    expect(h.inserts).toHaveLength(2);
    for (const row of h.inserts) {
      expect(row.tenantId).toBe(TENANT);
      expect(row.leadId).toBe(LEAD);
      expect(row.contactId).toBe(CONTACT);
      expect(row.entityType).toBe('lead');
      expect(row.entityId).toBe(LEAD);
      expect(row.eventType).toBe(LEAD_HISTORY_EVENT);
      expect(row.metadata).toMatchObject({ source: 'lead_conversion' });
    }
    // The conversation is not stamped with the conversion time.
    expect(h.inserts[0]!.createdAt).toEqual(new Date('2026-01-01T10:00:00Z'));
    // A missing performer falls back to the converting actor.
    expect(h.inserts[1]!.userId).toBe(ACTOR);
    expect(h.inserts[1]!.description).toBe('Called back');
  });

  it('is idempotent: a second conversion attempt copies nothing', async () => {
    await copyLeadHistoryToContact(h.tx as never, {
      tenantId: TENANT, leadId: LEAD, contactId: CONTACT, actorId: ACTOR,
    });
    const second = await copyLeadHistoryToContact(h.tx as never, {
      tenantId: TENANT, leadId: LEAD, contactId: CONTACT, actorId: ACTOR,
    });

    expect(second).toBe(0);
    expect(h.inserts).toHaveLength(2);
  });
});
