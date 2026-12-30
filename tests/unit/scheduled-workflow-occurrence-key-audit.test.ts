/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * Scheduled workflows run once per occurrence, enforced by a claim (audit).
 *
 * The runner read `workflow_executions` for "already ran" and then executed.
 * Two sweeps that both read before either wrote ran the same occurrence twice.
 * Each occurrence is now claimed with INSERT ... ON CONFLICT DO NOTHING
 * RETURNING on `scheduled_workflow_occurrences (workflow_id, scheduled_for)`
 * (0163), and only the claimer executes.
 *
 * The db mock below models the unique index: the first insert for a key returns
 * a row, every later one returns none. Both sweeps see an empty pre-check, which
 * is the race the read-then-run version lost.
 */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  claimed: new Set<string>(),
  inserts: [] as Array<{ tenantId: string; workflowId: string; scheduledFor: Date }>,
  workflowsRows: [] as Array<{ id: string; triggerConfig: unknown; createdBy: string | null }>,
  execute: vi.fn(async () => ({ ok: true })),
  contexts: [] as Array<{ tenantId: string; userId: string }>,
}));

vi.mock('@/drizzle/db', () => {
  // The workflows read selects `triggerConfig`; the execution pre-check does
  // not and always finds nothing (the race both sweeps win).
  const select = (fields: Record<string, unknown>) => {
    const rows = () => ('triggerConfig' in fields ? h.workflowsRows : []);
    return {
      from: () => ({
        where: () => Object.assign(Promise.resolve(rows()), { limit: async () => rows() }),
      }),
    };
  };
  return {
    db: {
      select,
      insert: () => ({
        values: (v: { tenantId: string; workflowId: string; scheduledFor: Date }) => ({
          onConflictDoNothing: () => ({
            returning: async () => {
              h.inserts.push(v);
              const key = `${v.workflowId}|${v.scheduledFor.toISOString()}`;
              if (h.claimed.has(key)) return [];
              h.claimed.add(key);
              return [{ id: `claim-${h.claimed.size}` }];
            },
          }),
        }),
      }),
    },
  };
});

vi.mock('@/lib/cron/tenant-scope', () => ({
  sweepTenants: async (_name: string, fn: (tenantId: string, userId: string) => Promise<void>) => {
    await fn('tenant-1', 'user-1');
    return { visited: 1, skipped: [], failed: [] };
  },
}));

vi.mock('@/lib/automation/workflow-executor', () => ({ executeWorkflow: h.execute }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn() }));
vi.mock('@/lib/db/rls', async () => {
  const { db } = await import('@/drizzle/db');
  return {
    withTenantContext: async (tenantId: string, userId: string, fn: (tx: unknown) => Promise<unknown>) => {
      h.contexts.push({ tenantId, userId });
      return fn(db);
    },
  };
});

import { runDueScheduledWorkflows } from '@/lib/automation/scheduled-workflows';

const ROOT = new URL('../..', import.meta.url).pathname;
const read = (p: string) => readFileSync(`${ROOT}${p}`, 'utf8');

describe('scheduled workflow occurrence claim (audit)', () => {
  beforeEach(() => {
    h.claimed.clear();
    h.inserts.length = 0;
    h.contexts.length = 0;
    h.execute.mockClear();
    h.workflowsRows = [{ id: 'wf-1', triggerConfig: { cron: '*/5 * * * *' }, createdBy: 'owner-1' }];
  });

  it('two overlapping sweeps for the same tick execute the workflow once', async () => {
    const now = new Date('2027-03-01T09:02:30.000Z');
    const [a, b] = await Promise.all([runDueScheduledWorkflows(now), runDueScheduledWorkflows(now)]);

    expect(h.execute).toHaveBeenCalledTimes(1);
    expect(a.ran + b.ran).toBe(1);
    expect(a.alreadyRan + b.alreadyRan).toBe(1);
    expect(h.inserts).toHaveLength(2);
  });

  it('keys the claim on the cron tick, not the sweep time', async () => {
    await runDueScheduledWorkflows(new Date('2027-03-01T09:02:30.123Z'));
    await runDueScheduledWorkflows(new Date('2027-03-01T09:04:59.999Z'));

    // Both sweeps fall in the 09:00 tick, so they compute the same key.
    expect(h.inserts.map((i) => i.scheduledFor.toISOString())).toEqual([
      '2027-03-01T09:00:00.000Z',
      '2027-03-01T09:00:00.000Z',
    ]);
    expect(h.inserts[0]).toMatchObject({ tenantId: 'tenant-1', workflowId: 'wf-1' });
    // The claim binds the swept tenant's context itself.
    expect(h.contexts).toEqual([
      { tenantId: 'tenant-1', userId: 'user-1' },
      { tenantId: 'tenant-1', userId: 'user-1' },
    ]);
    expect(h.execute).toHaveBeenCalledTimes(1);
  });

  it('a later tick is a new occurrence and runs again', async () => {
    await runDueScheduledWorkflows(new Date('2027-03-01T09:02:00.000Z'));
    await runDueScheduledWorkflows(new Date('2027-03-01T09:06:00.000Z'));
    expect(h.execute).toHaveBeenCalledTimes(2);
    expect(h.execute.mock.calls.map((c) => (c as unknown as [{ inputData: { scheduledAt: string } }])[0].inputData.scheduledAt))
      .toEqual(['2027-03-01T09:00:00.000Z', '2027-03-01T09:05:00.000Z']);
  });

  it('the claim is made before executing, with ON CONFLICT DO NOTHING RETURNING', () => {
    const src = read('lib/automation/scheduled-workflows.ts');
    expect(src).toContain('.insert(scheduledWorkflowOccurrences)');
    expect(src).toContain('.onConflictDoNothing({');
    expect(src).toContain('.returning(');
    expect(src.indexOf('claimOccurrence(tenantId, userId, workflow.id, dueAt)'))
      .toBeLessThan(src.indexOf('await executeWorkflow('));
  });

  it('0163 creates the table with an absolute unique key and fail-closed FORCE RLS', () => {
    const up = read('drizzle/migrations/0163_scheduled_workflow_occurrences.sql');
    expect(up).toContain('CREATE TABLE IF NOT EXISTS "scheduled_workflow_occurrences"');
    expect(up).toMatch(/CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "uq_scheduled_workflow_occurrences" ON "scheduled_workflow_occurrences" \("workflow_id", "scheduled_for"\);/);
    expect(up).toContain('ALTER TABLE "scheduled_workflow_occurrences" ENABLE ROW LEVEL SECURITY;');
    expect(up).toContain('ALTER TABLE "scheduled_workflow_occurrences" FORCE ROW LEVEL SECURITY;');
    expect(up).toContain('CREATE POLICY "tenant_isolation" ON "scheduled_workflow_occurrences"');
    expect(up).toContain("current_setting('app.current_tenant', true)");

    const down = read('drizzle/migrations/0163_scheduled_workflow_occurrences.down.sql');
    expect(down).toContain('DROP TABLE IF EXISTS "scheduled_workflow_occurrences";');

    const journal = JSON.parse(read('drizzle/migrations/meta/_journal.json')) as { entries: Array<{ tag: string }> };
    expect(journal.entries.map((e) => e.tag)).toContain('0163_scheduled_workflow_occurrences');

    const schema = read('drizzle/schema/automation.ts');
    expect(schema).toContain("uniqueIndex('uq_scheduled_workflow_occurrences').on(table.workflowId, table.scheduledFor)");
  });
});
