/**
 * Route-level test for POST /api/tenant/leads — issue #2343 retry wiring.
 *
 * The unique idx_leads_tenant_oid (migration 0114) makes a residual
 * concurrent-allocation race a loud 23505. The POST must RETRY the whole
 * create transaction in exactly that case — not surface a 500, and not
 * retry unrelated unique violations.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

const m = vi.hoisted(() => {
  const state = { txFailsWithOid23505: false, txFailsWithOther23505: false, txFailsWithFk23503: false, txCalls: 0 };

  const leadRow = {
    id: 'lead-new',
    tenantId: 'a1111111-1111-4111-8111-111111111111',
    contactId: 'contact-1',
    firstName: 'Ada',
    lastName: 'L',
    email: '',
    assignedTo: 'member-1',
    tags: [],
    leadOid: 'LD-2026-005',
  };

  const makeTx = () => {
    const throwIfConfigured = () => {
      if (state.txFailsWithOid23505) {
        throw Object.assign(
          new Error('duplicate key value violates unique constraint "idx_leads_tenant_oid"'),
          { code: '23505', constraint: 'idx_leads_tenant_oid' },
        );
      }
      if (state.txFailsWithFk23503) {
        // #5476: a contact_id/company_id from another workspace hits the tenant-scoped FK
        throw Object.assign(
          new Error('insert or update on table "leads" violates foreign key constraint "leads_tenant_contact_id_fk"'),
          { code: '23503', constraint: 'leads_tenant_contact_id_fk' },
        );
      }
      if (state.txFailsWithOther23505) {
        throw Object.assign(
          new Error('duplicate key value violates unique constraint "uq_contacts_email"'),
          { code: '23505', constraint: 'uq_contacts_email' },
        );
      }
    };
    const chain: Record<string, unknown> = {};
    chain.values = () => ({
      returning: async () => {
        // only the LEADS insert carries .returning() in the route; the
        // activity inserts resolve plain awaits, so the collision fires here.
        if (chain.__table === m.leadsSentinel) throwIfConfigured();
        return [{ ...m.leadRow }];
      },
    });
    const tx = {
      execute: vi.fn(async () => undefined),
      select: vi.fn(() => {
        const c: Record<string, unknown> = {};
        c.from = () => c; c.where = () => c; c.limit = () => Promise.resolve([]); c.orderBy = () => Promise.resolve([]);
        return c;
      }),
      insert: vi.fn((table: unknown) => {
        chain.__table = table;
        return chain;
      }),
      update: vi.fn(() => ({ set: () => ({ where: async () => undefined }) })),
    };
    return { tx };
  };

  const leadsSentinel = { __table: 'leads' };
  const scheduleAutomations = vi.fn(async (_payload: unknown) => undefined);

  const db = {
    transaction: vi.fn(async (cb: (tx: ReturnType<typeof makeTx>['tx']) => Promise<unknown>) => {
      state.txCalls += 1;
      return cb(makeTx().tx);
    }),
    select: vi.fn(() => {
      const c: Record<string, unknown> = {};
      c.from = () => c; c.where = () => c; c.limit = () => Promise.resolve([]); c.orderBy = () => Promise.resolve([]);
      return c;
    }),
  };

  return { state, db, leadsSentinel, leadRow, scheduleAutomations };
});

vi.mock('@/drizzle/db', () => ({ db: m.db }));
vi.mock('@/drizzle/schema', () => ({
  leads: m.leadsSentinel,
  users: { id: 'users.id' },
  companies: { id: 'companies.id' },
  contacts: { id: 'contacts.id' },
  leadActivities: { __table: 'lead_activities' },
  activities: { __table: 'activities' },
  // #2597: the leads POST now imports the approval producer, which reads
  // these tables at module load. Keep the mock complete so the route can load
  // without leaking a missing-export error as a 500.
  deals: { __table: 'deals' },
  tasks: { __table: 'tasks' },
  tenants: { __table: 'tenants' },
  approvalRequests: { __table: 'approval_requests' },
  approvalRules: { __table: 'approval_rules' },
}));
vi.mock('drizzle-orm', () => ({
  eq: vi.fn(() => ({})), and: vi.fn(() => ({})), or: vi.fn(() => ({})),
  desc: vi.fn(() => ({})), ilike: vi.fn(() => ({})), isNull: vi.fn(() => ({})),
  gte: vi.fn(() => ({})), lte: vi.fn(() => ({})), arrayContains: vi.fn(() => ({})),
  sql: vi.fn(() => ({})),
}));
vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: vi.fn(async () => ({ tenantId: 'a1111111-1111-4111-8111-111111111111', userId: 'member-1' })),
  requirePerm: vi.fn(() => undefined),
  can: vi.fn(() => true),
}));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: vi.fn(async () => undefined) }));
vi.mock('@/lib/usage/middleware', () => ({
  checkLimit: vi.fn(async () => undefined),
  // #3409's in-transaction quota gate asks the same policy, not a second env read.
  limitsEnforce: vi.fn(() => false),
}));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: <H>(h: H): H => h }));
vi.mock('@/lib/api/validate', () => ({
  readJsonBody: vi.fn(async (req: { json(): Promise<unknown> }) => req.json()),
  validateBody: vi.fn((_schema: unknown, raw: unknown) => ({ data: raw })),
  validateQuery: vi.fn((_schema: unknown, raw: unknown) => ({ data: raw })),
  // #4285: the route's catch now branches on this class; the mock must expose it.
  InvalidJsonBodyError: class InvalidJsonBodyError extends Error {},
}));
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn(async () => undefined) }));
vi.mock('@/lib/notifications', () => ({ createNotification: vi.fn(async () => undefined) }));
vi.mock('@/lib/webhooks', () => ({ fireWebhooks: vi.fn(async () => undefined) }));
vi.mock('@/lib/automation/schedule', () => ({
  scheduleAutomations: (...args: unknown[]) => m.scheduleAutomations(...args),
}));
vi.mock('@/lib/assignment-resolver', () => ({
  resolveAssignee: vi.fn(async () => null),
}));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined) }));

// The POST now stages approval-gated creates and enforces field grants; this
// test is about the lead_oid retry, so mock those collaborators with their real
// shapes rather than letting them issue unmocked DB reads.
vi.mock('@/lib/rbac/approval-producer', () => ({
  stageLeadCreateResponse: vi.fn(async () => null),
}));
vi.mock('@/lib/rbac/enforce', () => ({
  enforceFieldRead: vi.fn(async (_ctx: unknown, _entity: string, rows: unknown[]) => rows),
  enforceFieldWrite: vi.fn(async (_ctx: unknown, _entity: string, body: unknown) => ({ body, stripped: [] })),
  attachStrippedFields: vi.fn((res: Response) => res),
}));

vi.mock('@/lib/leads/oid', async () => {
  const actual = await vi.importActual<typeof import('@/lib/leads/oid')>('@/lib/leads/oid');
  return {
    isLeadOidCollision: actual.isLeadOidCollision,
    generateLeadOid: vi.fn(async () => 'LD-2026-005'),
  };
});

import { POST } from '@/app/api/tenant/leads/route';

function leadRequest() {
  return new Request('http://localhost:3000/api/tenant/leads', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ first_name: 'Ada', last_name: 'L', contact_id: 'contact-1' }),
  }) as unknown as NextRequest;
}

beforeEach(() => {
  vi.clearAllMocks();
  m.state.txCalls = 0;
  m.state.txFailsWithOid23505 = false;
  m.state.txFailsWithOther23505 = false;
  m.state.txFailsWithFk23503 = false;
});

describe('POST /api/tenant/leads — lead_oid collision retry (#2343)', () => {
  it('succeeds on the first attempt when there is no collision', async () => {
    const res = await POST(leadRequest());
    expect(res.status).toBe(201);
    expect(m.db.transaction).toHaveBeenCalledTimes(1);
  });

  it('schedules lead.created automations with contact-scoped payload aliases', async () => {
    const res = await POST(leadRequest());
    expect(res.status).toBe(201);
    expect(m.scheduleAutomations).toHaveBeenCalledWith(expect.objectContaining({
      event: 'lead.created',
      contactId: 'contact-1',
      data: expect.objectContaining({
        id: 'lead-new',
        lead_id: 'lead-new',
        contact_id: 'contact-1',
        first_name: 'Ada',
        last_name: 'L',
        email: '',
      }),
    }));
  });

  it('retries the whole tx on idx_leads_tenant_oid 23505 and lands the lead', async () => {
    // fail ONLY the first attempt; the default makeTx (flags off) succeeds
    m.db.transaction.mockImplementationOnce(async (cb) => {
      m.state.txCalls += 1;
      const failing = {
        execute: vi.fn(async () => undefined),
        select: vi.fn(() => {
          const c: Record<string, unknown> = {};
          c.from = () => c; c.where = () => c; c.limit = () => Promise.resolve([]); c.orderBy = () => Promise.resolve([]);
          return c;
        }),
        insert: vi.fn(() => ({
          values: () => ({
            returning: async () => {
              throw Object.assign(
                new Error('duplicate key value violates unique constraint "idx_leads_tenant_oid"'),
                { code: '23505', constraint: 'idx_leads_tenant_oid' },
              );
            },
          }),
        })),
        update: vi.fn(() => ({ set: () => ({ where: async () => undefined }) })),
      };
      return cb(failing as never);
    });

    const res = await POST(leadRequest());
    expect(res.status).toBe(201);
    expect(m.db.transaction).toHaveBeenCalledTimes(2);
  });

  it('does NOT retry a different unique constraint — answers 409 after one attempt', async () => {
    m.state.txFailsWithOther23505 = true;
    const res = await POST(leadRequest());
    expect(res.status).toBe(409);
    expect(m.db.transaction).toHaveBeenCalledTimes(1);
  });

  it('answers 400 Invalid reference, not 500, for a link the tenant-scoped FK refuses (#5476)', async () => {
    m.state.txFailsWithFk23503 = true;
    const res = await POST(leadRequest());
    expect(res.status).toBe(400);
    // 0172's mapping names the refused link column for #5481's FKs too.
    expect(await res.json()).toEqual({ error: 'Invalid reference: contact_id' });
    expect(m.db.transaction).toHaveBeenCalledTimes(1);
  });
});
