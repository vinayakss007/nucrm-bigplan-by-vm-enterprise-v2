/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * The one HTML shell for transactional email.
 *
 * Every sender used to hand-roll its own `<div style=…>`, so the same product
 * sent differently branded, differently structured mail depending on which
 * code path fired. This is a table-based, responsive document (email clients
 * ignore modern CSS) with a brand header, a body slot and a footer slot for
 * things like an unsubscribe link.
 *
 * `bodyHtml` and `footerHtml` are HTML and are inserted as-is: callers must
 * escape any user/contact-supplied value before interpolating it.
 */
import { escapeHtml } from './escape-html';

/** The company behind the product, shown in every email footer. */
const ABETWORKS_URL = 'https://abetworks.in';

export interface EmailLayoutOptions {
  bodyHtml: string;
  /** Document title and hidden preheader. */
  title?: string;
  /** Extra footer content (e.g. an unsubscribe link). */
  footerHtml?: string;
  brandName?: string;
}

export function renderEmailLayout({ bodyHtml, title, footerHtml, brandName }: EmailLayoutOptions): string {
  const brand = brandName || process.env.SMTP_FROM_NAME || 'NuCRM';
  const safeBrand = escapeHtml(brand);
  const safeTitle = escapeHtml(title ?? brand);
  const year = new Date().getFullYear();

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${safeTitle}</title>
</head>
<body style="margin:0;padding:0;background:#f4f4f5;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${safeTitle}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f5;padding:24px 12px;">
  <tr>
    <td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:12px;overflow:hidden;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
        <tr>
          <td style="padding:20px 24px;background:#7c3aed;color:#ffffff;font-size:18px;font-weight:700;">${safeBrand}</td>
        </tr>
        <tr>
          <td style="padding:24px;color:#111827;font-size:15px;line-height:1.6;">${bodyHtml}</td>
        </tr>
        <tr>
          <td style="padding:16px 24px;border-top:1px solid #e5e7eb;color:#9ca3af;font-size:12px;line-height:1.5;">
            ${footerHtml ?? `Sent by ${safeBrand}.`}
            <p style="margin:8px 0 0;">&copy; ${year} ${safeBrand} &middot; <a href="${ABETWORKS_URL}" style="color:#9ca3af;text-decoration:underline;">abetworks.in</a></p>
          </td>
        </tr>
      </table>
    </td>
  </tr>
</table>
</body>
</html>`;
}
