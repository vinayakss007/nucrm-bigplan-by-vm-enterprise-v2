/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Shared SMS/WhatsApp delivery for both automation engines (#4393 follow-up
 * to #4740). The rule engine (engine.ts) and the visual workflow executor
 * now send through one implementation: SMS via the canonical lib/sms
 * service (env Twilio config + smsMessages ledger), WhatsApp via the
 * tenant's Meta integration. Result-form functions feed the engine's
 * actionFailures; throw-forms feed the executor (whose convention is to
 * throw inside the action, caught per-node).
 */
import { and, eq } from 'drizzle-orm';
import { db } from '@/drizzle/db';
import { integrations } from '@/drizzle/schema';
import { safeFetch } from '@/lib/security/ssrf';
import { captureError } from '@/lib/capture-error';
import type { ConfigValue } from './types';

export interface ChannelResult {
  success: boolean;
  error?: string;
}

export async function sendWhatsAppViaIntegration(args: {
  tenantId: string;
  to: string;
  templateName?: string;
  language?: string;
  components?: ConfigValue[];
}): Promise<ChannelResult> {
  const integration = await db.query.integrations.findFirst({
    where: and(
      eq(integrations.tenantId, args.tenantId),
      eq(integrations.type, 'whatsapp'),
      eq(integrations.isActive, true),
    ),
  });
  const cfg = integration?.config as { phone_number_id?: string; access_token?: string } | undefined;
  if (!cfg?.phone_number_id || !cfg?.access_token) {
    return { success: false, error: 'WhatsApp integration is not configured for this workspace' };
  }
  try {
    const res = await safeFetch(`https://graph.facebook.com/v17.0/${cfg.phone_number_id}/messages`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${cfg.access_token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: args.to.replace(/[^0-9]/g, ''),
        type: 'template',
        template: {
          name: args.templateName || 'hello_world',
          language: { code: args.language || 'en' },
          components: args.components || [],
        },
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      const errText = typeof res.text === 'function' ? await res.text().catch(() => '') : '';
      return { success: false, error: `Meta returned HTTP ${res.status}${errText ? ` — ${errText.slice(0, 200)}` : ''}` };
    }
    return { success: true };
  } catch (err) {
    captureError(err, 'automation:whatsapp-send');
    return { success: false, error: err instanceof Error ? err.message : 'WhatsApp send failed' };
  }
}

/**
 * Free-form WhatsApp text for sequence steps (#4759).
 *
 * Meta only delivers free-form text inside the 24-hour customer-service window;
 * outside it the API rejects the message and the rejection is returned (the
 * step is retried, never marked sent). Template sends stay in
 * `sendWhatsAppViaIntegration`.
 */
export async function sendWhatsAppTextViaIntegration(args: {
  tenantId: string;
  to: string;
  body: string;
}): Promise<ChannelResult> {
  const integration = await db.query.integrations.findFirst({
    where: and(
      eq(integrations.tenantId, args.tenantId),
      eq(integrations.type, 'whatsapp'),
      eq(integrations.isActive, true),
    ),
  });
  const cfg = integration?.config as { phone_number_id?: string; access_token?: string } | undefined;
  if (!cfg?.phone_number_id || !cfg?.access_token) {
    return { success: false, error: 'WhatsApp integration is not configured for this workspace' };
  }
  try {
    const res = await safeFetch(`https://graph.facebook.com/v17.0/${cfg.phone_number_id}/messages`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${cfg.access_token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: args.to.replace(/[^0-9]/g, ''),
        type: 'text',
        text: { body: args.body.slice(0, 4096) },
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      const errText = typeof res.text === 'function' ? await res.text().catch(() => '') : '';
      return { success: false, error: `Meta returned HTTP ${res.status}${errText ? ` — ${errText.slice(0, 200)}` : ''}` };
    }
    return { success: true };
  } catch (err) {
    captureError(err, 'automation:whatsapp-text-send');
    return { success: false, error: err instanceof Error ? err.message : 'WhatsApp send failed' };
  }
}

export async function sendSmsViaService(args: {
  tenantId: string;
  contactId?: string;
  to: string;
  body: string;
  from?: string;
}): Promise<ChannelResult> {
  try {
    // Lazy: keeps lib/sms (and its schema barrel) out of this module's static
    // graph, so executor importers that mock db/schema partially don't drag
    // the SMS ledger module in at load time.
    const { sendSMS } = await import('@/lib/sms');
    const sent = await sendSMS({
      tenantId: args.tenantId,
      contactId: args.contactId,
      to: args.to,
      body: args.body,
      ...(args.from ? { from: args.from } : {}),
    });
    return sent.success
      ? { success: true }
      : { success: false, error: sent.error ?? 'SMS provider rejected the automated send' };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    captureError(new Error(`SMS send failed: ${message}`), 'automation:sms-send');
    return { success: false, error: message };
  }
}

export async function runWhatsAppChannelAction(args: Parameters<typeof sendWhatsAppViaIntegration>[0]): Promise<void> {
  const sent = await sendWhatsAppViaIntegration(args);
  if (!sent.success) throw new Error(sent.error ?? 'WhatsApp send failed');
}

export async function runSmsChannelAction(args: Parameters<typeof sendSmsViaService>[0]): Promise<void> {
  const sent = await sendSmsViaService(args);
  if (!sent.success) throw new Error(sent.error ?? 'SMS provider rejected the send');
}
