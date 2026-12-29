/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { sendEmail } from '@/lib/email/service';
import { renderEmailLayout } from '@/lib/email/layout';
import { escapeHtml } from '@/lib/email/escape-html';
import { logError } from '@/lib/errors-server';

/**
 * Email a new portal client their sign-in link. Creating a client used to email
 * nobody: the link was only copied to the admin's clipboard. Never throws;
 * returns whether the provider accepted the message so the caller can report it.
 */
export async function sendPortalInviteEmail(opts: { to: string; name: string; workspace: string; loginUrl: string }): Promise<boolean> {
  const workspace = escapeHtml(opts.workspace);
  const result = await sendEmail({
    to: opts.to,
    subject: `Your ${opts.workspace} client portal access`,
    html: renderEmailLayout({
      title: `Your ${opts.workspace} client portal access`,
      brandName: opts.workspace,
      bodyHtml: `<div style="max-width:520px;margin:0 auto;padding:32px">
        <p>Hi ${escapeHtml(opts.name)},</p>
        <p>${workspace} has given you access to its client portal, where you can see your quotes, invoices and support tickets.</p>
        <a href="${escapeHtml(opts.loginUrl)}" style="display:inline-block;background:#7c3aed;color:#fff;padding:12px 28px;border-radius:8px;text-decoration:none;font-weight:600">Open the portal</a>
        <p style="color:#6b7280;font-size:13px;margin-top:16px">This link signs you in. Do not forward it.</p>
      </div>`,
    }),
    text: `Hi ${opts.name},\n\n${opts.workspace} has given you access to its client portal.\nOpen it here (this link signs you in, do not forward it):\n${opts.loginUrl}\n`,
  }).catch((err: unknown) => ({ success: false as const, error: err instanceof Error ? err.message : String(err) }));
  if (!result.success) {
    void logError({ error: new Error(`Portal invite email rejected: ${result.error ?? 'provider failure'}`), context: 'portal invite email' });
    return false;
  }
  return true;
}
