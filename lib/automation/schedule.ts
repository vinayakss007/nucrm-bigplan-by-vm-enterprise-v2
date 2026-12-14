/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * scheduleAutomations — dispatch a trigger evaluation to BullMQ (#4055).
 *
 * Route handlers used to launch evaluateAutomations() detached in-process:
 * off-pin since the withFreshTenantPin wrap, but still executing in the web
 * process (findMany + per-automation transactions + actions). This enqueues
 * the existing `run-automation` job instead — the worker evaluates with the
 * tenant context the wrap supplies there — and falls back to the inline
 * off-pin evaluation when Redis is unavailable (dev without a worker), so a
 * trigger is never silently dropped for want of a queue. The inline path
 * keeps the caller's original payload object; the queued path JSON-round-
 * trips `data` through BullMQ (Drizzle Date fields become ISO strings —
 * conditions are themselves JSON-loaded values, so comparisons are
 * unaffected in practice).
 */
import { addJob } from '@/lib/queue';
import { logError } from '@/lib/errors-server';
import { evaluateAutomations, type TriggerPayload } from './engine';

export async function scheduleAutomations(payload: TriggerPayload): Promise<void> {
  try {
    await addJob('run-automation', {
      tenantId: payload.tenantId,
      userId: payload.userId,
      eventType: payload.event,
      triggerData: payload.data,
      contactId: payload.contactId,
      dealId: payload.dealId,
    });
  } catch (err) {
    await logError({
      error: err,
      context: 'automation/schedule enqueue failed; evaluating inline off-pin',
      tenantId: payload.tenantId,
    });
    // Inline fallback runs the rule engine only. The worker path also runs
    // event-triggered workflows (lib/automation/dispatch.ts); pulling the whole
    // workflow executor into the anonymous request graph for a no-Redis
    // fallback is not worth the surface it adds.
    await evaluateAutomations(payload);
  }
}
