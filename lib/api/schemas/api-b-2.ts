/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #5308 (batch api-b-2): request-body schemas for tenant routes that used to
 * read `readJsonBody` straight into the handler. Each schema mirrors what its
 * handler reads: the same keys, the same optional/required split, and the DB
 * CHECK / length limits of the columns the values land in.
 */
import { z } from 'zod';
import { uuidIdSchema } from '@/lib/validation/uuid';

// ── industry-templates POST ──
export const industryTemplateApplyBodySchema = z.object({
  // A product_templates id or slug; resolveTemplate accepts either.
  templateId: z.string().trim().min(1).max(100),
});

// ── integrations/[id] PATCH ──
export const integrationToggleBodySchema = z.object({
  is_active: z.boolean(),
  expectedUpdatedAt: z.string().max(64).optional().nullable(),
});

// ── integrations/telegram/test POST ──
export const telegramTestBodySchema = z.object({
  // Interpolated into the api.telegram.org path, so held to the bot-token shape.
  bot_token: z.string().trim().regex(/^\d{1,20}:[A-Za-z0-9_-]{20,100}$/, 'bot_token is not a Telegram bot token'),
  // A numeric chat id (negative for groups) or an @channel name.
  chat_id: z.union([z.number().int(), z.string().trim().min(1).max(100)]),
});

// ── invoices/[id]/send POST (the body is optional) ──
export const invoiceSendBodySchema = z.object({
  to_email: z.string().trim().email().max(320).optional().nullable().or(z.literal('')),
  message: z.string().max(5000).optional().nullable(),
});

// ── jobs/dead-letter PATCH ──
export const deadLetterActionBodySchema = z.object({
  id: uuidIdSchema,
  action: z.enum(['retry', 'resolve', 'delete']),
  resolution: z.string().trim().max(2000).optional().nullable(),
  expectedUpdatedAt: z.string().max(64).optional().nullable(),
});

// ── kb/articles/[id] PATCH + POST (feedback) ──
const KB_ARTICLE_STATUSES = ['draft', 'published', 'archived', 'review', 'needs_review'] as const;
export const kbArticleUpdateBodySchema = z.object({
  title: z.string().trim().max(255).optional(),
  content: z.string().max(100000).optional(),
  excerpt: z.string().max(5000).optional().nullable(),
  status: z.enum(KB_ARTICLE_STATUSES).optional(),
  // The edit modal sends '' for "Uncategorized"; that clears the category.
  category_id: uuidIdSchema.nullable().or(z.literal('').transform(() => null)).optional(),
  tags: z.array(z.string().trim().max(100)).max(50).optional(),
  slug: z.string().trim().max(255).optional(),
  expectedUpdatedAt: z.string().max(64).optional().nullable(),
});

export const kbArticleFeedbackBodySchema = z.object({
  action: z.enum(['helpful', 'not_helpful']),
});

// ── kb/categories/[id] PATCH ──
export const kbCategoryUpdateBodySchema = z.object({
  name: z.string().trim().max(100).optional(),
  description: z.string().trim().max(500).optional().nullable(),
  icon: z.string().trim().max(50).optional(),
  order: z.coerce.number().int().min(0).optional(),
  slug: z.string().trim().max(100).optional(),
  expectedUpdatedAt: z.string().max(64).optional().nullable(),
});

// ── lead-warming/campaigns POST and campaigns/[id] PATCH ──
export const LEAD_WARMING_CAMPAIGN_STATUSES = ['active', 'paused', 'draft', 'archived'] as const; // chk_lead_warming_campaigns_status
export const LEAD_WARMING_TONES = ['warm_professional', 'casual_friendly', 'formal', 'festive'] as const;

const leadWarmingCampaignFields = {
  description: z.string().max(2000).optional().nullable(),
  // Free-form audience filter stored as jsonb; lib/lead-warming/engine.ts reads `leadStatus`.
  target_filter: z.record(z.string().max(64), z.unknown()).optional().nullable(),
  event_ids: z.array(uuidIdSchema).max(200).optional().nullable(),
  include_birthdays: z.boolean().optional(),
  include_anniversaries: z.boolean().optional(),
  enable_email: z.boolean().optional(),
  enable_whatsapp: z.boolean().optional(),
  enable_sms: z.boolean().optional(),
  ai_generate_messages: z.boolean().optional(),
  ai_tone: z.enum(LEAD_WARMING_TONES).optional(),
  ai_language: z.string().trim().min(1).max(10).optional(),
  ai_analyze_replies: z.boolean().optional(),
  auto_respond_to_positive: z.boolean().optional(),
  notify_on_positive_intent: z.boolean().optional(),
  max_messages_per_contact_per_month: z.number().int().min(0).max(100).optional(),
  cooldown_days: z.number().int().min(0).max(365).optional(),
};

export const leadWarmingCampaignCreateBodySchema = z.object({
  name: z.string().trim().min(1, 'Campaign name is required').max(200),
  ...leadWarmingCampaignFields,
});

export const leadWarmingCampaignUpdateBodySchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  status: z.enum(LEAD_WARMING_CAMPAIGN_STATUSES).optional(),
  ...leadWarmingCampaignFields,
  expectedUpdatedAt: z.string().max(64).optional().nullable(),
});

// ── lead-warming/events POST ──
const isoDateString = z.string().trim().min(1).max(40)
  .refine((v) => !Number.isNaN(Date.parse(v)), 'must be a valid date');

export const leadWarmingEventCreateBodySchema = z.object({
  name: z.string().trim().min(1, 'Event name is required').max(200),
  description: z.string().max(2000).optional().nullable(),
  // chk_lead_warming_events_event_type / _recurrence; '' falls back to the default.
  event_type: z.enum(['festival', 'holiday', 'season', 'custom', 'birthday', 'anniversary']).or(z.literal('')).optional().nullable(),
  recurrence: z.enum(['yearly', 'monthly', 'once', 'contact_specific']).or(z.literal('')).optional().nullable(),
  event_month: z.number().int().min(1).max(12),
  event_day: z.number().int().min(1).max(31),
  event_date: isoDateString.optional().nullable().or(z.literal('')),
  send_days_before: z.number().int().min(0).max(365).optional().nullable(),
  send_hour: z.number().int().min(0).max(23).optional().nullable(),
  channels: z.array(z.enum(['email', 'whatsapp', 'sms'])).min(1).max(3).optional().nullable(),
  default_email_subject: z.string().max(500).optional().nullable(),
  default_email_body: z.string().max(50000).optional().nullable(),
  default_whatsapp_template: z.string().max(5000).optional().nullable(),
  ai_prompt_hint: z.string().max(2000).optional().nullable(),
  region: z.string().trim().max(50).optional().nullable(),
});

// ── lead-warming/replies POST ──
export const leadWarmingReplyBodySchema = z.object({
  message_id: uuidIdSchema,
  reply_content: z.string().trim().min(1).max(20000),
  channel: z.enum(['email', 'whatsapp', 'sms']).or(z.literal('')).optional().nullable(),
});

// ── leads/bulk POST ──
export const LEADS_BULK_ACTIONS = [
  'status', 'assign', 'tag', 'delete', 'convert', 'update_field',
  'archive', 'restore', 'add_to_segment', 'add_to_sequence',
] as const;

export const leadsBulkBodySchema = z.object({
  action: z.enum(LEADS_BULK_ACTIONS),
  lead_ids: z.array(uuidIdSchema).min(1, 'lead_ids array required'),
  payload: z.object({
    // The handler checks the value against the lead status list itself.
    lead_status: z.string().max(50).optional(),
    assigned_to: uuidIdSchema.optional(),
    tag: z.string().max(100).optional(),
    // Lands in a jsonb path literal, so held to the custom-field key shape (admin.ts fieldKey).
    field_key: z.string().regex(/^[a-zA-Z0-9_]+$/, 'field_key must be alphanumeric (underscores allowed)').max(100).optional(),
    field_value: z.unknown().optional(),
    segment_id: uuidIdSchema.optional(),
    sequence_id: uuidIdSchema.optional(),
  }).optional().default({}),
});
