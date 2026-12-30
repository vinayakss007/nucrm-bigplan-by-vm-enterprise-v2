/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Database audit C2 (pool hygiene): a client checked out with pool.connect()
 * must be released on every path. lib/db/warmup.ts skipped release() when
 * SELECT 1 or the pool_mode assertion threw; lib/data-integrity-audit-chain.ts
 * skipped it when a RESET threw. Each leak held a connection for the life of
 * the process.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  query: vi.fn(),
  release: vi.fn(),
  connect: vi.fn(),
  pgBouncer: false,
}));

vi.mock('@/lib/db/pool', () => ({
  getPool: () => ({ connect: h.connect, query: h.query, options: { max: 2 } }),
}));
vi.mock('@/lib/db/pool-mode-guard', () => {
  class PoolModeInvariantError extends Error {}
  return {
    PoolModeInvariantError,
    isPgBouncerInUse: () => h.pgBouncer,
    assertPoolMode: async () => {
      throw new PoolModeInvariantError('pool_mode is transaction');
    },
  };
});

beforeEach(() => {
  vi.resetModules();
  h.query.mockReset();
  h.release.mockReset();
  h.connect.mockReset();
  h.pgBouncer = false;
  h.connect.mockResolvedValue({ query: h.query, release: h.release });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

describe('warmPool releases every client it checks out', () => {
  it('destroys (releases with the error) a client whose SELECT 1 throws', async () => {
    h.query.mockRejectedValue(new Error('permission denied for function pg_sleep'));
    const { warmPool } = await import('@/lib/db/warmup');
    await expect(warmPool(2)).resolves.toBe(0);
    expect(h.connect).toHaveBeenCalledTimes(2);
    expect(h.release).toHaveBeenCalledTimes(2);
    for (const call of h.release.mock.calls) expect(call[0]).toBeInstanceOf(Error);
  });

  it('releases the client when the PgBouncer pool_mode assertion throws', async () => {
    h.pgBouncer = true;
    const { warmPool } = await import('@/lib/db/warmup');
    await expect(warmPool(1)).rejects.toThrow(/pool_mode/);
    expect(h.release).toHaveBeenCalledTimes(1);
  });

  it('returns healthy clients to the pool (release without an error)', async () => {
    h.query.mockResolvedValue({ rows: [] });
    const { warmPool } = await import('@/lib/db/warmup');
    await expect(warmPool(2)).resolves.toBe(2);
    expect(h.release).toHaveBeenCalledTimes(2);
    for (const call of h.release.mock.calls) expect(call[0]).toBeUndefined();
  });
});

describe('verifyAuditChainIntegrity releases its dedicated client', () => {
  it('releases (and destroys) the client when RESET throws', async () => {
    h.query.mockImplementation(async (sql: string) => {
      if (sql.startsWith('RESET')) throw new Error('connection reset');
      if (sql.includes('COUNT(*)')) return { rows: [{ total: 0 }] };
      return { rows: [] };
    });
    const { verifyAuditChainIntegrity } = await import('@/lib/data-integrity-audit-chain');
    const result = await verifyAuditChainIntegrity({ tenantId: '00000000-0000-0000-0000-000000000001' });
    expect(result.clean).toBe(true);
    expect(h.release).toHaveBeenCalledTimes(1);
    expect(h.release.mock.calls[0][0]).toBeInstanceOf(Error);
  });

  it('returns the client to the pool after a clean reset', async () => {
    h.query.mockImplementation(async (sql: string) =>
      sql.includes('COUNT(*)') ? { rows: [{ total: 0 }] } : { rows: [] },
    );
    const { verifyAuditChainIntegrity } = await import('@/lib/data-integrity-audit-chain');
    await verifyAuditChainIntegrity({ superAdmin: true });
    expect(h.release).toHaveBeenCalledTimes(1);
    expect(h.release.mock.calls[0][0]).toBeUndefined();
  });
});
