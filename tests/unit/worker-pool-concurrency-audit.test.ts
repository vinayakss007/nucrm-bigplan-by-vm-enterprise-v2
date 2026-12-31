/**
 * Finder report finding 5: the worker's job concurrency is fitted to its pool
 * share (#5269 cut it to about 6 per process while the queues asked for 39).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fitWorkerConcurrency, describeConcurrencyPlan } from '@/lib/db/pool-concurrency';
import { resolvePoolSizing } from '@/lib/db/pool-budget';

const WORKER_QUEUES = {
  email: 5, notification: 5, bulkEmail: 3, automation: 5, analytics: 5, leadWarming: 3,
  whatsappWebhook: 2, webhook: 5, tenantCleanup: 1, export: 2, backup: 1, contactImport: 2,
};
const sum = (r: Record<string, number>) => Object.values(r).reduce((a, b) => a + b, 0);

describe('fitWorkerConcurrency', () => {
  it('keeps the requested numbers when they fit in pool max - 1', () => {
    const plan = fitWorkerConcurrency(WORKER_QUEUES, 41);
    expect(plan.concurrency).toEqual(WORKER_QUEUES);
    expect(plan).toMatchObject({ slots: 40, requested: 39, total: 39, fits: true });
  });

  it('scales down to exactly pool max - 1, never above a queue’s own number, at least 1 each', () => {
    for (const max of [13, 14, 20, 25, 39]) {
      const plan = fitWorkerConcurrency(WORKER_QUEUES, max);
      expect(plan.total, `max=${max}`).toBe(max - 1);
      expect(plan.fits).toBe(true);
      for (const [q, n] of Object.entries(plan.concurrency)) {
        expect(n).toBeGreaterThanOrEqual(1);
        expect(n).toBeLessThanOrEqual(WORKER_QUEUES[q as keyof typeof WORKER_QUEUES]);
      }
      expect(plan.concurrency.backup).toBe(1);
      expect(plan.concurrency.tenantCleanup).toBe(1);
    }
  });

  it('the default PM2 share (about 6) cannot fit 12 queues: one each, and it says so', () => {
    const size = resolvePoolSizing({ DATABASE_POOL_BUDGET: '36', DATABASE_POOL_PROCESSES: '6' }).size;
    expect(size).toBe(6);
    const plan = fitWorkerConcurrency(WORKER_QUEUES, size);
    expect(plan.slots).toBe(5);
    expect(Object.values(plan.concurrency).every((n) => n === 1)).toBe(true);
    expect(plan.total).toBe(12);
    expect(plan.fits).toBe(false);
    const line = describeConcurrencyPlan(plan, size);
    expect(line).toContain('DB pool max=6, job slots=5, queues asked for 39, running 12');
    expect(line).toContain('DATABASE_POOL_MAX');
  });

  it('a single process (Docker, pool 20) runs 19 job slots', () => {
    const plan = fitWorkerConcurrency(WORKER_QUEUES, resolvePoolSizing({}).size);
    expect(sum(plan.concurrency)).toBe(19);
    expect(plan.fits).toBe(true);
  });
});

describe('worker.ts uses the plan', () => {
  const src = readFileSync('worker.ts', 'utf8');
  it('sizes the plan from the pool budget and logs it at startup', () => {
    expect(src).toContain('const JOB_POOL_MAX = resolvePoolSizing(process.env).size;');
    expect(src).toContain('describeConcurrencyPlan(JOB_PLAN, JOB_POOL_MAX)');
  });
  it('no queue hard-codes a concurrency above 1', () => {
    const literal = [...src.matchAll(/concurrency: (\d+)/g)].map((m) => Number(m[1]));
    expect(literal.every((n) => n === 1)).toBe(true);
    expect(src.match(/concurrency: JOB_CONCURRENCY\.\w+/g)).toHaveLength(10);
  });
  it('the plan lists every queue worker.ts starts, with the numbers used before', () => {
    const block = src.slice(src.indexOf('fitWorkerConcurrency({'), src.indexOf('}, JOB_POOL_MAX)'));
    const listed = Object.fromEntries([...block.matchAll(/(\w+): (\d+)/g)].map((m) => [m[1], Number(m[2])]));
    expect(listed).toEqual(WORKER_QUEUES);
    expect(src.match(/new Worker\(/g)).toHaveLength(Object.keys(WORKER_QUEUES).length);
  });
});
