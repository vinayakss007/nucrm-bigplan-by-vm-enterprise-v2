/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * Queue job idempotency (audit).
 *
 * Jobs retry three times and carried no jobId, so the same logical job enqueued
 * twice ran twice. lib/queue now passes an optional deterministic `jobId` to
 * BullMQ (which keeps one job per id), `jobIdFor()` builds it from a natural
 * key, and the producers that have one use it.
 *
 * The bullmq mock models BullMQ's rule: an add with an id the queue already
 * holds returns the existing job and stores nothing new.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { assertValidJobId, jobIdFor } from '@/lib/queue/job-id';

const ROOT = resolve(import.meta.dirname!, '..', '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

const state = vi.hoisted(() => ({
  jobs: new Map<string, { name: string; data: unknown; opts: Record<string, unknown> }>(),
  addCalls: [] as Array<Record<string, unknown>>,
  seq: 0,
}));

vi.mock('ioredis', () => ({
  default: vi.fn(function MockIORedis() {
    return { ping: async () => 'PONG', get: async () => null, quit: async () => 'OK' };
  }),
}));

vi.mock('bullmq', () => ({
  Queue: vi.fn(function MockQueue(queueName: string) {
    return {
      add: async (name: string, data: unknown, opts: Record<string, unknown>) => {
        state.addCalls.push(opts);
        const id = typeof opts['jobId'] === 'string' ? opts['jobId'] : `${++state.seq}`;
        const key = `${queueName}|${id}`;
        if (!state.jobs.has(key)) state.jobs.set(key, { name, data, opts });
        return { id };
      },
      close: async () => undefined,
    };
  }),
}));

describe('jobIdFor builds a deterministic, BullMQ-valid id', () => {
  it('joins the job type and natural key with "-"', () => {
    expect(jobIdFor('webhooks', 'd1b2')).toBe('webhooks-d1b2');
    expect(jobIdFor('send-email', 'lead-warming', 'm-1')).toBe('send-email-lead-warming-m-1');
    expect(jobIdFor('webhooks', 'd1b2')).toBe(jobIdFor('webhooks', 'd1b2'));
  });

  it('refuses ids BullMQ would reject or that carry no key', () => {
    expect(() => jobIdFor('webhooks')).toThrow(/natural key/);
    expect(() => jobIdFor('webhooks', '')).toThrow(/natural key/);
    expect(() => jobIdFor('webhooks', 'a:b')).toThrow(/must not contain ':'/);
    expect(() => assertValidJobId('42')).toThrow(/integer/);
    expect(() => assertValidJobId('')).toThrow(/empty/);
  });
});

describe('the Redis adapter passes jobId through and BullMQ dedupes on it', () => {
  beforeEach(async () => {
    vi.resetModules();
    state.jobs.clear();
    state.addCalls.length = 0;
    state.seq = 0;
    process.env['REDIS_URL'] = 'redis://localhost:6379';
  });

  it('two enqueues of one logical job leave one job', async () => {
    const { enqueueJob, addJob, closeQueue } = await import('@/lib/queue/index');
    const first = await enqueueJob('webhooks', { webhookQueueId: 'd1' }, { attempts: 1, jobId: 'webhooks-d1' });
    const second = await enqueueJob('webhooks', { webhookQueueId: 'd1' }, { attempts: 1, jobId: 'webhooks-d1' });
    await addJob('webhooks', { webhookQueueId: 'd1' }, { attempts: 1, jobId: 'webhooks-d1' });

    expect(first).toBe('webhooks-d1');
    expect(second).toBe('webhooks-d1');
    expect(state.addCalls.every((opts) => opts['jobId'] === 'webhooks-d1')).toBe(true);
    expect([...state.jobs.keys()]).toEqual(['webhooks|webhooks-d1']);
    await closeQueue();
  });

  it('without a jobId every enqueue is a new job (intended duplicates still work)', async () => {
    const { addJob, closeQueue } = await import('@/lib/queue/index');
    await addJob('send-bulk-emails', { n: 1 }, { attempts: 1 });
    await addJob('send-bulk-emails', { n: 1 }, { attempts: 1 });
    expect(state.addCalls.map((opts) => 'jobId' in opts)).toEqual([false, false]);
    expect(state.jobs.size).toBe(2);
    await closeQueue();
  });

  it('rejects an invalid jobId before it reaches BullMQ', async () => {
    const { addJob, closeQueue } = await import('@/lib/queue/index');
    await expect(addJob('webhooks', {}, { jobId: 'a:b' })).rejects.toThrow(/must not contain ':'/);
    expect(state.addCalls).toHaveLength(0);
    await closeQueue();
  });
});

describe('producers with a natural key pass a deterministic jobId', () => {
  it('webhook deliveries are keyed on the persisted webhook_queue row', () => {
    expect(read('lib/webhooks.ts')).toContain("{ attempts: 1, jobId: jobIdFor('webhooks', delivery.id) }");
  });

  it('lead-warming emails are keyed on the recorded lead_warming_messages row', () => {
    expect(read('lib/lead-warming/engine.ts'))
      .toContain('recorded ? { jobId: `send-email-lead-warming-${recorded.id}` } : undefined');
  });

  it('a hard-deleted tenant queues one cleanup', () => {
    expect(read('app/api/superadmin/tenants/route.ts'))
      .toContain("addJob('tenant-cleanup', { tenantId: id }, { jobId: jobIdFor('tenant-cleanup', id) })");
  });

  it('a redelivered WhatsApp payload is keyed on its verified body HMAC', () => {
    const src = read('app/api/webhooks/whatsapp/route.ts');
    expect(src).toContain("jobId: jobIdFor('whatsapp-webhook', expectedSignature.slice('sha256='.length))");
    // The key is computed only after the signature was verified.
    expect(src.indexOf('timingSafeEqual(signatureBuffer, expectedBuffer)'))
      .toBeLessThan(src.indexOf("jobIdFor('whatsapp-webhook'"));
  });
});
