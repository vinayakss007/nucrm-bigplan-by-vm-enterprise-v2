/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * Workflow lifecycle (#4825).
 *
 * `workflows.status` is the source of truth (`draft | active | paused | archived`,
 * the `chk_workflows_status` set). `workflows.is_active` is a derived mirror,
 * `is_active === (status === 'active')`, kept because automatic dispatch and a
 * partial index read it. Nothing wrote the mirror, so a workflow created through
 * the API could never be picked up by a trigger.
 *
 * Requests may send either spelling:
 *   - `status` wins when both are present;
 *   - `is_active: true` alone maps to `active`, `false` to `paused` on update
 *     and `draft` on create;
 *   - neither leaves the lifecycle at `draft` (create) or untouched (update).
 */
export const WORKFLOW_STATUSES = ['draft', 'active', 'paused', 'archived'] as const;

export type WorkflowStatus = (typeof WORKFLOW_STATUSES)[number];

export interface WorkflowLifecycle {
  status: WorkflowStatus;
  isActive: boolean;
}

export function isWorkflowStatus(value: unknown): value is WorkflowStatus {
  return typeof value === 'string' && (WORKFLOW_STATUSES as readonly string[]).includes(value);
}

export function resolveWorkflowLifecycle(
  input: { status?: string | null; isActive?: boolean | null },
  mode: 'create' | 'update',
): WorkflowLifecycle | { error: string } {
  let status: WorkflowStatus;

  if (input.status !== undefined && input.status !== null) {
    if (!isWorkflowStatus(input.status)) {
      return { error: `status must be one of: ${WORKFLOW_STATUSES.join(', ')}` };
    }
    status = input.status;
  } else if (input.isActive !== undefined && input.isActive !== null) {
    status = input.isActive ? 'active' : mode === 'update' ? 'paused' : 'draft';
  } else {
    status = 'draft';
  }

  return { status, isActive: status === 'active' };
}
