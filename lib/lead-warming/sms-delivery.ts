/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * SMS delivery for lead-warming (#4507), extracted from engine.ts so the
 * grandfathered engine file does not grow past its file-size baseline.
 *
 * Unlike email/WhatsApp there is no SMS queue worker: delivery is the
 * synchronous `sendSMS` (records `sms_messages` + Twilio call). A failed
 * send records a failed warming row and reports the error — it never counts
 * as sent and never schedules the next touch. Success runs the same
 * bookkeeping as the other channels (warming row + schedule + totalSent).
 */

import { eq, sql } from 'drizzle-orm';
import { db } from '@/drizzle/db';
import { leadWarmingMessages, leadWarmingCampaigns, leadWarmingSchedule } from '@/drizzle/schema/lead-warming';
import { sendSMS } from '@/lib/sms';

export async function upsertWarmingSchedule(
  tx: typeof db,
  campaign: { id: string; cooldownDays?: number | null; tenantId: string },
  contact: { id: string },
): Promise<void> {
  const cooldownDays = campaign.cooldownDays || 7;
  await tx.insert(leadWarmingSchedule)
    .values({
      tenantId: campaign.tenantId,
      contactId: contact.id,
      campaignId: campaign.id,
      lastMessageAt: new Date(),
      nextEligibleAt: new Date(Date.now() + cooldownDays * 86400000),
      messagesThisMonth: 1,
      totalMessages: 1,
    })
    .onConflictDoUpdate({
      target: [leadWarmingSchedule.contactId, leadWarmingSchedule.campaignId],
      targetWhere: sql`${leadWarmingSchedule.deletedAt} IS NULL`,
      set: {
        lastMessageAt: new Date(),
        nextEligibleAt: new Date(Date.now() + cooldownDays * 86400000),
        messagesThisMonth: sql`${leadWarmingSchedule.messagesThisMonth} + 1`,
        totalMessages: sql`${leadWarmingSchedule.totalMessages} + 1`,
        updatedAt: new Date(),
      },
    });
}

export async function deliverWarmingSms(args: {
  campaign: { id: string; tenantId: string; cooldownDays?: number | null; aiGenerateMessages?: boolean | null };
  contact: { id: string; phone: string | null };
  event: { id: string | null; name: string };
  messageBody: string;
  aiModel?: string | null;
}): Promise<{ sent: boolean; error?: string }> {
  const { campaign, contact, event } = args;
  if (!contact.phone) return { sent: false, error: 'contact has no phone number' };

  let smsOk = false;
  let smsError: string | null = null;
  try {
    const sent = await sendSMS({
      tenantId: campaign.tenantId,
      contactId: contact.id,
      to: contact.phone,
      body: args.messageBody,
    });
    smsOk = sent.success;
    if (!sent.success) smsError = sent.error ?? 'provider failure';
  } catch (err) {
    smsError = err instanceof Error ? err.message : String(err);
  }

  const row = {
    tenantId: campaign.tenantId,
    campaignId: campaign.id,
    contactId: contact.id,
    eventId: event.id || null,
    channel: 'sms',
    body: args.messageBody,
    aiGenerated: campaign.aiGenerateMessages ?? false,
    aiModel: args.aiModel || null,
    eventName: event.name,
    personalizedFor: event.name,
  };

  if (!smsOk) {
    await db.insert(leadWarmingMessages).values({ ...row, status: 'failed' });
    return { sent: false, error: smsError ?? 'provider failure' };
  }

  await db.transaction(async (tx) => {
    await tx.insert(leadWarmingMessages).values({ ...row, status: 'sent', sentAt: new Date() });
    await upsertWarmingSchedule(tx, campaign, contact);
    await tx.update(leadWarmingCampaigns)
      .set({ totalSent: sql`${leadWarmingCampaigns.totalSent} + 1`, updatedAt: new Date() })
      .where(eq(leadWarmingCampaigns.id, campaign.id));
  });

  return { sent: true };
}
