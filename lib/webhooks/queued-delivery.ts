/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

import { and, eq } from 'drizzle-orm';

import { integrations } from '@/drizzle/schema';
import { webhookQueue } from '@/drizzle/schema/support';
import { NO_USER_SENTINEL, withTenantContext } from '@/lib/db/rls';
import { logger } from '@/lib/logger';
import { safeFetch, SsrfBlockedError } from '@/lib/security/ssrf';
import { getRetryDelay, MAX_RETRIES } from '@/lib/webhooks';

const MAX_RESPONSE_BODY_LENGTH = 1_000;

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Deliver one persisted `webhook_queue` row in the BullMQ `webhooks` worker.
 * Both the read and every write are pinned to the row id + tenant id and run
 * inside explicitly scoped short transactions; remote HTTP stays outside them.
 */
export async function processQueuedWebhookDelivery(
  deliveryId: string,
  tenantId: string,
  serializedPayload?: string,
): Promise<boolean> {
  const where = and(eq(webhookQueue.id, deliveryId), eq(webhookQueue.tenantId, tenantId));
  const [delivery] = await withTenantContext(tenantId, NO_USER_SENTINEL, (tx) =>
    tx.select()
      .from(webhookQueue)
      .where(where)
      .limit(1));

  if (!delivery) {
    logger.warn('[webhooks] queued delivery not found', { deliveryId, tenantId });
    return false;
  }

  const headers = ((delivery.headers as Record<string, string> | null) ?? {});
  const nextAttempt = delivery.attempt + 1;
  const retryDelay = getRetryDelay(nextAttempt);
  const isDeadLetter = retryDelay < 0 || nextAttempt > MAX_RETRIES;
  const failedAt = new Date();
  const body = serializedPayload ?? JSON.stringify(delivery.payload);

  let response: Response;
  try {
    response = await safeFetch(delivery.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body,
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err: unknown) {
    const blocked = err instanceof SsrfBlockedError;
    const message = blocked
      ? `Blocked by SSRF protection: ${(err as SsrfBlockedError).reason}`
      : errorText(err);
    const shouldDeadLetter = blocked || isDeadLetter;

    await withTenantContext(tenantId, NO_USER_SENTINEL, (tx) =>
      tx.update(webhookQueue)
        .set({
          status: shouldDeadLetter ? 'dead_letter' : 'failed',
          errorMessage: message,
          attempt: nextAttempt,
          failedAt,
          nextRetryAt: shouldDeadLetter ? null : new Date(Date.now() + retryDelay),
          updatedAt: failedAt,
        })
        .where(where));

    logger.warn('[webhooks] queued delivery failed', { deliveryId, tenantId, error: message });
    return false;
  }

  if (response.ok) {
    const deliveredAt = new Date();
    await withTenantContext(tenantId, NO_USER_SENTINEL, async (tx) => {
      await tx.update(webhookQueue)
        .set({
          status: 'delivered',
          responseStatus: response.status,
          responseBody: null,
          errorMessage: null,
          deliveredAt,
          failedAt: null,
          nextRetryAt: null,
          updatedAt: deliveredAt,
        })
        .where(where);

      await tx.update(integrations)
        .set({ lastUsedAt: deliveredAt, updatedAt: deliveredAt })
        .where(and(eq(integrations.id, delivery.webhookId), eq(integrations.tenantId, tenantId)));
    });
    return true;
  }

  const responseBody = (await response.text().catch(() => '')).slice(0, MAX_RESPONSE_BODY_LENGTH);
  await withTenantContext(tenantId, NO_USER_SENTINEL, (tx) =>
    tx.update(webhookQueue)
      .set({
        status: isDeadLetter ? 'dead_letter' : 'failed',
        responseStatus: response.status,
        responseBody,
        errorMessage: `HTTP ${response.status}`,
        attempt: nextAttempt,
        failedAt,
        nextRetryAt: isDeadLetter ? null : new Date(Date.now() + retryDelay),
        updatedAt: failedAt,
      })
      .where(where));
  return false;
}
