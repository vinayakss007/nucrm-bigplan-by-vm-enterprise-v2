/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #5308 (batch api-b-1): request-body schemas for tenant routes that used to
 * read `readJsonBody` straight into the handler. Each schema mirrors what its
 * handler reads: the same keys, the same optional/required split, and the DB
 * CHECK / length limits of the columns the values land in.
 */
import { z } from 'zod';
import { uuidIdSchema } from '@/lib/validation/uuid';
import { CONTRACT_STATUSES, CONTRACT_TYPES } from './billing';

/** A UUID filter value; '' and null mean "no filter", as the handlers treat them. */
const optionalUuidFilter = uuidIdSchema.optional().nullable().or(z.literal(''));

// ── compliance/gdpr POST ──
export const gdprRequestBodySchema = z.object({
  type: z.enum(['export', 'delete']),
  // Checked against the typed phrase by checkErasureAllowed (lib/compliance/erasure-guard.ts).
  confirm: z.string().max(200).optional().nullable(),
  reason: z.string().trim().max(1000).optional().nullable(),
});

// ── compliance/soc2 POST ──
export const soc2ReportBodySchema = z.object({
  periodDays: z.number().int().min(1).max(3650).optional().nullable(),
});

// ── contacts/merge POST ──
export const contactMergeBodySchema = z.object({
  primary_id: uuidIdSchema,
  duplicate_id: uuidIdSchema,
});

// ── contracts/[id] PUT ──
const dateString = z.string().trim().min(1).max(40)
  .refine((v) => !Number.isNaN(Date.parse(v)), 'must be a valid date');

export const contractUpdateBodySchema = z.object({
  title: z.string().trim().min(1).max(255).optional(),
  status: z.enum(CONTRACT_STATUSES).optional(),
  contractType: z.enum(CONTRACT_TYPES).optional(),
  startDate: dateString.optional(),
  endDate: dateString.optional().nullable(),
  // The handler parses this with parseFloat and rejects NaN / negatives itself.
  totalValue: z.union([z.number(), z.string().max(32)]).optional().nullable(),
  terms: z.string().max(10000).optional().nullable(),
  notes: z.string().max(5000).optional().nullable(),
  billingFrequency: z.string().max(50).optional().nullable(),
  expectedUpdatedAt: z.string().max(64).optional().nullable(),
  _updated_at: z.string().max(64).optional().nullable(),
});

// ── deals/bulk POST ──
export const DEALS_BULK_ACTIONS = [
  'assign', 'transfer', 'stage', 'close', 'delete', 'tag', 'update_field',
  'archive', 'unarchive', 'restore', 'add_to_segment',
] as const;

export const dealsBulkBodySchema = z.object({
  action: z.enum(DEALS_BULK_ACTIONS),
  deal_ids: z.array(uuidIdSchema).optional(),
  selectAll: z.boolean().optional(),
  filters: z.object({
    q: z.string().max(200).optional(),
    pipeline_id: optionalUuidFilter,
    stage_id: optionalUuidFilter,
    assigned_to: optionalUuidFilter,
  }).optional(),
  payload: z.object({
    assigned_to: uuidIdSchema.optional(),
    stage_id: uuidIdSchema.optional(),
    reason: z.string().max(1000).optional().nullable(),
    outcome: z.enum(['won', 'lost']).optional().nullable(),
    tag: z.string().max(100).optional(),
    field_key: z.string().max(64).optional(),
    // Stored verbatim under metadata[field_key]; the key is allowlisted in the handler.
    field_value: z.unknown().optional(),
    segment_id: uuidIdSchema.optional(),
  }).optional().default({}),
});

// ── documents POST (folder create, or upload presign) ──
// Presence, size (413) and type (415) are judged by the handler so its
// specific status codes stay; the schema pins the types and lengths.
export const documentCreateBodySchema = z.object({
  name: z.string().max(255).optional(),
  mimeType: z.string().max(255).optional(),
  sizeBytes: z.number().optional(),
  folderId: optionalUuidFilter,
  entityType: z.string().max(50).optional().nullable(),
  entityId: z.string().max(255).optional().nullable(),
  createFolder: z.boolean().optional(),
});

// ── email/bulk POST ──
export const EMAIL_BULK_MAX = 50;
export const emailBulkBodySchema = z.object({
  // Audit label only; the handler always resolves `entity_ids` against contacts.
  entity_type: z.string().trim().min(1).max(50).optional().default('contact'),
  entity_ids: z.array(uuidIdSchema).min(1).max(EMAIL_BULK_MAX, `Max ${EMAIL_BULK_MAX} emails per batch`),
  template_id: uuidIdSchema,
});

// ── email/templates/bulk-send POST ──
export const templateBulkSendBodySchema = z.object({
  template_id: uuidIdSchema,
  contact_ids: z.array(uuidIdSchema).min(1, 'contact_ids required (min 1)').max(50, 'Max 50 recipients per request'),
  // Static {{key}} substitutions; the handler stringifies each value.
  variables: z.record(
    z.string().max(64),
    z.union([z.string().max(2000), z.number(), z.boolean(), z.null()]),
  ).optional().default({}),
});

// ── esignature POST ──
// Signers are an explicit shape: the old spread stored any client keys
// (including `token` / `signedAt`) for external providers.
export const esignatureCreateBodySchema = z.object({
  documentId: uuidIdSchema,
  signers: z.array(z.object({
    email: z.string().trim().email().max(320),
    name: z.string().trim().min(1).max(200),
    order: z.number().int().min(0).max(1000).optional(),
    role: z.string().trim().max(50).optional(),
  })).min(1, 'At least one signer is required').max(50),
  provider: z.enum(['docusign', 'hellosign', 'internal']).optional().nullable(),
  // Free-form request metadata, stored as jsonb on the signing request.
  metadata: z.record(z.string().max(100), z.unknown()).optional().nullable(),
});

// ── export POST ──
export const EXPORT_ENTITIES = ['contacts', 'companies', 'deals', 'leads', 'tasks', 'activities'] as const;
export const tenantExportBodySchema = z.object({
  entity: z.enum(EXPORT_ENTITIES),
  format: z.enum(['json', 'csv']).optional().default('json'),
});

// ── files POST (multipart/form-data text fields) ──
export const FILE_RESOURCE_TYPES = ['contact', 'deal', 'company', 'task', 'note'] as const;
export const fileUploadFieldsSchema = z.object({
  resource_type: z.enum(FILE_RESOURCE_TYPES),
  resource_id: uuidIdSchema,
});

// ── import POST (rows parsed client-side) ──
// Rows stay a free-form header→cell map: the handler maps known headers and
// reports a missing required one per row, so the schema only pins the shape.
export const IMPORT_MAX_RECORDS = 1000;
export const tenantImportBodySchema = z.object({
  entity: z.enum(['contacts', 'companies', 'leads']),
  records: z.array(z.record(z.string().max(200), z.string().max(10000).nullable()))
    .max(IMPORT_MAX_RECORDS, `Max ${IMPORT_MAX_RECORDS} records per import. Use multiple requests for larger datasets.`),
});
