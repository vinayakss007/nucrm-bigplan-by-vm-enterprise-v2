/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import type { leads } from '@/drizzle/schema';
import { scheduleAutomations } from '@/lib/automation/schedule';

type Lead = typeof leads.$inferSelect;

/** Build both native and automation-template names for a newly created lead. */
export function buildLeadCreatedAutomationPayload(lead: Lead): Record<string, unknown> {
  return {
    ...lead,
    lead_id: lead.id,
    contact_id: lead.contactId,
    first_name: lead.firstName,
    last_name: lead.lastName ?? '',
    email: lead.email,
    phone: lead.phone,
    company: lead.companyName,
    company_name: lead.companyName,
    assigned_to: lead.assignedTo,
    lead_status: lead.leadStatus,
    lead_source: lead.source,
  };
}

/** Dispatch internal `lead.created` automations without blocking lead intake. */
export async function scheduleLeadCreatedAutomation(input: {
  tenantId: string;
  userId?: string;
  lead: Lead;
}): Promise<void> {
  await scheduleAutomations({
    tenantId: input.tenantId,
    userId: input.userId,
    event: 'lead.created',
    data: buildLeadCreatedAutomationPayload(input.lead),
    contactId: input.lead.contactId ?? undefined,
  });
}
