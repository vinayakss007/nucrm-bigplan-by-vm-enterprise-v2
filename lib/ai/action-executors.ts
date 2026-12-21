/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4738 — replay of an approved AI proposal.
 *
 * `pending_data` on the approval request carries the exact payload and the
 * record version the AI proposed against. On FINAL approval this dispatches to
 * the executor for that action id; each executor calls the same service the
 * direct AI path calls, so an approved proposal is not a second implementation
 * of the write.
 *
 * Executors are deliberately few: an action id with no executor answers
 * `{ applied: false, reason: 'no_executor' }` instead of pretending success.
 */
import { db } from '@/drizzle/db';
import { activities } from '@/drizzle/schema/activity';
import { writeContactScore } from './score-write';
import { writeLeadScore } from './lead-score-write';
import { effectiveAiPayload, type AiActionPendingData } from './write-guard';

export interface AiActionRequestLike {
  id: string;
  tenantId: string;
  entityType: string;
  entityId: string;
  requestedBy?: string | null;
  pendingData?: unknown;
}

export interface AiActionExecutionResult {
  applied: boolean;
  reason?: string;
}

interface ExecutorArgs {
  request: AiActionRequestLike;
  pending: AiActionPendingData;
  approvedBy: string;
}

type AiActionExecutor = (args: ExecutorArgs) => Promise<AiActionExecutionResult>;

function boundedNumber(raw: unknown, min: number, max: number): number | null {
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return n;
}

/** `contact_score` writes the contact's score through the shared writer. */
async function executeContactScore({ request, pending }: ExecutorArgs): Promise<AiActionExecutionResult> {
  const payload = effectiveAiPayload(pending);
  const score = boundedNumber(payload['score'], 0, 100);
  if (score === null) return { applied: false, reason: 'invalid_payload' };

  const factors = payload['factors'] ?? [];
  return writeContactScore({
    tenantId: request.tenantId,
    contactId: request.entityId,
    score,
    factors,
    baseUpdatedAt: pending.baseUpdatedAt ?? null,
  });
}

/** `lead_score` writes the lead's score through the shared writer. */
async function executeLeadScore({ request, pending }: ExecutorArgs): Promise<AiActionExecutionResult> {
  const payload = effectiveAiPayload(pending);
  const score = boundedNumber(payload['score'], 0, 100);
  if (score === null) return { applied: false, reason: 'invalid_payload' };

  const aiAnalysis = payload['ai_analysis'] ?? null;
  return writeLeadScore({
    tenantId: request.tenantId,
    leadId: request.entityId,
    score,
    aiAnalysis,
    baseUpdatedAt: pending.baseUpdatedAt ?? null,
  });
}

const EXECUTORS: Record<string, AiActionExecutor> = {
  contact_score: executeContactScore,
  lead_score: executeLeadScore,
};

export function hasAiActionExecutor(action: string): boolean {
  return Object.hasOwn(EXECUTORS, action);
}

/**
 * Execute an approved AI proposal. Callers must pass a request whose status is
 * already `approved` (the producer checks); this function still refuses an
 * unknown action rather than reporting success.
 */
export async function executeAiAction(
  request: AiActionRequestLike,
  pending: AiActionPendingData,
  approvedBy: string,
): Promise<AiActionExecutionResult> {
  const executor = EXECUTORS[pending.actionId];
  if (!executor) return { applied: false, reason: 'no_executor' };

  const result = await executor({ request, pending, approvedBy });
  if (!result.applied) return result;

  await db.insert(activities).values({
    tenantId: request.tenantId,
    userId: approvedBy,
    entityType: request.entityType,
    entityId: request.entityId,
    eventType: 'ai_action_applied',
    description: `Approved AI action applied: ${pending.summary}`.slice(0, 500),
    metadata: {
      requestId: request.id,
      actionId: pending.actionId,
      actionKind: pending.actionKind,
      edited: Boolean(pending.edited),
    },
  });
  return result;
}
