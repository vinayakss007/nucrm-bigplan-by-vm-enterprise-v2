/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { sendEmail } from '@/lib/email/service';
import { renderEmailLayout } from '@/lib/email/layout';
import { escapeHtml } from '@/lib/email/escape-html';
import { logError } from '@/lib/errors-server';
import { CONFIRM_TTL_HOURS, confirmUrl } from '@/lib/public-ticket-confirmation';

/**
 * Mail the confirmation link for an anonymous ticket (see
 * lib/public-ticket-confirmation.ts). Never throws: the caller answers the same
 * response whether or not the mail went out.
 */
export async function sendTicketConfirmationEmail(opts: {
  to: string; workspace: string; subject: string; token: string;
}): Promise<void> {
  const url = confirmUrl(opts.token);
  const title = `Confirm your support request to ${opts.workspace}`;
  try {
    const result = await sendEmail({
      to: opts.to,
      subject: title,
      html: renderEmailLayout({
        title,
        brandName: opts.workspace,
        bodyHtml: `<div style="max-width:520px;margin:0 auto;padding:32px">
          <p>Someone asked ${escapeHtml(opts.workspace)} for help using this email address:</p>
          <p><strong>${escapeHtml(opts.subject)}</strong></p>
          <p>If that was you, confirm the request so it reaches the team under your account.</p>
          <a href="${escapeHtml(url)}" style="display:inline-block;background:#7c3aed;color:#fff;padding:12px 28px;border-radius:8px;text-decoration:none;font-weight:600">Confirm my request</a>
          <p style="color:#6b7280;font-size:13px;margin-top:16px">The link expires in ${CONFIRM_TTL_HOURS} hours. If you did not ask for help, ignore this email.</p>
        </div>`,
      }),
      text: `Someone asked ${opts.workspace} for help using this email address:\n\n${opts.subject}\n\nIf that was you, confirm the request:\n${url}\n\nThe link expires in ${CONFIRM_TTL_HOURS} hours. If you did not ask for help, ignore this email.\n`,
    });
    if (!result.success) {
      void logError({ error: new Error(`Public ticket confirmation email rejected: ${result.error ?? 'provider failure'}`), context: 'public/tickets confirm email', level: 'warning' });
    }
  } catch (err) {
    void logError({ error: err, context: 'public/tickets confirm email', level: 'warning' });
  }
}
