/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * Mailbox provider registry (#4762). Integration type → provider implementation,
 * so the sync loop and the OAuth routes never name a provider directly.
 */
import { gmailProvider } from './google';
import { outlookProvider } from './outlook';
import type { MailProvider } from './types';

export function mailProviderFor(integrationType: string): MailProvider | null {
  if (integrationType === gmailProvider.type) return gmailProvider;
  if (integrationType === outlookProvider.type) return outlookProvider;
  return null;
}
