/**
 * H1 (API audit): the deprecated /api/v1 contact, deal, lead and task writes
 * took the body straight from readJsonBody, without Zod or the field-level
 * write permissions (#2597) the tenant routes apply. These tests drive the
 * handlers and assert both controls.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { foldV1Aliases } from '@/lib/api/v1-write';

const TENANT = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const OTHER_USER = '44444444-4444-4444-8444-444444444444';
const ROW_ID = '55555555-5555-4555-8555-555555555555';

const H = vi.hoisted(() => ({
  inserted: [] as Record<string, unknown>[],
  updated: [] as Record<string, unknown>[],
  /** Body keys the caller's role may not write. */
  restricted: [] as string[],
}));

const ctx = {
  userId: USER,
  tenantId: TENANT,
  isAdmin: false,
  isSuperAdmin: false,
  roleSlug: 'sales_rep',
  // finder4 #1: v1 now runs the tenant routes' role check, so the rep holds the
  // create/edit permissions these writes need (and no view_all).
  permissions: Object.fromEntries(['contacts', 'deals', 'leads', 'tasks']
    .flatMap((e) => [`${e}.view`, `${e}.create`, `${e}.edit`])
    .map((p) => [p, true])),
  email: 'rep@example.test',
  sessionId: 'session-1',
};

vi.mock('@/lib/auth/require-auth', () => ({ requireAuth: vi.fn(async () => ctx) }));
vi.mock('@/lib/auth/api-key', () => ({ requireApiKeyScope: vi.fn(() => null) }));
vi.mock('@/lib/rate-limit', () => ({
  limiters: {
    contacts: { check: vi.fn(async () => ({ allowed: true, reset: 0 })) },
    deals: { check: vi.fn(async () => ({ allowed: true, reset: 0 })) },
  },
}));
vi.mock('@/lib/usage/middleware', () => ({ checkLimit: vi.fn(async () => null), limitsEnforce: () => false, planLimitReachedResponse: vi.fn() }));
vi.mock('@/lib/api/validate', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api/validate')>();
  return { ...actual, readJsonBody: async (req: Request) => req.json() };
});
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: (fn: unknown) => fn }));
vi.mock('@/lib/formula/sync', () => ({ syncCalculatedFields: vi.fn(async () => undefined) }));
vi.mock('@/lib/db/tenant-lock', () => ({ lockTenantRow: vi.fn(async () => undefined) }));
vi.mock('@/lib/dev-logger', () => ({
  devLogger: { request: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined) }));
vi.mock('@/lib/rbac/enforce', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/rbac/enforce')>();
  return {
    ...actual,
    // finder4 #1: v1 responses now go through the read projection; no read rules here.
    enforceFieldRead: vi.fn(async (_ctx: unknown, _entity: string, rows: unknown) => rows),
    enforceFieldWrite: vi.fn(async (_ctx: unknown, _entity: string, body: Record<string, unknown>) => {
      const out: Record<string, unknown> = {};
      const stripped: string[] = [];
      for (const [k, v] of Object.entries(body)) {
        if (H.restricted.includes(k)) stripped.push(k);
        else out[k] = v;
      }
      return { body: out, stripped };
    }),
  };
});

const tx = vi.hoisted(() => {
  const returned = (values: Record<string, unknown>) => ({
    id: '55555555-5555-4555-8555-555555555555',
    tenantId: '11111111-1111-4111-8111-111111111111',
    ...values,
  });
  return {
    insert: () => ({
      values: (values: Record<string, unknown>) => {
        H.inserted.push(values);
        return { returning: async () => [returned(values)] };
      },
    }),
    update: () => ({
      set: (values: Record<string, unknown>) => {
        H.updated.push(values);
        return { where: () => ({ returning: async () => [returned(values)] }) };
      },
    }),
  };
});
vi.mock('@/drizzle/db', () => ({
  db: {
    ...tx,
    transaction: async (fn: (t: unknown) => unknown) => fn(tx),
    select: () => {
      const b: Record<string, unknown> = {};
      for (const m of ['from', 'where', 'orderBy', 'limit']) b[m] = () => b;
      b['then'] = (res: (v: unknown) => unknown) => Promise.resolve([]).then(res);
      return b;
    },
  },
}));
// finder4 #1: the v1 owner pre-read runs under withTenantContext; route it to the
// same fake (it finds no row, so the handler's own query decides).
vi.mock('@/lib/db/rls', async (importOriginal) => {
  const { db } = await import('@/drizzle/db');
  return {
    ...(await importOriginal<typeof import('@/lib/db/rls')>()),
    withTenantContext: async (_t: string, _u: string, fn: (t: unknown) => unknown) => fn(db),
  };
});

const req = (method: string, url: string, body: unknown) =>
  new NextRequest(`http://localhost${url}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
const params = { params: Promise.resolve({ id: ROW_ID }) };

beforeEach(() => {
  H.inserted.length = 0;
  H.updated.length = 0;
  H.restricted = [];
});

describe('v1 write bodies are validated with Zod (H1)', () => {
  it('POST /api/v1/contacts refuses a malformed email with 400 and writes nothing', async () => {
    const { POST } = await import('@/app/api/v1/contacts/route');
    const res = await POST(req('POST', '/api/v1/contacts', { first_name: 'Ada', last_name: 'L', email: 'not-an-email' }));
    expect(res.status).toBe(400);
    expect(H.inserted).toEqual([]);
  });

  it('POST /api/v1/contacts refuses an unknown lead_status', async () => {
    const { POST } = await import('@/app/api/v1/contacts/route');
    const res = await POST(req('POST', '/api/v1/contacts', { first_name: 'Ada', last_name: 'L', email: 'a@b.test', lead_status: 'hacked' }));
    expect(res.status).toBe(400);
    expect(H.inserted).toEqual([]);
  });

  it('POST /api/v1/contacts refuses a non-UUID company_id instead of sending it to Postgres', async () => {
    const { POST } = await import('@/app/api/v1/contacts/route');
    const res = await POST(req('POST', '/api/v1/contacts', { first_name: 'Ada', last_name: 'L', email: 'a@b.test', company_id: 'x' }));
    expect(res.status).toBe(400);
  });

  it('POST /api/v1/contacts still accepts the v1 alias spellings', async () => {
    const { POST } = await import('@/app/api/v1/contacts/route');
    const res = await POST(req('POST', '/api/v1/contacts', {
      first_name: 'Ada', last_name: 'L', email: 'a@b.test', owner_id: OTHER_USER, status: 'qualified', source: 'web',
    }));
    expect(res.status).toBe(201);
    expect(H.inserted[0]).toMatchObject({ assignedTo: OTHER_USER, leadStatus: 'qualified', leadSource: 'web' });
  });

  it('POST /api/v1/deals refuses a negative amount', async () => {
    const { POST } = await import('@/app/api/v1/deals/route');
    const res = await POST(req('POST', '/api/v1/deals', { title: 'X', amount: -5, stage_id: ROW_ID }));
    expect(res.status).toBe(400);
    expect(H.inserted).toEqual([]);
  });

  it('PUT /api/v1/deals/[id] refuses a stage name for the UUID stage column', async () => {
    const { PUT } = await import('@/app/api/v1/deals/[id]/route');
    const res = await PUT(req('PUT', `/api/v1/deals/${ROW_ID}`, { stage: 'won' }), params);
    expect(res.status).toBe(400);
    expect(H.updated).toEqual([]);
  });

  it('POST /api/v1/leads refuses a status outside the lead vocabulary', async () => {
    const { POST } = await import('@/app/api/v1/leads/route');
    const res = await POST(req('POST', '/api/v1/leads', { first_name: 'Ada', last_name: 'L', lead_status: 'whatever' }));
    expect(res.status).toBe(400);
    expect(H.inserted).toEqual([]);
  });

  it('PUT /api/v1/leads/[id] does not reset status or score the caller did not send', async () => {
    const { PUT } = await import('@/app/api/v1/leads/[id]/route');
    const res = await PUT(req('PUT', `/api/v1/leads/${ROW_ID}`, { notes: 'call back' }), params);
    expect(res.status).toBe(200);
    expect(H.updated[0]).toMatchObject({ notes: 'call back' });
    expect(H.updated[0]).not.toHaveProperty('leadStatus');
    expect(H.updated[0]).not.toHaveProperty('score');
  });

  it('POST /api/v1/tasks refuses an unknown priority and a non-boolean completed', async () => {
    const { POST } = await import('@/app/api/v1/tasks/route');
    expect((await POST(req('POST', '/api/v1/tasks', { title: 'T', priority: 'asap' }))).status).toBe(400);
    expect((await POST(req('POST', '/api/v1/tasks', { title: 'T', completed: 'yes' }))).status).toBe(400);
    expect(H.inserted).toEqual([]);
  });

  it('PUT /api/v1/tasks/[id] accepts an ISO datetime due_date and stores a Date', async () => {
    const { PUT } = await import('@/app/api/v1/tasks/[id]/route');
    const res = await PUT(req('PUT', `/api/v1/tasks/${ROW_ID}`, { due_date: '2027-01-15T10:00:00Z' }), params);
    expect(res.status).toBe(200);
    expect(H.updated[0]!.dueDate).toBeInstanceOf(Date);
  });

  it('refuses a JSON body that is not an object', async () => {
    const { POST } = await import('@/app/api/v1/tasks/route');
    expect((await POST(req('POST', '/api/v1/tasks', [1, 2]))).status).toBe(400);
  });
});

describe('v1 writes apply field-level write permissions (H1, #2597)', () => {
  it('strips a restricted field on PUT /api/v1/contacts/[id] and reports it', async () => {
    H.restricted = ['lead_status'];
    const { PUT } = await import('@/app/api/v1/contacts/[id]/route');
    const res = await PUT(req('PUT', `/api/v1/contacts/${ROW_ID}`, { first_name: 'Ada', lead_status: 'won' }), params);
    expect(res.status).toBe(200);
    expect(H.updated[0]).toMatchObject({ firstName: 'Ada' });
    expect(H.updated[0]).not.toHaveProperty('leadStatus');
    expect(res.headers.get('X-Stripped-Fields')).toBe('lead_status');
  });

  it('a v1 alias cannot rename its way past a restriction on the canonical field', async () => {
    H.restricted = ['assigned_to'];
    const { POST } = await import('@/app/api/v1/contacts/route');
    const res = await POST(req('POST', '/api/v1/contacts', { first_name: 'Ada', last_name: 'L', email: 'a@b.test', owner_id: OTHER_USER }));
    expect(res.status).toBe(201);
    expect(H.inserted[0]!.assignedTo, 'owner_id is folded onto assigned_to, then stripped').toBe(USER);
  });

  it('strips a restricted amount on POST /api/v1/deals', async () => {
    H.restricted = ['amount'];
    const { POST } = await import('@/app/api/v1/deals/route');
    const res = await POST(req('POST', '/api/v1/deals', { title: 'X', amount: 900, stage_id: ROW_ID }));
    expect(res.status).toBe(201);
    expect(H.inserted[0]!.amount).toBe('0');
  });
});

describe('foldV1Aliases', () => {
  it('keeps the precedence the v1 handlers had when both spellings are sent', () => {
    // leads POST read `lead_status || status`; contacts read `lead_status || status`.
    expect(foldV1Aliases('leads', { lead_status: 'qualified', status: 'new' })).toEqual({ status: 'qualified' });
    expect(foldV1Aliases('contacts', { lead_status: 'won', status: 'new' })).toEqual({ lead_status: 'won' });
    expect(foldV1Aliases('leads', { lead_status: 'qualified' })).toEqual({ status: 'qualified' });
    expect(foldV1Aliases('contacts', { owner_id: OTHER_USER })).toEqual({ assigned_to: OTHER_USER });
  });
});
