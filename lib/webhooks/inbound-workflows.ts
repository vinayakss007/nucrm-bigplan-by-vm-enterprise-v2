/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * Hand an inbound webhook request to `webhook`-kind workflows (#4754).
 *
 * Lives here rather than inline because `app/api/webhooks/inbound/route.ts` is
 * at the file-size ratchet. Dispatch goes through the existing
 * `run-automation` queue path: the worker reconstructs the trigger payload and
 * `processTriggerEvent` routes `webhook.received` to `runWebhookWorkflows`.
 */
import { logError } from '@/lib/errors-server';
import { scheduleAutomations } from '@/lib/automation/schedule';

export interface InboundWorkflowInput {
  tenantId: string;
  userId?: string;
  data: Record<string, unknown>;
}

export function scheduleInboundWorkflows(input: InboundWorkflowInput): void {
  scheduleAutomations({
    tenantId: input.tenantId,
    userId: input.userId,
    event: 'webhook.received',
    data: input.data,
  }).catch((err) => { void logError({ error: err, context: 'webhooks/inbound workflow dispatch' }); });
}
