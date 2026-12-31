/**
 * The workflow outbox scopes every delivery statement to the tenant itself,
 * not only through RLS (CI flake of rule-sends-outbox-live-5377: "two
 * concurrent sweeps ... finalise the run once" left the run 'running').
 *
 * Root cause: on a connection that bypasses RLS (CI's `postgres` superuser, a
 * self-hosted install on a superuser or BYPASSRLS role) the sweep's stuck-row
 * UPDATE and due-row SELECT had no tenant_id filter, so tenant X's pass
 * claimed tenant Y's rule rows, sent them, and then called
 * finaliseRuleRunIfDrained(X, runOfY). That lock matched no row (the run is
 * Y's), so nothing finalised it; Y's own pass had already looked while the
 * row was still 'sending'. The run stayed 'running' forever.
 *
 * This file renders the SQL each statement sends and checks the tenant
 * predicate is there. The live proof is in
 * tests/integration/rule-sends-outbox-live-5377.test.ts ("a sweep for another
 * tenant ...").
 */
import { describe, it, expect, vi } from 'vitest';
import { drizzle } from 'drizzle-orm/node-postgres';

vi.mock('@/drizzle/db', () => ({ db: {} }));
vi.mock('@/lib/cache', () => ({ acquireLock: async () => ({ acquired: false }) }));
vi.mock('@/lib/cron/tenant-scope', () => ({ sweepTenants: async () => ({ visited: 0, skipped: [], failed: [] }) }));
vi.mock('@/lib/automation/workflow-action-node', () => ({ deliverClaimedAction: async () => null }));
vi.mock('@/lib/automation/rule-sends', () => ({ deliverClaimedRuleSend: async () => null }));

const rls = vi.hoisted(() => ({ client: null as unknown, tenants: [] as string[] }));
vi.mock('@/lib/db/rls', () => ({
  NO_USER_SENTINEL: '00000000-0000-0000-0000-000000000000',
  withTenantContext: async (tenantId: string, _userId: string, fn: (tx: unknown) => Promise<unknown>) => {
    rls.tenants.push(tenantId);
    return fn(rls.client);
  },
}));

/** A drizzle client whose pg driver records each statement and returns `rows` (array rows). */
function recordingDb(rows: unknown[][] = []) {
  const seen: Array<{ text: string; values: unknown[] }> = [];
  const client = {
    query: async (q: { text: string }, values: unknown[]) => {
      seen.push({ text: q.text, values });
      return { rows: rows.shift() ?? [], fields: [], rowCount: 0 };
    },
  };
  rls.client = drizzle(client as never);
  rls.tenants.length = 0;
  return seen;
}

const outbox = () => import('@/lib/automation/workflow-outbox');
const T = 't-mine';

describe('claim and outcome are scoped to the tenant', () => {
  it('claimOutboxRow matches id, tenant and pending', async () => {
    const seen = recordingDb([[]]);
    expect(await (await outbox()).claimOutboxRow(T, 'row-1', 'sweep')).toBeNull();
    expect(seen[0]!.text).toContain('where ("workflow_action_outbox"."id" = $4 and "workflow_action_outbox"."tenant_id" = $5 and "workflow_action_outbox"."status" = $6)');
    expect(seen[0]!.values.slice(3)).toEqual(['row-1', T, 'pending']);
  });

  it('completeOutboxRow matches id, tenant and sending', async () => {
    const seen = recordingDb([[]]);
    await (await outbox()).completeOutboxRow(T, 'row-1', null);
    expect(seen[0]!.text).toMatch(/where \("workflow_action_outbox"\."id" = \$\d+ and "workflow_action_outbox"\."tenant_id" = \$\d+ and "workflow_action_outbox"\."status" = \$\d+\)$/);
    expect(seen[0]!.values.slice(-3)).toEqual(['row-1', T, 'sending']);
  });
});

describe('finalisers read only the tenant\'s rows', () => {
  it('finaliseRuleRunIfDrained: the open-row check and the failure read carry the tenant', async () => {
    const seen = recordingDb([[[null]], [], [], []]);
    expect(await (await outbox()).finaliseRuleRunIfDrained(T, 'run-1')).toBe(true);
    expect(seen[0]!.text).toContain('"automation_runs"."tenant_id" = $2');
    expect(seen[1]!.text).toContain('"workflow_action_outbox"."automation_run_id" = $1 and "workflow_action_outbox"."tenant_id" = $2 and "workflow_action_outbox"."status" in ($3, $4)');
    expect(seen[1]!.values.slice(0, 2)).toEqual(['run-1', T]);
    expect(seen[2]!.text).toContain('"workflow_action_outbox"."automation_run_id" = $1 and "workflow_action_outbox"."tenant_id" = $2 and "workflow_action_outbox"."status" = $3');
  });

  it('finaliseIfDrained: the execution lock and the open-row check carry the tenant', async () => {
    const seen = recordingDb([[], []]);
    expect(await (await outbox()).finaliseIfDrained(T, 'exec-1')).toBe(false);
    expect(seen[0]!.text).toMatch(/where \("workflow_executions"\."id" = \$1 and "workflow_executions"\."tenant_id" = \$2 and "workflow_executions"\."status" = \$3\) limit \$4 for update$/);
    expect(seen[0]!.values).toEqual(['exec-1', T, 'running', 1]);
  });
});

describe('the sweep only takes the tenant\'s own rows', () => {
  it('the stuck-row UPDATE and the due-row SELECT both filter on tenant_id', async () => {
    const { sweepTenantOutbox, emptyOutboxSweep } = await import('@/lib/automation/workflow-outbox-sweep');
    const seen = recordingDb([[], []]);
    await sweepTenantOutbox(T, 'u-1', new Date('2026-12-31T12:00:00Z'), emptyOutboxSweep());
    expect(rls.tenants).toEqual([T, T]);
    expect(seen).toHaveLength(2);
    const [stuck, due] = seen;
    expect(stuck!.text).toMatch(/^update "workflow_action_outbox" set .* where \("workflow_action_outbox"\."tenant_id" = \$\d+ and "workflow_action_outbox"\."status" = \$\d+ and "workflow_action_outbox"\."claimed_at" < \$\d+\)/);
    expect(stuck!.values).toContain(T);
    expect(due!.text).toContain('where ("workflow_action_outbox"."tenant_id" = $1 and "workflow_action_outbox"."status" = $2 and "workflow_action_outbox"."created_at" < $3)');
    expect(due!.values.slice(0, 2)).toEqual([T, 'pending']);
  });
});
