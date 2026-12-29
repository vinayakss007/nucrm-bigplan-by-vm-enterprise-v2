/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Cross-record links (contact_id, company_id, deal_id, quote_id) are plain FKs: the
 * database checks the row exists, not that it is the caller's tenant's. Every write
 * that accepts such an id from a request checks it here first.
 *
 * The error never says whether the id exists in another tenant (same rule as
 * lib/record-links.ts assertRecordInTenant).
 */
import { sql, type SQL } from 'drizzle-orm';

/**
 * The caller's client (the route's `db` inside its request pin, or a tx). Taking it as
 * a parameter keeps this module off the raw pool, so the lookup always runs in the
 * tenant context the caller already bound (#3405).
 */
export interface RefClient {
  execute: (query: SQL) => Promise<{ rows?: unknown[] }>;
}

const REF_TABLES = {
  contact_id: 'contacts',
  company_id: 'companies',
  deal_id: 'deals',
  quote_id: 'quotes',
} as const;

export type TenantRefField = keyof typeof REF_TABLES;

/**
 * Returns the first field whose id is not a live record of this tenant, or null when
 * every given id is valid. Null/undefined/'' values are skipped (they clear a link).
 */
export async function firstForeignRef(
  client: RefClient,
  tenantId: string,
  refs: Partial<Record<TenantRefField, string | null | undefined>>,
): Promise<TenantRefField | null> {
  for (const field of Object.keys(refs) as TenantRefField[]) {
    const id = refs[field];
    if (!id) continue;
    const table = REF_TABLES[field];
    if (!table) continue;
    const result = await client.execute(sql`
      SELECT EXISTS (
        SELECT 1 FROM ${sql.identifier(table)}
         WHERE id = ${id} AND tenant_id = ${tenantId} AND deleted_at IS NULL
      ) AS found
    `);
    const found = (result.rows?.[0] as { found?: boolean } | undefined)?.found;
    if (!found) return field;
  }
  return null;
}

/**
 * The contact and company of a deal in this tenant, so a project or contract started
 * from a deal is for the same customer without the caller restating it. Returns null
 * when the deal is not a live record of this tenant.
 */
export async function dealParties(
  client: RefClient,
  tenantId: string,
  dealId: string,
): Promise<{ contactId: string | null; companyId: string | null } | null> {
  const result = await client.execute(sql`
    SELECT contact_id, company_id FROM deals
     WHERE id = ${dealId} AND tenant_id = ${tenantId} AND deleted_at IS NULL
     LIMIT 1
  `);
  const row = result.rows?.[0] as { contact_id: string | null; company_id: string | null } | undefined;
  return row ? { contactId: row.contact_id, companyId: row.company_id } : null;
}
