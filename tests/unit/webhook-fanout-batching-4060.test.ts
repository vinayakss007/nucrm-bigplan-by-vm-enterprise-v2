import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const src = readFileSync(join(process.cwd(), 'lib/webhooks.ts'), 'utf8');
const fireStart = src.indexOf('export async function fireWebhooks');
const fireEnd = src.indexOf('/** Maximum number of concurrent webhook retry requests */');
const fire = src.slice(fireStart, fireEnd);
const worker = readFileSync(join(process.cwd(), 'worker.ts'), 'utf8');
const queued = readFileSync(join(process.cwd(), 'lib/webhooks/queued-delivery.ts'), 'utf8');

describe('webhook fan-out batching (#4060)', () => {
  it('inserts the whole fan-out in one statement', () => {
    expect(fire).toContain('.values(targets.map((target) => ({');
    expect(fire).not.toContain('for (const hook of hooks)');
    expect((fire.match(/db\.insert\(webhookQueue\)/g) ?? [])).toHaveLength(1);
  });

  it('only enqueues on existing BullMQ webhooks worker; it does not deliver in request scope', () => {
    expect(fire).toContain("addJob('webhooks'");
    expect(fire).toContain('webhookQueueId: delivery.id');
    expect(fire).toContain('serializedPayload: targets[index]?.serialized ?? payload');
    expect(fire).toContain("{ attempts: 1, jobId: jobIdFor('webhooks', delivery.id) }");
    expect(fire).not.toContain('safeFetch');
    expect(fire).not.toContain('db.transaction');
    expect(fire).not.toContain('Promise.allSettled(batch.map');
  });

  it('moves delivery, retry status, SSRF terminalization and lastUsedAt to bounded BullMQ concurrency', () => {
    expect(worker).toContain("'webhooks'");
    // Bounded: at most 5, fitted to the pool share by fitWorkerConcurrency (finding 5).
    expect(worker).toContain('concurrency: JOB_CONCURRENCY.webhook');
    expect(worker).toMatch(/whatsappWebhook: 2, webhook: 5,/);
    expect(worker).toContain('processQueuedWebhookDelivery(webhookQueueId, tenantId, serializedPayload)');
    expect(queued).toContain('SsrfBlockedError');
    expect(queued).toContain("status: isDeadLetter ? 'dead_letter' : 'failed'");
    expect(queued).toContain("status: shouldDeadLetter ? 'dead_letter' : 'failed'");
    expect(queued).toContain('getRetryDelay(nextAttempt)');
    expect(queued).toContain('lastUsedAt');
  });

  it('preserves event subscription filtering and exact-body HMAC signing', () => {
    expect(fire).toContain('subscribedEvents.includes(event)');
    expect(fire).toContain('webhookSignature(config.secret, payload)');
    expect(fire).toContain('serializedPayload: targets[index]?.serialized ?? payload');
  });
});
