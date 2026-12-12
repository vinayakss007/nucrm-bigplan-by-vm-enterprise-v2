/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #4505: the only sanctioned way to run a webhook receiver without signature
 * verification is this explicit operator opt-in.
 *
 * The three receivers that used to key the decision off the environment NAME
 * (`NODE_ENV !== 'production'` → warn-and-allow: Resend, plugin webhooks,
 * Twilio SMS) accepted forged events on any staging/preprod instance running
 * a non-production NODE_ENV — including the documented Docker preprod
 * topology serving production-like data. The decision is now the variable,
 * not the environment label: unset/false means fail-closed everywhere a
 * secret is missing; `ALLOW_INSECURE_WEBHOOKS=true` is a deliberate,
 * greppable choice for local development only. Mirrors the ALLOW_DEMO_MODE
 * pattern in lib/auth/middleware.ts.
 */
export function allowUnverifiedWebhooks(): boolean {
  return process.env['ALLOW_INSECURE_WEBHOOKS'] === 'true';
}
