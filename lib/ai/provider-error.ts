/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Operator-facing detail for a provider's non-OK HTTP response.
 *
 * A wrong base_url commonly answers with an HTML page (a hosting 404, a login
 * redirect) instead of an API error body. "404 <!DOCTYPE html>…" alone does not
 * tell an operator which endpoint to fix, so when the body is HTML and the URL
 * is known, name the endpoint and the likely cause. Kept pure so the gateway's
 * message shape is testable without its db/credits dependencies.
 */
export function providerErrorDetail(status: number, text: string, url?: string): string {
  const body = text.slice(0, 200);
  const looksHtml = /^\s*(?:<!doctype\s+html|<html)/i.test(text);
  if (looksHtml && url) {
    return `${status} HTML page from ${url} (not an API response) — check this provider's base_url. ${body}`;
  }
  return `${status} ${body}`;
}
