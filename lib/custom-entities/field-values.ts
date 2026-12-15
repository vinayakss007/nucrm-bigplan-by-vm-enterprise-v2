/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Turn a form control's string into the value the custom-entity API validates.
 *
 * A number input yields a string, a checkbox yields a boolean, and a JSON
 * textarea yields whatever the user typed. The API checks `isNaN(Number(v))`
 * for numbers and `typeof v === 'boolean' || 'true'/'false'` for booleans, so
 * coercing here keeps a valid entry from being rejected and keeps an invalid
 * one (e.g. `abc` in a number field) as typed so the server says why.
 */
export type CustomFieldValue = string | number | boolean | unknown;

export function coerceFieldValue(type: string, raw: string | boolean): CustomFieldValue {
  if (typeof raw === 'boolean') return raw;
  const trimmed = raw.trim();
  if (trimmed === '') return '';

  switch (type) {
    case 'number': {
      const n = Number(trimmed);
      return Number.isFinite(n) ? n : trimmed; // invalid stays a string → 400 with a reason
    }
    case 'boolean':
      return trimmed === 'true';
    case 'json': {
      try { return JSON.parse(trimmed) as unknown; } catch { return trimmed; }
    }
    default:
      return raw;
  }
}
