/**
 * #5341 — retention purge for workflow_action_outbox (0165).
 *
 * The live proof (old rows deleted, recent and unfinished kept, two concurrent
 * purges) is tests/integration/workflow-outbox-purge-5341.test.ts. This file
 * pins what needs no database: the retention setting, the SQL drizzle renders
 * for one batch, the batch loop, and the hourly slot gating the sweep.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';

const rls = vi.hoisted(() => ({ client: null as unknown, tenants: [] as string[] }));
vi.mock('@/lib/db/rls', () => ({
  NO_USER_SENTINEL: '00000000-0000-0000-0000-000000000000',
  withTenantContext: async (tenantId: string, _userId: string, fn: (tx: unknown) => Promise<unknown>) => {
    rls.tenants.push(tenantId);
    return fn(rls.client);
  },
}));

const lock = vi.hoisted(() => ({ acquired: true, calls: [] as Array<[string, number]> }));
vi.mock('@/lib/cache', () => ({
  acquireLock: async (key: string, ttl: number) => {
    lock.calls.push([key, ttl]);
    return lock.acquired ? { acquired: true, value: 'v' } : { acquired: false, value: '', reason: 'held' };
  },
}));

const sweepBodies = vi.hoisted(() => ({ tenants: [] as string[] }));
vi.mock('@/lib/cron/tenant-scope', () => ({
  sweepTenants: async (_c: string, body: (t: string, u: string) => Promise<void>) => {
    for (const t of sweepBodies.tenants) await body(t, 'user-1');
    return { visited: sweepBodies.tenants.length, skipped: [], failed: [] };
  },
}));
vi.mock('@/drizzle/db', () => ({ db: {} }));
vi.mock('@/lib/automation/workflow-action-node', () => ({ deliverClaimedAction: vi.fn() }));

/** A drizzle client whose pg driver records each statement and returns `rows` in turn. */
function recordingDb(rows: unknown[][] = []) {
  const seen: Array<{ text: string; values: unknown[] }> = [];
  const client = {
    query: async (q: { text: string }, values: unknown[]) => {
      seen.push({ text: q.text, values });
      return { rows: rows.shift() ?? [], fields: [], rowCount: 0 };
    },
  };
  return { db: drizzle(client as never), seen };
}
const ids = (n: number) => Array.from({ length: n }, (_, i) => [`id-${i}`]);

const mod = () => import('@/lib/automation/workflow-outbox-sweep');

beforeEach(() => {
  rls.tenants.length = 0;
  lock.calls.length = 0;
  lock.acquired = true;
  sweepBodies.tenants = [];
});

describe('WORKFLOW_OUTBOX_RETENTION_DAYS', () => {
  it('defaults to 30 and accepts only whole days >= 1', async () => {
    const { outboxRetentionDays } = await mod();
    expect(outboxRetentionDays(undefined)).toBe(30);
    expect(outboxRetentionDays('')).toBe(30);
    expect(outboxRetentionDays('7')).toBe(7);
    for (const bad of ['0', '-3', '1.5', 'abc']) expect(outboxRetentionDays(bad)).toBe(30);
  });

  it('is documented in .env.example', () => {
    expect(readFileSync(join(process.cwd(), '.env.example'), 'utf8')).toContain('WORKFLOW_OUTBOX_RETENTION_DAYS=30');
  });
});

describe('purgeTenantOutbox', () => {
  it('deletes one batch of old sent/failed rows of the tenant, SKIP LOCKED, in its tenant context', async () => {
    const { purgeTenantOutbox } = await mod();
    const { db, seen } = recordingDb([ids(3)]);
    rls.client = db;
    const before = new Date('2026-01-01T00:00:00Z');
    expect(await purgeTenantOutbox('tenant-1', 'user-1', before)).toBe(3);
    expect(rls.tenants).toEqual(['tenant-1']);
    expect(seen).toHaveLength(1);
    const { text, values } = seen[0]!;
    expect(text).toMatch(/^delete from "workflow_action_outbox" where "workflow_action_outbox"\."id" in \(select "id" from "workflow_action_outbox" where \("workflow_action_outbox"\."tenant_id" = \$1 and "workflow_action_outbox"\."status" in \(\$2, \$3\) and "workflow_action_outbox"\."created_at" < \$4\) limit \$5 for update skip locked\) returning "id"$/);
    expect(values).toEqual(['tenant-1', 'sent', 'failed', before.toISOString(), 1000]);
  });

  it('repeats full batches until a short one, capped per run', async () => {
    const { purgeTenantOutbox, OUTBOX_PURGE_MAX_BATCHES } = await mod();
    let r = recordingDb([ids(1000), ids(1000), ids(10)]);
    rls.client = r.db;
    expect(await purgeTenantOutbox('t', 'u', new Date())).toBe(2010);
    expect(r.seen).toHaveLength(3);

    r = recordingDb(Array.from({ length: OUTBOX_PURGE_MAX_BATCHES + 5 }, () => ids(1000)));
    rls.client = r.db;
    expect(await purgeTenantOutbox('t', 'u', new Date())).toBe(OUTBOX_PURGE_MAX_BATCHES * 1000);
    expect(r.seen).toHaveLength(OUTBOX_PURGE_MAX_BATCHES);
  });
});

describe('the sweep purges at most once an hour', () => {
  it('takes a one-hour slot; without it no delete runs', async () => {
    const { deliverStaleWorkflowOutbox, OUTBOX_PURGE_LOCK_KEY } = await mod();
    sweepBodies.tenants = ['t-1'];
    lock.acquired = false;
    // stuck-update and due-select return nothing; any further statement would be a purge.
    let r = recordingDb();
    rls.client = r.db;
    const skipped = await deliverStaleWorkflowOutbox(new Date());
    expect(lock.calls).toEqual([[OUTBOX_PURGE_LOCK_KEY, 3600]]);
    expect(skipped).toMatchObject({ purgeRan: false, purged: 0 });
    expect(r.seen.some((s) => s.text.startsWith('delete'))).toBe(false);

    lock.acquired = true;
    r = recordingDb([[], [], ids(4)]);
    rls.client = r.db;
    const now = new Date('2026-03-01T00:00:00Z');
    const ran = await deliverStaleWorkflowOutbox(now);
    expect(ran).toMatchObject({ purgeRan: true, purged: 4 });
    const del = r.seen.find((s) => s.text.startsWith('delete'));
    expect(del!.values[3]).toBe(new Date(now.getTime() - 30 * 86_400_000).toISOString());
  });

  it('the cron route reports the purge', () => {
    const route = readFileSync(join(process.cwd(), 'app/api/cron/resume-workflow-waits/route.ts'), 'utf8');
    expect(route).toContain('purged: outbox.purged,');
    expect(route).toContain('purge_ran: outbox.purgeRan,');
  });
});
