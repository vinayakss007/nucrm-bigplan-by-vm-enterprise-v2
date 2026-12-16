/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * Renders the structured AI responses from `/api/tenant/ai` as plain text.
 *
 * The route returns JSON for score/predict/follow-up and falls back to a
 * string when the model did not answer with JSON, so the panel has to accept
 * both. Arrays become bullet lines; nested objects render one `key: value`
 * line per field.
 */
export function formatAiResult(value: unknown): string {
  if (value == null) return 'No result returned.';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map((item) => `• ${formatAiResult(item)}`).join('\n');
  if (typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>)
      .map(([key, item]) => `${key.replace(/_/g, ' ')}: ${Array.isArray(item) ? item.join('; ') : String(item)}`)
      .join('\n');
  }
  return String(value);
}
