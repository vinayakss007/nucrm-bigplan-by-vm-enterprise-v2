/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * The rules engine's external side effects, performed after its commit.
 *
 * evaluateAutomations (engine.ts) runs a rule's database actions and its
 * `automation_runs` row in one transaction. Email, SMS, WhatsApp, webhooks,
 * notifications and the AI draft used to run inside it: the pooled connection
 * was held across each network call, and an action that threw after a send
 * rolled the run back with the message already out, so a retry sent it again.
 * Now each send is resolved (recipient, subject, body, URL) when its action
 * runs, as a JSON RuleSend, and performed once the transaction has committed,
 * so a rolled-back run sends nothing.
 *
 * #5377: the sends are durable. queueRuleSends inserts each one into
 * `workflow_action_outbox` (with `automation_run_id`, migration 0167) on the
 * rule's transaction, so the rows exist exactly when the run committed.
 * deliverRuleSends then claims each row (pending -> sending, the workflow
 * outbox's claim), sends it with no transaction or pooled client held, records
 * the outcome and writes the run's final status. If the process dies after
 * the commit, the resume-workflow-waits sweep delivers the rows still pending
 * after ten minutes and finalises the run. Only the claimer sends a row, so a
 * send goes out at most once.
 */
import { sendEmail } from '@/lib/email/service';
import { checkEmailRecipient, suppressionMessage } from '@/lib/email/suppression';
import { withTenantDb } from '@/lib/db/tenant-client';
import { NO_USER_SENTINEL } from '@/lib/db/rls';
import { safeFetch } from '@/lib/security/ssrf';
import { logError } from '@/lib/errors-server';
import { createNotification } from '@/lib/notifications';
import { captureError } from '@/lib/capture-error';
import { withConnectionReleased } from '@/lib/db/request-connection';
import type { RlsTransaction } from '@/lib/db/rls';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { db } from '@/drizzle/db';
import { sendSmsViaService, sendWhatsAppViaIntegration } from './send-channels';
import { runAiDraft } from './ai-draft-action';
import {
  claimOutboxRow,
  completeOutboxRow,
  finaliseRuleRunIfDrained,
  queueRuleOutboxRow,
  type ClaimedOutboxRow,
} from './workflow-outbox';

/**
 * One external side effect of a rule action, resolved when the action ran.
 * Plain JSON: it is stored as the outbox row's payload and may be sent by a
 * process other than the one that ran the rule.
 */
/**
 * `contactId` is set when the recipient is a contact (finder3 #6). `tenantId` is
 * set on every send (optional only for rows queued before it was), so the send
 * is recorded for bounce attribution (lib/email/send-record.ts).
 */
export interface RuleMail { to: string; subject: string; html: string; contactId?: string; tenantId?: string }

export type RuleSend =
  | { actionType: 'send_email'; mail: RuleMail }
  | { actionType: 'send_notification'; notification: Parameters<typeof createNotification>[0] }
  | { actionType: 'ai_draft'; draft: Parameters<typeof runAiDraft>[0] }
  | { actionType: 'send_whatsapp'; message: Parameters<typeof sendWhatsAppViaIntegration>[0] }
  | { actionType: 'send_sms'; sms: Parameters<typeof sendSmsViaService>[0] }
  | { actionType: 'fire_webhook'; url: string; body: string };

export function emailSend(mail: RuleMail): RuleSend {
  return { actionType: 'send_email', mail };
}

/** A notification is its own transaction plus a socket push: a rollback of ours could not take it back. */
export function notificationSend(notification: Parameters<typeof createNotification>[0]): RuleSend {
  return { actionType: 'send_notification', notification };
}

/** The AI call and the notification that stores the draft both run after the commit. */
export function aiDraftSend(draft: Parameters<typeof runAiDraft>[0]): RuleSend {
  return { actionType: 'ai_draft', draft };
}

export function whatsappSend(message: Parameters<typeof sendWhatsAppViaIntegration>[0]): RuleSend {
  return { actionType: 'send_whatsapp', message };
}

export function smsSend(sms: Parameters<typeof sendSmsViaService>[0]): RuleSend {
  return { actionType: 'send_sms', sms };
}

/** `body` is the JSON payload, built when the action ran. */
export function webhookSend(url: string, body: string): RuleSend {
  return { actionType: 'fire_webhook', url, body };
}

/**
 * Perform one resolved send. Resolves to the failure reasons, each prefixed
 * with the action type ([] when it went out); may throw.
 */
export async function performRuleSend(send: RuleSend): Promise<string[]> {
  switch (send.actionType) {
    case 'send_email': {
      // #2422/#3045: sendEmail never throws on a provider 4xx/5xx, it returns { success: false, error }.
      // finder3 #6: the contact may have opted out while the send was queued.
      const { to, subject, html, contactId, tenantId } = send.mail;
      if (contactId && tenantId) {
        const recipient = await withTenantDb(tenantId, NO_USER_SENTINEL, (tx) => checkEmailRecipient(tx, tenantId, to, contactId));
        if (recipient.kind === 'suppressed') return [`send_email: ${suppressionMessage(recipient)}`];
      }
      const sent = await sendEmail({ to, subject, html, ...(tenantId ? { tenantId } : {}), ...(contactId ? { contactId } : {}) });
      return sent.success ? [] : [`send_email: ${sent.error ?? 'email provider rejected the automated send'}`];
    }
    case 'send_notification':
      return await createNotification(send.notification) ? [] : ['send_notification: notification was not persisted'];
    case 'ai_draft':
      return runAiDraft(send.draft);
    case 'send_whatsapp': {
      const sent = await sendWhatsAppViaIntegration(send.message);
      return sent.success ? [] : [`send_whatsapp: ${sent.error}`];
    }
    case 'send_sms': {
      const sent = await sendSmsViaService(send.sms);
      return sent.success ? [] : [`send_sms: ${sent.error}`];
    }
    case 'fire_webhook': {
      try {
        const res = await safeFetch(send.url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: send.body,
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) {
          const errText = typeof res.text === 'function' ? await res.text().catch(() => '') : '';
          return [`fire_webhook: endpoint returned HTTP ${res.status}${errText ? ` — ${errText.slice(0, 200)}` : ''}`];
        }
        return [];
      } catch (err) {
        await logError({ error: err, context: `automation: webhook ${send.url}` });
        return [`fire_webhook: ${err instanceof Error ? err.message : 'webhook delivery failed'}`];
      }
    }
    default:
      throw new Error(`Unknown rule send: ${(send as { actionType?: string }).actionType}`);
  }
}

/**
 * Queue a run's sends in the outbox, in action order, on the rule's
 * transaction (after its `automation_runs` row). Returns the row ids.
 */
export async function queueRuleSends(
  tx: RlsTransaction | NodePgDatabase | typeof db,
  tenantId: string,
  automationRunId: string,
  sends: RuleSend[],
): Promise<string[]> {
  const ids: string[] = [];
  for (const send of sends) {
    ids.push(await queueRuleOutboxRow(tx, { tenantId, automationRunId, actionType: send.actionType, payload: send }));
  }
  return ids;
}

/**
 * Send one claimed rule row and record its outcome on the row ('sent', or
 * 'failed' with the reasons). Returns the error text, or null when it went
 * out. Never throws: a send that throws is a failure, and an outcome write
 * that fails is reported (the row then stays 'sending' and the sweep fails it
 * as "outcome unknown" after an hour; it is never resent).
 */
export async function deliverClaimedRuleSend(row: ClaimedOutboxRow): Promise<string | null> {
  let failures: string[];
  try {
    // No pooled client is held while the provider, endpoint or AI gateway answers (#5363).
    failures = await withConnectionReleased(() => performRuleSend(row.payload as RuleSend));
  } catch (err) {
    captureError(err, `automation:send:${row.actionType}`);
    failures = [`${row.actionType}: ${err instanceof Error ? err.message : String(err)}`];
  }
  const error = failures.length > 0 ? failures.join('; ') : null;
  try {
    await completeOutboxRow(row.tenantId, row.id, error);
  } catch (err) {
    captureError(err, 'automation:outbox-outcome');
  }
  return error;
}

/**
 * Deliver a committed run's queued sends in order, then write the run's final
 * status. Call only after the transaction that queued them has committed.
 * Never throws (the run's writes are already committed): a row this process
 * cannot claim (the sweep took it, or the claim failed) is left to the sweep,
 * which then finalises the run. evaluateAutomations runs inside
 * withFreshTenantPin; each claim, outcome and status write is its own short
 * tenant transaction, never open while a send is in flight.
 */
export async function deliverRuleSends(tenantId: string, automationRunId: string, outboxIds: string[]): Promise<void> {
  for (const id of outboxIds) {
    let row: ClaimedOutboxRow | null = null;
    try {
      row = await claimOutboxRow(tenantId, id, 'inline');
    } catch (err) {
      // The row stays pending; the sweep delivers it.
      captureError(err, 'automation:outbox-claim');
    }
    if (row) await deliverClaimedRuleSend(row);
  }
  try {
    await finaliseRuleRunIfDrained(tenantId, automationRunId);
  } catch (err) {
    captureError(err, 'automation:log-run-outcome');
  }
}
