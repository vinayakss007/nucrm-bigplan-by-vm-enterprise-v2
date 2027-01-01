/**
 * #5304 — the durable outbox for deferred workflow sends (migration 0165).
 *
 * The live proof (crash then sweep delivers once, two concurrent sweeps deliver
 * once) is tests/integration/workflow-outbox-live-5304.test.ts, run against a
 * migrated Postgres. This file pins what can be checked without one: the
 * migration's shape, the claim SQL drizzle actually renders, and the
 * in-process delivery leaving a row it lost the claim on to the sweep.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { fakeOutbox } from '../helpers/workflow-outbox-fake';

const sendEmail = vi.fn();
vi.mock('@/lib/email/service', () => ({ sendEmail: (...a: unknown[]) => sendEmail(...a) }));

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

// The claim and outcome writes open their own tenant transaction; hand them the
// recording client and note which tenant they bound.
const rls = vi.hoisted(() => ({ client: null as unknown, tenants: [] as string[] }));
vi.mock('@/lib/db/rls', () => ({
  NO_USER_SENTINEL: '00000000-0000-0000-0000-000000000000',
  withTenantContext: async (tenantId: string, _userId: string, fn: (tx: unknown) => Promise<unknown>) => {
    rls.tenants.push(tenantId);
    return fn(rls.client);
  },
}));

/** A drizzle client whose pg driver records each statement and returns `rows`. */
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

describe('0165 migration', () => {
  const up = read('drizzle/migrations/0165_workflow_action_outbox.sql');
  const down = read('drizzle/migrations/0165_workflow_action_outbox.down.sql');

  it('creates the tenant-keyed outbox with FORCE RLS and the fail-closed policy (0163 shape)', () => {
    expect(up).toContain('CREATE TABLE IF NOT EXISTS "workflow_action_outbox"');
    expect(up).toContain('"tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE cascade');
    expect(up).toContain('"execution_id" uuid NOT NULL REFERENCES "workflow_executions"("id") ON DELETE cascade');
    expect(up).toContain('ALTER TABLE "workflow_action_outbox" ENABLE ROW LEVEL SECURITY;');
    expect(up).toContain('ALTER TABLE "workflow_action_outbox" FORCE ROW LEVEL SECURITY;');
    expect(up).toContain('CREATE POLICY "tenant_isolation" ON "workflow_action_outbox"');
    expect(up).toMatch(/WITH CHECK \(\s*tenant_id IS NULL\s*OR tenant_id = \(/);
  });

  it('allows only the claim states, and orders a transaction\'s rows by clock_timestamp()', () => {
    expect(up).toContain(`CHECK ("status" IN ('pending', 'sending', 'sent', 'failed'))`);
    expect(up).toContain(`CHECK ("claimed_by" IS NULL OR "claimed_by" IN ('inline', 'sweep'))`);
    expect(up).toContain('"created_at" timestamptz NOT NULL DEFAULT clock_timestamp()');
  });

  it('builds every index CONCURRENTLY and IF NOT EXISTS', () => {
    const indexes = up.match(/CREATE (UNIQUE )?INDEX[^;]*;/g) ?? [];
    expect(indexes).toHaveLength(3);
    for (const stmt of indexes) expect(stmt).toMatch(/^CREATE INDEX CONCURRENTLY IF NOT EXISTS /);
  });

  it('rolls back by dropping the table, and is journalled right after 0164', () => {
    expect(down).toContain('DROP TABLE IF EXISTS "workflow_action_outbox";');
    const tags = (JSON.parse(read('drizzle/migrations/meta/_journal.json')) as { entries: Array<{ tag: string }> })
      .entries.map((e) => e.tag);
    // Adjacency, not "last": later migrations append after 0165.
    const at = tags.indexOf('0165_workflow_action_outbox');
    expect(at).toBeGreaterThan(0);
    expect(tags[at - 1]).toBe('0164_unique_tenant_domains');
  });

  it('is declared in drizzle/schema with the same index names', () => {
    const schema = read('drizzle/schema/automation.ts');
    expect(schema).toContain("export const workflowActionOutbox = pgTable('workflow_action_outbox'");
    for (const name of ['idx_workflow_action_outbox_execution', 'idx_workflow_action_outbox_status_created', 'idx_workflow_action_outbox_tenant']) {
      expect(schema).toContain(`index('${name}')`);
    }
  });
});

describe('claiming a row', () => {
  it('moves it pending -> sending in one UPDATE ... WHERE status = pending RETURNING', async () => {
    const { claimOutboxRow } = await vi.importActual<typeof import('@/lib/automation/workflow-outbox')>('@/lib/automation/workflow-outbox');
    const { db, seen } = recordingDb();
    rls.client = db;
    rls.tenants.length = 0;
    expect(await claimOutboxRow('tenant-1', 'row-1', 'sweep')).toBeNull();
    expect(rls.tenants).toEqual(['tenant-1']);
    expect(seen).toHaveLength(1);
    const [stmt] = seen;
    expect(stmt!.text).toMatch(/^update "workflow_action_outbox" set "status" = \$1, "claimed_by" = \$2, "claimed_at" = \$3 where \("workflow_action_outbox"\."id" = \$4 and "workflow_action_outbox"\."tenant_id" = \$5 and "workflow_action_outbox"\."status" = \$6\) returning /);
    expect(stmt!.values).toEqual(['sending', 'sweep', expect.any(String), 'row-1', 'tenant-1', 'pending']);
  });

  it('records the outcome only on a row still sending, so a late writer cannot overwrite it', async () => {
    const { completeOutboxRow } = await vi.importActual<typeof import('@/lib/automation/workflow-outbox')>('@/lib/automation/workflow-outbox');
    const { db, seen } = recordingDb();
    rls.client = db;
    await completeOutboxRow('tenant-1', 'row-1', 'boom');
    expect(seen[0]!.text).toContain('where ("workflow_action_outbox"."id" = $4 and "workflow_action_outbox"."tenant_id" = $5 and "workflow_action_outbox"."status" = $6)');
    expect(seen[0]!.values).toEqual(['failed', 'boom', expect.any(String), 'row-1', 'tenant-1', 'sending']);
  });
});

vi.mock('@/lib/automation/workflow-outbox', async (orig) =>
  (await import('../helpers/workflow-outbox-fake')).workflowOutboxFake(await orig()));

describe('in-process delivery (deliverDeferredActions)', () => {
  beforeEach(() => {
    fakeOutbox.reset();
    sendEmail.mockReset().mockResolvedValue({ success: true });
  });

  const queued = (id: string, to: string) => ({
    outboxId: id, actionType: 'send_email', data: {}, executionId: 'exec-1', tenantId: 't-1',
    payload: { actionType: 'send_email' as const, to, subject: 's', html: 'h' },
    undo: { kind: 'irreversible' as const, reason: 'sent' },
  });

  it('sends a row it claimed, and leaves one the sweep already claimed (sent once in total)', async () => {
    const { queueOutboxRow, claimOutboxRow } = await import('@/lib/automation/workflow-outbox');
    const { deliverDeferredActions } = await import('@/lib/automation/workflow-action-node');
    const base = { tenantId: 't-1', executionId: 'exec-1', actionType: 'send_email', data: {}, undo: { kind: 'irreversible' as const, reason: 'sent' } };
    const a = await queueOutboxRow({} as never, { ...base, payload: {} });
    const b = await queueOutboxRow({} as never, { ...base, payload: {} });
    // The sweep got to b first.
    expect(await claimOutboxRow('t-1', b, 'sweep')).not.toBeNull();

    const insertValues = vi.fn().mockResolvedValue(undefined);
    const db = { insert: () => ({ values: insertValues }) };
    const failures: string[] = [];
    const left = await deliverDeferredActions(db as never, [queued(a, 'a@x.test'), queued(b, 'b@x.test')], failures);

    expect(left).toBe(1);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(sendEmail).toHaveBeenCalledWith(expect.objectContaining({ to: 'a@x.test' }));
    expect(fakeOutbox.rows.get(a)).toMatchObject({ status: 'sent', claimedBy: 'inline' });
    expect(fakeOutbox.rows.get(b)).toMatchObject({ status: 'sending', claimedBy: 'sweep' });
    expect(failures).toEqual([]);
  });

  it('a refused send marks the row failed and joins the run\'s failures', async () => {
    const { queueOutboxRow } = await import('@/lib/automation/workflow-outbox');
    const { deliverDeferredActions } = await import('@/lib/automation/workflow-action-node');
    sendEmail.mockResolvedValue({ success: false, error: 'bounced' });
    const id = await queueOutboxRow({} as never, { tenantId: 't-1', executionId: 'exec-1', actionType: 'send_email', data: {}, payload: {}, undo: { kind: 'irreversible', reason: 'sent' } });
    const db = { insert: () => ({ values: vi.fn().mockResolvedValue(undefined) }) };
    const failures: string[] = [];
    await deliverDeferredActions(db as never, [queued(id, 'c@x.test')], failures);
    expect(failures).toEqual(['send_email: bounced']);
    expect(fakeOutbox.rows.get(id)).toMatchObject({ status: 'failed', error: 'bounced' });
  });
});

describe('the sweep is wired into the resume-workflow-waits cron', () => {
  it('delivers stale outbox rows before resuming waits', () => {
    const route = read('app/api/cron/resume-workflow-waits/route.ts');
    const outbox = route.indexOf('await deliverStaleWorkflowOutbox()');
    const resume = route.indexOf('await resumeDueWorkflowWaits()');
    expect(outbox).toBeGreaterThan(-1);
    expect(resume).toBeGreaterThan(outbox);
  });
});
