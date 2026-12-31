/**
 * finder3 #2 on a real FORCE-RLS database: the Stripe webhook keeps one `subscriptions` row per
 * tenant, applies events only for the tenant's current subscription, ignores stale deliveries,
 * and never lifts an operator's suspension.
 *
 * Runs only when DATABASE_URL reaches a database whose login role can mint an RLS-bound role
 * (the same rule as webhooks-under-force-rls.test.ts); otherwise it skips. The app pool runs as
 * that NOBYPASSRLS role, so the tenant-row lock and the subscriptions insert are exercised
 * through the policies, not around them.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Pool } from 'pg';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';

async function canRun(url: string): Promise<boolean> {
  if (!url) return false;
  const pool = new Pool({ connectionString: url, connectionTimeoutMillis: 3000, max: 1 });
  try {
    const forced = await pool.query<{ ok: boolean }>(
      `SELECT relrowsecurity AND relforcerowsecurity AS ok FROM pg_class
        WHERE relname = 'tenants' AND relnamespace = 'public'::regnamespace`,
    );
    const me = await pool.query<{ rolsuper: boolean; rolcreaterole: boolean }>(
      'SELECT rolsuper, rolcreaterole FROM pg_roles WHERE rolname = current_user',
    );
    return Boolean(forced.rows[0]?.ok) && Boolean(me.rows[0]?.rolsuper || me.rows[0]?.rolcreaterole);
  } catch {
    return false;
  } finally {
    await pool.end().catch(() => {});
  }
}

const runnable = await canRun(process.env.DATABASE_URL ?? '');
const d = runnable ? describe : describe.skip;

const RUN = randomBytes(4).toString('hex');
const ROLE = `stripe_single_sub_${RUN}`;
const ROLE_PASSWORD = randomBytes(16).toString('hex');
const TENANT = randomUUID();
const CUSTOMER = `cus_single_${RUN}`;
const SUB_OLD = `sub_single_old_${RUN}`;
const SUB_NEW = `sub_single_new_${RUN}`;
const SECRET = `whsec_single_${RUN}`;
const PRICE_STARTER = `price_starter_${RUN}`;
const PRICE_PRO = `price_pro_${RUN}`;

const ENV_KEYS = [
  'STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'STRIPE_PRICE_STARTER_MONTHLY', 'STRIPE_PRICE_PRO_MONTHLY',
  'REDIS_URL', 'LOCK_FAIL_OPEN',
];
const originalEnv: Record<string, string | undefined> = {};
let originalUrl = '';
let admin: Pool;
let stripePost: (req: NextRequest) => Promise<Response>;
let seq = 0;
/** Plan rows this file had to create (a fresh database may have none); removed afterwards. */
let createdPlans: string[] = [];

function stripeReq(type: string, object: Record<string, unknown>, created?: number): NextRequest {
  seq += 1;
  const raw = JSON.stringify({ id: `evt_single_${seq}_${RUN}`, object: 'event', type, created, data: { object } });
  const ts = Math.floor(Date.now() / 1000);
  const sig = createHmac('sha256', SECRET).update(`${ts}.${raw}`).digest('hex');
  return new NextRequest('http://localhost:3000/api/webhooks/stripe', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'stripe-signature': `t=${ts},v1=${sig}` },
    body: raw,
  });
}

const sub = (id: string, price: string, status = 'active') => ({
  id, object: 'subscription', customer: CUSTOMER, status,
  metadata: { tenant_id: TENANT },
  items: { data: [{ price: { id: price } }] },
});

const tenantRow = async () => (await admin.query<{ status: string; plan_id: string; stripe_subscription_id: string | null }>(
  'SELECT status, plan_id, stripe_subscription_id FROM tenants WHERE id = $1', [TENANT],
)).rows[0];
const subscriptionRows = async () => (await admin.query<{ stripe_subscription_id: string; plan_id: string | null; status: string }>(
  'SELECT stripe_subscription_id, plan_id, status FROM subscriptions WHERE tenant_id = $1', [TENANT],
)).rows;

async function post(req: NextRequest): Promise<void> {
  const res = await stripePost(req);
  expect(res.status, JSON.stringify(await res.clone().json().catch(() => null))).toBe(200);
}

d('finder3 #2: one current Stripe subscription per tenant (FORCE RLS)', () => {
  beforeAll(async () => {
    originalUrl = process.env.DATABASE_URL as string;
    for (const k of ENV_KEYS) originalEnv[k] = process.env[k];
    delete process.env.REDIS_URL;
    process.env.LOCK_FAIL_OPEN = 'true';
    process.env.STRIPE_SECRET_KEY = `sk_test_single_${RUN}`;
    process.env.STRIPE_WEBHOOK_SECRET = SECRET;
    process.env.STRIPE_PRICE_STARTER_MONTHLY = PRICE_STARTER;
    process.env.STRIPE_PRICE_PRO_MONTHLY = PRICE_PRO;

    admin = new Pool({ connectionString: originalUrl, connectionTimeoutMillis: 5000 });
    createdPlans = (await admin.query<{ id: string }>(
      `INSERT INTO plans (id, name, slug) VALUES ('starter', 'Starter', 'starter'), ('pro', 'Pro', 'pro')
       ON CONFLICT DO NOTHING RETURNING id`,
    )).rows.map((r) => r.id);
    await admin.query(
      `INSERT INTO tenants (id, name, slug, status, plan_id, stripe_customer_id)
       VALUES ($1, $2, $3, 'trialing', 'free', $4)`,
      [TENANT, `Single sub ${RUN}`, `single-sub-${RUN}`, CUSTOMER],
    );
    await admin.query(`CREATE ROLE "${ROLE}" NOSUPERUSER NOBYPASSRLS INHERIT LOGIN PASSWORD '${ROLE_PASSWORD}'`);
    await admin.query(`GRANT pg_read_all_data TO "${ROLE}"`);
    await admin.query(`GRANT pg_write_all_data TO "${ROLE}"`);
    const restricted = new URL(originalUrl);
    restricted.username = encodeURIComponent(ROLE);
    restricted.password = encodeURIComponent(ROLE_PASSWORD);
    process.env.DATABASE_URL = restricted.toString();
    vi.resetModules();
    stripePost = (await import('../../app/api/webhooks/stripe/route')).POST as typeof stripePost;
  });

  afterAll(async () => {
    process.env.DATABASE_URL = originalUrl;
    for (const k of ENV_KEYS) {
      if (originalEnv[k] === undefined) delete process.env[k];
      else process.env[k] = originalEnv[k];
    }
    await admin.query('DELETE FROM webhook_events WHERE event_id LIKE $1', [`evt_single_%_${RUN}`]).catch(() => {});
    await admin.query('DELETE FROM tenant_modules WHERE tenant_id = $1', [TENANT]).catch(() => {});
    await admin.query('DELETE FROM subscriptions WHERE tenant_id = $1', [TENANT]).catch(() => {});
    await admin.query('DELETE FROM tenants WHERE id = $1', [TENANT]).catch(() => {});
    await admin.query(`DROP ROLE IF EXISTS "${ROLE}"`).catch(() => {});
    if (createdPlans.length) await admin.query('DELETE FROM plans WHERE id = ANY($1::text[])', [createdPlans]).catch(() => {});
    await admin?.end().catch(() => {});
  });

  it('checkout.session.completed inserts the tenant\'s subscriptions row', async () => {
    await post(stripeReq('checkout.session.completed', {
      id: `cs_old_${RUN}`, customer: CUSTOMER, metadata: { tenant_id: TENANT }, subscription: sub(SUB_OLD, PRICE_STARTER),
    }, 1000));

    expect(await tenantRow()).toMatchObject({ status: 'active', plan_id: 'starter', stripe_subscription_id: SUB_OLD });
    expect(await subscriptionRows()).toEqual([{ stripe_subscription_id: SUB_OLD, plan_id: 'starter', status: 'active' }]);
  });

  it('a second checkout repoints the same row instead of adding one', async () => {
    await post(stripeReq('checkout.session.completed', {
      id: `cs_new_${RUN}`, customer: CUSTOMER, metadata: { tenant_id: TENANT }, subscription: sub(SUB_NEW, PRICE_PRO),
    }, 2000));

    expect(await tenantRow()).toMatchObject({ plan_id: 'pro', stripe_subscription_id: SUB_NEW });
    expect(await subscriptionRows()).toEqual([{ stripe_subscription_id: SUB_NEW, plan_id: 'pro', status: 'active' }]);
  });

  it('the superseded subscription\'s renewal and cancellation leave the tenant alone', async () => {
    await post(stripeReq('customer.subscription.updated', sub(SUB_OLD, PRICE_STARTER), 3000));
    await post(stripeReq('customer.subscription.deleted', sub(SUB_OLD, PRICE_STARTER, 'canceled'), 3100));

    expect(await tenantRow()).toMatchObject({ status: 'active', plan_id: 'pro', stripe_subscription_id: SUB_NEW });
    expect(await subscriptionRows()).toEqual([{ stripe_subscription_id: SUB_NEW, plan_id: 'pro', status: 'active' }]);
  });

  it('a delivery older than the last one applied for the subscription is ignored', async () => {
    await post(stripeReq('customer.subscription.updated', sub(SUB_NEW, PRICE_PRO, 'past_due'), 5000));
    expect((await tenantRow())?.status).toBe('past_due');

    await post(stripeReq('customer.subscription.updated', sub(SUB_NEW, PRICE_STARTER, 'active'), 4000));
    expect(await tenantRow()).toMatchObject({ status: 'past_due', plan_id: 'pro' });
    expect((await subscriptionRows())[0]).toMatchObject({ plan_id: 'pro', status: 'past_due' });
  });

  it('a renewal does not lift an operator suspension', async () => {
    await admin.query(`UPDATE tenants SET status = 'suspended' WHERE id = $1`, [TENANT]);

    await post(stripeReq('invoice.payment_succeeded', { id: `in_${RUN}`, customer: CUSTOMER, subscription: SUB_NEW, amount_paid: 4900 }, 6000));
    await post(stripeReq('customer.subscription.updated', sub(SUB_NEW, PRICE_PRO, 'active'), 6100));
    await post(stripeReq('invoice.payment_failed', { id: `in2_${RUN}`, customer: CUSTOMER, subscription: SUB_NEW }, 6200));

    expect((await tenantRow())?.status).toBe('suspended');
  });
});
