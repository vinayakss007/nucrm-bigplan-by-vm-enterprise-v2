/**
 * finder3 #8 on a real FORCE-RLS database: a captured Razorpay payment activates the plan the
 * ORDER names (fetched by id, here from a stubbed Razorpay API) for exactly one period, records
 * that period on the tenant's `subscriptions` row so cron/subscription-check expires it, and a
 * second payment extends it.
 *
 * Runs only when DATABASE_URL reaches a database whose login role can mint an RLS-bound role;
 * otherwise it skips. The app pool runs as that NOBYPASSRLS role.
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
const ROLE = `razorpay_one_time_${RUN}`;
const ROLE_PASSWORD = randomBytes(16).toString('hex');
const TENANT = randomUUID();
const SECRET = `rzp_whsec_${RUN}`;
const AMOUNT = 299900; // growth / month

const ENV_KEYS = ['RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET', 'REDIS_URL', 'LOCK_FAIL_OPEN'];
const originalEnv: Record<string, string | undefined> = {};
let originalUrl = '';
let admin: Pool;
let razorpayPost: (req: NextRequest) => Promise<Response>;
let createdPlans: string[] = [];
let seq = 0;
const realFetch = globalThis.fetch;

/** The Razorpay orders API, as the webhook will read it. */
const orders = new Map<string, Record<string, unknown>>();

function signed(body: Record<string, unknown>): NextRequest {
  seq += 1;
  const raw = JSON.stringify(body);
  return new NextRequest('http://localhost:3000/api/webhooks/razorpay', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-razorpay-event-id': `evt_rzp_one_${seq}_${RUN}`,
      'x-razorpay-signature': createHmac('sha256', SECRET).update(raw).digest('hex'),
    },
    body: raw,
  });
}

function order(id: string, notes: Record<string, string>) {
  orders.set(id, { id, entity: 'order', amount: AMOUNT, currency: 'INR', status: 'paid', notes });
}

const captured = (paymentId: string, orderId: string, extra: Record<string, unknown> = {}) => signed({
  event: 'payment.captured',
  // No notes on the payment: Checkout is opened without them, which is the case that used to
  // leave a paid tenant locked.
  payload: { payment: { entity: { id: paymentId, order_id: orderId, amount: AMOUNT, currency: 'INR', ...extra } } },
});

const tenantRow = async () => (await admin.query<{ status: string; plan_id: string; billing_type: string }>(
  'SELECT status, plan_id, billing_type FROM tenants WHERE id = $1', [TENANT],
)).rows[0];
const subRows = async () => (await admin.query<{
  plan_id: string | null; status: string; cancel_at_period_end: boolean; current_period_end: Date; metadata: Record<string, unknown>;
}>('SELECT plan_id, status, cancel_at_period_end, current_period_end, metadata FROM subscriptions WHERE tenant_id = $1', [TENANT])).rows;

const days = (a: Date, b: Date) => Math.round((a.getTime() - b.getTime()) / 86_400_000);

d('finder3 #8: a Razorpay payment buys one period (FORCE RLS)', () => {
  beforeAll(async () => {
    originalUrl = process.env.DATABASE_URL as string;
    for (const k of ENV_KEYS) originalEnv[k] = process.env[k];
    delete process.env.REDIS_URL;
    process.env.LOCK_FAIL_OPEN = 'true';
    process.env.RAZORPAY_KEY_ID = `rzp_key_${RUN}`;
    process.env.RAZORPAY_KEY_SECRET = `rzp_secret_${RUN}`;
    process.env.RAZORPAY_WEBHOOK_SECRET = SECRET;

    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const match = url.match(/^https:\/\/api\.razorpay\.com\/v1\/orders\/([^/?]+)$/);
      if (!match) return realFetch(input, init);
      const found = orders.get(decodeURIComponent(match[1]!));
      return new Response(JSON.stringify(found ?? { error: { code: 'BAD_REQUEST_ERROR', description: 'not found' } }), {
        status: found ? 200 : 400,
        headers: { 'content-type': 'application/json' },
      });
    });

    admin = new Pool({ connectionString: originalUrl, connectionTimeoutMillis: 5000 });
    createdPlans = (await admin.query<{ id: string }>(
      `INSERT INTO plans (id, name, slug) VALUES ('pro', 'Pro', 'pro') ON CONFLICT DO NOTHING RETURNING id`,
    )).rows.map((r) => r.id);
    await admin.query(
      `INSERT INTO tenants (id, name, slug, status, plan_id) VALUES ($1, $2, $3, 'trial_expired', 'free')`,
      [TENANT, `Razorpay one-time ${RUN}`, `rzp-one-${RUN}`],
    );
    await admin.query(`CREATE ROLE "${ROLE}" NOSUPERUSER NOBYPASSRLS INHERIT LOGIN PASSWORD '${ROLE_PASSWORD}'`);
    await admin.query(`GRANT pg_read_all_data TO "${ROLE}"`);
    await admin.query(`GRANT pg_write_all_data TO "${ROLE}"`);
    const restricted = new URL(originalUrl);
    restricted.username = encodeURIComponent(ROLE);
    restricted.password = encodeURIComponent(ROLE_PASSWORD);
    process.env.DATABASE_URL = restricted.toString();
    vi.resetModules();
    razorpayPost = (await import('../../app/api/webhooks/razorpay/route')).POST as typeof razorpayPost;
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    process.env.DATABASE_URL = originalUrl;
    for (const k of ENV_KEYS) {
      if (originalEnv[k] === undefined) delete process.env[k];
      else process.env[k] = originalEnv[k];
    }
    await admin.query('DELETE FROM webhook_events WHERE event_id LIKE $1', [`evt_rzp_one_%_${RUN}`]).catch(() => {});
    await admin.query('DELETE FROM tenant_modules WHERE tenant_id = $1', [TENANT]).catch(() => {});
    await admin.query('DELETE FROM subscriptions WHERE tenant_id = $1', [TENANT]).catch(() => {});
    await admin.query('DELETE FROM tenants WHERE id = $1', [TENANT]).catch(() => {});
    await admin.query(`DROP ROLE IF EXISTS "${ROLE}"`).catch(() => {});
    if (createdPlans.length) await admin.query('DELETE FROM plans WHERE id = ANY($1::text[])', [createdPlans]).catch(() => {});
    await admin?.end().catch(() => {});
  });

  it('a payment without notes activates the plan its order names, for one month', async () => {
    order(`order_a_${RUN}`, { tenant_id: TENANT, plan_id: 'growth', interval: 'month' });
    const res = await razorpayPost(captured(`pay_a_${RUN}`, `order_a_${RUN}`));
    expect(res.status, JSON.stringify(await res.clone().json().catch(() => null))).toBe(200);

    expect(await tenantRow()).toMatchObject({ status: 'active', plan_id: 'pro', billing_type: 'razorpay' });
    const rows = await subRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ plan_id: 'pro', status: 'active', cancel_at_period_end: true });
    expect(days(rows[0]!.current_period_end, new Date())).toBeGreaterThanOrEqual(28);
    expect(days(rows[0]!.current_period_end, new Date())).toBeLessThanOrEqual(31);
    expect(rows[0]!.metadata).toMatchObject({ provider: 'razorpay', razorpay_order_id: `order_a_${RUN}` });
  });

  it('paying again before the month ends adds a month to the same row', async () => {
    const before = (await subRows())[0]!.current_period_end;
    order(`order_b_${RUN}`, { tenant_id: TENANT, plan_id: 'growth', interval: 'month' });
    const res = await razorpayPost(captured(`pay_b_${RUN}`, `order_b_${RUN}`));
    expect(res.status).toBe(200);

    const rows = await subRows();
    expect(rows).toHaveLength(1);
    expect(days(rows[0]!.current_period_end, before)).toBeGreaterThanOrEqual(28);
  });

  it('the same payment under a second event id does not extend the period again', async () => {
    const before = (await subRows())[0]!.current_period_end;
    const res = await razorpayPost(captured(`pay_b_${RUN}`, `order_b_${RUN}`));
    expect(res.status).toBe(200);
    expect((await subRows())[0]!.current_period_end.getTime()).toBe(before.getTime());
  });

  it('an order Razorpay does not have, or a payment for another amount, activates nothing', async () => {
    await admin.query(`UPDATE tenants SET status = 'trial_expired', plan_id = 'free' WHERE id = $1`, [TENANT]);
    expect((await razorpayPost(captured(`pay_c_${RUN}`, `order_missing_${RUN}`))).status).toBe(200);
    order(`order_d_${RUN}`, { tenant_id: TENANT, plan_id: 'growth', interval: 'month' });
    expect((await razorpayPost(captured(`pay_d_${RUN}`, `order_d_${RUN}`, { amount: 100 }))).status).toBe(200);
    expect(await tenantRow()).toMatchObject({ status: 'trial_expired', plan_id: 'free' });
  });

  it('a failed payment attempt on an order leaves the tenant as it was', async () => {
    await admin.query(`UPDATE tenants SET status = 'active', plan_id = 'pro' WHERE id = $1`, [TENANT]);
    const res = await razorpayPost(signed({
      event: 'payment.failed',
      payload: { payment: { entity: { id: `pay_f_${RUN}`, order_id: `order_a_${RUN}`, notes: { tenant_id: TENANT } } } },
    }));
    expect(res.status).toBe(200);
    expect((await tenantRow())?.status).toBe('active');
  });

  it('after the paid period the row matches cron/subscription-check\'s expiry predicate', async () => {
    // The cron's WHERE (app/api/cron/subscription-check/route.ts), for this tenant only and
    // with the clock moved past the paid period. Running the cron itself would sweep every
    // tenant of this shared database.
    const sql = (clock: string) => `
      SELECT count(*)::int AS n FROM subscriptions s JOIN tenants t ON t.id = s.tenant_id
       WHERE s.tenant_id = $1 AND s.current_period_end < (${clock}) - interval '1 hour'
         AND t.plan_id <> 'free'
         AND (s.status IN ('canceled', 'incomplete_expired', 'unpaid') OR s.cancel_at_period_end = true)`;
    expect((await admin.query(sql('now()'), [TENANT])).rows[0].n).toBe(0);
    expect((await admin.query(sql(`now() + interval '62 days'`), [TENANT])).rows[0].n).toBe(1);
  });
});
