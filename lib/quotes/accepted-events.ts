/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * `quote.accepted` (runtime audit G7): automations and webhooks can now start the
 * next step (invoice, project, onboarding email) when a customer says yes.
 *
 * Best-effort and after the commit, like every other entity event: a queue or
 * webhook outage must never turn a recorded acceptance into an error.
 */
import { logError } from '@/lib/errors-server';

export interface QuoteAcceptedEvent {
  tenantId: string;
  quoteId: string;
  title: string | null;
  totalAmount: string | null;
  contactId: string | null;
  dealId: string | null;
  /** Who accepted in-app; null when the buyer accepted on the public offer page. */
  userId: string | null;
  source: 'offer_link' | 'in_app';
}

export async function emitQuoteAccepted(e: QuoteAcceptedEvent): Promise<void> {
  const data = {
    quote_id: e.quoteId,
    title: e.title,
    total_amount: e.totalAmount,
    contact_id: e.contactId,
    deal_id: e.dealId,
    source: e.source,
  };
  try {
    const { fireWebhooks } = await import('@/lib/webhooks');
    void fireWebhooks(e.tenantId, 'quote.accepted', data)
      .catch((err) => void logError({ error: err, context: 'quote.accepted webhooks', tenantId: e.tenantId, level: 'warning' }));
    const { scheduleAutomations } = await import('@/lib/automation/schedule');
    await scheduleAutomations({
      tenantId: e.tenantId,
      userId: e.userId ?? undefined,
      event: 'quote.accepted',
      data,
      contactId: e.contactId ?? undefined,
      dealId: e.dealId ?? undefined,
    });
  } catch (err) {
    void logError({ error: err, context: 'quote.accepted emit', tenantId: e.tenantId, level: 'warning' });
  }
}
