/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * Inbox helpers (#4762, final slice).
 *
 * The reply goes to the person on the other side of the thread: the linked
 * contact when there is one, otherwise the sender of the latest inbound
 * message. Pure so the routing rule is testable without a mailbox.
 */
export interface InboxMessageLike {
  direction: string;
  fromEmail: string;
}

export function counterpartyEmail(
  contactEmail: string | null | undefined,
  messages: readonly InboxMessageLike[],
): string | null {
  if (contactEmail) return contactEmail;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (message.direction === 'inbound' && message.fromEmail) return message.fromEmail;
  }
  return messages[messages.length - 1]?.fromEmail || null;
}

/** `Re: Foo` from `Foo`, without stacking prefixes. */
export function replySubject(subject: string | null | undefined): string {
  const trimmed = (subject ?? '').trim();
  if (!trimmed) return 'Re: your message';
  return /^re:/i.test(trimmed) ? trimmed : `Re: ${trimmed}`;
}
