/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4738 — an approved AI proposal is replayed by the approval producer, and a
 * rejected one writes nothing. `applyApprovedChange` is the single entry the
 * approvals PATCH route calls, so this pins the dispatch, not the executor.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const TENANT = '11111111-1111-4111-8111-111111111111';
const CONTACT = '22222222-2222-4222-8222-222222222222';
const USER = '44444444-4444-4444-8444-444444444444';

const h = vi.hoisted(() => ({
  execCalls: [] as unknown[][],
  execResult: { applied: true } as { applied: boolean; reason?: string },
}));

vi.mock('@/drizzle/db', () => ({ db: {} }));

vi.mock('@/lib/ai/action-executors', () => ({
  executeAiAction: (...args: unknown[]) => {
    h.execCalls.push(args);
    return Promise.resolve(h.execResult);
  },
}));

import { applyApprovedChange } from '@/lib/rbac/approval-producer';

const pendingData = {
  kind: 'ai_action',
  actionId: 'contact_score',
  actionKind: 'update_field',
  payload: { score: 70 },
  summary: 'Set contact score to 70',
  baseUpdatedAt: '2026-01-01T00:00:00.000Z',
  proposedBy: 'ai',
};

const request = {
  id: 'req-1',
  tenantId: TENANT,
  entityType: 'contact',
  entityId: CONTACT,
  status: 'approved',
  requestedBy: USER,
  pendingData,
};

beforeEach(() => {
  h.execCalls = [];
  h.execResult = { applied: true };
});

describe('#4738 applyApprovedChange dispatches AI proposals', () => {
  it('replays an approved AI proposal through its executor', async () => {
    expect(await applyApprovedChange(request, USER)).toEqual({ applied: true });
    expect(h.execCalls).toHaveLength(1);
    expect(h.execCalls[0]![0]).toMatchObject({ id: 'req-1', tenantId: TENANT, entityId: CONTACT });
    expect(h.execCalls[0]![1]).toMatchObject({ kind: 'ai_action', actionId: 'contact_score' });
    expect(h.execCalls[0]![2]).toBe(USER);
  });

  it('writes nothing for a rejected request', async () => {
    expect(await applyApprovedChange({ ...request, status: 'rejected' }, USER))
      .toEqual({ applied: false, reason: 'not_final' });
    expect(h.execCalls).toHaveLength(0);
  });

  it('writes nothing for an intermediate chain step', async () => {
    expect(await applyApprovedChange({ ...request, status: 'pending' }, USER))
      .toEqual({ applied: false, reason: 'not_final' });
    expect(h.execCalls).toHaveLength(0);
  });

  it('reports a failed replay rather than a silent success', async () => {
    h.execResult = { applied: false, reason: 'stale' };
    expect(await applyApprovedChange(request, USER)).toEqual({ applied: false, reason: 'stale' });
  });

  it('ignores a malformed AI pending blob', async () => {
    expect(await applyApprovedChange({ ...request, pendingData: { kind: 'ai_action' } }, USER))
      .toEqual({ applied: false, reason: 'no_staged_change' });
    expect(h.execCalls).toHaveLength(0);
  });
});
