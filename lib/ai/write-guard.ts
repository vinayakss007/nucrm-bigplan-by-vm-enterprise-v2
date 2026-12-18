/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4738 — the server-side write boundary for AI actions.
 *
 * Every AI path that would persist a CRM change calls `authorizeAiWrite`
 * BEFORE writing. It resolves the tenant's policy and answers one of:
 *
 *   change     → the caller may write now
 *   recommend  → a pending approval_requests row now carries the exact
 *                payload, the record version and who/what proposed it; the
 *                caller must NOT write
 *   never      → the caller must not write or propose; report the refusal
 *
 * Reuse, not a parallel queue: proposals are ordinary `approval_requests`
 * rows (rule id `ai:<action>`), so they show up in /tenant/approvals, are
 * decided by the existing approve/reject engine and replayed by
 * `applyApprovedChange` on final approval.
 */
import { and, eq, isNull } from 'drizzle-orm';
import { db } from '@/drizzle/db';
import { activities } from '@/drizzle/schema/activity';
import { approvalRequests } from '@/drizzle/schema/core';
import { requestApproval } from '@/lib/rbac/approval-workflows';
import { isAiActionKind, type AiActionKind, type AiWriteMode, resolveAiActionMode } from './action-kinds';
import { getTenantAiActionPolicy } from './action-policy';

export interface AiWriteProposal {
  tenantId: string;
  /** Who triggered the AI action (the approver is recorded separately). */
  userId: string | null;
  actionKind: AiActionKind;
  /** Executor id replayed on approval, e.g. 'contact_score'. */
  actionId: string;
  entityType: string;
  entityId: string;
  /** The exact change, replayed verbatim on approval. */
  payload: Record<string, unknown>;
  /** One line a person reads in the queue. */
  summary: string;
  /** The record version the proposal was computed against. */
  baseUpdatedAt?: string | null;
  model?: string | null;
  inputSummary?: string | null;
}

export type AiWriteDecision =
  | { mode: 'change' }
  | { mode: 'recommend'; approvalId: string; deduped: boolean }
  | { mode: 'never'; reason: string };

/** Staged in `approval_requests.pending_data`; replayed by the executors. */
export interface AiActionPendingData {
  kind: 'ai_action';
  actionId: string;
  actionKind: AiActionKind;
  payload: Record<string, unknown>;
  summary: string;
  baseUpdatedAt?: string | null;
  model?: string | null;
  inputSummary?: string | null;
  proposedBy: 'ai';
  /** Latest human correction; applied instead of `payload` on approval. */
  edited?: {
    payload: Record<string, unknown>;
    by: string;
    at: string;
    reason?: string;
  };
  editHistory?: NonNullable<AiActionPendingData['edited']>[];
}

export function approvalRuleIdForAction(action: string): string {
  return `ai:${action}`;
}

/** True for a pending_data blob this module staged (as opposed to a staged PATCH). */
export function isAiActionPending(raw: unknown): raw is AiActionPendingData {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const p = raw as Record<string, unknown>;
  return p['kind'] === 'ai_action'
    && typeof p['actionId'] === 'string'
    && isAiActionKind(p['actionKind'])
    && !!p['payload'] && typeof p['payload'] === 'object' && !Array.isArray(p['payload']);
}

/** The payload a decision applies: a stored correction wins over the original. */
export function effectiveAiPayload(pending: AiActionPendingData): Record<string, unknown> {
  return pending.edited?.payload ?? pending.payload;
}

async function logAiActivity(
  proposal: AiWriteProposal,
  eventType: 'ai_action_proposed' | 'ai_action_refused',
  extra: Record<string, unknown>,
): Promise<void> {
  await db.insert(activities).values({
    tenantId: proposal.tenantId,
    userId: proposal.userId,
    entityType: proposal.entityType,
    entityId: proposal.entityId,
    eventType,
    description: eventType === 'ai_action_refused'
      ? `AI ${proposal.actionKind} action refused by workspace policy`
      : `AI proposed ${proposal.actionKind}: ${proposal.summary}`.slice(0, 500),
    metadata: {
      actionId: proposal.actionId,
      actionKind: proposal.actionKind,
      summary: proposal.summary,
      model: proposal.model ?? null,
      ...extra,
    },
  });
}

/**
 * One pending AI proposal per record+executor: re-running the AI on the same
 * record updates nothing and returns the request already waiting, so the
 * queue never grows duplicates for one decision.
 */
async function findPendingProposal(proposal: AiWriteProposal): Promise<string | null> {
  const [row] = await db
    .select({ id: approvalRequests.id })
    .from(approvalRequests)
    .where(and(
      eq(approvalRequests.tenantId, proposal.tenantId),
      eq(approvalRequests.entityType, proposal.entityType),
      eq(approvalRequests.entityId, proposal.entityId),
      eq(approvalRequests.ruleId, approvalRuleIdForAction(proposal.actionId)),
      eq(approvalRequests.status, 'pending'),
      isNull(approvalRequests.deletedAt),
    ))
    .limit(1);
  return row?.id ?? null;
}

export async function authorizeAiWrite(proposal: AiWriteProposal): Promise<AiWriteDecision> {
  // A caller that cannot name a real kind must not slip past the policy.
  if (!isAiActionKind(proposal.actionKind) || !proposal.actionId.trim()) {
    return { mode: 'never', reason: 'Unknown AI action' };
  }

  const policy = await getTenantAiActionPolicy(proposal.tenantId);
  const mode: AiWriteMode = resolveAiActionMode(policy, proposal.actionKind);

  if (mode === 'never') {
    await logAiActivity(proposal, 'ai_action_refused', { mode });
    return {
      mode: 'never',
      reason: `${proposal.actionKind} actions by AI are disabled by this workspace's policy`,
    };
  }

  if (mode === 'change') {
    await logAiActivity(proposal, 'ai_action_proposed', { mode });
    return { mode: 'change' };
  }

  const existing = await findPendingProposal(proposal);
  if (existing) return { mode: 'recommend', approvalId: existing, deduped: true };

  const pendingData: AiActionPendingData = {
    kind: 'ai_action',
    actionId: proposal.actionId,
    actionKind: proposal.actionKind,
    payload: proposal.payload,
    summary: proposal.summary,
    baseUpdatedAt: proposal.baseUpdatedAt ?? null,
    model: proposal.model ?? null,
    inputSummary: proposal.inputSummary ?? null,
    proposedBy: 'ai',
  };
  const request = await requestApproval(
    proposal.tenantId,
    proposal.entityType,
    proposal.entityId,
    approvalRuleIdForAction(proposal.actionId),
    proposal.userId,
    // No chain: an AI proposal is a plain single-stage request, decided by
    // whoever the tenant trusts with the approvals inbox.
    [],
    pendingData,
  );
  await logAiActivity(proposal, 'ai_action_proposed', { mode, approvalId: request.id });
  return { mode: 'recommend', approvalId: request.id, deduped: false };
}
