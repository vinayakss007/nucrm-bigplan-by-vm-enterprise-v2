/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Write contracts for the deprecated /api/v1 CRUD handlers (API audit H1).
 *
 * The v1 handlers used to copy `readJsonBody` straight into the insert/update
 * with only truthiness checks, so wrong types became DB errors, enum columns
 * took any value, and field-level write permissions (#2597) never applied to
 * API-key writes. These schemas are the tenant-route schemas from
 * `lib/api/schemas.ts`, extended only where v1 has always differed
 * (`company_name`, `completed`, ISO datetimes for dates, required names) so
 * existing integrations keep working. v1 alias keys such as `owner_id` are
 * folded onto the canonical key before parsing, see `lib/api/v1-write.ts`.
 *
 * Update schemas are built from field lists without create defaults: Zod keeps
 * an inner `.default()` through `.partial()` (#2627, #3407), which would make a
 * PUT that omits `status` or `score` silently reset them.
 */
import { z } from 'zod';
import {
  createContactSchema,
  createDealSchema,
  createLeadSchema,
  createTaskSchema,
  updateContactSchema,
  updateDealSchema,
  updateTaskSchema,
  LEAD_STATUS_VALUES,
} from '@/lib/api/schemas';
import { uuidIdSchema } from '@/lib/validation/uuid';

const optionalUuid = uuidIdSchema.optional().nullable().or(z.literal(''));

/** v1 always passed dates through `new Date(...)`: accept a date or an ISO datetime. */
const v1Date = z
  .union([z.string().date(), z.string().datetime({ offset: true })])
  .optional()
  .nullable()
  .or(z.literal(''));


// ── Contacts ──
export const v1CreateContactSchema = createContactSchema.extend({
  // v1 has always required both names and an email.
  last_name: z.string().trim().min(1).max(100),
  email: z.string().trim().email('Invalid email').max(255),
});

export const v1UpdateContactSchema = updateContactSchema;

// ── Deals ──
export const v1CreateDealSchema = createDealSchema.extend({
  close_date: v1Date,
});

export const v1UpdateDealSchema = updateDealSchema.extend({
  close_date: v1Date,
});

// ── Leads ──
export const v1CreateLeadSchema = createLeadSchema.extend({
  last_name: z.string().trim().min(1).max(100),
  company_name: z.string().trim().max(200).nullable().optional(),
  // The canonical allow-list for leads.lead_status (wider than the tenant
  // create enum, so v1 callers that sent e.g. 'lost' are not newly refused).
  status: z.enum(LEAD_STATUS_VALUES).optional().default('new'),
});

export const v1UpdateLeadSchema = z
  .object({
    first_name: z.string().trim().min(1).max(100),
    last_name: z.string().trim().min(1).max(100),
    email: createLeadSchema.shape.email,
    phone: createLeadSchema.shape.phone,
    company_name: z.string().trim().max(200).nullable(),
    status: z.enum(LEAD_STATUS_VALUES),
    source: z.string().trim().max(100).nullable(),
    score: z.coerce.number().int().min(0).max(1000),
    assigned_to: optionalUuid,
    notes: z.string().trim().max(5000).nullable(),
  })
  .partial();

// ── Tasks ──
export const v1CreateTaskSchema = createTaskSchema.extend({
  due_date: v1Date,
  completed: z.boolean().optional(),
});

export const v1UpdateTaskSchema = updateTaskSchema.extend({
  due_date: v1Date,
  completed: z.boolean().optional(),
});
