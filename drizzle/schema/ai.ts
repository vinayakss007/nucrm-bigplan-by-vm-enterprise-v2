/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * AI Gateway Schema
 *
 * Two tables to support the multi-provider AI gateway:
 *
 *  1. `ai_provider_secrets` — per-tenant, per-provider encrypted API keys.
 *     Replaces the previous `tenants.settings.ai_providers.<id>.api_key_set`
 *     marker (which stored a presence boolean only). Real keys are encrypted
 *     with `lib/crypto.encrypt()` under `ENCRYPTION_KEY` (same pattern SSO
 *     uses for `client_secret`).
 *
 *  2. `ai_activity` — one row per gateway call. Drives:
 *       - the AI Hub status counters (drafts/scoring/tokens today)
 *       - the AI Activity Log page
 *       - super-admin AI usage reporting
 *       - acceptance-rate tracking (was the suggestion kept?)
 */
import {
  pgTable, uuid, text, timestamp, boolean, integer, bigint, jsonb, index, uniqueIndex,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import * as utils from './utils';
import { users } from './core';

// ── 1. AI PROVIDER SECRETS ───────────────────────────
// Per-tenant encrypted API keys for the multi-provider gateway.
// Supports three key types:
//   - 'system'  — Platform-provided key (superadmin sets via /superadmin/ai-keys)
//   - 'tenant'  — Organization/workspace key (admin sets via /tenant/settings/ai-providers)
//   - 'personal' — User's own key (user sets via /tenant/settings/ai-keys)
// Lookup order: personal → tenant → system (first found wins)
// One row per (tenant, provider, keyType). Soft-deletable.
export const aiProviderSecrets = pgTable('ai_provider_secrets', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  /** 'openai' | 'anthropic' | 'groq' | 'ollama' | 'opencode' */
  provider: text('provider').notNull(),
  /** 'system' | 'tenant' | 'personal' — who owns this key */
  keyType: text('key_type').notNull().default('tenant'),
  /** For personal keys: which user owns this key. Null for system/tenant keys. */
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
  /** AES-256-GCM ciphertext from lib/crypto.encrypt() */
  encryptedKey: text('encrypted_key').notNull(),
  /** Last 4 chars of the plaintext key, safe to display */
  keyPrefix: text('key_prefix'),
  /** Optional self-hosted base URL. Plain text — not a secret. */
  baseUrl: text('base_url'),
  /** Optional model override — stored per-key so each user can use their own model. */
  modelOverride: text('model_override'),
  /** If true, use tenant's centralized credit pool instead of personal key tracking */
  isCentralized: boolean('is_centralized').notNull().default(false),
  ...utils.lifecycle(),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  rotatedAt: timestamp('rotated_at', { withTimezone: true }),
}, (table) => ({
  tenantIdx: utils.tenantIdx(table),
  uniqueTenantProviderType: uniqueIndex('idx_ai_provider_secrets_unique')
    .on(table.tenantId, table.provider, table.keyType)
    .where(sql`deleted_at IS NULL`),
  uniquePersonalKey: uniqueIndex('idx_ai_provider_secrets_personal')
    .on(table.tenantId, table.provider, table.userId)
    .where(sql`deleted_at IS NULL AND key_type = 'personal'`),
  activeIdx: utils.activeIdx(table),
  userIdx: index('idx_ai_provider_secrets_user').on(table.userId),

  drz2255_idx_ai_provider_secrets_created_by: index('idx_ai_provider_secrets_created_by').on(table.createdBy),}));

// ── 2. AI ACTIVITY LOG ───────────────────────────────
// One row per gateway invocation. Read by /api/tenant/ai/status,
// /api/tenant/ai/activity, /superadmin/ai-usage.
export const aiActivity = pgTable('ai_activity', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
  /** Capability: 'draft' | 'lead_scoring' | 'predict_deal' | 'enrich_contact' | 'suggest_followup' | 'summarize' */
  action: text('action').notNull(),
  /** Provider that actually answered: 'openai' | 'anthropic' | 'groq' | 'ollama' */
  provider: text('provider').notNull(),
  /** Resolved model name, e.g. 'gpt-4o-mini' */
  model: text('model'),
  /** 'success' | 'error' | 'rate_limited' | 'fallback_used' */
  status: text('status').notNull().default('success'),
  /** Input tokens (prompt) */
  tokensIn: integer('tokens_in').default(0),
  /** Output tokens (completion) */
  tokensOut: integer('tokens_out').default(0),
  /** Total tokens used (in + out, denormalised for fast SUM) */
  tokensUsed: integer('tokens_used').default(0),
  /** Computed cost in 1/100ths of a cent (six-decimal precision) */
  costCents: bigint('cost_cents', { mode: 'number' }).default(0),
  /** Wall-clock latency, ms */
  latencyMs: integer('latency_ms'),
  /** Optional reference to the entity the call was about (deal_id, contact_id, etc.) */
  entityType: text('entity_type'),
  entityId: uuid('entity_id'),
  /** Error message when status != 'success' */
  errorMessage: text('error_message'),
  /** Did the user accept / use the suggestion? Set later via PATCH. */
  accepted: boolean('accepted'),
  /** Free-form details (provider raw usage, fallback chain, etc.) */
  metadata: utils.metadata(),
  createdAt: utils.createdAt(),
}, (table) => ({
  tenantIdx: index('idx_ai_activity_tenant_time').on(table.tenantId, table.createdAt),
  actionIdx: index('idx_ai_activity_action').on(table.tenantId, table.action, table.createdAt),
  userIdx: index('idx_ai_activity_user').on(table.tenantId, table.userId, table.createdAt),
  statusIdx: index('idx_ai_activity_status').on(table.tenantId, table.status),
}));

// ── 3. AI DRAFT TEMPLATES ────────────────────────────
// Per-tenant prompt templates for the Auto-Draft surface
// (/tenant/ai/draft). Each template captures kind (email / note / reply
// / call_prep), entity types it applies to, system + user prompt, and
// default tone/subject. Soft-delete on edit. Unique on (tenant, slug).
export const aiDraftTemplates = pgTable('ai_draft_templates', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  /** Stable slug, e.g. 'follow-up-after-demo' */
  slug: text('slug').notNull(),
  name: text('name').notNull(),
  description: text('description'),
  /** 'email' | 'note' | 'reply' | 'call_prep' */
  kind: text('kind').notNull().default('email'),
  /** Comma-separated entity types this template can target */
  entityTypes: text('entity_types').notNull().default('contact,deal'),
  /** System prompt — sets tone / persona / output format */
  systemPrompt: text('system_prompt').notNull(),
  /** User prompt template — supports {{contact.first_name}}, {{deal.title}} etc. */
  userPrompt: text('user_prompt').notNull(),
  /** Default tone hint surfaced in the picker UI */
  tone: text('tone').default('professional'),
  /** Optional default subject line (email kind only) */
  defaultSubject: text('default_subject'),
  active: boolean('active').notNull().default(true),
  ...utils.lifecycle(),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
}, (table) => ({
  tenantIdx: utils.tenantIdx(table),
  slugUnique: uniqueIndex('idx_ai_draft_templates_slug')
    .on(table.tenantId, table.slug)
    .where(sql`deleted_at IS NULL`),
  kindIdx: index('idx_ai_draft_templates_kind').on(table.tenantId, table.kind, table.active),

  drz2255_idx_ai_draft_templates_created_by: index('idx_ai_draft_templates_created_by').on(table.createdBy),
  drz2255_idx_ai_draft_templates_updated_by: index('idx_ai_draft_templates_updated_by').on(table.updatedBy),}));

// ── 4. LEAD SCORING RULES ───────────────────────────
// Per-tenant rules that drive the AI lead scoring engine.
// Each rule has a factor (e.g. 'Company Size'), a weight (-100 to 100),
// and a condition (e.g. 'revenue > 1M').
export const leadScoringRules = pgTable('lead_scoring_rules', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  // ── Rule-engine columns created by hand-written migrations (#2255 audit) ──
  /** Human-readable rule name */
  name: text('name').notNull(),
  /** Field the rule inspects (lead attribute) */
  field: text('field').notNull(),
  /** Comparison operator (eq, gt, contains, ...) */
  operator: text('operator').notNull(),
  /** Comparison value (stringified) */
  value: text('value'),
  /** Points awarded when the rule matches */
  score: integer('score').notNull().default(0),
  /** Per-rule enable flag (distinct from the `active` UI flag) */
  isActive: boolean('is_active').notNull().default(true),
  /** Human-readable factor name, e.g. 'Role matches persona' */
  factor: text('factor').notNull(),
  /** Importance: positive = bonus, negative = penalty. Typically -100 to 100. */
  weight: integer('weight').notNull().default(10),
  /** Optional machine-readable condition or prompt hint */
  condition: text('condition'),
  /** Order in the settings UI */
  sortOrder: integer('sort_order').notNull().default(0),
  active: boolean('active').notNull().default(true),
  ...utils.lifecycle(),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
  deletedBy: uuid('deleted_by').references(() => users.id, { onDelete: 'set null' }),
}, (table) => ({
    deletedByFk2261Idx: index("lead_scoring_rules_deleted_by_fk_idx").on(table.deletedBy),
  tenantIdx: utils.tenantIdx(table),
  activeIdx: utils.activeIdx(table),

  drz2255_idx_lead_scoring_rules_created_by: index('idx_lead_scoring_rules_created_by').on(table.createdBy),
  drz2255_idx_lead_scoring_rules_updated_by: index('idx_lead_scoring_rules_updated_by').on(table.updatedBy),}));

// ── 5. AT-RISK RULES ────────────────────────────────
// Per-tenant rules for flagging deals as 'at risk'.
// Flagged deals are shown in /tenant/ai/at-risk.
export const atRiskRules = pgTable('at_risk_rules', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  /** 
   * Deal stage this rule applies to. 
   * If null, it's a global rule (fallback).
   */
  stageId: uuid('stage_id'),
  /** 
   * Flag if no activity for X days. 
   * Activity = notes, emails, calls, meetings, or field updates.
   */
  maxDaysIdle: integer('max_days_idle').notNull().default(14),
  /** 
   * Flag if deal has been in this stage for longer than X days,
   * regardless of activity. Useful for 'Negotiation' or 'Contract' stages.
   */
  maxDaysInStage: integer('max_days_in_stage'),
  /** 
   * Flag if sentiment score falls below X (0-100).
   * Sentiment is extracted from the latest email reply using AI.
   */
  sentimentThreshold: integer('sentiment_threshold').default(30),
  /** Optional custom notes for why this stage has these rules */
  description: text('description'),
  active: boolean('active').notNull().default(true),
  metadata: utils.metadata(),
  ...utils.lifecycle(),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
}, (table) => ({
  tenantIdx: utils.tenantIdx(table),
  stageIdx: index('idx_at_risk_rules_stage').on(table.tenantId, table.stageId),
  activeIdx: utils.activeIdx(table),

  drz2255_idx_at_risk_rules_created_by: index('idx_at_risk_rules_created_by').on(table.createdBy),
  drz2255_idx_at_risk_rules_updated_by: index('idx_at_risk_rules_updated_by').on(table.updatedBy),}));

// ── 6. TENANT AI CREDITS ─────────────────────────────
// Per-tenant credit balance for centralized AI usage.
// Super admin allocates tokens; tenants consume from this pool.
// Two offering types:
//   - Centralized: Super admin allocates credits, users consume from pool
//   - Personal: Users add their own API keys, tracked separately
export const tenantAiCredits = pgTable('tenant_ai_credits', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  /** Total tokens allocated this billing period */
  allocatedTokens: bigint('allocated_tokens', { mode: 'number' }).notNull().default(0),
  /** Tokens consumed this billing period */
  usedTokens: bigint('used_tokens', { mode: 'number' }).notNull().default(0),
  /** Cost in cents (1/100 of USD) for this period */
  allocatedCostCents: bigint('allocated_cost_cents', { mode: 'number' }).notNull().default(0),
  usedCostCents: bigint('used_cost_cents', { mode: 'number' }).notNull().default(0),
  /** Billing period identifier (YYYY-MM) */
  billingPeriod: text('billing_period').notNull(),
  /** Hard cap: block AI calls when balance exhausted */
  hardCapEnabled: boolean('hard_cap_enabled').notNull().default(true),
  /** Soft cap: warn at threshold (default 80%) */
  softCapPct: integer('soft_cap_pct').default(80),
  /** Status: active, exhausted, suspended */
  status: text('status').notNull().default('active'),
  /** Notes from super admin allocation */
  allocationNotes: text('allocation_notes'),
  setBy: uuid('set_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: utils.createdAt(),
  // live `tenant_ai_credits.updated_at` is NOT NULL with a now() default (#4267);
  // declare it so generated types match the DB. utils.updatedAt() is nullable.
  updatedAt: utils.updatedAt().notNull(),
  deletedAt: utils.deletedAt(),
  allocatedBy: uuid('allocated_by').references(() => users.id, { onDelete: 'set null' }),
}, (table) => ({
  tenantIdx: utils.tenantIdx(table),
  statusIdx: index('idx_tenant_ai_credits_status').on(table.status),

  drz2255_tenant_ai_credits_tenant_id_billing_period_key: uniqueIndex('tenant_ai_credits_tenant_id_billing_period_key').on(table.tenantId, table.billingPeriod),
  drz2255_idx_tenant_ai_credits_allocated_by: index('idx_tenant_ai_credits_allocated_by').on(table.allocatedBy),
  drz2255_idx_tenant_ai_credits_set_by: index('idx_tenant_ai_credits_set_by').on(table.setBy),}));

// ── 7. AI CREDITS LEDGER ─────────────────────────────
// Per-call credit deduction log. Written after every successful AI call
// when using centralized credits. Enables:
//   - Per-tenant usage breakdown
//   - Per-user usage breakdown
//   - Per-action (draft/scoring/summarize) breakdown
//   - Audit trail for credit consumption
export const aiCreditsLedger = pgTable('ai_credits_ledger', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
  /** Which AI action consumed credits */
  action: text('action').notNull(),
  /** Provider used */
  provider: text('provider').notNull(),
  /** Model used */
  model: text('model'),
  /** Tokens consumed */
  tokensIn: integer('tokens_in').notNull().default(0),
  tokensOut: integer('tokens_out').notNull().default(0),
  tokensUsed: integer('tokens_used').notNull().default(0),
  /** Cost in 1/100ths of a cent */
  costCents: bigint('cost_cents', { mode: 'number' }).notNull().default(0),
  /** Running balance after this deduction */
  balanceAfterTokens: bigint('balance_after_tokens', { mode: 'number' }),
  balanceAfterCostCents: bigint('balance_after_cost_cents', { mode: 'number' }),
  /** Reference to ai_activity row */
  activityId: uuid('activity_id'),
  /** Billing period */
  billingPeriod: text('billing_period').notNull(),
  createdAt: utils.createdAt(),
}, (table) => ({
  tenantIdx: index('idx_ai_credits_ledger_tenant').on(table.tenantId, table.createdAt),
  userIdx: index('idx_ai_credits_ledger_user').on(table.tenantId, table.userId, table.createdAt),
  periodIdx: index('idx_ai_credits_ledger_period').on(table.tenantId, table.billingPeriod),
  activityIdx: index('idx_ai_credits_ledger_activity').on(table.activityId),
}));

// ── 8. AI PROVIDER CENTRALIZED FLAG ──────────────────
// Extension to ai_provider_secrets: when isCentralized = true,
// the provider uses the tenant's centralized credit pool instead
// of a personal API key. The key still needs to exist (system key),
// but usage is deducted from the tenant's credit balance.
// This is added as a column to ai_provider_secrets (see migration).

// ── 9. AI PROVIDERS CATALOG + TENANT AI CREDENTIALS ──
// Declared retroactively for the #2255 schema↔DB drift audit: both tables
// have been live since migration 0013_workflow_foundation.sql but were
// never mirrored into drizzle/schema. Column types/nullability/defaults
// below were introspected from the live DB, not guessed.

/** Platform-wide catalog of AI providers (no tenant_id — super-admin owned). */
export const aiProviders = pgTable('ai_providers', {
  id: utils.pk(),
  providerKey: text('provider_key').notNull(),
  displayName: text('display_name').notNull(),
  defaultBaseUrl: text('default_base_url'),
  enabled: boolean('enabled').notNull().default(true),
  supportsStreaming: boolean('supports_streaming').notNull().default(true),
  /** If FALSE, every tenant must BYO key and go through approval. */
  allowPlatformKey: boolean('allow_platform_key').notNull().default(false),
  rateLimits: jsonb('rate_limits').$type<Record<string, unknown>>().notNull().default({}),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
  ...utils.audit(),
}, (table) => ({
    createdByFk2261Idx: index("ai_providers_created_by_fk_idx").on(table.createdBy),
    deletedByFk2261Idx: index("ai_providers_deleted_by_fk_idx").on(table.deletedBy),
    updatedByFk2261Idx: index("ai_providers_updated_by_fk_idx").on(table.updatedBy),
  activeIdx: utils.activeIdx(table),
  metadataGinIdx: utils.metadataIdx(table),
  enabledIdx: index('idx_ai_providers_enabled').on(table.enabled),
  providerKeyUq: uniqueIndex('uniq_ai_providers_provider_key').on(table.providerKey),
}));

/** Per-tenant, per-provider BYO credentials pending super-admin approval. */
export const tenantAiCredentials = pgTable('tenant_ai_credentials', {
  id: utils.pk(),
  tenantId: utils.tenantId(),
  providerId: uuid('provider_id').notNull().references(() => aiProviders.id, { onDelete: 'cascade' }),
  model: text('model').notNull(),
  /** AES-GCM encrypted key. Decrypted only inside the gateway (lib/crypto/secrets.ts). */
  encryptedApiKey: text('encrypted_api_key').notNull(),
  baseUrlOverride: text('base_url_override'),
  status: text('status').notNull().default('pending'),
  decisionReason: text('decision_reason'),
  approvedBy: uuid('approved_by').references(() => users.id, { onDelete: 'set null' }),
  approvedAt: timestamp('approved_at', { withTimezone: true }),
  /** JSON array of provider_keys in priority order (gateway failover chain). */
  fallbackChain: jsonb('fallback_chain').$type<unknown[]>().notNull().default([]),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  callCount: integer('call_count').notNull().default(0),
  errorCount: integer('error_count').notNull().default(0),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
  ...utils.audit(),
}, (table) => ({
    createdByFk2261Idx: index("tenant_ai_credentials_created_by_fk_idx").on(table.createdBy),
    deletedByFk2261Idx: index("tenant_ai_credentials_deleted_by_fk_idx").on(table.deletedBy),
    updatedByFk2261Idx: index("tenant_ai_credentials_updated_by_fk_idx").on(table.updatedBy),
  tenantIdx: utils.tenantIdx(table),
  activeIdx: utils.activeIdx(table),
  metadataGinIdx: utils.metadataIdx(table),
  providerIdx: index('idx_tenant_ai_credentials_provider').on(table.providerId),
  tenantStatusIdx: index('idx_tenant_ai_credentials_tenant_status').on(table.tenantId, table.status),
  activeCredUq: uniqueIndex('uniq_tenant_ai_credential_active').on(table.tenantId, table.providerId, table.status),
}));
