import { sql } from 'drizzle-orm';

/**
 * Lock the tenant row FOR UPDATE as the FIRST statement of any transaction that will later write it
 * (contact counter, document numbering, quota admission).
 *
 * Why first: inserting a contact/lead takes a FOR KEY SHARE lock on the tenant row through the foreign key.
 * A transaction that then UPDATEs the tenant row (counter) or upgrades to FOR UPDATE (numbering) while another
 * transaction holds the same KEY SHARE deadlocks; PostgreSQL aborts one of them (169 deadlocks in 90 s at
 * 3 concurrent users per tenant before this). Taking the strongest lock up front gives every writer the same
 * lock order, so writers queue for a few milliseconds instead of failing. Re-entrant within a transaction.
 */
export async function lockTenantRow(tx: { execute: (q: ReturnType<typeof sql>) => Promise<unknown> }, tenantId: string): Promise<void> {
  await tx.execute(sql`SELECT id FROM tenants WHERE id = ${tenantId} FOR UPDATE`);
}
