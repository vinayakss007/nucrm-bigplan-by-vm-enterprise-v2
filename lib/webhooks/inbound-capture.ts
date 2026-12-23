/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Inbound-webhook lead capture (#4623).
 *
 * The route's `handleLead` used to insert a bare `leads` row: no contact link,
 * no email dedupe beyond its own pre-check, no assignment engine and no lead
 * history. It now hands creation to the shared adapter every other capture
 * door uses. The route keeps its own duplicate/update semantics around this
 * call, and the helper keeps the webhook-specific columns (custom fields,
 * owner, mobile, lifecycle) the generic adapter does not own.
 *
 * Lives outside `route.ts` because that file is under the #1843/#422 size
 * ratchet at its recorded baseline.
 */
import { captureLead } from '@/lib/leads/capture';
import type { RlsTransaction } from '@/lib/db/rls';

export interface InboundLeadFields {
  lastName: string;
  phone: string | null;
  mobile: string | null;
  title: string | null;
  companyName: string | null;
  source: string;
  leadStatus: string;
  lifecycleStage: string;
  tags: string[];
  notes: string | null;
  customFields: Record<string, unknown>;
}

export interface InboundLeadCaptureParams {
  tenantId: string;
  userId: string;
  email: string | undefined;
  firstName: string;
  /** Normalized webhook payload (used for explicit assignee/owner). */
  data: Record<string, unknown>;
  fields: InboundLeadFields;
}

/**
 * Capture a webhook lead through the shared adapter.
 * @returns the lead id (existing or newly created).
 */
export async function captureInboundLead(
  tx: RlsTransaction,
  params: InboundLeadCaptureParams
): Promise<string> {
  const { tenantId, userId, email, firstName, data, fields } = params;

  const captured = await captureLead(tx, {
    tenantId,
    source: fields.source,
    email,
    firstName,
    lastName: fields.lastName,
    phone: fields.phone,
    title: fields.title,
    companyName: fields.companyName,
    message: fields.notes,
    tags: fields.tags,
    assignedTo: (data['assignedTo'] as string) || null,
    fallbackAssignee: userId,
    actorId: userId,
    payload: { webhook: true },
    extraLeadFields: {
      mobile: fields.mobile,
      leadStatus: fields.leadStatus,
      lifecycleStage: fields.lifecycleStage,
      customFields: fields.customFields,
      ownerId: (data['ownerId'] as string) || userId,
    },
  });

  return captured.leadId;
}
