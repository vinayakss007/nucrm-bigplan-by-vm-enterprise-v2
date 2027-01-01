/**
 * finder4 #1 and #2: /api/v1 CRUD, the MCP tools and AI summarize apply the
 * permission and owner rules of the matching /api/tenant/* routes.
 *
 * Before: the v1 handlers ran only `requireApiKeyScope` (a no-op for a session)
 * and filtered by tenant, so a `sales_rep` could list, update and delete every
 * record in the workspace; the MCP list tools and AI summarize read any record.
 *
 * The handlers run for real against a recording fake `db`; the WHERE clauses
 * they build are rendered with drizzle's PgDialect to check the owner predicate.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';

const TENANT = '11111111-1111-4111-8111-111111111111';
const REP = '22222222-2222-4222-8222-222222222222';
const OTHER = '44444444-4444-4444-8444-444444444444';
const ROW = '55555555-5555-4555-8555-555555555555';

type Ctx = Record<string, unknown>;

const H = vi.hoisted(() => ({
  ctx: {} as Record<string, unknown>,
  /** Results for successive db.select() chains, in call order. */
  selects: [] as unknown[][],
  wheres: [] as unknown[],
  updates: [] as Record<string, unknown>[],
  inserts: [] as Record<string, unknown>[],
  /** What readInviterAuthority returns for an API key's creator. */
  creator: null as null | { roleSlug: string; isAdmin: boolean; permissions: Record<string, boolean> },
  grant: false,
  summarize: vi.fn(),
  chat: vi.fn(),
}));

vi.mock('@/drizzle/db', () => {
  const chain = (result: unknown[]) => {
    const c: Record<string, unknown> = {};
    for (const m of ['from', 'leftJoin', 'innerJoin', 'orderBy', 'limit', 'offset']) c[m] = () => c;
    c.where = (w: unknown) => { H.wheres.push(w); return c; };
    c.then = (ok?: (v: unknown) => unknown, err?: (e: unknown) => unknown) => Promise.resolve(result).then(ok, err);
    return c;
  };
  const resolved = (rows: unknown[]) => Object.assign(Promise.resolve(rows), { returning: async () => rows });
  const db: Record<string, unknown> = {
    select: () => chain(H.selects.shift() ?? []),
    update: () => ({
      set: (v: Record<string, unknown>) => ({
        where: (w: unknown) => {
          H.updates.push(v);
          H.wheres.push(w);
          return resolved([{ id: ROW, tenantId: TENANT, ...v }]);
        },
      }),
    }),
    insert: () => ({
      values: (v: Record<string, unknown>) => {
        H.inserts.push(v);
        return resolved([{ id: ROW, tenantId: TENANT, ...v }]);
      },
    }),
    query: { tenantModules: { findFirst: async () => ({ id: 'mod-1' }) } },
  };
  db.transaction = async (fn: (tx: unknown) => unknown) => fn(db);
  return { db };
});

vi.mock('@/lib/auth/middleware', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/middleware')>()),
  requireAuth: vi.fn(async () => H.ctx),
}));
vi.mock('@/lib/auth/require-auth', async () => {
  const mw = await import('@/lib/auth/middleware');
  return { requireAuth: vi.fn(async () => H.ctx), can: mw.can, requirePerm: mw.requirePerm };
});
vi.mock('@/lib/auth/invite-role-ceiling', () => ({ readInviterAuthority: vi.fn(async () => H.creator) }));
vi.mock('@/lib/rbac/record-scope', () => ({
  getRecordGrantCondition: vi.fn(async () => null),
  hasRecordGrant: vi.fn(async () => H.grant),
}));
vi.mock('@/lib/rbac/enforce', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/rbac/enforce')>()),
  enforceFieldRead: vi.fn(async (_c: unknown, _e: string, rows: unknown) => rows),
  enforceFieldWrite: vi.fn(async (_c: unknown, _e: string, body: Record<string, unknown>) => ({ body, stripped: [] })),
}));
vi.mock('@/lib/db/rls', async (importOriginal) => {
  const { db } = await import('@/drizzle/db');
  return {
    ...(await importOriginal<typeof import('@/lib/db/rls')>()),
    withTenantContext: (_t: string, _u: string, fn: (tx: unknown) => unknown) => fn(db),
  };
});
vi.mock('@/lib/rate-limit', () => {
  const ok = { check: vi.fn(async () => ({ allowed: true, reset: 0 })) };
  return { limiters: { contacts: ok, deals: ok, api: ok }, checkRateLimit: vi.fn(async () => null) };
});
vi.mock('@/lib/usage/middleware', () => ({ checkLimit: vi.fn(async () => null), limitsEnforce: () => false, planLimitReachedResponse: vi.fn() }));
vi.mock('@/lib/api/validate', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api/validate')>()),
  readJsonBody: async (req: Request) => req.json(),
}));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: (fn: unknown) => fn }));
vi.mock('@/lib/formula/sync', () => ({ syncCalculatedFields: vi.fn(async () => undefined) }));
vi.mock('@/lib/db/tenant-lock', () => ({ lockTenantRow: vi.fn(async () => undefined) }));
vi.mock('@/lib/cron/sequence-steps', () => ({ cancelOpenEnrollments: vi.fn(async () => 0) }));
vi.mock('@/lib/dev-logger', () => ({ devLogger: { request: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined) }));
vi.mock('@/lib/ai/plan-gate', () => ({ requireAiFeature: vi.fn(async () => null) }));
vi.mock('@/lib/ai/summarize', () => ({ summarizeEntity: H.summarize }));
vi.mock('@/lib/ai/gateway', () => ({
  chat: H.chat,
  GatewayError: class GatewayError extends Error {},
}));

const dialect = new PgDialect();
const render = (w: unknown) => dialect.sqlToQuery(w as SQL);
/** True when some recorded WHERE carries the owner predicate for `table` and the caller. */
const hasOwnerPredicate = (table: string, userId: string) =>
  H.wheres.some((w) => {
    const q = render(w);
    return q.sql.includes(`"${table}"."assigned_to" = $`) && q.sql.includes(`"${table}"."created_by" = $`) && q.params.includes(userId);
  });

const perms = (...p: string[]): Record<string, boolean> => Object.fromEntries(p.map((k) => [k, true]));
const session = (over: Ctx = {}): Ctx => ({
  userId: REP, tenantId: TENANT, isAdmin: false, isSuperAdmin: false, authMethod: 'jwt', ...over,
});
/**
 * The provisioned sales_rep (lib/tenants/provision.ts:100-104): view/create/edit
 * on contacts and deals, tasks view/create/manage, no view_all, no delete, no
 * leads permissions. `ai.use` is added for the summarize cases.
 */
const salesRep = () => session({
  roleSlug: 'sales_rep',
  permissions: perms('contacts.view', 'contacts.create', 'contacts.edit', 'deals.view', 'deals.create', 'deals.edit',
    'tasks.view', 'tasks.create', 'tasks.manage', 'ai.use'),
});
const viewer = () => session({ roleSlug: 'viewer', permissions: perms('contacts.view', 'deals.view', 'leads.view', 'tasks.view') });
const admin = () => session({ roleSlug: 'admin', isAdmin: true, permissions: {} });
const apiKey = (scopes: string[]) => ({
  userId: REP, tenantId: TENANT, roleSlug: 'api', authMethod: 'api_key', isAdmin: false, isSuperAdmin: false,
  // what tryApiKeyAuth builds: the scopes plus their resource permissions (#5415)
  permissions: perms(...scopes, ...scopes.flatMap((s) => {
    const [r, l] = s.split(':');
    return l === 'read' ? [`${r}.view`] : l === 'write' ? [`${r}.view`, `${r}.edit`] : [];
  })),
});
const othersRow = [{ assignedTo: OTHER, createdBy: OTHER }];

const req = (method: string, url: string, body?: unknown) =>
  new NextRequest(`http://localhost${url}`, {
    method,
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const params = { params: Promise.resolve({ id: ROW }) };
type Handler = (r: NextRequest, c?: unknown) => Promise<Response>;

beforeEach(() => {
  H.selects = [];
  H.wheres = [];
  H.updates = [];
  H.inserts = [];
  H.creator = null;
  H.grant = false;
  H.summarize.mockReset();
  H.chat.mockReset();
});

describe('/api/v1 session calls: sales_rep without view_all (finder4 #1)', () => {
  beforeEach(() => { H.ctx = salesRep(); });

  it('GET /api/v1/contacts lists only own records, and the total counts only those', async () => {
    H.selects = [[{ id: ROW, email: 'mine@x.test' }], [{ total: 1 }]];
    const { GET } = await import('@/app/api/v1/contacts/route');
    const res = await (GET as Handler)(req('GET', '/api/v1/contacts?limit=100'));
    expect(res.status).toBe(200);
    expect(H.wheres).toHaveLength(2);
    for (const w of H.wheres) {
      const q = render(w);
      expect(q.sql).toContain('"contacts"."assigned_to" = $');
      expect(q.params).toContain(REP);
    }
  });

  it.each([
    ['leads', 'leads'],
    ['deals', 'deals'],
    ['tasks', 'tasks'],
  ])('GET /api/v1/%s is owner-scoped', async (path, table) => {
    H.selects = [[], [{ total: 0 }]];
    const { GET } = await import(`@/app/api/v1/${path}/route`);
    const res = await (GET as Handler)(req('GET', `/api/v1/${path}`));
    expect(res.status).toBe(200);
    expect(hasOwnerPredicate(table, REP)).toBe(true);
  });

  it("GET /api/v1/contacts/[id] answers 404 for another owner's contact", async () => {
    H.selects = [othersRow, [{ id: ROW, email: 'secret@x.test' }]];
    const { GET } = await import('@/app/api/v1/contacts/[id]/route');
    const res = await (GET as Handler)(req('GET', `/api/v1/contacts/${ROW}`), params);
    expect(res.status).toBe(404);
    expect(JSON.stringify(await res.json())).not.toContain('secret@x.test');
  });

  it("PUT /api/v1/deals/[id] can't take over another rep's deal", async () => {
    H.selects = [othersRow];
    const { PUT } = await import('@/app/api/v1/deals/[id]/route');
    const res = await (PUT as Handler)(req('PUT', `/api/v1/deals/${ROW}`, { assigned_to: REP }), params);
    expect(res.status).toBe(404);
    expect(H.updates).toEqual([]);
  });

  it('PUT /api/v1/deals/[id] on an own deal still works', async () => {
    H.selects = [[{ assignedTo: REP, createdBy: OTHER }]];
    const { PUT } = await import('@/app/api/v1/deals/[id]/route');
    const res = await (PUT as Handler)(req('PUT', `/api/v1/deals/${ROW}`, { title: 'Renamed' }), params);
    expect(res.status).toBe(200);
    expect(H.updates[0]).toMatchObject({ title: 'Renamed' });
  });

  it('a write grant on the record lets the rep update it', async () => {
    H.selects = [othersRow];
    H.grant = true;
    const { PUT } = await import('@/app/api/v1/deals/[id]/route');
    const res = await (PUT as Handler)(req('PUT', `/api/v1/deals/${ROW}`, { title: 'Shared' }), params);
    expect(res.status).toBe(200);
  });

  it.each(['deals', 'contacts', 'leads', 'tasks'])('DELETE /api/v1/%s/[id] needs <entity>.delete (403)', async (path) => {
    const { DELETE } = await import(`@/app/api/v1/${path}/[id]/route`);
    const res = await (DELETE as Handler)(req('DELETE', `/api/v1/${path}/${ROW}`), params);
    expect(res.status).toBe(403);
    expect(H.updates).toEqual([]);
  });

  it("DELETE with contacts.delete still can't remove another owner's contact", async () => {
    H.ctx = session({ roleSlug: 'sales_rep', permissions: perms('contacts.view', 'contacts.delete') });
    H.selects = [othersRow];
    const { DELETE } = await import('@/app/api/v1/contacts/[id]/route');
    const res = await (DELETE as Handler)(req('DELETE', `/api/v1/contacts/${ROW}`), params);
    expect(res.status).toBe(404);
    expect(H.updates).toEqual([]);
  });
});

describe('/api/v1 session calls: a sales_rep keeps full use of their OWN records', () => {
  beforeEach(() => { H.ctx = salesRep(); });

  it('GET /api/v1/contacts returns the own rows the query yields', async () => {
    H.selects = [[{ id: ROW, email: 'mine@x.test' }], [{ total: 1 }]];
    const { GET } = await import('@/app/api/v1/contacts/route');
    const res = await (GET as Handler)(req('GET', '/api/v1/contacts'));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { email: string }[]; pagination: { total: number } };
    expect(body.data.map((r) => r.email)).toEqual(['mine@x.test']);
    expect(body.pagination.total).toBe(1);
  });

  it('GET /api/v1/leads works without any leads permission, as GET /api/tenant/leads does', async () => {
    H.selects = [[{ id: ROW }], [{ total: 1 }]];
    const { GET } = await import('@/app/api/v1/leads/route');
    const res = await (GET as Handler)(req('GET', '/api/v1/leads'));
    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: unknown[] }).data).toHaveLength(1);
  });

  it.each([
    ['assigned to the rep', { assignedTo: REP, createdBy: OTHER }],
    ['created by the rep', { assignedTo: OTHER, createdBy: REP }],
  ])('GET /api/v1/contacts/[id] reads a contact %s', async (_label, owner) => {
    H.selects = [[owner], [{ id: ROW, email: 'mine@x.test' }]];
    const { GET } = await import('@/app/api/v1/contacts/[id]/route');
    const res = await (GET as Handler)(req('GET', `/api/v1/contacts/${ROW}`), params);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: { email: string } }).data.email).toBe('mine@x.test');
  });

  it('GET /api/v1/deals/[id] reads a shared deal through a read grant', async () => {
    H.selects = [othersRow, [{ id: ROW, title: 'Shared' }]];
    H.grant = true;
    const { GET } = await import('@/app/api/v1/deals/[id]/route');
    expect((await (GET as Handler)(req('GET', `/api/v1/deals/${ROW}`), params)).status).toBe(200);
  });

  it('PUT /api/v1/contacts/[id] updates an own contact', async () => {
    H.selects = [[{ assignedTo: REP, createdBy: OTHER }]];
    const { PUT } = await import('@/app/api/v1/contacts/[id]/route');
    const res = await (PUT as Handler)(req('PUT', `/api/v1/contacts/${ROW}`, { first_name: 'Fixed' }), params);
    expect(res.status).toBe(200);
    expect(H.updates[0]).toMatchObject({ firstName: 'Fixed' });
  });

  it('POST /api/v1/contacts and /api/v1/deals create records', async () => {
    const c = await import('@/app/api/v1/contacts/route');
    expect((await (c.POST as Handler)(req('POST', '/api/v1/contacts', { first_name: 'A', last_name: 'B', email: 'a@b.test' }))).status).toBe(201);
    H.selects = [[{ id: '66666666-6666-4666-8666-666666666666' }]];
    const d = await import('@/app/api/v1/deals/route');
    expect((await (d.POST as Handler)(req('POST', '/api/v1/deals', { title: 'New deal' }))).status).toBe(201);
    expect(H.inserts).toHaveLength(2);
  });

  it('DELETE of contacts takes no record grant, matching DELETE /api/tenant/contacts/[id]', async () => {
    H.ctx = session({ roleSlug: 'custom', permissions: perms('contacts.view', 'contacts.delete') });
    H.selects = [othersRow];
    H.grant = true;
    const { DELETE } = await import('@/app/api/v1/contacts/[id]/route');
    expect((await (DELETE as Handler)(req('DELETE', `/api/v1/contacts/${ROW}`), params)).status).toBe(404);
    H.selects = [[{ assignedTo: REP, createdBy: OTHER }]];
    expect((await (DELETE as Handler)(req('DELETE', `/api/v1/contacts/${ROW}`), params)).status).toBe(200);
  });
});

describe('/api/v1 session calls: viewer cannot write (finder4 #1)', () => {
  beforeEach(() => { H.ctx = viewer(); });

  it.each([
    ['POST', '/api/v1/contacts', 'contacts/route', { first_name: 'A', last_name: 'B', email: 'a@b.test' }],
    ['POST', '/api/v1/deals', 'deals/route', { title: 'D' }],
    ['PUT', `/api/v1/leads/${ROW}`, 'leads/[id]/route', { first_name: 'X' }],
    ['PUT', `/api/v1/contacts/${ROW}`, 'contacts/[id]/route', { first_name: 'X' }],
    ['DELETE', `/api/v1/tasks/${ROW}`, 'tasks/[id]/route', undefined],
  ])('%s %s answers 403 and writes nothing', async (method, url, mod, body) => {
    const m = (await import(`@/app/api/v1/${mod}`)) as Record<string, Handler>;
    const res = await m[method]!(req(method, url, body), params);
    expect(res.status).toBe(403);
    expect(H.updates).toEqual([]);
    expect(H.inserts).toEqual([]);
  });
});

describe('/api/v1: admins, view_all and API keys', () => {
  it('an admin lists the whole workspace and deletes any deal', async () => {
    H.ctx = admin();
    H.selects = [[], [{ total: 0 }]];
    const list = await import('@/app/api/v1/deals/route');
    expect((await (list.GET as Handler)(req('GET', '/api/v1/deals'))).status).toBe(200);
    expect(hasOwnerPredicate('deals', REP)).toBe(false);

    const one = await import('@/app/api/v1/deals/[id]/route');
    const res = await (one.DELETE as Handler)(req('DELETE', `/api/v1/deals/${ROW}`), params);
    expect(res.status).toBe(200);
    expect(H.updates[0]).toHaveProperty('deletedAt');
  });

  it("a view_all role reads and edits another owner's contact", async () => {
    H.ctx = session({ roleSlug: 'manager', permissions: perms('contacts.view', 'contacts.edit', 'contacts.view_all') });
    H.selects = [[{ id: ROW, email: 'x@y.test' }]];
    const { GET, PUT } = await import('@/app/api/v1/contacts/[id]/route');
    expect((await (GET as Handler)(req('GET', `/api/v1/contacts/${ROW}`), params)).status).toBe(200);
    expect((await (PUT as Handler)(req('PUT', `/api/v1/contacts/${ROW}`, { first_name: 'Y' }), params)).status).toBe(200);
  });

  it("an API key minted by a sales rep sees only the rep's records (it can't out-rank its creator)", async () => {
    H.ctx = apiKey(['contacts:read']);
    H.creator = { roleSlug: 'sales_rep', isAdmin: false, permissions: perms('contacts.view') };
    H.selects = [[], [{ total: 0 }]];
    const { GET } = await import('@/app/api/v1/contacts/route');
    expect((await (GET as Handler)(req('GET', '/api/v1/contacts'))).status).toBe(200);
    expect(hasOwnerPredicate('contacts', REP)).toBe(true);
  });

  it("an admin's API key keeps workspace-wide reads", async () => {
    H.ctx = apiKey(['contacts:read']);
    H.creator = { roleSlug: 'admin', isAdmin: true, permissions: {} };
    H.selects = [[], [{ total: 0 }]];
    const { GET } = await import('@/app/api/v1/contacts/route');
    expect((await (GET as Handler)(req('GET', '/api/v1/contacts'))).status).toBe(200);
    expect(hasOwnerPredicate('contacts', REP)).toBe(false);
  });

  it("a deals:write key can't delete when its creator's role has no deals.delete", async () => {
    H.ctx = apiKey(['deals:write']);
    H.creator = { roleSlug: 'sales_rep', isAdmin: false, permissions: perms('deals.view', 'deals.edit') };
    const { DELETE } = await import('@/app/api/v1/deals/[id]/route');
    expect((await (DELETE as Handler)(req('DELETE', `/api/v1/deals/${ROW}`), params)).status).toBe(403);
    expect(H.updates).toEqual([]);
  });

  it('the key scope check still runs first', async () => {
    H.ctx = apiKey(['contacts:read']);
    H.creator = { roleSlug: 'admin', isAdmin: true, permissions: {} };
    const { DELETE } = await import('@/app/api/v1/deals/[id]/route');
    const res = await (DELETE as Handler)(req('DELETE', `/api/v1/deals/${ROW}`), params);
    expect(res.status).toBe(403);
    expect(((await res.json()) as { code: string }).code).toBe('API_KEY_SCOPE_DENIED');
  });
});

async function mcpCall(name: string, args: Record<string, unknown>) {
  const { handleMcpHttpRequest } = await import('@/lib/mcp/server');
  const res = await handleMcpHttpRequest(
    req('POST', '/api/v1/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    H.ctx as never,
  );
  const body = (await res.json()) as { result: { content: [{ text: string }]; isError?: boolean } };
  return body.result;
}

describe('MCP tools are owner-scoped (finder4 #2)', () => {
  it.each([
    ['crm_contacts_list', 'contacts'],
    ['crm_leads_list', 'leads'],
    ['crm_deals_list', 'deals'],
    ['crm_tasks_list', 'tasks'],
  ])('%s for a sales_rep filters to own records', async (tool, table) => {
    H.ctx = salesRep();
    // the MCP permission map has always required leads.view for crm_leads_list
    (H.ctx.permissions as Record<string, boolean>)['leads.view'] = true;
    const result = await mcpCall(tool, { limit: 50 });
    expect(result.isError).toBeUndefined();
    expect(hasOwnerPredicate(table, REP)).toBe(true);
  });

  it('crm_deals_list for an admin is workspace-wide', async () => {
    H.ctx = admin();
    const result = await mcpCall('crm_deals_list', { limit: 50 });
    expect(result.isError).toBeUndefined();
    expect(hasOwnerPredicate('deals', REP)).toBe(false);
  });

  it("crm_ai_summarize refuses another owner's contact and never reaches the model", async () => {
    H.ctx = salesRep();
    H.selects = [othersRow, [{ id: ROW, firstName: 'Secret', email: 'secret@x.test' }]];
    const result = await mcpCall('crm_ai_summarize', { entity_type: 'contact', entity_id: ROW });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('not found');
    expect(result.content[0].text).not.toContain('secret@x.test');
    expect(H.chat).not.toHaveBeenCalled();
  });

  it('crm_ai_summarize on a deal needs deals.view', async () => {
    H.ctx = session({ roleSlug: 'custom', permissions: perms('ai.use') });
    const result = await mcpCall('crm_ai_summarize', { entity_type: 'deal', entity_id: ROW });
    expect(result.isError).toBe(true);
    expect(H.chat).not.toHaveBeenCalled();
  });

  it('crm_ai_summarize summarizes an own contact', async () => {
    H.ctx = salesRep();
    H.selects = [[{ assignedTo: REP, createdBy: OTHER }], [{ id: ROW, firstName: 'Ada', lastName: 'L', email: 'a@x.test' }]];
    H.chat.mockResolvedValue({ text: 'Ada summary', model: 'm' });
    const result = await mcpCall('crm_ai_summarize', { entity_type: 'contact', entity_id: ROW });
    expect(JSON.parse(result.content[0].text)).toMatchObject({ ai: true, summary: 'Ada summary' });
  });
});

describe('POST /api/tenant/ai/summarize checks the record (finder4 #2)', () => {
  const call = async (body: Record<string, unknown>) => {
    const { POST } = await import('@/app/api/tenant/ai/summarize/route');
    return (POST as Handler)(req('POST', '/api/tenant/ai/summarize', body));
  };

  it("answers 404 for another owner's contact without calling the model", async () => {
    H.ctx = salesRep();
    H.selects = [othersRow];
    const res = await call({ entity_type: 'contact', entity_id: ROW });
    expect(res.status).toBe(404);
    expect(H.summarize).not.toHaveBeenCalled();
  });

  it('answers 404 for a record that does not exist', async () => {
    H.ctx = admin();
    H.selects = [[]];
    const res = await call({ entity_type: 'deal', entity_id: ROW });
    expect(res.status).toBe(404);
    expect(H.summarize).not.toHaveBeenCalled();
  });

  it('answers 403 without the entity view permission', async () => {
    H.ctx = session({ roleSlug: 'custom', permissions: perms('ai.use') });
    const res = await call({ entity_type: 'deal', entity_id: ROW });
    expect(res.status).toBe(403);
    expect(H.summarize).not.toHaveBeenCalled();
  });

  it('summarizes an own record and passes the caller for field rules', async () => {
    H.ctx = salesRep();
    H.selects = [[{ assignedTo: REP, createdBy: null }]];
    H.summarize.mockResolvedValue({ summary: 'ok' });
    const res = await call({ entity_type: 'contact', entity_id: ROW });
    expect(res.status).toBe(200);
    expect(H.summarize).toHaveBeenCalledWith(TENANT, REP, 'contact', ROW, undefined, H.ctx);
  });

  it("an admin summarizes anyone's deal", async () => {
    H.ctx = admin();
    H.selects = [othersRow];
    H.summarize.mockResolvedValue({ summary: 'ok' });
    expect((await call({ entity_type: 'deal', entity_id: ROW })).status).toBe(200);
  });
});
