/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { z } from 'zod';
import { urlField } from './common';

// ── Profile update schema ──
export const updateProfileSchema = z.object({
  first_name: z.string().trim().max(100).nullable().optional(),
  last_name: z.string().trim().max(100).nullable().optional(),
  email: z.string().email().max(255).optional(),
  // Required with an email change on a password account (lib/auth/email-change.ts).
  current_password: z.string().min(1).max(1024).optional(),
  phone: z.string().trim().max(20).nullable().optional(),
  avatar_url: urlField,
  timezone: z.string().trim().max(50).nullable().optional(),
  language: z.string().trim().max(10).nullable().optional(),
});

// ── Telegram Settings schema ──
export const updateTelegramSchema = z.object({
  telegram_bot_token: z.string().trim().max(200).optional().nullable(),
  telegram_chat_id: z.string().trim().max(100).optional().nullable(),
  telegram_enabled: z.boolean().optional(),
  telegram_notify_login: z.boolean().optional(),
  telegram_notify_signup: z.boolean().optional(),
  telegram_notify_password_change: z.boolean().optional(),
  telegram_notify_2fa_change: z.boolean().optional(),
  telegram_notify_security_alerts: z.boolean().optional(),
  action: z.enum(['test']).optional(),
});

// ── Notification preference schemas ──
export const updateNotificationPrefsSchema = z.object({
  email_notifications: z.boolean().optional(),
  push_notifications: z.boolean().optional(),
  notification_frequency: z.enum(['instant', 'hourly', 'daily', 'weekly']).optional(),
  notify_on_contact_created: z.boolean().optional(),
  notify_on_deal_won: z.boolean().optional(),
  notify_on_ticket_created: z.boolean().optional(),
  notify_on_task_due: z.boolean().optional(),
});

// ── Preferences patch schema ──
/**
 * PATCH /api/user/preferences (#5308). The accepted vocabulary for every
 * enumerated preference; the route used to keep this list (`VALID`) and
 * hand-check each key, so the schema here is the one definition.
 */
export const PREFERENCE_VALUES = {
  // Appearance
  theme:           ['light', 'dark', 'system'],
  font_size:       ['small', 'normal', 'large', 'xl'],
  ui_density:      ['compact', 'cozy', 'comfy'],
  accent_color:    ['brand', 'violet', 'indigo', 'blue', 'cyan', 'emerald', 'amber', 'rose', 'slate'],
  sidebar_default: ['expanded', 'collapsed'],

  // Date / time / numbers
  date_format:     ['MM/DD/YYYY', 'DD/MM/YYYY', 'YYYY-MM-DD'],
  time_format:     ['12h', '24h'],
  week_start:      ['sunday', 'monday'],

  // Productivity
  default_landing: [
    '/tenant/dashboard', '/tenant/leads', '/tenant/contacts',
    '/tenant/deals',     '/tenant/tasks', '/tenant/calendar',
    '/tenant/tickets',
  ],
  default_record_view: ['list', 'kanban', 'calendar', 'card'],
  confirm_destructive: ['always', 'danger_only', 'never'],
  default_calendar_view: ['day', 'week', 'month', 'agenda'],

  // Communication
  email_tracking_default: ['on', 'off', 'ask'],

  // Privacy
  online_status_visible: ['everyone', 'team', 'nobody'],
  activity_visible_to:   ['everyone', 'team', 'managers', 'nobody'],
} as const;

export const PREFERENCE_NUMBER_VALUES = {
  default_page_size:        [10, 25, 50, 100],
  default_meeting_duration: [15, 30, 45, 60, 90],
} as const;

const oneOf = <K extends keyof typeof PREFERENCE_VALUES>(k: K) =>
  z.enum(PREFERENCE_VALUES[k], { message: `${k} must be one of ${PREFERENCE_VALUES[k].join(', ')}` }).optional();

/** The route coerced these with `Number(...)`, so "25" stays as accepted as 25. */
const numberOneOf = (k: keyof typeof PREFERENCE_NUMBER_VALUES) => {
  const list: readonly number[] = PREFERENCE_NUMBER_VALUES[k];
  return z.union([z.number(), z.string().max(20)])
    .refine((v) => list.includes(Number(v)), { message: `${k} must be one of ${list.join(', ')}` })
    .transform(Number)
    .optional();
};

/** Stored as `value === true`, so null keeps meaning "off". */
const flag = z.boolean().nullable().optional();
const PIPELINE_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const preferencesPatchSchema = z.object({
  locale: z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/, 'locale must be like "en" or "en-US"').optional(),
  theme: oneOf('theme'),
  font_size: oneOf('font_size'),
  ui_density: oneOf('ui_density'),
  accent_color: oneOf('accent_color'),
  sidebar_default: oneOf('sidebar_default'),
  date_format: oneOf('date_format'),
  time_format: oneOf('time_format'),
  week_start: oneOf('week_start'),
  default_landing: oneOf('default_landing'),
  default_record_view: oneOf('default_record_view'),
  default_page_size: numberOneOf('default_page_size'),
  confirm_destructive: oneOf('confirm_destructive'),
  default_calendar_view: oneOf('default_calendar_view'),
  email_tracking_default: oneOf('email_tracking_default'),
  default_meeting_duration: numberOneOf('default_meeting_duration'),
  online_status_visible: oneOf('online_status_visible'),
  activity_visible_to: oneOf('activity_visible_to'),
  reduce_motion: flag,
  high_contrast: flag,
  show_avatars: flag,
  links_open_new_tab: flag,
  keyboard_shortcuts_enabled: flag,
  sticky_filters: flag,
  show_tips: flag,
  autosave_drafts: flag,
  show_keyboard_hints: flag,
  auto_cc_self: flag,
  // null was accepted and ignored by the route; it still is.
  email_signature: z.string().max(5000, 'email_signature too long (max 5000)').nullable().optional(),
  // #4771: '' clears it back to the default pipeline.
  deals_pipeline_id: z.union([z.literal(''), z.string().regex(PIPELINE_ID_RE)], {
    message: 'deals_pipeline_id must be a UUID',
  }).optional(),
  // The route keeps only '/tenant/' hrefs, trims and caps them; the schema
  // pins the shape so a non-string entry is a 400 (null is still ignored).
  hidden_nav_items: z.array(z.string().max(1000)).max(1000).nullable().optional(),
  expectedUpdatedAt: z.string().max(64).nullable().optional(),
  _updated_at: z.string().max(64).nullable().optional(),
});

// ── Type exports ──
export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;
export type UpdateTelegramInput = z.infer<typeof updateTelegramSchema>;
export type PreferencesPatchInput = z.infer<typeof preferencesPatchSchema>;
