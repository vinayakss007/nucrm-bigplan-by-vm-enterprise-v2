/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Prompt PII redaction for the AI gateway (#4769).
 *
 * Prompts are built from CRM records, so they carry customer emails, phone
 * numbers and card-like digits. The gateway is the single place every provider
 * call passes through, so the redaction lives here:
 *
 *  - each match becomes a stable placeholder (`[EMAIL_1]`, `[PHONE_2]`, …);
 *  - the mapping lives only for the duration of that call, so restoration is
 *    inherently scoped to the request that created it;
 *  - the model's answer is restored before the caller sees it, so a completion
 *    that echoes a placeholder still reads as the original value;
 *  - only counts are safe to log, never the values.
 */

export interface RedactionCounts {
  email: number;
  phone: number;
  card: number;
}

export interface Redactor {
  /** Replace PII in `text` with stable placeholders. */
  redact(text: string): string;
  /** Put the original values back into a model answer. */
  restore(answer: string): string;
  /** Number of values redacted so far, by kind. Safe to log. */
  counts: RedactionCounts;
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
// Candidate runs for card-like numbers; validated by digit count + Luhn below.
const CARD_CANDIDATE = /\b\d(?:[ -]?\d){12,18}\b/g;
// Candidate runs for phones; validated by digit count below.
const PHONE_CANDIDATE = /\+?\d[\d ().-]{7,}\d/g;
const PLACEHOLDER = /\[(EMAIL|PHONE|CARD)_(\d+)\]/g;
// A date prefix makes a digit run a timestamp, not a phone ("2026-12-15 10").
const DATE_PREFIX = /^\d{4}-\d{2}-\d{2}/;

function digits(value: string): string {
  return value.replace(/\D/g, '');
}

/** Luhn checksum: keeps order numbers and dates out of the card bucket. */
function luhn(digitString: string): boolean {
  if (digitString.length < 13 || digitString.length > 19) return false;
  let sum = 0;
  let double = false;
  for (let i = digitString.length - 1; i >= 0; i--) {
    let d = Number(digitString[i]);
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

export function createRedactor(): Redactor {
  const originals = new Map<string, string>();
  const counts: RedactionCounts = { email: 0, phone: 0, card: 0 };

  const placeholder = (kind: 'EMAIL' | 'PHONE' | 'CARD', value: string): string => {
    // The same value reached twice gets the same placeholder, so the model sees
    // one token per distinct value instead of an arbitrary per-occurrence id.
    for (const [token, original] of originals) {
      if (original === value) return token;
    }
    const token = `[${kind}_${counts[kind.toLowerCase() as keyof RedactionCounts] + 1}]`;
    counts[kind.toLowerCase() as keyof RedactionCounts] += 1;
    originals.set(token, value);
    return token;
  };

  return {
    counts,
    redact(text: string): string {
      if (!text) return text;
      let out = text.replace(EMAIL, (m) => placeholder('EMAIL', m));
      out = out.replace(CARD_CANDIDATE, (m) => (luhn(digits(m)) ? placeholder('CARD', m) : m));
      out = out.replace(PHONE_CANDIDATE, (m) => {
        const d = digits(m);
        if (DATE_PREFIX.test(m) || d.length < 10 || d.length > 15) return m;
        return placeholder('PHONE', m);
      });
      return out;
    },
    restore(answer: string): string {
      if (!answer) return answer;
      return answer.replace(PLACEHOLDER, (token) => originals.get(token) ?? token);
    },
  };
}
