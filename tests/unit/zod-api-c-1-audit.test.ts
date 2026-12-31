/**
 * #5308 batch api-c-1: twelve tenant routes read their JSON body without Zod.
 * Each handler is driven twice: an invalid body must answer 400 before any
 * database write, and a minimal valid body must keep the status it had.
 * The database is a recording fake: every awaited query takes the next queued
 * result, and insert/update/delete/execute calls are logged as writes.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const TENANT = '11111111-1111-4111-8111-111111111111';
const ID = '33333333-3333-4333-8333-333333333333';
const OTHER_ID = '44444444-4444-4444-8444-444444444444';

const H = vi.hoisted(() => {
  type Chain = ((...args: unknown[]) => Chain) & { [key: string]: Chain };
  const state = { writes: [] as string[], results: [] as unknown[] };
  const WRITES = new Set(['insert', 'update', 'delete', 'execute']);
  const chain: Chain = new Proxy(function fake() {} as unknown as Chain, {
    get(_target, prop) {
      if (prop === 'then') {
        const next = state.results.length ? state.results.shift() : [];
        return (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
          Promise.resolve(next).then(resolve, reject);
      }
      if (prop === 'transaction') {
        return async (cb: (tx: Chain) => unknown) => cb(chain);
      }
      if (typeof prop === 'string' && WRITES.has(prop)) state.writes.push(prop);
      return chain;
    },
    apply() {
      return chain;
    },
  });
  return { state, db: chain };
});

vi.mock('@/drizzle/db', () => ({ db: H.db }));
vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: vi.fn(async () => ({
    userId: '22222222-2222-4222-8222-222222222222',
    tenantId: '11111111-1111-4111-8111-111111111111',
    isAdmin: true,
    isSuperAdmin: false,
    roleSlug: 'admin',
    permissions: ['*'],
  })),
  requirePerm: vi.fn(() => null),
  can: vi.fn(() => true),
}));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: (fn: unknown) => fn }));
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: vi.fn(async () => null) }));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: vi.fn(async () => null) }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined) }));
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn(async () => undefined) }));
vi.mock('@/lib/modules/gate', () => ({ requireModule: vi.fn(async () => null) }));
vi.mock('@/lib/plugins/crypto', () => ({ encryptAuthConfig: (c: unknown) => c }));
vi.mock('@/lib/rbac/enforce', () => ({ enforceFieldRead: vi.fn(async (_c: unknown, _e: string, d: unknown) => d) }));
vi.mock('@/lib/state/transition', () => ({ transitionStatus: vi.fn(async () => ({ ok: true })) }));
vi.mock('@/lib/api/concurrency', () => ({
  concurrencyGuard: vi.fn(() => null),
  checkStaleUpdate: vi.fn(() => null),
  updatedAtMs: vi.fn(() => undefined),
}));
vi.mock('@/lib/concurrency', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/concurrency')>()),
  withConcurrencyGuard: vi.fn(async (fn: () => unknown) => fn()),
}));

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

function call(handler: unknown, method: string, body: unknown, params: Record<string, string> = {}): Promise<Response> {
  const req = new NextRequest('http://localhost/api/test', {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return (handler as Handler)(req, { params: Promise.resolve(params) });
}

function queue(...results: unknown[]) {
  H.state.results.push(...results);
}

async function expectRejected(res: Response) {
  expect(res.status).toBe(400);
  const json = await res.json();
  expect(json.error).toBe('Validation failed');
  expect(H.state.writes).toEqual([]);
}

beforeEach(() => {
  H.state.writes.length = 0;
  H.state.results.length = 0;
});

describe('POST /api/tenant/plugins', () => {
  it('rejects a non-URL baseUrl and an unknown auth type without writing', async () => {
    const { POST } = await import('@/app/api/tenant/plugins/route');
    await expectRejected(await call(POST, 'POST', { name: 'X', baseUrl: 'not a url' }));
    await expectRejected(await call(POST, 'POST', { name: 'X', baseUrl: 'https://a.test', authType: 'magic' }));
    await expectRejected(await call(POST, 'POST', { name: 'X', baseUrl: 'https://a.test', actions: [{ name: 'a' }] }));
  });

  it('creates a plugin from a minimal body (201)', async () => {
    const { POST } = await import('@/app/api/tenant/plugins/route');
    queue([{ id: ID, name: 'X', baseUrl: 'https://a.test', authType: 'none', status: 'active', createdAt: new Date() }]);
    const res = await call(POST, 'POST', { name: 'X', baseUrl: 'https://a.test', authConfig: { type: 'bearer', token: '' } });
    expect(res.status).toBe(201);
    expect(H.state.writes).toEqual(['insert']);
  });
});

describe('POST /api/tenant/quotes/[id]/convert-to-invoice', () => {
  const acceptedQuote = { id: ID, status: 'accepted', title: 'Q', totalAmount: '10', contactId: null, dealId: null };

  it('rejects an unreadable due_date without writing', async () => {
    const { POST } = await import('@/app/api/tenant/quotes/[id]/convert-to-invoice/route');
    queue(acceptedQuote, undefined);
    await expectRejected(await call(POST, 'POST', { due_date: 'next week' }, { id: ID }));
  });

  it('converts with an empty body (200)', async () => {
    const { POST } = await import('@/app/api/tenant/quotes/[id]/convert-to-invoice/route');
    // the [{ settings: {} }] result is the workspace-currency read (finder2 #9)
    queue(acceptedQuote, undefined, [], [], [{ maxNum: 0 }], [{ settings: {} }], [{ id: OTHER_ID, invoiceNumber: 'INV-00001', totalAmount: '10' }]);
    const res = await call(POST, 'POST', {}, { id: ID });
    expect(res.status).toBe(200);
    expect((await res.json()).invoiceId).toBe(OTHER_ID);
  });
});

describe('PUT /api/tenant/quotes/[id]', () => {
  it('rejects wrongly typed fields without writing', async () => {
    const { PUT } = await import('@/app/api/tenant/quotes/[id]/route');
    await expectRejected(await call(PUT, 'PUT', { title: 42 }, { id: ID }));
    await expectRejected(await call(PUT, 'PUT', { subtotal: { $gt: 1 } }, { id: ID }));
  });

  it('turns an expiresAt string into a Date for the timestamp column', async () => {
    const { updateQuoteByIdSchema } = await import('@/lib/api/schemas/api-c-1');
    const parsed = updateQuoteByIdSchema.parse({ expiresAt: '2027-01-31T00:00:00.000Z' });
    expect(parsed.expiresAt).toBeInstanceOf(Date);
    expect(updateQuoteByIdSchema.safeParse({ expiresAt: 'soon' }).success).toBe(false);
    expect(updateQuoteByIdSchema.parse({ expiresAt: null }).expiresAt).toBeNull();
  });

  it('updates the title (200) and strips tenantId', async () => {
    const { PUT } = await import('@/app/api/tenant/quotes/[id]/route');
    queue([{ id: ID, status: 'draft', updatedAt: new Date() }], [{ id: ID, tenantId: TENANT, title: 'New' }]);
    const res = await call(PUT, 'PUT', { title: 'New' }, { id: ID });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data.title).toBe('New');
    expect(json.data).not.toHaveProperty('tenantId');
  });
});

describe('/api/tenant/reports/[id]', () => {
  it('PATCH rejects a non-boolean is_public without writing', async () => {
    const { PATCH } = await import('@/app/api/tenant/reports/[id]/route');
    await expectRejected(await call(PATCH, 'PATCH', { is_public: 'yes' }, { id: ID }));
  });

  it('PATCH renames a report (200)', async () => {
    const { PATCH } = await import('@/app/api/tenant/reports/[id]/route');
    queue([{ id: ID }]);
    const res = await call(PATCH, 'PATCH', { name: 'Renamed' }, { id: ID });
    expect(res.status).toBe(200);
    expect(H.state.writes).toEqual(['update']);
  });

  it('POST (run) rejects scalar filters without writing', async () => {
    const { POST } = await import('@/app/api/tenant/reports/[id]/route');
    await expectRejected(await call(POST, 'POST', { filters: 'all' }, { id: ID }));
  });

  it('POST (run) runs with an empty body (200)', async () => {
    const { POST } = await import('@/app/api/tenant/reports/[id]/route');
    queue([{ reportType: 'contacts', config: {} }], []);
    const res = await call(POST, 'POST', {}, { id: ID });
    expect(res.status).toBe(200);
  });
});

describe('POST /api/tenant/reports/builder', () => {
  it('rejects wrongly typed fields without querying', async () => {
    const { POST } = await import('@/app/api/tenant/reports/builder/route');
    await expectRejected(await call(POST, 'POST', { entity: 'deals', groupBy: 'stage', limit: 'ten' }));
    await expectRejected(await call(POST, 'POST', { entity: 'deals', groupBy: 'stage', dateRange: 'today' }));
    await expectRejected(await call(POST, 'POST', { entity: 'deals', groupBy: 'stage', filters: { stage: { a: 1 } } }));
  });

  it('keeps its own message for an unknown entity', async () => {
    const { POST } = await import('@/app/api/tenant/reports/builder/route');
    const res = await call(POST, 'POST', { entity: 'users', groupBy: 'status' });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain('Invalid entity');
    expect(H.state.writes).toEqual([]);
  });

  it('accepts a minimal definition (200)', async () => {
    const { POST } = await import('@/app/api/tenant/reports/builder/route');
    queue({ rows: [{ label: 'new', value: 2 }] });
    const res = await call(POST, 'POST', { entity: 'leads', groupBy: 'lead_status' });
    expect(res.status).toBe(200);
  });
});

describe('/api/tenant/reports/custom', () => {
  it('POST rejects an unknown type without writing', async () => {
    const { POST } = await import('@/app/api/tenant/reports/custom/route');
    await expectRejected(await call(POST, 'POST', { name: 'R', type: 'users' }));
  });

  it('POST saves a minimal report (200)', async () => {
    const { POST } = await import('@/app/api/tenant/reports/custom/route');
    queue([]);
    const res = await call(POST, 'POST', { name: 'R', type: 'contacts' });
    expect(res.status).toBe(200);
    expect(H.state.writes).toEqual(['insert']);
  });

  it('DELETE requires an id', async () => {
    const { DELETE } = await import('@/app/api/tenant/reports/custom/route');
    await expectRejected(await call(DELETE, 'DELETE', {}));
    queue([]);
    expect((await call(DELETE, 'DELETE', { id: ID })).status).toBe(200);
  });
});

describe('POST /api/tenant/reports/run', () => {
  it('rejects a missing report_type', async () => {
    const { POST } = await import('@/app/api/tenant/reports/run/route');
    await expectRejected(await call(POST, 'POST', { filters: {} }));
  });

  it('runs a minimal report (200)', async () => {
    const { POST } = await import('@/app/api/tenant/reports/run/route');
    queue([]);
    expect((await call(POST, 'POST', { report_type: 'contacts' })).status).toBe(200);
  });
});

describe('POST /api/tenant/search/advanced', () => {
  it('rejects a bad date, a non-uuid companyId and an unknown type', async () => {
    const { POST } = await import('@/app/api/tenant/search/advanced/route');
    await expectRejected(await call(POST, 'POST', { filters: { dateFrom: 'yesterday-ish' } }));
    await expectRejected(await call(POST, 'POST', { filters: { companyId: 'abc' } }));
    await expectRejected(await call(POST, 'POST', { type: 'users' }));
  });

  it('searches with an empty body (200)', async () => {
    const { POST } = await import('@/app/api/tenant/search/advanced/route');
    queue([], [{ count: 0 }]);
    expect((await call(POST, 'POST', {})).status).toBe(200);
  });
});

describe('POST /api/tenant/segments/[id]/enroll', () => {
  it('rejects a non-uuid sequence_id without writing', async () => {
    const { POST } = await import('@/app/api/tenant/segments/[id]/enroll/route');
    await expectRejected(await call(POST, 'POST', { sequence_id: 'seq-1' }, { id: ID }));
  });

  it('accepts a uuid sequence_id (200 for an empty segment)', async () => {
    const { POST } = await import('@/app/api/tenant/segments/[id]/enroll/route');
    queue([{ id: ID, entityType: 'contact' }], [{ id: OTHER_ID, status: 'active' }], []);
    const res = await call(POST, 'POST', { sequence_id: OTHER_ID }, { id: ID });
    expect(res.status).toBe(200);
    expect((await res.json()).data.enrolled).toBe(0);
  });
});

describe('POST /api/tenant/segments', () => {
  it('rejects a blank name and an unknown entity_type without writing', async () => {
    const { POST } = await import('@/app/api/tenant/segments/route');
    await expectRejected(await call(POST, 'POST', { name: '  ' }));
    await expectRejected(await call(POST, 'POST', { name: 'S', entity_type: 'tickets' }));
  });

  it('creates a segment from a name (201)', async () => {
    const { POST } = await import('@/app/api/tenant/segments/route');
    queue([{ id: ID, name: 'S', entityType: 'contact', description: null, config: {}, createdAt: new Date() }]);
    const res = await call(POST, 'POST', { name: 'S' });
    expect(res.status).toBe(201);
    expect((await res.json()).data.entity_type).toBe('contact');
  });
});

describe('PATCH /api/tenant/services/[id]', () => {
  it('rejects a non-numeric price and a non-uuid contactId without writing', async () => {
    const { PATCH } = await import('@/app/api/tenant/services/[id]/route');
    await expectRejected(await call(PATCH, 'PATCH', { unitPrice: 'cheap' }, { id: ID }));
    await expectRejected(await call(PATCH, 'PATCH', { contactId: 'nobody' }, { id: ID }));
  });

  it('accepts the services form payload (200) and strips tenantId', async () => {
    const { PATCH } = await import('@/app/api/tenant/services/[id]/route');
    queue([{ id: ID, tenantId: TENANT, name: 'Svc' }]);
    const res = await call(PATCH, 'PATCH', {
      name: 'Svc', description: '', category: '', pricingType: 'fixed', unitPrice: '', hourlyRate: '50',
      monthlyPrice: '', yearlyPrice: '', taxRate: '0', durationMinutes: '', contactId: null, companyId: null,
      hourly_rate: '50', is_active: true,
    }, { id: ID });
    expect(res.status).toBe(200);
    expect((await res.json()).service).not.toHaveProperty('tenantId');
  });
});

describe('/api/tenant/sla', () => {
  it('POST rejects an unknown priority and a negative time without writing', async () => {
    const { POST } = await import('@/app/api/tenant/sla/route');
    await expectRejected(await call(POST, 'POST', { name: 'P', priority: 'urgent' }));
    await expectRejected(await call(POST, 'POST', { name: 'P', priority: 'high', responseTimeMinutes: -5 }));
  });

  it('POST creates a policy (201) without tenantId in the response', async () => {
    const { POST } = await import('@/app/api/tenant/sla/route');
    queue([{ id: ID, tenantId: TENANT, name: 'P', priority: 'high' }]);
    const res = await call(POST, 'POST', { name: 'P', priority: 'high' });
    expect(res.status).toBe(201);
    expect((await res.json()).data).not.toHaveProperty('tenantId');
  });

  it('PUT requires a uuid id', async () => {
    const { PUT } = await import('@/app/api/tenant/sla/route');
    await expectRejected(await call(PUT, 'PUT', { isActive: false }));
    await expectRejected(await call(PUT, 'PUT', { id: 'x', isActive: false }));
  });

  it('PUT toggles a policy (200)', async () => {
    const { PUT } = await import('@/app/api/tenant/sla/route');
    queue([{ id: ID, tenantId: TENANT, isActive: false }]);
    const res = await call(PUT, 'PUT', { id: ID, isActive: false });
    expect(res.status).toBe(200);
    expect((await res.json()).data).not.toHaveProperty('tenantId');
  });
});
