#!/usr/bin/env tsx
/**
 * Production-safe plan seed.
 *
 * `plans` / `plan_limits` are only ever filled by scripts/seed-dev.ts, which is refused on a real
 * database, so a production install had an EMPTY plan catalogue: the tenant billing page listed no
 * plans and upgrade/subscribe had nothing to resolve.
 *
 * This inserts the canonical plans (scripts/seed/plans.ts, same prices as /pricing) and is safe to run
 * any number of times: existing plan ids are NEVER modified (ON CONFLICT DO NOTHING), so prices or
 * limits an operator has edited in the super-admin UI are preserved. `plans` is super-admin-write
 * under FORCE RLS, so the insert runs in the platform security context.
 *
 *   npm run db:seed-plans
 */
import { plans } from '../drizzle/schema';
import { withSecurityContext } from '../lib/db/rls';
import { PLAN_ROWS } from './seed/plans';

async function main() {
  const { inserted, all } = await withSecurityContext(async (tx) => {
    const created = await tx.insert(plans).values(PLAN_ROWS).onConflictDoNothing().returning({ id: plans.id });
    const rows = await tx
      .select({ id: plans.id, name: plans.name, priceMonthly: plans.priceMonthly, maxUsers: plans.maxUsers })
      .from(plans);
    return { inserted: created.map((r) => r.id), all: rows };
  });

  console.log(`plans: ${inserted.length} inserted (${inserted.join(', ') || 'none - already present'}), ${all.length} total`);
  for (const p of all) console.log(`  ${p.id.padEnd(12)} ${String(p.name).padEnd(14)} $${p.priceMonthly}/user/mo  users<=${p.maxUsers}`);
  process.exit(0);
}

main().catch((err) => {
  console.error('seed-plans failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
