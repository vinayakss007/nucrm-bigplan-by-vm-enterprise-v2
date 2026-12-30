/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #5308 (batch rest-1): request-body schemas for routes that used to read
 * `readJsonBody` straight into the handler. Each schema mirrors what its
 * handler reads: the same keys and the same optional/required split. The
 * settings routes (localization, login-policy, picklists, user-defaults)
 * keep their own range and vocabulary checks, which carry field-specific
 * messages; the schemas here pin the shapes and primitive types those checks
 * assume, so a wrong type is a 400 instead of a 500 or a coerced value.
 */
import { z } from 'zod';
import { uuidIdSchema } from '@/lib/validation/uuid';

const expectedUpdatedAt = z.string().max(64).optional().nullable();
/** A number the handler coerces with `Number(...)`: the settings forms send numbers, older clients strings. */
const numberish = z.union([z.number(), z.string().trim().max(20)]).optional().nullable();

// ── system/feature-flags POST ──
export const featureFlagBodySchema = z.object({
  key: z.string().trim().min(1, 'key is required').max(100),
  enabled: z.boolean({ message: 'enabled must be a boolean' }),
  rolloutPercentage: z.number().min(0).max(100).optional().nullable(),
  targetTenants: z.array(z.string().max(100)).max(1000).optional().nullable(),
  targetUsers: z.array(z.string().max(100)).max(1000).optional().nullable(),
  description: z.string().max(500).optional().nullable(),
});

// ── admin/ai-auto-followup PATCH ──
export const aiAutoFollowupBodySchema = z.object({
  autoAiEnabled: z.boolean({ message: 'autoAiEnabled boolean required' }),
  expectedUpdatedAt,
});

// ── admin/ai-templates/[id] PATCH (the handler trims and truncates each field) ──
export const aiTemplateUpdateBodySchema = z.object({
  name: z.string().max(1000).optional(),
  description: z.string().max(5000).optional(),
  kind: z.enum(['email', 'note', 'reply', 'call_prep']).optional(),
  // Stored comma-joined; the handler also accepts a pre-joined string.
  entity_types: z.union([z.array(z.string().max(50)).max(20), z.string().max(500)]).optional(),
  system_prompt: z.string().max(20000).optional(),
  user_prompt: z.string().max(20000).optional(),
  tone: z.string().max(200).optional(),
  default_subject: z.string().max(1000).optional(),
  active: z.boolean().optional(),
  expectedUpdatedAt,
});

// ── admin/bulk-transfer POST ──
export const BULK_TRANSFER_RESOURCES = ['leads', 'contacts', 'deals', 'tasks', 'tickets'] as const;
export const bulkTransferBodySchema = z.object({
  from_user_id: uuidIdSchema,
  to_user_id: uuidIdSchema,
  // The form sends '' for "no team".
  to_team_id: uuidIdSchema.or(z.literal('')).optional().nullable(),
  resources: z.array(z.enum(BULK_TRANSFER_RESOURCES)).min(1, 'pick at least one resource type').max(BULK_TRANSFER_RESOURCES.length),
  only_open: z.boolean().optional(),
});

// ── admin/lead-scoring/[id] PATCH (the handler trims and truncates the strings) ──
export const leadScoringRuleUpdateBodySchema = z.object({
  factor: z.string().max(2000).optional(),
  weight: z.number().int().min(-1000).max(1000).optional(),
  condition: z.string().max(5000).optional(),
  active: z.boolean().optional(),
  expectedUpdatedAt,
  _updated_at: expectedUpdatedAt,
});

// ── admin/localization PATCH ──
const optionalString = (max: number) => z.string().max(max).optional().nullable();
export const localizationBodySchema = z.object({
  localization: z.object({
    timezone: optionalString(100),
    currency: optionalString(3),
    fiscal_year_start_month: numberish,
    week_start: optionalString(20),
    weekend_days: z.array(z.string().max(20)).max(7).optional().nullable(),
    number_format: optionalString(20),
    business_hours: z.object({
      enabled: z.boolean().optional().nullable(),
      start_time: optionalString(5),
      end_time: optionalString(5),
      working_days: z.array(z.string().max(20)).max(7).optional().nullable(),
    }).optional(),
    holidays: z.array(z.object({
      date: z.string().max(10),
      name: z.string().max(200),
    })).max(200).optional(),
  }, { message: 'localization object required' }),
  expectedUpdatedAt,
});

// ── admin/login-policy PATCH ──
const domainList = z.array(z.string().max(253)).max(500).optional().nullable();
export const loginPolicyBodySchema = z.object({
  login_policy: z.object({
    password: z.object({
      min_length: numberish,
      require_uppercase: z.boolean().optional().nullable(),
      require_number: z.boolean().optional().nullable(),
      require_symbol: z.boolean().optional().nullable(),
      max_age_days: numberish,
      prevent_reuse_count: numberish,
    }).optional().nullable(),
    two_factor: z.object({
      enforcement: optionalString(20),
      grace_period_days: numberish,
    }).optional().nullable(),
    session: z.object({
      idle_timeout_minutes: numberish,
      max_lifetime_hours: numberish,
      max_concurrent: numberish,
    }).optional().nullable(),
    network: z.object({
      ip_allowlist_enabled: z.boolean().optional().nullable(),
      ip_allowlist: z.array(z.string().max(64)).max(1000).optional().nullable(),
    }).optional().nullable(),
    login: z.object({
      allow_self_signup: z.boolean().optional().nullable(),
      allowed_email_domains: domainList,
      blocked_email_domains: domainList,
    }).optional().nullable(),
  }, { message: 'login_policy object required' }),
  expectedUpdatedAt,
  _updated_at: expectedUpdatedAt,
});

// ── admin/picklists PATCH ──
// Category names are validated by the handler's CATEGORIES list; any other key is ignored there.
const picklistEntrySchema = z.object({
  value: z.union([z.string().max(200), z.number()]),
  label: z.string().max(200),
  color: z.string().max(7).optional().nullable(),
});
export const picklistsBodySchema = z.object({
  picklists: z.record(z.string().max(64), z.array(picklistEntrySchema).max(100)),
  expectedUpdatedAt,
  _updated_at: expectedUpdatedAt,
});

// ── admin/user-defaults PATCH ──
// Values are checked against the handler's VALID lists; the schema pins the primitive types.
const enumish = z.string().max(100).optional().nullable();
const flag = z.boolean().optional().nullable();
export const userDefaultsBodySchema = z.object({
  user_defaults: z.object({
    theme: enumish, font_size: enumish, ui_density: enumish, accent_color: enumish,
    sidebar_default: enumish, date_format: enumish, time_format: enumish, week_start: enumish,
    default_landing: enumish, default_record_view: enumish, confirm_destructive: enumish,
    default_calendar_view: enumish, email_tracking_default: enumish,
    online_status_visible: enumish, activity_visible_to: enumish,
    default_page_size: numberish, default_meeting_duration: numberish,
    reduce_motion: flag, high_contrast: flag, show_avatars: flag, links_open_new_tab: flag,
    keyboard_shortcuts_enabled: flag, sticky_filters: flag, show_tips: flag,
    autosave_drafts: flag, show_keyboard_hints: flag, auto_cc_self: flag,
    locale: z.string().max(10).optional().nullable(),
    email_signature: z.string().max(5000, 'email_signature too long (max 5000)').optional().nullable(),
  }, { message: 'user_defaults object required' }),
  clear_keys: z.array(z.string().max(64)).max(100).optional(),
  expectedUpdatedAt,
});

// ── ai/activity PATCH ──
export const aiActivityFeedbackBodySchema = z.object({
  id: uuidIdSchema,
  accepted: z.boolean({ message: 'accepted (boolean) required' }),
  // Refused by the handler with its own message: ai_activity has no updated_at.
  expectedUpdatedAt,
});

// ── ai/draft POST ──
export const aiDraftBodySchema = z.object({
  entity_type: z.enum(['contact', 'deal', 'company', 'lead', 'ticket'], {
    message: 'entity_type must be contact, deal, company, lead or ticket',
  }),
  entity_id: uuidIdSchema,
  template_id: uuidIdSchema.optional().nullable(),
  template_slug: z.string().max(100).optional().nullable(),
  // The handler keeps the first 500 characters.
  custom_instructions: z.string().max(10000).optional().nullable(),
});

// ── ai/email-draft POST ──
export const aiEmailDraftBodySchema = z.object({
  contact_id: uuidIdSchema.optional(),
  deal_id: uuidIdSchema.optional(),
  // Unknown purposes become "a <purpose> email" in the prompt, so it stays short and plain.
  purpose: z.string().trim().min(1, 'purpose is required').max(60).regex(/^[a-zA-Z0-9_ -]+$/, 'purpose must be a word or phrase'),
  tone: z.string().trim().min(1).max(40).regex(/^[a-zA-Z -]+$/, 'tone must be a word or phrase').optional(),
  length: z.string().max(20).optional(),
  // The handler keeps the first 500 characters.
  custom_instructions: z.string().max(10000).optional(),
}).refine((b) => b.contact_id || b.deal_id, { message: 'contact_id or deal_id is required', path: ['contact_id'] });
