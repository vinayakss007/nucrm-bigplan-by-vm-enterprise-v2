#!/usr/bin/env npx tsx
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Backfill calculated custom fields for existing records (#4760).
 *
 * Recomputes every record that has a calculated field definition. Idempotent:
 * it only writes derived values, so running it twice yields the same result.
 *
 *   npm run backfill:formula-fields
 */
import { db } from '@/drizzle/db';
import { customFieldDefs, tenants } from '@/drizzle/schema';
import { NO_USER_SENTINEL, withTenantContext } from '@/lib/db/rls';
import { syncCalculatedFields } from '@/lib/formula/sync';
import { and, eq, isNull, sql } from 'drizzle-orm';

const TABLES: Record<string, string> = {
  contact: 'contacts',
  company: 'companies',
  deal: 'deals',
  lead: 'leads',
  task: 'tasks',
};
const PAGE = 200;

async function main() {
  const allTenants = await db.select({ id: tenants.id }).from(tenants);
  let tenantsDone = 0;
  let records = 0;

  for (const tenant of allTenants) {
    // withTenantContext (not withTenantDb): the #3280 guard recognizes
    // `with…Context(` / `with…Session(` as arming a script's RLS reads.
    const types = await withTenantContext(tenant.id, NO_USER_SENTINEL, (tx) =>
      tx.selectDistinct({ entityType: customFieldDefs.entityType })
        .from(customFieldDefs)
        .where(and(
          isNull(customFieldDefs.deletedAt),
          eq(customFieldDefs.tenantId, tenant.id),
          eq(customFieldDefs.isCalculated, true),
        )));
    if (types.length === 0) continue;
    tenantsDone++;

    for (const { entityType } of types) {
      const table = TABLES[entityType];
      if (!table) continue;
      for (let offset = 0; ; offset += PAGE) {
        const result = await withTenantContext(tenant.id, NO_USER_SENTINEL, (tx) =>
          tx.execute(sql`
            SELECT * FROM ${sql.identifier(table)}
            WHERE tenant_id = ${tenant.id} AND deleted_at IS NULL
            ORDER BY id LIMIT ${PAGE} OFFSET ${offset}`));
        const rows = (Array.isArray(result) ? result : (result as { rows?: unknown[] }).rows) as
          | Record<string, unknown>[]
          | undefined;
        if (!rows || rows.length === 0) break;
        for (const row of rows) {
          await syncCalculatedFields(tenant.id, entityType, String(row['id']), row);
          records++;
        }
        if (rows.length < PAGE) break;
      }
    }
  }

  console.log(`[backfill-formula-fields] ${tenantsDone} tenant(s) with calculated fields, ${records} record(s) recomputed`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
