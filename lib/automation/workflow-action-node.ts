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
import { unsubscribeFooter } from '@/lib/email/unsubscribe-footer';
import { checkEmailRecipient, suppressionMessage } from '@/lib/email/suppression';
import { withTenantDb } from '@/lib/db/tenant-client';
import { NO_USER_SENTINEL } from '@/lib/db/rls';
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
import { claimOutboxRow, completeOutboxRow, queueOutboxRow } from './workflow-outbox';
import { withConnectionReleased } from '@/lib/db/request-connection';

/**
 * A resolved external send: everything delivery needs, as JSON, so it survives
 * in the outbox row (#5304) and can be sent by a process other than the walk's.
 */
export type DeferredPayload =
  // `contactId` is set when the recipient is a contact (finder3 #6): delivery
  // re-checks the opt-out and adds the List-Unsubscribe headers. `tenantId` is
  // set on every send (optional only for rows queued before it was), so the
  // send is recorded for bounce attribution (lib/email/send-record.ts).
  | { actionType: 'send_email'; to: string; subject: string; html: string; contactId?: string; tenantId?: string }
  | { actionType: 'send_sms'; sms: Parameters<typeof runSmsChannelAction>[0] }
  | { actionType: 'send_whatsapp'; message: Parameters<typeof runWhatsAppChannelAction>[0] }
  | { actionType: 'send_notification'; notification: Parameters<typeof createNotification>[0] }
  | { actionType: 'fire_webhook'; url: string; body: string };

/**
 * An external send (email, SMS, WhatsApp, webhook, notification) queued while
 * the graph is walked and delivered only after the walk's transaction commits.
 *
 * The walk runs inside a DB transaction. A send made inside it could not be
 * rolled back: a later failure undid the run's DB writes but not the message,
 * and a retry sent it again. Queueing the send means a rolled-back segment
 * never delivers anything. The recipient, subject and body are resolved when
 * the action is queued, so the send uses the context at its place in the graph.
 *
 * #5304: the queue is also a `workflow_action_outbox` row (`outboxId`), written
 * on the same transaction, so a crash after the commit leaves the send for the
 * resume-workflow-waits sweep instead of losing it.
 */
export interface DeferredAction {
  outboxId: string;
  actionType: string;
  data: Record<string, unknown>;
  executionId: string;
  tenantId: string;
  payload: DeferredPayload;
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
  let deferred: Pick<DeferredAction, 'payload' | 'undo'> | null = null;
  // Set when the action was deliberately not performed (an opted-out recipient).
  let skipped = false;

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
        // finder3 #6: an opted-out contact gets no automated mail, the rule bulk
        // email and sequences apply (#1120). Mail to a contact carries the
        // unsubscribe link and headers; mail to a non-contact (a workspace user)
        // is a notification and is sent as before.
        const recipient = await checkEmailRecipient(dbOrTx, tenantId, to, ctx.contact_id as string | undefined);
        if (recipient.kind === 'suppressed') {
          skipped = true;
          await dbOrTx.insert(workflowExecutionLogs).values({ workflowExecutionId: executionId, tenantId, message: `Action send_email skipped: ${suppressionMessage(recipient)}`, level: 'info', stepName: actionType });
          break;
        }
        const contactId = recipient.kind === 'contact' ? recipient.contactId : undefined;
        const subject = interpolate((data.subject as string) || 'Message from NuCRM', ctx);
        const html = renderEmailLayout({ bodyHtml: interpolateHtml((data.body as string) || '', ctx) + unsubscribeFooter(contactId).html, title: subject });
        deferred = {
          payload: { actionType: 'send_email', to, subject, html, tenantId, ...(contactId ? { contactId } : {}) },
          undo: { kind: 'irreversible', reason: 'the email was already sent' },
        };
        break;
      }

      case 'send_sms': {
        const to = (data.to as string) || (ctx.phone as string);
        if (!to) throw new Error('No phone number available for SMS');
        const sms = { tenantId, contactId: ctx.contact_id as string | undefined, to, body: interpolate((data.body as string) || '', ctx) };
        deferred = {
          payload: { actionType: 'send_sms', sms },
          undo: { kind: 'irreversible', reason: 'the SMS was already sent' },
        };
        break;
      }

      case 'send_whatsapp': {
        const to = (data.to as string) || (ctx.phone as string);
        if (!to) throw new Error('No phone number available for WhatsApp');
        const message = { tenantId, to, templateName: data.template_name as string | undefined, language: data.language as string | undefined, components: data.template_components as ConfigValue[] | undefined };
        deferred = {
          payload: { actionType: 'send_whatsapp', message },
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
          payload: { actionType: 'send_notification', notification },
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
          payload: { actionType: 'fire_webhook', url, body },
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
      // once the transaction has committed. The outbox row commits with it.
      const outboxId = await queueOutboxRow(dbOrTx, { tenantId, executionId, actionType, data, ...deferred });
      outbox.push({ outboxId, actionType, data, executionId, tenantId, ...deferred });
      return;
    }

    actionLog.status = skipped ? 'skipped' : 'success';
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

/** Perform one resolved send; throws when the provider or endpoint refused it. */
export async function sendDeferred(payload: DeferredPayload): Promise<void> {
  switch (payload.actionType) {
    case 'send_email': {
      // #3131: provider rejection resolves {success:false} — must be read + thrown.
      // finder3 #6: the contact may have opted out while the send was queued.
      const { contactId, tenantId } = payload;
      if (contactId && tenantId) {
        const recipient = await withTenantDb(tenantId, NO_USER_SENTINEL, (tx) => checkEmailRecipient(tx, tenantId, payload.to, contactId));
        if (recipient.kind === 'suppressed') throw new Error(suppressionMessage(recipient));
      }
      const sent = await sendEmail({ to: payload.to, subject: payload.subject, html: payload.html, ...(tenantId ? { tenantId } : {}), ...(contactId ? { contactId } : {}) });
      if (!sent.success) throw new Error(sent.error ?? 'email provider rejected the automated send');
      return;
    }
    case 'send_sms':
      return runSmsChannelAction(payload.sms);
    case 'send_whatsapp':
      return runWhatsAppChannelAction(payload.message);
    case 'send_notification': {
      const stored = await createNotification(payload.notification);
      if (!stored) throw new Error('notification was not persisted');
      return;
    }
    case 'fire_webhook': {
      const res = await safeFetch(payload.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload.body,
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`webhook returned HTTP ${res.status}`);
      return;
    }
    default:
      throw new Error(`Unknown deferred send: ${(payload as { actionType?: string }).actionType}`);
  }
}

/**
 * Send one claimed outbox row and record its outcome: the row's final status,
 * a run-log line on failure, and the action-log row. Returns the error message,
 * or null when it was sent. Log writes after the send are reported, not thrown,
 * so the remaining committed sends still go out.
 */
export async function deliverClaimedAction(
  dbOrTx: NodePgDatabase | typeof db,
  item: Omit<DeferredAction, 'payload' | 'undo'> & { payload: unknown; undo: UndoRecord | null },
): Promise<string | null> {
  const { outboxId, actionType, data, executionId, tenantId } = item;
  const startedAt = new Date();
  let error: string | null = null;
  try {
    // No pooled client is held while the provider or endpoint answers (finding 5).
    await withConnectionReleased(() => sendDeferred(item.payload as DeferredPayload));
  } catch (err: unknown) {
    error = err instanceof Error ? err.message : String(err);
  }
  await logSafely(() => completeOutboxRow(tenantId, outboxId, error));
  if (error !== null) {
    const message = error;
    await logSafely(() => writeFailureLog(dbOrTx, executionId, tenantId, actionType, message));
  }
  const undo = error === null ? item.undo : null;
  await logSafely(() => writeActionLog(dbOrTx, {
    executionId,
    tenantId,
    actionId: null,
    status: error === null ? 'success' : 'failed',
    startedAt,
    completedAt: new Date(),
    result: { actionType, data, ...(undo ? { undo } : {}) },
  }));
  return error;
}

/**
 * Deliver the sends queued by executeActionNode. Call only after the
 * transaction that queued them has committed, never inside one.
 *
 * Each item is taken off the queue and its outbox row claimed (pending ->
 * sending) before it runs, so a send is attempted at most once, even with the
 * sweep running. A row the sweep already claimed is skipped here; the sweep
 * logs it and counts it. Otherwise the outcome is written like an inline
 * action's: a failure joins `actionFailures` (and so the run's status, #3139)
 * and gets a run-log line, and every attempt gets its action-log row.
 * Returns how many items were left to the sweep.
 */
export async function deliverDeferredActions(
  dbOrTx: NodePgDatabase | typeof db,
  outbox: DeferredAction[],
  actionFailures: string[],
): Promise<number> {
  let leftToSweep = 0;
  for (let item = outbox.shift(); item; item = outbox.shift()) {
    let claimed = false;
    try {
      claimed = (await claimOutboxRow(item.tenantId, item.outboxId, 'inline')) !== null;
    } catch (err) {
      // The row stays pending; the sweep delivers it.
      captureError(err, 'workflow:outbox-claim');
    }
    if (!claimed) {
      leftToSweep++;
      continue;
    }
    const error = await deliverClaimedAction(dbOrTx, item);
    if (error !== null) actionFailures.push(`${item.actionType}: ${error}`);
  }
  return leftToSweep;
}

async function logSafely(write: () => PromiseLike<unknown>): Promise<void> {
  try {
    await write();
  } catch (err) {
    captureError(err, 'workflow:deferred-action-log');
  }
}


