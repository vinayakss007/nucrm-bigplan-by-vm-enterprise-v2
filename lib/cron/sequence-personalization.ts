/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/** The contact fields a sequence template may reference. */
export interface InterpolatableContact {
  email?: string | null;
  firstName?: string | null;
  lastName?: string | null;
}

/**
 * Replace the {{first_name}} / {{last_name}} / {{email}} placeholders the
 * sequence builder advertises. Unknown placeholders are left untouched so a
 * typo stays visible instead of silently rendering empty. The result is
 * sanitized by the caller, so contact-supplied text cannot inject HTML.
 *
 * Split out of sequence-steps.ts to stay under the 500-line ratchet.
 */
export function interpolateContactFields(template: string, contact: InterpolatableContact | null): string {
  if (!contact) return template;
  const values: Record<string, string> = {
    first_name: contact.firstName ?? '',
    last_name: contact.lastName ?? '',
    email: contact.email ?? '',
  };
  return template.replace(/\{\{\s*([a-zA-Z_]+)\s*\}\}/g, (match, rawKey: string) => {
    const key = rawKey.toLowerCase();
    return Object.prototype.hasOwnProperty.call(values, key) ? values[key]! : match;
  });
}
