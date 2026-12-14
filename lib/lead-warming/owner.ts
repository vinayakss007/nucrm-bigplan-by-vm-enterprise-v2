/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Who should act on a lead-warming reply.
 *
 * The reply pipeline used to gate the owner notification AND the follow-up task
 * on `contact.assignedTo`. An unassigned contact replying "I'm interested, send
 * pricing" therefore produced no task and no alert — a buy signal dropped
 * silently. Resolve an owner from the contact, then the campaign creator, then
 * the workspace owner.
 */
import { db } from '@/drizzle/db';
import { tenants } from '@/drizzle/schema';
import { leadWarmingCampaigns } from '@/drizzle/schema/lead-warming';
import { eq } from 'drizzle-orm';

export function resolveReplyOwner(
  assignedTo: string | null | undefined,
  campaignCreatedBy: string | null | undefined,
  tenantOwnerId: string | null | undefined,
): string | null {
  return assignedTo ?? campaignCreatedBy ?? tenantOwnerId ?? null;
}

/** Resolve the owner for a reply to `campaignId` in `tenantId`. */
export async function resolveReplyOwnerForMessage(input: {
  tenantId: string;
  campaignId: string;
  assignedTo: string | null | undefined;
}): Promise<string | null> {
  // One statement: the campaign fixes the tenant, so join it to the tenant row.
  const [row] = await db
    .select({ createdBy: leadWarmingCampaigns.createdBy, ownerId: tenants.ownerId })
    .from(leadWarmingCampaigns)
    .leftJoin(tenants, eq(tenants.id, leadWarmingCampaigns.tenantId))
    .where(eq(leadWarmingCampaigns.id, input.campaignId))
    .limit(1);
  return resolveReplyOwner(input.assignedTo, row?.createdBy, row?.ownerId);
}
