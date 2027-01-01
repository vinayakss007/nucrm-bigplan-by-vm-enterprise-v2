/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Opt-out check for automated email (finder3 #6).
 *
 * Bulk email, template bulk-send, sequences and lead warming each skip
 * contacts flagged `do_not_contact` or `unsubscribed` (#1120). Workflow and
 * rule-engine `send_email` actions did not, so a contact who clicked
 * Unsubscribe kept getting every automated mail, with no unsubscribe link or
 * List-Unsubscribe header. This applies the same rule to those sends.
 *
 * The recipient is matched to the tenant's contacts by `lower(email)` as well
 * as by the trigger contact, because an action's `to` may be typed in or come
 * from a field: an address that belongs to an opted-out contact is suppressed
 * however it was reached. Opt-out is stored per contact row, so any matching
 * row that opted out suppresses the address.
 *
 * An address that matches no contact (a workspace user, an internal inbox) is
 * a notification, not marketing mail: it is sent as before, without a footer.
 */
import { and, eq, isNull, or, sql } from 'drizzle-orm';
import { contacts } from '@/drizzle/schema';
import type { DbClient } from '@/drizzle/db';

export type RecipientCheck =
  /** The recipient is a mailable contact: send with its unsubscribe link and headers. */
  | { kind: 'contact'; contactId: string }
  /** The recipient opted out (or is the trigger contact, now deleted): do not send. */
  | { kind: 'suppressed'; reason: 'unsubscribed' | 'do_not_contact' | 'deleted'; contactId: string }
  /** Not a contact of this tenant: a transactional notification. */
  | { kind: 'not_contact' };

type Reader = Pick<DbClient, 'select'>;

/** Upper bound on contact rows read for one address (duplicates are rare). */
const MAX_MATCHES = 50;

export async function checkEmailRecipient(
  dbOrTx: Reader,
  tenantId: string,
  to: string,
  triggerContactId?: string | null,
): Promise<RecipientCheck> {
  const address = to.trim().toLowerCase();
  const rows = await dbOrTx
    .select({
      id: contacts.id,
      email: contacts.email,
      deletedAt: contacts.deletedAt,
      doNotContact: contacts.doNotContact,
      unsubscribed: contacts.unsubscribed,
    })
    .from(contacts)
    .where(and(
      eq(contacts.tenantId, tenantId),
      or(
        and(isNull(contacts.deletedAt), sql`lower(${contacts.email}) = ${address}`),
        triggerContactId ? eq(contacts.id, triggerContactId) : undefined,
      ),
    ))
    .limit(MAX_MATCHES);

  const trigger = triggerContactId ? rows.find((r) => r.id === triggerContactId) : undefined;
  const triggerIsRecipient = trigger !== undefined && (trigger.email ?? '').trim().toLowerCase() === address;
  if (trigger && triggerIsRecipient && trigger.deletedAt) {
    return { kind: 'suppressed', reason: 'deleted', contactId: trigger.id };
  }

  const matches = rows.filter((r) => !r.deletedAt && (r.email ?? '').trim().toLowerCase() === address);
  for (const r of matches) {
    if (r.unsubscribed) return { kind: 'suppressed', reason: 'unsubscribed', contactId: r.id };
    if (r.doNotContact) return { kind: 'suppressed', reason: 'do_not_contact', contactId: r.id };
  }
  if (matches.length === 0) return { kind: 'not_contact' };
  return { kind: 'contact', contactId: triggerIsRecipient ? trigger.id : matches[0]!.id };
}

/** The run-log wording for a skipped send. */
export function suppressionMessage(check: Extract<RecipientCheck, { kind: 'suppressed' }>): string {
  const why = check.reason === 'deleted' ? 'was deleted' : check.reason === 'unsubscribed' ? 'unsubscribed' : 'is marked do-not-contact';
  return `email not sent: the recipient contact ${why}`;
}
