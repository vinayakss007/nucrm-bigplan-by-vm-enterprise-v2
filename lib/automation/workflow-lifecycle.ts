/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4825 — the workflow lifecycle pair, in one place.
 *
 * `workflows` carries two activation-looking columns and they used to disagree:
 * `status` (`draft | active | paused | archived`, the `chk_workflows_status`
 * set) and `is_active` (boolean, default false). Automatic dispatch reads BOTH
 * (`lib/automation/dispatch.ts`, `lib/automation/scheduled-workflows.ts`), but
 * only `status` was ever written, so a workflow activated through the API was
 * never picked up.
 *
 * The decision: `status` is the single source of truth and `is_active` is a
 * derived mirror, `is_active === (status === 'active')`. The mirror stays
 * because dispatch and the partial index read it. Every route write goes
 * through `resolveWorkflowLifecycle`, so the pair cannot disagree afterwards.
 *
 * This module is client-safe (no zod, no server imports), like
 * `workflow-trigger.ts`.
 */

export const WORKFLOW_STATUSES = ['draft', 'active', 'paused', 'archived'] as const;

export type WorkflowStatus = (typeof WORKFLOW_STATUSES)[number];

export function isWorkflowStatus(value: unknown): value is WorkflowStatus {
  return typeof value === 'string' && (WORKFLOW_STATUSES as readonly string[]).includes(value);
}

export interface WorkflowLifecycle {
  status: WorkflowStatus;
  isActive: boolean;
}

/**
 * Reconcile the two lifecycle spellings a request may carry.
 *
 * - `status` wins when both are supplied (it is the canonical field);
 * - `is_active` alone is an alias: true → `active`, false → `inactiveStatus`
 *   (`paused` on update, `draft` on create);
 * - neither supplied → null, the caller keeps the stored/default lifecycle.
 *
 * The caller validates the raw values first (`isWorkflowStatus`, boolean), so
 * by the time they reach this function they are already narrowed.
 */
export function resolveWorkflowLifecycle(input: {
  status?: WorkflowStatus;
  isActive?: boolean;
  inactiveStatus?: Extract<WorkflowStatus, 'draft' | 'paused'>;
}): WorkflowLifecycle | null {
  if (input.status !== undefined) {
    return { status: input.status, isActive: input.status === 'active' };
  }
  if (input.isActive !== undefined) {
    return input.isActive
      ? { status: 'active', isActive: true }
      : { status: input.inactiveStatus ?? 'paused', isActive: false };
  }
  return null;
}
