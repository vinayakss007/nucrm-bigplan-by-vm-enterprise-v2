/**
 * Which tenants Stripe is billing for more than one plan subscription. Report only.
 *
 * Until fix/stripe-upgrade-single-subscription, `POST /api/tenant/billing/checkout` opened a new
 * subscription on every "Upgrade to X" click without cancelling the old one, so a tenant that
 * upgraded is still charged for both plans. The fix stops new duplicates; this script finds the
 * existing ones so an operator can cancel (and, if owed, refund) the superseded subscription in
 * the Stripe Dashboard. It changes nothing: one read-only, rolled-back database transaction, and
 * only GET requests to Stripe.
 *
 * A "plan subscription" is one whose price is in the STRIPE_PRICE_* catalog (lib/stripe.ts
 * getPriceId). A subscription counts while Stripe may still bill it: active, trialing, past_due,
 * unpaid or paused. The tenant's current one is `tenants.stripe_subscription_id`; the others are
 * the candidates to cancel.
 *
 * Usage: npx tsx scripts/report-duplicate-stripe-subscriptions.ts [--json]
 *        (reads DATABASE_URL and STRIPE_SECRET_KEY / STRIPE_PRICE_* via .env.local or the
 *        environment)
 * Exit codes: 0 reported (duplicates or not), 2 usage / missing config, 1 query failure.
 */
import { config } from 'dotenv';
config({ path: '.env.local' });

import { pathToFileURL } from 'node:url';
import { Pool } from 'pg';
import { pgSslConfig } from '../lib/db/ssl-config';
import { describeTarget, formatTarget } from './seed/destructive';
import { stripeFetch } from '../lib/stripe';
import { planFromPriceId } from '../lib/stripe-plan-resolution';

/** Stripe statuses under which a subscription may still be charged. */
export const BILLABLE_STATUSES = new Set(['active', 'trialing', 'past_due', 'unpaid', 'paused']);

export interface TenantBillingRow {
  tenantId: string;
  name: string | null;
  stripeCustomerId: string;
  stripeSubscriptionId: string | null;
}

export interface StripeSubscriptionSummary {
  id: string;
  status: string;
  priceIds: string[];
  created: number | null;
}

export interface DuplicateSubscription {
  id: string;
  status: string;
  planId: string;
  priceId: string;
  created: string | null;
  current: boolean;
}

export interface DuplicateTenant {
  tenantId: string;
  name: string | null;
  stripeCustomerId: string;
  currentSubscriptionId: string | null;
  subscriptions: DuplicateSubscription[];
}

export const TENANTS_SQL = `
  SELECT id AS "tenantId", name, stripe_customer_id AS "stripeCustomerId",
         stripe_subscription_id AS "stripeSubscriptionId"
    FROM tenants
   WHERE stripe_customer_id IS NOT NULL AND stripe_customer_id <> ''
   ORDER BY created_at, id`;

/**
 * The plan subscriptions Stripe may still bill for one tenant, or null when there is at most one.
 * `planOf` maps a price id to a plan (null when the price is not in the catalog).
 */
export function duplicatePlanSubscriptions(
  tenant: TenantBillingRow,
  subscriptions: readonly StripeSubscriptionSummary[],
  planOf: (priceId: string) => string | null = planFromPriceId,
): DuplicateTenant | null {
  const billable: DuplicateSubscription[] = [];
  for (const sub of subscriptions) {
    if (!BILLABLE_STATUSES.has(sub.status)) continue;
    const priceId = sub.priceIds.find((p) => planOf(p) !== null);
    if (!priceId) continue;
    billable.push({
      id: sub.id,
      status: sub.status,
      planId: planOf(priceId) as string,
      priceId,
      created: sub.created ? new Date(sub.created * 1000).toISOString() : null,
      current: sub.id === tenant.stripeSubscriptionId,
    });
  }
  if (billable.length < 2) return null;
  return {
    tenantId: tenant.tenantId,
    name: tenant.name,
    stripeCustomerId: tenant.stripeCustomerId,
    currentSubscriptionId: tenant.stripeSubscriptionId,
    subscriptions: billable,
  };
}

export function formatReport(target: string, scanned: number, duplicates: readonly DuplicateTenant[]): string {
  const lines = [
    `[duplicate-stripe-subscriptions] target ${target}`,
    `[duplicate-stripe-subscriptions] ${scanned} tenant(s) with a Stripe customer scanned; `
      + `${duplicates.length} billed for more than one plan subscription. Report only, nothing changed.`,
  ];
  for (const d of duplicates) {
    lines.push(`  tenant ${d.tenantId} "${d.name ?? ''}" customer ${d.stripeCustomerId} current ${d.currentSubscriptionId ?? '(none)'}`);
    for (const s of d.subscriptions) {
      const mark = s.current ? 'CURRENT' : 'cancel?';
      lines.push(`    ${mark.padEnd(7)} ${s.id}  ${s.planId} (${s.priceId})  ${s.status}  created ${s.created ?? 'unknown'}`);
    }
    if (!d.subscriptions.some((s) => s.current)) {
      lines.push('    none of these is the tenant\'s current subscription: check the tenant row before cancelling anything.');
    }
  }
  if (duplicates.length > 0) {
    lines.push('[duplicate-stripe-subscriptions] next step (operator): cancel each "cancel?" subscription in the Stripe Dashboard'
      + ' and decide on refunds. Cancelling a non-current one no longer changes the tenant\'s plan.');
  }
  return lines.join('\n');
}

export function parseReportArgs(argv: string[]): { json: boolean; help: boolean } {
  const args = { json: false, help: false };
  for (const a of argv) {
    if (a === '--json') args.json = true;
    else if (a === '--help' || a === '-h') args.help = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  return args;
}

interface StripeListResponse {
  data?: Array<{ id: string; status?: string; created?: number; items?: { data?: Array<{ price?: { id?: string } | null }> } }>;
  has_more?: boolean;
}

/** Every subscription of one customer (GET only, paginated). */
export async function listCustomerSubscriptions(
  customerId: string,
  fetcher: <T>(endpoint: string) => Promise<T> = (endpoint) => stripeFetch(endpoint),
): Promise<StripeSubscriptionSummary[]> {
  const out: StripeSubscriptionSummary[] = [];
  let startingAfter: string | null = null;
  for (let page = 0; page < 20; page++) {
    const qs = new URLSearchParams({ customer: customerId, status: 'all', limit: '100' });
    if (startingAfter) qs.set('starting_after', startingAfter);
    const res = await fetcher<StripeListResponse>(`/subscriptions?${qs.toString()}`);
    const data = res.data ?? [];
    for (const s of data) {
      out.push({
        id: s.id,
        status: String(s.status ?? ''),
        created: typeof s.created === 'number' ? s.created : null,
        priceIds: (s.items?.data ?? []).map((i) => i?.price?.id).filter((p): p is string => typeof p === 'string'),
      });
    }
    if (!res.has_more || data.length === 0) break;
    startingAfter = data[data.length - 1]!.id;
  }
  return out;
}

async function main(): Promise<void> {
  let args: ReturnType<typeof parseReportArgs>;
  try {
    args = parseReportArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`[duplicate-stripe-subscriptions] ${e instanceof Error ? e.message : String(e)}`);
    process.exit(2);
  }
  if (args.help) {
    console.log('usage: npx tsx scripts/report-duplicate-stripe-subscriptions.ts [--json]  # report only, changes nothing');
    return;
  }
  const target = describeTarget(process.env.DATABASE_URL);
  if (!target) {
    console.error('[duplicate-stripe-subscriptions] DATABASE_URL is unset or is not a PostgreSQL URL.');
    process.exit(2);
  }
  if (!process.env.STRIPE_SECRET_KEY) {
    console.error('[duplicate-stripe-subscriptions] STRIPE_SECRET_KEY is unset.');
    process.exit(2);
  }

  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1, ssl: pgSslConfig() });
  try {
    const client = await pool.connect();
    let tenants: TenantBillingRow[] = [];
    try {
      await client.query('BEGIN');
      await client.query('SET TRANSACTION READ ONLY');
      await client.query(`SELECT set_config('app.is_super_admin', 'true', true)`);
      const { rows } = await client.query(TENANTS_SQL);
      tenants = rows.map((r) => ({
        tenantId: String(r.tenantId),
        name: r.name === null || r.name === undefined ? null : String(r.name),
        stripeCustomerId: String(r.stripeCustomerId),
        stripeSubscriptionId: r.stripeSubscriptionId ? String(r.stripeSubscriptionId) : null,
      }));
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }

    const duplicates: DuplicateTenant[] = [];
    for (const t of tenants) {
      const found = duplicatePlanSubscriptions(t, await listCustomerSubscriptions(t.stripeCustomerId));
      if (found) duplicates.push(found);
    }
    if (args.json) {
      console.log(JSON.stringify({ generatedAt: new Date().toISOString(), target: formatTarget(target), scanned: tenants.length, duplicates }, null, 2));
    } else {
      console.log(formatReport(formatTarget(target), tenants.length, duplicates));
    }
  } catch (e) {
    console.error(`[duplicate-stripe-subscriptions] failed: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  } finally {
    await pool.end().catch(() => undefined);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main();
}
