/**
 * Runtime audit 2026-12-29 (G7): `quote.accepted` reaches webhooks and automations,
 * and a queue/webhook outage never surfaces as an error on the acceptance.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  webhooks: [] as { tenantId: string; event: string; data: Record<string, unknown> }[],
  scheduled: [] as Record<string, unknown>[],
  scheduleFails: false,
}));

vi.mock('@/lib/webhooks', () => ({
  fireWebhooks: vi.fn(async (tenantId: string, event: string, data: Record<string, unknown>) => { h.webhooks.push({ tenantId, event, data }); }),
}));
vi.mock('@/lib/automation/schedule', () => ({
  scheduleAutomations: vi.fn(async (p: Record<string, unknown>) => {
    if (h.scheduleFails) throw new Error('queue down');
    h.scheduled.push(p);
  }),
}));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined) }));

import { emitQuoteAccepted } from '@/lib/quotes/accepted-events';
import { AUTOMATION_TRIGGER_EVENTS, AUTOMATION_TRIGGER_LABELS } from '@/lib/automation/vocabulary';
import { WebhookEvent } from '@/lib/webhooks/event-catalog';

const event = {
  tenantId: 't-1', quoteId: 'q-1', title: 'Spring rollout', totalAmount: '500.00',
  contactId: 'c-1', dealId: 'd-1', userId: null, source: 'offer_link' as const,
};

beforeEach(() => {
  h.webhooks = []; h.scheduled = []; h.scheduleFails = false;
});

describe('emitQuoteAccepted', () => {
  it('fires the webhook and schedules automations with the deal and contact', async () => {
    await emitQuoteAccepted(event);
    expect(h.webhooks).toEqual([{ tenantId: 't-1', event: 'quote.accepted', data: expect.objectContaining({ quote_id: 'q-1', deal_id: 'd-1', source: 'offer_link' }) }]);
    expect(h.scheduled[0]).toMatchObject({ tenantId: 't-1', event: 'quote.accepted', contactId: 'c-1', dealId: 'd-1', userId: undefined });
  });

  it('swallows a queue outage', async () => {
    h.scheduleFails = true;
    await expect(emitQuoteAccepted(event)).resolves.toBeUndefined();
  });
});

describe('quote.accepted is a selectable trigger and a catalogued webhook event', () => {
  it('is in the automation vocabulary with a label', () => {
    expect(AUTOMATION_TRIGGER_EVENTS).toContain('quote.accepted');
    expect(AUTOMATION_TRIGGER_LABELS['quote.accepted']).toBe('Quote Accepted');
  });

  it('is in the webhook event catalog', () => {
    expect(Object.values(WebhookEvent)).toContain('quote.accepted');
  });
});
