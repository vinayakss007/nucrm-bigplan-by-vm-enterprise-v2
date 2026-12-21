/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * AI Lead Scoring Engine
 *
 * Orchestrates the scoring of leads by fetching active rules,
 * hydrating lead data, and calling the AI gateway.
 */
import { logError } from '@/lib/errors-server';
import { db } from '@/drizzle/db';
import { leadScoringRules } from '@/drizzle/schema/ai';
import { activities } from '@/drizzle/schema/activity';
import { contacts, contactScores } from '@/drizzle/schema/crm';
import { eq, and, isNull, sql } from 'drizzle-orm';
import { chat, GatewayError } from './gateway';
import { getTenantAiActionPolicy, resolveAiActionMode } from './action-policy';
import { authorizeAiWrite } from './write-guard';
import { writeContactScore } from './score-write';

/** The model answered, but not with a score. Distinct from a provider failure:
 *  #4787's deterministic fallback is for the gateway, not for prose that would
 *  otherwise be persisted as the model's judgement. */
class ScoringParseError extends Error {}

/** The shape a model answer must carry before it can become a score. */
interface ParsedScore {
  score?: number | string;
  reason?: string;
  factors?: Record<string, number>;
}

export interface ScoringResult {
  contactId: string;
  score: number;
  reason: string;
  factors: Record<string, number>;
  /** #4738: false when the policy queued or refused the write. */
  applied: boolean;
  mode: 'change' | 'recommend' | 'never';
  approvalId?: string;
  refused?: boolean;
}

/**
 * Deterministic profile score (#4787) used when the AI gateway cannot answer.
 *
 * AI is not load-bearing: a provider timeout must not fail the lead or the
 * batch. This is the same idea as the rule fallback in
 * `lib/ai/lead-scoring.ts`, applied to the contact fields this scorer has.
 */
export function deterministicContactScore(contact: {
  email?: string | null;
  phone?: string | null;
  jobTitle?: string | null;
  leadStatus?: string | null;
  lifecycleStage?: string | null;
  tags?: string[] | null;
}): { score: number; reason: string; factors: Record<string, number> } {
  const factors: Record<string, number> = {};
  if (contact.email) factors['has_email'] = 10;
  if (contact.phone) factors['has_phone'] = 8;
  if (contact.jobTitle) factors['has_title'] = 6;
  if (contact.tags?.length) factors['has_tags'] = Math.min(6, contact.tags.length * 2);

  const status = (contact.leadStatus ?? '').toLowerCase();
  const statusPoints = status === 'qualified' ? 30
    : status === 'contacted' ? 20
      : status === 'new' ? 10
        : status === 'unqualified' ? -20
          : 0;
  if (statusPoints) factors[`status_${status}`] = statusPoints;

  const lifecycle = (contact.lifecycleStage ?? '').toLowerCase();
  const lifecyclePoints = lifecycle === 'customer' ? 40
    : lifecycle === 'opportunity' ? 30
      : lifecycle === 'sql' ? 25
        : lifecycle === 'mql' ? 20
          : lifecycle === 'subscriber' ? 5
            : 0;
  if (lifecyclePoints) factors[`lifecycle_${lifecycle}`] = lifecyclePoints;

  const score = Math.max(0, Math.min(100, Object.values(factors).reduce((sum, points) => sum + points, 0)));
  return { score, reason: 'AI unavailable — deterministic profile score', factors };
}

/**
 * Score a single lead using active tenant rules.
 */
export async function scoreLead(tenantId: string, userId: string, contactId: string): Promise<ScoringResult> {
  // 1. Fetch active rules
  const rules = await db.query.leadScoringRules.findMany({
    where: and(eq(leadScoringRules.tenantId, tenantId), eq(leadScoringRules.active, true), isNull(leadScoringRules.deletedAt)),
    orderBy: (t, { asc }) => [asc(t.sortOrder)],
  });

  // 2. Fetch lead data
  const lead = await db.query.contacts.findFirst({
    where: and(eq(contacts.id, contactId), eq(contacts.tenantId, tenantId)),
  });

  if (!lead) throw new Error('Lead not found');

  // #4738: when the workspace forbids AI writes for this kind, do not spend a
  // provider call proposing one. The refusal is reported and nothing is written.
  const policy = await getTenantAiActionPolicy(tenantId);
  if (resolveAiActionMode(policy, 'update_field') === 'never') {
    const reason = 'update_field actions by AI are disabled by this workspace\'s policy';
    await db.insert(activities).values({
      tenantId,
      userId,
      entityType: 'contact',
      entityId: contactId,
      eventType: 'ai_action_refused',
      description: 'AI contact scoring refused by workspace policy',
      metadata: { actionId: 'contact_score', actionKind: 'update_field', mode: 'never', stage: 'preflight' },
    });
    return {
      contactId,
      score: lead.score ?? 0,
      reason,
      factors: {},
      applied: false,
      mode: 'never',
      refused: true,
    };
  }

  // 3. Prepare prompt
  const rulesText = rules.map(r => `- ${r.factor} (Weight: ${r.weight}): ${r.condition ?? 'N/A'}`).join('\n');
  const leadText = JSON.stringify({
    name: `${lead.firstName} ${lead.lastName}`,
    title: lead.jobTitle,
    email: lead.email,
    phone: lead.phone,
    source: lead.leadSource,
    status: lead.leadStatus,
    lifecycle_stage: lead.lifecycleStage,
    // Add company data if joined...
  });

  const systemPrompt = `You are an expert sales qualifier. Score this lead from 0 to 100 based on the provided rules.
Higher score = higher priority.
Weights are hints: 50+ is a strong bonus, -20 is a penalty.

IMPORTANT: Return ONLY a valid JSON object, no markdown, no explanation before or after.
Format: {"score": number, "reason": "brief explanation", "factors": {"factor_name": points_awarded}}`;

  const userPrompt = `Rules:\n${rulesText}\n\nLead Data:\n${leadText}`;

  // 4. Ask the gateway and parse its answer. #4787: a provider timeout must
  // not fail the lead (or the batch) — the deterministic profile score is the
  // fallback. A tenant with no provider configured keeps its configuration
  // error, which bulkScoreLeads reports once.
  let finalScore: number;
  let reason = '';
  let factors: Record<string, number> = {};
  let model: string | null = null;

  try {
    const resp = await chat({
      tenantId,
      userId,
      action: 'score_lead',
      system: systemPrompt,
      messages: [{ role: 'user', content: userPrompt }],
      entityType: 'contact',
      entityId: contactId,
      metadata: { rules_count: rules.length },
    });

    // A malformed answer is a failure, not a score: pulling the first number
    // out of prose (a year, "top 50") invented a lead score and persisted it
    // as the model's judgement.
    const jsonMatch = resp.text.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      throw new ScoringParseError(`AI scoring returned no JSON object: ${resp.text.slice(0, 200)}`);
    }
    let parsed: ParsedScore;
    try {
      parsed = JSON.parse(jsonMatch[0]) as ParsedScore;
    } catch {
      throw new ScoringParseError(`AI scoring returned unparseable JSON: ${jsonMatch[0].slice(0, 200)}`);
    }
    if (parsed.score === undefined || Number.isNaN(Number(parsed.score))) {
      throw new ScoringParseError('AI scoring response has no numeric score');
    }

    model = resp.model;
    finalScore = Math.max(0, Math.min(100, Number(parsed.score) || 0));
    reason = parsed.reason ?? '';
    factors = parsed.factors ?? {};
  } catch (err) {
    // The gateway failing is what the fallback is for; an unparseable model
    // answer must surface instead of being laundered into a made-up score.
    if (err instanceof ScoringParseError) throw err;
    if (isProviderConfigState(err)) throw err;
    await logError({ error: err, context: `ai-scoring: deterministic fallback lead=${contactId}`, level: 'warning' });
    const fallback = deterministicContactScore(lead);
    finalScore = fallback.score;
    reason = fallback.reason;
    factors = fallback.factors;
  }

  // 6. #4738: the write goes through the tenant policy. `change` writes now,
  // `recommend` stages exactly one approval request instead, `never` refuses.
  const decision = await authorizeAiWrite({
    tenantId,
    userId,
    actionKind: 'update_field',
    actionId: 'contact_score',
    entityType: 'contact',
    entityId: contactId,
    payload: { score: finalScore, factors, reason },
    summary: `Set contact score to ${finalScore}`,
    baseUpdatedAt: lead.updatedAt ? new Date(lead.updatedAt).toISOString() : null,
    model,
    inputSummary: `Contact score from ${rules.length} scoring rule(s)`,
  });

  if (decision.mode === 'never') {
    return {
      contactId, score: lead.score ?? 0, reason: decision.reason,
      factors: {}, applied: false, mode: 'never', refused: true,
    };
  }
  if (decision.mode === 'recommend') {
    return {
      contactId, score: finalScore, reason,
      factors, applied: false, mode: 'recommend',
      approvalId: decision.approvalId,
    };
  }

  const write = await writeContactScore({
    tenantId,
    contactId,
    score: finalScore,
    factors,
    baseUpdatedAt: lead.updatedAt ?? null,
  });
  if (write.applied) {
    await db.insert(activities).values({
      tenantId,
      userId,
      entityType: 'contact',
      entityId: contactId,
      eventType: 'ai_action_applied',
      description: `AI applied contact score ${finalScore}`,
      metadata: { actionId: 'contact_score', mode: 'change', requestId: null },
    });
  }

  return {
    contactId,
    score: finalScore,
    reason,
    factors,
    applied: write.applied,
    mode: 'change',
  };
}

/**
 * GatewayError codes that mean "this tenant has not configured AI" rather than
 * "this lead could not be scored". Both are thrown before any provider is
 * called, so they repeat identically for every lead in the batch.
 */
function isProviderConfigState(err: unknown): boolean {
  return err instanceof GatewayError
    && (err.code === 'no_provider_enabled' || err.code === 'no_key_for_provider');
}

/**
 * Wall-clock budget for one tenant's batch (#4663).
 *
 * Measured on the dev host: each failing lead paid the gateway's full 30s
 * provider timeout, 20 leads ran sequentially, and the sweep kept a pinned
 * connection for 95s+. With this budget a batch that is only failing stops
 * after the first attempt or two; a healthy batch scores as many leads as fit.
 */
const SCORING_BATCH_BUDGET_MS = 30_000;

/**
 * Bulk score leads for a tenant.
 */
export async function bulkScoreLeads(tenantId: string, userId: string, limit: number = 20) {
  // Find leads that haven't been scored in 24h
  const toScore = await db
    .select({ id: contacts.id })
    .from(contacts)
    .leftJoin(contactScores, eq(contacts.id, contactScores.contactId))
    .where(and(
      eq(contacts.tenantId, tenantId),
      isNull(contacts.deletedAt),
      sql`(${contactScores.lastCalculatedAt} IS NULL OR ${contactScores.lastCalculatedAt} < NOW() - INTERVAL '24 hours')`
    ))
    .limit(limit);

  const results = [];
  let firstError: unknown;
  const startedAt = Date.now();
  for (const lead of toScore) {
    // Bounded batch: one tenant must never hold a sweep connection for minutes.
    if (Date.now() - startedAt >= SCORING_BATCH_BUDGET_MS) break;
    try {
      const res = await scoreLead(tenantId, userId, lead.id);
      results.push(res);
      // #4738: a `never` policy is a workspace-wide configuration state, like
      // a missing provider key: the first refusal already applies to every
      // remaining lead, so do not spend the rest of the batch repeating it.
      if (res.mode === 'never') {
        firstError ??= new Error(res.reason);
        break;
      }
    } catch (err) {
      firstError ??= err;
      // A tenant with no AI provider enabled fails every selected lead on the
      // same configuration check, and this loop logged one row per lead: 80 of
      // the 137 error_logs rows across Oct 1 said the same sentence. The
      // aggregate throw below already carries that reason once per call, so a
      // config-state refusal is not re-recorded per lead. Anything else — a
      // provider 500, an unparseable reply — is a real per-lead failure and
      // stays in the log.
      if (!isProviderConfigState(err)) {
        await logError({ error: err, context: `ai-scoring: bulkScoreLeads lead=${lead.id}` });
      } else {
        // Every remaining lead hits the same missing provider/key: stop instead
        // of repeating the check (and any provider timeout) per lead.
        break;
      }
    }
  }

  // Partial failure still returns what scored. But when every selected lead
  // failed, an empty array is indistinguishable from "nothing was due" — the
  // cron reported ok:true through a tenant having no AI provider configured.
  // #4738: a queued proposal counts as handled; a policy refusal counts as a
  // failure, so `never` cannot report a clean sweep that wrote nothing.
  const handled = results.filter((r) => r.applied || r.mode === 'recommend').length;
  if (toScore.length > 0 && handled === 0) {
    const reason = firstError instanceof Error ? `: ${firstError.message}` : '';
    throw new Error(`lead scoring failed for all ${toScore.length} leads${reason}`);
  }

  return results;
}
