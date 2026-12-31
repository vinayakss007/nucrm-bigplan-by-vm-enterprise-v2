/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #5308 (batch rest-3): request-body schemas for tenant routes that used to
 * read `readJsonBody` straight into the handler. Each schema mirrors what its
 * handler reads: the same keys, the same optional/required split, and the DB
 * CHECK / length limits of the columns the values land in. Where a handler
 * owns a check with its own message (SSO input, order transitions, provider
 * config policy), the schema pins only the types and leaves that check in place.
 */
import { z } from 'zod';
import { uuidIdSchema } from '@/lib/validation/uuid';
import { createPluginSchema } from '@/lib/api/schemas/api-c-1';

const expectedUpdatedAt = z.string().max(64).optional().nullable();
const dateString = z.string().trim().max(40).refine((v) => !Number.isNaN(Date.parse(v)), 'must be a valid date');

// ── notes/bulk POST ──
export const notesBulkBodySchema = z.object({
  entity_type: z.enum(['contact', 'deal', 'lead', 'company', 'task'], {
    message: 'entity_type must be one of: contact, deal, lead, company, task',
  }),
  // MAX_BULK (500) stays in the handler with its own message.
  entity_ids: z.array(uuidIdSchema).min(1, 'entity_ids array required').max(10000),
  content: z.string().trim().min(1, 'content required').max(50000),
});

// ── notifications/matrix PATCH ──
// Unknown event keys are dropped by the handler (EVENT_KEYS); each value is the per-channel switch set.
export const notificationMatrixBodySchema = z.object({
  matrix: z.record(z.string().max(100), z.object({
    in_app: z.boolean().optional(),
    email: z.boolean().optional(),
    telegram: z.boolean().optional(),
  }), { message: 'matrix object required' }),
  expectedUpdatedAt,
});

// ── notifications PATCH / DELETE ──
export const notificationReadBodySchema = z.object({
  action: z.literal('mark_all_read').optional(),
  markAllRead: z.boolean().optional(),
  id: uuidIdSchema.optional(),
  expectedUpdatedAt,
});
/** DELETE: a bodyless request clears all (#4841); a body names one notification. */
export const notificationDeleteBodySchema = z.object({
  id: uuidIdSchema.optional(),
  expectedUpdatedAt,
});

// ── offers/[quoteId]/send POST ──
export const offerSendBodySchema = z.object({
  to_email: z.string().trim().email().max(320).optional().nullable().or(z.literal('')),
  // Past dates are refused by the handler with its own message.
  expires_at: dateString.optional().nullable().or(z.literal('')),
  message: z.string().max(5000).optional().nullable(),
});

// ── orders/[id] PUT ──
// chk_orders_status; the transition rules stay in the handler (VALID_TRANSITIONS).
const ORDER_STATUSES = [
  'draft', 'pending', 'confirmed', 'processing', 'shipped', 'delivered', 'completed',
  'cancelled', 'refunded', 'on_hold', 'pending_fulfillment', 'awaiting_stock', 'pending_approval',
] as const;
const orderText = (max: number) => z.string().max(max).optional().nullable();
/** Money fields: the handler parses and range-checks them (#2256). */
const orderMoney = z.union([z.number(), z.string().trim().max(32)]).optional();
export const orderUpdateBodySchema = z.object({
  title: orderText(500),
  status: z.enum(ORDER_STATUSES).optional(),
  expectedDeliveryDate: dateString.optional().nullable(),
  shippingAddress: orderText(1000),
  shippingCity: orderText(200),
  shippingState: orderText(200),
  shippingCountry: orderText(200),
  shippingPostalCode: orderText(50),
  trackingNumber: orderText(200),
  shippingCarrier: orderText(200),
  notes: orderText(10000),
  customerNotes: orderText(10000),
  totalAmount: orderMoney,
  subtotal: orderMoney,
  discount: orderMoney,
  // Only their presence is read: a caller-supplied stamp suppresses the server's.
  shippedAt: z.string().max(40).optional().nullable(),
  deliveredAt: z.string().max(40).optional().nullable(),
  cancelledAt: z.string().max(40).optional().nullable(),
  expectedUpdatedAt,
  _updated_at: expectedUpdatedAt,
});

// ── partners/[id]/deals POST ──
export const partnerDealRegistrationBodySchema = z.object({
  dealTitle: z.string().trim().min(1, 'dealTitle, contactName, and contactEmail are required').max(500),
  contactName: z.string().trim().min(1, 'dealTitle, contactName, and contactEmail are required').max(200),
  contactEmail: z.string().trim().email().max(320),
  expectedValue: z.number({ message: 'expectedValue must be a non-negative number' }).min(0, 'expectedValue must be a non-negative number'),
  expiresAt: dateString.optional().nullable(),
});

// ── plugin-engine POST / PATCH and plugin-engine/actions POST ──
// Provider config bags are checked against the provider's declared configFields
// by integrationConfigResponse in the handler; here they only have to be objects.
const integrationConfig = z.record(z.string().max(200), z.unknown());
export const pluginEngineCreateBodySchema = z.object({
  provider_id: z.string().trim().min(1, 'provider_id and name are required').max(100),
  name: z.string().trim().min(1, 'provider_id and name are required').max(200),
  config: integrationConfig.optional().nullable(),
  test_only: z.boolean().optional(),
  enabled: z.boolean().optional(),
});
export const pluginEngineUpdateBodySchema = z.object({
  id: uuidIdSchema,
  name: z.string().trim().max(200).optional(),
  config: integrationConfig.optional().nullable(),
  enabled: z.boolean().optional(),
  expectedUpdatedAt,
});
export const pluginEngineActionBodySchema = z.object({
  instance_id: uuidIdSchema,
  action: z.string().trim().min(1, 'instance_id and action are required').max(200),
  // Action parameters are the provider action's own inputs.
  params: z.record(z.string().max(200), z.unknown()).optional().nullable(),
});

// ── plugins/[id]/execute POST ──
export const pluginExecuteBodySchema = z.object({
  action: z.string().trim().min(1, 'action is required').max(200),
  // Substituted into the action's path/body template; keys are the template's own.
  params: z.record(z.string().max(200), z.unknown()).optional().nullable(),
});

// ── plugins/[id] PATCH: the create schema's fields, all optional, plus status ──
export const pluginUpdateBodySchema = createPluginSchema.partial().extend({
  status: z.enum(['active', 'disabled']).optional(),
  expectedUpdatedAt,
});

// ── sso/providers POST and sso/providers/[id] PATCH ──
// validateInput (sso/providers/route.ts) owns required-ness, the issuer scheme
// and the email-domain shape with its own messages; this pins the types.
export const ssoProviderBodySchema = z.object({
  name: z.string().max(200).optional(),
  issuer: z.string().max(2048).optional(),
  client_id: z.string().max(500).optional(),
  client_secret: z.string().max(4096).optional(),
  email_domains: z.array(z.string().max(253)).max(100).optional(),
  authorization_endpoint: z.string().max(2048).optional(),
  token_endpoint: z.string().max(2048).optional(),
  jwks_uri: z.string().max(2048).optional(),
  is_active: z.boolean().optional(),
  expectedUpdatedAt,
});
