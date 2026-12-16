/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #4806 — the tracking endpoint inserted `analytics_events` on the shared app
 * pool and, under load, that insert was the query that timed out waiting for a
 * connection. Ingestion now goes through the worker queue.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';

const addJob = vi.fn();
vi.mock('@/lib/queue', () => ({ addJob: (...args: unknown[]) => addJob(...args) }));

const logError = vi.fn();
vi.mock('@/lib/errors-server', () => ({ logError: (...args: unknown[]) => logError(...args) }));

const insert = vi.fn();
vi.mock('@/drizzle/db', () => ({ db: { insert: (...args: unknown[]) => insert(...args) } }));
vi.mock('@/drizzle/schema', () => ({ analyticsEvents: {} }));

import { recordEvent } from '@/lib/analytics/store';

const event = {
  anonId: 'anon-1',
  eventName: 'page_view',
  tenantId: null,
  userId: null,
  isPaid: false,
  planId: null,
};

describe('#4806 analytics ingest leaves the request pool', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('enqueues the event instead of inserting on the request pool', async () => {
    addJob.mockResolvedValue(undefined);
    await recordEvent(event);

    expect(addJob).toHaveBeenCalledWith('analytics-event', event);
    expect(insert).not.toHaveBeenCalled();
  });

  it('falls back to the direct write when the queue is unavailable', async () => {
    addJob.mockRejectedValue(new Error('no redis'));
    const values = vi.fn().mockResolvedValue(undefined);
    insert.mockReturnValue({ values });

    await recordEvent(event);

    expect(values).toHaveBeenCalled();
  });

  it('never throws when both paths fail', async () => {
    addJob.mockRejectedValue(new Error('no redis'));
    insert.mockReturnValue({ values: vi.fn().mockRejectedValue(new Error('pool timeout')) });

    await expect(recordEvent(event)).resolves.toBeUndefined();
    expect(logError).toHaveBeenCalled();
  });

  it('the worker consumes the job type', () => {
    const worker = readFileSync(new URL('../../worker.ts', import.meta.url), 'utf8');
    expect(worker).toContain("'analytics-event'");
    expect(worker).toContain('analyticsWorker.close()');
  });
});
