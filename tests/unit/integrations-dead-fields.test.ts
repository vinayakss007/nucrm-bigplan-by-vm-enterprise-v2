/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * Connections only offers fields something reads.
 *
 * Two fields were stored and never consumed: Slack's `channel` (an incoming
 * webhook posts to its own channel) and WhatsApp's `verify_token` (the GET
 * handshake is verified against the deployment's
 * WHATSAPP_WEBHOOK_VERIFY_TOKEN, one value for the app, not per tenant).
 * Offering them implied a control that did not exist.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (file: string) => readFileSync(join(process.cwd(), file), 'utf8');

describe('Connections fields', () => {
  const page = read('app/tenant/settings/integrations/page.tsx');

  it('does not offer a Slack channel override', () => {
    expect(page).not.toContain("key:'channel'");
    expect(page).toContain("key:'webhook_url'");
  });

  it('does not offer a per-tenant WhatsApp verify token', () => {
    expect(page).not.toContain("key:'verify_token'");
    expect(page).toContain("key:'phone_number_id'");
  });

  it('keeps the WhatsApp handshake on the one deployment-level value', () => {
    const route = read('app/api/webhooks/whatsapp/route.ts');
    expect(route).toContain("process.env['WHATSAPP_WEBHOOK_VERIFY_TOKEN']");
  });
});
