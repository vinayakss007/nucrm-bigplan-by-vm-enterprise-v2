/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #5308 (batch rest-2): request-body schemas for tenant routes that used to
 * read `readJsonBody` straight into the handler. Each schema mirrors what its
 * handler reads: the same keys, the same optional/required split, and the DB
 * CHECK / size limits of the columns the values land in.
 */
import { z } from 'zod';
import { uuidIdSchema } from '@/lib/validation/uuid';

const expectedUpdatedAt = z.string().max(64).optional().nullable();
/** A free-form jsonb object (DB caps these at 64 KB with jsonb_size_bytes CHECKs). */
const jsonObject = z.record(z.string().max(200), z.unknown());

// ── ai/score POST ──
export const aiScoreBodySchema = z.object({
  contact_id: uuidIdSchema.optional(),
  bulk: z.boolean().optional(),
  limit: z.number().int().min(1).max(100).optional(),
}).refine((b) => b.bulk || b.contact_id, { message: 'contact_id is required', path: ['contact_id'] });

// ── ai/sentiment POST ──
export const aiSentimentBodySchema = z.object({
  text: z.string().trim().min(1, 'text is required').max(20000),
  deal_id: uuidIdSchema.optional().nullable(),
});

// ── analytics/scheduled-reports POST ──
export const scheduledReportCreateBodySchema = z.object({
  name: z.string().trim().min(1).max(200),
  // chk_scheduled_reports_type (0103) and chk_scheduled_reports_frequency (0050).
  type: z.enum(['pipeline', 'revenue', 'contacts', 'performance', 'deals', 'tasks', 'companies']),
  frequency: z.enum(['hourly', 'daily', 'weekly', 'monthly']),
  recipients: z.array(z.string().trim().email().max(320)).max(100).optional().nullable(),
  config: jsonObject.optional().nullable(),
});

// ── approvals/[id] PATCH ──
export const approvalActionBodySchema = z.object({
  action: z.enum(['approve', 'reject', 'edit'], { message: "action must be 'approve', 'reject' or 'edit'" }),
  reason: z.string().max(5000).optional().nullable(),
  // #4738: the corrected AI proposal; its keys are the proposal's own, replayed on approve.
  payload: jsonObject.optional(),
  expectedUpdatedAt,
  _updated_at: expectedUpdatedAt,
});

// ── assignment-rules POST / PUT ──
const ASSIGNMENT_RULE_TYPES = ['round_robin', 'territory', 'skill_based', 'weighted'] as const; // chk_assignment_rules_type
const ASSIGNMENT_ENTITY_TYPES = ['lead', 'ticket', 'deal'] as const; // chk_assignment_rules_entity_type
export const assignmentRuleCreateBodySchema = z.object({
  name: z.string().trim().min(1, 'name and type are required').max(200),
  type: z.enum(ASSIGNMENT_RULE_TYPES, { message: 'type must be round_robin, territory, skill_based, or weighted' }),
  config: jsonObject.optional().nullable(),
  priority: z.number().int().min(-10000).max(10000).optional().nullable(),
  entityType: z.enum(ASSIGNMENT_ENTITY_TYPES).optional().nullable(),
});
export const assignmentRuleUpdateBodySchema = z.object({
  id: uuidIdSchema,
  name: z.string().trim().min(1).max(200).optional(),
  type: z.enum(ASSIGNMENT_RULE_TYPES).optional(),
  config: jsonObject.optional(),
  isActive: z.boolean().optional(),
  priority: z.number().int().min(-10000).max(10000).optional(),
  expectedUpdatedAt,
});

// ── automation/workflows PATCH ──
export const automationWorkflowToggleBodySchema = z.object({
  // An id from the built-in workflow catalogue (getAllWorkflows).
  workflow_id: z.string().trim().min(1).max(100),
  enabled: z.boolean(),
  config: jsonObject.optional().nullable(),
});

// ── calendar-sync POST and calendar-sync/sync POST ──
const calendarProvider = z.enum(['google', 'outlook'], { message: 'Invalid provider' });
export const calendarSyncActionBodySchema = z.object({
  provider: calendarProvider,
  action: z.enum(['status', 'disconnect'], { message: 'Invalid action' }),
});
const dateString = z.string().max(40).refine((v) => !Number.isNaN(Date.parse(v)), 'must be a valid date');
export const calendarSyncRunBodySchema = z.object({
  provider: calendarProvider,
  from: dateString.optional().nullable(),
  to: dateString.optional().nullable(),
});

// ── companies/bulk POST ──
export const COMPANIES_BULK_ACTIONS = [
  'assign', 'status', 'delete', 'tag', 'update_field', 'archive', 'restore', 'add_to_segment',
] as const;
export const companiesBulkBodySchema = z.object({
  action: z.enum(COMPANIES_BULK_ACTIONS),
  // Required unless selectAll; the handler checks that and MAX_BULK with its own messages.
  company_ids: z.array(uuidIdSchema).max(10000).optional().default([]),
  selectAll: z.boolean().optional(),
  filters: z.object({ q: z.string().max(200).optional() }).optional(),
  payload: z.object({
    // The handler checks the value against its status list.
    status: z.string().max(50).optional(),
    assigned_to: uuidIdSchema.optional(),
    tag: z.string().max(100).optional(),
    // Lands in a jsonb path literal, so held to the custom-field key shape (admin.ts fieldKey).
    field_key: z.string().regex(/^[a-zA-Z0-9_]+$/, 'field_key must be alphanumeric (underscores allowed)').max(100).optional(),
    field_value: z.unknown().optional(),
    segment_id: uuidIdSchema.optional(),
  }).optional().default({}),
});

// ── companies/import POST ──
export const companiesImportBodySchema = z.object({
  // Row count is capped by the handler (dataTransferRowLimit, 413).
  csv: z.string().min(1, 'csv field required'),
});

// ── modules POST / PATCH ──
const moduleId = z.string().trim().min(1, 'module_id required').max(100);
// Module settings are per-module and free-form; ModuleRegistry stores them as given.
const moduleSettings = jsonObject;
export const moduleInstallBodySchema = z.object({
  module_id: moduleId,
  settings: moduleSettings.optional().default({}),
});
export const moduleActionBodySchema = z.object({
  module_id: moduleId,
  action: z.enum(['disable', 'update_settings', 'enable'], { message: 'Invalid action' }),
  settings: moduleSettings.optional().nullable(),
});

// ── modules/setup POST ──
export const moduleSetupBodySchema = z.object({
  // A product_templates id or slug; resolveTemplate accepts either.
  template_id: z.string().trim().min(1).max(100),
});
