/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
// Background Worker for NuCRM SaaS
// Handles scheduled jobs, email sending, webhook delivery, etc.

import { Worker, QueueEvents, UnrecoverableError } from 'bullmq';
import IORedis from 'ioredis';
import { and, desc, eq } from 'drizzle-orm';
import { integrations, leadWarmingMessages } from '@/drizzle/schema';
import { NO_USER_SENTINEL, withTenantContext, type RlsTransaction } from '@/lib/db/rls';
import { createNotification, type NotificationType } from '@/lib/notifications';
import { registerProcessErrorHandlers } from '@/lib/process-errors';
import { redactEmail, redactPhone, redactUrl } from '@/lib/logger/pii';
import { logger } from '@/lib/logger';
import { escapeHtml } from '@/lib/email/escape-html';
import { logError } from '@/lib/errors-server';
import { materializeFileSecrets } from '@/lib/secrets-file';
import { errorText } from '@/lib/error-redaction';
import { safeFetch, SsrfBlockedError } from '@/lib/security/ssrf';
import { JOB_TYPES } from '@/lib/queue/index';
import { resolvePoolSizing } from '@/lib/db/pool-budget';
import { fitWorkerConcurrency, describeConcurrencyPlan } from '@/lib/db/pool-concurrency';
import type { AnalyticsEvent } from '@/lib/analytics/store';

// #2123: read bind-mounted secret files into process.env before any config is
// captured below, so the worker can run without secrets in container metadata.
materializeFileSecrets();

registerProcessErrorHandlers('worker');

const REDIS_URL = process.env['REDIS_URL'] || 'redis://localhost:6379';

// Retention for finished jobs — without this the completed/failed sets grow
// unbounded and Redis slowly fills up (Issue #1182). Completed jobs are kept
// for 1 hour (max 1000) so dashboards can still show recent activity; failed
// jobs are kept 24h for post-mortem, then evicted by BullMQ on the next job.
const JOB_RETENTION = {
  removeOnComplete: { age: 3600, count: 1000 },
  removeOnFail: { age: 86400 },
} as const;

// BullMQ Workers issue blocking Redis commands (BRPOPLPUSH/BZPOPMIN), so every
// worker MUST have its own dedicated connection — sharing one causes workers to
// block each other and stalls queues. maxRetriesPerRequest: null is required
// for blocking connections. Connections are tracked here so they can be closed
// on shutdown (BullMQ does not close user-supplied connections).
const redisConnections: IORedis[] = [];

function createRedisConnection(): IORedis {
  const conn = new IORedis(REDIS_URL, {
    // Required: null so blocking commands never reject on retry limit
    maxRetriesPerRequest: null,
    retryStrategy: (times) => {
      if (times > 20) {
        logger.error(`[Worker] Redis connection failed after ${times} retries. Exiting.`);
        process.exit(1);
      }
      const delay = Math.min(times * 500, 30_000);
      logger.warn(`[Worker] Redis retry #${times} in ${delay}ms...`);
      return delay;
    },
    reconnectOnError: (err) => {
      const targetErrors = ['READONLY', 'ECONNRESET', 'ETIMEDOUT'];
      return targetErrors.some(e => err.message.includes(e));
    },
  });

  conn.on('error', (err) => {
    logger.error('[Worker] Redis connection error:', { error: err.message });
  });

  conn.on('connect', () => {
    logger.info('[Worker] Redis connected successfully');
  });

  conn.on('reconnecting', () => {
    logger.warn('[Worker] Redis reconnecting...');
  });

  redisConnections.push(conn);
  return conn;
}

/**
 * #3299: a URL a tenant typed is not a URL we may simply open. `safeFetch` resolves the name and
 * refuses any private/reserved answer before a socket is opened, then re-validates every redirect
 * hop — which is the check the save-time gate cannot be, because a hostname that resolves publicly
 * when the hook is created can resolve to 169.254.169.254 by delivery time. The other five webhook
 * delivery sites already go through it; these two consumers were the remaining raw `fetch`es.
 *
 * A block is permanent for this job — the address will still be private on the next attempt — so it
 * leaves as `UnrecoverableError`, which is how BullMQ is told not to burn the remaining retries.
 */
async function postToTenantUrl(url: string, init: RequestInit): Promise<Response> {
  try {
    return await safeFetch(url, init);
  } catch (err) {
    if (err instanceof SsrfBlockedError) {
      throw new UnrecoverableError(`Blocked by SSRF protection: ${err.reason}`);
    }
    throw err;
  }
}

// Separate non-blocking connection for the health-check heartbeat writes
const heartbeatConnection = createRedisConnection();

logger.info('[Worker] Background worker starting...');
logger.info('[Worker] Redis URL:', { url: REDIS_URL.replace(/\/\/.*:.*@/, '//*****@') });

const startTime = Date.now();

// Finding 5: the queues below asked for 39 concurrent jobs against a pool of
// about 6 (#5269). Scale them to the pool share, keeping these numbers as the
// ceiling. tenantCleanup and backup stay at 1 and count toward the total.
const JOB_POOL_MAX = resolvePoolSizing(process.env).size;
const JOB_PLAN = fitWorkerConcurrency({
  email: 5, notification: 5, bulkEmail: 3, automation: 5, analytics: 5, leadWarming: 3,
  whatsappWebhook: 2, webhook: 5, tenantCleanup: 1, export: 2, backup: 1, contactImport: 2,
}, JOB_POOL_MAX);
const JOB_CONCURRENCY = JOB_PLAN.concurrency as Record<
  'email' | 'notification' | 'bulkEmail' | 'automation' | 'analytics' | 'leadWarming' |
  'whatsappWebhook' | 'webhook' | 'export' | 'contactImport', number>;
if (JOB_PLAN.fits) logger.info(describeConcurrencyPlan(JOB_PLAN, JOB_POOL_MAX));
else logger.warn(describeConcurrencyPlan(JOB_PLAN, JOB_POOL_MAX));
// Email queue worker
const emailWorker = new Worker(
  'send-email',
  async (job) => {
    const { to, subject, body, html, contactId, tenantId, warmingMessageId } = job.data;
    // Redact PII in logs
    const maskedEmail = redactEmail(to);
    logger.info(`[Email Worker] Processing job: ${job.id} - Sending email to ${maskedEmail}`);
    
    try {
      const { sendEmail } = await import('@/lib/email/service');
      const result = await sendEmail({
        to,
        subject,
        html: html || body,
        text: body,
        contactId,
        tenantId, // finder3 #10: recorded so this send's bounces reach its workspace
      });

      // #2998: sendEmail resolves with {success:false} on provider rejection
      // instead of throwing, so the old code marked rejected mail as sent.
      // Throwing hands the job back to BullMQ for its retry schedule.
      if (!result.success) {
        logger.error(`[Email Worker] Rejected for ${maskedEmail}: ${result.error ?? 'unknown provider error'}`);
        throw new Error(result.error ?? 'Email rejected by provider');
      }

      logger.info(`[Email Worker] Email sent successfully to ${maskedEmail}`);
      // Report delivery onto the lead-warming row. Bookkeeping failures are
      // logged, never thrown: a throw here would retry (and re-send) an email
      // that already went out.
      if (warmingMessageId && tenantId) {
        try {
          await withTenantContext(tenantId, NO_USER_SENTINEL, (tx) =>
            tx.update(leadWarmingMessages)
              .set({ status: 'sent', sentAt: new Date() })
              .where(eq(leadWarmingMessages.id, warmingMessageId)));
        } catch (statusErr) {
          logger.error('[Email Worker] Could not mark warming message sent', { error: errorText(statusErr) });
        }
      }
      // #1288: the job return value is persisted in Redis (BullMQ completed
      // set). Never store the raw recipient address there — return the masked
      // form so PII does not sit in Redis.
      return { sent: true, to: maskedEmail, messageId: result?.messageId };
    } catch (error) {
      logger.error(`[Email Worker] Failed to send email to ${maskedEmail}:`, { error: errorText(error) });
      // Last attempt only: mark the warming row failed so it does not sit in
      // 'queued' forever. Earlier attempts stay queued for the BullMQ retry.
      const maxAttempts = job.opts?.attempts ?? 1;
      if (warmingMessageId && tenantId && job.attemptsMade + 1 >= maxAttempts) {
        try {
          await withTenantContext(tenantId, NO_USER_SENTINEL, (tx) =>
            tx.update(leadWarmingMessages)
              .set({ status: 'failed', errorMessage: errorText(error).slice(0, 500) })
              .where(eq(leadWarmingMessages.id, warmingMessageId)));
        } catch (statusErr) {
          logger.error('[Email Worker] Could not mark warming message failed', { error: errorText(statusErr) });
        }
      }
      throw error;
    }
  },
  { connection: createRedisConnection(), concurrency: JOB_CONCURRENCY.email, ...JOB_RETENTION }
);

// Notification queue worker
const notificationWorker = new Worker(
  'send-notification',
  async (job) => {
    const { userId, tenantId, title, message, type, data } = job.data;
    logger.info(`[Notification Worker] Processing job: ${job.id} - Sending notification to user ${userId}`);
    
    try {
      // #3290: this used to be an insert into `notifications` on the pool, whose connections
      // `lib/db/pool.ts` has just cleared of every `app.*` GUC. `notifications` carries
      // tenant_isolation FOR ALL (0019) with
      // `WITH CHECK (tenant_id = current_setting('app.current_tenant')::uuid)`,
      // so every job raised 42501, was retried three times, and landed in the failed set — no
      // in-app notification was ever written. `createNotification` is the same insert with the
      // context already around it (`lib/notifications.ts`), and the one copy of that write: #3288
      // showed what happens when a second copy exists — one gets fixed and the other stays dead.
      //
      // Its `false` means "the row did not land after a retry". Returning `{sent:true}` for that
      // would be this issue's own failure shape, so the job fails and BullMQ's retry/failed set
      // sees a real reason.
      const stored = await createNotification({
        userId,
        tenantId,
        title,
        body: message,
        type: (type || 'system') as NotificationType,
        metadata: data || {},
      });
      if (!stored) {
        throw new Error(`[Notification Worker] notification for user ${userId} was not persisted (tenant ${tenantId})`);
      }

      logger.info(`[Notification Worker] Notification sent to user ${userId}`);
      return { sent: true, userId };
    } catch (error) {
      logger.error(`[Notification Worker] Failed to send notification:`, { error: errorText(error) });
      throw error;
    }
  },
  { connection: createRedisConnection(), concurrency: JOB_CONCURRENCY.notification, ...JOB_RETENTION }
);

// Bulk emails worker
// FIXED: Process emails in parallel batches of 10 instead of sequentially
const BULK_BATCH_SIZE = 10;

const bulkEmailWorker = new Worker(
  'send-bulk-emails',
  async (job) => {
    const { subject, body, tenantId } = job.data;
    type BulkEmailRecipient = { contact_id?: string; email: string; first_name?: string; last_name?: string };
    const recipients = (job.data.recipients ?? []) as BulkEmailRecipient[];
    logger.info(`[Bulk Email Worker] Processing job: ${job.id} - Sending to ${recipients.length} recipients`);
    
    // #1292/#1288: the per-recipient result is returned from the processor and
    // persisted in the BullMQ completed set (Redis). Store the masked email so
    // no raw recipient address sits in Redis or shows up in a job dump.
    const results: Array<{ email: string; success: boolean; error?: string }> = [];
    const [{ sendEmail }, { unsubscribeFooter }] = await Promise.all([import('@/lib/email/service'), import('@/lib/email/unsubscribe-footer')]);

    // Process in parallel batches to reduce total time
    for (let i = 0; i < recipients.length; i += BULK_BATCH_SIZE) {
      const batch = recipients.slice(i, i + BULK_BATCH_SIZE);
      const batchResults = await Promise.allSettled(
        batch.map(async (recipient) => {
          // #1170/#1191/#1272: HTML-escape first_name before interpolating it
          // into the HTML body, otherwise a contact name containing markup
          // (e.g. <script>) is injected verbatim — stored XSS in outgoing mail.
          // The plaintext part uses the raw value (no markup interpretation).
          const rawFirstName = recipient.first_name || '';
          const safeFirstName = escapeHtml(String(rawFirstName));
          const sendResult = await sendEmail({
            to: recipient.email, subject, contactId: recipient.contact_id, // contactId -> RFC 8058 List-Unsubscribe headers
            tenantId, // finder3 #10: recorded so this send's bounces reach its workspace
            html: body.replace(/\{first_name\}/g, safeFirstName) + unsubscribeFooter(recipient.contact_id).html,
            text: body.replace(/\{first_name\}/g, rawFirstName) + unsubscribeFooter(recipient.contact_id).text,
          });
          // #2998: a provider rejection comes back as {success:false}, never
          // throws — without this check every recipient was reported as sent.
          if (!sendResult.success) {
            throw new Error(sendResult.error ?? 'Email rejected by provider');
          }
          return { email: redactEmail(recipient.email), success: true };
        })
      );

      for (let j = 0; j < batchResults.length; j++) {
        const result = batchResults[j]!;
        const recipient = batch[j]!;
        if (result.status === 'fulfilled') {
          results.push(result.value);
        } else {
          logger.error(`[Bulk Email Worker] Failed for ${redactEmail(recipient.email)}:`, { error: result.reason?.message });
          results.push({ email: redactEmail(recipient.email), success: false, error: result.reason?.message });
        }
      }
    }
    
    logger.info(`[Bulk Email Worker] Completed: ${results.filter(r => r.success).length}/${results.length} sent`);
    return { total: recipients.length, success: results.filter(r => r.success).length, results };
  },
  { connection: createRedisConnection(), concurrency: JOB_CONCURRENCY.bulkEmail, ...JOB_RETENTION }
);

// Automation queue worker
const automationWorker = new Worker(
  'run-automation',
  async (job) => {
    const { automationId, contactId, dealId, tenantId, userId, triggerData, eventType } = job.data;
    logger.info(`[Automation Worker] Processing job: ${job.id} - Automation ${automationId}`);
    
    try {
      const { processTriggerEvent } = await import('@/lib/automation/dispatch');
      await processTriggerEvent({
        tenantId,
        // #4055: preserve the triggering actor (was dropped here, so run rows
        // recorded triggeredBy=null for queue-dispatched evaluations).
        userId: userId || undefined,
        event: eventType || 'contact.created',
        data: triggerData || {},
        contactId: contactId || undefined,
        dealId: dealId || undefined,
      });
      
      logger.info(`[Automation Worker] Automation ${automationId} completed successfully`);
      return { success: true, automationId };
    } catch (error) {
      logger.error(`[Automation Worker] Failed:`, { error: errorText(error) });
      throw error;
    }
  },
  { connection: createRedisConnection(), concurrency: JOB_CONCURRENCY.automation, ...JOB_RETENTION }
);

// Analytics ingest worker (#4806): the tracking firehose writes here instead
// of competing with web requests for the app pool.
const analyticsWorker = new Worker(
  'analytics-event',
  async (job) => {
    const { getAnalyticsStore } = await import('@/lib/analytics/store');
    await getAnalyticsStore().recordEvent(job.data as AnalyticsEvent);
  },
  { connection: createRedisConnection(), concurrency: JOB_CONCURRENCY.analytics, ...JOB_RETENTION }
);

// Lead warming worker (premium feature: auto-send festival/birthday greetings)
const leadWarmingWorker = new Worker(
  'send-lead-warming',
  async (job) => {
    const { type, tenantId, campaignId, contactId, phone, message, templateName, eventName } = job.data;
    logger.info(`[Lead Warming Worker] Processing job: ${job.id} - ${type} for ${contactId}`);

    try {
      if (type === 'whatsapp') {
        // Send WhatsApp via Meta Cloud API
        //
        // #3290: the tenant id in a job payload is a *claim*, and until this line nothing checked
        // it. `lib/db/request-connection.ts` pins one context per HTTP request and there is no
        // request here, so every statement in this handler ran on a pool connection whose `app.*`
        // GUCs `lib/db/pool.ts` had cleared: the integration SELECT below matched zero rows, the
        // claim matched zero rows, and each zero was reported as a finding about the data instead
        // of a missing privilege. `withTenantContext` is what makes the claim a checked one.
        //
        // One short context per statement, deliberately not one transaction spanning the Meta
        // round-trip: `SET LOCAL` dies at COMMIT, and holding a pooled connection across a 15 s
        // HTTP call is how a queue stalls the pool.
        //
        // `NO_USER_SENTINEL` because the payload genuinely has no actor — a birthday greeting is
        // not sent by a logged-in user. `integrations` and `lead_warming_messages` are isolated by
        // 0031 on `app.current_tenant` alone, and the sentinel matches no `users` row, so any
        // policy keyed on the actor stays closed.
        const asTenant = <T>(fn: (tx: RlsTransaction) => Promise<T>): Promise<T> =>
          withTenantContext(tenantId, NO_USER_SENTINEL, fn);

        const byMessage = (status: 'queued' | 'sending') => and(
          eq(leadWarmingMessages.campaignId, campaignId),
          eq(leadWarmingMessages.contactId, contactId),
          eq(leadWarmingMessages.status, status),
          eq(leadWarmingMessages.channel, 'whatsapp')
        );

        const markFailed = (errorMessage: string, from: 'queued' | 'sending') =>
          asTenant((tx) => tx.update(leadWarmingMessages)
            .set({ status: 'failed', errorMessage })
            .where(byMessage(from)));

        const [integration] = await asTenant((tx) =>
          tx.select()
            .from(integrations)
            .where(and(
              eq(integrations.tenantId, tenantId),
              eq(integrations.type, 'whatsapp'),
              eq(integrations.isActive, true)
            ))
            .orderBy(desc(integrations.createdAt))
            .limit(1));

        if (!integration) {
          logger.warn(`[Lead Warming] No WhatsApp integration for tenant ${tenantId}`);
          // Update message status
          await markFailed('WhatsApp not configured', 'queued');
          return { sent: false, error: 'WhatsApp not configured' };
        }

        type WhatsAppIntegrationConfig = { phone_number_id?: string; access_token?: string; token_expires_at?: string | number | Date | null; expires_at?: string | number | Date | null; [key: string]: unknown };
        const config = (integration.config ?? null) as WhatsAppIntegrationConfig | null;
        const phoneNumberId = config?.phone_number_id;
        const accessToken = config?.access_token;

        if (!phoneNumberId || !accessToken) {
          throw new Error('WhatsApp credentials incomplete');
        }

        // #1294: proactive expiry check. Meta access tokens expire (long-lived
        // tokens last ~60 days; system-user tokens can be set to never expire).
        // When the integration config carries a known expiry, honour it BEFORE
        // calling Meta so we fail fast with an actionable error instead of
        // burning an API round-trip on a token we already know is dead. This is
        // forward-compatible: the save flow can persist `token_expires_at`; when
        // absent we fall back to the reactive 401/190 detection below (unchanged
        // behaviour for existing integrations).
        const { isTokenExpired, getTokenExpiry, isStaleTokenResponse } = await import('@/lib/whatsapp/token');
        if (isTokenExpired(config)) {
          const expiresAt = getTokenExpiry(config)!;
          await logError({
            error: new Error(
              `WhatsApp access token expired at ${expiresAt.toISOString()} — re-connect the WhatsApp integration.`
            ),
            context: 'worker:lead-warming:whatsapp:token-expired',
            tenantId,
            level: 'error',
            metadata: { integrationId: integration.id, tokenExpiresAt: expiresAt.toISOString() },
          });
          await markFailed('WhatsApp token expired — re-connect the integration', 'queued');
          return { sent: false, error: 'WhatsApp token expired' };
        }

        // M-E: claim the message BEFORE sending. Atomically flip queued->sending
        // and only proceed if this attempt actually won the row. On a retry
        // (after a successful send whose status update didn't persist, or a
        // duplicate job) there is no 'queued' row left to claim, so we skip the
        // send instead of messaging the contact twice.
        const claimed = await asTenant((tx) =>
          tx.update(leadWarmingMessages)
            .set({ status: 'sending' })
            .where(byMessage('queued'))
            .returning({ id: leadWarmingMessages.id }));

        if (claimed.length === 0) {
          // #3290 ask 2: zero rows used to be read as "already processed", which is a *success-
          // looking* answer for the case where the row never existed — the same conflation that
          // made #3288's route answer `{"ok":true}` for a token it never created. So ask the row,
          // under the same checked context: a duplicate is a row in a terminal state, and anything
          // else fails the job loudly instead of logging a skip.
          const [row] = await asTenant((tx) =>
            tx.select({ id: leadWarmingMessages.id, status: leadWarmingMessages.status })
              .from(leadWarmingMessages)
              .where(and(
                eq(leadWarmingMessages.campaignId, campaignId),
                eq(leadWarmingMessages.contactId, contactId),
                eq(leadWarmingMessages.channel, 'whatsapp')
              ))
              .limit(1));

          if (!row) {
            throw new Error(
              `no-op claim: no lead_warming_messages row for campaign ${campaignId} ` +
              `contact ${contactId} in tenant ${tenantId}`
            );
          }
          logger.info(`[Lead Warming] WhatsApp message already ${row.status} — skipping duplicate send`);
          return { sent: false, skipped: true, reason: 'already_processed' };
        }

        const requestBody = templateName
          ? {
              messaging_product: 'whatsapp',
              to: phone.replace(/[^0-9]/g, ''),
              type: 'template',
              template: { name: templateName, language: { code: 'en' } },
            }
          : {
              messaging_product: 'whatsapp',
              to: phone.replace(/[^0-9]/g, ''),
              type: 'text',
              text: { body: message },
            };

        const response = await fetch(
          `https://graph.facebook.com/v17.0/${phoneNumberId}/messages`,
          {
            method: 'POST',
            headers: {
              'Authorization': `Bearer ${accessToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(requestBody),
            signal: AbortSignal.timeout(15_000),
          }
        );

        if (!response.ok) {
          const errData = await response.json().catch(() => ({ error: { message: `HTTP ${response.status}` } }));
          const errMsg = errData.error?.message || `HTTP ${response.status}`;

          // #1294: the WhatsApp access_token stored in integration.config has no
          // refresh flow here — a long-lived Meta token still expires (or is
          // revoked), and once stale every send just fails. Meta signals this
          // with HTTP 401 and OAuthException code 190 (also 102/463 for
          // session/expiry cases). Surface it as a clear, actionable structured
          // error so an operator knows to re-connect WhatsApp, instead of the
          // failure being buried as a generic per-message error.
          // FOLLOW-UP: implement automatic Meta token refresh/rotation (out of
          // scope here — no refresh infrastructure exists yet).
          const errCode = errData.error?.code;
          const isStaleToken = isStaleTokenResponse(response.status, errCode);
          if (isStaleToken) {
            await logError({
              error: new Error(`WhatsApp access token stale/expired — re-connect the WhatsApp integration. (${errMsg})`),
              context: 'worker:lead-warming:whatsapp:stale-token',
              tenantId,
              level: 'error',
              metadata: {
                integrationId: integration.id,
                httpStatus: response.status,
                metaErrorCode: errCode,
              },
            });
          }

          // Release the claim back to failed so the failure is visible and the
          // row isn't stuck in 'sending'. (We do NOT requeue: the message may
          // have been delivered; a stuck 'sending' row is safer than a resend.)
          await markFailed(
            (isStaleToken ? `WhatsApp token expired: ${errMsg}` : errMsg).slice(0, 500),
            'sending'
          );
          throw new Error(errMsg);
        }

        // Update message status to sent (claimed as 'sending' above)
        await asTenant((tx) =>
          tx.update(leadWarmingMessages)
            .set({ status: 'sent', sentAt: new Date() })
            .where(byMessage('sending')));

        // Redact phone number in logs
        const maskedPhone = redactPhone(phone);
        logger.info(`[Lead Warming] WhatsApp sent to ${maskedPhone} for ${eventName}`);
        return { sent: true, phone: maskedPhone, event: eventName }; // #4502: job returns persist in Redis — never store the raw number (maskedPhone is already computed above)
      }

      // For email type, it's already handled by send-email queue
      return { sent: true };
    } catch (error) {
      logger.error(`[Lead Warming Worker] Failed:`, { error: errorText(error) });
      throw error;
    }
  },
  { connection: createRedisConnection(), concurrency: JOB_CONCURRENCY.leadWarming, ...JOB_RETENTION }
);

// WhatsApp webhook worker (#1256) — retried consumption of inbound
// payloads; the API route enqueues here and falls back to inline only if
// the queue is unreachable.
const whatsappWebhookWorker = new Worker(
  'whatsapp-webhook',
  async (job) => {
    const { processWhatsAppPayload } = await import('@/lib/whatsapp/webhook-processor');
    await processWhatsAppPayload(job.data);
  },
  { connection: createRedisConnection(), concurrency: JOB_CONCURRENCY.whatsappWebhook, ...JOB_RETENTION }
);

// Webhook delivery worker
const webhookWorker = new Worker(
  'webhooks',
  async (job) => {
    const { url, payload, headers, webhookId: _webhookId, deliveryId, webhookQueueId, serializedPayload, tenantId } = job.data;
    // #1293: redact the URL — webhook targets can carry tokens/keys in the query string.
    logger.info(`[Webhook Worker] Processing job: ${job.id} - Delivering to ${redactUrl(url || '')}`);
    
    try {
      if (webhookQueueId) {
        if (!tenantId) {
          throw new Error(`Webhook job ${job.id} carries webhookQueueId ${webhookQueueId} but no tenantId`);
        }
        const { processQueuedWebhookDelivery } = await import('@/lib/webhooks/queued-delivery');
        const delivered = await processQueuedWebhookDelivery(webhookQueueId, tenantId, serializedPayload);
        return { delivered, webhookQueueId };
      }

      const { processWebhookDelivery } = await import('@/lib/webhooks/delivery');
      
      if (deliveryId) {
        // #3312: webhook_deliveries is FORCE-RLS; the row can only be read and
        // updated under the tenant that owns it. A job without one cannot
        // deliver anything, and failing is honest — silently returning
        // "delivered" is the zero-row bug this binding removes.
        if (!tenantId) {
          throw new Error(`Webhook job ${job.id} carries deliveryId ${deliveryId} but no tenantId`);
        }
        await processWebhookDelivery(deliveryId, tenantId);
        return { delivered: true, deliveryId };
      }
      
      // Direct send fallback
      const response = await postToTenantUrl(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(headers || {}),
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10_000),
      });
      
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }
      
      return { delivered: true, url: redactUrl(url), status: response.status }; // #4502: webhook URLs can carry tokens; job returns persist in Redis
    } catch (error) {
      logger.error(`[Webhook Worker] Failed to deliver webhook:`, { error: errorText(error) });
      throw error;
    }
  },
  { connection: createRedisConnection(), concurrency: JOB_CONCURRENCY.webhook, ...JOB_RETENTION }
);

const tenantCleanupWorker = new Worker(
  'tenant-cleanup',
  async (job) => {
    const { tenantId } = job.data;
    logger.info(`[Tenant Cleanup Worker] Processing job: ${job.id} - Cleaning up tenant ${tenantId}`);
    try {
      const { processTenantCleanup } = await import('@/lib/tenant-cleanup');
      const result = await processTenantCleanup(tenantId);
      if (result.needsManual.length > 0) {
        logger.warn(
          `[Tenant Cleanup Worker] Tenant ${tenantId} still has external resources: ${result.needsManual.join(', ')}`,
        );
      }
      // Report what happened, not what we wish happened. The old hardcoded
      // { cleaned: true } hid live Stripe/S3/OAuth resources for deleted tenants.
      return result;
    } catch (error) {
      logger.error(`[Tenant Cleanup Worker] Failed to clean up tenant:`, { error: errorText(error) });
      throw error;
    }
  },
  { connection: createRedisConnection(), concurrency: 1, ...JOB_RETENTION }
);

// CSV export worker (#H1) — previously enqueued by enqueueExport() with NO
// consumer, so async exports were silently dropped. Generates the CSV
// (bounded by MAX_EXPORT_ROWS, #H2) and, when a callbackUrl was supplied,
// POSTs the result there so the requester is notified.
const exportWorker = new Worker(
  'export-csv',
  async (job) => {
    const { tenantId, userId } = job.data;
    const payload = job.data.payload ?? {};
    const entityType = payload.type;
    const filters = payload.filters ?? {};
    const callbackUrl = payload.callbackUrl as string | undefined;
    logger.info(`[Export Worker] Processing job: ${job.id} - ${entityType} for tenant ${tenantId}`);

    const { generateExportData } = await import('@/lib/export');
    const csv = await generateExportData({ tenantId, userId, entityType, filters });

    if (callbackUrl) {
      // #H1: deliver the finished export to the requester's callback. redactUrl
      // keeps any token in the callback query string out of the logs. #3299: the callback is
      // tenant-supplied too, so it goes through the same gate as a webhook target.
      const res = await postToTenantUrl(callbackUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/csv; charset=utf-8' },
        body: csv,
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`Export callback failed: HTTP ${res.status}`);
      logger.info(`[Export Worker] Delivered ${entityType} export to ${redactUrl(callbackUrl)}`);
    } else {
      logger.warn(`[Export Worker] ${entityType} export for tenant ${tenantId} produced no callbackUrl — result not delivered`);
    }
    return { rows: csv.split('\n').length - 1, entityType };
  },
  { connection: createRedisConnection(), concurrency: JOB_CONCURRENCY.export, ...JOB_RETENTION }
);

// Backup / restore worker (#4993) — moved out of the HTTP request so a long
// pg_dump no longer holds a web slot and a pooled connection, and a proxy
// timeout can no longer report a failure for a backup that finished.
// concurrency 1: dumps never overlap. maxStalledCount 0: if the worker dies
// mid-job the job FAILS instead of being silently re-run, because re-running a
// restore could apply the same rows twice (runBackupJob also sets attempts: 1).
const backupWorker = new Worker(
  'backup',
  async (job) => {
    const { runBackupJob } = await import('@/lib/backups/backup-job');
    logger.info(`[Backup Worker] Processing job ${job.id} (${job.data?.kind})`);
    return await runBackupJob(job.data);
  },
  { connection: createRedisConnection(), concurrency: 1, maxStalledCount: 0, ...JOB_RETENTION }
);

// Contact import worker (#H1) — previously enqueued by enqueueContactImport()
// with NO consumer. Runs the SAME shared, tenant-scoped, plan-limit-aware
// import path as the synchronous endpoint (lib/import/contacts).
const contactImportWorker = new Worker(
  'contact-import',
  async (job) => {
    const { tenantId, userId } = job.data;
    const payload = job.data.payload ?? {};
    const csv: string = payload.csv ?? '';
    const options = payload.options ?? { skipDuplicates: true, updateExisting: false };
    logger.info(`[Contact Import Worker] Processing job: ${job.id} for tenant ${tenantId}`);

    const { parseContactsCsv, processContactImport } = await import('@/lib/import/contacts');
    const rows = parseContactsCsv(csv);
    if (rows.length === 0) {
      logger.warn(`[Contact Import Worker] No data rows in CSV for job ${job.id}`);
      return { imported: 0, updated: 0, skipped: 0, errors: ['No data rows found in CSV'] };
    }
    const results = await processContactImport(tenantId, userId, rows, options);
    logger.info(`[Contact Import Worker] Job ${job.id}: imported=${results.imported} updated=${results.updated} skipped=${results.skipped}`);
    return results;
  },
  { connection: createRedisConnection(), concurrency: JOB_CONCURRENCY.contactImport, ...JOB_RETENTION }
);

// ── Dead-letter / poison-message visibility (#M4) ────────────────────────────
// Previously a job that exhausted its retries just got evicted after 24h with
// NO alert — poison messages failed silently. Attach a QueueEvents('failed')
// listener per queue so a FINAL failure (attemptsMade >= configured attempts)
// is logged loudly and reported to the error pipeline for alerting.
// #3411: the names come from the queue's own registry, not a fourth copy kept
// here. A list maintained per side is how a job type ended up produced on one
// and consumed on neither.
const queueEventsList: QueueEvents[] = [];
for (const name of JOB_TYPES) {
  const qe = new QueueEvents(name, { connection: createRedisConnection() });
  qe.on('failed', async ({ jobId, failedReason }) => {
    try {
      // Only alert on FINAL failure so we don't page for a job that will still
      // be retried. We fetch the job to compare attemptsMade against attempts.
      const { Queue } = await import('bullmq');
      const q = new Queue(name, { connection: createRedisConnection() });
      const job = jobId ? await q.getJob(jobId) : null;
      const attemptsMade = job?.attemptsMade ?? 0;
      const maxAttempts = job?.opts?.attempts ?? 1;
      await q.close();
      if (attemptsMade < maxAttempts) return; // will be retried; not dead yet

      logger.error(`[DLQ] Job permanently failed in queue "${name}" (job ${jobId}): ${failedReason}`);
      await logError({
        error: new Error(`Background job permanently failed: ${failedReason}`),
        context: `worker:dlq:${name}`,
        level: 'error',
        metadata: { queue: name, jobId, attemptsMade, maxAttempts },
      });
    } catch (e) {
      logger.error(`[DLQ] Failed to record dead-letter for queue "${name}":`, { error: (e as Error).message });
    }
  });
  queueEventsList.push(qe);
}
// Health check heartbeat — writes worker status to Redis every 30s
const heartbeatInterval = setInterval(async () => {
  try {
    const info = {
      pid: process.pid,
      uptime: Math.floor((Date.now() - startTime) / 1000),
      memory: process.memoryUsage(),
      node: process.version,
      status: 'running',
      workers: {
        email: emailWorker.isRunning(),
        notification: notificationWorker.isRunning(),
        bulkEmail: bulkEmailWorker.isRunning(),
        automation: automationWorker.isRunning(),
        leadWarming: leadWarmingWorker.isRunning(),
        webhook: webhookWorker.isRunning(),
        whatsappWebhook: whatsappWebhookWorker.isRunning(),
        tenantCleanup: tenantCleanupWorker.isRunning(),
        export: exportWorker.isRunning(),
        contactImport: contactImportWorker.isRunning(),
        backup: backupWorker.isRunning(),
      },
      timestamp: new Date().toISOString(),
    };
    await heartbeatConnection.set('worker:heartbeat', JSON.stringify(info), 'EX', 60);
  } catch {
    logger.error('[worker] Heartbeat write failed');
  }
}, 30_000);

// Guard against double shutdown when both SIGTERM and SIGINT arrive.
let shuttingDown = false;

// Graceful shutdown — closes all workers, then quits every Redis connection
async function shutdown(signal: 'SIGTERM' | 'SIGINT') {
  if (shuttingDown) {
    logger.info(`[Worker] ${signal} received, shutdown already in progress`);
    return;
  }
  shuttingDown = true;
  logger.info(`[Worker] ${signal} received, shutting down gracefully...`);
  // Watchdog: force-exit if graceful shutdown hangs (e.g. a close/quit stalls).
  const forceExit = setTimeout(() => {
    logger.error('[Worker] Graceful shutdown timed out, forcing exit');
    process.exit(1);
  }, 10000);
  forceExit.unref?.();
  clearInterval(heartbeatInterval);
  await Promise.all([
    emailWorker.close(),
    notificationWorker.close(),
    bulkEmailWorker.close(),
    automationWorker.close(),
    analyticsWorker.close(),
    leadWarmingWorker.close(),
    webhookWorker.close(),
    whatsappWebhookWorker.close(),
    tenantCleanupWorker.close(),
    exportWorker.close(),
    contactImportWorker.close(),
    backupWorker.close(),
    ...queueEventsList.map((qe) => qe.close()),
  ]);
  await Promise.allSettled(
    redisConnections.map((conn) =>
      conn.quit().catch((err) => {
        logger.error('[Worker] Error quitting Redis connection:', { error: err.message });
        conn.disconnect();
      })
    )
  );
  clearTimeout(forceExit);
  process.exit(0);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));

process.on('SIGINT', () => shutdown('SIGINT'));
