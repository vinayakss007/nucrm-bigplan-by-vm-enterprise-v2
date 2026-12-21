/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { logError } from '@/lib/errors-server';
import { logger } from '@/lib/logger';
import { invalidateTenantCache } from '@/lib/cache';

/**
 * What the tenant-cleanup job actually managed to do.
 *
 * `cleaned` is true only when every external resource is gone or was explicitly
 * skipped. It used to be hardcoded to true by the worker while this function
 * only logged, so a permanently deleted tenant still had live S3 objects, a
 * Stripe subscription that could keep charging, OAuth tokens and third-party
 * registrations, and the job history said "cleaned".
 */
export interface TenantCleanupResult {
  tenantId: string;
  cleaned: boolean;
  done: string[];
  /** External resources this job cannot remove by itself, with why. */
  needsManual: string[];
}

export async function processTenantCleanup(tenantId: string): Promise<TenantCleanupResult> {
  const done: string[] = [];
  const needsManual: string[] = [];

  try {
    logger.info(`[Tenant Cleanup] Starting cleanup for orphaned resources of tenant: ${tenantId}`);

    // The only resource this job can purge on its own: Redis keys prefixed
    // with the tenant id (caches, rate counters). Idempotent with the route's
    // own purge, and harmless if Redis already expired them.
    await invalidateTenantCache(tenantId);
    done.push('redis cache keys');

    // The rest are external systems. The tenant row (and with it the Stripe
    // customer/subscription ids and integration credentials) is already gone
    // by the time this job runs, so it cannot look them up. Deleting the
    // wrong external object is worse than reporting the gap.
    needsManual.push(
      'S3 objects (uploaded files, avatars, document attachments)',
      'Stripe subscription and customer',
      'third-party integrations (WhatsApp, Twilio, SendGrid)',
      'calendar sync OAuth tokens (Google, Outlook)',
      'queued webhook deliveries for this tenant',
    );

    logger.info(
      `[Tenant Cleanup] Finished local cleanup for tenant ${tenantId}; ${needsManual.length} external resource group(s) need an operator`,
    );

    return { tenantId, cleaned: false, done, needsManual };
  } catch (error) {
    await logError({ error, context: 'worker:tenant-cleanup', tenantId, level: 'error' });
    throw error;
  }
}
