/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4738 — the AI write boundary. These pin the three policy outcomes:
 * `change` lets the caller write, `recommend` files exactly one pending
 * approval and forbids the write, `never` refuses without proposing. The
 * tenant scope is asserted on the SQL the guard actually emits.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const TENANT = '11111111-1111-4111-8111-111111111111';
const OTHER_TENANT = '99999999-9999-4999-8999-999999999999';
const CONTACT = '22222222-2222-4222-8222-222222222222';
const USER = '44444444-4444-4444-8444-444444444444';
const BASE = '2026-01-01T00:00:00.000Z';

const h = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  pendingRows: [] as unknown[][],
  beforeSelect: null as null | ((where: { sql: string; params: unknown[] }) => void),
  wheres: [] as { sql: string; params: unknown[] }[],
  activities: [] as Record<string, unknown>[],
  requestCalls: [] as unknown[][],
}));

vi.mock('@/drizzle/db', async () => {
  const { PgDialect } = await import('drizzle-orm/pg-core');
  const dialect = new PgDialect({} as never);
  const db: Record<string, unknown> = {
    select: () => {
      const b: Record<string, unknown> = {};
      let where = { sql: '', params: [] as unknown[] };
      b.from = () => b;
      b.where = (p: unknown) => {
        const q = dialect.sqlToQuery(p as never);
        where = { sql: q.sql, params: q.params as unknown[] };
        h.wheres.push(where);
        h.beforeSelect?.(where);
        return b;
      };
      b.limit = () => Promise.resolve(
        where.sql.includes('approval_requests')
          ? h.pendingRows.shift() ?? []
          : [{ settings: h.settings }],
      );
      return b;
    },
    insert: () => ({
      values: (values: Record<string, unknown>) => {
        h.activities.push(values);
        return Promise.resolve();
      },
    }),
  };
  return { db };
});

vi.mock('@/lib/rbac/approval-workflows', () => ({
  requestApproval: (...args: unknown[]) => {
    h.requestCalls.push(args);
    return Promise.resolve({ id: `req-${h.requestCalls.length}`, currentStep: 1 });
  },
}));

import { authorizeAiWrite, type AiWriteProposal } from '@/lib/ai/write-guard';

const proposal = (over: Partial<AiWriteProposal> = {}): AiWriteProposal => ({
  tenantId: TENANT,
  userId: USER,
  actionKind: 'update_field',
  actionId: 'contact_score',
  entityType: 'contact',
  entityId: CONTACT,
  payload: { score: 82, factors: { fit: 10 } },
  summary: 'Set contact score to 82',
  baseUpdatedAt: BASE,
  model: 'test-model',
  inputSummary: '3 scoring rules',
  ...over,
});

beforeEach(() => {
  h.settings = {};
  h.pendingRows = [];
  h.beforeSelect = null;
  h.wheres = [];
  h.activities = [];
  h.requestCalls = [];
});

describe('#4738 authorizeAiWrite', () => {
  it('change: lets the caller write and audits the proposal', async () => {
    h.settings = { ai_action_policy: { default: 'change' } };
    expect(await authorizeAiWrite(proposal())).toEqual({ mode: 'change' });
    expect(h.requestCalls).toHaveLength(0);
    expect(h.activities).toHaveLength(1);
    expect(h.activities[0]).toMatchObject({
      tenantId: TENANT, userId: USER, entityType: 'contact', entityId: CONTACT,
      eventType: 'ai_action_proposed',
    });
  });

  it('recommend: files exactly one approval with the payload, version and proposer', async () => {
    h.settings = { ai_action_policy: { default: 'recommend' } };
    const decision = await authorizeAiWrite(proposal());
    expect(decision).toEqual({ mode: 'recommend', approvalId: 'req-1', deduped: false });
    expect(h.requestCalls).toHaveLength(1);

    const [tenantId, entityType, entityId, ruleId, requestedBy, chain, pendingData] = h.requestCalls[0]!;
    expect(tenantId).toBe(TENANT);
    expect(entityType).toBe('contact');
    expect(entityId).toBe(CONTACT);
    expect(ruleId).toBe('ai:contact_score');
    expect(requestedBy).toBe(USER);
    expect(chain).toEqual([]);
    expect(pendingData).toMatchObject({
      kind: 'ai_action',
      actionId: 'contact_score',
      actionKind: 'update_field',
      payload: { score: 82, factors: { fit: 10 } },
      summary: 'Set contact score to 82',
      baseUpdatedAt: BASE,
      model: 'test-model',
      inputSummary: '3 scoring rules',
      proposedBy: 'ai',
    });
  });

  it('recommend: re-running on the same record reuses the pending request', async () => {
    h.settings = { ai_action_policy: { default: 'recommend' } };
    const first = await authorizeAiWrite(proposal());
    expect(first).toMatchObject({ mode: 'recommend', deduped: false });
    // The queue now holds the request the first call filed.
    h.pendingRows = [[{ id: 'req-1' }]];
    const second = await authorizeAiWrite(proposal());
    expect(second).toEqual({ mode: 'recommend', approvalId: 'req-1', deduped: true });
    expect(h.requestCalls).toHaveLength(1);
    // Only the first proposal is audited; the dedupe adds no second activity.
    expect(h.activities).toHaveLength(1);
  });

  it('never: refuses, proposes nothing and audits the refusal', async () => {
    h.settings = { ai_action_policy: { default: 'never' } };
    const decision = await authorizeAiWrite(proposal());
    expect(decision.mode).toBe('never');
    expect(decision).toMatchObject({ reason: expect.stringContaining('disabled') });
    expect(h.requestCalls).toHaveLength(0);
    expect(h.activities).toHaveLength(1);
    expect(h.activities[0]).toMatchObject({ eventType: 'ai_action_refused', tenantId: TENANT });
  });

  it('never: a per-kind override beats a permissive default', async () => {
    h.settings = { ai_action_policy: { default: 'change', actions: { merge_delete: 'never' } } };
    const decision = await authorizeAiWrite(proposal({ actionKind: 'merge_delete', actionId: 'contact_merge' }));
    expect(decision.mode).toBe('never');
    expect(h.requestCalls).toHaveLength(0);
  });

  it('tenant isolation: the policy read and the dedupe query are scoped to the caller tenant', async () => {
    h.settings = { ai_action_policy: { default: 'recommend' } };
    await authorizeAiWrite(proposal());
    const policyRead = h.wheres.find((w) => w.sql.includes('"tenants"'));
    const dedupe = h.wheres.find((w) => w.sql.includes('approval_requests'));
    expect(policyRead?.params).toContain(TENANT);
    expect(dedupe?.sql).toContain('tenant_id');
    expect(dedupe?.params).toContain(TENANT);
    // Nothing the guard emits may be scoped to a different tenant.
    for (const where of h.wheres) expect(where.params).not.toContain(OTHER_TENANT);
  });

  it('rejects a proposal that names no known action kind', async () => {
    const decision = await authorizeAiWrite(proposal({ actionKind: 'teleport' as never }));
    expect(decision).toEqual({ mode: 'never', reason: 'Unknown AI action' });
    expect(h.requestCalls).toHaveLength(0);
  });
});
