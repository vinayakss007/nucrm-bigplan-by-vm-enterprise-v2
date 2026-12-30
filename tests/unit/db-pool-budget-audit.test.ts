/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #5214/#5215/#5216 — the app's total pool demand must fit Postgres
 * max_connections, and idle pools must survive the 5-minute cron period.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import {
  resolvePoolSizing,
  resolveIdleTimeoutMs,
  DEFAULT_POOL_BUDGET,
  DEFAULT_IDLE_TIMEOUT_MS,
} from '@/lib/db/pool-budget';

vi.mock('pg', () => {
  const MockPool = vi.fn(function MockPool() {
    return { on: vi.fn() };
  });
  return { Pool: MockPool, default: { Pool: MockPool } };
});

const ROOT = join(import.meta.dirname!, '..', '..');
// deploy/postgres/postgresql.conf: max_connections = 60, superuser_reserved_connections = 3
const USABLE_CONNECTIONS = 60 - 3;

describe('resolvePoolSizing', () => {
  it('keeps 20 for a single process (Docker, next start)', () => {
    expect(resolvePoolSizing({})).toEqual({ size: 20, source: 'ceiling', budget: 40, processes: 1 });
  });

  it('splits the budget across processes', () => {
    expect(resolvePoolSizing({ DATABASE_POOL_PROCESSES: '6' }).size).toBe(6);
    expect(resolvePoolSizing({ DATABASE_POOL_BUDGET: '36', DATABASE_POOL_PROCESSES: '4' })).toMatchObject({
      size: 9,
      source: 'budget',
    });
  });

  it('treats DATABASE_POOL_SIZE as a ceiling, so the deploy-vm.sh default of 20 cannot defeat the budget', () => {
    expect(resolvePoolSizing({ DATABASE_POOL_SIZE: '20', DATABASE_POOL_PROCESSES: '8' }).size).toBe(5);
    expect(resolvePoolSizing({ DATABASE_POOL_SIZE: '3', DATABASE_POOL_PROCESSES: '2' }).size).toBe(3);
  });

  it('honours DATABASE_POOL_MAX as an explicit override', () => {
    expect(resolvePoolSizing({ DATABASE_POOL_MAX: '25', DATABASE_POOL_PROCESSES: '8' })).toMatchObject({
      size: 25,
      source: 'override',
    });
    // An empty template line does not count as an override.
    expect(resolvePoolSizing({ DATABASE_POOL_MAX: '', DATABASE_POOL_PROCESSES: '8' }).source).toBe('budget');
  });

  it('never goes below 1 connection', () => {
    expect(resolvePoolSizing({ DATABASE_POOL_BUDGET: '4', DATABASE_POOL_PROCESSES: '10' }).size).toBe(1);
  });

  it('rejects out-of-range values', () => {
    expect(() => resolvePoolSizing({ DATABASE_POOL_MAX: '0' })).toThrow(/DATABASE_POOL_MAX/);
    expect(() => resolvePoolSizing({ DATABASE_POOL_SIZE: '101' })).toThrow('must be between 1 and 100');
    expect(() => resolvePoolSizing({ DATABASE_POOL_BUDGET: '0' })).toThrow(/DATABASE_POOL_BUDGET/);
    expect(() => resolvePoolSizing({ DATABASE_POOL_PROCESSES: '0' })).toThrow(/DATABASE_POOL_PROCESSES/);
  });

  it('defaults the budget below the usable Postgres connections with headroom', () => {
    expect(DEFAULT_POOL_BUDGET).toBeLessThanOrEqual(USABLE_CONNECTIONS - 10);
  });
});

describe('resolveIdleTimeoutMs', () => {
  it('outlives the 5-minute cron period by default', () => {
    expect(DEFAULT_IDLE_TIMEOUT_MS).toBeGreaterThan(5 * 60_000);
    expect(resolveIdleTimeoutMs(false, {})).toBe(DEFAULT_IDLE_TIMEOUT_MS);
    expect(resolveIdleTimeoutMs(false, { DATABASE_POOL_IDLE_TIMEOUT_MS: '120000' })).toBe(120_000);
  });

  it('keeps the short PgBouncer timeout', () => {
    expect(resolveIdleTimeoutMs(true, {})).toBe(10_000);
  });
});

describe('ecosystem.config.cjs total demand', () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  function loadEcosystem(env: Record<string, string>) {
    for (const [k, v] of Object.entries(env)) process.env[k] = v;
    const require = createRequire(import.meta.url);
    const path = join(ROOT, 'ecosystem.config.cjs');
    delete require.cache[require.resolve(path)];
    return require(path) as { apps: Array<{ name: string; instances: number; env: Record<string, string> }> };
  }

  function totalDemand(apps: Array<{ instances: number; env: Record<string, string> }>): number {
    return apps.reduce((sum, app) => {
      // The ceiling a real .env.local carries (scripts/deploy-vm.sh writes 20).
      const size = resolvePoolSizing({ DATABASE_POOL_SIZE: '20', ...app.env }).size;
      return sum + size * Number(app.instances);
    }, 0);
  }

  it.each([
    ['default', {}],
    ['8 web instances', { NUCRM_INSTANCES: '8' }],
    ['4 workers', { NUCRM_INSTANCES: '4', NUCRM_WORKER_INSTANCES: '4' }],
  ])('fits the default budget (%s)', (_label, env) => {
    const { apps } = loadEcosystem(env as Record<string, string>);
    expect(apps.every((a) => typeof a.instances === 'number')).toBe(true);
    expect(totalDemand(apps)).toBeLessThanOrEqual(DEFAULT_POOL_BUDGET);
  });

  it("caps 'max' web instances at 4", () => {
    const { apps } = loadEcosystem({ NUCRM_INSTANCES: 'max' });
    expect(apps.find((a) => a.name === 'web')!.instances).toBeLessThanOrEqual(4);
  });
});

describe('getPool wiring', () => {
  beforeEach(() => {
    vi.resetModules();
    delete (globalThis as typeof globalThis & { __pgPool?: unknown }).__pgPool;
    process.env['DATABASE_URL'] = 'postgresql://nucrm@localhost:5432/nucrm';
    for (const k of ['DATABASE_POOL_SIZE', 'DATABASE_POOL_BUDGET', 'DATABASE_POOL_PROCESSES', 'DATABASE_POOL_MAX', 'DATABASE_POOL_IDLE_TIMEOUT_MS', 'PGBOUNCER_ENABLED']) {
      delete process.env[k];
    }
  });

  it('passes the budget-derived max and the long idle timeout to pg', async () => {
    process.env['DATABASE_POOL_PROCESSES'] = '4';
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const { Pool } = await import('pg');
    const { getPool } = await import('@/lib/db/pool');
    getPool();
    expect(Pool).toHaveBeenCalledWith(expect.objectContaining({ max: 10, idleTimeoutMillis: 600_000 }));
  });
});
