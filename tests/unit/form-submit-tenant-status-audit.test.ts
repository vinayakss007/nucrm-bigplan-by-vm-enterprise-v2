/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * POST /api/forms/submit used to accept submissions for any workspace whose
 * form row was active, including suspended, cancelled, soft-deleted and
 * expired-trial ones. It now applies the public form GET's rule
 * (lib/forms/public-tenant-status.ts): a refused workspace gets the same 403
 * TENANT_NOT_ACTIVE answer, and nothing is written, triaged, sent or scheduled.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const FORM_ID = '0f9d0000-0000-4000-8000-000000000001';
const TENANT_ID = '0f9d0000-0000-4000-8000-000000000002';

const formRow: Record<string, unknown> = {};
const calls: string[] = [];

const insertChain = () => ({
  values: () => {
    calls.push('insert');
    const p = Promise.resolve([{ id: '0f9d0000-0000-4000-8000-0000000000aa' }]) as
      Promise<unknown> & { returning?: () => Promise<unknown> };
    p.returning = () => p;
    return p;
  },
});

const selectChain = () => {
  const b: Record<string, unknown> = {};
  for (const m of ['from', 'innerJoin', 'where', 'orderBy']) b[m] = () => b;
  const rows = Promise.resolve([{ ...formRow }]) as Promise<unknown[]> & { for?: () => Promise<unknown[]> };
  rows.for = () => rows;
  b['limit'] = () => rows;
  return b;
};

const txMock = {
  execute: async () => ({ rows: [] }),
  select: selectChain,
  query: {
    contacts: { findFirst: async () => null },
    companies: { findFirst: async () => null },
    leads: { findFirst: async () => null },
  },
  insert: insertChain,
  update: () => ({ set: () => ({ where: () => { calls.push('update'); return Promise.resolve([]); } }) }),
};

vi.mock('@/drizzle/db', () => ({
  db: {
    select: selectChain,
    transaction: async (fn: (tx: typeof txMock) => Promise<unknown>) => {
      calls.push('transaction');
      return fn(txMock);
    },
    query: { contacts: { findFirst: async () => null } },
    insert: insertChain,
  },
}));
vi.mock('@/lib/db/form-capture-context', () => ({
  withFormLookupContext: async (_id: string, fn: (tx: typeof txMock) => Promise<unknown>) => fn(txMock),
}));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: vi.fn(async () => null) }));
vi.mock('@/lib/notifications', () => ({ createNotification: vi.fn(async () => { calls.push('notify'); }) }));
vi.mock('@/lib/webhooks', () => ({ fireWebhooks: vi.fn(async () => { calls.push('webhooks'); }) }));
vi.mock('@/lib/formula/sync', () => ({ syncCalculatedFields: vi.fn(async () => {}) }));
vi.mock('@/lib/forms/triage', () => ({
  triageFormSubmission: vi.fn(async () => { calls.push('triage'); return { spam: false, intent: 'sales', reason: '' }; }),
}));
vi.mock('@/lib/leads/capture', () => ({
  captureLead: vi.fn(async () => { calls.push('capture'); return { leadId: null }; }),
}));
vi.mock('@/lib/automation/schedule', () => ({
  scheduleAutomations: vi.fn(async () => { calls.push('automations'); }),
}));

const { POST } = await import('@/app/api/forms/submit/route');

const submit = () =>
  POST(new NextRequest('http://localhost/api/forms/submit', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ form_id: FORM_ID, data: { email: 'probe@example.com', name: 'Ada L' } }),
  }));

describe('POST /api/forms/submit refuses workspaces that are not serving forms', () => {
  beforeEach(() => {
    calls.length = 0;
    for (const k of Object.keys(formRow)) delete formRow[k];
    Object.assign(formRow, {
      id: FORM_ID, tenantId: TENANT_ID, name: 'Probe', isActive: true, fields: [], settings: {},
      owner_id: null, tenant_status: 'active', trial_ends_at: null, tenant_deleted_at: null,
    });
  });

  const refused: Array<[string, Record<string, unknown>]> = [
    ['suspended', { tenant_status: 'suspended' }],
    ['cancelled', { tenant_status: 'cancelled' }],
    ['trial_expired', { tenant_status: 'trial_expired' }],
    ['a lapsed trial', { tenant_status: 'trialing', trial_ends_at: new Date(Date.now() - 1000) }],
    ['soft-deleted (status still active)', { tenant_deleted_at: new Date() }],
    ['an unknown status', { tenant_status: 'something_new' }],
  ];

  it.each(refused)('%s: 403 TENANT_NOT_ACTIVE, no writes, no triage, no webhooks or automations', async (_l, patch) => {
    Object.assign(formRow, patch);
    const res = await submit();
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'This form is temporarily unavailable', code: 'TENANT_NOT_ACTIVE' });
    expect(calls).toEqual([]);
  });

  it('a live trial still accepts the submission', async () => {
    Object.assign(formRow, { tenant_status: 'trialing', trial_ends_at: new Date(Date.now() + 86_400_000) });
    const res = await submit();
    expect(res.status).toBe(200);
    expect(calls).toContain('insert');
    expect(calls).toContain('triage');
  });

  it('an active workspace still accepts the submission', async () => {
    const res = await submit();
    expect(res.status).toBe(200);
    expect(calls).toContain('insert');
  });
});
