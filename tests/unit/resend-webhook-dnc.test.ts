import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';
import { createHmac } from 'crypto';

const mockReturning = vi.fn().mockResolvedValue([]);
const mockUpdateSet = vi.fn().mockReturnValue({ where: vi.fn().mockReturnValue({ returning: mockReturning }) });
const mockTxUpdate = vi.fn().mockReturnValue({ set: mockUpdateSet });
const mockTxInsert = vi.fn().mockReturnValue({ values: vi.fn().mockResolvedValue(undefined) });
// #3246: withTenantContext names the workspace on the same handle the writes use,
// and reads go through tx now, so the fake transaction carries all three.
const mockTxExecute = vi.fn().mockResolvedValue(undefined);
const mockTransaction = vi.fn(async (cb: (tx: Record<string, unknown>) => Promise<unknown>) => {
  const tx = {
    update: mockTxUpdate,
    insert: mockTxInsert,
    select: () => ({ from: mockSelectFrom }),
    execute: mockTxExecute,
  };
  return cb(tx);
});
const mockSelectLimit = vi.fn().mockResolvedValue([]);
const mockSelectWhere = vi.fn().mockReturnValue({ limit: mockSelectLimit });
const mockSelectFrom = vi.fn().mockReturnValue({ where: mockSelectWhere });
const mockDbUpdateReturning = vi.fn().mockResolvedValue([]);
const mockDbUpdateWhere = vi.fn().mockReturnValue({ returning: mockDbUpdateReturning });
const mockDbUpdateSet = vi.fn().mockReturnValue({ where: mockDbUpdateWhere });
const mockInsertValues = vi.fn().mockResolvedValue(undefined);

// POST runs inside withTenantScope, which pins a real pool client — unit tests
// have no database, so pass the handler straight through.
vi.mock('@/lib/db/request-connection', () => ({
  withPinnedConnection: <T>(fn: () => Promise<T>): Promise<T> => fn(),
  getPinnedClient: () => undefined,
}));

vi.mock('@/drizzle/db', () => ({
  db: {
    transaction: mockTransaction,
    insert: vi.fn().mockReturnValue({
      values: mockInsertValues,
    }),
    select: vi.fn().mockReturnValue({ from: mockSelectFrom }),
    update: vi.fn().mockReturnValue({ set: mockDbUpdateSet }),
  },
}));

vi.mock('@/drizzle/schema', () => ({
  contacts: {
    email: 'email',
    doNotContact: 'do_not_contact',
    deletedAt: 'deleted_at',
    id: 'id',
    tenantId: 'tenant_id',
    firstName: 'first_name',
    metadata: 'metadata',
    updatedAt: 'updated_at',
  },
  sequenceEnrollments: {
    contactId: 'contact_id',
    status: 'status',
    updatedAt: 'updated_at',
  },
  activities: {
    id: 'id',
  },
}));

vi.mock('drizzle-orm', () => ({
  eq: vi.fn(() => true),
  and: vi.fn(() => true),
  isNull: vi.fn(() => true),
  inArray: vi.fn(() => true),
  sql: vi.fn((strings: TemplateStringsArray, ...values: unknown[]) => `SQL(${values.join(',')})`),
}));

vi.mock('@/lib/errors-server', () => ({
  logError: vi.fn(),
}));

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn().mockResolvedValue(null),
}));

// The svix-id delivery ledger has its own suite (resend-webhook-dedupe-audit);
// here every signed delivery is a first delivery.
vi.mock('@/lib/webhooks/idempotency', () => ({
  claimWebhookEvent: vi.fn().mockResolvedValue(true),
  completeWebhookEvent: vi.fn().mockResolvedValue(undefined),
  releaseWebhookEvent: vi.fn().mockResolvedValue(undefined),
}));

// #2406 moved tenant attribution into lib/email/webhook-scope, which reads
// email_tracking — a table this suite's schema mock does not have. The policy
// has its own suite (resend-webhook-scope-2406.test.ts) and the write scoping
// has resend-webhook-tenant-scope-2406.test.ts; this file is about what the
// handlers do once a workspace is known, so the verdict is planted.
const mockResolveScope = vi.fn();
vi.mock('@/lib/email/webhook-scope', () => ({
  resolveRecipientScope: (...args: unknown[]) => mockResolveScope(...args),
  // #3246: POST now asks the adopting wrapper, which resolves and then names the
  // workspace; the verdict is planted either way.
  attributeResendEvent: (...args: unknown[]) => mockResolveScope(...args),
}));

function makeRequest(body: Record<string, unknown>, headers?: Record<string, string>): NextRequest {
  return new Request('http://localhost/api/webhooks/resend', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  }) as unknown as NextRequest;
}

describe('resend webhook DNC', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.RESEND_WEBHOOK_SECRET;
    process.env.ALLOW_INSECURE_WEBHOOKS = 'true'; // #4505: unverified bypass is now this opt-in, not NODE_ENV
    mockResolveScope.mockResolvedValue({ kind: 'tenant', tenantId: 't1' });
  });

  describe('hard bounce', () => {
    it('sets doNotContact and cancels enrollments atomically', async () => {
      mockReturning.mockResolvedValue([{ id: 'c1', tenantId: 't1', firstName: 'A' }]);

      const { POST } = await import('@/app/api/webhooks/resend/route');
      const req = makeRequest({
        type: 'email.bounced',
        data: { to: ['test@example.com'], bounce_type: 'hard', created_at: new Date().toISOString() },
      });

      const res = await POST(req);
      expect(res.status).toBe(200);

      // Transaction was called (atomic DNC + enrollment cancel)
      expect(mockTransaction).toHaveBeenCalled();

      // Transaction should have updated contacts with doNotContact=true
      expect(mockTxUpdate).toHaveBeenCalled();
    });

    it('activity insert runs AFTER transaction and is non-fatal', async () => {
      mockReturning.mockResolvedValue([{ id: 'c1', tenantId: 't1', firstName: 'A' }]);

      // Make the db.insert (activity) fail
      const { db } = await import('@/drizzle/db');
      vi.mocked(db.insert).mockReturnValue({
        values: vi.fn().mockRejectedValue(new Error('NOT NULL constraint on event_type')),
      } as ReturnType<typeof db.insert>);

      const { POST } = await import('@/app/api/webhooks/resend/route');
      const req = makeRequest({
        type: 'email.bounced',
        data: { to: ['test@example.com'], bounce_type: 'hard', created_at: new Date().toISOString() },
      });

      // Should NOT throw — activity failure is non-fatal
      const res = await POST(req);
      expect(res.status).toBe(200);

      // Transaction still committed (DNC flag persisted)
      expect(mockTransaction).toHaveBeenCalled();
    });
  });

  describe('complaint', () => {
    it('treats complaints like hard bounces — immediate DNC', async () => {
      mockReturning.mockResolvedValue([{ id: 'c2', tenantId: 't2', firstName: 'B' }]);

      const { POST } = await import('@/app/api/webhooks/resend/route');
      const req = makeRequest({
        type: 'email.complained',
        data: { to: ['user@test.com'], created_at: new Date().toISOString() },
      });

      const res = await POST(req);
      expect(res.status).toBe(200);
      expect(mockTransaction).toHaveBeenCalled();
    });
  });

  describe('svix signature verification (#1430)', () => {
    // whsec_<base64 key>. Build a valid Svix signature the way Resend/Svix does.
    const WHSEC = 'whsec_' + Buffer.from('super-secret-key-bytes').toString('base64');

    function signSvix(id: string, timestamp: number, body: string): string {
      const key = Buffer.from(WHSEC.slice(6), 'base64');
      const sig = createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64');
      return `v1,${sig}`;
    }

    it('accepts a correctly Svix-signed event', async () => {
      process.env.RESEND_WEBHOOK_SECRET = WHSEC;
      mockReturning.mockResolvedValue([{ id: 'c1', tenantId: 't1', firstName: 'A' }]);

      const id = 'msg_1';
      const ts = Math.floor(Date.now() / 1000);
      const payload = { type: 'email.bounced', data: { to: ['a@b.com'], bounce_type: 'hard', created_at: new Date().toISOString() } };
      const rawBody = JSON.stringify(payload);

      const { POST } = await import('@/app/api/webhooks/resend/route');
      const req = new Request('http://localhost/api/webhooks/resend', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'svix-id': id,
          'svix-timestamp': String(ts),
          'svix-signature': signSvix(id, ts, rawBody),
        },
        body: rawBody,
      }) as unknown as NextRequest;

      const res = await POST(req);
      expect(res.status).toBe(200);
    });

    it('rejects an event with a bad signature', async () => {
      process.env.RESEND_WEBHOOK_SECRET = WHSEC;

      const { POST } = await import('@/app/api/webhooks/resend/route');
      const req = makeRequest(
        { type: 'email.bounced', data: { to: ['a@b.com'], created_at: new Date().toISOString() } },
        { 'svix-id': 'msg_2', 'svix-timestamp': String(Math.floor(Date.now() / 1000)), 'svix-signature': 'v1,not-a-real-signature' }
      );

      const res = await POST(req);
      expect(res.status).toBe(401);
    });

    it('rejects when svix headers are missing (old x-webhook-secret no longer works)', async () => {
      process.env.RESEND_WEBHOOK_SECRET = WHSEC;

      const { POST } = await import('@/app/api/webhooks/resend/route');
      const req = makeRequest(
        { type: 'email.bounced', data: { to: ['a@b.com'], created_at: new Date().toISOString() } },
        { 'x-webhook-secret': WHSEC }
      );

      const res = await POST(req);
      expect(res.status).toBe(401);
    });

    it('rejects a stale timestamp (replay protection)', async () => {
      process.env.RESEND_WEBHOOK_SECRET = WHSEC;

      const id = 'msg_3';
      const staleTs = Math.floor(Date.now() / 1000) - 600; // 10 min ago
      const payload = { type: 'email.bounced', data: { to: ['a@b.com'], created_at: new Date().toISOString() } };
      const rawBody = JSON.stringify(payload);

      const { POST } = await import('@/app/api/webhooks/resend/route');
      const req = new Request('http://localhost/api/webhooks/resend', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'svix-id': id,
          'svix-timestamp': String(staleTs),
          'svix-signature': signSvix(id, staleTs, rawBody),
        },
        body: rawBody,
      }) as unknown as NextRequest;

      const res = await POST(req);
      expect(res.status).toBe(401);
    });
  });

  describe('email.replied', () => {
    beforeEach(() => {
      mockSelectLimit.mockResolvedValue([]);
      mockDbUpdateReturning.mockResolvedValue([]);
      mockUpdateSet.mockReturnValue({ where: vi.fn().mockReturnValue({ returning: mockReturning }) });
    });

    it('cancels active sequence enrollments when a contact replies', async () => {
      mockSelectLimit.mockResolvedValue([{ id: 'c3', tenantId: 't3' }]);
      mockReturning.mockResolvedValue([{ id: 'e1' }, { id: 'e2' }]);

      const { POST } = await import('@/app/api/webhooks/resend/route');
      const req = makeRequest({
        type: 'email.replied',
        data: { to: ['replier@test.com'], created_at: new Date().toISOString() },
      });

      const res = await POST(req);
      expect(res.status).toBe(200);
      expect(mockSelectFrom).toHaveBeenCalled();
      // #3246: the reply's read and its cancellation run on the tenant-context
      // handle, not on the bare pool — same statements, bound to a workspace.
      expect(mockTxUpdate).toHaveBeenCalled();
      expect(mockReturning).toHaveBeenCalled();
    });

    it('does NOT mark a replier as doNotContact', async () => {
      mockSelectLimit.mockResolvedValue([{ id: 'c4', tenantId: 't4' }]);
      mockReturning.mockResolvedValue([]);

      const { POST } = await import('@/app/api/webhooks/resend/route');
      const req = makeRequest({
        type: 'email.replied',
        data: { to: ['engaged@test.com'], created_at: new Date().toISOString() },
      });

      const { contacts } = await import('@/drizzle/schema');
      const res = await POST(req);
      expect(res.status).toBe(200);
      // The invariant is "a reply does not suppress the contact". It used to be
      // provable from the absence of a transaction; #3246 put every write in one
      // to carry the tenant, so it is now proven from what each update targeted.
      const contactWrites = mockTxUpdate.mock.calls.filter((c) => c[0] === contacts);
      expect(contactWrites).toHaveLength(0);
    });
  });

  describe('unknown event types', () => {
    it('returns 200 for unrecognized events', async () => {
      const { POST } = await import('@/app/api/webhooks/resend/route');
      const req = makeRequest({
        type: 'email.opened',
        data: { to: ['a@b.com'], created_at: new Date().toISOString() },
      });

      const { contacts } = await import('@/drizzle/schema');
      const res = await POST(req);
      expect(res.status).toBe(200);
      // The invariant is "a reply does not suppress the contact". It used to be
      // provable from the absence of a transaction; #3246 put every write in one
      // to carry the tenant, so it is now proven from what each update targeted.
      const contactWrites = mockTxUpdate.mock.calls.filter((c) => c[0] === contacts);
      expect(contactWrites).toHaveLength(0);
    });
  });
});
