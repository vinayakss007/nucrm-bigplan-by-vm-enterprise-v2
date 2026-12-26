/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Row limits for bulk data import/export.
 *
 * Bulk transfer is deliberately not unlimited: the default cap is small, and a
 * customer who needs more emails support and the workspace's limit is raised
 * (per-tenant override in `tenants.metadata`, e.g.
 * `{ "import_row_limit": 50000 }`, or the deployment default below).
 */
import { eq } from 'drizzle-orm';
import { tenants } from '@/drizzle/schema';
import type { db } from '@/drizzle/db';

function positiveInt(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

export const DEFAULT_IMPORT_ROW_LIMIT = positiveInt(process.env['DATA_TRANSFER_IMPORT_MAX_ROWS'], 1000);
export const DEFAULT_EXPORT_ROW_LIMIT = positiveInt(process.env['DATA_TRANSFER_EXPORT_MAX_ROWS'], 5000);
export const DATA_TRANSFER_SUPPORT_EMAIL = process.env['DATA_TRANSFER_SUPPORT_EMAIL'] || 'support@nucrm.io';

export function dataTransferLimitMessage(kind: 'import' | 'export', limit: number): string {
  const label = kind === 'import' ? 'Import' : 'Export';
  return `${label} is limited to ${limit.toLocaleString()} rows on this workspace. Need more? Email ${DATA_TRANSFER_SUPPORT_EMAIL} and we will raise the limit for your account.`;
}

/**
 * The effective row limit: a per-tenant override from `tenants.metadata`
 * (`<kind>_row_limit` or `data_transfer_row_limit`), else the deployment default.
 */
export async function dataTransferRowLimit(
  reader: Pick<typeof db, 'select'>,
  tenantId: string,
  kind: 'import' | 'export',
): Promise<number> {
  try {
    const [row] = await reader
      .select({ metadata: tenants.metadata })
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .limit(1);
    const meta = (row?.metadata ?? {}) as Record<string, unknown>;
    const override = Number(meta[`${kind}_row_limit`] ?? meta['data_transfer_row_limit']);
    if (Number.isFinite(override) && override > 0) return Math.floor(override);
  } catch {
    // Unreadable metadata must not disable the limit: fall back to the default.
  }
  return kind === 'import' ? DEFAULT_IMPORT_ROW_LIMIT : DEFAULT_EXPORT_ROW_LIMIT;
}
