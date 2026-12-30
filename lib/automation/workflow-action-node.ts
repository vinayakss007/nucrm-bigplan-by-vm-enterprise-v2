/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/** Action-node execution, split out of workflow-executor.ts for the #4755 wait work. */
import { db } from '@/drizzle/db';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import {
  workflowActionLogs,
  workflowExecutionLogs,
  contacts,
  deals,
  tasks,
  callLogs,
  tenants,
} from '@/drizzle/schema';
import { eq, and, isNull, sql } from 'drizzle-orm';
import { sendEmail } from '@/lib/email/service';
import { renderEmailLayout } from '@/lib/email/layout';
import {
  interpolate,
  interpolateHtml,
} from './workflow-values';
import { createNotification } from '@/lib/notifications';
import { safeFetch } from '@/lib/security/ssrf';
import { runSmsChannelAction, runWhatsAppChannelAction } from './send-channels';
import type { ConfigValue } from './types';
import type { UndoRecord } from './workflow-undo';
import { captureError } from '@/lib/capture-error';

/**
 * An external send (email, SMS, WhatsApp, webhook, notification) queued while
 * the graph is walked and delivered only after the walk's transaction commits.
 *
 * The walk runs inside a DB transaction. A send made inside it could not be
 * rolled back: a later failure undid the run's DB writes but not the message,
 * and a retry sent it again. Queueing the send means a rolled-back segment
 * never delivers anything. The recipient, subject and body are resolved when
 * the action is queued, so the send uses the context at its place in the graph.
 */
export interface DeferredAction {
  actionType: string;
  data: Record<string, unknown>;
  executionId: string;
  tenantId: string;
  send: () => Promise<void>;
  undo: UndoRecord;
}

export async function executeActionNode(
  dbOrTx: NodePgDatabase | typeof db,
  actionType: string,
  data: Record<string, unknown>,
  executionId: string,
  tenantId: string,
  userId: string | undefined,
  ctx: Record<string, unknown>,
  actionFailures: string[],
  dryRun: boolean,
  outbox: DeferredAction[],
): Promise<void> {
  const actionLog = {
    executionId,
    tenantId,
    actionId: null as string | null,
    status: 'running' as string,
    startedAt: new Date(),
  };
  // #4737: what reversing this action would take, recorded next to its result.
  let undo: UndoRecord | null = null;
  // Set by the external-send branches; queued below instead of run in the transaction.
  let deferred: Pick<DeferredAction, 'send' | 'undo'> | null = null;

  try {
    // #4737: a dry run records the intent and performs nothing.
    if (dryRun) {
      actionLog.status = 'skipped';
      await dbOrTx.insert(workflowExecutionLogs).values({ workflowExecutionId: executionId, tenantId, message: `[dry-run] would execute ${actionType}`, level: 'info', stepName: actionType });
      return;
    }

    switch (actionType) {
      case 'send_email': {
        const to = (data.to as string) || (ctx.email as string);
        if (!to) throw new Error('No email recipient');
        const subject = interpolate((data.subject as string) || 'Message from NuCRM', ctx);
        const html = renderEmailLayout({ bodyHtml: interpolateHtml((data.body as string) || '', ctx), title: subject });
        deferred = {
          send: async () => {
            // #3131: provider rejection resolves {success:false} — must be read + thrown.
            const sent = await sendEmail({ to, subject, html });
            if (!sent.success) throw new Error(sent.error ?? 'email provider rejected the automated send');
          },
          undo: { kind: 'irreversible', reason: 'the email was already sent' },
        };
        break;
      }

      case 'send_sms': {
        const to = (data.to as string) || (ctx.phone as string);
        if (!to) throw new Error('No phone number available for SMS');
        const sms = { tenantId, contactId: ctx.contact_id as string | undefined, to, body: interpolate((data.body as string) || '', ctx) };
        deferred = {
          send: () => runSmsChannelAction(sms),
          undo: { kind: 'irreversible', reason: 'the SMS was already sent' },
        };
        break;
      }

      case 'send_whatsapp': {
        const to = (data.to as string) || (ctx.phone as string);
        if (!to) throw new Error('No phone number available for WhatsApp');
        const message = { tenantId, to, templateName: data.template_name as string | undefined, language: data.language as string | undefined, components: data.template_components as ConfigValue[] | undefined };
        deferred = {
          send: () => runWhatsAppChannelAction(message),
          undo: { kind: 'irreversible', reason: 'the WhatsApp message was already sent' },
        };
        break;
      }

      case 'create_task': {
        const contactId = ctx.contact_id as string;
        const [created] = await dbOrTx.insert(tasks).values({
          tenantId,
          title: interpolate((data.title as string) || 'Follow up', ctx),
          priority: (data.priority as string) || 'medium',
          contactId: contactId || null,
          dealId: (ctx.deal_id as string) || null,
          assignedTo: (data.assigned_to as string) || (ctx.user_id as string) || null,
          createdBy: userId || null,
          completed: false,
        }).returning({ id: tasks.id });
        if (created?.id) undo = { kind: 'delete_task', taskId: created.id };
        break;
      }

      case 'update_contact': {
        const contactId = ctx.contact_id as string;
        if (!contactId) break;
        // Same allowlist as the rules engine (lib/automation/engine.ts): a
        // workflow must not be able to clear doNotContact/unsubscribed or
        // rewrite an owner by naming the column. Both spellings are accepted
        // and written as the Drizzle property name.
        const allowedFields: Record<string, string> = {
          lead_status: 'leadStatus', leadStatus: 'leadStatus',
          lifecycle_stage: 'lifecycleStage', lifecycleStage: 'lifecycleStage',
          assigned_to: 'assignedTo', assignedTo: 'assignedTo',
          score: 'score', tags: 'tags',
        };
        const field = data.field as string | undefined;
        const column = field ? allowedFields[field] : undefined;
        if (field && !column) {
          throw new Error(`Field "${field}" is not updatable by a workflow`);
        }
        const updates: Record<string, unknown> = { updatedAt: new Date() };
        if (column && data.value) {
          updates[column] = data.value;
        }
        await dbOrTx.update(contacts).set(updates)
          .where(and(eq(contacts.id, contactId), eq(contacts.tenantId, tenantId)));
        if (column && data.value) {
          // The hydrated contact is the row as it was before this update; if it
          // is in hand, its value is the honest "previous".
          const before = (ctx.contact as Record<string, unknown> | undefined)?.[column];
          const known = ctx.contact && Object.prototype.hasOwnProperty.call(ctx.contact, column);
          undo = known
            ? { kind: 'restore_contact_fields', contactId, fields: { [column]: { previous: before ?? null, applied: data.value } } }
            : { kind: 'unavailable', reason: `the previous value of "${column}" was not captured` };
        }
        break;
      }

      case 'add_tag': {
        const contactId = ctx.contact_id as string;
        const tag = data.tag as string;
        if (!contactId || !tag) break;
        const [existing] = await dbOrTx.select({ tags: contacts.tags })
          .from(contacts)
          .where(and(eq(contacts.id, contactId), eq(contacts.tenantId, tenantId), isNull(contacts.deletedAt)))
          .limit(1);
        const currentTags = existing?.tags || [];
        if (!currentTags.includes(tag)) {
          await dbOrTx.update(contacts).set({ tags: [...currentTags, tag], updatedAt: new Date() })
            .where(and(eq(contacts.id, contactId), eq(contacts.tenantId, tenantId)));
          undo = { kind: 'remove_contact_tag', contactId, tag, previousTags: currentTags };
        }
        break;
      }

      case 'send_notification': {
        const targetUserId = (data.user_id as string) || (ctx.user_id as string);
        if (!targetUserId) break;
        const notification = {
          userId: targetUserId,
          tenantId,
          type: 'system' as const,
          title: interpolate((data.title as string) || 'Workflow notification', ctx),
          body: data.body ? interpolate(data.body as string, ctx) : undefined,
          link: (data.link as string) || undefined,
        };
        deferred = {
          send: async () => {
            const stored = await createNotification(notification);
            if (!stored) throw new Error('notification was not persisted');
          },
          undo: { kind: 'irreversible', reason: 'the notification was already delivered' },
        };
        break;
      }

      case 'fire_webhook': {
        const url = data.url as string;
        if (!url) break;
        const body = JSON.stringify({
          event: 'workflow.action',
          timestamp: new Date().toISOString(),
          tenant_id: tenantId,
          data: ctx,
        });
        deferred = {
          send: async () => {
            const res = await safeFetch(url, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body,
              signal: AbortSignal.timeout(10_000),
            });
            if (!res.ok) throw new Error(`webhook returned HTTP ${res.status}`);
          },
          undo: { kind: 'irreversible', reason: 'the webhook was already delivered' },
        };
        break;
      }

      case 'create_deal': {
        const stageId = data.stage_id as string;
        if (!stageId) throw new Error('stage_id required for create_deal');
        const [created] = await dbOrTx.insert(deals).values({
          tenantId,
          title: interpolate((data.title as string) || 'New Deal', ctx),
          amount: (data.amount as string) || '0',
          pipelineId: (data.pipeline_id as string) || null,
          stageId,
          contactId: (ctx.contact_id as string) || null,
          companyId: (ctx.company_id as string) || null,
          assignedTo: (data.assigned_to as string) || (ctx.user_id as string) || null,
          createdBy: userId || null,
        }).returning({ id: deals.id });
        // #3409: count the deal this action just made — same reason as the
        // automation engine's identical branch, and the same counter.
        await dbOrTx.update(tenants)
          .set({ currentDeals: sql`COALESCE(${tenants.currentDeals}, 0) + 1` })
          .where(eq(tenants.id, tenantId));
        if (created?.id) undo = { kind: 'delete_deal', dealId: created.id };
        break;
      }

      case 'assign_contact': {
        const contactId = ctx.contact_id as string;
        const assignTo = (data.assigned_to as string) || (ctx.assigned_to as string);
        if (!contactId || !assignTo) break;
        const contact = ctx.contact as Record<string, unknown> | undefined;
        const previous = (contact?.assignedTo as string | null | undefined) ?? null;
        await dbOrTx.update(contacts).set({ assignedTo: assignTo, updatedAt: new Date() })
          .where(and(eq(contacts.id, contactId), eq(contacts.tenantId, tenantId)));
        undo = contact
          ? { kind: 'restore_contact_assignee', contactId, previous, applied: assignTo }
          : { kind: 'unavailable', reason: 'the previous assignee was not captured' };
        break;
      }

      case 'log_call': {
        const contactId = ctx.contact_id as string;
        if (!contactId) break;
        const [created] = await dbOrTx.insert(callLogs).values({
          tenantId,
          contactId,
          userId: userId || null,
          direction: (data.direction as string) || 'outbound',
          duration: (data.duration as number) || 0,
          notes: interpolate((data.notes as string) || 'Call logged by workflow', ctx),
          phoneNumber: (data.phone_number as string) || (ctx.phone as string) || null,
        }).returning({ id: callLogs.id });
        if (created?.id) undo = { kind: 'delete_call_log', callLogId: created.id };
        break;
      }

      default:
        throw new Error(`Unknown workflow action type: ${actionType}`);
    }

    if (deferred) {
      // Delivered (and logged with its real outcome) by deliverDeferredActions
      // once the transaction has committed.
      outbox.push({ actionType, data, executionId, tenantId, ...deferred });
      return;
    }

    actionLog.status = 'success';
  } catch (err: unknown) {
    actionLog.status = 'failed';
    const message = err instanceof Error ? err.message : String(err);
    // Recorded before the log write so a failing insert cannot erase the fact
    // that this action did not happen.
    actionFailures.push(`${actionType}: ${message}`);
    await writeFailureLog(dbOrTx, executionId, tenantId, actionType, message);
  } finally {
    if (!deferred || actionLog.status === 'failed') {
      await writeActionLog(dbOrTx, { ...actionLog, completedAt: new Date(), result: { actionType, data, ...(undo ? { undo } : {}) } });
    }
  }
}

/** The run-log line for a failed action. */
function writeFailureLog(
  dbOrTx: NodePgDatabase | typeof db,
  executionId: string,
  tenantId: string,
  actionType: string,
  message: string,
) {
  return dbOrTx.insert(workflowExecutionLogs).values({
    workflowExecutionId: executionId,
    tenantId,
    message: `Action ${actionType} failed: ${message}`,
    level: 'info',
    stepName: actionType,
  });
}

/** The `workflow_action_logs` row for one action attempt. */
function writeActionLog(dbOrTx: NodePgDatabase | typeof db, row: typeof workflowActionLogs.$inferInsert) {
  return dbOrTx.insert(workflowActionLogs).values(row);
}

/**
 * Deliver the sends queued by executeActionNode. Call only after the
 * transaction that queued them has committed, never inside one.
 *
 * Each item is taken off the queue before it runs, so a send is attempted at
 * most once. Its outcome is written like an inline action's: a failure joins
 * `actionFailures` (and so the run's status, #3139) and gets a run-log line,
 * and every attempt gets its action-log row. A failed log write after a send
 * is reported, not thrown, so the remaining committed sends still go out.
 */
export async function deliverDeferredActions(
  dbOrTx: NodePgDatabase | typeof db,
  outbox: DeferredAction[],
  actionFailures: string[],
): Promise<void> {
  for (let item = outbox.shift(); item; item = outbox.shift()) {
    const { actionType, data, executionId, tenantId } = item;
    const startedAt = new Date();
    let status = 'success';
    let undo: UndoRecord | null = null;
    try {
      await item.send();
      undo = item.undo;
    } catch (err: unknown) {
      status = 'failed';
      const message = err instanceof Error ? err.message : String(err);
      actionFailures.push(`${actionType}: ${message}`);
      await logSafely(() => writeFailureLog(dbOrTx, executionId, tenantId, actionType, message));
    }
    await logSafely(() => writeActionLog(dbOrTx, {
      executionId,
      tenantId,
      actionId: null,
      status,
      startedAt,
      completedAt: new Date(),
      result: { actionType, data, ...(undo ? { undo } : {}) },
    }));
  }
}

async function logSafely(write: () => PromiseLike<unknown>): Promise<void> {
  try {
    await write();
  } catch (err) {
    captureError(err, 'workflow:deferred-action-log');
  }
}


