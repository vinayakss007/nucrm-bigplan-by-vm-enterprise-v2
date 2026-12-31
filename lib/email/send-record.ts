/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * The send record that lets a Resend bounce or complaint find its workspace
 * (finder3 #10).
 *
 * The Resend webhook carries no tenant; lib/email/webhook-scope.ts attributes
 * an event only through an `email_tracking` row whose `message_id` equals the
 * event's `email_id`. Only sequence sends used to write that row, so bounces
 * and complaints for bulk email, workflows, lead warming and the rest were
 * dropped (or, before this change, applied to whichever other workspace had
 * once sequenced the address). sendEmail() now calls recordProviderSend()
 * after every accepted Resend send whose caller named the tenant.
 *
 * `email_tracking` rather than `email_log`: the webhook reads before it knows
 * the tenant, and only `email_tracking` has the SELECT-only lookup arm for that
 * (migration 0105, `app.tracking_lookup`).
 */
import { withTenantDb } from '@/lib/db/tenant-client';
import { NO_USER_SENTINEL } from '@/lib/db/rls';
import { emailTracking } from '@/drizzle/schema';
import { logError } from '@/lib/errors-server';

export interface ProviderSend {
  tenantId?: string;
  contactId?: string;
  to: string | string[];
  subject: string;
  messageId?: string;
}

/** Marks rows written here, as opposed to the sequence path's tracking rows. */
export const SEND_RECORD_SOURCE = 'send';

/**
 * Store one `email_tracking` row per recipient for an accepted send. Never
 * throws: the mail has already gone out, and a failed record only means a
 * later bounce for it is dropped as unattributed (logged here).
 */
export async function recordProviderSend(send: ProviderSend): Promise<boolean> {
  const { tenantId, messageId } = send;
  if (!tenantId || !messageId) return false;
  const recipients = (Array.isArray(send.to) ? send.to : [send.to]).map((r) => r.trim()).filter(Boolean);
  if (recipients.length === 0) return false;
  // The contact belongs to the message only when it went to one address.
  const contactId = recipients.length === 1 ? send.contactId ?? null : null;
  try {
    await withTenantDb(tenantId, NO_USER_SENTINEL, (tx) =>
      tx.insert(emailTracking).values(recipients.map((recipient) => ({
        tenantId,
        contactId,
        recipient,
        subject: send.subject,
        messageId,
        metadata: { source: SEND_RECORD_SOURCE },
      }))));
    return true;
  } catch (err) {
    await logError({ error: err, context: 'email:send-record', level: 'warning', captureToSentry: false });
    return false;
  }
}

/** Record an accepted send when its caller named the tenant, then hand the result back. */
export async function withSendRecord<R extends { messageId?: string }>(payload: Omit<ProviderSend, 'messageId'>, result: R): Promise<R> {
  if (payload.tenantId && result.messageId) await recordProviderSend({ ...payload, messageId: result.messageId });
  return result;
}
