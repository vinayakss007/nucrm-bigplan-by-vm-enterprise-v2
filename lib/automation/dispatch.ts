/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * One trigger event, all the consumers (#4624).
 *
 * The app had two automation systems that never met: `automations` rows are
 * evaluated by `evaluateAutomations` (dispatched from six routes through
 * `scheduleAutomations`), while the visual `workflows` engine could only be
 * run by hand from `/workflows/:id/run`. A workflow built with an event
 * trigger therefore never ran on that event, which is the "isolated feature"
 * shape this fixes: the same dispatched event now reaches both systems.
 *
 * `runEventWorkflows` reads the event out of `trigger_config` as
 * `{ entity, event }` (the contract #2806 established) under a fresh tenant
 * pin, because the RLS policy on `workflows` needs `app.current_tenant` and
 * the BullMQ worker has no request pin of its own.
 */
import { db } from '@/drizzle/db';
import { workflows } from '@/drizzle/schema';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { logError } from '@/lib/errors-server';
import { withFreshTenantPin } from '@/lib/db/rls';
import { getTenantCarrier } from '@/lib/db/tenant-carrier';
import { evaluateAutomations, type TriggerPayload } from './engine';
import { executeWorkflow } from './workflow-executor';

/** Rules first (existing behaviour), then every event-triggered visual workflow. */
export async function processTriggerEvent(payload: TriggerPayload): Promise<void> {
  // #4754: an inbound webhook is a trigger KIND. It must reach `webhook`
  // workflows, and must not be evaluated as an entity event (there is no
  // entity called "webhook").
  if (payload.event === 'webhook.received') {
    await runWebhookWorkflows(payload);
    return;
  }
  await evaluateAutomations(payload);
  await runEventWorkflows(payload);
}

export async function runEventWorkflows(payload: TriggerPayload): Promise<void> {
  await withFreshTenantPin(
    payload.tenantId,
    payload.userId ?? getTenantCarrier()?.userId,
    () => runEventWorkflowsInner(payload),
  );
}

async function runEventWorkflowsInner(payload: TriggerPayload): Promise<void> {
  const [entity, event] = payload.event.split('.');
  if (!entity || !event) return;

  try {
    const matching = await db
      .select({ id: workflows.id })
      .from(workflows)
      .where(and(
        eq(workflows.tenantId, payload.tenantId),
        eq(workflows.triggerType, 'event'),
        eq(workflows.status, 'active'),
        eq(workflows.isActive, true),
        isNull(workflows.deletedAt),
        sql`${workflows.triggerConfig}->>'entity' = ${entity}`,
        sql`${workflows.triggerConfig}->>'event' = ${event}`,
      ));

    for (const workflow of matching) {
      try {
        await executeWorkflow({
          tenantId: payload.tenantId,
          userId: payload.userId,
          workflowId: workflow.id,
          contactId: payload.contactId,
          dealId: payload.dealId,
          inputData: payload.data,
        });
      } catch (err) {
        // One broken workflow must not stop the others the event matched.
        void logError({
          error: err,
          context: `automation/workflow-event ${workflow.id}`,
          tenantId: payload.tenantId,
        });
      }
    }
  } catch (err) {
    void logError({ error: err, context: 'automation/runEventWorkflows', tenantId: payload.tenantId });
  }
}

/** Run every active `webhook`-kind workflow for an inbound webhook request (#4754). */
export async function runWebhookWorkflows(payload: TriggerPayload): Promise<void> {
  await withFreshTenantPin(
    payload.tenantId,
    payload.userId ?? getTenantCarrier()?.userId,
    () => runWebhookWorkflowsInner(payload),
  );
}

async function runWebhookWorkflowsInner(payload: TriggerPayload): Promise<void> {
  try {
    const matching = await db
      .select({ id: workflows.id })
      .from(workflows)
      .where(and(
        eq(workflows.tenantId, payload.tenantId),
        eq(workflows.triggerType, 'webhook'),
        eq(workflows.status, 'active'),
        eq(workflows.isActive, true),
        isNull(workflows.deletedAt),
      ));

    for (const workflow of matching) {
      try {
        await executeWorkflow({
          tenantId: payload.tenantId,
          userId: payload.userId,
          workflowId: workflow.id,
          contactId: payload.contactId,
          dealId: payload.dealId,
          inputData: payload.data,
        });
      } catch (err) {
        // One broken workflow must not stop the others the request matched.
        void logError({ error: err, context: `automation/workflow-webhook ${workflow.id}`, tenantId: payload.tenantId });
      }
    }
  } catch (err) {
    void logError({ error: err, context: 'automation/runWebhookWorkflows', tenantId: payload.tenantId });
  }
}
