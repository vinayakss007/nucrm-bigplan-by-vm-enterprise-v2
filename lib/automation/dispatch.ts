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
import { workflowExecutions, workflows } from '@/drizzle/schema';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { logError } from '@/lib/errors-server';
import { withFreshTenantPin } from '@/lib/db/rls';
import { getTenantCarrier } from '@/lib/db/tenant-carrier';
import { uuidIdSchema } from '@/lib/validation/uuid';
import { evaluateAutomations, type TriggerPayload } from './engine';
import { executeWorkflow } from './workflow-executor';
import { goalMet, readTriggerPolicy } from './workflow-snapshot';

/**
 * A tenant id that is not a uuid is a caller bug (a fixture or a slug passed
 * as an id), not a database failure. Left ungated it reached Postgres and was
 * filed as `22P02 invalid input syntax for type uuid` (#4913).
 */
function isUuidTenant(tenantId: string, context: string): boolean {
  if (uuidIdSchema.safeParse(tenantId).success) return true;
  void logError({
    error: new Error(`tenantId is not a uuid: ${tenantId}`),
    context,
    level: 'warning',
    captureToSentry: false,
  });
  return false;
}

/** Rules first (existing behaviour), then every event-triggered visual workflow. */
export async function processTriggerEvent(payload: TriggerPayload): Promise<void> {
  if (!isUuidTenant(payload.tenantId, 'automation/processTriggerEvent')) return;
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
  if (!isUuidTenant(payload.tenantId, 'automation/runEventWorkflows')) return;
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
      .select({ id: workflows.id, triggerConfig: workflows.triggerConfig })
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
        // #4758: trigger policy. A record that already meets the workflow's
        // goal does not enter it again, and a workflow can opt out of
        // re-enrollment for the same record.
        const policy = readTriggerPolicy(workflow.triggerConfig);
        if (policy.goal && goalMet(policy.goal, payload.data)) {
          void logError({
            error: new Error('workflow goal already met; run skipped'),
            context: `automation/workflow-goal ${workflow.id}`,
            tenantId: payload.tenantId,
            level: 'warning',
            captureToSentry: false,
          });
          continue;
        }
        if (!policy.allowReenrollment && await hasPreviousExecution(payload, workflow.id)) {
          void logError({
            error: new Error('workflow re-enrollment is disabled; run skipped'),
            context: `automation/workflow-reenroll ${workflow.id}`,
            tenantId: payload.tenantId,
            level: 'warning',
            captureToSentry: false,
          });
          continue;
        }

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
  if (!isUuidTenant(payload.tenantId, 'automation/runWebhookWorkflows')) return;
  await withFreshTenantPin(
    payload.tenantId,
    payload.userId ?? getTenantCarrier()?.userId,
    () => runWebhookWorkflowsInner(payload),
  );
}

async function runWebhookWorkflowsInner(payload: TriggerPayload): Promise<void> {
  try {
    const matching = await db
      .select({ id: workflows.id, triggerConfig: workflows.triggerConfig })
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
        // #4758: trigger policy. A record that already meets the workflow's
        // goal does not enter it again, and a workflow can opt out of
        // re-enrollment for the same record.
        const policy = readTriggerPolicy(workflow.triggerConfig);
        if (policy.goal && goalMet(policy.goal, payload.data)) {
          void logError({
            error: new Error('workflow goal already met; run skipped'),
            context: `automation/workflow-goal ${workflow.id}`,
            tenantId: payload.tenantId,
            level: 'warning',
            captureToSentry: false,
          });
          continue;
        }
        if (!policy.allowReenrollment && await hasPreviousExecution(payload, workflow.id)) {
          void logError({
            error: new Error('workflow re-enrollment is disabled; run skipped'),
            context: `automation/workflow-reenroll ${workflow.id}`,
            tenantId: payload.tenantId,
            level: 'warning',
            captureToSentry: false,
          });
          continue;
        }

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

/**
 * Whether this record has been through the workflow before (#4758).
 *
 * Contacts match on the execution column; other records match the trigger
 * payload id stored in `inputData`, which the executor records for every run.
 */
async function hasPreviousExecution(payload: TriggerPayload, workflowId: string): Promise<boolean> {
  const recordId = payload.contactId
    ?? payload.dealId
    ?? (typeof payload.data['id'] === 'string' ? payload.data['id'] : undefined);
  if (!recordId) return false;

  const [previous] = await db
    .select({ id: workflowExecutions.id })
    .from(workflowExecutions)
    .where(and(
      eq(workflowExecutions.workflowId, workflowId),
      eq(workflowExecutions.tenantId, payload.tenantId),
      payload.contactId
        ? eq(workflowExecutions.contactId, payload.contactId)
        : sql`${workflowExecutions.inputData}->>'id' = ${recordId}`,
    ))
    .limit(1);

  return Boolean(previous);
}
