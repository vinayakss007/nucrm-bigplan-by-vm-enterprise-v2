/**
 * #1640: Stripe subscription webhook tenant-resolution fallback.
 *
 * `customer.subscription.updated` / `.deleted` used to require
 * `metadata.tenant_id` and silently `return` when it was absent. Stripe does
 * not echo that metadata onto every subscription event, so genuine status
 * transitions and cancellations were being dropped — a revenue/entitlement
 * integrity bug.
 *
 * These tests drive the exported POST handler (the handlers themselves are not
 * exported) and assert three behaviours for BOTH event types:
 *   (a) metadata.tenant_id present            -> resolves and applies
 *   (b) no metadata, customer maps to a tenant -> resolves via customer and applies
 *   (c) no metadata, customer is unmappable    -> no-op (no throw, no write)
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── Mock DB: record tenant update().set() payloads, support the #1908 ledger. ──
const m = vi.hoisted(() => {
  const tenantTable = {
    id: 'tenants.id',
    stripeCustomerId: 'tenants.stripe_customer_id',
    status: 'tenants.status',
  };
  // #1908: lib/webhooks/idempotency.ts claims a webhook_events row before the
  // handler runs and completes/releases it afterwards, so the schema mock has to
  // expose that table and the db mock the insert/update/delete chain it uses.
  const webhookEventsTable = {
    id: 'webhookEvents.id',
    provider: 'webhookEvents.provider',
    eventId: 'webhookEvents.event_id',
    status: 'webhookEvents.status',
    createdAt: 'webhookEvents.created_at',
    processedAt: 'webhookEvents.processed_at',
  };
  const subscriptionsTable = {
    id: 'subscriptions.id',
    tenantId: 'subscriptions.tenant_id',
    stripeSubscriptionId: 'subscriptions.stripe_subscription_id',
    metadata: 'subscriptions.metadata',
    createdAt: 'subscriptions.created_at',
  };
  const updateSet = vi.fn();
  const whereAfterUpdate = vi.fn();
  // finder3 #2: the handlers lock the tenant row and read its subscriptions row (none yet).
  const selectChain: Record<string, unknown> = {};
  for (const k of ['from', 'where', 'for', 'orderBy', 'limit']) selectChain[k] = () => selectChain;
  selectChain['then'] = (resolve: (rows: unknown[]) => unknown) => Promise.resolve([]).then(resolve);
  // Tenant returned by db.query.tenants.findFirst for the *customer-id* lookup.
  let customerLookupTenant: { id: string } | null = null;
  // Tenant returned for the terminal-status guard lookup in updated().
  let statusLookupTenant: { status: string } | null = null;

  const db: Record<string, unknown> = {
    execute: vi.fn().mockResolvedValue({ rows: [] }),
    select: vi.fn(() => selectChain),
    transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(db)),
    // The claim wins: a returned row means this delivery is the one that processes.
    insert: vi.fn(() => ({
      values: () => ({
        onConflictDoNothing: () => ({ returning: async () => [{ id: 'webhook-event-1' }] }),
      }),
    })),
    // Ledger release path (handler failure) — the lock tests exercise this.
    delete: vi.fn(() => ({ where: async () => ({ rowCount: 1 }) })),
    // Table-aware: the ledger also calls update().set().where() to mark an event
    // processed, so only writes against `tenants` count as tenant updates.
    update: vi.fn((table: unknown) => ({
      set: (values: unknown) => ({
        where: (pred: unknown) => {
          if (table === tenantTable) {
            updateSet(values);
            whereAfterUpdate(pred);
          }
          return Promise.resolve({ rowCount: 1 });
        },
      }),
    })),
    query: {
      tenants: {
        findFirst: vi.fn((args: { columns?: Record<string, boolean> }) => {
          // The terminal-status guard asks for { status: true }; the
          // customer-id fallback asks for { id: true }.
          if (args?.columns?.status) return Promise.resolve(statusLookupTenant);
          return Promise.resolve(customerLookupTenant);
        }),
      },
    },
  };

  return {
    db,
    tenantTable,
    webhookEventsTable,
    subscriptionsTable,
    updateSet,
    whereAfterUpdate,
    setCustomerLookupTenant: (t: { id: string } | null) => { customerLookupTenant = t; },
    setStatusLookupTenant: (t: { status: string } | null) => { statusLookupTenant = t; },
  };
});

// verifyWebhookSignature just echoes the parsed body as the event.
const verifyWebhookSignature = vi.fn(async (body: string) => JSON.parse(body));

vi.mock('@/drizzle/db', () => ({ db: m.db }));
vi.mock('@/drizzle/schema', () => ({
  tenants: m.tenantTable,
  webhookEvents: m.webhookEventsTable,
  subscriptions: m.subscriptionsTable,
  plans: { id: 'plans.id' },
}));
vi.mock('drizzle-orm', async (importOriginal) => ({
  ...await importOriginal<typeof import('drizzle-orm')>(),
  eq: vi.fn((a: unknown, b: unknown) => ({ eq: [a, b] })),
  // Used by the #1908 ledger's claim-steal / completion predicates.
  and: vi.fn((...conditions: unknown[]) => ({ and: conditions })),
  lt: vi.fn((a: unknown, b: unknown) => ({ lt: [a, b] })),
}));
vi.mock('@/lib/stripe', () => ({
  isStripeConfigured: () => true,
  verifyWebhookSignature: (...args: unknown[]) => verifyWebhookSignature(args[0] as string),
  StripeError: class StripeError extends Error {},
}));
const releaseLock = vi.fn(async () => undefined);
vi.mock('@/lib/cache/index', () => ({
  acquireLock: vi.fn(async () => ({ acquired: true, value: 'lock-val' })),
  releaseLock: (...args: unknown[]) => releaseLock(...args),
}));
vi.mock('@/lib/api-error', () => ({
  apiError: (_e: unknown, msg: string, status: number) =>
    new Response(JSON.stringify({ error: msg }), { status }),
}));
vi.mock('@/lib/telegram-admin', () => ({ sendAdminTelegram: vi.fn(async () => undefined) }));
vi.mock('@/lib/webhooks', () => ({ fireWebhooks: vi.fn(async () => undefined) }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn() }));

import { POST } from '@/app/api/webhooks/stripe/route';

const CUSTOMER = 'cus_mapped_123';
// #3403: both ids are uuids now, because the callback validates the shape before it opens a
// context — `tenants.id` is a uuid, and a payload value that is not one names no workspace.
const RESOLVED_TENANT = '20000000-0000-4000-8000-000000000002';
const METADATA_TENANT = '30000000-0000-4000-8000-000000000003';

function makeRequest(event: unknown) {
  const body = JSON.stringify(event);
  return {
    headers: { get: (h: string) => (h === 'stripe-signature' ? 't=1,v1=sig' : null) },
    text: async () => body,
  };
}

function updatedEvent(over: Record<string, unknown> = {}) {
  return {
    id: `evt_${Math.random().toString(36).slice(2)}`,
    type: 'customer.subscription.updated',
    data: { object: { id: 'sub_1640', status: 'active', items: { data: [] }, ...over } },
  };
}

function deletedEvent(over: Record<string, unknown> = {}) {
  return {
    id: `evt_${Math.random().toString(36).slice(2)}`,
    type: 'customer.subscription.deleted',
    data: { object: { id: 'sub_1640', status: 'canceled', items: { data: [] }, ...over } },
  };
}

/** id in the where predicate of the update() call, if any. */
function lastUpdateTargetId(): unknown {
  const pred = m.whereAfterUpdate.mock.calls.at(-1)?.[0] as { eq?: unknown[] } | undefined;
  return pred?.eq?.[1];
}

beforeEach(() => {
  vi.clearAllMocks();
  m.setCustomerLookupTenant(null);
  // The resolved tenant exists and has no subscription on record (finder3 #2 reads it).
  m.setStatusLookupTenant({ status: 'active' });
});

describe('#1640 subscription.updated tenant resolution', () => {
  it('(a) resolves via metadata.tenant_id and applies the update', async () => {
    const res = await POST(makeRequest(updatedEvent({ metadata: { tenant_id: METADATA_TENANT } })));

    expect(res.status).toBe(200);
    // No customer lookup needed — the metadata fast-path short-circuits.
    expect(lastUpdateTargetId()).toBe(METADATA_TENANT);
  });

  it('(b) falls back to the customer id when metadata is absent', async () => {
    m.setCustomerLookupTenant({ id: RESOLVED_TENANT });

    const res = await POST(makeRequest(updatedEvent({ customer: CUSTOMER })));

    expect(res.status).toBe(200);
    // The lookup ran with the event's customer id...
    expect(m.db.query.tenants.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { eq: ['tenants.stripe_customer_id', CUSTOMER] } })
    );
    // ...and the resolved tenant received the status update.
    expect(lastUpdateTargetId()).toBe(RESOLVED_TENANT);
  });

  it('(b) unwraps an expanded customer object to its id', async () => {
    m.setCustomerLookupTenant({ id: RESOLVED_TENANT });

    const res = await POST(makeRequest(updatedEvent({ customer: { id: CUSTOMER, object: 'customer' } })));

    expect(res.status).toBe(200);
    expect(m.db.query.tenants.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { eq: ['tenants.stripe_customer_id', CUSTOMER] } })
    );
    expect(lastUpdateTargetId()).toBe(RESOLVED_TENANT);
  });

  it('(c) no metadata + unmappable customer is a no-op (no throw, no write)', async () => {
    m.setCustomerLookupTenant(null); // customer maps to nothing

    const res = await POST(makeRequest(updatedEvent({ customer: 'cus_nonexistent_999' })));

    expect(res.status).toBe(200);
    // No tenant write. db.update itself is still called — by the #1908 ledger
    // marking its own webhook_events row processed — so assert on the tenant
    // payloads the mock records.
    expect(m.updateSet).not.toHaveBeenCalled();
  });
});

describe('idempotency lock is released when processing fails (retry-safe)', () => {
  it('releases the lock and returns 500 so Stripe retries the failed event', async () => {
    // Force the update path to throw for this event.
    m.db.update.mockImplementationOnce(() => { throw new Error('transient DB error'); });

    const res = await POST(makeRequest(updatedEvent({ metadata: { tenant_id: METADATA_TENANT } })));

    expect(res.status).toBe(500);
    // The lock must be released so the retry isn't dropped as a duplicate.
    expect(releaseLock).toHaveBeenCalledTimes(1);
    const [key, value] = releaseLock.mock.calls[0]!;
    expect(String(key)).toMatch(/^stripe:evt:/);
    expect(value).toBe('lock-val');
  });

  it('does NOT release the lock on success (dedup holds for real redeliveries)', async () => {
    const res = await POST(makeRequest(updatedEvent({ metadata: { tenant_id: METADATA_TENANT } })));

    expect(res.status).toBe(200);
    expect(releaseLock).not.toHaveBeenCalled();
  });
});

describe('#1640 subscription.deleted tenant resolution', () => {
  it('(a) resolves via metadata.tenant_id and downgrades to free', async () => {
    const res = await POST(makeRequest(deletedEvent({ metadata: { tenant_id: METADATA_TENANT } })));

    expect(res.status).toBe(200);
    expect(lastUpdateTargetId()).toBe(METADATA_TENANT);
    expect(m.updateSet).toHaveBeenCalledWith(expect.objectContaining({ planId: 'free', stripeSubscriptionId: null }));
  });

  it('(b) falls back to the customer id when metadata is absent', async () => {
    m.setCustomerLookupTenant({ id: RESOLVED_TENANT });

    const res = await POST(makeRequest(deletedEvent({ customer: CUSTOMER })));

    expect(res.status).toBe(200);
    expect(m.db.query.tenants.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { eq: ['tenants.stripe_customer_id', CUSTOMER] } })
    );
    expect(lastUpdateTargetId()).toBe(RESOLVED_TENANT);
    expect(m.updateSet).toHaveBeenCalledWith(expect.objectContaining({ planId: 'free', stripeSubscriptionId: null }));
  });

  it('(c) no metadata + unmappable customer is a no-op (no throw, no write)', async () => {
    m.setCustomerLookupTenant(null);

    const res = await POST(makeRequest(deletedEvent({ customer: 'cus_nonexistent_999' })));

    expect(res.status).toBe(200);
    // Same as the updated() case: no tenant write, ledger bookkeeping excluded.
    expect(m.updateSet).not.toHaveBeenCalled();
  });
});
