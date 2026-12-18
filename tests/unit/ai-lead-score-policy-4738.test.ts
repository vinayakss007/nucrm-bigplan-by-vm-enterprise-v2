/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4738 follow-up — the AI lead-scoring path obeys the tenant policy at its
 * write: change writes, recommend only files a proposal (no write), never
 * refuses before spending a provider call.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AiActionPolicy, AiWriteMode } from '@/lib/ai/action-kinds';

const TENANT = '11111111-1111-4111-8111-111111111111';
const LEAD = '22222222-2222-4222-8222-222222222222';
const USER = '44444444-4444-4444-8444-444444444444';
const BASE = '2026-01-01T00:00:00.000Z';

const h = vi.hoisted(() => ({
  policy: { default: 'change', actions: {} } as AiActionPolicy,
  decision: { mode: 'change' } as
    | { mode: AiWriteMode }
    | { mode: 'recommend'; approvalId: string; deduped: boolean }
    | { mode: 'never'; reason: string },
  writeResult: { applied: true } as { applied: boolean; reason?: string },
  lead: {} as Record<string, unknown>,
  rules: [] as Record<string, unknown>[],
  chatResponse: { text: '{"score": 91, "reason": "hot lead", "next_action": "call"}' },
  chats: [] as Record<string, unknown>[],
  proposals: [] as Record<string, unknown>[],
  writes: [] as Record<string, unknown>[],
  activities: [] as Record<string, unknown>[],
}));

vi.mock('@/drizzle/db', () => ({
  db: {
    query: {
      leads: { findFirst: () => Promise.resolve(h.lead) },
      leadScoringRules: { findMany: () => Promise.resolve(h.rules) },
    },
    insert: () => ({
      values: (values: Record<string, unknown>) => {
        h.activities.push(values);
        return Promise.resolve();
      },
    }),
  },
}));

vi.mock('@/lib/ai/gateway', () => ({
  chat: (req: Record<string, unknown>) => {
    h.chats.push(req);
    return Promise.resolve(h.chatResponse);
  },
}));

vi.mock('@/lib/ai/action-policy', () => ({
  getTenantAiActionPolicy: () => Promise.resolve(h.policy),
  resolveAiActionMode: (policy: AiActionPolicy, kind: keyof AiActionPolicy['actions']) =>
    policy.actions[kind] ?? policy.default,
}));

vi.mock('@/lib/ai/write-guard', () => ({
  authorizeAiWrite: (proposal: Record<string, unknown>) => {
    h.proposals.push(proposal);
    return Promise.resolve(h.decision);
  },
}));

vi.mock('@/lib/ai/lead-score-write', () => ({
  writeLeadScore: (input: Record<string, unknown>) => {
    h.writes.push(input);
    return Promise.resolve(h.writeResult);
  },
}));

import { computeLeadScore } from '@/lib/ai/lead-scoring';

beforeEach(() => {
  h.policy = { default: 'change', actions: {} };
  h.decision = { mode: 'change' };
  h.writeResult = { applied: true };
  h.lead = {
    id: LEAD, tenantId: TENANT, firstName: 'Ada', lastName: 'Lovelace',
    companyName: 'Analytical', title: 'CEO', source: 'web', leadStatus: 'new',
    email: 'ada@example.com', notes: null, score: 40, updatedAt: new Date(BASE),
    metadata: {}, deletedAt: null,
  };
  h.rules = [];
  h.chatResponse = { text: '{"score": 91, "reason": "hot lead", "next_action": "call"}' };
  h.chats = [];
  h.proposals = [];
  h.writes = [];
  h.activities = [];
});

describe('#4738 AI lead-scoring write policy', () => {
  it('change: writes the AI score through the shared lead writer', async () => {
    const result = await computeLeadScore(TENANT, LEAD, { useAI: true, userId: USER });
    expect(h.chats).toHaveLength(1);
    expect(h.writes).toHaveLength(1);
    expect(h.writes[0]).toMatchObject({
      tenantId: TENANT,
      leadId: LEAD,
      score: 91,
      aiAnalysis: { reason: 'hot lead', next_action: 'call' },
      baseUpdatedAt: new Date(BASE),
    });
    expect(result).toMatchObject({ score: 91, applied: true, mode: 'change' });
    expect(h.activities).toHaveLength(1);
    expect(h.activities[0]).toMatchObject({ eventType: 'ai_action_applied', tenantId: TENANT, entityId: LEAD });
  });

  it('recommend: files a proposal and never writes directly', async () => {
    h.policy = { default: 'recommend', actions: {} };
    h.decision = { mode: 'recommend', approvalId: 'req-1', deduped: false };
    const result = await computeLeadScore(TENANT, LEAD, { useAI: true, userId: USER });
    expect(h.writes).toHaveLength(0);
    expect(h.activities).toHaveLength(0);
    expect(h.proposals).toHaveLength(1);
    expect(h.proposals[0]).toMatchObject({
      tenantId: TENANT,
      userId: USER,
      actionKind: 'update_field',
      actionId: 'lead_score',
      entityType: 'lead',
      entityId: LEAD,
      payload: { score: 91, factors: [], ai_analysis: { reason: 'hot lead', next_action: 'call' } },
      baseUpdatedAt: BASE,
    });
    expect(result).toMatchObject({ score: 91, applied: false, mode: 'recommend', approvalId: 'req-1' });
  });

  it('never: refuses before calling the provider and writes nothing', async () => {
    h.policy = { default: 'never', actions: {} };
    const result = await computeLeadScore(TENANT, LEAD, { useAI: true, userId: USER });
    expect(h.chats).toHaveLength(0);
    expect(h.proposals).toHaveLength(0);
    expect(h.writes).toHaveLength(0);
    expect(h.activities).toHaveLength(1);
    expect(h.activities[0]).toMatchObject({ eventType: 'ai_action_refused', tenantId: TENANT });
    expect(result).toMatchObject({ score: 40, applied: false, mode: 'never', refused: true });
  });

  it('change: a stale base reports not-applied and records no applied activity', async () => {
    h.writeResult = { applied: false, reason: 'stale' };
    const result = await computeLeadScore(TENANT, LEAD, { useAI: true, userId: USER });
    expect(result).toMatchObject({ applied: false, mode: 'change' });
    expect(h.activities).toHaveLength(0);
  });
});
