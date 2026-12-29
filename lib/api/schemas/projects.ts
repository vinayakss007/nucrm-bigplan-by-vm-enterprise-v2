/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { z } from 'zod';
import { uuidIdSchema } from '@/lib/validation/uuid';
import { uuid, requiredString } from './common';

// ── Project schemas ──
export const createProjectSchema = z.object({
  name: requiredString.max(200, 'Name too long'),
  description: z.string().trim().max(2000).nullable().optional(),
  status: z.enum(['active', 'on-hold', 'completed']).optional().default('active'),
  start_date: z.string().date().optional().nullable(),
  end_date: z.string().date().optional().nullable(),
  owner_id: uuid,
  // 0161 workflow links (runtime audit G3): the customer and the deal that sold it.
  contact_id: uuid,
  company_id: uuid,
  deal_id: uuid,
});

export const updateProjectSchema = createProjectSchema.partial();

// ── Milestone schemas ──
export const createMilestoneSchema = z.object({
  title: requiredString.max(200, 'Title too long'),
  due_date: z.string().date().optional().nullable(),
  project_id: uuidIdSchema,
});

// ── Link Task schema ──
export const linkTaskSchema = z.object({
  task_id: uuidIdSchema,
});

// ── Type exports ──
export type CreateProjectInput = z.infer<typeof createProjectSchema>;
export type UpdateProjectInput = z.infer<typeof updateProjectSchema>;
export type CreateMilestoneInput = z.infer<typeof createMilestoneSchema>;
export type LinkTaskInput = z.infer<typeof linkTaskSchema>;
