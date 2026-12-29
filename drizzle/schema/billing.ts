/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { uniqueIndex, pgTable, uuid, text, timestamp, jsonb, decimal, integer, boolean, index, date, numeric } from 'drizzle-orm/pg-core';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import * as utils from './utils';
import {
  companies as _companies,
  contacts as _contacts,
  products as _products,
  quotes as _quotes,
  deals as _deals,
} from './crm';
import { users } from './core';

// Aliases to match existing references in table definitions
const companies = _companies;
const contacts = _contacts;
const products = _products;
const quotes = _quotes;
const deals = _deals;

// ── SERVICES MODULE ─────────────────────────────────────
export const services = pgTable('services', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  
  contactId: uuid('contact_id').references(() => contacts.id, { onDelete: 'set null' }),
  companyId: uuid('company_id').references(() => companies.id, { onDelete: 'set null' }),
  
  name: text('name').notNull(),
  description: text('description'),
  category: text('category'),
  
  pricingType: text('pricing_type').notNull().default('fixed'),
  unitPrice: decimal('unit_price', { precision: 15, scale: 2 }),
  hourlyRate: decimal('hourly_rate', { precision: 15, scale: 2 }),
  monthlyPrice: decimal('monthly_price', { precision: 15, scale: 2 }),
  yearlyPrice: decimal('yearly_price', { precision: 15, scale: 2 }),
  
  taxRate: decimal('tax_rate', { precision: 5, scale: 2 }).default('0'),
  taxable: boolean('taxable').default(true),
  currency: text('currency').default('USD'),
  
  isActive: boolean('is_active').default(true),
  isFeatured: boolean('is_featured').default(false),
  
  durationMinutes: integer('duration_minutes'),
  durationHours: integer('duration_hours'),
  imageUrl: text('image_url'),
  
  timesUsed: integer('times_used').default(0),
  totalRevenue: decimal('total_revenue', { precision: 15, scale: 2 }).default('0'),
  
  tags: text('tags').array().default(sql`'{}'`),
  customFields: jsonb('custom_fields').default({}),
  metadata: utils.metadata(),
  
  ...utils.audit(),
}, (table) => ({
    deletedByFk2261Idx: index("services_deleted_by_fk_idx").on(table.deletedBy),
    updatedByFk2261Idx: index("services_updated_by_fk_idx").on(table.updatedBy),
  tenantIdx: utils.tenantIdx(table),
  nameIdx: index('idx_services_name').on(table.name),
  categoryIdx: index('idx_services_category').on(table.category),
  contactIdx: index('idx_services_contact').on(table.contactId),
  companyIdx: index('idx_services_company').on(table.companyId),
  activeIdx: utils.activeIdx(table),

  drz2255_idx_services_created_by: index('idx_services_created_by').on(table.createdBy),}));

export const serviceCategories = pgTable('service_categories', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  name: text('name').notNull(),
  description: text('description'),
  color: text('color').default('#6366f1'),
  icon: text('icon'),
  sortOrder: integer('sort_order').default(0),
  ...utils.audit(),
}, (table) => ({
    deletedByFk2261Idx: index("service_categories_deleted_by_fk_idx").on(table.deletedBy),
    updatedByFk2261Idx: index("service_categories_updated_by_fk_idx").on(table.updatedBy),
  tenantIdx: utils.tenantIdx(table),
  nameIdx: index('idx_service_categories_name').on(table.name),

  drz2255_idx_service_categories_created_by: index('idx_service_categories_created_by').on(table.createdBy),}));

// ── INVOICES MODULE ─────────────────────────────────────
export const invoices = pgTable('invoices', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  
  contactId: uuid('contact_id').references(() => contacts.id, { onDelete: 'set null' }),
  companyId: uuid('company_id').references(() => companies.id, { onDelete: 'set null' }),
  
  invoiceNumber: text('invoice_number').notNull(),
  title: text('title'),
  status: text('status').notNull().default('draft'),
  
  issueDate: date('issue_date').notNull(),
  dueDate: date('due_date'),
  sentAt: timestamp('sent_at', { withTimezone: true }),
  paidAt: timestamp('paid_at', { withTimezone: true }),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  
  subtotal: decimal('subtotal', { precision: 15, scale: 2 }).notNull().default('0'),
  discountType: text('discount_type').default('percentage'),
  discountValue: decimal('discount_value', { precision: 15, scale: 2 }).default('0'),
  discountAmount: decimal('discount_amount', { precision: 15, scale: 2 }).default('0'),
  taxAmount: decimal('tax_amount', { precision: 15, scale: 2 }).default('0'),
  taxRate: decimal('tax_rate', { precision: 5, scale: 2 }).default('0'),
  totalAmount: decimal('total_amount', { precision: 15, scale: 2 }).notNull().default('0'),
  amountPaid: decimal('amount_paid', { precision: 15, scale: 2 }).default('0'),
  balanceDue: decimal('balance_due', { precision: 15, scale: 2 }).default('0'),
  
  currency: text('currency').default('USD'),
  
  notes: text('notes'),
  terms: text('terms'),
  footer: text('footer'),
  
  // Provenance of this invoice. SET NULL rather than CASCADE: deleting a quote
  // must not delete the money record that came out of it.
  quoteId: uuid('quote_id').references(() => quotes.id, { onDelete: 'set null' }),
  orderId: uuid('order_id').references(() => orders.id, { onDelete: 'set null' }),
  // Revenue attribution: without this, "how much did this deal actually bill"
  // could only be answered by hopping invoice -> quote -> deal, which breaks as
  // soon as the quote is deleted or the invoice was raised directly.
  dealId: uuid('deal_id').references(() => deals.id, { onDelete: 'set null' }),
  
  paymentMethod: text('payment_method'),
  paymentReference: text('payment_reference'),
  
  isRecurring: boolean('is_recurring').default(false),
  recurringFrequency: text('recurring_frequency'),
  nextBillingDate: date('next_billing_date'),
  // Self-reference for recurring invoice series.
  parentInvoiceId: uuid('parent_invoice_id').references((): AnyPgColumn => invoices.id, { onDelete: 'set null' }),
  
  sentReminder: boolean('sent_reminder').default(false),
  metadata: utils.metadata(),
  
  ...utils.audit(),
}, (table) => ({
    deletedByFk2261Idx: index("invoices_deleted_by_fk_idx").on(table.deletedBy),
    updatedByFk2261Idx: index("invoices_updated_by_fk_idx").on(table.updatedBy),
  tenantIdx: utils.tenantIdx(table),
  invoiceNumberIdx: uniqueIndex('idx_invoices_number_live').on(table.tenantId, table.invoiceNumber).where(sql`${table.deletedAt} IS NULL`),
  contactIdx: index('idx_invoices_contact').on(table.contactId),
  companyIdx: index('idx_invoices_company').on(table.companyId),
  statusIdx: index('idx_invoices_status').on(table.tenantId, table.status),
  dueDateIdx: index('idx_invoices_due_date').on(table.dueDate),
  // #2228 / #2257: DB-level guard for the quote→invoice race. The convert
  // route's SELECT-then-INSERT pre-check runs OUTSIDE the transaction, so two
  // concurrent POSTs both passed and each inserted an invoice for the same
  // quote; the existing 23505-retry loop could never fire because nothing was
  // unique. Partial: only live rows count (soft-deleted invoices must not
  // block a legitimate reconversion), and NULL quote_id (invoices not born
  // from a quote) never collides — Postgres UNIQUE treats NULLs as distinct.
  quoteUidIdx: uniqueIndex('uq_invoices_quote_id').on(table.quoteId).where(sql`${table.deletedAt} IS NULL`),
  activeIdx: utils.activeIdx(table),

  drz2255_idx_invoices_quote: index('idx_invoices_quote').on(table.quoteId),
  drz2255_idx_invoices_order: index('idx_invoices_order').on(table.orderId),
  drz2255_idx_invoices_deal: index('idx_invoices_deal').on(table.tenantId, table.dealId),
  drz2255_idx_invoices_created_by: index('idx_invoices_created_by').on(table.createdBy),
  drz2255_idx_invoices_deal_id: index('idx_invoices_deal_id').on(table.dealId),
  drz2255_idx_invoices_parent_invoice_id: index('idx_invoices_parent_invoice_id').on(table.parentInvoiceId),}));

export const invoiceLineItems = pgTable('invoice_line_items', {
  id: utils.pk(),
  // tenant_id is required for row-level security: without it this table cannot
  // carry a tenant_isolation policy, and it was silently excluded from RLS.
  tenantId: utils.tenantId(),
  invoiceId: uuid('invoice_id').notNull().references(() => invoices.id, { onDelete: 'cascade' }),
  productId: uuid('product_id').references(() => products.id, { onDelete: 'set null' }),
  serviceId: uuid('service_id').references(() => services.id, { onDelete: 'set null' }),
  description: text('description').notNull(),
  itemType: text('item_type').notNull(),
  quantity: decimal('quantity', { precision: 15, scale: 4 }).notNull().default('1'),
  unitPrice: decimal('unit_price', { precision: 15, scale: 2 }).notNull(),
  discountType: text('discount_type').default('percentage'),
  discountValue: decimal('discount_value', { precision: 15, scale: 2 }).default('0'),
  discountAmount: decimal('discount_amount', { precision: 15, scale: 2 }).default('0'),
  taxRate: decimal('tax_rate', { precision: 5, scale: 2 }).default('0'),
  taxAmount: decimal('tax_amount', { precision: 15, scale: 2 }).default('0'),
  total: decimal('total', { precision: 15, scale: 2 }).notNull(),
  sortOrder: integer('sort_order').default(0),
  ...utils.lifecycle(),
}, (table) => ({
  invoiceIdx: index('idx_invoice_line_items_invoice').on(table.invoiceId),

  drz2255_idx_invoice_line_items_tenant: index('idx_invoice_line_items_tenant').on(table.tenantId),
  drz2255_idx_invoice_line_items_product_id: index('idx_invoice_line_items_product_id').on(table.productId),
  drz2255_idx_invoice_line_items_service_id: index('idx_invoice_line_items_service_id').on(table.serviceId),}));

export const invoicePayments = pgTable('invoice_payments', {
  id: utils.pk(),
  // Payments are money records; they need tenant scoping for RLS and a real FK
  // so a payment can never be attached to a non-existent invoice.
  tenantId: utils.tenantId(),
  invoiceId: uuid('invoice_id').notNull().references(() => invoices.id, { onDelete: 'cascade' }),
  amount: decimal('amount', { precision: 15, scale: 2 }).notNull(),
  paymentDate: date('payment_date').notNull(),
  paymentMethod: text('payment_method'),
  reference: text('reference'),
  notes: text('notes'),
  // #1053: FK with SET NULL — a payment record must survive deletion of the
  // user who recorded it (audit trail).
  recordedBy: uuid('recorded_by').references(() => users.id, { onDelete: 'set null' }),
  ...utils.audit(),
}, (table) => ({
    deletedByFk2261Idx: index("invoice_payments_deleted_by_fk_idx").on(table.deletedBy),
    recordedByFk2261Idx: index("invoice_payments_recorded_by_fk_idx").on(table.recordedBy),
    updatedByFk2261Idx: index("invoice_payments_updated_by_fk_idx").on(table.updatedBy),
  invoiceIdx: index('idx_invoice_payments_invoice').on(table.invoiceId),
  dateIdx: index('idx_invoice_payments_date').on(table.paymentDate),
  // #1916: DB-level idempotency backstop. Application-level SELECT-then-INSERT
  // races under concurrent callbacks/retries (double-credit risk), so the
  // INSERT itself must be the arbiter. Partial: NULL references (manual
  // payments without one) never collide, and soft-deleted (voided) rows don't
  // block re-recording the same reference.
  tenantRefUidIdx: uniqueIndex('uq_invoice_payments_tenant_reference')
    .on(table.tenantId, table.reference)
    .where(sql`${table.deletedAt} IS NULL AND ${table.reference} IS NOT NULL`),

  drz2255_idx_invoice_payments_tenant: index('idx_invoice_payments_tenant').on(table.tenantId),
  drz2255_idx_invoice_payments_created_by: index('idx_invoice_payments_created_by').on(table.createdBy),}));

// ── ORDERS MODULE ─────────────────────────────────────
export const orders = pgTable('orders', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  
  contactId: uuid('contact_id').references(() => contacts.id, { onDelete: 'set null' }),
  companyId: uuid('company_id').references(() => companies.id, { onDelete: 'set null' }),
  
  orderNumber: text('order_number').notNull(),
  title: text('title'),
  status: text('status').notNull().default('draft'),
  
  orderDate: date('order_date').notNull(),
  expectedDeliveryDate: date('expected_delivery_date'),
  shippedAt: timestamp('shipped_at', { withTimezone: true }),
  deliveredAt: timestamp('delivered_at', { withTimezone: true }),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  
  subtotal: decimal('subtotal', { precision: 15, scale: 2 }).notNull().default('0'),
  discountAmount: decimal('discount_amount', { precision: 15, scale: 2 }).default('0'),
  taxAmount: decimal('tax_amount', { precision: 15, scale: 2 }).default('0'),
  shippingAmount: decimal('shipping_amount', { precision: 15, scale: 2 }).default('0'),
  totalAmount: decimal('total_amount', { precision: 15, scale: 2 }).notNull().default('0'),
  
  shippingAddress: text('shipping_address'),
  shippingCity: text('shipping_city'),
  shippingState: text('shipping_state'),
  shippingCountry: text('shipping_country'),
  shippingPostalCode: text('shipping_postal_code'),
  trackingNumber: text('tracking_number'),
  shippingCarrier: text('shipping_carrier'),
  
  billingAddress: text('billing_address'),
  billingCity: text('billing_city'),
  billingState: text('billing_state'),
  billingCountry: text('billing_country'),
  billingPostalCode: text('billing_postal_code'),
  
  notes: text('notes'),
  customerNotes: text('customer_notes'),
  
  quoteId: uuid('quote_id').references(() => quotes.id, { onDelete: 'set null' }),
  invoiceId: uuid('invoice_id').references((): AnyPgColumn => invoices.id, { onDelete: 'set null' }),
  
  metadata: utils.metadata(),
  ...utils.audit(),
}, (table) => ({
    deletedByFk2261Idx: index("orders_deleted_by_fk_idx").on(table.deletedBy),
    updatedByFk2261Idx: index("orders_updated_by_fk_idx").on(table.updatedBy),
  tenantIdx: utils.tenantIdx(table),
  orderNumberIdx: uniqueIndex('idx_orders_number_live').on(table.tenantId, table.orderNumber).where(sql`${table.deletedAt} IS NULL`),
  contactIdx: index('idx_orders_contact').on(table.contactId),
  companyIdx: index('idx_orders_company').on(table.companyId),
  statusIdx: index('idx_orders_status').on(table.tenantId, table.status),
  activeIdx: utils.activeIdx(table),

  drz2255_idx_orders_quote: index('idx_orders_quote').on(table.quoteId),
  drz2255_idx_orders_created_by: index('idx_orders_created_by').on(table.createdBy),
  drz2255_idx_orders_invoice_id: index('idx_orders_invoice_id').on(table.invoiceId),}));

export const orderLineItems = pgTable('order_line_items', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  orderId: uuid('order_id').notNull().references(() => orders.id, { onDelete: 'cascade' }),
  productId: uuid('product_id').references(() => products.id, { onDelete: 'set null' }),
  serviceId: uuid('service_id').references(() => services.id, { onDelete: 'set null' }),
  description: text('description').notNull(),
  itemType: text('item_type').notNull(),
  quantity: decimal('quantity', { precision: 15, scale: 4 }).notNull().default('1'),
  unitPrice: decimal('unit_price', { precision: 15, scale: 2 }).notNull(),
  total: decimal('total', { precision: 15, scale: 2 }).notNull(),
  sortOrder: integer('sort_order').default(0),
  ...utils.lifecycle(),
}, (table) => ({
  orderIdx: index('idx_order_line_items_order').on(table.orderId),

  drz2255_idx_order_line_items_tenant: index('idx_order_line_items_tenant').on(table.tenantId),
  drz2255_idx_order_line_items_product_id: index('idx_order_line_items_product_id').on(table.productId),
  drz2255_idx_order_line_items_service_id: index('idx_order_line_items_service_id').on(table.serviceId),}));

// ── CONTRACTS MODULE ────────────────────────────────────
export const contracts = pgTable('contracts', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  
  contactId: uuid('contact_id').references(() => contacts.id, { onDelete: 'set null' }),
  companyId: uuid('company_id').references(() => companies.id, { onDelete: 'set null' }),
  // 0162: the deal and quote this contract formalises (runtime audit G4).
  dealId: uuid('deal_id').references(() => deals.id, { onDelete: 'set null' }),
  quoteId: uuid('quote_id').references(() => quotes.id, { onDelete: 'set null' }),
  
  title: text('title').notNull(),
  contractNumber: text('contract_number'),
  contractType: text('contract_type').notNull(),
  status: text('status').notNull().default('draft'),
  
  startDate: date('start_date').notNull(),
  endDate: date('end_date'),
  signedAt: timestamp('signed_at', { withTimezone: true }),
  renewedAt: timestamp('renewed_at', { withTimezone: true }),
  
  totalValue: decimal('total_value', { precision: 15, scale: 2 }),
  billingFrequency: text('billing_frequency'),
  
  terms: text('terms'),
  notes: text('notes'),
  documentUrl: text('document_url'),
  
  parentContractId: uuid('parent_contract_id'),
  
  metadata: utils.metadata(),
  ...utils.audit(),
}, (table) => ({
    deletedByFk2261Idx: index("contracts_deleted_by_fk_idx").on(table.deletedBy),
    updatedByFk2261Idx: index("contracts_updated_by_fk_idx").on(table.updatedBy),
  tenantIdx: utils.tenantIdx(table),
  contactIdx: index('idx_contracts_contact').on(table.contactId),
  companyIdx: index('idx_contracts_company').on(table.companyId),
  dealIdx: index('idx_contracts_deal').on(table.dealId),
  quoteIdx: index('idx_contracts_quote').on(table.quoteId),
  statusIdx: index('idx_contracts_status').on(table.tenantId, table.status),
  activeIdx: utils.activeIdx(table),
  // #1054: index the self-referential parentContractId used for renewal chains.
  parentIdx: index('idx_contracts_parent').on(table.parentContractId),

  drz2255_idx_contracts_created_by: index('idx_contracts_created_by').on(table.createdBy),}));

// ── PLANS (Billing plans) ────────────────────────────
export const plans = pgTable('plans', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  description: text('description'),
  priceMonthly: numeric('price_monthly', { precision: 10, scale: 2 }).default('0'),
  priceYearly: numeric('price_yearly', { precision: 10, scale: 2 }).default('0'),
  priceCents: integer('price_cents').default(0),
  price: numeric('price', { precision: 10, scale: 2 }).default('0'),
  maxUsers: integer('max_users').default(5),
  maxContacts: integer('max_contacts').default(1000),
  maxDeals: integer('max_deals').default(500),
  maxStorageGb: numeric('max_storage_gb', { precision: 6, scale: 2 }).default('1'),
  maxAutomations: integer('max_automations').default(5),
  maxForms: integer('max_forms').default(3),
  maxApiCallsDay: integer('max_api_calls_day').default(1000),
  rateLimitConfig: jsonb('rate_limit_config').default({
    api: 60,
    auth: 5,
    contacts: 30,
    deals: 30,
    export: 10,
    import: 5,
    ai: 30,
    webhook: 1000,
    passwordReset: 3,
    emailVerification: 10,
    bulk: 5,
  }),
  features: jsonb('features').default([]),
  isActive: boolean('is_active').default(true),
  sortOrder: integer('sort_order').default(0),
  ...utils.lifecycle(),
}, (table) => {
  return {
    nameIdx: index('idx_plans_name').on(table.name),
    activeIdx: index('idx_plans_active').on(table.isActive, table.sortOrder),
  
  drz2255_idx_plans_rate_limit: index('idx_plans_rate_limit').on(table.isActive).where(sql`(is_active = true)`),};
});

// ── BILLING SUBSCRIPTIONS (tenant billing) ─────────────
export const subscriptions = pgTable('subscriptions', {
  id: utils.pk(),
  tenantId: utils.tenantId(),

  planId: text('plan_id').references(() => plans.id),
  status: text('status').notNull().default('active'),

  stripeCustomerId: text('stripe_customer_id'),
  stripeSubscriptionId: text('stripe_subscription_id'),

  currentPeriodStart: timestamp('current_period_start', { withTimezone: true }),
  currentPeriodEnd: timestamp('current_period_end', { withTimezone: true }),
  cancelAtPeriodEnd: boolean('cancel_at_period_end').default(false),

  metadata: utils.metadata(),

  ...utils.lifecycle(),
}, (table) => {
  return {
    tenantIdx: utils.tenantIdx(table),
    metadataGinIdx: utils.metadataIdx(table),
  
  drz2255_idx_subscriptions_plan_id: index('idx_subscriptions_plan_id').on(table.planId),};
});

// ── BILLING EVENTS ─────────────────────────────────────
export const billingEvents = pgTable('billing_events', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  eventType: text('event_type').notNull(),
  amount: numeric('amount', { precision: 10, scale: 2 }),
  currency: text('currency').default('usd'),
  stripeEventId: text('stripe_event_id').unique(),
  stripeInvoiceId: text('stripe_invoice_id'),
  stripeSubscriptionId: text('stripe_subscription_id'),
  metadata: utils.metadata(),
  ...utils.lifecycle(),
}, (table) => {
  return {
    tenantIdx: utils.tenantIdx(table),
    typeIdx: index('idx_billing_events_type').on(table.eventType, table.createdAt),
    stripeEventIdx: index('idx_billing_events_stripe_event').on(table.stripeEventId).where(sql`stripe_event_id IS NOT NULL`),
    metadataGinIdx: utils.metadataIdx(table),
  
};
});

// ── WEBHOOK EVENTS (provider delivery ledger) ──
export const webhookEvents = pgTable('webhook_events', {
  id: utils.pk(),
  // stripe | razorpay | payu — part of the dedup key.
  provider: text('provider').notNull(),
  // Provider's delivery/event id (evt_*, Razorpay event/payment id, txnid).
  // Globally unique per provider, hence the cross-tenant unique key.
  eventId: text('event_id').notNull(),
  eventType: text('event_type'),
  tenantId: uuid('tenant_id'),
  // claimed → being processed; processed → side effects applied;
  // failed → processing threw (kept for audit; the claim row is deleted on
  // failure so provider retries re-process — see lib/webhooks/idempotency).
  status: text('status').notNull().default('claimed'),
  // #2237: 0087 declared this `DEFAULT now()` but NULLABLE, and the stale-claim
  // sweep in lib/webhooks/idempotency.ts keyed on `created_at < cutoff` — a
  // NULL row could never be reclaimed, wedging the UNIQUE(provider, event_id)
  // claim forever. Migration 0109 backfills and enforces NOT NULL; the sweeper
  // additionally treats NULL as stale so pre-0109 databases self-heal.
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  processedAt: timestamp('processed_at', { withTimezone: true }),
}, (table) => {
  return {
    providerEventUidIdx: uniqueIndex('uq_webhook_events_provider_event').on(table.provider, table.eventId),
    tenantIdx: index('idx_webhook_events_tenant').on(table.tenantId),
    statusIdx: index('idx_webhook_events_status').on(table.status, table.createdAt),
  };
});

// ── SERVICE SUBSCRIPTIONS (product/service subscriptions) ──
export const serviceSubscriptions = pgTable('service_subscriptions', {
  id: utils.pk(),
  tenantId: utils.tenantId(),

  contactId: uuid('contact_id').references(() => contacts.id, { onDelete: 'set null' }),
  companyId: uuid('company_id').references(() => companies.id, { onDelete: 'set null' }),
  // 0162: the deal that sold this subscription (runtime audit G6).
  dealId: uuid('deal_id').references(() => deals.id, { onDelete: 'set null' }),

  name: text('name').notNull(),
  planName: text('plan_name'),
  status: text('status').notNull().default('active'),

  startDate: date('start_date').notNull(),
  currentPeriodStart: date('current_period_start'),
  currentPeriodEnd: date('current_period_end'),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  trialEndDate: date('trial_end_date'),

  amount: decimal('amount', { precision: 15, scale: 2 }).notNull(),
  currency: text('currency').default('USD'),
  billingFrequency: text('billing_frequency').notNull(),

  autoRenew: boolean('auto_renew').default(true),
  paymentMethod: text('payment_method'),
  last4: text('last4'),

  metadata: utils.metadata(),
  ...utils.audit(),
}, (table) => ({
    deletedByFk2261Idx: index("service_subscriptions_deleted_by_fk_idx").on(table.deletedBy),
    updatedByFk2261Idx: index("service_subscriptions_updated_by_fk_idx").on(table.updatedBy),
  tenantIdx: utils.tenantIdx(table),
  contactIdx: index('idx_service_subscriptions_contact').on(table.contactId),
  companyIdx: index('idx_service_subscriptions_company').on(table.companyId),
  dealIdx: index('idx_service_subscriptions_deal').on(table.dealId),
  statusIdx: index('idx_service_subscriptions_status').on(table.tenantId, table.status),
  activeIdx: utils.activeIdx(table),

  drz2255_idx_service_subscriptions_created_by: index('idx_service_subscriptions_created_by').on(table.createdBy),}));

// ── DUNNING SETTINGS ──────────────────────────────────
export const dunningSettings = pgTable('dunning_settings', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  
  maxRetries: integer('max_retries').notNull().default(3),
  retryIntervalDays: integer('retry_interval_days').notNull().default(1),
  gracePeriodDays: integer('grace_period_days').notNull().default(7),
  suspensionAction: text('suspension_action').notNull().default('downgrade'),
  
  retrySchedule: jsonb('retry_schedule').default([1, 3, 7, 14]),
  
  emailNotifications: boolean('email_notifications').default(true),
  webhookNotifications: boolean('webhook_notifications').default(false),
  
  isActive: boolean('is_active').default(true),
  
  metadata: utils.metadata(),
  ...utils.audit(),
}, (table) => ({
    deletedByFk2261Idx: index("dunning_settings_deleted_by_fk_idx").on(table.deletedBy),
    updatedByFk2261Idx: index("dunning_settings_updated_by_fk_idx").on(table.updatedBy),
  tenantIdx: utils.tenantIdx(table),
  activeIdx: index('idx_dunning_settings_active').on(table.tenantId, table.isActive),

  drz2255_idx_dunning_settings_created_by: index('idx_dunning_settings_created_by').on(table.createdBy),}));

// ── DUNNING ATTEMPTS ──────────────────────────────────
export const dunningAttempts = pgTable('dunning_attempts', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  
  // #1053: CASCADE — dunning attempts are meaningless without their subscription.
  subscriptionId: uuid('subscription_id').references(() => subscriptions.id, { onDelete: 'cascade' }),
  attemptNumber: integer('attempt_number').notNull(),
  status: text('status').notNull().default('pending'),
  
  scheduledAt: timestamp('scheduled_at', { withTimezone: true }).notNull(),
  executedAt: timestamp('executed_at', { withTimezone: true }),
  
  paymentAmount: numeric('payment_amount', { precision: 10, scale: 2 }),
  paymentCurrency: text('payment_currency').default('usd'),
  
  stripeInvoiceId: text('stripe_invoice_id'),
  stripePaymentIntentId: text('stripe_payment_intent_id'),
  
  errorMessage: text('error_message'),
  retryCount: integer('retry_count').default(0),
  
  metadata: utils.metadata(),
  ...utils.lifecycle(),
}, (table) => ({
  tenantIdx: utils.tenantIdx(table),
  subscriptionIdx: index('idx_dunning_attempts_subscription').on(table.subscriptionId),
  statusIdx: index('idx_dunning_attempts_status').on(table.tenantId, table.status),
  scheduledIdx: index('idx_dunning_attempts_scheduled').on(table.scheduledAt),
}));