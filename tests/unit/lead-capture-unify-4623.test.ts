/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4623 — one capture path for every inbound lead.
 *
 * The two entry points below stand for the form handler and the chat
 * conversion: they hand the same person to `captureLead` with different
 * channel labels and slightly different spelling. The adapter must produce ONE
 * normalised lead, ONE contact and ONE creation-history entry, and it must
 * keep tenants apart even when the e-mail is identical.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const T = {
  leads: { __t: 'leads', id: 'id', tenantId: 'tenant_id', email: 'email', deletedAt: 'deleted_at', contactId: 'contact_id', tags: 'tags', formSubmissionsCount: 'form_submissions_count', assignedTo: 'assigned_to' },
  contacts: { __t: 'contacts', id: 'id', tenantId: 'tenant_id', email: 'email', deletedAt: 'deleted_at', score: 'score', phone: 'phone', jobTitle: 'job_title', companyId: 'company_id', linkedinUrl: 'linkedin_url' },
  companies: { __t: 'companies', id: 'id', tenantId: 'tenant_id', name: 'name', deletedAt: 'deleted_at' },
  leadActivities: { __t: 'leadActivities', id: 'id' },
  activities: { __t: 'activities', id: 'id' },
  tenants: { __t: 'tenants', id: 'id', currentContacts: 'current_contacts' },
  assignmentRules: { __t: 'assignmentRules', id: 'id', tenantId: 'tenant_id', entityType: 'entity_type', isActive: 'is_active', priority: 'priority', config: 'config' },
  assignmentLogs: { __t: 'assignmentLogs', id: 'id' },
  teamMembers: { __t: 'teamMembers', id: 'id', tenantId: 'tenant_id', teamId: 'team_id', userId: 'user_id', deletedAt: 'deleted_at' },
};

vi.mock('@/drizzle/schema', () => T);

vi.mock('drizzle-orm', () => ({
  eq: (...a: unknown[]) => ['eq', ...a],
  and: (...a: unknown[]) => ['and', ...a],
  isNull: (c: unknown) => ['isNull', c],
  desc: (c: unknown) => ['desc', c],
  sql: Object.assign((...a: unknown[]) => ['sql', ...a], { raw: () => ({}) }),
}));

interface InsertRecord { table: string; row: Record<string, unknown> }
interface UpdateRecord { table: string; patch: Record<string, unknown>; whereText: string }

function makeFakeTx() {
  const state = {
    contacts: [] as Array<Record<string, unknown>>,
    leads: [] as Array<Record<string, unknown>>,
    inserts: [] as InsertRecord[],
    updates: [] as UpdateRecord[],
    whereTexts: [] as string[],
    seq: 0,
  };

  const text = (v: unknown) => JSON.stringify(v);

  const update = (table: { __t: string }) => ({
    set: (patch: Record<string, unknown>) => ({
      where: async (where: unknown) => {
        state.updates.push({ table: table.__t, patch, whereText: text(where) });
        return { rowCount: 1 };
      },
    }),
  });

  const insert = (table: { __t: string }) => ({
    values: (row: Record<string, unknown>) => {
      state.inserts.push({ table: table.__t, row });
      const id = `${table.__t}-${++state.seq}`;
      if (table.__t === 'contacts') {
        state.contacts.push({ id, ...row });
      }
      if (table.__t === 'leads') {
        state.leads.push({ id, ...row });
      }
      const result = [{ id }];
      return Object.assign(Promise.resolve(result), {
        returning: async () => result,
      });
    },
  });

  const selectChain = () => {
    const chain: Record<string, unknown> = {};
    chain.from = () => chain;
    chain.where = (where: unknown) => { state.whereTexts.push(text(where)); return chain; };
    chain.orderBy = () => chain;
    chain.limit = () => Object.assign(Promise.resolve([]), { for: async () => [] });
    return chain;
  };

  const tx = {
    query: {
      contacts: {
        findFirst: async (args: { where: unknown }) => {
          const whereText = text(args.where);
          state.whereTexts.push(whereText);
          return state.contacts.find(c => whereText.includes(String(c.email)) && whereText.includes(String(c.tenantId)));
        },
      },
      companies: { findFirst: async () => null },
      leads: {
        findFirst: async (args: { where: unknown }) => {
          const whereText = text(args.where);
          state.whereTexts.push(whereText);
          const found = state.leads.find(l => whereText.includes(String(l.email)) && whereText.includes(String(l.tenantId)));
          return found ? { id: found.id, contactId: found.contactId ?? null, assignedTo: found.assignedTo ?? null, tags: found.tags ?? [], formSubmissionsCount: found.formSubmissionsCount ?? 0 } : undefined;
        },
      },
    },
    insert,
    update,
    select: selectChain,
    execute: async () => undefined,
  };

  return { state, tx };
}

vi.mock('@/drizzle/db', () => ({ db: {} }));

const TENANT_A = '10000000-0000-4000-8000-000000000001';
const TENANT_B = '10000000-0000-4000-8000-000000000002';

describe('#4623 captureLead — one normalised record per person', () => {
  beforeEach(() => vi.clearAllMocks());

  it('form and chat payloads for the same person produce one lead, one contact, one history entry', async () => {
    const { captureLead } = await import('@/lib/leads/capture');
    const { state, tx } = makeFakeTx();

    const fromForm = await captureLead(tx as never, {
      tenantId: TENANT_A,
      source: 'form',
      email: ' Ada@Example.COM ',
      firstName: ' Ada ',
      lastName: ' Lovelace ',
      phone: ' +1 555 0100 ',
      formId: 'form-1',
    });

    const fromChat = await captureLead(tx as never, {
      tenantId: TENANT_A,
      source: 'Live_Chat',
      email: 'ada@example.com',
      firstName: 'Ada',
      lastName: 'Lovelace',
      phone: '+1 555 0100',
    });

    // Same person → same lead and same contact, not a second pair.
    expect(fromChat.leadId).toBe(fromForm.leadId);
    expect(fromChat.contactId).toBe(fromForm.contactId);
    expect(fromForm.isNewLead).toBe(true);
    expect(fromChat.isNewLead).toBe(false);

    const leadInserts = state.inserts.filter(i => i.table === 'leads');
    expect(leadInserts).toHaveLength(1);
    // One normalisation, whichever channel arrived first.
    expect(leadInserts[0]!.row).toMatchObject({
      tenantId: TENANT_A,
      email: 'ada@example.com',
      firstName: 'Ada',
      lastName: 'Lovelace',
      phone: '+1 555 0100',
      source: 'form',
    });

    expect(state.inserts.filter(i => i.table === 'contacts')).toHaveLength(1);
    // One creation entry in each timeline even though two channels captured.
    expect(state.inserts.filter(i => i.table === 'leadActivities')).toHaveLength(1);
    expect(state.inserts.filter(i => i.table === 'activities')).toHaveLength(1);
  });

  it('keeps tenants apart when the e-mail is identical', async () => {
    const { captureLead } = await import('@/lib/leads/capture');
    const { state, tx } = makeFakeTx();

    const a = await captureLead(tx as never, { tenantId: TENANT_A, source: 'form', email: 'sam@example.com', firstName: 'Sam' });
    const b = await captureLead(tx as never, { tenantId: TENANT_B, source: 'chat', email: 'sam@example.com', firstName: 'Sam' });

    expect(b.leadId).not.toBe(a.leadId);
    expect(b.contactId).not.toBe(a.contactId);
    expect(state.inserts.filter(i => i.table === 'leads')).toHaveLength(2);
    expect(state.inserts.filter(i => i.table === 'contacts')).toHaveLength(2);
    // Every lead lookup names its tenant.
    const lookups = state.whereTexts.filter(w => w.includes('deleted_at'));
    expect(lookups.some(w => w.includes(TENANT_A))).toBe(true);
    expect(lookups.some(w => w.includes(TENANT_B))).toBe(true);
  });

  it('reuses a contact the caller already resolved instead of creating another', async () => {
    const { captureLead } = await import('@/lib/leads/capture');
    const { state, tx } = makeFakeTx();

    await captureLead(tx as never, {
      tenantId: TENANT_A,
      source: 'form',
      email: 'pre@example.com',
      firstName: 'Pre',
      contactId: 'contact-existing',
    });

    expect(state.inserts.filter(i => i.table === 'contacts')).toHaveLength(0);
    expect(state.inserts.filter(i => i.table === 'leads')[0]!.row.contactId).toBe('contact-existing');
  });

  it('normalises channel aliases to one vocabulary', async () => {
    const { normalizeCaptureSource } = await import('@/lib/leads/capture');
    expect(normalizeCaptureSource('Live_Chat')).toBe('chat');
    expect(normalizeCaptureSource('public_form')).toBe('form');
    expect(normalizeCaptureSource('inbound_webhook')).toBe('webhook');
    expect(normalizeCaptureSource('  ')).toBe('unknown');
  });
});
