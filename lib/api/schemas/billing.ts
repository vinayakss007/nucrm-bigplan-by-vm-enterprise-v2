/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { API_KEY_SCOPES } from '@/lib/auth/api-key-scopes';
import { z } from 'zod';
import { uuidIdSchema } from '@/lib/validation/uuid';
import { uuid, requiredString } from './common';

/**
 * #2258 — the ONE invoice-status vocabulary the app accepts, kept byte-for-byte
 * in sync with the DB CHECK `chk_invoices_status` (widened by migration
 * 0112_invoice_status_vocab and registered in scripts/constraint-vocab.json).
 *
 * Before this, Zod allowed `void`/`refunded` that the DB rejected (schema-valid
 * payload → 23514), while DB-legal `written_off`/`pending` were unaddressable
 * through the API. Per-value decisions:
 *   void         — REAL product state: lib/billing/payments.ts and the PayU
 *                  webhook both refuse payments against a `void` invoice, a
 *                  guard that could never fire while the CHECK rejected it.
 *                  The DB was widened to accept it; Zod keeps it.
 *   refunded     — NOT a product state for invoices: refunds live in the
 *                  invoice_payments ledger and recalculateInvoicePayments()
 *                  deliberately preserves the invoice status across a refund
 *                  (lib/billing/payments.ts:58-59). It had no writer and no
 *                  reader anywhere and reads like a copy-paste from
 *                  createOrderSchema. REMOVED from Zod so the API answers a
 *                  clear 400 instead of writing a status nothing understands.
 *   written_off  — DB-legal (bad-debt write-offs, legacy rows may carry it);
 *                  added to Zod so those rows stay PATCH-able.
 *   pending      — DB-legal; same reasoning as `written_off`.
 *
 * `paid`/`partially_paid` remain in the vocabulary (the ledger writes them) but
 * the PUT route still rejects hand-setting them — that is ownership, not
 * vocabulary (#2226).
 *
 * Any change here MUST be mirrored in
 * drizzle/migrations/0112_invoice_status_vocab.sql (or its successor) and
 * scripts/constraint-vocab.json, or tests/unit/schema/
 * invoice-status-vocab-migration.test.ts fails.
 */
export const INVOICE_STATUSES = [
  'draft',
  'sent',
  'paid',
  'overdue',
  'cancelled',
  'partially_paid',
  'written_off',
  'pending',
  'void',
] as const;

// ── Invoice schemas ──
export const createInvoiceSchema = z.object({
  contact_id: uuid,
  company_id: uuid,
  // Flow review: the deal the invoice bills, so it shows on that deal.
  deal_id: uuid,
  issue_date: z.string().date().default(() => new Date().toISOString().split('T')[0]!),
  due_date: z.string().date().optional().nullable(),
  status: z.enum(INVOICE_STATUSES).optional().default('draft'),
  line_items: z.array(z.object({
    description: z.string().max(500),
    quantity: z.coerce.number().min(0),
    unit_price: z.coerce.number().min(0),
    tax_rate: z.coerce.number().min(0).max(100).optional().default(0),
  })).min(1, 'At least one line item required'),
  notes: z.string().trim().max(2000).nullable().optional(),
  terms: z.string().trim().max(2000).nullable().optional(),
  discount: z.coerce.number().min(0).optional().default(0),
  tax_rate: z.coerce.number().min(0).max(100).optional().default(0),
});

export const updateInvoiceSchema = createInvoiceSchema.partial();

export const invoiceQuerySchema = z.object({
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  status: z.string().optional(),
  contact_id: uuidIdSchema.optional(),
  deal_id: uuidIdSchema.optional(),
  dealId: uuidIdSchema.optional(),
});

/**
 * #3590 — the status vocabularies the tables actually accept. Both mirror the
 * CHECK constraints in drizzle/migrations/0050_data_validation_checks.sql
 * exactly: nothing that passes Zod may die at INSERT with 23514, and nothing
 * the table accepts should be unreachable from the create API. The invoice
 * vocabulary above follows the same rule (see migration 0112).
 */
export const QUOTE_STATUSES = [
  'draft', 'sent', 'viewed', 'accepted', 'declined', 'expired',
  'pending', 'expired_pending', 'converted', 'cancelled',
] as const;

export const CONTRACT_STATUSES = [
  'draft', 'pending_approval', 'active', 'expired', 'terminated',
  'under_review', 'suspended', 'cancelled', 'renewed', 'completed',
  'pending_signature', 'amendment_pending',
] as const;

// ── Quote schemas ──
export const createQuoteSchema = z.object({
  contact_id: uuid,
  company_id: uuid,
  deal_id: uuid,
  title: requiredString.max(200),
  status: z.enum(QUOTE_STATUSES).optional().default('draft'),
  issue_date: z.string().date().optional().nullable(),
  expiry_date: z.string().date().optional().nullable(),
  line_items: z.array(z.object({
    description: z.string().max(500),
    quantity: z.coerce.number().min(0),
    unit_price: z.coerce.number().min(0),
    tax_rate: z.coerce.number().min(0).max(100).optional().default(0),
  })).min(1, 'At least one line item required'),
  notes: z.string().trim().max(2000).nullable().optional(),
  terms: z.string().trim().max(2000).nullable().optional(),
  discount: z.coerce.number().min(0).optional().default(0),
  // #2876 — the Create Quote modal has a Tax input (page.tsx:340) that the route threw
  // away with `const tax = 0`. It is an AMOUNT, not a rate: documentTotal() is
  // subtotal − discount + tax (lib/money.ts:57-59), matching the `tax` column.
  tax: z.coerce.number().min(0).optional().default(0),
});

export const updateQuoteSchema = createQuoteSchema.partial();

export const quoteQuerySchema = z.object({
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  status: z.string().optional(),
  contact_id: uuidIdSchema.optional(),
  deal_id: uuidIdSchema.optional(),
  q: z.string().optional(),
});

// ── Order schemas ──
/**
 * #2876 — `title`, `order_date` and `expected_delivery_date` are declared here
 * because the Create Order modal collects all three (`app/tenant/orders/page.tsx:314-325`)
 * and the route was hard-coding `Order ${orderNumber}` / today / null. Absent keys keep
 * that behaviour, so an API client posting the old shape is unaffected.
 */
export const createOrderSchema = z.object({
  contact_id: uuid,
  company_id: uuid,
  title: z.string().trim().max(200).optional(),
  status: z.enum(['pending', 'confirmed', 'processing', 'shipped', 'delivered', 'cancelled', 'refunded']).optional().default('pending'),
  order_date: z.string().date().optional().nullable(),
  expected_delivery_date: z.string().date().optional().nullable(),
  line_items: z.array(z.object({
    description: z.string().max(500),
    quantity: z.coerce.number().min(0),
    unit_price: z.coerce.number().min(0),
  })).min(1, 'At least one line item required'),
  shipping_address: z.string().trim().max(500).nullable().optional(),
  tracking_number: z.string().trim().max(100).nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
});

export const updateOrderSchema = createOrderSchema.partial();

export const orderQuerySchema = z.object({
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  status: z.string().optional(),
  contact_id: uuidIdSchema.optional(),
  deal_id: uuidIdSchema.optional(),
  q: z.string().optional(),
});

// ── Subscription schemas ──
/**
 * #2876 — the Create Subscription modal collects a name, a plan name and an amount
 * (`app/tenant/subscriptions/page.tsx:166-190`) and none of the three was in this
 * schema, so the route's insert kept them hard-coded
 * (`name: 'Subscription'`, `planName: null`, `amount: '0'`). The amount is what the
 * panel's MRR/ARR header sums (`page.tsx:84-85`), so a subscription created through
 * the UI would have counted as $0 even once the field names lined up.
 *
 * `payment_method` / `last4` are deliberately NOT added: they sit in the page's form
 * state but no input renders them, so they are always empty. A field nobody collects
 * is a field nobody should declare.
 */
export const createSubscriptionSchema = z.object({
  contact_id: uuid,
  company_id: uuid,
  service_id: uuid,
  name: z.string().trim().max(200).optional(),
  plan_name: z.string().trim().max(200).nullable().optional(),
  amount: z.coerce.number().min(0).optional().default(0),
  // No `.default('trial')` here (#2876): the modal never asks for a status, so a default
  // was the only thing this field could take — and it contradicted both the column
  // (`serviceSubscriptions.status` defaults to 'active', drizzle/schema/billing.ts:485)
  // and the panel, whose MRR/ARR sums only count rows with `status === 'active'`
  // (page.tsx:84-85). Every subscription created through the UI was filed as a trial and
  // silently left the revenue arithmetic. Omitted now, so the route's own
  // `status ?? 'active'` decides; a client that means a trial still says so.
  status: z.enum(['trial', 'active', 'paused', 'cancelled', 'expired', 'past_due', 'incomplete']).optional(),
  start_date: z.string().date().optional().nullable(),
  end_date: z.string().date().optional().nullable(),
  trial_end_date: z.string().date().optional().nullable(),
  billing_frequency: z.enum(['monthly', 'quarterly', 'yearly']).optional().default('monthly'),
  auto_renew: z.boolean().optional().default(true),
  quantity: z.coerce.number().int().min(1).optional().default(1),
});

export const updateSubscriptionSchema = createSubscriptionSchema.partial();

export const subscriptionQuerySchema = z.object({
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  status: z.string().optional(),
  contact_id: uuidIdSchema.optional(),
  q: z.string().optional(),
});

// ── Contract schemas ──
/**
 * Mirrors `chk_contracts_contract_type` exactly. The column is NOT NULL and the
 * check has no NULL escape, so a value outside this list cannot be stored — the
 * route used to default to `'other'`, which the database then refused, and the
 * create form offered `sales` and `other` as choices. Exported so the picker in
 * app/tenant/contracts is rendered from the same list instead of drifting again.
 */
export const CONTRACT_TYPES = [
  'service', 'nda', 'sla', 'partnership', 'employment', 'vendor', 'non_compete',
  'licensing', 'consulting', 'master_service', 'statement_of_work', 'amendment',
  'end_user_license',
] as const;

/** Display names for the picker, keyed off CONTRACT_TYPES so it cannot drift. */
export const CONTRACT_TYPE_LABELS: Record<ContractType, string> = {
  service: 'Service', nda: 'NDA', sla: 'SLA', partnership: 'Partnership',
  employment: 'Employment', vendor: 'Vendor', non_compete: 'Non-compete',
  licensing: 'Licensing', consulting: 'Consulting', master_service: 'Master service',
  statement_of_work: 'Statement of work', amendment: 'Amendment',
  end_user_license: 'End-user licence',
};

export type ContractType = typeof CONTRACT_TYPES[number];

export const createContractSchema = z.object({
  title: requiredString.max(200),
  contact_id: uuid,
  company_id: uuid,
  type: z.enum(CONTRACT_TYPES).nullable().optional(),
  status: z.enum(CONTRACT_STATUSES).optional().default('draft'),
  start_date: z.string().date().default(() => new Date().toISOString().split('T')[0]!),
  end_date: z.string().date().optional().nullable(),
  value: z.coerce.number().min(0).optional().default(0),
  description: z.string().trim().max(5000).nullable().optional(),
  terms: z.string().trim().max(5000).nullable().optional(),
});

export const updateContractSchema = createContractSchema.partial();

export const contractQuerySchema = z.object({
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  status: z.string().optional(),
  contact_id: uuidIdSchema.optional(),
  deal_id: uuidIdSchema.optional(),
  q: z.string().optional(),
});

// ── Service schemas (original) ──
export const createServiceSchema = z.object({
  name: requiredString.max(200),
  description: z.string().trim().max(2000).nullable().optional(),
  hourly_rate: z.coerce.number().min(0).optional().default(0),
  monthly_rate: z.coerce.number().min(0).optional().default(0),
  yearly_rate: z.coerce.number().min(0).optional().default(0),
  category: z.string().trim().max(100).nullable().optional(),
  is_active: z.boolean().optional().default(true),
});

export const updateServiceSchema = createServiceSchema.partial();

// ── Product schemas (original) ──
export const createProductSchema = z.object({
  name: requiredString.max(200),
  description: z.string().trim().max(2000).nullable().optional(),
  sku: z.string().trim().max(100).nullable().optional(),
  price: z.coerce.number().min(0).optional().default(0),
  cost: z.coerce.number().min(0).optional().default(0),
  tax_rate: z.coerce.number().min(0).max(100).optional().default(0),
  category: z.string().trim().max(100).nullable().optional(),
  is_active: z.boolean().optional().default(true),
});

export const updateProductSchema = createProductSchema.partial();

// ── API Key schemas (original) ──
//
// #4299: expiry used to be three different field names that never met — the UI
// sent `expires_days` (a string), the route read raw `expires_in_days`, and this
// schema accepted `expires_at` which the route then ignored. Both accepted forms
// now live in the validated contract: an absolute ISO timestamp or a positive
// number of days. The route prefers `expires_at` when both are supplied.
export const createApiKeySchema = z.object({
  name: requiredString.max(100),
  // Audit 2026-12-30 finding 1: a fixed vocabulary, not any string.
  scopes: z.array(z.enum(API_KEY_SCOPES as [string, ...string[]])).min(1, 'At least one scope required').max(32),
  expires_at: z.string().datetime().optional().nullable(),
  expires_in_days: z.number().int().positive().max(3650).optional().nullable(),
});

export const updateApiKeySchema = createApiKeySchema.partial();

// ── Type exports ──
export type CreateInvoiceInput = z.infer<typeof createInvoiceSchema>;
export type UpdateInvoiceInput = z.infer<typeof updateInvoiceSchema>;
export type CreateQuoteInput = z.infer<typeof createQuoteSchema>;
export type CreateOrderInput = z.infer<typeof createOrderSchema>;
export type CreateSubscriptionInput = z.infer<typeof createSubscriptionSchema>;
export type CreateContractInput = z.infer<typeof createContractSchema>;
export type CreateServiceInput = z.infer<typeof createServiceSchema>;
export type CreateProductInput = z.infer<typeof createProductSchema>;
export type CreateApiKeyInput = z.infer<typeof createApiKeySchema>;
