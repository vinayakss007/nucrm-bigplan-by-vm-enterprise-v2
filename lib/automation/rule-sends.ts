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
 * runs, queued as a RuleSend, and performed here once the transaction has
 * committed, so a rolled-back run sends nothing.
 *
 * In-memory, not the workflow outbox (#5340): `workflow_action_outbox.execution_id`
 * is NOT NULL and references `workflow_executions`, so it cannot point at a
 * rule run without a migration. A crash after the commit leaves the run row
 * 'running' and its sends unsent; nothing is sent twice.
 */
import { sendEmail } from '@/lib/email/service';
import { safeFetch } from '@/lib/security/ssrf';
import { logError } from '@/lib/errors-server';
import { createNotification } from '@/lib/notifications';
import { captureError } from '@/lib/capture-error';
import { withTenantContext, NO_USER_SENTINEL } from '@/lib/db/rls';
import { withConnectionReleased } from '@/lib/db/request-connection';
import { automationRuns } from '@/drizzle/schema';
import { and, eq } from 'drizzle-orm';
import { sendSmsViaService, sendWhatsAppViaIntegration } from './send-channels';
import { runAiDraft } from './ai-draft-action';

/**
 * One external side effect of a rule action, resolved when the action ran.
 * `perform` resolves to the failure reasons ([] when it went out); a throw is
 * recorded as a failure by deliverRuleSends.
 */
export interface RuleSend {
  actionType: string;
  perform: () => Promise<string[]>;
}

export function emailSend(mail: { to: string; subject: string; html: string }): RuleSend {
  return { actionType: 'send_email', perform: async () => {
    // #2422/#3045: sendEmail never throws on a provider 4xx/5xx, it returns { success: false, error }.
    const sent = await sendEmail(mail);
    return sent.success ? [] : [`send_email: ${sent.error ?? 'email provider rejected the automated send'}`];
  } };
}

/** A notification is its own transaction plus a socket push: a rollback of ours could not take it back. */
export function notificationSend(notification: Parameters<typeof createNotification>[0]): RuleSend {
  return { actionType: 'send_notification', perform: async () =>
    await createNotification(notification) ? [] : ['send_notification: notification was not persisted'] };
}

/** The AI call and the notification that stores the draft both run after the commit. */
export function aiDraftSend(draft: Parameters<typeof runAiDraft>[0]): RuleSend {
  return { actionType: 'ai_draft', perform: () => runAiDraft(draft) };
}

export function whatsappSend(message: Parameters<typeof sendWhatsAppViaIntegration>[0]): RuleSend {
  return { actionType: 'send_whatsapp', perform: async () => {
    const sent = await sendWhatsAppViaIntegration(message);
    return sent.success ? [] : [`send_whatsapp: ${sent.error}`];
  } };
}

export function smsSend(sms: Parameters<typeof sendSmsViaService>[0]): RuleSend {
  return { actionType: 'send_sms', perform: async () => {
    const sent = await sendSmsViaService(sms);
    return sent.success ? [] : [`send_sms: ${sent.error}`];
  } };
}

/** `body` is the JSON payload, built when the action ran. */
export function webhookSend(url: string, body: string): RuleSend {
  return { actionType: 'fire_webhook', perform: async () => {
    try {
      const res = await safeFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        const errText = typeof res.text === 'function' ? await res.text().catch(() => '') : '';
        return [`fire_webhook: endpoint returned HTTP ${res.status}${errText ? ` — ${errText.slice(0, 200)}` : ''}`];
      }
      return [];
    } catch (err) {
      await logError({ error: err, context: `automation: webhook ${url}` });
      return [`fire_webhook: ${err instanceof Error ? err.message : 'webhook delivery failed'}`];
    }
  } };
}

/**
 * Perform a committed run's sends in action order, then write the run's final
 * status. Call only after the transaction that queued them has committed. Never
 * throws: a send that throws is recorded and the remaining sends still go out
 * (they belong to a run whose writes are already committed), and the status
 * write is reported, not rethrown, so the caller cannot log a second run row.
 * evaluateAutomations runs inside withFreshTenantPin, so each send also hands
 * the pinned client back to the pool while it waits (withConnectionReleased).
 */
export async function deliverRuleSends(tenantId: string, runId: string, sends: RuleSend[], actionFailures: string[]): Promise<void> {
  for (const send of sends) {
    try {
      // No pooled client is held while the provider, endpoint or AI gateway answers (#5363).
      actionFailures.push(...await withConnectionReleased(() => send.perform()));
    } catch (err) {
      captureError(err, `automation:send:${send.actionType}`);
      actionFailures.push(`${send.actionType}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  try {
    // Its own short transaction, like the workflow outbox's outcome writes: after the sends, never around them.
    await withTenantContext(tenantId, NO_USER_SENTINEL, (tx) => tx.update(automationRuns)
      .set({
        status: actionFailures.length > 0 ? 'failed' : 'success',
        errorMessage: actionFailures.length > 0 ? actionFailures.join('; ') : null,
      })
      .where(and(eq(automationRuns.id, runId), eq(automationRuns.tenantId, tenantId))));
  } catch (err) {
    captureError(err, 'automation:log-run-outcome');
  }
}
