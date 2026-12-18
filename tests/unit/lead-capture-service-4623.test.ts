/**
 * #4623 — one capture adapter for every lead door.
 *
 * These tests run the real `captureLead` against a fake tenant transaction:
 *  - the same email captured twice in one tenant returns the SAME lead and
 *    inserts only once;
 *  - the same email in another tenant is a different person/record (the dedupe
 *    read is tenant-scoped, checked by rendering the SQL it actually issues);
 *  - assignment rules run and move the lead to the resolved owner;
 *  - the lead history rows are written exactly once;
 *  - the source of the first capture is kept on repeat captures;
 *  - every entry path calls this adapter (source-level wiring check).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PgDialect } from 'drizzle-orm/pg-core';
import { assignmentRules, contacts, leads } from '@/drizzle/schema';
import { captureLead } from '@/lib/leads/capture';

const TENANT_A = '10000000-0000-4000-8000-000000000001';
const TENANT_B = '10000000-0000-4000-8000-000000000002';
const CONTACT_A = 'c0000000-0000-4000-8000-000000000001';

interface StoredLead {
  id: string;
  tenantId: string;
  email: string;
  contactId: string | null;
  tags: string[];
  leadStatus: string;
  assignedTo: string | null;
  source: string;
}

function makeHarness() {
  const stored = new Map<string, StoredLead>();
  const leadInserts: Array<Record<string, unknown>> = [];
  const activityInserts: Array<Record<string, unknown>> = [];
  const leadActivityInserts: Array<Record<string, unknown>> = [];
  const updates: Array<{ table: unknown; set: Record<string, unknown> }> = [];
  let seq = 0;
  let assignmentRulesRows: Array<Record<string, unknown>> = [];

  const tx = {
    execute: async () => undefined,
    query: {
      leads: {
        findFirst: async (cfg: { where?: unknown }) => {
          if (cfg?.where === undefined) return null;
          const { params } = new PgDialect().sqlToQuery(cfg.where as never);
          const tenant = params.find((p) => p === TENANT_A || p === TENANT_B);
          const email = params.find((p) => typeof p === 'string' && p.includes('@'));
          return stored.get(`${tenant}|${email}`) ?? null;
        },
      },
      contacts: {
        findFirst: async () => ({
          id: CONTACT_A, score: 0, phone: null, jobTitle: null, companyId: null, linkedinUrl: null,
        }),
      },
      companies: { findFirst: async () => null },
    },
    select: () => {
      let table: unknown;
      const chain: Record<string, unknown> = {
        from: (t: unknown) => { table = t; return chain; },
        where: () => chain,
        orderBy: () => chain,
        limit: () => chain,
        for: () => chain,
        then: (res?: (v: unknown) => unknown, rej?: (r: unknown) => unknown) => {
          const rows = table === leads
            ? [{ maxNum: 0 }]
            : table === assignmentRules
              ? assignmentRulesRows
              : [];
          return Promise.resolve(rows).then(res, rej);
        },
      };
      return chain;
    },
    insert: (table: unknown) => ({
      values: (values: Record<string, unknown>) => {
        const sqlName = (table as Record<symbol, unknown> | undefined)?.[Symbol.for('drizzle:Name')];
        if (table === leads) {
          const id = `lead-${++seq}`;
          leadInserts.push(values);
          stored.set(`${values.tenantId}|${values.email}`, {
            id,
            tenantId: values.tenantId as string,
            email: values.email as string,
            contactId: (values.contactId as string) ?? null,
            tags: (values.tags as string[]) ?? [],
            leadStatus: (values.leadStatus as string) ?? 'new',
            assignedTo: (values.assignedTo as string) ?? null,
            source: (values.source as string) ?? '',
          });
          return {
            returning: async () => [{ id, assignedTo: (values.assignedTo as string) ?? null }],
            then: (res?: (v: unknown) => unknown) => Promise.resolve(undefined).then(res),
          };
        }
        if (table === contacts) {
          return {
            returning: async () => [{ id: CONTACT_A }],
            then: (res?: (v: unknown) => unknown) => Promise.resolve(undefined).then(res),
          };
        }
        if (sqlName === 'lead_activities') leadActivityInserts.push(values);
        if (sqlName === 'activities') activityInserts.push(values);
        return { then: (res?: (v: unknown) => unknown) => Promise.resolve(undefined).then(res) };
      },
    }),
    update: (table: unknown) => ({
      set: (set: Record<string, unknown>) => ({
        where: async () => {
          updates.push({ table, set });
        },
      }),
    }),
  };

  return {
    tx, stored, leadInserts, activityInserts, leadActivityInserts, updates,
    setAssignmentRules: (rows: Array<Record<string, unknown>>) => { assignmentRulesRows = rows; },
  };
}

describe('#4623 captureLead', () => {
  let h: ReturnType<typeof makeHarness>;

  beforeEach(() => {
    h = makeHarness();
  });

  const input = (tenantId: string, extra: Record<string, unknown> = {}) => ({
    tenantId,
    source: 'Form: Contact us',
    email: 'Ada@Example.com ',
    firstName: 'Ada',
    lastName: 'Lovelace',
    formId: '30000000-0000-4000-8000-000000000001',
    ...extra,
  });

  it('dedupes the same email in one tenant: one lead, one history, same id', async () => {
    const first = await captureLead(h.tx as never, input(TENANT_A));
    const second = await captureLead(h.tx as never, input(TENANT_A, { source: 'live_chat' }));

    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.leadId).toBe(first.leadId);
    expect(h.leadInserts).toHaveLength(1);
    expect(h.leadActivityInserts).toHaveLength(1);
    expect(h.activityInserts).toHaveLength(1);
    // First-touch attribution is not rewritten by a later door.
    expect(h.stored.get(`${TENANT_A}|ada@example.com`)!.source).toBe('Form: Contact us');
  });

  it('keeps tenants isolated: the same email in tenant B is a separate lead', async () => {
    const a = await captureLead(h.tx as never, input(TENANT_A));
    const b = await captureLead(h.tx as never, input(TENANT_B));

    expect(b.leadId).not.toBe(a.leadId);
    expect(h.leadInserts).toHaveLength(2);
    expect(h.leadInserts.map((row) => row.tenantId).sort()).toEqual([TENANT_A, TENANT_B].sort());
  });

  it('runs the assignment rules and points the lead at the resolved owner', async () => {
    h.setAssignmentRules([{
      id: 'a0000000-0000-4000-8000-000000000001',
      tenantId: TENANT_A,
      entityType: 'lead',
      isActive: true,
      priority: 1,
      type: 'round_robin',
      config: { members: [{ userId: '20000000-0000-4000-8000-000000000007' }] },
    }]);

    const result = await captureLead(h.tx as never, input(TENANT_A));

    expect(result.assignedTo).toBe('20000000-0000-4000-8000-000000000007');
    const leadUpdate = h.updates.find((u) => u.table === leads);
    expect(leadUpdate?.set.assignedTo).toBe('20000000-0000-4000-8000-000000000007');
  });

  it('never writes an unauthenticated actor into a users FK', async () => {
    await captureLead(h.tx as never, input(TENANT_A));
    const inserted = h.leadInserts[0]!;
    // Drizzle skips undefined columns; the nil sentinel must never be written
    // into created_by (FK -> users).
    expect(inserted.createdBy).toBeUndefined();
  });

  it('attributes the source the caller named', async () => {
    await captureLead(h.tx as never, input(TENANT_A, { source: 'live_chat' }));
    expect(h.leadInserts[0]!.source).toBe('live_chat');
  });
});

describe('#4623 every entry path calls the shared adapter', () => {
  const root = process.cwd();
  const read = (rel: string) => readFileSync(join(root, rel), 'utf8');

  it.each([
    ['app/api/forms/submit/route.ts', /captureLead\(/],
    ['app/api/leads/public/route.ts', /captureLead\(/],
    ['app/api/webhooks/inbound/route.ts', /captureInboundLead\(/],
    ['lib/webhooks/inbound-capture.ts', /captureLead\(/],
    ['lib/chat.ts', /captureLead\(/],
  ])('%s captures through lib/leads/capture', (rel, pattern) => {
    expect(read(rel)).toMatch(pattern);
  });

  it('chat stores the LEAD id in converted_lead_id and the contact timeline joins it', () => {
    expect(read('lib/chat.ts')).toMatch(/convertedLeadId:\s*captured\.leadId/);
    const route = read('app/api/tenant/contacts/[id]/conversation/route.ts');
    expect(route).toMatch(/eq\(leads\.contactId, id\)/);
    // Legacy rows that stored a contact id keep working.
    expect(route).toMatch(/eq\(chatSessions\.convertedLeadId, id\)/);
  });
});
