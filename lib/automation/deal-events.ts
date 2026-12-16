/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * Deal lifecycle automation dispatch (#4753).
 *
 * `deal.stage_changed` is scheduled inline in the PATCH handler; `deal.lost`
 * lives here because the handler is at the 500-line ratchet and the event is
 * only the first of the closed-lost side-effects. The dynamic import keeps the
 * queue/executor out of the route's static graph, matching the other triggers.
 */
import { logError } from '@/lib/errors-server';

export interface DealLostAutomationInput {
  tenantId: string;
  userId: string;
  dealId: string;
  /** The updated deal row, spread into the payload so conditions can read it. */
  row: Record<string, unknown>;
}

export async function scheduleDealLostAutomation(input: DealLostAutomationInput): Promise<void> {
  try {
    const { scheduleAutomations } = await import('./schedule');
    await scheduleAutomations({
      tenantId: input.tenantId,
      userId: input.userId,
      event: 'deal.lost',
      dealId: input.dealId,
      data: { ...input.row, id: input.dealId },
    });
  } catch (err) {
    await logError({ error: err, context: 'automation/deal-lost dispatch' });
  }
}
