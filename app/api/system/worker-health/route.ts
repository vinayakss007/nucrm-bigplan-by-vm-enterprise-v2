/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { requireAuth } from '@/lib/auth/middleware';
import { withApiRoute } from '@/lib/api/with-api-route';
import { apiFail } from '@/lib/api/api-envelope';

/**
 * GET /api/system/worker-health
 * Checks background worker/queue connectivity.
 * Protected: superadmin only.
 */

/**
 * #3580 — the queue probe is part of the verdict, not just a response field.
 *
 * The endpoint used to publish `queues.accessible: false` while answering
 * `healthy: true`, so a BullMQ outage behind a still-fresh heartbeat was green.
 * A queue that cannot be read is an outage for whatever is in it.
 */
export function workerHealthVerdict(inputs: {
  redisHealthy: boolean;
  heartbeatPresent: boolean;
  workersRunning: boolean;
  queuesHealthy: boolean;
}): boolean {
  return inputs.redisHealthy
    && inputs.heartbeatPresent
    && inputs.workersRunning
    && inputs.queuesHealthy;
}

/**
 * #3566 — the Redis endpoint the queue check must probe.
 *
 * Every real consumer (lib/queue, lib/cache, lib/feature-flags,
 * lib/realtime/publish) connects through REDIS_URL, and both compose files set
 * `REDIS_URL=redis://redis:6379` without REDIS_HOST/PORT. Probing
 * `REDIS_HOST || 'localhost'` instead answered "queues inaccessible" on the
 * Docker topology while `redis.connected` was true — a monitor that looks at
 * the wrong service. REDIS_HOST/PORT survive only as a fallback for setups
 * that never set REDIS_URL.
 */
export function queueProbeRedisUrl(env: Record<string, string | undefined> = process.env): string {
  const url = env['REDIS_URL'];
  if (url) return url;
  const host = env['REDIS_HOST'] || 'localhost';
  const port = env['REDIS_PORT'] || '6379';
  return `redis://${host}:${port}`;
}
export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isSuperAdmin) return NextResponse.json(apiFail('FORBIDDEN', 'Forbidden'), { status: 403 });

    // Check Redis connectivity (BullMQ uses Redis) — and read the heartbeat the
    // worker writes on its own connection (`worker:heartbeat`, worker.ts:690).
    // #3411: Redis answering only proves the queue is *reachable*. The jobs this
    // page is supposed to be about are delivered by the worker process, and a
    // worker that has died, failed to start, or been left stale by a deploy
    // leaves the key absent while Redis stays perfectly healthy. Reporting
    // `healthy: true` there is the same lie as accepting a job nobody drains.
    let redisHealthy = false;
    let redisError: string | null = null;
    let heartbeat: { workers?: Record<string, boolean>; uptime?: number } | null = null;
    let heartbeatError: string | null = null;

    try {
      const Redis = (await import('ioredis')).default;
      const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379', {
        maxRetriesPerRequest: 1,
        connectTimeout: 3000,
        lazyConnect: true,
      });
      await redis.connect();
      const pong = await redis.ping();
      redisHealthy = pong === 'PONG';

      if (redisHealthy) {
        const raw = await redis.get('worker:heartbeat');
        if (raw) {
          try {
            heartbeat = JSON.parse(raw) as { workers?: Record<string, boolean>; uptime?: number };
          } catch {
            heartbeatError = 'heartbeat payload is not valid JSON';
          }
        } else {
          heartbeatError = 'no heartbeat — the worker is not checking in';
        }
      }

      await redis.quit();
    } catch (e) {
      redisError = e instanceof Error ? e.message : 'Redis connection failed';
    }

    // Check if BullMQ queues are accessible
    let queuesHealthy = false;
    let queueCount = 0;

    try {
      const { Queue } = await import('bullmq');
      // #3566: probe the endpoint the queue actually uses. Passing an IORedis
      // client built from the same URL preserves password/TLS/db, which a
      // `{ host, port }` object silently dropped.
      const Redis = (await import('ioredis')).default;
      const probe = new Redis(queueProbeRedisUrl(), {
        maxRetriesPerRequest: 1,
        connectTimeout: 3000,
        lazyConnect: true,
      });
      try {
        await probe.connect();
        const testQueue = new Queue('health-check', { connection: probe });
        await testQueue.getJobCounts();
        queueCount = 1; // If we got here, at least one queue is accessible
        queuesHealthy = true;
        await testQueue.close();
      } finally {
        await probe.quit().catch(() => undefined);
      }
    } catch {
      // BullMQ may not be configured in all environments
      queuesHealthy = false;
    }

    const heartbeatPresent = heartbeat !== null;
    const workersRunning = heartbeat?.workers
      ? Object.values(heartbeat.workers).every(Boolean)
      : false;

    const healthy = workerHealthVerdict({
      redisHealthy, heartbeatPresent, workersRunning, queuesHealthy,
    });

    const payload = {
      data: {
        healthy,
        redis: { connected: redisHealthy, error: redisError },
        worker: {
          present: heartbeatPresent,
          running: workersRunning,
          error: heartbeatPresent ? null : heartbeatError,
          uptime: heartbeat?.uptime ?? null,
        },
        queues: { accessible: queuesHealthy, count: queueCount },
        timestamp: new Date().toISOString(),
      },
    };

    // A worker that is not checking in, or is reporting a stopped consumer, is an
    // outage for whatever is queued — 503, so monitoring reacts (#3411).
    return NextResponse.json(payload, { status: healthy ? 200 : 503 });
  } catch (err) {
    return apiError(err);
  }
});
