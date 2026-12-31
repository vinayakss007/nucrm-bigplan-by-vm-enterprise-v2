/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #5308 (batch zod-last): body schemas for the last routes that read
 * `readJsonBody` (or a provider payload) straight into the handler. Each
 * schema mirrors what its handler reads. The user-preferences schema lives
 * in ./user.ts (preferencesPatchSchema).
 *
 * Webhook schemas model the provider's payload loosely: the fields the
 * handler uses are required and typed, everything else passes through. They
 * run only after the route has verified the signature or secret on the raw
 * body, so validation never re-serialises what was signed.
 */
import { z } from 'zod';

const expectedUpdatedAt = z.string().max(64).optional().nullable();

// ── tenant/workflows/[id] PATCH ──
// `status` and `trigger_type` stay strings here: the handler checks them
// against WORKFLOW_STATUSES / WORKFLOW_TRIGGER_TYPES with its own messages
// (#2806, #4825). No `.default()` anywhere: an omitted key must leave the
// stored column untouched.
const workflowActionInput = z.object({
  action_type: z.string().trim().min(1).max(100).optional().nullable(),
  action_config: z.record(z.string(), z.unknown()).optional().nullable(),
  condition_config: z.record(z.string(), z.unknown()).optional().nullable(),
});
export const workflowPatchBodySchema = z.object({
  name: z.string().trim().min(1, 'name must not be empty').max(200),
  description: z.string().trim().max(1000).nullable(),
  status: z.string().max(50),
  is_active: z.boolean({ message: 'is_active must be a boolean' }),
  trigger_type: z.string().max(50),
  trigger_config: z.record(z.string(), z.unknown()),
  nodes: z.array(z.record(z.string(), z.unknown())),
  edges: z.array(z.record(z.string(), z.unknown())),
  actions: z.array(workflowActionInput),
  expectedUpdatedAt,
  _updated_at: expectedUpdatedAt,
}).partial();

// ── tenant/sms/webhook POST (Twilio) ──
// Twilio posts form fields as strings. A delivery-status callback carries
// MessageSid + MessageStatus; an inbound SMS carries From + Body. The route
// checks the signature over these params before parsing them here.
const twilioField = z.string().max(2000);
export const twilioDeliveryStatusSchema = z.object({
  MessageSid: z.string().min(1).max(64),
  MessageStatus: z.string().min(1).max(32),
  ErrorCode: twilioField.optional(),
  ErrorMessage: twilioField.optional(),
}).passthrough();
export const twilioIncomingSmsSchema = z.object({
  // Written as sms_messages.tenant_id, so it must be a uuid (was a 500).
  TenantId: z.union([z.literal(''), z.string().guid()]).optional(),
  From: z.string().min(1).max(64),
  Body: z.string().min(1).max(10_000),
  To: z.string().max(64).optional(),
  MessageSid: z.string().max(64).optional(),
  AccountSid: z.string().max(64).optional(),
  NumMedia: z.string().max(8).optional(),
}).passthrough();

// ── webhooks/payu POST ──
// Form fields after the hash check. The hash covers them, so a payload that
// fails here is genuine but unusable; the route acknowledges it (200) so PayU
// stops retrying, and logs it.
export const payuCallbackSchema = z.object({
  txnid: z.string().min(1).max(100),
  amount: z.string().min(1).max(32),
  status: z.string().min(1).max(32),
  email: z.string().min(1).max(320),
}).passthrough();

// ── webhooks/telegram/bot POST ──
// A Telegram Update. Only `message.chat.id` and `message.text` are read; other
// update kinds (edited_message, callback_query, ...) pass through and are ignored.
export const telegramUpdateSchema = z.object({
  update_id: z.number().int().optional(),
  message: z.object({
    chat: z.object({ id: z.number().int() }).passthrough(),
    from: z.object({ id: z.number().int() }).passthrough().optional(),
    text: z.string().max(10_000).optional(),
  }).passthrough().optional(),
}).passthrough();
