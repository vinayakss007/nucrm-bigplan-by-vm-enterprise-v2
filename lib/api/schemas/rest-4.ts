/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #5308 (batch rest-4): request-body schemas for tenant routes that used to
 * read `readJsonBody` straight into the handler. Each schema mirrors what its
 * handler reads: the same keys, the same optional/required split, and the
 * column types and limits the values land in. Vocabulary and bulk-size checks
 * that carry their own messages stay in the handlers.
 */
import { z } from 'zod';
import { uuidIdSchema } from '@/lib/validation/uuid';

const expectedUpdatedAt = z.string().max(64).optional().nullable();
const dateString = z.string().trim().max(40).refine((v) => !Number.isNaN(Date.parse(v)), 'must be a valid date');
/** A free-form jsonb object (the DB caps these at 64 KB with jsonb_size_bytes CHECKs). */
const jsonObject = z.record(z.string().max(200), z.unknown());
/** Custom-field keys land in a jsonb path literal, so they keep the admin.ts fieldKey shape. */
const fieldKey = z.string().regex(/^[a-zA-Z0-9_]+$/, 'field_key must be alphanumeric (underscores allowed)').max(100);
/** The selectAll list filters; ids are required unless selectAll (checked by the handler with MAX_BULK). */
const bulkIds = z.array(uuidIdSchema).max(10000).optional().default([]);

// ── subscriptions/[id] PUT ──
export const subscriptionUpdateBodySchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  planName: z.string().max(200).optional().nullable(),
  status: z.string().trim().min(1).max(50).optional(),
  // Parsed by the handler (parseFloat) with its own message.
  amount: z.union([z.number(), z.string().trim().max(32)]).optional(),
  billingFrequency: z.string().trim().min(1).max(50).optional(),
  autoRenew: z.boolean().optional().nullable(),
  currentPeriodEnd: dateString.optional().nullable(),
  // cancelled_at is a timestamp column; drizzle needs a Date, not the wire string.
  cancelledAt: dateString.transform((v) => new Date(v)).optional().nullable(),
  expectedUpdatedAt,
  _updated_at: expectedUpdatedAt,
});

// ── tasks/bulk POST ──
export const tasksBulkBodySchema = z.object({
  action: z.enum(['assign', 'priority', 'complete', 'reopen', 'due', 'delete', 'update_field', 'archive', 'restore', 'add_to_segment']),
  task_ids: bulkIds,
  selectAll: z.boolean().optional(),
  filters: z.object({
    q: z.string().max(200).optional(),
    status: z.string().max(50).optional(),
    assigned_to: uuidIdSchema.or(z.literal('')).optional(),
    priority: z.string().max(50).optional(),
  }).optional(),
  payload: z.object({
    assigned_to: uuidIdSchema.optional(),
    // Checked against PRIORITIES by the handler.
    priority: z.string().max(50).optional(),
    due_date: dateString.optional().nullable().or(z.literal('')),
    field_key: fieldKey.optional(),
    field_value: z.unknown().optional(),
    segment_id: uuidIdSchema.optional(),
  }).optional().default({}),
});

// ── teams/[id]/members POST and teams/[id] PATCH ──
export const teamMemberAddBodySchema = z.object({
  userId: uuidIdSchema,
  // Anything but 'manager' is stored as 'member', as before.
  role: z.string().max(50).optional().nullable(),
});
export const teamUpdateBodySchema = z.object({
  name: z.string().max(200).optional(),
  description: z.string().max(2000).optional().nullable(),
  // '' clears the manager.
  managerId: uuidIdSchema.or(z.literal('')).optional().nullable(),
  isActive: z.boolean().optional(),
  expectedUpdatedAt,
});

// ── tickets/[id]/replies POST ──
export const ticketReplyBodySchema = z.object({
  body: z.string().trim().min(1, 'Body is required').max(100000),
  is_internal: z.boolean().optional(),
});

// ── tickets/bulk POST ──
export const ticketsBulkBodySchema = z.object({
  action: z.enum(['assign', 'status', 'priority', 'delete']),
  ticket_ids: bulkIds,
  selectAll: z.boolean().optional(),
  filters: z.object({
    q: z.string().max(200).optional(),
    status: z.string().max(50).optional(),
  }).optional(),
  payload: z.object({
    user_id: uuidIdSchema.optional(),
    // Checked against VALID_STATUSES / VALID_PRIORITIES by the handler.
    status: z.string().max(50).optional(),
    priority: z.string().max(50).optional(),
  }).optional().default({}),
});

// ── trash PATCH (restore) and DELETE (permanent) ──
// The bulk `items` shape keeps its per-item checks and size cap in the handler
// (INVALID_BULK_ITEM, validateBulkSize); resource_type is checked against TRASH_TABLES.
export const trashRestoreBodySchema = z.object({
  items: z.array(z.unknown()).optional(),
  id: uuidIdSchema.optional(),
  resource_type: z.string().max(50).optional(),
});
export const trashDeleteBodySchema = z.object({
  id: uuidIdSchema.optional(),
  resource_type: z.string().max(50).optional(),
  purge_all: z.boolean().optional(),
});

// ── trash/settings PUT ──
export const trashSettingsBodySchema = z.object({
  retention_days: z.number({ message: 'Invalid retention_days' }).int().min(1, 'Invalid retention_days').max(3650),
});

// ── user/preferences PUT (sidebar) ──
export const sidebarPrefsBodySchema = z.object({
  pinned: z.array(z.string().max(200)).max(200).optional(),
  sections: z.record(z.string().max(100), z.boolean()).optional(),
  expectedUpdatedAt,
});

// ── views POST and views/[id] PATCH ──
export const savedViewCreateBodySchema = z.object({
  name: z.string().trim().min(1, 'name and entity_type are required').max(200),
  entity_type: z.string().trim().min(1, 'name and entity_type are required').max(50),
  filters: jsonObject.optional().nullable(),
  // Column layouts are stored as given (array of keys or a config object).
  columns: z.union([z.array(z.unknown()).max(500), jsonObject]).optional().nullable(),
  is_shared: z.boolean().optional(),
});
export const savedViewUpdateBodySchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  filters: jsonObject.optional().nullable(),
  columns: z.union([z.array(z.unknown()).max(500), jsonObject]).optional().nullable(),
  is_shared: z.boolean().optional(),
  is_default: z.boolean().optional(),
  expectedUpdatedAt,
});

// ── webhooks/dlq POST ──
export const webhookDlqActionBodySchema = z.object({
  action: z.enum(['retry', 'retry_all', 'purge', 'purge_old']),
  // The 50-id cap (BATCH_TOO_LARGE) stays in the handler.
  ids: z.array(uuidIdSchema).max(1000).optional(),
  days: z.number().int().min(1).max(3650).optional(),
});
