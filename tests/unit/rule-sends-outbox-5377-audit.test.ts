/**
 * #5377 — rules-engine sends are durable: they go through workflow_action_outbox
 * (migration 0167 lets a row reference an automation run instead of a workflow
 * execution) instead of an in-memory queue.
 *
 * The live proof (crash then the sweep delivers once, two concurrent sweeps
 * deliver once, failures reach the run) is
 * tests/integration/rule-sends-outbox-live-5377.test.ts. This file pins the
 * migration, the drizzle declaration, the SQL drizzle renders for the rule
 * insert and finalise, and the in-process delivery leaving a row it lost the
 * claim on to the sweep.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { getTableConfig } from 'drizzle-orm/pg-core';
import { workflowActionOutbox } from '@/drizzle/schema/automation';
import { fakeOutbox } from '../helpers/workflow-outbox-fake';

const sendEmail = vi.fn();
vi.mock('@/lib/email/service', () => ({ sendEmail: (...a: unknown[]) => sendEmail(...a) }));

// The fake writes a finalised rule run's status on `db`; record it instead of connecting.
const runUpdates = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock('@/drizzle/db', () => ({
  db: { update: () => ({ set: (set: Record<string, unknown>) => ({ where: async () => { runUpdates.push(set); } }) }) },
}));

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

const rls = vi.hoisted(() => ({ client: null as unknown, tenants: [] as string[] }));
vi.mock('@/lib/db/rls', () => ({
  NO_USER_SENTINEL: '00000000-0000-0000-0000-000000000000',
  withTenantContext: async (tenantId: string, _userId: string, fn: (tx: unknown) => Promise<unknown>) => {
    rls.tenants.push(tenantId);
    return fn(rls.client);
  },
}));

/** A drizzle client whose pg driver records each statement and returns `rows` (array rows for selects). */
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

describe('0167 migration', () => {
  const up = read('drizzle/migrations/0167_rule_sends_outbox.sql');
  const down = read('drizzle/migrations/0167_rule_sends_outbox.down.sql');

  it('lets a row belong to an automation run instead of a workflow execution, never both or neither', () => {
    expect(up).toContain('ALTER TABLE "workflow_action_outbox" ALTER COLUMN "execution_id" DROP NOT NULL;');
    expect(up).toContain('ADD COLUMN IF NOT EXISTS "automation_run_id" uuid REFERENCES "automation_runs"("id") ON DELETE cascade;');
    expect(up).toContain('ADD CONSTRAINT "chk_workflow_action_outbox_one_run" CHECK (num_nonnulls("execution_id", "automation_run_id") = 1) NOT VALID;');
    expect(up).toContain('ALTER TABLE "workflow_action_outbox" VALIDATE CONSTRAINT "chk_workflow_action_outbox_one_run";');
  });

  it('indexes automation_run_id online, rebuilding an INVALID leftover', () => {
    expect(up).toContain('CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_workflow_action_outbox_automation_run" ON "workflow_action_outbox" ("automation_run_id") WHERE "automation_run_id" IS NOT NULL;');
    expect(up.indexOf("NOT i.indisvalid")).toBeLessThan(up.indexOf('CREATE INDEX CONCURRENTLY'));
  });

  it('rolls back only once no rule send is pending or sending', () => {
    expect(down).toMatch(/RAISE EXCEPTION '0167 rollback: % rule send\(s\) are still pending or sending/);
    expect(down.indexOf('RAISE EXCEPTION')).toBeLessThan(down.indexOf('DROP COLUMN IF EXISTS "automation_run_id"'));
    expect(down).toContain('DROP INDEX CONCURRENTLY IF EXISTS "idx_workflow_action_outbox_automation_run";');
    expect(down).toContain('ALTER TABLE "workflow_action_outbox" ALTER COLUMN "execution_id" SET NOT NULL;');
  });

  it('is journalled right after 0166 (this branch is stacked on #5401)', () => {
    const tags = (JSON.parse(read('drizzle/migrations/meta/_journal.json')) as { entries: Array<{ tag: string }> })
      .entries.map((e) => e.tag);
    const at = tags.indexOf('0167_rule_sends_outbox');
    expect(at).toBeGreaterThan(0);
    expect(tags[at - 1]).toBe('0166_purge_trash_fk_blockers');
  });

  it('is declared in drizzle/schema: execution_id nullable, automation_run_id cascades, partial index', () => {
    const cfg = getTableConfig(workflowActionOutbox);
    expect(cfg.columns.find((c) => c.name === 'execution_id')?.notNull).toBe(false);
    const fk = cfg.foreignKeys.find((f) => f.reference().columns.some((c) => c.name === 'automation_run_id'));
    expect(fk?.onDelete).toBe('cascade');
    expect(getTableConfig(fk!.reference().foreignTable).name).toBe('automation_runs');
    expect(cfg.indexes.map((i) => i.config.name)).toContain('idx_workflow_action_outbox_automation_run');
  });
});

describe('rule rows: insert and finalise SQL', () => {
  it('queues a rule send with automation_run_id and no execution_id', async () => {
    const { queueRuleOutboxRow } = await vi.importActual<typeof import('@/lib/automation/workflow-outbox')>('@/lib/automation/workflow-outbox');
    const { db, seen } = recordingDb([[['row-1']]]);
    const payload = { actionType: 'send_email', mail: { to: 'a@x.test', subject: 's', html: 'h' } };
    expect(await queueRuleOutboxRow(db, { tenantId: 't-1', automationRunId: 'run-1', actionType: 'send_email', payload })).toBe('row-1');
    expect(seen[0]!.text).toMatch(/^insert into "workflow_action_outbox" \("id", "tenant_id", "execution_id", "automation_run_id", "action_type", "payload", /);
    // execution_id renders as `default` (NULL): only the rule run id is bound.
    expect(seen[0]!.text).toContain('values (default, $1, default, $2, $3, $4,');
    expect(seen[0]!.values.slice(0, 4)).toEqual(['t-1', 'run-1', 'send_email', JSON.stringify(payload)]);
  });

  it('finalise locks the running run, waits while a row is open, and writes nothing then', async () => {
    const { finaliseRuleRunIfDrained } = await vi.importActual<typeof import('@/lib/automation/workflow-outbox')>('@/lib/automation/workflow-outbox');
    const { db, seen } = recordingDb([[[null]], [['row-open']]]);
    rls.client = db;
    rls.tenants.length = 0;
    expect(await finaliseRuleRunIfDrained('t-1', 'run-1')).toBe(false);
    expect(rls.tenants).toEqual(['t-1']);
    expect(seen[0]!.text).toMatch(/from "automation_runs" where \("automation_runs"\."id" = \$1 and "automation_runs"\."tenant_id" = \$2 and "automation_runs"\."status" = \$3\) limit \$4 for update$/);
    expect(seen[0]!.values).toEqual(['run-1', 't-1', 'running', 1]);
    expect(seen[1]!.text).toContain('"workflow_action_outbox"."automation_run_id" = $1 and "workflow_action_outbox"."tenant_id" = $2 and "workflow_action_outbox"."status" in ($3, $4)');
    expect(seen.some((s) => s.text.startsWith('update'))).toBe(false);
  });

  it('a drained run gets its in-transaction failures plus its failed sends, once', async () => {
    const { finaliseRuleRunIfDrained } = await vi.importActual<typeof import('@/lib/automation/workflow-outbox')>('@/lib/automation/workflow-outbox');
    const { db, seen } = recordingDb([
      [['fire_webhook: no url configured']],
      [],
      [['send_email', 'send_email: bounced'], ['send_sms', 'delivery outcome unknown: the worker stopped while sending']],
      [],
    ]);
    rls.client = db;
    expect(await finaliseRuleRunIfDrained('t-1', 'run-1')).toBe(true);
    const update = seen.find((s) => s.text.startsWith('update "automation_runs"'));
    expect(update!.values.slice(0, 2)).toEqual([
      'failed',
      'fire_webhook: no url configured; send_email: bounced; send_sms: delivery outcome unknown: the worker stopped while sending',
    ]);
  });

  it('a run no longer running is left alone (another finisher won)', async () => {
    const { finaliseRuleRunIfDrained } = await vi.importActual<typeof import('@/lib/automation/workflow-outbox')>('@/lib/automation/workflow-outbox');
    const { db, seen } = recordingDb([[]]);
    rls.client = db;
    expect(await finaliseRuleRunIfDrained('t-1', 'run-1')).toBe(false);
    expect(seen).toHaveLength(1);
  });
});

vi.mock('@/lib/automation/workflow-outbox', async (orig) =>
  (await import('../helpers/workflow-outbox-fake')).workflowOutboxFake(await orig()));

describe('in-process delivery (deliverRuleSends)', () => {
  beforeEach(() => {
    fakeOutbox.reset();
    runUpdates.length = 0;
    sendEmail.mockReset().mockResolvedValue({ success: true });
  });

  const mail = (to: string) => ({ actionType: 'send_email' as const, mail: { to, subject: 's', html: 'h' } });

  it('sends the rows it claimed, leaves one the sweep already claimed, and finalises only when drained', async () => {
    const { queueRuleSends, deliverRuleSends } = await import('@/lib/automation/rule-sends');
    const { claimOutboxRow, completeOutboxRow } = await import('@/lib/automation/workflow-outbox');
    const [a, b] = await queueRuleSends({} as never, 't-1', 'run-1', [mail('a@x.test'), mail('b@x.test')]);
    expect(fakeOutbox.rows.get(a!)).toMatchObject({ automationRunId: 'run-1', executionId: null, status: 'pending' });
    // The sweep got to b first.
    expect(await claimOutboxRow('t-1', b!, 'sweep')).not.toBeNull();

    await deliverRuleSends('t-1', 'run-1', [a!, b!]);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(sendEmail).toHaveBeenCalledWith(expect.objectContaining({ to: 'a@x.test' }));
    expect(fakeOutbox.rows.get(a!)).toMatchObject({ status: 'sent', claimedBy: 'inline' });
    expect(fakeOutbox.rows.get(b!)).toMatchObject({ status: 'sending', claimedBy: 'sweep' });
    // b is still in flight: the run is not finalised yet.
    expect(fakeOutbox.finalisedRuleRuns.has('run-1')).toBe(false);

    await completeOutboxRow('t-1', b!, null);
    const { finaliseRuleRunIfDrained } = await import('@/lib/automation/workflow-outbox');
    expect(await finaliseRuleRunIfDrained('t-1', 'run-1')).toBe(true);
    expect(await finaliseRuleRunIfDrained('t-1', 'run-1')).toBe(false);
    expect(runUpdates).toEqual([{ status: 'success', errorMessage: null }]);
  });

  it('a refused send marks the row failed with the prefixed reason', async () => {
    const { queueRuleSends, deliverRuleSends } = await import('@/lib/automation/rule-sends');
    sendEmail.mockResolvedValue({ success: false, error: 'bounced' });
    const [id] = await queueRuleSends({} as never, 't-1', 'run-2', [mail('c@x.test')]);
    await deliverRuleSends('t-1', 'run-2', [id!]);
    expect(fakeOutbox.rows.get(id!)).toMatchObject({ status: 'failed', error: 'send_email: bounced' });
    expect(runUpdates).toEqual([{ status: 'failed', errorMessage: 'send_email: bounced' }]);
  });
});

describe('wiring', () => {
  it('the engine queues the sends on the rule transaction, after the run row, and delivers after commit', () => {
    const engine = read('lib/automation/engine.ts');
    const runInsert = engine.indexOf("await tx.insert(automationRuns).values({ ...runRow, id: runId, status: 'running' });");
    const queue = engine.indexOf('outboxIds = await queueRuleSends(tx, payload.tenantId, runId, sends);');
    const deliver = engine.indexOf('if (outboxIds.length > 0) await deliverRuleSends(payload.tenantId, runId, outboxIds);');
    expect(runInsert).toBeGreaterThan(-1);
    expect(queue).toBeGreaterThan(runInsert);
    expect(deliver).toBeGreaterThan(queue);
  });

  it('the sweep delivers rule rows with deliverClaimedRuleSend and finalises their runs', () => {
    const sweep = read('lib/automation/workflow-outbox-sweep.ts');
    expect(sweep).toContain('error = await deliverClaimedRuleSend(row);');
    expect(sweep).toContain('if (await finaliseRuleRunIfDrained(tenantId, automationRunId)) result.finalised++;');
    expect(sweep).toContain('.returning({ executionId: workflowActionOutbox.executionId, automationRunId: workflowActionOutbox.automationRunId })');
  });
});
