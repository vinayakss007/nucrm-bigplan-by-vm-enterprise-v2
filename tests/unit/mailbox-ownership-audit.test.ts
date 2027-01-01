/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Only the member who connected the mailbox, or an admin, can replace or
 * disconnect it (finder4 #5).
 *
 * The mailbox is one `integrations` row per tenant and type. Any
 * `contacts.email` member could start a connect and the callback overwrote the
 * row's tokens, or could disconnect it. The connect start, the callback save
 * and the disconnect now refuse a non-admin when another member's mailbox is
 * active. `config.connectedBy` records the owner; rows without it (connected
 * before this fix) can be managed by admins only.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import type { AuthContext } from '@/lib/auth/middleware';

const TENANT = '11111111-1111-4111-8111-111111111111';
const ME = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ROW = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

const h = vi.hoisted(() => ({
  ctx: null as unknown,
  /** What the route's getMailboxIntegration returns. */
  mailbox: null as unknown,
  /** What saveMailboxIntegration's existing-row lookup returns. */
  existing: [] as unknown[],
  updates: [] as unknown[],
  inserts: [] as unknown[],
  disconnected: 0,
}));

vi.mock('@/lib/db', () => ({
  withTenantDb: async (_t: string, _u: string, fn: (tx: unknown) => unknown) => {
    const chain = (result: () => unknown) => {
      const b: Record<string, unknown> = {};
      for (const m of ['from', 'where', 'orderBy', 'limit']) b[m] = () => b;
      b.then = (ok: (v: unknown) => unknown) => Promise.resolve(result()).then(ok);
      return b;
    };
    const tx = {
      select: () => chain(() => h.existing),
      update: () => ({ set: (v: unknown) => { h.updates.push(v); return chain(() => []); } }),
      insert: () => ({ values: (v: unknown) => { h.inserts.push(v); return chain(() => []); } }),
    };
    return fn(tx);
  },
}));
vi.mock('@/lib/auth/middleware', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth/middleware')>('@/lib/auth/middleware');
  return { ...actual, requireAuth: async () => h.ctx };
});
vi.mock('@/lib/email-sync/google', () => ({
  isGmailConfigured: () => true,
  getGmailAuthUrl: (state: string) => `https://accounts.google.test/?state=${state}`,
}));
vi.mock('@/lib/calendar-sync/state', () => ({ signOAuthState: () => 'signed-state' }));
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: async () => null }));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: <T>(fn: T) => fn }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(() => Promise.resolve()) }));

const service = await import('@/lib/email-sync/service');
vi.spyOn(service, 'getMailboxIntegration').mockImplementation(async () => h.mailbox as never);
vi.spyOn(service, 'disconnectMailbox').mockImplementation(async () => { h.disconnected += 1; });
const route = await import('@/app/api/tenant/email-sync/route');
const { MAILBOX_OWNED_BY_OTHER } = await import('@/lib/email-sync/access');

function role(extra: Partial<AuthContext> = {}): AuthContext {
  return {
    userId: ME, tenantId: TENANT, isAdmin: false, isSuperAdmin: false, roleSlug: 'sales_rep',
    permissions: { 'contacts.view': true, 'contacts.email': true }, ...extra,
  } as unknown as AuthContext;
}
const mailboxOf = (connectedBy?: string) => ({
  id: ROW, isActive: true, config: { emailAddress: 'boss@acme.test', ...(connectedBy ? { connectedBy } : {}) },
});

const start = () => (route.GET as (r: NextRequest) => Promise<Response>)(
  new NextRequest(new URL('http://localhost/api/tenant/email-sync?provider=gmail')),
);
const post = (action: string) => (route.POST as (r: NextRequest) => Promise<Response>)(
  new NextRequest(new URL('http://localhost/api/tenant/email-sync'), {
    method: 'POST', body: JSON.stringify({ action }), headers: { 'content-type': 'application/json' },
  }),
);

beforeEach(() => {
  h.ctx = role();
  h.mailbox = null;
  h.existing = [];
  h.updates = [];
  h.inserts = [];
  h.disconnected = 0;
});

describe('starting a connection (GET /api/tenant/email-sync)', () => {
  it('works when no mailbox is connected', async () => {
    expect((await start()).status).toBe(200);
  });

  it("is refused with a clear 403 when another member's mailbox is connected", async () => {
    h.mailbox = mailboxOf(OTHER);
    const res = await start();
    expect(res.status).toBe(403);
    expect(JSON.stringify(await res.json())).toContain(MAILBOX_OWNED_BY_OTHER);
  });

  it('the owner may reconnect and an admin may replace it', async () => {
    h.mailbox = mailboxOf(ME);
    expect((await start()).status).toBe(200);
    h.mailbox = mailboxOf(OTHER);
    h.ctx = role({ isAdmin: true, roleSlug: 'admin' });
    expect((await start()).status).toBe(200);
  });

  it('a pre-fix mailbox with no recorded owner is replaceable by admins only', async () => {
    h.mailbox = mailboxOf();
    expect((await start()).status).toBe(403);
    h.ctx = role({ isAdmin: true, roleSlug: 'admin' });
    expect((await start()).status).toBe(200);
  });
});

describe('disconnect and status (POST /api/tenant/email-sync)', () => {
  it("a member cannot disconnect another member's mailbox", async () => {
    h.mailbox = mailboxOf(OTHER);
    expect((await post('disconnect')).status).toBe(403);
    expect(h.disconnected).toBe(0);
  });

  it('the owner and an admin can disconnect', async () => {
    h.mailbox = mailboxOf(ME);
    expect((await post('disconnect')).status).toBe(200);
    h.mailbox = mailboxOf(OTHER);
    h.ctx = role({ isAdmin: true });
    expect((await post('disconnect')).status).toBe(200);
    expect(h.disconnected).toBe(2);
  });

  it('status tells the page whether the caller connected it and may manage it', async () => {
    h.mailbox = mailboxOf(OTHER);
    expect(await (await post('status')).json()).toMatchObject({ connected: true, connectedByYou: false, canManage: false });
    h.mailbox = mailboxOf(ME);
    expect(await (await post('status')).json()).toMatchObject({ connected: true, connectedByYou: true, canManage: true });
  });
});

describe('saveMailboxIntegration (the OAuth callback save)', () => {
  const save = (isAdmin: boolean) => service.saveMailboxIntegration(
    TENANT, ME, 'gmail', 'Gmail', { accessToken: 'a', refreshToken: 'r', emailAddress: 'me@acme.test' } as never, { isAdmin },
  );

  it('a new mailbox records the connecting member', async () => {
    expect(await save(false)).toBe('saved');
    expect(h.inserts).toHaveLength(1);
    expect(h.inserts[0]).toMatchObject({ userId: ME, config: { connectedBy: ME, emailAddress: 'me@acme.test' } });
  });

  it("refuses to overwrite another member's active mailbox, and writes nothing", async () => {
    h.existing = [mailboxOf(OTHER)];
    expect(await save(false)).toBe('forbidden');
    expect(h.updates).toHaveLength(0);
    expect(h.inserts).toHaveLength(0);
  });

  it('the same member reconnecting updates their row in place', async () => {
    h.existing = [mailboxOf(ME)];
    expect(await save(false)).toBe('saved');
    expect(h.updates).toEqual([expect.objectContaining({ isActive: true, config: expect.objectContaining({ connectedBy: ME }) })]);
    expect(h.inserts).toHaveLength(0);
  });

  it("an admin replacing someone's mailbox retires the old row, so its threads stay with the old owner", async () => {
    h.existing = [mailboxOf(OTHER)];
    expect(await save(true)).toBe('saved');
    expect(h.updates).toEqual([expect.objectContaining({ isActive: false, deletedAt: expect.any(Date) })]);
    expect(h.inserts[0]).toMatchObject({ config: { connectedBy: ME } });
  });

  it('a legacy row is refused for members and replaced for admins', async () => {
    h.existing = [mailboxOf()];
    expect(await save(false)).toBe('forbidden');
    expect(await save(true)).toBe('saved');
  });
});
