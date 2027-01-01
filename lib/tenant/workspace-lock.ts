/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * The page lock for a workspace, from the rules requireAuth applies to the API
 * (lib/auth/tenant-access.ts). Pure: no DB, no Next APIs.
 *
 * The page lock in lib/tenant/context.ts used to handle only an expired trial.
 * A suspended, cancelled or soft-deleted workspace rendered every page while
 * each of its API calls answered 403 TENANT_INACTIVE, so users saw a broken
 * app with no explanation. Those workspaces now go to
 * WORKSPACE_UNAVAILABLE_PATH, which says why and offers what the user can do.
 */
import { isTenantInactive, isTrialLapsed } from '@/lib/auth/tenant-access';

/** Outside app/tenant, so the tenant layout (and its lock) does not wrap it. */
export const WORKSPACE_UNAVAILABLE_PATH = '/auth/workspace-unavailable';

export interface WorkspaceLockState {
  status: string | null | undefined;
  deletedAt: Date | string | null | undefined;
  trialEndsAt: Date | string | null | undefined;
}

/**
 * - `suspended`: status `suspended` (an operator can lift it).
 * - `closed`: `cancelled`, or soft-deleted (`deleted_at` set) whatever the status.
 * - `trial_expired`: the trial lapsed (isTrialLapsed), handled by /tenant/trial-expired.
 * - `null`: the workspace is usable.
 */
export type WorkspaceLock = 'suspended' | 'closed' | 'trial_expired' | null;

export function workspaceLock(state: WorkspaceLockState, now: number = Date.now()): WorkspaceLock {
  if (isTenantInactive(state.status, state.deletedAt)) {
    const deleted = state.deletedAt !== null && state.deletedAt !== undefined;
    return !deleted && state.status === 'suspended' ? 'suspended' : 'closed';
  }
  if (isTrialLapsed(state.status, state.trialEndsAt, now)) return 'trial_expired';
  return null;
}

/** A workspace the user may switch to: not suspended, cancelled or deleted. */
export function canSwitchToWorkspace(state: Pick<WorkspaceLockState, 'status' | 'deletedAt'>): boolean {
  return !isTenantInactive(state.status, state.deletedAt);
}
