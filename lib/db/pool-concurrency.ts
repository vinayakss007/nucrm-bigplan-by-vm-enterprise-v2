/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Fit the worker's BullMQ job concurrency to its pool share (finder report
 * finding 5).
 *
 * #5269 sizes each process's pool from DATABASE_POOL_BUDGET
 * (lib/db/pool-budget.ts), which on a 4+ CPU PM2 host gives the worker about
 * 6 clients. worker.ts still asked for 39 concurrent jobs across its queues,
 * so a burst of jobs that each check out a client queued on the pool until
 * the 5 s checkout timeout failed them. This keeps the per-queue numbers as
 * the worker's wish list and scales them down so the total stays at
 * `pool max - 1` (one client kept back for the heartbeat, the DLQ listener
 * and anything else in the process), with at least one slot per queue.
 *
 * A worker with more queues than slots cannot fit. Each queue then gets 1 and
 * `fits` is false, and the caller logs that the pool should be raised
 * (DATABASE_POOL_MAX for the worker, or DATABASE_POOL_BUDGET with Postgres
 * max_connections).
 */

export interface WorkerConcurrencyPlan {
  /** Concurrency to hand each queue's Worker. */
  concurrency: Record<string, number>;
  /** Job slots the pool allows: pool max - 1, at least 1. */
  slots: number;
  /** What the queues asked for in total. */
  requested: number;
  /** What `concurrency` adds up to. */
  total: number;
  /** total <= slots. */
  fits: boolean;
}

export function fitWorkerConcurrency(
  requested: Record<string, number>,
  poolMax: number,
): WorkerConcurrencyPlan {
  const names = Object.keys(requested);
  const asked = names.map((name) => Math.max(1, Math.floor(requested[name] ?? 1)));
  const askedTotal = asked.reduce((a, b) => a + b, 0);
  const slots = Math.max(1, Math.floor(poolMax) - 1);

  let given: number[];
  if (askedTotal <= slots) {
    given = asked;
  } else {
    // One slot each, then the rest by largest remainder, in proportion to what
    // each queue asked for above its first slot.
    given = asked.map(() => 1);
    const spare = slots - names.length;
    const extraAsked = askedTotal - names.length;
    if (spare > 0 && extraAsked > 0) {
      const shares = asked.map((a) => ((a - 1) * spare) / extraAsked);
      shares.forEach((share, i) => { given[i]! += Math.floor(share); });
      let left = spare - shares.reduce((sum, share) => sum + Math.floor(share), 0);
      const order = shares
        .map((share, i) => ({ i, rest: share - Math.floor(share) }))
        .sort((a, b) => b.rest - a.rest || a.i - b.i);
      for (const { i } of order) {
        if (left <= 0) break;
        if (given[i]! < asked[i]!) { given[i]!++; left--; }
      }
    }
  }

  const concurrency: Record<string, number> = {};
  names.forEach((name, i) => { concurrency[name] = given[i]!; });
  const total = given.reduce((a, b) => a + b, 0);
  return { concurrency, slots, requested: askedTotal, total, fits: total <= slots };
}

/** The startup log line for a plan. */
export function describeConcurrencyPlan(plan: WorkerConcurrencyPlan, poolMax: number): string {
  const perQueue = Object.entries(plan.concurrency).map(([q, n]) => `${q}=${n}`).join(' ');
  const head = `[Worker] DB pool max=${poolMax}, job slots=${plan.slots}, queues asked for ${plan.requested}, running ${plan.total}`;
  if (plan.fits) return `${head} (${perQueue})`;
  return `${head}: ${Object.keys(plan.concurrency).length} queues need at least ${plan.total} slots, more than the pool allows. ` +
    `Raise the worker's pool (DATABASE_POOL_MAX, or DATABASE_POOL_BUDGET together with Postgres max_connections). (${perQueue})`;
}
