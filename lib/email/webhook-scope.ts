/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { eq } from 'drizzle-orm';
import { emailTracking } from '@/drizzle/schema';
import { NO_USER_SENTINEL, setTenantContext, withTrackingLookupContext } from '@/lib/db/rls';

/**
 * #2406 — which workspace does an inbound provider event belong to?
 *
 * POST /api/webhooks/resend is authenticated with ONE platform-wide secret and
 * the payload carries no tenant. The handlers used to match recipients by
 * email address alone, and `contacts.email` has no global unique index (two
 * customers may hold the same person), so a single hard bounce suppressed
 * marketing in every workspace holding that address and cancelled their
 * sequence enrollments in the same transaction.
 *
 * There is no per-tenant provider configuration to key on either: sending goes
 * through one platform Resend account and one `SMTP_FROM_EMAIL`, so the `from`
 * address identifies the platform, not a customer. The only fact that does
 * identify a workspace is our own send record — an `email_tracking` row with
 * the tenant, the contact, the recipient and the provider message id. Sequence
 * sends write one (lib/email/tracking.ts), and since finder3 #10 so does every
 * sendEmail() call that names its tenant (lib/email/send-record.ts).
 *
 * So attribution is by the event's `email_id` only: it must match the provider
 * message id we stored for that send. Anything else is unattributed and the
 * caller DROPS it.
 *
 * finder3 #10 removed the old second rule, "exactly one workspace has ever
 * mailed this address": a bounce for a message tenant A sent (with no tracking
 * row) was applied to tenant B whenever B alone had once sent a sequence email
 * to that address, a cross-tenant `do_not_contact` write. A dropped event costs
 * one stale flag on the workspace we could not identify; a wrong one silently
 * suppresses another customer's contact with no audit trail. Events we cannot
 * attribute are logged for that reason.
 */
export type EventIdentity = {
  /** `event.data.email_id` — Resend's message id; null when absent. */
  emailId: string | null;
  /** Lower-cased recipient address from the event. */
  recipient: string;
};

export type RecipientScope =
  /** A specific contact row in a specific workspace. */
  | { kind: 'exact'; tenantId: string; contactId: string }
  /** A workspace, contact resolved by address inside it. */
  | { kind: 'tenant'; tenantId: string }
  | {
      kind: 'unattributed';
      /** no-message-id: the event has no `email_id`; no-send-record: no send carries it. */
      reason: 'no-send-record' | 'no-message-id';
      /** Kept for the route's log line; always empty since attribution is by message id only. */
      candidates: string[];
    };

/** A scope a write may be made under: one workspace, optionally one contact. */
export type AttributedScope = Extract<RecipientScope, { kind: 'exact' | 'tenant' }>;

/**
 * The policy, split out from the query so it can be tested without a
 * database. `exactMatch` is the send record whose message id equals the
 * event's `email_id` (null when the event had none, or no send matched).
 */
export function chooseScope(
  exactMatch: { tenantId: string; contactId: string | null } | null,
  hadMessageId = true,
): RecipientScope {
  if (exactMatch?.contactId) {
    return { kind: 'exact', tenantId: exactMatch.tenantId, contactId: exactMatch.contactId };
  }
  if (exactMatch) return { kind: 'tenant', tenantId: exactMatch.tenantId };
  return { kind: 'unattributed', reason: hadMessageId ? 'no-send-record' : 'no-message-id', candidates: [] };
}

/**
 * The message-id lookup: exact send, exact contact.
 *
 * #3246: `email_tracking` is FORCE-RLS and its only tenant arm compares
 * `tenant_id` to a value this request does not have yet — finding it is the
 * point of the read. Measured 2026-10-26 as `nucrm_app`, both lookups below
 * returned 0 rows with no GUC set, so every bounce, complaint and reply was
 * counted `unattributed` and dropped. 0105 ships the SELECT-only
 * `email_tracking_pixel_lookup` arm behind `app.tracking_lookup` for exactly
 * this; opening it returns 1.
 */
async function findByMessageId(emailId: string): Promise<{ tenantId: string; contactId: string | null } | null> {
  const row = await withTrackingLookupContext((tx) =>
    tx.query.emailTracking.findFirst({
      columns: { tenantId: true, contactId: true },
      where: eq(emailTracking.messageId, emailId),
    }));
  return row ?? null;
}

export async function resolveRecipientScope(ev: EventIdentity): Promise<RecipientScope> {
  if (!ev.emailId) return chooseScope(null, false);
  return chooseScope(await findByMessageId(ev.emailId));
}

/**
 * Resolve the workspace and then adopt it, so the writes the caller goes on to
 * make are visible to RLS. Naming the tenant is what the #2406 predicates have
 * always assumed was true: measured in the same probe, the hard-bounce
 * `UPDATE`, the enrollment cancel and the activity insert all touched 0 rows
 * while `app.current_tenant` was `''` — even though every one of them carried
 * `tenant_id = <the workspace>` in its WHERE — and 1 row each after it was set.
 * Nothing is adopted for an unattributed event, so the drop path stays exactly
 * as narrow as it was.
 */
export async function attributeResendEvent(ev: EventIdentity): Promise<RecipientScope> {
  const scope = await resolveRecipientScope(ev);
  if (scope.kind === 'unattributed') return scope;
  await setTenantContext(scope.tenantId, NO_USER_SENTINEL);
  return scope;
}
