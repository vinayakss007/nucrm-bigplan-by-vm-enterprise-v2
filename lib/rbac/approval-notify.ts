/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Approval notifications. A rep's edit over a rule's threshold was staged on an
 * approval request and nobody was told: the approver had to happen to open the
 * inbox, and the rep never learned the outcome (including "approved, but not
 * applied because the record changed meanwhile"). Call these only AFTER the
 * request row has committed, so a rolled-back request never notifies anyone.
 * Best-effort: a failed notification is logged and never fails the caller.
 */
import { tenantMembers } from '@/drizzle/schema/core';
import { and, eq, inArray, ne } from 'drizzle-orm';
import { withTenantContext, NO_USER_SENTINEL } from '@/lib/db/rls';
import { createNotification } from '@/lib/notifications';
import { logError } from '@/lib/errors-server';

const INBOX = '/tenant/approvals';

function label(entityType: string): string {
  return entityType.replace(/_/g, ' ').replace(/s$/, '');
}

/** Active members who can act on `role`. Owners and admins can approve anything, so they are included. */
async function approversFor(tenantId: string, role: string, exclude: string | null): Promise<string[]> {
  const roles = Array.from(new Set([role, 'admin', 'owner']));
  const rows = await withTenantContext(tenantId, NO_USER_SENTINEL, (tx) =>
    tx.select({ userId: tenantMembers.userId }).from(tenantMembers).where(and(
      eq(tenantMembers.tenantId, tenantId),
      eq(tenantMembers.status, 'active'),
      inArray(tenantMembers.roleSlug, roles),
      ...(exclude ? [ne(tenantMembers.userId, exclude)] : []),
    )));
  return Array.from(new Set(rows.map((r) => r.userId)));
}

export async function notifyApprovers(opts: {
  tenantId: string; requestId: string; entityType: string; role: string; requestedBy: string | null;
}): Promise<number> {
  try {
    const users = await approversFor(opts.tenantId, opts.role, opts.requestedBy);
    // One at a time: each createNotification opens a nested transaction, and on the
    // request's single pinned connection parallel ones share savepoint names, abort
    // each other and lose both the notifications and the caller's audit entry
    // ("savepoint sp1 does not exist", found by the approvals simulation).
    let sent = 0;
    for (const userId of users) {
      const ok = await createNotification({
        userId, tenantId: opts.tenantId, type: 'info',
        title: `Approval needed: ${label(opts.entityType)} change`,
        body: 'A change is waiting for your approval.',
        link: INBOX,
        metadata: { approval_request_id: opts.requestId, kind: 'approval_requested' },
      });
      if (ok) sent++;
    }
    return sent;
  } catch (err) {
    void logError({ error: err, context: 'approval notify approvers' });
    return 0;
  }
}

export async function notifyRequester(opts: {
  tenantId: string; requestId: string; entityType: string; requestedBy: string | null;
  outcome: 'approved' | 'rejected'; reason?: string | null; applied?: { applied: boolean; reason?: string };
}): Promise<boolean> {
  if (!opts.requestedBy) return false;
  const what = label(opts.entityType);
  let title: string;
  let body: string | undefined;
  if (opts.outcome === 'rejected') {
    title = `Your ${what} change was rejected`;
    body = opts.reason ? `Reason: ${opts.reason}` : undefined;
  } else if (opts.applied && !opts.applied.applied) {
    title = `Your ${what} change was approved but not applied`;
    body = opts.applied.reason === 'stale'
      ? 'The record was edited after you requested the change, so it was not overwritten. Please make the change again.'
      : `It could not be applied (${opts.applied.reason ?? 'unknown reason'}).`;
  } else {
    title = `Your ${what} change was approved`;
  }
  try {
    return await createNotification({
      userId: opts.requestedBy, tenantId: opts.tenantId, type: 'info', title, body, link: INBOX,
      metadata: { approval_request_id: opts.requestId, kind: `approval_${opts.outcome}` },
    });
  } catch (err) {
    void logError({ error: err, context: 'approval notify requester' });
    return false;
  }
}
