/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
/**
 * #4623 — the inbound webhook lead door hands creation to the shared capture
 * adapter, but it owns columns the generic adapter does not: custom fields,
 * owner, mobile and lifecycle stage. This pins that mapping so a refactor
 * cannot quietly drop one of them.
 */
import { describe, expect, it, vi } from 'vitest';

const { captureLead } = vi.hoisted(() => ({ captureLead: vi.fn() }));

vi.mock('@/lib/leads/capture', () => ({ captureLead }));

import { captureInboundLead } from '@/lib/webhooks/inbound-capture';

describe('captureInboundLead (#4623)', () => {
  it('maps the webhook-only columns onto the shared adapter call', async () => {
    captureLead.mockResolvedValueOnce({
      leadId: 'lead-1', contactId: 'contact-1', isNewLead: true, isNewContact: true, assignedTo: null,
    });
    const tx = { __t: 'tx' };

    const id = await captureInboundLead(tx as never, {
      tenantId: 'tenant-1',
      userId: 'user-1',
      email: 'visitor@example.com',
      firstName: 'Ada',
      data: { assignedTo: 'user-2', ownerId: 'user-3' },
      fields: {
        lastName: 'Lovelace', phone: '+15550100', mobile: '+15550101', title: 'CTO',
        companyName: 'Analytical Engines', source: 'inbound_webhook', leadStatus: 'qualified',
        lifecycleStage: 'mql', tags: ['webhook'], notes: 'Interested in pricing',
        customFields: { budget: '10k' },
      },
    });

    expect(id).toBe('lead-1');
    expect(captureLead).toHaveBeenCalledTimes(1);
    expect(captureLead).toHaveBeenCalledWith(tx, expect.objectContaining({
      tenantId: 'tenant-1',
      actorId: 'user-1',
      source: 'inbound_webhook',
      email: 'visitor@example.com',
      firstName: 'Ada',
      lastName: 'Lovelace',
      phone: '+15550100',
      title: 'CTO',
      companyName: 'Analytical Engines',
      message: 'Interested in pricing',
      tags: ['webhook'],
      assignedTo: 'user-2',
      fallbackAssignee: 'user-1',
      payload: { webhook: true },
      extraLeadFields: expect.objectContaining({
        mobile: '+15550101',
        leadStatus: 'qualified',
        lifecycleStage: 'mql',
        customFields: { budget: '10k' },
        ownerId: 'user-3',
      }),
    }));
  });
});
