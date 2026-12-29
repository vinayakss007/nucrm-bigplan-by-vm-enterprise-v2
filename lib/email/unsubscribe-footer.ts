import { unsubscribeUrl } from './service';

/**
 * Visible opt-out for commercial email sent to CRM contacts (CAN-SPAM requires one in every message;
 * the RFC 8058 List-Unsubscribe header is added separately by sendEmail when contactId is passed).
 * Returns empty strings when there is no contact to unsubscribe (e.g. a raw address).
 */
export function unsubscribeFooter(contactId?: string | null): { html: string; text: string } {
  if (!contactId) return { html: '', text: '' };
  const url = unsubscribeUrl(contactId);
  return {
    html: `<p style="margin-top:24px;font-size:12px;color:#9ca3af">Don't want these emails? <a href="${url}" style="color:#9ca3af">Unsubscribe</a></p>`,
    text: `\n\nUnsubscribe: ${url}`,
  };
}
