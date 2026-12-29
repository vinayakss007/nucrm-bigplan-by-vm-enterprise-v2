/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { fetchJsonOrThrow } from '@/lib/fetch-json';

/** POST /api/tenant/orders/[id]/convert-to-invoice; throws with the server's message on refusal. */
export function convertOrderToInvoice(orderId: string): Promise<{ invoiceId: string; invoiceNumber: string }> {
  return fetchJsonOrThrow(`/api/tenant/orders/${encodeURIComponent(orderId)}/convert-to-invoice`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });
}
