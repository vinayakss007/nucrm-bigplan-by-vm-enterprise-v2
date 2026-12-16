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
 * trigger is never silently dropped for want of a queue. The fallback runs
 * the SAME dispatch the worker runs — processTriggerEvent (rules +
 * event-triggered visual workflows, #4624); an earlier rules-only fallback
 * silently dropped every workflow trigger whenever Redis was down. The
 * inline path keeps the caller's original payload object; the queued path
 * JSON-round-trips `data` through BullMQ (Drizzle Date fields become ISO
 * strings — conditions are themselves JSON-loaded values, so comparisons
 * are unaffected in practice).
 */
import { addJob } from '@/lib/queue';
import { logError } from '@/lib/errors-server';
import type { TriggerPayload } from './engine';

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
    // Inline fallback must be functionally identical to the queued path:
    // rules AND event-triggered visual workflows. The lazy import keeps the
    // workflow executor out of this module's static graph (routes only pay
    // for it on the rare enqueue-failure path), and the executor is already
    // linked into the web process by the workflow-run route.
    const { processTriggerEvent } = await import('./dispatch');
    await processTriggerEvent(payload);
  }
}
