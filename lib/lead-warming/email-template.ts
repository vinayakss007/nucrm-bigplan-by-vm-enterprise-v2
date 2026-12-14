/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { generateUnsubscribeToken } from '@/lib/email/unsubscribe-token';

// ── Email Template Wrapper ────────────────────────────────────────────────

/**
 * HMAC-signed unsubscribe URL for a contact, or null when no unsubscribe
 * secret is configured (the mail then carries a reply-to-unsubscribe line
 * instead of a dead link).
 */
export function unsubscribeUrl(contactId: string): string | null {
  try {
    const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://app.nucrm.io';
    const token = generateUnsubscribeToken(contactId);
    return `${appUrl}/api/unsubscribe?contact=${encodeURIComponent(contactId)}&token=${token}`;
  } catch {
    return null;
  }
}

export function wrapInEmailTemplate(body: string, unsubLink: string | null): string {
  return `
<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 560px; margin: 0 auto; padding: 32px 24px;">
  <div style="font-size: 15px; line-height: 1.6; color: #1a1a1a;">
    ${body.replace(/\n/g, '<br>')}
  </div>
  <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 32px 0 16px;">
  <p style="font-size: 11px; color: #9ca3af; text-align: center;">
    You received this because you're a valued connection.
    ${unsubLink
      ? `<a href="${unsubLink}" style="color: #9ca3af; text-decoration: underline;">Unsubscribe</a>`
      : 'Reply to this email to unsubscribe.'}
  </p>
</div>`;
}
