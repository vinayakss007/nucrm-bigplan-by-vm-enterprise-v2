/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/** Normalised mailbox message (#4762), independent of the provider. */
export interface SyncedEmail {
  providerMessageId: string;
  providerThreadId: string;
  subject: string;
  fromEmail: string;
  toEmails: string[];
  ccEmails: string[];
  snippet: string;
  bodyText: string;
  bodyHtml: string | null;
  sentAt: Date | null;
  isRead: boolean;
}

export interface MailboxTokens {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: Date;
  emailAddress?: string;
}
