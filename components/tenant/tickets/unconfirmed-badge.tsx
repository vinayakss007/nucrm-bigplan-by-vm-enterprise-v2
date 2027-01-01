/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * "Unconfirmed": an anonymous public ticket whose submitter has not yet
 * confirmed the email link (#5446). It has no contact and at most medium
 * priority until then, and the cleanup cron removes it after
 * TICKET_CONFIRMATION_TTL_DAYS (lib/tickets/unconfirmed.ts).
 */
export function UnconfirmedTicketBadge() {
  return (
    <span
      className="text-[11px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300"
      title="Filed from the public form; the submitter has not confirmed their email yet"
    >
      Unconfirmed
    </span>
  );
}
