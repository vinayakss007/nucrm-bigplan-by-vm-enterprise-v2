/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4738 — replaying an approved AI proposal. The executor calls the same write
 * service the direct path uses, prefers a stored human correction, carries the
 * record version, and never reports success for an unknown action.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AiActionPendingData } from '@/lib/ai/write-guard';

const TENANT = '11111111-1111-4111-8111-111111111111';
const CONTACT = '22222222-2222-4222-8222-222222222222';
const LEAD = '33333333-3333-4333-8333-333333333333';
const USER = '44444444-4444-4444-8444-444444444444';
const BASE = '2026-01-01T00:00:00.000Z';

const h = vi.hoisted(() => ({
  activities: [] as Record<string, unknown>[],
  writes: [] as Record<string, unknown>[],
  leadWrites: [] as Record<string, unknown>[],
  writeResult: { applied: true } as { applied: boolean; reason?: string },
}));

vi.mock('@/drizzle/db', () => ({
  db: {
    insert: () => ({
      values: (values: Record<string, unknown>) => {
        h.activities.push(values);
        return Promise.resolve();
      },
    }),
  },
}));

vi.mock('@/lib/ai/score-write', () => ({
  writeContactScore: (input: Record<string, unknown>) => {
    h.writes.push(input);
    return Promise.resolve(h.writeResult);
  },
}));

vi.mock('@/lib/ai/lead-score-write', () => ({
  writeLeadScore: (input: Record<string, unknown>) => {
    h.leadWrites.push(input);
    return Promise.resolve(h.writeResult);
  },
}));

import { executeAiAction } from '@/lib/ai/action-executors';

const request = {
  id: 'req-1',
  tenantId: TENANT,
  entityType: 'contact',
  entityId: CONTACT,
  requestedBy: USER,
};

const pending = (over: Partial<AiActionPendingData> = {}): AiActionPendingData => ({
  kind: 'ai_action',
  actionId: 'contact_score',
  actionKind: 'update_field',
  payload: { score: 70, factors: { fit: 1 } },
  summary: 'Set contact score to 70',
  baseUpdatedAt: BASE,
  proposedBy: 'ai',
  ...over,
});

beforeEach(() => {
  h.activities = [];
  h.writes = [];
  h.leadWrites = [];
  h.writeResult = { applied: true };
});

describe('#4738 executeAiAction', () => {
  it('applies the proposal through the shared writer with the record version', async () => {
    const result = await executeAiAction(request, pending(), USER);
    expect(result).toEqual({ applied: true });
    expect(h.writes).toHaveLength(1);
    expect(h.writes[0]).toMatchObject({
      tenantId: TENANT,
      contactId: CONTACT,
      score: 70,
      factors: { fit: 1 },
      baseUpdatedAt: BASE,
    });
    expect(h.activities).toHaveLength(1);
    expect(h.activities[0]).toMatchObject({
      tenantId: TENANT,
      userId: USER,
      entityType: 'contact',
      entityId: CONTACT,
      eventType: 'ai_action_applied',
    });
  });

  it('applies a lead score proposal through the shared lead writer', async () => {
    const result = await executeAiAction(
      { ...request, entityType: 'lead', entityId: LEAD },
      pending({
        actionId: 'lead_score',
        payload: { score: 64, ai_analysis: { reason: 'engaged' } },
        summary: 'Set lead score to 64',
      }),
      USER,
    );
    expect(result).toEqual({ applied: true });
    expect(h.leadWrites).toHaveLength(1);
    expect(h.leadWrites[0]).toMatchObject({
      tenantId: TENANT,
      leadId: LEAD,
      score: 64,
      aiAnalysis: { reason: 'engaged' },
      baseUpdatedAt: BASE,
    });
    expect(h.writes).toHaveLength(0);
  });

  it('replays a stored human correction instead of the original payload', async () => {
    const edited = pending({
      edited: { payload: { score: 55, factors: { fit: 3 } }, by: USER, at: '2026-01-02T00:00:00.000Z', reason: 'too high' },
    });
    await executeAiAction(request, edited, USER);
    expect(h.writes[0]).toMatchObject({ score: 55, factors: { fit: 3 } });
    expect(h.activities[0]).toMatchObject({ metadata: expect.objectContaining({ edited: true }) });
  });

  it('refuses an action with no executor instead of pretending success', async () => {
    const result = await executeAiAction(request, pending({ actionId: 'contact_merge' }), USER);
    expect(result).toEqual({ applied: false, reason: 'no_executor' });
    expect(h.writes).toHaveLength(0);
    expect(h.activities).toHaveLength(0);
  });

  it('rejects an out-of-range score without writing', async () => {
    const result = await executeAiAction(request, pending({ payload: { score: 400 } }), USER);
    expect(result).toEqual({ applied: false, reason: 'invalid_payload' });
    expect(h.writes).toHaveLength(0);
  });

  it('propagates a stale write and records no applied activity', async () => {
    h.writeResult = { applied: false, reason: 'stale' };
    const result = await executeAiAction(request, pending(), USER);
    expect(result).toEqual({ applied: false, reason: 'stale' });
    expect(h.activities).toHaveLength(0);
  });
});
