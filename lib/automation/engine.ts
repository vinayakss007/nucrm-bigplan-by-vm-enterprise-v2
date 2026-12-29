/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Automation Execution Engine — evaluates active rules against trigger
 * events and executes matching actions on key CRM events (contact.created,
 * deal.won, etc.). Triggers: contact.created|updated, deal.created|updated|
 * stage_changed|won|lost, task.created|completed, ticket.created,
 * invoice.created|paid.
 */

import { logError } from '@/lib/errors-server';
import { safeFetch } from '@/lib/security/ssrf';
import { db } from '@/drizzle/db';
import { firstStepDueAt } from '@/lib/cron/sequence-steps';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import {
  automations,
  automationRuns,
  contacts,
  deals,
  tenants,
  tasks,
  callLogs,
  sequences,
  sequenceEnrollments,
  projects,
} from '@/drizzle/schema';
import { eq, and, sql, isNull } from 'drizzle-orm';
import { sendEmail } from '@/lib/email/service';
import { renderEmailLayout } from '@/lib/email/layout';
import { sendSmsViaService, sendWhatsAppViaIntegration } from './send-channels';
import { createNotification } from '@/lib/notifications';
import { captureError } from '@/lib/capture-error';
import { withFreshTenantPin } from '@/lib/db/rls';
import { getTenantCarrier } from '@/lib/db/tenant-carrier';
import { interpolate, interpolateHtml, withSnakeAliases } from './workflow-values';
import { runAiDraft } from './ai-draft-action';
import type { AutomationCondition, AutomationAction } from './types';

export type TriggerEvent =
  | 'contact.created' | 'contact.updated' | 'lead.created'
  | 'deal.created' | 'deal.updated' | 'deal.stage_changed' | 'deal.won' | 'deal.lost'
  | 'task.created' | 'task.completed'
  | 'ticket.created' | 'meeting.created' | 'form.submitted'
  | 'invoice.created' | 'invoice.paid'
  | 'quote.accepted'
  // Inbound webhook requests are a trigger KIND, not an entity event (#4754):
  // it reaches `webhook`-kind workflows, not `automations` rules.
  | 'webhook.received';

export interface TriggerPayload {
  tenantId: string;
  userId?: string;
  event: TriggerEvent;
  data: Record<string, unknown>;
  contactId?: string;
  dealId?: string;
}

/**
 * Evaluate all active automations for a given event and run matching ones.
 * Non-blocking: errors are caught per-automation so one failure doesn't stop others.
 * Each automation's actions + audit log are wrapped in a transaction for atomicity.
 */
export async function evaluateAutomations(payload: TriggerPayload): Promise<void> {
  // #4055: off the caller's pin, on a fresh tenant-pinned client (also supplies the tenant context in the BullMQ worker).
  await withFreshTenantPin(payload.tenantId, payload.userId ?? getTenantCarrier()?.userId, () => evaluateAutomationsInner(payload));
}
async function evaluateAutomationsInner(payload: TriggerPayload): Promise<void> {
  try {
    const activeAutomations = await db.query.automations.findMany({
      where: and(
        eq(automations.tenantId, payload.tenantId),
        eq(automations.isActive, true),
        eq(automations.triggerType, payload.event)
      ),
      orderBy: (automations, { asc }) => [asc(automations.createdAt)]
    });

    if (!activeAutomations.length) return;

    for (const automation of activeAutomations) {
      try {
       const enrichedData = withSnakeAliases({
          ...payload.data,
          contact_id: payload.contactId ?? payload.data?.['contact_id'],
          deal_id: payload.dealId ?? payload.data?.['deal_id'],
        });

        if (!meetsConditions(automation.conditions as AutomationCondition[], enrichedData)) continue;

        // #3131: an action can fail without throwing — the run row has to know.
        const actionFailures: string[] = [];
        await db.transaction(async (tx) => {
          for (const action of (automation.actions as AutomationAction[] ?? [])) {
            await executeAction(tx, action, payload, enrichedData, actionFailures);
          }

          await tx.insert(automationRuns).values({
            tenantId: payload.tenantId,
            automationId: automation.id,
            triggerEvent: payload.event,
            status: actionFailures.length > 0 ? 'failed' : 'success',
            triggeredBy: payload.userId || null,
            errorMessage: actionFailures.length > 0 ? actionFailures.join('; ') : null,
            metadata: enrichedData,
          });
        });
      } catch (err) {
        captureError(err, `automation:${automation.name}`);

        await db.insert(automationRuns).values({
          tenantId: payload.tenantId,
          automationId: automation.id,
          triggerEvent: payload.event,
          status: 'failed',
          triggeredBy: payload.userId || null,
          errorMessage: err instanceof Error ? err.message : String(err),
          metadata: payload.data,
        }).catch((err) => captureError(err, 'automation:log-failed-run'));
      }
    }
  

  } catch (err) {
    captureError(err, 'automation:evaluate');
  }
}
function meetsConditions(conditions: AutomationCondition[], data: Record<string, unknown>): boolean {
  if (!Array.isArray(conditions) || conditions.length === 0) return true;

  return conditions.every((cond) => {
    const fieldVal = getNestedValue(data, cond.field);
    switch (cond.operator) {
      case 'equals':          return String(fieldVal) === String(cond.value);
      case 'not_equals':      return String(fieldVal) !== String(cond.value);
      case 'contains':        return String(fieldVal ?? '').includes(String(cond.value));
      case 'not_contains':    return !String(fieldVal ?? '').includes(String(cond.value));
      case 'greater_than':    return Number(fieldVal) > Number(cond.value);
      case 'less_than':       return Number(fieldVal) < Number(cond.value);
      case 'is_empty':        return fieldVal == null || fieldVal === '';
      case 'is_not_empty':   return fieldVal != null && fieldVal !== '';
      default:               return false;
    }
  });
}

function getNestedValue(obj: Record<string, unknown>, path: string): unknown {
  let acc: unknown = obj;
  for (const key of path.split('.')) {
    if (acc === null || typeof acc !== 'object') return undefined;
    acc = (acc as Record<string, unknown>)[key];
  }
  return acc;
}

/**
 * Read a payload value as a string (undefined when absent/null), so
 * arbitrary tenant-record data can flow into string-typed columns and
 * SDK params without an `any` escape hatch.
 */
function str(data: Record<string, unknown>, key: string): string | undefined {
  const v = data[key];
  return v == null ? undefined : String(v);
}

/**
 * Resolve the CONTACT a trigger concerns. `data.id` identifies the triggering entity itself, so it is
 * a contact id only on `contact.*` events: on `deal.*`/`ticket.*`/... events it is a deal/ticket id.
 * Falling back to it unconditionally wrote a deal id into `tasks.contact_id` (FK violation, task never
 * created) and made `enroll_sequence` look up a contact that does not exist. Deal rows also arrive
 * camelCase (`contactId`), which the snake_case-only read missed.
 */
function resolveContactId(event: string, data: Record<string, unknown>): string | undefined {
  const explicit = str(data, 'contact_id') ?? str(data, 'contactId');
  if (explicit) return explicit;
  return event.startsWith('contact.') ? str(data, 'id') : undefined;
}

/** Same rule for the deal: `id` is the deal id only on `deal.*` events. */
function resolveDealId(event: string, data: Record<string, unknown>): string | undefined {
  const explicit = str(data, 'deal_id') ?? str(data, 'dealId');
  if (explicit) return explicit;
  return event.startsWith('deal.') ? str(data, 'id') : undefined;
}

/**
 * Add snake_case aliases for camelCase keys (`firstName` → `first_name`).
 *
 * Event payloads are raw Drizzle rows (camelCase), while the condition editor
 * and the `{{first_name}}` placeholders are written in snake_case. Without the
 * aliases a condition on `lead_status` read `undefined` and never matched, and
 * every snake_case variable interpolated to an empty string. Existing keys win.
 */
/**
 * Run one configured action. `actionFailures` receives a reason for any action
 * that failed WITHOUT throwing (#3131) — a refused mail must not abort the
 * caller's transaction and roll back the sibling actions the tenant also asked
 * for, so it is reported to the run row instead of re-written as a rollback.
 */
async function executeAction(dbOrTx: NodePgDatabase | typeof db, action: AutomationAction, payload: TriggerPayload, enrichedData: Record<string, unknown>, actionFailures: string[]): Promise<void> {
  const { type, config = {} } = action;

  switch (type) {
    case 'send_email': {
      const to = config.to || str(enrichedData, 'email');
      if (!to) return;
      // #2422/#3045: sendEmail never throws on a provider 4xx/5xx, it returns
      // `{ success: false, error }` — this awaited it and dropped the result.
      const subject = interpolate(config.subject || 'Automated message from NuCRM', enrichedData);
      const sent = await sendEmail({
        to,
        subject,
        html: renderEmailLayout({ bodyHtml: interpolateHtml(config.body || '', enrichedData), title: subject }),
      });
      if (!sent.success) actionFailures.push(`send_email: ${sent.error ?? 'email provider rejected the automated send'}`);
      break;
    }

    case 'send_notification': {
      const userId = config.user_id || str(enrichedData, 'assigned_to') || payload.userId;
      if (!userId) return;
      const stored = await createNotification({
        userId,
        tenantId: payload.tenantId,
        type: 'system',
        title: interpolate(config.title || 'Automation triggered', enrichedData),
        body:  config.body ? interpolate(config.body, enrichedData) : undefined,
        link:  config.link || undefined,
      });
      if (!stored) actionFailures.push('send_notification: notification was not persisted');
      break;
    }

    case 'ai_draft': {
      const userId = config.user_id || str(enrichedData, 'assigned_to') || payload.userId;
      // No prompt = misconfiguration (fail); no user = data-dependent skip (#3131).
      if (!config.prompt) { actionFailures.push('ai_draft: no prompt configured'); break; }
      if (!userId) break;
      actionFailures.push(...await runAiDraft({
        prompt: interpolate(String(config.prompt), enrichedData).slice(0, 2000),
        userId, tenantId: payload.tenantId,
      }));
      break;
    }

    case 'update_field': {
      const { resource, id_field, field, value } = config;
      const resourceId = str(enrichedData, id_field || 'id');
      // Missing resource/field = misconfiguration (fail); missing target id = data skip (#3131).
      if (!resource || !field) { actionFailures.push('update_field: no resource/field configured'); return; }
      if (!resourceId) return;

      const allowed: Record<string, string[]> = {
        contacts: ['leadStatus','lifecycleStage','assignedTo','score','tags'],
        deals:    ['stage','probability','assignedTo'],
        tasks:    ['priority','assignedTo'],
      };
      if (!allowed[resource]?.includes(field)) { actionFailures.push(`update_field: field "${field}" is not updatable on ${resource}`); return; }

      if (resource === 'contacts') {
        await dbOrTx.update(contacts).set({ [field]: value, updatedAt: new Date() })
          .where(and(eq(contacts.id, resourceId), eq(contacts.tenantId, payload.tenantId)));
      } else if (resource === 'deals') {
        await dbOrTx.update(deals).set({ [field]: value, updatedAt: new Date() })
          .where(and(eq(deals.id, resourceId), eq(deals.tenantId, payload.tenantId)));
      } else if (resource === 'tasks') {
        await dbOrTx.update(tasks).set({ [field]: value, updatedAt: new Date() })
          .where(and(eq(tasks.id, resourceId), eq(tasks.tenantId, payload.tenantId)));
      }
      break;
    }

    case 'create_task': {
      const contactId = resolveContactId(payload.event, enrichedData);
      await dbOrTx.insert(tasks).values({
        tenantId: payload.tenantId,
        title: interpolate(config.title || 'Follow up', enrichedData),
        priority: config.priority || 'medium',
        contactId: contactId || null,
        dealId: resolveDealId(payload.event, enrichedData) ?? null,
        assignedTo: config.assigned_to || payload.userId || null,
        createdBy: payload.userId || null,
        completed: false,
      });
      break;
    }

    case 'enroll_sequence': {
      const contactId = resolveContactId(payload.event, enrichedData);
      const sequenceId = config.sequence_id;
      if (!contactId || !sequenceId) return;

      // #2739: this used to run `SELECT public.enroll_contact_in_sequence(…)` with
      // four uuid arguments, and the function is defined with two
      // (`drizzle/migrations/0032_missing_db_functions.sql:50-59`). Postgres resolves
      // by name AND argument list, so every firing raised "function does not exist",
      // the `catch` below turned it into a `captureError`, and the run was still
      // recorded `success` — an "enroll in sequence" automation has never enrolled
      // anybody. The row is written here instead, the way #2737 wrote it for the HTTP
      // route, and a genuine failure now aborts the transaction so
      // `evaluateAutomations` logs the run as failed rather than passing it off as
      // done.
      //
      // Two reads, for two different reasons: the enrollment pre-read is the cheap early-out that
      // skips a contact already in the drip (the partial unique index from #2740 is what makes a
      // racing pair safe, below); and the contact is re-read at write time because a
      // `do_not_contact` / `unsubscribed` flag or a tombstone set between the trigger and this
      // action must stop the mail (#1120).
      const [contact] = await dbOrTx.select({
        id: contacts.id,
        deletedAt: contacts.deletedAt,
        doNotContact: contacts.doNotContact,
        unsubscribed: contacts.unsubscribed,
      })
        .from(contacts)
        .where(and(eq(contacts.id, contactId), eq(contacts.tenantId, payload.tenantId)))
        .limit(1);
      if (!contact || contact.deletedAt || contact.doNotContact || contact.unsubscribed) return;

      const [alreadyActive] = await dbOrTx.select({ id: sequenceEnrollments.id })
        .from(sequenceEnrollments)
        .where(and(
          eq(sequenceEnrollments.tenantId, payload.tenantId),
          eq(sequenceEnrollments.sequenceId, sequenceId),
          eq(sequenceEnrollments.contactId, contactId),
          eq(sequenceEnrollments.status, 'active'),
          isNull(sequenceEnrollments.deletedAt)
        ))
        .limit(1);
      if (alreadyActive) return;

      // #2793: `next_step_at` has no default, and the cron's due sweep needs
      // `next_step_at <= NOW()` — a NULL never selects, so an automation that
      // enrolled without it left the contact in a drip that sent nothing, forever.
      const nextStepAt = await firstStepDueAt(dbOrTx, payload.tenantId, sequenceId);
      // #2740: the read above cannot be the only guard — two triggers firing on the same contact
      // both pass it, and migration 0130's partial unique index then rejects the second insert.
      // Skipped (not failed) is the right outcome: the contact is already in the drip, so the
      // enroll counter must not move for a row that was never written.
      const enrolled = await dbOrTx.insert(sequenceEnrollments).values({
        tenantId: payload.tenantId,
        sequenceId,
        contactId,
        status: 'active',
        currentStep: 1,
        nextStepAt,
        enrolledBy: payload.userId || null,
      }).onConflictDoNothing().returning({ id: sequenceEnrollments.id });
      if (enrolled.length === 0) return;

      await dbOrTx.update(sequences)
        .set({ enrollCount: sql`COALESCE(${sequences.enrollCount}, 0) + 1` })
        .where(eq(sequences.id, sequenceId));
      break;
    }

    case 'log_call': {
      const contactId = resolveContactId(payload.event, enrichedData);
      if (!contactId) return;
      await dbOrTx.insert(callLogs).values({
        tenantId: payload.tenantId,
        contactId,
        userId: payload.userId || null,
        direction: config.direction || 'outbound',
        duration: config.duration || 0,
        notes: interpolate(config.notes || 'Automated call logged by workflow', enrichedData),
        phoneNumber: config.phone_number || str(enrichedData, 'phone') || null,
      });
      break;
    }

    case 'send_whatsapp': {
      const to = config.to || str(enrichedData, 'phone');
      if (!to) return;
      const sent = await sendWhatsAppViaIntegration({
        tenantId: payload.tenantId, to,
        templateName: config.template_name, language: config.language, components: config.template_components,
      });
      if (!sent.success) actionFailures.push(`send_whatsapp: ${sent.error}`);
      break;
    }

    case 'fire_webhook': {
      if (!config.url) { actionFailures.push('fire_webhook: no url configured'); return; }

      try {
        const res = await safeFetch(config.url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            event: payload.event,
            timestamp: new Date().toISOString(),
            tenant_id: payload.tenantId,
            contact_id: payload.contactId,
            deal_id: payload.dealId,
            data: enrichedData,
          }),
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) {
          const errText = typeof res.text === 'function' ? await res.text().catch(() => '') : '';
          actionFailures.push(`fire_webhook: endpoint returned HTTP ${res.status}${errText ? ` — ${errText.slice(0, 200)}` : ''}`);
        }
      } catch (err) {
        await logError({ error: err, context: `automation: webhook ${config.url}` });
        actionFailures.push(`fire_webhook: ${err instanceof Error ? err.message : 'webhook delivery failed'}`);
      }
      break;
    }

    case 'assign_contact': {
      const contactId = resolveContactId(payload.event, enrichedData);
      const assignTo = config.assigned_to || str(enrichedData, 'assigned_to');
      if (!contactId || !assignTo) return;
      await dbOrTx.update(contacts).set({ assignedTo: assignTo, updatedAt: new Date() })
        .where(and(eq(contacts.id, contactId), eq(contacts.tenantId, payload.tenantId)));
      break;
    }

    case 'create_deal': {
      const contactId = resolveContactId(payload.event, enrichedData);
      const companyId = str(enrichedData, 'company_id') ?? null;
      const pipelineId = config.pipeline_id || null;
      const stageId = config.stage_id || null;
      if (!stageId) { actionFailures.push('create_deal: no pipeline stage configured'); return; }
      await dbOrTx.insert(deals).values({
        tenantId: payload.tenantId,
        title: interpolate(config.title || 'New Deal', enrichedData),
        amount: config.amount || '0',
        pipelineId,
        stageId,
        contactId: contactId || null,
        companyId,
        assignedTo: config.assigned_to || payload.userId || null,
        createdBy: payload.userId || null,
      });
      // #3409: an automation-created deal counts itself — `currentDeals` is what
      // `deals/import` prices a batch against, so leaving it alone makes every
      // later ceiling read low by the deals this rule made.
      await dbOrTx.update(tenants).set({ currentDeals: sql`COALESCE(${tenants.currentDeals}, 0) + 1` })
        .where(eq(tenants.id, payload.tenantId));
      break;
    }

    case 'create_project': {
      // Runtime audit G7: "deal won -> start the delivery project" without a click.
      const dealId = resolveDealId(payload.event, enrichedData);
      if (!dealId) { actionFailures.push('create_project: the trigger carries no deal'); return; }
      const [deal] = await dbOrTx.select({ title: deals.title, contactId: deals.contactId, companyId: deals.companyId, assignedTo: deals.assignedTo })
        .from(deals)
        .where(and(eq(deals.id, dealId), eq(deals.tenantId, payload.tenantId), isNull(deals.deletedAt)))
        .limit(1);
      if (!deal) { actionFailures.push('create_project: deal not found'); return; }
      const { ModuleRegistry } = await import('@/lib/modules/registry');
      const gate = await ModuleRegistry.checkPlanGate(payload.tenantId, 'project-management');
      if (!gate.ok) { actionFailures.push(`create_project: ${gate.error ?? 'Projects module is not active'}`); return; }
      // One project per deal: a re-fired trigger (stage moved away and back) must not duplicate it.
      const [existing] = await dbOrTx.select({ id: projects.id }).from(projects)
        .where(and(eq(projects.tenantId, payload.tenantId), eq(projects.dealId, dealId), isNull(projects.deletedAt)))
        .limit(1);
      if (existing) return;
      const name = interpolate(config.title || '', { ...enrichedData, deal_title: deal.title }).trim() || deal.title;
      await dbOrTx.insert(projects).values({
        tenantId: payload.tenantId,
        name: name.slice(0, 200),
        status: 'active',
        ownerId: config.assigned_to || deal.assignedTo || payload.userId || null,
        dealId,
        contactId: deal.contactId ?? null,
        companyId: deal.companyId ?? null,
        createdBy: payload.userId || null,
        updatedBy: payload.userId || null,
      });
      break;
    }

    case 'remove_tag': {
      const resource = config.resource || 'contacts';
      const resourceId = str(enrichedData, config.id_field || 'id');
      const tagToRemove = config.tag;
      if (!resourceId || !tagToRemove) return;

      if (resource === 'contacts') {
        const [existing] = await dbOrTx.select({ tags: contacts.tags })
          .from(contacts)
          .where(and(eq(contacts.id, resourceId), eq(contacts.tenantId, payload.tenantId)))
          .limit(1);
        if (existing?.tags) {
          const newTags = existing.tags.filter((t: string) => t !== tagToRemove);
          await dbOrTx.update(contacts).set({ tags: newTags, updatedAt: new Date() })
            .where(and(eq(contacts.id, resourceId), eq(contacts.tenantId, payload.tenantId)));
        }
      }
      break;
    }

    case 'send_sms': {
      const to = config.to || str(enrichedData, 'phone');
      // No recipient on the payload is data-dependent (skip-success, #3131).
      if (!to) return;
      // Canonical lib/sms sendSMS via the shared channel helper (see send-channels.ts).
      const sent = await sendSmsViaService({
        tenantId: payload.tenantId,
        contactId: resolveContactId(payload.event, enrichedData),
        to,
        body: interpolate(config.body || '', enrichedData),
        from: typeof config.from_number === 'string' ? config.from_number : undefined,
      });
      if (!sent.success) actionFailures.push(`send_sms: ${sent.error}`);
      break;
    }

    default:
      // Legacy/unknown types: fail honestly instead of fake success (executor parity, #3139).
      actionFailures.push(`Unknown action type: ${type} (legacy/unimplemented actions are not executed)`);
  }
}


