#!/usr/bin/env npx tsx
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Backfill `module_addon.purchased` records for add-ons bought before #5293.
 *
 * Dry run (default) lists every Stripe subscription that pays for a module add-on, the tenant
 * and tenant_modules row it covers, and whether the purchase record and the subscription
 * metadata are missing. `--apply` writes the missing records and copies the add-on metadata
 * onto the subscriptions. Both steps are idempotent; re-running writes nothing new.
 * How add-on subscriptions are recognised: lib/billing/addon-backfill.ts.
 *
 * Grandfathering report: both modes end with the add-ons that are active with no purchase record
 * (lib/billing/addon-backfill.ts findGrandfatheredAddons). They keep working; the report shows
 * which of them a Stripe subscription covers (the dry run's WRITE rows) and which nobody pays for.
 *
 *   STRIPE_SECRET_KEY=sk_... npx tsx scripts/backfill-addon-purchases.ts           # dry run
 *   STRIPE_SECRET_KEY=sk_... npx tsx scripts/backfill-addon-purchases.ts --apply   # write
 *   add --json for machine-readable output
 *
 * Reads DATABASE_URL and STRIPE_SECRET_KEY from the environment and refuses to run without the
 * key. Exit codes: 0 done, 1 failure, 2 usage error or missing key.
 */
import { pathToFileURL } from 'node:url';
import {
  applyAddonBackfill,
  createStripeBackfillClient,
  findGrandfatheredAddons,
  planAddonBackfill,
  type BackfillApplyResult,
  type BackfillPlan,
  type GrandfatheredAddon,
} from '@/lib/billing/addon-backfill';

export interface BackfillArgs { apply: boolean; json: boolean; help: boolean }

export function parseBackfillArgs(argv: readonly string[]): BackfillArgs {
  const args: BackfillArgs = { apply: false, json: false, help: false };
  for (const a of argv) {
    if (a === '--apply') args.apply = true;
    else if (a === '--dry-run' || a === '-n') args.apply = false;
    else if (a === '--json') args.json = true;
    else if (a === '--help' || a === '-h') args.help = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  return args;
}

/** `null` to proceed, or the refusal to print. */
export function refuseWithoutStripeKey(env: NodeJS.ProcessEnv): string | null {
  const key = env['STRIPE_SECRET_KEY']?.trim();
  return key ? null : 'STRIPE_SECRET_KEY is not set; this script reads add-on subscriptions from Stripe and will not run without it.';
}

export function formatPlan(plan: BackfillPlan): string {
  const lines = [`Scanned ${plan.scanned} Stripe subscription(s); ${plan.candidates.length} live add-on subscription(s).`];
  for (const c of plan.candidates) {
    const todo = [
      c.ledger === 'missing' ? 'WRITE purchase record' : 'record present',
      c.metadataMissing ? 'COPY metadata' : 'metadata present',
    ].join(', ');
    lines.push(`  ${c.subscriptionId} tenant=${c.tenantId} module=${c.moduleId} stripe=${c.stripeStatus} match=${c.match} tenant_module=${c.tenantModule}: ${todo}`);
    if (c.tenantSubscriptionIdIsAddon) {
      lines.push(`    note: tenants.stripe_subscription_id points at this add-on subscription (pre-#5293 checkout); check the tenant's plan subscription by hand`);
    }
  }
  const skippedAddons = plan.skipped.filter(s => s.reason !== 'not_an_addon' && s.reason !== 'plan_price');
  if (skippedAddons.length > 0) {
    lines.push(`Add-on subscriptions not backfilled:`);
    for (const s of skippedAddons) lines.push(`  ${s.subscriptionId}: ${s.reason}${s.detail ? ` (${s.detail})` : ''}`);
  }
  return lines.join('\n');
}

export function formatGrandfathered(rows: readonly GrandfatheredAddon[], plan: BackfillPlan): string {
  if (rows.length === 0) return 'Grandfathered add-ons (active, no purchase record): none.';
  const covered = new Set(plan.candidates.map(c => `${c.tenantId}:${c.moduleId}`));
  const lines = [`Grandfathered add-ons (active, no purchase record): ${rows.length}`];
  for (const r of rows) {
    const note = covered.has(`${r.tenantId}:${r.moduleId}`) ? 'covered by a live Stripe add-on subscription' : 'NO Stripe subscription pays for it';
    lines.push(`  tenant=${r.tenantId} (${r.tenantName}) plan=${r.plan} module=${r.moduleId} last_ledger=${r.lastLedgerEvent ?? 'none'}: ${note}`);
  }
  return lines.join('\n');
}

export function formatApply(result: BackfillApplyResult): string {
  return `Applied: ${result.ledgerWritten} purchase record(s) written, ${result.ledgerAlreadyRecorded} already present, ${result.metadataCopied} subscription(s) given add-on metadata.`;
}

async function main(): Promise<number> {
  let args: BackfillArgs;
  try {
    args = parseBackfillArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`[backfill-addon-purchases] ${(err as Error).message}`);
    return 2;
  }
  if (args.help) {
    console.log('Usage: npx tsx scripts/backfill-addon-purchases.ts [--apply] [--json]');
    return 0;
  }
  const refusal = refuseWithoutStripeKey(process.env);
  if (refusal) {
    console.error(`[backfill-addon-purchases] ${refusal}`);
    return 2;
  }

  const stripe = createStripeBackfillClient();
  const plan = await planAddonBackfill(stripe);
  const applied = args.apply ? await applyAddonBackfill(plan, stripe) : null;
  const grandfathered = await findGrandfatheredAddons();

  if (args.json) {
    console.log(JSON.stringify({ mode: args.apply ? 'apply' : 'dry-run', plan, applied, grandfathered }, null, 2));
  } else {
    console.log(formatPlan(plan));
    console.log(applied ? formatApply(applied) : 'Dry run: nothing written. Re-run with --apply to write.');
    console.log(formatGrandfathered(grandfathered, plan));
  }
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().then(
    (code) => process.exit(code),
    (err) => { console.error('[backfill-addon-purchases] failed:', err); process.exit(1); },
  );
}
