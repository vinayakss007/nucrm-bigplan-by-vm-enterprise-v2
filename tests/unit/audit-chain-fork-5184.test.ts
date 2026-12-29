/**
 * #5184: the audit hash chain must not fork, and the checks around it must tell a
 * race fork apart from tampering.
 *
 * Covers: the migration, the drizzle schema and AUDIT_CHAIN_UNIQUE_SINCE agree;
 * the write path retries when uq_audit_logs_chain rejects a fork and gives up after
 * a bound; every attempt runs in its own (sub)transaction so the advisory lock
 * holds; the verifier reports a pre-cutoff fork separately and still flags a
 * splice, a null re-link, and a fork after the cutoff.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AUDIT_CHAIN_UNIQUE_INDEX, AUDIT_CHAIN_UNIQUE_SINCE } from '@/lib/audit-chain-constants';

const { insertValues, head, transaction, execute, query } = vi.hoisted(() => ({
  insertValues: vi.fn(),
  head: vi.fn(),
  transaction: vi.fn(),
  execute: vi.fn(),
  query: vi.fn(),
}));

vi.mock('@/drizzle/db', () => {
  const mockDb: Record<string, unknown> = {};
  mockDb['insert'] = vi.fn(() => ({ values: (...a: unknown[]) => insertValues(...a) }));
  mockDb['select'] = vi.fn(() => ({
    from: () => ({ where: () => ({ orderBy: () => ({ limit: (...a: unknown[]) => head(...a) }) }) }),
  }));
  mockDb['execute'] = (...a: unknown[]) => execute(...a);
  mockDb['transaction'] = (fn: (tx: unknown) => Promise<unknown>) => transaction(fn, mockDb);
  return { db: mockDb };
});
vi.mock('@/drizzle/schema', () => ({ auditLogs: {} }));
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn() } }));
vi.mock('@/lib/db/pool', () => ({ getPool: () => ({ query: (...a: unknown[]) => query(...a) }) }));

const root = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

describe('migration 0161 / schema / constants agree', () => {
  const up = read('drizzle/migrations/0161_audit_chain_unique.sql');
  const down = read('drizzle/migrations/0161_audit_chain_unique.down.sql');

  it('builds the named partial unique index concurrently, excluding the null head', () => {
    expect(up).toMatch(new RegExp(`CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "${AUDIT_CHAIN_UNIQUE_INDEX}" ON "audit_logs" \\("tenant_id", "previous_hash"\\)`));
    expect(up).toContain('"previous_hash" IS NOT NULL');
    expect(up).toContain('"deleted_at" IS NULL');
  });

  it('uses the same cutoff as the code', () => {
    const literal = /"created_at" >= '([^']+)'/.exec(up)?.[1];
    expect(literal).toBeTruthy();
    expect(new Date(literal as string).toISOString()).toBe(AUDIT_CHAIN_UNIQUE_SINCE);
    expect(read('drizzle/schema/core.ts')).toContain(`'${literal}'`);
  });

  it('is registered in the journal and has a down', () => {
    expect(read('drizzle/migrations/meta/_journal.json')).toContain('"0161_audit_chain_unique"');
    expect(down).toContain(AUDIT_CHAIN_UNIQUE_INDEX);
    expect(read('drizzle/schema/core.ts')).toContain(`uniqueIndex('${AUDIT_CHAIN_UNIQUE_INDEX}')`);
  });
});

describe('writeAuditEntry (via logAudit)', () => {
  const forkError = () =>
    Object.assign(new Error('Failed query'), {
      cause: Object.assign(new Error(`duplicate key value violates unique constraint "${AUDIT_CHAIN_UNIQUE_INDEX}"`), {
        code: '23505',
        constraint: AUDIT_CHAIN_UNIQUE_INDEX,
      }),
    });

  beforeEach(() => {
    vi.clearAllMocks();
    execute.mockResolvedValue({ rows: [] });
    head.mockResolvedValue([]);
    transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>, tx: unknown) => fn(tx));
  });

  it('runs every attempt inside its own (sub)transaction so the advisory lock holds', async () => {
    const { logAudit } = await import('@/lib/audit');
    insertValues.mockResolvedValue(undefined);
    await logAudit({ tenantId: 't1', userId: 'u1', action: 'update', entityType: 'deal', dbOrTx: (await import('@/drizzle/db')).db });
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls.map((c) => JSON.stringify(c[0])).some((s) => s.includes('pg_advisory_xact_lock'))).toBe(true);
  });

  it('re-reads the head and retries when the unique index rejects a fork', async () => {
    const { logAudit } = await import('@/lib/audit');
    insertValues.mockRejectedValueOnce(forkError()).mockResolvedValue(undefined);
    head.mockResolvedValueOnce([{ hash: 'old-head' }]).mockResolvedValueOnce([{ hash: 'new-head' }]);

    await logAudit({ tenantId: 't1', userId: 'u1', action: 'update', entityType: 'deal', dbOrTx: (await import('@/drizzle/db')).db });

    expect(insertValues).toHaveBeenCalledTimes(2);
    expect(insertValues.mock.calls[0]![0].previousHash).toBe('old-head');
    expect(insertValues.mock.calls[1]![0].previousHash).toBe('new-head');
  });

  it('gives up after a bounded number of attempts and surfaces the error to a transactional caller', async () => {
    const { logAudit } = await import('@/lib/audit');
    insertValues.mockRejectedValue(forkError());
    await expect(
      logAudit({ tenantId: 't1', userId: 'u1', action: 'update', entityType: 'deal', dbOrTx: (await import('@/drizzle/db')).db }),
    ).rejects.toBeTruthy();
    expect(insertValues).toHaveBeenCalledTimes(3);
  });

  it('does not retry an unrelated unique violation', async () => {
    const { logAudit } = await import('@/lib/audit');
    insertValues.mockRejectedValue(Object.assign(new Error('dup'), { code: '23505', constraint: 'something_else' }));
    await expect(
      logAudit({ tenantId: 't1', userId: 'u1', action: 'update', entityType: 'deal', dbOrTx: (await import('@/drizzle/db')).db }),
    ).rejects.toBeTruthy();
    expect(insertValues).toHaveBeenCalledTimes(1);
  });
});

describe('verifyAuditChainIntegrity: historical forks vs tampering', () => {
  const row = (id: string, prev: string | null, hash: string, at: string) => ({ id, previous_hash: prev, hash, created_at: at });
  const walk = async (rows: ReturnType<typeof row>[]) => {
    query.mockReset();
    query.mockResolvedValueOnce({ rows: [{ total: rows.length }] }).mockResolvedValueOnce({ rows });
    const { verifyAuditChainIntegrity } = await import('@/lib/data-integrity-audit-chain');
    return verifyAuditChainIntegrity({});
  };
  const before = '2026-12-04T10:00:00Z';
  const after = '2027-02-01T10:00:00Z';

  it('reports a fork from before the cutoff separately and does not call it tampering', async () => {
    const r = await walk([row('1', null, 'h1', before), row('2', 'h1', 'h2', before), row('3', 'h1', 'h3', before)]);
    expect(r.historicalForks.map((f) => f.id)).toEqual(['3']);
    expect(r.gaps).toEqual([]);
    expect(r.tamperingDetected).toBe(false);
  });

  it('still flags a fork after the cutoff, a null re-link and an unknown back-pointer', async () => {
    const afterFork = await walk([row('1', null, 'h1', before), row('2', 'h1', 'h2', after), row('3', 'h1', 'h3', after)]);
    expect(afterFork.tamperingDetected).toBe(true);
    expect(afterFork.gaps.map((g) => g.id)).toEqual(['3']);

    const relink = await walk([row('1', null, 'h1', before), row('2', null, 'h2', before)]);
    expect(relink.tamperingDetected).toBe(true);

    const spliced = await walk([row('1', null, 'h1', before), row('2', 'zzz', 'h2', before)]);
    expect(spliced.tamperingDetected).toBe(true);
    expect(spliced.historicalForks).toEqual([]);
  });
});
