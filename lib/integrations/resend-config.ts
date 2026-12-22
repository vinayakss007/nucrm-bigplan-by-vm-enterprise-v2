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
 * effect. This resolves the row under the request's tenant context; the
 * dynamic imports keep the pool and the schema graph off the hot path of every
 * email that does have an env key.
 */
import { getTenantCarrier } from '@/lib/db/tenant-carrier';

export interface TenantResendConfig {
  apiKey: string;
  fromEmail?: string;
}

export async function getTenantResendConfig(): Promise<TenantResendConfig | null> {
  const tenantId = getTenantCarrier()?.tenantId;
  if (!tenantId) return null;

  const [{ db }, { integrations }, { and, eq, isNull }] = await Promise.all([
    import('@/drizzle/db'),
    import('@/drizzle/schema'),
    import('drizzle-orm'),
  ]);

  const row = await db.query.integrations.findFirst({
    where: and(
      eq(integrations.tenantId, tenantId),
      eq(integrations.type, 'resend'),
      eq(integrations.isActive, true),
      isNull(integrations.deletedAt),
    ),
    columns: { config: true },
  });

  const config = row?.config as { api_key?: unknown; from_email?: unknown } | null;
  const apiKey = typeof config?.api_key === 'string' ? config.api_key.trim() : '';
  if (!apiKey) return null;

  const fromEmail = typeof config?.from_email === 'string' && config.from_email.trim()
    ? config.from_email.trim()
    : undefined;
  return { apiKey, fromEmail };
}
