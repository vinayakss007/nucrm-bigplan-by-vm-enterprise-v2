/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { createHmac, randomUUID } from 'crypto';
import { db } from '@/drizzle/db';
import { integrations } from '@/drizzle/schema';
import { webhookQueue } from '@/drizzle/schema/support';
import { eq, and, lte, asc, isNull, inArray, sql } from 'drizzle-orm';
import { logger } from '@/lib/logger';
import { addJob } from '@/lib/queue';
import { jobIdFor } from '@/lib/queue/job-id';
import { safeFetch, SsrfBlockedError } from '@/lib/security/ssrf';
import { withFreshTenantPin } from '@/lib/db/rls';
import { getTenantCarrier } from '@/lib/db/tenant-carrier';

/**
 * Get retry delay using exponential backoff.
 * attempt 1 = 5 min, attempt 2 = 30 min, attempt 3 = 2 hr, attempt 4 = 12 hr, attempt 5 = 24 hr
 * Returns -1 if attempt exceeds MAX_RETRIES (dead letter).
 */
export function getRetryDelay(attempt: number): number {
  const delays = [
    5 * 60 * 1000,       // 5 minutes
    30 * 60 * 1000,      // 30 minutes
    2 * 60 * 60 * 1000,  // 2 hours
    12 * 60 * 60 * 1000, // 12 hours
    24 * 60 * 60 * 1000, // 24 hours
  ];

  if (attempt <= 0) return delays[0]!;
  if (attempt > delays.length) return -1; // Dead letter
  return delays[attempt - 1]!;
}

export const MAX_RETRIES = 5;

/**
 * The one `X-NuCRM-Signature` NuCRM sends, as the whole header value.
 *
 * `sha256=<HMAC-SHA256(secret, body)>` over the exact bytes that go on the
 * wire. Every sender — `fireWebhooks`, the manual retry, the "Send test"
 * button — calls this so a receiver has one scheme to verify (#2399: the test
 * route signed `SHA-256(body ‖ secret)` instead, which is both the
 * length-extension-vulnerable construction HMAC exists to defeat and simply a
 * different value, so a correctly configured receiver failed every test).
 */
export function webhookSignature(secret: string, payload: string): string {
  return 'sha256=' + createHmac('sha256', secret).update(payload).digest('hex');
}

export type WebhookEvent =
  | 'contact.created' | 'contact.updated' | 'contact.deleted' | 'contact.restored'
  | 'deal.created'    | 'deal.updated'    | 'deal.stage_changed' | 'deal.won' | 'deal.lost' | 'deal.deleted'
  | 'task.created'    | 'task.completed'   | 'task.deleted'
  | 'company.created' | 'company.updated'  | 'company.deleted'
  | 'lead.created'    | 'lead.updated'     | 'lead.deleted' | 'lead.converted'
  | 'ticket.created'  | 'ticket.resolved'
  | 'invoice.created' | 'invoice.paid'
  | 'product.created' | 'product.updated'  | 'product.deleted'
  | 'form.submitted'
  | 'automation.triggered'
  | 'module.installed' | 'module.disabled';

export async function fireWebhooks(
  tenantId: string,
  event: WebhookEvent,
  data: Record<string, unknown>
) {
  // #4055: the fan-out (integrations SELECT + delivery INSERT + Redis
  // enqueues) runs on its own pinned client with this tenant's GUCs, not the
  // caller's request pin — detached callers no longer serialize behind it or
  // hold the response at scope-exit drain. HTTP delivery itself is already
  // the BullMQ `webhooks` worker (#4060). Awaited callers keep their
  // await-completion semantics: this promise still settles when the fan-out
  // has persisted and enqueued.
  return withFreshTenantPin(tenantId, getTenantCarrier()?.userId, () =>
    fireWebhooksInner(tenantId, event, data),
  );
}

async function fireWebhooksInner(
  tenantId: string,
  event: WebhookEvent,
  data: Record<string, unknown>
) {
  try {
    const hooks = await db.select()
      .from(integrations)
      .where(and(
        eq(integrations.tenantId, tenantId),
        // Slack (incoming webhook) and Zapier (catch hook) are delivery
        // targets too; only `webhook` rows were ever read before.
        inArray(integrations.type, ['webhook', 'slack', 'zapier']),
        eq(integrations.isActive, true),
        // #2390: `isActive` is the *pause* switch, set independently by PATCH.
        // The delete handler tombstones the row and deliberately leaves
        // isActive alone, so without this predicate "delete this webhook" only
        // hid the row from the list view while every event kept enqueueing
        // signed deliveries to a URL the customer had already removed.
        isNull(integrations.deletedAt)
      ));
      
    if (!hooks.length) return;

    const payloadObj = {
      event,
      timestamp: new Date().toISOString(),
      tenant_id: tenantId,
      data,
    };
    const payload = JSON.stringify(payloadObj);
    const baseHeaders = (): Record<string, string> => ({
      'Content-Type': 'application/json',
      'User-Agent': 'NuCRM-Webhook/1.0',
      'X-NuCRM-Event': event,
      'X-NuCRM-Delivery': randomUUID(),
    });

    // One delivery target: the DB row payload (used by a retry) and the exact
    // bytes enqueued for the first attempt.
    type DeliveryTarget = {
      hook: { id: string };
      url: string;
      headers: Record<string, string>;
      json: unknown;
      serialized: string;
    };

    const targets: DeliveryTarget[] = hooks.flatMap((hook): DeliveryTarget[] => {
      const config = hook.config as {
        url?: string; events?: string[]; secret?: string; headers?: Record<string, string>;
        webhook_url?: string; hook_url?: string;
      };

      // Slack incoming webhooks render a `text` message, not our event JSON;
      // Zapier catch hooks take the event as-is. Both store their URL under
      // their own key, and neither verifies our HMAC.
      if (hook.type === 'slack') {
        const url = config?.webhook_url;
        if (!url) return [];
        const detail = JSON.stringify(data);
        const text = `*${event}*\n\`\`\`${detail.length > 1500 ? `${detail.slice(0, 1500)}…` : detail}\`\`\``;
        return [{ hook, url, headers: baseHeaders(), json: { text }, serialized: JSON.stringify({ text }) }];
      }
      if (hook.type === 'zapier') {
        const url = config?.hook_url;
        if (!url) return [];
        return [{ hook, url, headers: baseHeaders(), json: payloadObj, serialized: payload }];
      }

      const url = config?.url;
      if (!url) return [];
      const subscribedEvents = config?.events || [];
      if (subscribedEvents.length > 0 && !subscribedEvents.includes(event)) return [];

      const headers = baseHeaders();
      if (config?.secret) headers['X-NuCRM-Signature'] = webhookSignature(config.secret, payload);
      return [{ hook, url, headers, json: payloadObj, serialized: payload }];
    });

    if (targets.length === 0) return;

    // One INSERT for the whole fan-out. The existing BullMQ `webhooks` worker
    // owns HTTP delivery, status writes and bounded concurrency; requests only
    // enqueue one independent job per persisted delivery (#4060).
    let deliveries: { id: string }[] = [];
    try {
      deliveries = await db.insert(webhookQueue).values(targets.map((target) => ({
        tenantId,
        webhookId: target.hook.id,
        url: target.url,
        method: 'POST',
        headers: target.headers,
        payload: target.json,
        status: 'pending',
        attempt: 0,
      }))).returning({ id: webhookQueue.id });
    } catch (insertErr: unknown) {
      logger.error('[webhooks] failed to enqueue delivery batch', {
        hookId: targets[0]?.hook.id,
        event,
        error: insertErr instanceof Error ? insertErr.message : String(insertErr),
      });
      return;
    }
    if (deliveries.length === 0) {
      logger.error('[webhooks] enqueue returned no rows', { event });
      return;
    }

    const enqueueResults = await Promise.allSettled(deliveries.map(async (delivery, index) => {
      await addJob('webhooks', {
        webhookQueueId: delivery.id,
        tenantId,
        // `X-NuCRM-Signature` was generated over these exact bytes; Slack gets
        // its own rendered `text` body instead of the event JSON.
        serializedPayload: targets[index]?.serialized ?? payload,
        // One delivery row, one job: the persisted row id is the natural key,
        // so a repeated enqueue of the same delivery is a no-op in BullMQ.
      }, { attempts: 1, jobId: jobIdFor('webhooks', delivery.id) });
      return delivery.id;
    }));

    const rejected = enqueueResults.flatMap((result, index) => result.status === 'rejected'
      ? [{ id: deliveries[index]?.id, reason: result.reason as unknown }]
      : []);
    if (rejected.length === 0) return;

    logger.error('[webhooks] failed to enqueue delivery jobs', {
      event,
      count: rejected.length,
      error: rejected[0]?.reason instanceof Error ? rejected[0].reason.message : String(rejected[0]?.reason),
    });

    // A persisted row must not remain silently `pending` when Redis rejected
    // its job. Schedule it onto the existing DB retry sweep instead.
    const retryAt = new Date(Date.now() + getRetryDelay(1));
    await Promise.allSettled(rejected.map(async ({ id, reason }) => {
      if (!id) return;
      await db.update(webhookQueue)
        .set({
          status: 'failed',
          attempt: 1,
          errorMessage: `Failed to enqueue delivery: ${reason instanceof Error ? reason.message : String(reason)}`,
          failedAt: new Date(),
          nextRetryAt: retryAt,
          updatedAt: new Date(),
        })
        .where(and(eq(webhookQueue.id, id), eq(webhookQueue.tenantId, tenantId)));
    }));

  } catch (err: unknown) {
    logger.error(`[webhooks] ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Maximum number of concurrent webhook retry requests */
export const MAX_CONCURRENCY = 5;

/**
 * #2390 — the parent integration of a queued delivery, as seen from the queue.
 *
 * `webhook_queue.webhook_id` points at `integrations(id)` (rows WHERE
 * type = 'webhook'; the separate `webhooks` table is unused — see the note in
 * `drizzle/schema/support.ts`), and deleting a webhook is a tombstone UPDATE, so
 * the `ON DELETE cascade` FK never fires. Without this predicate the sweep POSTed
 * to URLs whose integration had been deleted, and — because `isActive` is checked
 * nowhere on this path — to integrations the tenant had merely *paused*.
 */
const parentWhere = sql`i.id = ${webhookQueue.webhookId} AND i.deleted_at IS NULL`;
const parentAliveAndActive = sql`EXISTS (SELECT 1 FROM integrations i WHERE ${parentWhere} AND i.is_active = true)`;
const parentDeleted = sql`NOT EXISTS (SELECT 1 FROM integrations i WHERE ${parentWhere})`;

/**
 * Retry failed webhook deliveries from the queue.
 *
 * Returns the number of deliveries that were re-sent *successfully*. Rows whose
 * parent integration has been deleted are not retried at all — see
 * `drainDeletedWebhookQueue` — and rows whose parent is merely inactive are
 * skipped without being drained, so re-enabling the webhook leaves its pending
 * retries intact.
 */
export async function retryFailedWebhooks(): Promise<number> {
  try {
    const failed = await db.select()
      .from(webhookQueue)
      .where(and(
        eq(webhookQueue.status, 'failed'),
        // #3743: the failure writer schedules a REAL 24h retry at attempt
        // MAX_RETRIES (getRetryDelay(5) is 24h, 6 is the dead letter). An
        // exclusive lt() filtered that retry out forever.
        lte(webhookQueue.attempt, MAX_RETRIES),
        lte(webhookQueue.nextRetryAt, new Date()),
        // A paused or tombstoned integration must not receive traffic from this
        // sweep; the `fireWebhooks` path already honours both, and this one is
        // the path that used to ignore them.
        parentAliveAndActive
      ))
      .orderBy(asc(webhookQueue.createdAt))
      .limit(50);
      
    if (!failed.length) return 0;

    // Warn if backlog exceeds batch size (indicates cron is falling behind)
    if (failed.length >= 50) {
      logger.warn('[webhooks] Retry backlog exceeds batch size (50+). Cron may be falling behind.');
    }

    let retried = 0;

    // Process in batches of MAX_CONCURRENCY to prevent thundering herd
    for (let i = 0; i < failed.length; i += MAX_CONCURRENCY) {
      const batch = failed.slice(i, i + MAX_CONCURRENCY);
      const results = await Promise.allSettled(
        batch.map(item => retryWebhookItem(item))
      );
      for (const result of results) {
        if (result.status === 'fulfilled' && result.value) {
          retried++;
        }
      }
    }

    return retried;
  } catch (err: unknown) {
    logger.error('[webhooks] Retry failed', { error: err instanceof Error ? err.message : String(err) });
    return 0;
  }
}

/**
 * #2390 — retire queued deliveries whose integration is gone.
 *
 * `retryFailedWebhooks` will not send them, which stops the outbound traffic but
 * leaves the rows sitting at `failed` with attempts still on the clock forever:
 * the backlog warning keeps counting them and the tenant's delivery log keeps
 * showing a retry that will never happen. `dead_letter` is the existing terminal
 * state (there is no CHECK on `webhook_queue.status`, and `lib/webhooks/dlq.ts`
 * already treats dead-lettered rows as out of the retry loop), so the row stops
 * lying about what is going to happen to it.
 *
 * Returns the number retired. Never sends anything.
 */
export async function drainDeletedWebhookQueue(): Promise<number> {
  try {
    const drained = await db.update(webhookQueue)
      .set({
        status: 'dead_letter',
        errorMessage: 'Webhook integration was deleted; the queued delivery was retired without sending',
        nextRetryAt: null,
      })
      .where(and(
        eq(webhookQueue.status, 'failed'),
        parentDeleted
      ))
      .returning({ id: webhookQueue.id });

    if (drained.length > 0) {
      logger.warn('[webhooks] retired queued deliveries for deleted integrations', {
        count: drained.length,
      });
    }
    return drained.length;
  } catch (err: unknown) {
    logger.error('[webhooks] could not retire deliveries for deleted integrations', {
      error: err instanceof Error ? err.message : String(err),
    });
    return 0;
  }
}

/** Process a single webhook retry item. Returns true if delivery succeeded. */
async function retryWebhookItem(item: typeof webhookQueue.$inferSelect): Promise<boolean> {
  try {
    const headers = (item.headers as Record<string, string>) || {};
    // item.url originates from tenant-supplied config: guard against SSRF.
    const res = await safeFetch(item.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(item.payload),
      signal: AbortSignal.timeout(10_000),
    });
    
    if (res.ok) {
      await db.update(webhookQueue)
        .set({
          // The rest of this file, `webhooks/route.ts` delivered_count and the
          // live send path all spell this state 'delivered'. 'success' was a
          // second spelling for one state, so a delivery that succeeded *on
          // retry* was invisible to the counter next to the row it belonged to.
          status: 'delivered',
          responseStatus: res.status,
          deliveredAt: new Date(),
        })
        .where(eq(webhookQueue.id, item.id));
      return true;
    } else {
      const nextAttempt = item.attempt + 1;
      const retryDelay = getRetryDelay(nextAttempt);
      const isDeadLetter = retryDelay < 0 || nextAttempt > MAX_RETRIES;

      await db.update(webhookQueue)
        .set({
          attempt: nextAttempt,
          responseStatus: res.status,
          status: isDeadLetter ? 'dead_letter' : 'failed',
          nextRetryAt: isDeadLetter ? null : new Date(Date.now() + retryDelay),
        })
        .where(eq(webhookQueue.id, item.id));
      return false;
    }

  } catch (err: unknown) {
    const nextAttempt = item.attempt + 1;
    const retryDelay = getRetryDelay(nextAttempt);
    const blocked = err instanceof SsrfBlockedError;
    // A blocked target will never become deliverable — dead letter it now.
    const isDeadLetter = blocked || retryDelay < 0 || nextAttempt > MAX_RETRIES;
    const errorMessage = blocked
      ? `Blocked by SSRF protection: ${err.reason}`
      : (err instanceof Error ? err.message : String(err));

    await db.update(webhookQueue)
      .set({
        attempt: nextAttempt,
        errorMessage,
        status: isDeadLetter ? 'dead_letter' : 'failed',
        nextRetryAt: isDeadLetter ? null : new Date(Date.now() + retryDelay),
      })
      .where(eq(webhookQueue.id, item.id));
    return false;
  }
}
