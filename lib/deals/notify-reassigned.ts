/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { createNotification } from '@/lib/notifications';
import { logError } from '@/lib/errors-server';

/**
 * Tell a deal's new owner it was handed to them, as deal create does. Settings
 * offers "Deal assigned to me", but only the create path used to send it.
 * Quiet when the owner didn't change or the caller took the deal themselves.
 */
export function notifyDealReassigned(args: {
  tenantId: string; actorId: string; dealId: string; title: string | null;
  before: string | null | undefined; after: string | null | undefined;
}): void {
  const { tenantId, actorId, dealId, title, before, after } = args;
  if (!after || after === before || after === actorId) return;
  createNotification({
    userId: after, tenantId, type: 'deal_assigned', title: `Deal assigned: ${title ?? ''}`.trim(),
    entity_type: 'deal', entity_id: dealId, link: `/tenant/deals/${dealId}`,
  }).catch((err) => logError({ error: err, context: 'deals notifyDealReassigned' }));
}
