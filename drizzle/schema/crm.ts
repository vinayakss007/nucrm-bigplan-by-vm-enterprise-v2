/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { uniqueIndex, pgTable, uuid, text, timestamp, jsonb, decimal, integer, boolean, index, primaryKey, bigint, date, numeric } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { users } from './core';
import * as utils from './utils';

// ── 1. CRM MODULE ─────────────────────────────────────
export const companies = pgTable('companies', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  
  name: text('name').notNull(),
  domain: text('domain'),
  industry: text('industry'),
  companySize: text('company_size'),
  annualRevenue: decimal('annual_revenue', { precision: 15, scale: 2 }),
  foundedYear: integer('founded_year'),
  headquarters: text('headquarters'),
  description: text('description'),
  
  website: text('website'),
  logoUrl: text('logo_url'),
  phone: text('phone'),
  address: text('address'),
  addressLine1: text('address_line1'),
  city: text('city'),
  state: text('state'),
  country: text('country'),
  postalCode: text('postal_code'),
  timezone: text('timezone'),
  
  linkedinUrl: text('linkedin_url'),
  twitterUrl: text('twitter_url'),
  facebookUrl: text('facebook_url'),
  
  isCustomer: boolean('is_customer').default(false),
  lastActivityAt: timestamp('last_activity_at', { withTimezone: true }),

  // #1084: first-class columns so companies are filterable/assignable like the
  // other CRM entities (previously bulk status/assign were hacked into the
  // metadata JSON, which is not queryable).
  status: text('status').notNull().default('active'),
  assignedTo: uuid('assigned_to').references(() => users.id, { onDelete: 'set null' }),
  lifecycleStage: text('lifecycle_stage').default('lead'),

  notes: text('notes'),
  tags: text('tags').array().default(sql`'{}'`),
  customFields: jsonb('custom_fields').default({}),
  metadata: utils.metadata(),
  
  ...utils.audit(),
}, (table) => {
  return {
    deletedByFk2261Idx: index("companies_deleted_by_fk_idx").on(table.deletedBy),
    updatedByFk2261Idx: index("companies_updated_by_fk_idx").on(table.updatedBy),
    tenantIdx: utils.tenantIdx(table),
    nameIdx: index('idx_companies_name').on(table.name),
    domainIdx: index('idx_companies_domain').on(table.domain),
    // #1084: index the new filter/assign columns.
    tenantStatusIdx: index('idx_companies_tenant_status').on(table.tenantId, table.status),
    // #5476: target of the composite (tenant_id, <link>) FKs in 0169. Absolute on
    // purpose: id is the primary key, and links to soft-deleted rows must stay valid.
    tenantIdIdKey: uniqueIndex('companies_tenant_id_id_key').on(table.tenantId, table.id),
    assignedIdx: index('idx_companies_assigned').on(table.assignedTo),
    metadataGinIdx: utils.metadataIdx(table),
    activeIdx: utils.activeIdx(table),
    // #2255: idx_companies_search (tsvector GIN) was never created live; the DB
    // uses idx_companies_name_trgm (gin_trgm_ops) for search instead.
  
  drz2255_idx_companies_tenant_created: index('idx_companies_tenant_created').on(table.tenantId, table.createdAt.desc()).where(sql`(deleted_at IS NULL)`),
  drz2255_idx_companies_industry: index('idx_companies_industry').on(table.tenantId, table.industry).where(sql`(deleted_at IS NULL)`),
  drz2255_idx_companies_created_by: index('idx_companies_created_by').on(table.createdBy),
  drz2255_idx_companies_name_trgm: index('idx_companies_name_trgm').using('gin', sql`name gin_trgm_ops`),
  // 0155 (#4774)
  drz2255_idx_companies_industry_trgm: index('idx_companies_industry_trgm').using('gin', sql`industry gin_trgm_ops`),
  drz2255_idx_companies_website_trgm: index('idx_companies_website_trgm').using('gin', sql`website gin_trgm_ops`),
  drz2255_idx_companies_phone_trgm: index('idx_companies_phone_trgm').using('gin', sql`phone gin_trgm_ops`),};
});

export const contacts = pgTable('contacts', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  companyId: uuid('company_id').references(() => companies.id, { onDelete: 'set null' }),
  assignedTo: uuid('assigned_to').references(() => users.id, { onDelete: 'set null' }),
  originalOwnerId: uuid('original_owner_id').references(() => users.id, { onDelete: 'set null' }),
  
  firstName: text('first_name').notNull(),
  lastName: text('last_name').default(''),
  email: text('email'),
  secondaryEmail: text('secondary_email'),
  phone: text('phone'),
  mobilePhone: text('mobile_phone'),
  workPhone: text('work_phone'),
  
  jobTitle: text('job_title'),
  department: text('department'),
  
  address: text('address'),
  addressLine1: text('address_line1'),
  addressLine2: text('address_line2'),
  city: text('city'),
  state: text('state'),
  country: text('country'),
  postalCode: text('postal_code'),
  timezone: text('timezone'),
  
  birthday: date('birthday'),
  gender: text('gender'),
  
  avatarUrl: text('avatar_url'),
  linkedinUrl: text('linkedin_url'),
  twitterUrl: text('twitter_url'),
  facebookUrl: text('facebook_url'),
  instagramUrl: text('instagram_url'),
  website: text('website'),
  
  leadSource: text('lead_source'),
  leadStatus: text('lead_status').default('new'),
  lifecycleStage: text('lifecycle_stage').default('subscriber'),
  score: integer('score').default(0),
  
  lastActivityAt: timestamp('last_activity_at', { withTimezone: true }),
  lastContactedAt: timestamp('last_contacted_at', { withTimezone: true }),
  timesContacted: integer('times_contacted').default(0),
  lastAssignedAt: timestamp('last_assigned_at', { withTimezone: true }),
  
  doNotContact: boolean('do_not_contact').default(false),
  unsubscribed: boolean('unsubscribed').default(false),
  isArchived: boolean('is_archived').default(false),
  isCustomer: boolean('is_customer').default(false),
  
  leadAccess: text('lead_access').default('team'),
  // Owning team (WF-04) — the concrete backing for lead_access='team'. FK to
  // teams enforced at the DB layer (migration).
  teamId: uuid('team_id'),
  ownerNotes: text('owner_notes'),
  notes: text('notes'),
  tags: text('tags').array().default(sql`'{}'`),
  customFields: jsonb('custom_fields').default({}),
  metadata: utils.metadata(),
  
  ...utils.audit(),
}, (table) => {
  return {
    deletedByFk2261Idx: index("contacts_deleted_by_fk_idx").on(table.deletedBy),
    updatedByFk2261Idx: index("contacts_updated_by_fk_idx").on(table.updatedBy),
    tenantIdx: utils.tenantIdx(table),
    companyIdx: index('idx_contacts_company').on(table.companyId),
    // #5476: target of the composite (tenant_id, <link>) FKs in 0169. Absolute on
    // purpose: id is the primary key, and links to soft-deleted rows must stay valid.
    tenantIdIdKey: uniqueIndex('contacts_tenant_id_id_key').on(table.tenantId, table.id),
    emailIdx: index('idx_contacts_email').on(table.tenantId, table.email),
    tenantStatusIdx: index('idx_contacts_tenant_status').on(table.tenantId, table.leadStatus),
    assignedIdx: index('idx_contacts_assigned').on(table.assignedTo),
    tenantCreatedIdx: index('idx_contacts_tenant_created').on(table.tenantId, table.createdAt),
    // #2255: idx_contacts_tenant_archived_created was never created live;
    // idx_contacts_tenant_created covers the hot archive list path.
    createdByIdx: index('idx_contacts_created_by').on(table.createdBy),
    activeIdx: utils.activeIdx(table),
    metadataGinIdx: utils.metadataIdx(table),
    // #2255: idx_contacts_search (tsvector GIN) was never created live; the DB
    // uses *_trgm gin indexes for search instead.
  
  drz2255_idx_contacts_email_lower: index('idx_contacts_email_lower').on(sql`lower(email)`).where(sql`((deleted_at IS NULL) AND (email IS NOT NULL))`),
  drz2255_idx_contacts_status: index('idx_contacts_status').on(table.tenantId, table.leadStatus).where(sql`(deleted_at IS NULL)`),
  drz2255_idx_contacts_lifecycle: index('idx_contacts_lifecycle').on(table.tenantId, table.lifecycleStage).where(sql`(deleted_at IS NULL)`),
  drz2255_idx_contacts_team: index('idx_contacts_team').on(table.tenantId, table.teamId).where(sql`(team_id IS NOT NULL)`),
  drz2255_idx_contacts_original_owner_id: index('idx_contacts_original_owner_id').on(table.originalOwnerId),
  drz2255_idx_contacts_first_name_trgm: index('idx_contacts_first_name_trgm').using('gin', sql`first_name gin_trgm_ops`),
  drz2255_idx_contacts_last_name_trgm: index('idx_contacts_last_name_trgm').using('gin', sql`last_name gin_trgm_ops`),
  drz2255_idx_contacts_email_trgm: index('idx_contacts_email_trgm').using('gin', sql`email gin_trgm_ops`),
  drz2255_idx_contacts_phone_trgm: index('idx_contacts_phone_trgm').using('gin', sql`phone gin_trgm_ops`),
  // 0155 (#4774)
  drz2255_idx_contacts_full_name_trgm: index('idx_contacts_full_name_trgm').using('gin', sql`(first_name || ' ' || last_name) gin_trgm_ops`),};
});

// ── 2. LEADS MODULE (Raw/Unqualified) ─────────────────
export const leads = pgTable('leads', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  
  firstName: text('first_name').notNull(),
  lastName: text('last_name').notNull().default(''),
  fullName: text('full_name'),
  email: text('email'),
  phone: text('phone'),
  companyName: text('company_name'),
  source: text('lead_source'),
  leadStatus: text('lead_status').notNull().default('new'),
  score: integer('score').notNull().default(0),
  value: decimal('value', { precision: 12, scale: 2 }),
  budget: decimal('budget', { precision: 12, scale: 2 }),
  assignedTo: uuid('assigned_to').references(() => users.id, { onDelete: 'set null' }),
  ownerId: uuid('owner_id').references(() => users.id, { onDelete: 'set null' }),
  companyId: uuid('company_id').references(() => companies.id, { onDelete: 'set null' }),
  
  title: text('title'),
  website: text('website'),
  mobile: text('mobile'),
  address: text('address'),
  addressLine1: text('address_line1'),
  city: text('city'),
  state: text('state'),
  country: text('country'),
  postalCode: text('postal_code'),
  
  companySize: text('company_size'),
  companyIndustry: text('company_industry'),
  lifecycleStage: text('lifecycle_stage').default('lead'),
  budgetCurrency: text('budget_currency').default('USD'),
  authorityLevel: text('authority_level').default('unknown'),
  needDescription: text('need_description'),
  timeline: text('timeline'),
  timelineTargetDate: date('timeline_target_date'),
  
  linkedinUrl: text('linkedin_url'),
  twitterHandle: text('twitter_handle'),
  
  utmSource: text('utm_source'),
  utmMedium: text('utm_medium'),
  utmCampaign: text('utm_campaign'),
  
  lastActivityAt: timestamp('last_activity_at', { withTimezone: true }),
  notes: text('notes'),
  internalNotes: text('internal_notes'),
  formId: text('form_id'),
  formSubmissionsCount: integer('form_submissions_count').default(0),
  customFields: jsonb('custom_fields').default({}),
  
  tags: text('tags').array().notNull().default(sql`'{}'`),
  
  isArchived: boolean('is_archived').notNull().default(false),
  isConverted: boolean('is_converted').notNull().default(false),
  convertedAt: timestamp('converted_at', { withTimezone: true }),
  convertedContactId: uuid('converted_contact_id').references(() => contacts.id, { onDelete: 'set null' }),

  // ── Workflow: lead is always linked to a contact (one contact, many leads) ──
  // contactId is set at intake; convertedContactId is kept for backward compat
  contactId: uuid('contact_id').references(() => contacts.id, { onDelete: 'set null' }),

  // Human-readable lead identifier per tenant, e.g. "LD-2025-001"
  leadOid: text('lead_oid'),

  // Which product entry the lead came in through (lib/products/registry.ts key)
  productId: text('product_id'),

  // What the lead is a request FOR: an item from the tenant's real catalogue.
  // Distinct from productId above (which is the arrival channel). Either, both,
  // or neither may be set. SET NULL on delete — losing a catalogue item must
  // never delete the lead that referenced it.
  requestedProductId: uuid('requested_product_id').references(() => products.id, { onDelete: 'set null' }),
  // FK to services(id) added at the DB layer in migration
  // 0074_leads_service_team_fk (#1051), ON DELETE SET NULL — kept out of the
  // schema file to avoid a services/leads import cycle.
  requestedServiceId: uuid('requested_service_id'),

  // Owning team (WF-04). FK to teams(id) added at the DB layer in migration
  // 0074_leads_service_team_fk (#1051), ON DELETE SET NULL — kept out of the
  // schema file to avoid a teams/leads import cycle.
  teamId: uuid('team_id'),
  
  metadata: utils.metadata(),
  
  ...utils.audit(),
}, (table) => {
  return {
    deletedByFk2261Idx: index("leads_deleted_by_fk_idx").on(table.deletedBy),
    updatedByFk2261Idx: index("leads_updated_by_fk_idx").on(table.updatedBy),
    tenantIdx: utils.tenantIdx(table),
    emailIdx: index('idx_leads_email').on(table.email),
    tenantStatusIdx: index('idx_leads_tenant_status').on(table.tenantId, table.leadStatus),
    assignedIdx: index('idx_leads_assigned').on(table.assignedTo),
    tenantCreatedIdx: index('idx_leads_tenant_created').on(table.tenantId, table.createdAt),
    contactIdx: index('idx_leads_contact').on(table.contactId),
    // #2343: was a plain index — lead_oid duplicates were silently accepted.
    // Unique over the FULL table (soft-deleted rows keep their labels and are
    // reserved); lead_oid is NULL for pre-OID legacy leads, which Postgres
    // treats as distinct. Allocation: lib/leads/oid.ts + migration 0114.
    leadOidIdx: uniqueIndex('idx_leads_tenant_oid').on(table.tenantId, table.leadOid),
    productIdx: index('idx_leads_tenant_product').on(table.tenantId, table.productId),
    metadataGinIdx: utils.metadataIdx(table),
    activeIdx: utils.activeIdx(table),
  
  drz2255_idx_leads_email_lower: index('idx_leads_email_lower').on(sql`lower(email)`).where(sql`((deleted_at IS NULL) AND (email IS NOT NULL))`),
  drz2255_idx_leads_source: index('idx_leads_source').on(table.tenantId, table.source).where(sql`(deleted_at IS NULL)`),
  drz2255_idx_leads_requested_product: index('idx_leads_requested_product').on(table.tenantId, table.requestedProductId).where(sql`(requested_product_id IS NOT NULL)`),
  drz2255_idx_leads_requested_service: index('idx_leads_requested_service').on(table.tenantId, table.requestedServiceId).where(sql`(requested_service_id IS NOT NULL)`),
  drz2255_idx_leads_team: index('idx_leads_team').on(table.tenantId, table.teamId).where(sql`(team_id IS NOT NULL)`),
  drz2255_idx_leads_company_id: index('idx_leads_company_id').on(table.companyId),
  drz2255_idx_leads_converted_contact_id: index('idx_leads_converted_contact_id').on(table.convertedContactId),
  drz2255_idx_leads_created_by: index('idx_leads_created_by').on(table.createdBy),
  drz2255_idx_leads_owner_id: index('idx_leads_owner_id').on(table.ownerId),
  drz2255_idx_leads_first_name_trgm: index('idx_leads_first_name_trgm').using('gin', sql`first_name gin_trgm_ops`),
  drz2255_idx_leads_last_name_trgm: index('idx_leads_last_name_trgm').using('gin', sql`last_name gin_trgm_ops`),
  drz2255_idx_leads_email_trgm: index('idx_leads_email_trgm').using('gin', sql`email gin_trgm_ops`),
  drz2255_idx_leads_phone_trgm: index('idx_leads_phone_trgm').using('gin', sql`phone gin_trgm_ops`),
  // 0155 (#4774)
  drz2255_idx_leads_company_name_trgm: index('idx_leads_company_name_trgm').using('gin', sql`company_name gin_trgm_ops`),
  drz2255_idx_leads_full_name_trgm: index('idx_leads_full_name_trgm').using('gin', sql`(first_name || ' ' || last_name) gin_trgm_ops`),};
});

// ── 3. SALES MODULE ───────────────────────────────────
export const pipelines = pgTable('pipelines', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  name: text('name').notNull(),
  description: text('description'),
  isDefault: boolean('is_default').default(false),
  metadata: utils.metadata(),
  ...utils.lifecycle(),
}, (table) => {
  return {
    tenantIdx: utils.tenantIdx(table),
    metadataGinIdx: utils.metadataIdx(table),
  };
});

export const dealStages = pgTable('deal_stages', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  pipelineId: uuid('pipeline_id').notNull().references(() => pipelines.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  order: integer('order').default(0),
  metadata: utils.metadata(),
  ...utils.lifecycle(),
}, (table) => {
  return {
    tenantIdx: utils.tenantIdx(table),
    pipelineIdx: index('idx_deal_stages_pipeline').on(table.pipelineId, table.order),
    metadataGinIdx: utils.metadataIdx(table),
  };
});

export const deals = pgTable('deals', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  contactId: uuid('contact_id').references(() => contacts.id, { onDelete: 'set null' }),
  companyId: uuid('company_id').references(() => companies.id, { onDelete: 'set null' }),
  pipelineId: uuid('pipeline_id').references(() => pipelines.id, { onDelete: 'set null' }),
  stageId: uuid('stage_id').notNull().references(() => dealStages.id),
  stageEnteredAt: timestamp('stage_entered_at', { withTimezone: true }).defaultNow(),
  
  title: text('title').notNull(),
  amount: decimal('amount', { precision: 15, scale: 2 }).default('0'),
  closeDate: timestamp('close_date', { withTimezone: true }),
  // Set when the deal moves into a winning stage. First-class column (not just
  // metadata) so reporting/forecasting can filter and aggregate on it (0084).
  wonAt: timestamp('won_at', { withTimezone: true }),
  assignedTo: uuid('assigned_to').references(() => users.id, { onDelete: 'set null' }),
  
  customFields: jsonb('custom_fields').default({}),
  metadata: utils.metadata(),
  
  ...utils.audit(),
}, (table) => {
  return {
    deletedByFk2261Idx: index("deals_deleted_by_fk_idx").on(table.deletedBy),
    updatedByFk2261Idx: index("deals_updated_by_fk_idx").on(table.updatedBy),
    tenantIdx: utils.tenantIdx(table),
    contactIdx: index('idx_deals_contact').on(table.contactId),
    // #5476: target of the composite (tenant_id, <link>) FKs in 0169. Absolute on
    // purpose: id is the primary key, and links to soft-deleted rows must stay valid.
    tenantIdIdKey: uniqueIndex('deals_tenant_id_id_key').on(table.tenantId, table.id),
    stageIdx: index('idx_deals_stage').on(table.stageId),
    tenantStageIdx: index('idx_deals_tenant_stage').on(table.tenantId, table.stageId),
    assignedIdx: index('idx_deals_assigned').on(table.assignedTo),
    closeDateIdx: index('idx_deals_close_date').on(table.closeDate),
    tenantCreatedIdx: index('idx_deals_tenant_created').on(table.tenantId, table.createdAt),
    wonAtIdx: index('idx_deals_won_at').on(table.tenantId, table.wonAt),
    activeIdx: utils.activeIdx(table),
    metadataGinIdx: utils.metadataIdx(table),
  
  drz2255_idx_deals_pipeline: index('idx_deals_pipeline').on(table.tenantId, table.pipelineId).where(sql`(deleted_at IS NULL)`),
  drz2255_idx_deals_amount: index('idx_deals_amount').on(table.tenantId, sql`((amount)::numeric)`).where(sql`((deleted_at IS NULL) AND (amount IS NOT NULL))`),
  drz2255_idx_deals_custom_fields_g: index('idx_deals_custom_fields_g').using('gin', table.customFields),
  drz2255_idx_deals_company_id: index('idx_deals_company_id').on(table.companyId),
  drz2255_idx_deals_created_by: index('idx_deals_created_by').on(table.createdBy),
  drz2255_idx_deals_pipeline_id: index('idx_deals_pipeline_id').on(table.pipelineId),
  drz2255_idx_deals_title_trgm: index('idx_deals_title_trgm').using('gin', sql`title gin_trgm_ops`),};
});

// ── 4. EXTENSIBILITY (CUSTOM FIELDS & FORMS) ──────────
export const customFieldDefs = pgTable('custom_field_defs', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  entityType: text('entity_type').notNull(), // 'contact', 'deal', 'company', 'lead', 'task'
  fieldKey: text('field_key').notNull(),
  fieldLabel: text('field_label').notNull(),
  fieldType: text('field_type').notNull().default('text'),
  fieldOptions: jsonb('field_options'),
  isRequired: boolean('is_required').default(false),
  isSearchable: boolean('is_searchable').default(true),
  defaultValue: text('default_value'),
  displayOrder: integer('display_order').default(0),
  isCalculated: boolean('is_calculated').default(false),
  formula: text('formula'),
  ...utils.lifecycle(),
}, (table) => {
  return {
    tenantEntityIdx: index('idx_custom_fields_tenant_entity').on(table.tenantId, table.entityType),
    fieldKeyIdx: index('idx_custom_fields_key').on(table.fieldKey),
    uniqueKey: uniqueIndex('idx_custom_fields_unique_key_live').on(table.tenantId, table.entityType, table.fieldKey).where(sql`${table.deletedAt} IS NULL`),
  };
});

export const forms = pgTable('forms', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  name: text('name').notNull(),
  slug: text('slug'),
  title: text('title'),
  description: text('description'),
  fields: jsonb('fields').notNull().default([]),
  settings: jsonb('settings').default({}),
  successMessage: text('success_message'),
  redirectUrl: text('redirect_url'),
  submitLabel: text('submit_label').default('Submit'),
  theme: jsonb('theme').default({}),
  isActive: boolean('is_active').default(true),
  submissionsCount: integer('submissions_count').default(0),
  viewsCount: integer('views_count').default(0),
  ...utils.audit(),
}, (table) => {
  return {
    slugLiveUnique: uniqueIndex('idx_forms_slug_live').on(table.slug).where(sql`${table.deletedAt} IS NULL`),
    deletedByFk2261Idx: index("forms_deleted_by_fk_idx").on(table.deletedBy),
    updatedByFk2261Idx: index("forms_updated_by_fk_idx").on(table.updatedBy),
    tenantIdx: utils.tenantIdx(table),
    activeIdx: utils.activeIdx(table),
  
  drz2255_idx_forms_created_by: index('idx_forms_created_by').on(table.createdBy),};
});

// ── 5. PRODUCTS & QUOTES ─────────────────────────────
export const products = pgTable('products', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  name: text('name').notNull(),
  description: text('description'),
  sku: text('sku'),
  basePrice: decimal('base_price', { precision: 12, scale: 2 }).default('0'),
  
  metadata: utils.metadata(),
  ...utils.audit(),
}, (table) => {
  return {
    deletedByFk2261Idx: index("products_deleted_by_fk_idx").on(table.deletedBy),
    updatedByFk2261Idx: index("products_updated_by_fk_idx").on(table.updatedBy),
    tenantIdx: utils.tenantIdx(table),
    metadataGinIdx: utils.metadataIdx(table),
    activeIdx: utils.activeIdx(table),
  
  drz2255_idx_products_created_by: index('idx_products_created_by').on(table.createdBy),};
});

export const quotes = pgTable('quotes', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  contactId: uuid('contact_id').references(() => contacts.id, { onDelete: 'set null' }),
  dealId: uuid('deal_id').references(() => deals.id, { onDelete: 'cascade' }),
  // invoices, orders and contracts all carry company_id but quotes did not, so
  // the company was dropped the moment a quote was raised and had to be
  // re-derived from the contact. That is also why quote -> invoice conversion
  // set companyId to undefined.
  companyId: uuid('company_id').references(() => companies.id, { onDelete: 'set null' }),
  
  title: text('title').notNull(),
  quoteNumber: text('quote_number'),
  status: text('status').notNull().default('draft'), // 'draft', 'sent', 'viewed', 'accepted', 'declined', 'expired', 'cancelled'
  subtotal: decimal('subtotal', { precision: 15, scale: 2 }).default('0'),
  discount: decimal('discount', { precision: 15, scale: 2 }).default('0'),
  tax: decimal('tax', { precision: 15, scale: 2 }).default('0'),
  totalAmount: decimal('total_amount', { precision: 15, scale: 2 }).default('0'),
  
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  notes: text('notes'),
  terms: text('terms'),
  metadata: utils.metadata(),
  
  sentAt: timestamp('sent_at', { withTimezone: true }),
  acceptedAt: timestamp('accepted_at', { withTimezone: true }),
  declinedAt: timestamp('declined_at', { withTimezone: true }),
  ...utils.audit(),
}, (table) => {
  return {
    deletedByFk2261Idx: index("quotes_deleted_by_fk_idx").on(table.deletedBy),
    updatedByFk2261Idx: index("quotes_updated_by_fk_idx").on(table.updatedBy),
    tenantIdx: utils.tenantIdx(table),
    dealIdx: index('idx_quotes_deal').on(table.dealId),
    metadataGinIdx: utils.metadataIdx(table),
    activeIdx: utils.activeIdx(table),
  
  drz2255_idx_quotes_company: index('idx_quotes_company').on(table.tenantId, table.companyId),
  drz2255_idx_quotes_company_id: index('idx_quotes_company_id').on(table.companyId),
  drz2255_idx_quotes_contact_id: index('idx_quotes_contact_id').on(table.contactId),
  drz2255_idx_quotes_created_by: index('idx_quotes_created_by').on(table.createdBy),};
});

export const quoteLineItems = pgTable('quote_line_items', {
  id: utils.pk(),
  // Needed for row-level security; without it this table cannot be isolated.
  tenantId: utils.tenantId(),
  quoteId: uuid('quote_id').notNull().references(() => quotes.id, { onDelete: 'cascade' }),
  productId: uuid('product_id').references(() => products.id, { onDelete: 'set null' }),
  // A quote line could only ever reference a product, while invoice_line_items
  // and order_line_items carry product_id + service_id + item_type. That meant a
  // service could be invoiced but never quoted, and quote -> invoice conversion
  // silently relabelled every line as a product. These two columns close that
  // asymmetry so the three line-item tables now agree.
  serviceId: uuid('service_id'),
  itemType: text('item_type').notNull().default('product'),
  description: text('description').notNull(),
  quantity: decimal('quantity', { precision: 15, scale: 4 }).notNull().default('1'),
  unitPrice: decimal('unit_price', { precision: 15, scale: 2 }).notNull(),
  discountPercent: decimal('discount_percent', { precision: 5, scale: 2 }).default('0'),
  taxPercent: decimal('tax_percent', { precision: 5, scale: 2 }).default('0'),
  total: decimal('total', { precision: 15, scale: 2 }).notNull(),
  sortOrder: integer('sort_order').default(0),
  ...utils.lifecycle(),
}, (table) => {
  return {
    quoteIdx: index('idx_quote_line_items_quote').on(table.quoteId),
    tenantIdx: utils.tenantIdx(table),
  
  drz2255_idx_quote_line_items_product_id: index('idx_quote_line_items_product_id').on(table.productId),
  drz2255_idx_quote_line_items_service_id: index('idx_quote_line_items_service_id').on(table.serviceId),};
});

// ── 24. PRICE BOOKS ──────────────────────────────────
export const priceBooks = pgTable('price_books', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  name: text('name').notNull(),
  description: text('description'),
  currency: text('currency').notNull().default('USD'),
  isActive: boolean('is_active').notNull().default(true),
  validFrom: date('valid_from'),
  validUntil: date('valid_until'),
  ...utils.audit(),
}, (table) => {
  return {
    deletedByFk2261Idx: index("price_books_deleted_by_fk_idx").on(table.deletedBy),
    updatedByFk2261Idx: index("price_books_updated_by_fk_idx").on(table.updatedBy),
    tenantIdx: utils.tenantIdx(table).where(sql`is_active = true`),
  
  drz2255_idx_price_books_created_by: index('idx_price_books_created_by').on(table.createdBy),};
});

export const priceBookEntries = pgTable('price_book_entries', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  priceBookId: uuid('price_book_id').notNull().references(() => priceBooks.id, { onDelete: 'cascade' }),
  productId: uuid('product_id').notNull().references(() => products.id, { onDelete: 'cascade' }),
  unitPrice: decimal('unit_price', { precision: 15, scale: 2 }).notNull(),
  discountPercent: decimal('discount_percent', { precision: 5, scale: 2 }).default('0'),
  ...utils.lifecycle(),
}, (table) => {
  return {
    uniqueEntry: uniqueIndex('idx_price_book_entries_unique_live').on(table.priceBookId, table.productId).where(sql`${table.deletedAt} IS NULL`),
    tenantIdx: utils.tenantIdx(table),
  };
});

// ── 25. PIPELINE HEALTH ──────────────────────────────
export const pipelineHealthMetrics = pgTable('pipeline_health_metrics', {
  id: utils.pk(),
  pipelineId: uuid('pipeline_id').notNull().references(() => pipelines.id, { onDelete: 'cascade' }),
  tenantId: utils.tenantId(),
  metricDate: date('metric_date').notNull(),
  totalDeals: integer('total_deals').notNull().default(0),
  totalValue: numeric('total_value', { precision: 15, scale: 2 }).notNull().default('0'),
  avgDealSize: numeric('avg_deal_size', { precision: 15, scale: 2 }),
  winRate: numeric('win_rate', { precision: 5, scale: 4 }),
  avgCycleDays: integer('avg_cycle_days'),
  ...utils.lifecycle(),
}, (table) => {
  return {
    uniqueMetric: uniqueIndex('idx_pipeline_health_unique_live').on(table.pipelineId, table.metricDate).where(sql`${table.deletedAt} IS NULL`),
    tenantIdx: utils.tenantIdx(table),
  };
});

// ── 6. ORGANIZATIONAL TAGS ────────────────────────────
export const tags = pgTable('tags', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  name: text('name').notNull(),
  color: text('color'),
  metadata: utils.metadata(),
  ...utils.lifecycle(),
}, (table) => {
  return {
    tenantIdx: utils.tenantIdx(table),
    metadataGinIdx: utils.metadataIdx(table),
  };
});

// Polymorphic tagging system (Systematic)
export const entityTags = pgTable('entity_tags', {
  tenantId: utils.tenantId(),
  tagId: uuid('tag_id').notNull().references(() => tags.id, { onDelete: 'cascade' }),
  entityType: text('entity_type').notNull(), // 'contact', 'deal', 'company', 'lead'
  entityId: uuid('entity_id').notNull(),
  ...utils.lifecycle(),
}, (table) => {
  return {
    pk: primaryKey({ columns: [table.tagId, table.entityId] }),
    entityIdx: index('idx_entity_tags_lookup').on(table.entityType, table.entityId),
    tenantIdx: utils.tenantIdx(table),
  };
});

// Legacy Aliases (Legacy/Ad-hoc compatibility)
export const contactTags = pgTable('contact_tags', {
  contactId: uuid('contact_id').notNull().references(() => contacts.id, { onDelete: 'cascade' }),
  tagId: uuid('tag_id').notNull().references(() => tags.id, { onDelete: 'cascade' }),
}, (table) => {
  return {
    pk: primaryKey({ columns: [table.contactId, table.tagId] }),
  };
});

export const leadTags = pgTable('lead_tags', {
  leadId: uuid('lead_id').notNull().references(() => leads.id, { onDelete: 'cascade' }),
  tagId: uuid('tag_id').notNull().references(() => tags.id, { onDelete: 'cascade' }),
}, (table) => {
  return {
    pk: primaryKey({ columns: [table.leadId, table.tagId] }),
  };
});

// ── 7. NOTES (General notes on entities) ─────────────
export const notes = pgTable('notes', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  entityType: text('entity_type').notNull(), // 'contact', 'deal', 'company', 'lead'
  entityId: uuid('entity_id').notNull(),
  content: text('content'),
  ...utils.audit(),
}, (table) => {
  return {
    deletedByFk2261Idx: index("notes_deleted_by_fk_idx").on(table.deletedBy),
    updatedByFk2261Idx: index("notes_updated_by_fk_idx").on(table.updatedBy),
    entityIdx: index('idx_notes_entity').on(table.entityType, table.entityId, table.createdAt),
    tenantIdx: utils.tenantIdx(table),
    activeIdx: utils.activeIdx(table),
  
  drz2255_idx_notes_created_by: index('idx_notes_created_by').on(table.createdBy),};
});

// ── 8. DEAL PRODUCTS (Products attached to deals) ──────
export const dealProducts = pgTable('deal_products', {
  id: utils.pk(),
  dealId: uuid('deal_id').notNull().references(() => deals.id, { onDelete: 'cascade' }),
  tenantId: utils.tenantId(),
  productName: text('product_name').notNull(),
  description: text('description'),
  quantity: integer('quantity').default(1),
  price: decimal('price', { precision: 12, scale: 2 }),
  ...utils.lifecycle(),
}, (table) => {
  return {
    dealIdx: index('idx_deal_products_deal').on(table.dealId),
    tenantIdx: utils.tenantIdx(table),
  };
});

// ── 9. FORM SUBMISSIONS ──────────────────────────────
export const formSubmissions = pgTable('form_submissions', {
  id: utils.pk(),
  formId: uuid('form_id').notNull().references(() => forms.id, { onDelete: 'cascade' }),
  tenantId: utils.tenantId(),
  data: jsonb('data').default({}),
  // #1053: SET NULL — a form submission is a record that must survive deletion
  // of the contact it was later linked to.
  contactId: uuid('contact_id').references(() => contacts.id, { onDelete: 'set null' }),
  submittedBy: text('submitted_by'),
  sourceUrl: text('source_url'),
  ...utils.lifecycle(),
}, (table) => {
  return {
    formIdx: index('idx_form_submissions_form').on(table.formId, table.createdAt),
    tenantIdx: utils.tenantIdx(table),
    contactIdx: index('idx_form_submissions_contact').on(table.contactId).where(sql`contact_id IS NOT NULL`),
  };
});

// ── 10. CONTACT EMAILS ────────────────────────────────
export const contactEmails = pgTable('contact_emails', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  contactId: uuid('contact_id').notNull().references(() => contacts.id, { onDelete: 'cascade' }),
  email: text('email').notNull(),
  phone: text('phone'),
  isPrimary: boolean('is_primary').default(false),
  ...utils.lifecycle(),
}, (table) => {
  return {
    contactIdx: index('idx_contact_emails_contact').on(table.contactId),
    emailUniqueIdx: uniqueIndex('idx_contact_emails_unique_live').on(table.contactId, table.email).where(sql`${table.deletedAt} IS NULL`),
    tenantIdx: utils.tenantIdx(table),
  };
});

// ── 11. CONTACT LIFECYCLE HISTORY ───────────────────
export const contactLifecycleHistory = pgTable('contact_lifecycle_history', {
  id: utils.pk(),
  contactId: uuid('contact_id').notNull().references(() => contacts.id, { onDelete: 'cascade' }),
  tenantId: utils.tenantId(),
  fromStage: text('from_stage'),
  toStage: text('to_stage').notNull(),
  changedAt: timestamp('changed_at', { withTimezone: true }).defaultNow().notNull(),
  changedBy: uuid('changed_by').references(() => users.id),
  reason: text('reason'),
  metadata: utils.metadata(),
  ...utils.lifecycle(),
}, (table) => {
  return {
    contactIdx: index('idx_contact_lifecycle_history_contact').on(table.contactId, table.changedAt),
    tenantIdx: utils.tenantIdx(table),
    metadataGinIdx: utils.metadataIdx(table),
  
  drz2255_idx_contact_lifecycle_history_changed_by: index('idx_contact_lifecycle_history_changed_by').on(table.changedBy),};
});

// ── 12. CONTACT MERGE HISTORY ─────────────────────────
export const contactMergeHistory = pgTable('contact_merge_history', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  // #5401: SET NULL so purge_trash() can hard-delete a trashed contact; the merge record outlives it.
  primaryContactId: uuid('primary_contact_id').references(() => contacts.id, { onDelete: 'set null' }),
  mergedContactId: uuid('merged_contact_id').references(() => contacts.id, { onDelete: 'set null' }),
  mergedFields: jsonb('merged_fields').default({}),
  mergedBy: uuid('merged_by').references(() => users.id),
  mergedAt: timestamp('merged_at', { withTimezone: true }).defaultNow().notNull(),
  reason: text('reason'),
  metadata: utils.metadata(),
  ...utils.lifecycle(),
}, (table) => {
  return {
    tenantIdx: utils.tenantIdx(table),
    primaryIdx: index('idx_contact_merge_history_primary').on(table.primaryContactId, table.mergedAt),
    mergedIdx: index('idx_contact_merge_history_merged').on(table.mergedContactId, table.mergedAt),
    metadataGinIdx: utils.metadataIdx(table),
  
  drz2255_idx_contact_merge_history_merged_by: index('idx_contact_merge_history_merged_by').on(table.mergedBy),};
});

// ── 13. CONTACT SCORES ─────────────────────────────────
export const contactScores = pgTable('contact_scores', {
  id: utils.pk(),
  contactId: uuid('contact_id').notNull().references(() => contacts.id, { onDelete: 'cascade' }).unique(),
  tenantId: utils.tenantId(),
  overallScore: integer('overall_score').default(0),
  engagementScore: integer('engagement_score').default(0),
  fitScore: integer('fit_score').default(0),
  intentScore: integer('intent_score').default(0),
  scoreFactors: jsonb('score_factors').default([]),
  lastCalculatedAt: timestamp('last_calculated_at', { withTimezone: true }).defaultNow(),
  ...utils.lifecycle(),
}, (table) => {
  return {
    tenantIdx: utils.tenantIdx(table),
  
};
});

// ── 14. DEAL FORECASTS ────────────────────────────────
export const dealForecasts = pgTable('deal_forecasts', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  dealId: uuid('deal_id').notNull().references(() => deals.id, { onDelete: 'cascade' }),
  winProbability: numeric('win_probability', { precision: 5, scale: 2 }).default('0'),
  predictedCloseDate: date('predicted_close_date'),
  predictedValue: numeric('predicted_value', { precision: 12, scale: 2 }),
  positiveFactors: jsonb('positive_factors').default([]),
  negativeFactors: jsonb('negative_factors').default([]),
  originalValue: numeric('original_value', { precision: 12, scale: 2 }),
  valueChange: numeric('value_change', { precision: 12, scale: 2 }),
  originalCloseDate: date('original_close_date'),
  dateChangeDays: integer('date_change_days'),
  confidenceLevel: text('confidence_level'),
  ...utils.lifecycle(),
}, (table) => {
  return {
    dealIdx: index('idx_deal_forecasts_deal').on(table.dealId),
    tenantIdx: utils.tenantIdx(table),
  };
});

// ── 15. FILE ATTACHMENTS ──────────────────────────────
export const fileAttachments = pgTable('file_attachments', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  entityType: text('entity_type').notNull(),
  entityId: uuid('entity_id').notNull(),
  fileName: text('file_name').notNull(),
  filePath: text('file_path').notNull(),
  fileSize: bigint('file_size', { mode: 'number' }),
  mimeType: text('mime_type'),
  uploadedBy: uuid('uploaded_by').references(() => users.id),
  ...utils.lifecycle(),
}, (table) => {
  return {
    entityIdx: index('idx_file_attachments_entity').on(table.entityType, table.entityId),
    tenantIdx: utils.tenantIdx(table),
  
  drz2255_idx_file_attachments_uploaded_by: index('idx_file_attachments_uploaded_by').on(table.uploadedBy),};
});

// ── 16. LEAD ACTIVITIES ──────────────────────────────
export const leadActivities = pgTable('lead_activities', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  leadId: uuid('lead_id').notNull().references(() => leads.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').references(() => users.id),
  
  performedBy: uuid('performed_by').references(() => users.id, { onDelete: 'set null' }),
  activityType: text('activity_type').notNull(),
  description: text('description'),
  subject: text('subject'),
  body: text('body'),
  
  activityData: jsonb('activity_data').default({}),
  metadata: utils.metadata(),
  
  performedAt: timestamp('performed_at', { withTimezone: true }).defaultNow(),
  ...utils.lifecycle(),
}, (table) => {
  return {
    tenantIdx: utils.tenantIdx(table),
    leadIdx: index('idx_lead_activities_lead').on(table.leadId),
    metadataGinIdx: utils.metadataIdx(table),
  
  drz2255_idx_lead_activities_tenant_created: index('idx_lead_activities_tenant_created').on(table.tenantId, table.createdAt.desc()),
  drz2255_idx_lead_activities_type: index('idx_lead_activities_type').on(table.tenantId, table.activityType, table.createdAt.desc()),
  drz2255_idx_lead_activities_lead_id: index('idx_lead_activities_lead_id').on(table.leadId),
  drz2255_idx_lead_activities_performed_by: index('idx_lead_activities_performed_by').on(table.performedBy),
  drz2255_idx_lead_activities_user_id: index('idx_lead_activities_user_id').on(table.userId),};
});

// ── 10. CONTACT EMAILS ────────────────────────────────

// ── 17. LEAD ASSIGNMENTS ──────────────────────────────
export const leadAssignments = pgTable('lead_assignments', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  leadId: uuid('lead_id').references(() => leads.id, { onDelete: 'cascade' }),
  contactId: uuid('contact_id').references(() => contacts.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id),
  assignedAt: timestamp('assigned_at', { withTimezone: true }).defaultNow().notNull(),
  reason: text('reason'),
  ...utils.lifecycle(),
}, (table) => {
  return {
    leadIdx: index('idx_lead_assignments_lead').on(table.leadId),
    contactIdx: index('idx_lead_assignments_contact').on(table.contactId),
    userIdx: index('idx_lead_assignments_user').on(table.userId),
    tenantIdx: utils.tenantIdx(table),
  };
});

// ── 17b. LEAD OFFERS (what was offered to the client per lead) ──
export const leadOffers = pgTable('lead_offers', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  leadId: uuid('lead_id').notNull().references(() => leads.id, { onDelete: 'cascade' }),
  // Either a catalog service or freeform — at least one of serviceId/description must be set
  serviceId: uuid('service_id'), // FK enforced at app level (services live in billing.ts)
  productId: text('product_id'), // optional pointer to lib/products/registry.ts key
  description: text('description'),
  quantity: decimal('quantity', { precision: 12, scale: 2 }).notNull().default('1'),
  unitPrice: decimal('unit_price', { precision: 12, scale: 2 }).notNull().default('0'),
  currency: text('currency').notNull().default('USD'),
  // proposed | accepted | rejected | withdrawn
  status: text('status').notNull().default('proposed'),
  notes: text('notes'),
  metadata: utils.metadata(),
  ...utils.audit(),
}, (table) => {
  return {
    deletedByFk2261Idx: index("lead_offers_deleted_by_fk_idx").on(table.deletedBy),
    updatedByFk2261Idx: index("lead_offers_updated_by_fk_idx").on(table.updatedBy),
    tenantIdx: utils.tenantIdx(table),
    leadIdx: index('idx_lead_offers_lead').on(table.leadId),
    statusIdx: index('idx_lead_offers_tenant_status').on(table.tenantId, table.status),
    metadataGinIdx: utils.metadataIdx(table),
    activeIdx: utils.activeIdx(table),
  
  drz2255_idx_lead_offers_created_by: index('idx_lead_offers_created_by').on(table.createdBy),};
});

// ── 18. PIPELINE STAGES ──────────────────────────────
// #1337: `pipelineStages` (pipeline_stages) was a duplicate of the canonical
// `dealStages` (deal_stages) — the table that deals.stageId references and that
// every pipeline/deal/onboarding flow uses. Its only writer (modules/setup)
// was pointed at dealStages in this change, leaving pipeline_stages dead; it is
// dropped by migration 0080_drop_pipeline_stages (0079 is trgm_search_indexes;
// #3232 corrected the stale 0079 reference here and in docs/BASECRM/02 together).

// ── 19. MEETINGS ────────────────────────────────────────
export const meetings = pgTable('meetings', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
  contactId: uuid('contact_id').references(() => contacts.id, { onDelete: 'set null' }),
  dealId: uuid('deal_id').references(() => deals.id, { onDelete: 'set null' }),
  title: text('title').notNull(),
  description: text('description'),
  startTime: timestamp('start_time', { withTimezone: true }).notNull(),
  endTime: timestamp('end_time', { withTimezone: true }),
  location: text('location'),
  meetingUrl: text('meeting_url'),
  status: text('status').notNull().default('scheduled'),
  // Calendar sync fields
  externalId: text('external_id'),
  syncProvider: text('sync_provider'),
  syncDirection: text('sync_direction'),
  syncedAt: timestamp('synced_at', { withTimezone: true }),
  ...utils.audit(),
}, (table) => {
  return {
    deletedByFk2261Idx: index("meetings_deleted_by_fk_idx").on(table.deletedBy),
    updatedByFk2261Idx: index("meetings_updated_by_fk_idx").on(table.updatedBy),
    tenantIdx: utils.tenantIdx(table),
    userIdx: index('idx_meetings_user').on(table.userId),
    contactIdx: index('idx_meetings_contact').on(table.contactId),
    dealIdx: index('idx_meetings_deal').on(table.dealId),
    createdByIdx: index('idx_meetings_created_by').on(table.createdBy),
    statusIdx: index('idx_meetings_status').on(table.status),
    startTimeIdx: index('idx_meetings_start_time').on(table.startTime),
    externalIdIdx: index('idx_meetings_external_id').on(table.externalId),
    tenantStartActiveIdx: index('idx_meetings_tenant_start_active').on(table.tenantId, table.startTime).where(sql`deleted_at IS NULL`),
    activeIdx: utils.activeIdx(table),
  };
});

// ── 20. CHURN PREDICTIONS ────────────────────────────
export const churnPredictions = pgTable('churn_predictions', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  contactId: uuid('contact_id').notNull().references(() => contacts.id, { onDelete: 'cascade' }),
  churnProbability: numeric('churn_probability', { precision: 5, scale: 2 }).default('0'),
  churnRisk: text('churn_risk'),
  riskFactors: jsonb('risk_factors').default([]),
  recommendedActions: text('recommended_actions').array(),
  previousProbability: numeric('previous_probability', { precision: 5, scale: 2 }),
  probabilityChange: numeric('probability_change', { precision: 5, scale: 2 }),
  isActioned: boolean('is_actioned').default(false),
  ...utils.lifecycle(),
}, (table) => {
  return {
    tenantIdx: utils.tenantIdx(table),
    contactIdx: index('idx_churn_predictions_contact').on(table.contactId),
  };
});

// ── 21. LEAD SCORING RULES ───────────────────────────
// ── 22. CONVERSATION INTELLIGENCE ─────────────────────
export const callNotes = pgTable('call_notes', {
  id: utils.pk(),
  contactId: uuid('contact_id').notNull().references(() => contacts.id, { onDelete: 'cascade' }),
  tenantId: utils.tenantId(),
  callId: text('call_id'),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
  summary: text('summary'),
  notes: text('notes'),
  actionItems: text('action_items').array(),
  sentiment: text('sentiment'),
  durationSeconds: integer('duration_seconds'),
  ...utils.lifecycle(),
}, (table) => {
  return {
    contactIdx: index('idx_call_notes_contact').on(table.tenantId, table.contactId, table.createdAt),
    tenantIdx: utils.tenantIdx(table),
  
  drz2255_idx_call_notes_user_id: index('idx_call_notes_user_id').on(table.userId),};
});

export const callRecordings = pgTable('call_recordings', {
  id: utils.pk(),
  contactId: uuid('contact_id').notNull().references(() => contacts.id, { onDelete: 'cascade' }),
  tenantId: utils.tenantId(),
  recordingId: text('recording_id'),
  callSid: text('call_sid'),
  recordingUrl: text('recording_url'),
  transcription: text('transcription'),
  durationSeconds: integer('duration_seconds'),
  direction: text('direction'),
  ...utils.lifecycle(),
}, (table) => {
  return {
    tenantIdx: utils.tenantIdx(table),
  
  drz2255_idx_call_recordings_contact_id: index('idx_call_recordings_contact_id').on(table.contactId),};
});

export const conversationMetrics = pgTable('conversation_metrics', {
  id: utils.pk(),
  contactId: uuid('contact_id').notNull().references(() => contacts.id, { onDelete: 'cascade' }),
  tenantId: utils.tenantId(),
  totalCalls: integer('total_calls').notNull().default(0),
  totalDurationSeconds: integer('total_duration_seconds').notNull().default(0),
  avgDurationSeconds: numeric('avg_duration_seconds', { precision: 10, scale: 2 }).notNull().default('0'),
  lastCallAt: timestamp('last_call_at', { withTimezone: true }),
  sentimentScore: numeric('sentiment_score', { precision: 5, scale: 4 }),
  ...utils.lifecycle(),
}, (table) => {
  return {
    contactIdx: index('idx_conv_metrics_contact').on(table.contactId),
    tenantIdx: utils.tenantIdx(table),
  };
});

export const conversationKeywords = pgTable('conversation_keywords', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  keyword: text('keyword').notNull(),
  category: text('category'),
  count: integer('count').notNull().default(0),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
  ...utils.lifecycle(),
}, (table) => {
  return {
    tenantCountIdx: index('idx_conv_keywords_tenant').on(table.tenantId, table.count),
    tenantIdx: utils.tenantIdx(table),
  };
});

// ── 23. REVENUE PROJECTIONS ──────────────────────────
export const revenueProjections = pgTable('revenue_projections', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  periodStart: date('period_start').notNull(),
  periodEnd: date('period_end').notNull(),
  projectedAmount: numeric('projected_amount', { precision: 15, scale: 2 }).notNull(),
  actualAmount: numeric('actual_amount', { precision: 15, scale: 2 }).default('0'),
  confidenceScore: numeric('confidence_score', { precision: 5, scale: 4 }),
  metadata: utils.metadata(),
  ...utils.lifecycle(),
}, (table) => {
  return {
    tenantPeriodIdx: index('idx_rev_projections_tenant').on(table.tenantId, table.periodStart),
    tenantIdx: utils.tenantIdx(table),
    metadataGinIdx: utils.metadataIdx(table),
  };
});

// ── 24. SAVED VIEWS ──────────────────────────────────
export const savedViews = pgTable('saved_views', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  name: text('name').notNull(),
  entityType: text('entity_type').notNull(),
  filters: jsonb('filters').notNull().default({}),
  columns: jsonb('columns'),
  isShared: boolean('is_shared').default(false),
  isDefault: boolean('is_default').default(false),
  metadata: utils.metadata(),
  ...utils.lifecycle(),
}, (table) => {
  return {
    tenantIdx: utils.tenantIdx(table),
    entityTypeTenantIdx: index('idx_saved_views_entity_tenant').on(table.entityType, table.tenantId),
  
  drz2255_idx_saved_views_user_id: index('idx_saved_views_user_id').on(table.userId),};
});

// ── 24b. REVENUE FORECAST SUMMARY ─────────────────────
export const revenueForecastSummary = pgTable('revenue_forecast_summary', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  forecastDate: date('forecast_date').notNull().default(sql`CURRENT_DATE`),
  totalExpectedRevenue: numeric('total_expected_revenue', { precision: 15, scale: 2 }).default('0'),
  totalDeals: integer('total_deals').default(0),
  avgDealValue: numeric('avg_deal_value', { precision: 12, scale: 2 }).default('0'),
  winRate: numeric('win_rate', { precision: 5, scale: 2 }).default('0'),
  ...utils.lifecycle(),
}, (table) => {
  return {
    tenantDateIdx: index('idx_revenue_forecast_tenant_date').on(table.tenantId, table.forecastDate),
    tenantIdx: utils.tenantIdx(table),
  };
});

// ── 25. FOLLOW-UPS ────────────────────────────────────
export const followUps = pgTable('follow_ups', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  leadId: uuid('lead_id').references(() => leads.id, { onDelete: 'cascade' }),
  contactId: uuid('contact_id').references(() => contacts.id, { onDelete: 'cascade' }),
  dealId: uuid('deal_id').references(() => deals.id, { onDelete: 'cascade' }),
  assignedTo: uuid('assigned_to').references(() => users.id, { onDelete: 'set null' }),

  title: text('title').notNull(),
  description: text('description'),
  dueDate: timestamp('due_date', { withTimezone: true }).notNull(),
  status: text('status').notNull().default('pending'),
  missedDays: integer('missed_days').default(0),
  autoAiEnabled: boolean('auto_ai_enabled').default(false),
  completedAt: timestamp('completed_at', { withTimezone: true }),

  metadata: utils.metadata(),
  ...utils.audit(),
}, (table) => {
  return {
    deletedByFk2261Idx: index("follow_ups_deleted_by_fk_idx").on(table.deletedBy),
    updatedByFk2261Idx: index("follow_ups_updated_by_fk_idx").on(table.updatedBy),
    tenantIdx: utils.tenantIdx(table),
    assignedIdx: index('idx_follow_ups_assigned').on(table.assignedTo),
    dueDateIdx: index('idx_follow_ups_due_date').on(table.dueDate),
    statusIdx: index('idx_follow_ups_status').on(table.tenantId, table.status),
    // Hot path: widget filters (tenant, status, dueDate range) + sorts dueDate.
    tenantStatusDueIdx: index('idx_follow_ups_tenant_status_due').on(table.tenantId, table.status, table.dueDate),
    leadIdx: index('idx_follow_ups_lead').on(table.leadId),
    contactIdx: index('idx_follow_ups_contact').on(table.contactId),
    dealIdx: index('idx_follow_ups_deal').on(table.dealId),
    activeIdx: utils.activeIdx(table),
  
  drz2255_idx_follow_ups_created_by: index('idx_follow_ups_created_by').on(table.createdBy),};
});
