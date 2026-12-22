/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * A tenant's own Resend credentials, from the Connections page.
 *
 * `integrations.config` for `type = 'resend'` holds `api_key` / `from_email`,
 * but nothing read it: email went out only with the process-wide
 * `RESEND_API_KEY`, so a tenant that connected its own Resend account saw no
 * effect.
 *
 * The read goes through `withTenantDb`, the tenant-bound choke point (#3405):
 * the GUCs are set with `SET LOCAL` on the transaction that runs the query, so
 * the lookup cannot answer zero rows from an unbound pooled connection. No
 * tenant carrier (a background send with no request pin) means no lookup, and
 * the caller falls back to the process env.
 */
import { getTenantCarrier } from '@/lib/db/tenant-carrier';
import { withTenantDb } from '@/lib/db';

export interface TenantResendConfig {
  apiKey: string;
  fromEmail?: string;
}

export async function getTenantResendConfig(): Promise<TenantResendConfig | null> {
  const carrier = getTenantCarrier();
  if (!carrier?.tenantId || !carrier?.userId) return null;

  const [{ integrations }, { and, eq, isNull }] = await Promise.all([
    import('@/drizzle/schema'),
    import('drizzle-orm'),
  ]);

  const row = await withTenantDb(carrier.tenantId, carrier.userId, (tdb) =>
    tdb.query.integrations.findFirst({
      where: and(
        eq(integrations.tenantId, carrier.tenantId),
        eq(integrations.type, 'resend'),
        eq(integrations.isActive, true),
        isNull(integrations.deletedAt),
      ),
      columns: { config: true },
    }),
  );

  const config = row?.config as { api_key?: unknown; from_email?: unknown } | null;
  const apiKey = typeof config?.api_key === 'string' ? config.api_key.trim() : '';
  if (!apiKey) return null;

  const fromEmail = typeof config?.from_email === 'string' && config.from_email.trim()
    ? config.from_email.trim()
    : undefined;
  return { apiKey, fromEmail };
}
