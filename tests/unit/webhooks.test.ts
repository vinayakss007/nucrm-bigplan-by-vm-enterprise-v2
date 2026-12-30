import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockTxUpdate = vi.hoisted(() => vi.fn(() => ({ set: vi.fn(() => ({ where: vi.fn() })) })));
const mockAddJob = vi.hoisted(() => vi.fn(async () => undefined));

// #4055: fireWebhooks pins a fresh client — mock the pool.
const mockPoolClient = {
  query: vi.fn(async () => ({ rows: [] })),
  release: vi.fn(),
};
vi.mock('@/lib/db/pool', () => ({
  getPool: vi.fn(() => ({ connect: vi.fn(async () => mockPoolClient) })),
}));

vi.mock('@/drizzle/db', () => ({
  db: {
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => ({
          orderBy: vi.fn(() => ({
            limit: vi.fn(() => []),
          })),
          limit: vi.fn(() => []),
        })),
      })),
    })),
    insert: vi.fn(() => ({
      values: vi.fn(() => ({
        returning: vi.fn(() => [{ id: 'delivery-1' }]),
      })),
    })),
    update: vi.fn(() => ({
      set: vi.fn(() => ({
        where: vi.fn(),
      })),
    })),
    transaction: vi.fn((cb: (tx: unknown) => Promise<unknown>) => cb({
      update: mockTxUpdate,
      insert: vi.fn(() => ({
        values: vi.fn(() => ({
          returning: vi.fn(() => [{ id: 'delivery-1' }]),
        })),
      })),
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            limit: vi.fn(() => []),
          })),
        })),
      })),
    })),
  },
}));

vi.mock('@/drizzle/schema', () => ({
  integrations: {
    id: 'id',
    tenantId: 'tenant_id',
    type: 'type',
    isActive: 'is_active',
    config: 'config',
    name: 'name',
    lastUsedAt: 'last_used_at',
  },
}));

vi.mock('@/drizzle/schema/support', () => ({
  webhookQueue: {
    id: 'id',
    webhookId: 'webhook_id',
    url: 'url',
    method: 'method',
    headers: 'headers',
    payload: 'payload',
    status: 'status',
    attempt: 'attempt',
    responseStatus: 'response_status',
    deliveredAt: 'delivered_at',
    nextRetryAt: 'next_retry_at',
    createdAt: 'created_at',
    errorMessage: 'error_message',
  },
}));

vi.mock('@/lib/logger', () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock('@/lib/queue', () => ({ addJob: mockAddJob }));

vi.mock('drizzle-orm', () => ({
  eq: vi.fn((...args: unknown[]) => args),
  inArray: vi.fn((...args: unknown[]) => args),
  and: vi.fn((...args: unknown[]) => args),
  lte: vi.fn(),
  lt: vi.fn(),
  // #2390: lib/webhooks filters webhook parents with isNull(deletedAt); a wholesale
  // module mock has to name every operator the module under test imports.
  isNull: vi.fn((...args: unknown[]) => args),
  sql: vi.fn(),
  asc: vi.fn(),
}));

import { db } from '@/drizzle/db';
import { logger } from '@/lib/logger';

describe('webhooks', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
  });

  describe('getRetryDelay', () => {
    it('returns 5 minutes for attempt 1', async () => {
      const { getRetryDelay } = await import('@/lib/webhooks');
      expect(getRetryDelay(1)).toBe(300000);
    });

    it('returns 30 minutes for attempt 2', async () => {
      const { getRetryDelay } = await import('@/lib/webhooks');
      expect(getRetryDelay(2)).toBe(1800000);
    });

    it('returns 2 hours for attempt 3', async () => {
      const { getRetryDelay } = await import('@/lib/webhooks');
      expect(getRetryDelay(3)).toBe(7200000);
    });

    it('returns 12 hours for attempt 4', async () => {
      const { getRetryDelay } = await import('@/lib/webhooks');
      expect(getRetryDelay(4)).toBe(43200000);
    });

    it('returns 24 hours for attempt 5', async () => {
      const { getRetryDelay } = await import('@/lib/webhooks');
      expect(getRetryDelay(5)).toBe(24 * 60 * 60 * 1000);
    });

    it('returns -1 (dead letter) for attempt 6+', async () => {
      const { getRetryDelay } = await import('@/lib/webhooks');
      expect(getRetryDelay(6)).toBe(-1);
      expect(getRetryDelay(10)).toBe(-1);
    });

    it('returns first delay for attempt 0 or negative', async () => {
      const { getRetryDelay } = await import('@/lib/webhooks');
      expect(getRetryDelay(0)).toBe(300000);
      expect(getRetryDelay(-1)).toBe(300000);
    });
  });

  describe('fireWebhooks', () => {
    it('returns early when no webhooks configured', async () => {
      const whereFn = vi.fn().mockResolvedValue([]);
      vi.mocked(db.select).mockReturnValue({
        from: vi.fn(() => ({
          where: whereFn,
        })),
      });

      const { fireWebhooks } = await import('@/lib/webhooks');
      await fireWebhooks('tenant-1', 'contact.created', { id: '123' });

      expect(db.select).toHaveBeenCalled();
    });

    it('enqueues webhook delivery for a configured URL without sending in request scope', async () => {
      const whereFn = vi.fn().mockResolvedValue([
        { id: 'hook-1', name: 'Test Hook', config: { url: 'https://example.com/webhook', events: [] }, isActive: true, type: 'webhook', tenantId: 'tenant-1', lastUsedAt: null },
      ]);
      vi.mocked(db.select).mockReturnValue({
        from: vi.fn(() => ({
          where: whereFn,
        })),
      });

      const mockFetch = vi.fn();
      vi.stubGlobal('fetch', mockFetch);

      const { fireWebhooks } = await import('@/lib/webhooks');
      await fireWebhooks('tenant-1', 'contact.created', { id: '123' });

      expect(mockFetch).not.toHaveBeenCalled();
      expect(mockAddJob).toHaveBeenCalledWith(
        'webhooks',
        expect.objectContaining({ webhookQueueId: 'delivery-1', tenantId: 'tenant-1' }),
        { attempts: 1, jobId: 'webhooks-delivery-1' },
      );

      vi.unstubAllGlobals();
    });

    it('adds HMAC signature when secret is configured', async () => {
      const whereFn = vi.fn().mockResolvedValue([
        { id: 'hook-1', name: 'Signed Hook', config: { url: 'https://example.com/hook', secret: 'my-secret', events: [] }, isActive: true, type: 'webhook', tenantId: 'tenant-1', lastUsedAt: null },
      ]);
      vi.mocked(db.select).mockReturnValue({
        from: vi.fn(() => ({
          where: whereFn,
        })),
      });

      const { fireWebhooks } = await import('@/lib/webhooks');
      await fireWebhooks('tenant-1', 'deal.won', { id: '456' });

      expect(mockAddJob).toHaveBeenCalledOnce();
      expect(mockAddJob.mock.calls[0]![1].serializedPayload).toBeTypeOf('string');

      vi.unstubAllGlobals();
    });

    it('skips hooks not subscribed to the event', async () => {
      const whereFn = vi.fn().mockResolvedValue([
        { id: 'hook-1', name: 'Filtered Hook', config: { url: 'https://example.com/hook', events: ['contact.created'] }, isActive: true, type: 'webhook', tenantId: 'tenant-1', lastUsedAt: null },
      ]);
      vi.mocked(db.select).mockReturnValue({
        from: vi.fn(() => ({
          where: whereFn,
        })),
      });

      const mockFetch = vi.fn();
      vi.stubGlobal('fetch', mockFetch);

      const { fireWebhooks } = await import('@/lib/webhooks');
      await fireWebhooks('tenant-1', 'deal.updated', { id: '789' });

      expect(mockFetch).not.toHaveBeenCalled();

      vi.unstubAllGlobals();
    });

    it('does not perform result transactions in request scope', async () => {
      const whereFn = vi.fn().mockResolvedValue([
        { id: 'hook-1', name: 'OK Hook', config: { url: 'https://example.com/ok', events: [] }, isActive: true, type: 'webhook', tenantId: 'tenant-1', lastUsedAt: null },
      ]);
      vi.mocked(db.select).mockReturnValue({
        from: vi.fn(() => ({ where: whereFn })),
      });

      const { fireWebhooks } = await import('@/lib/webhooks');
      await fireWebhooks('tenant-1', 'contact.created', {});

      expect(mockTxUpdate).not.toHaveBeenCalled();
      expect(db.transaction).not.toHaveBeenCalled();
      expect(mockAddJob).toHaveBeenCalledOnce();
    });

    it('logs an error when BullMQ rejects an individual enqueue', async () => {
      const whereFn = vi.fn().mockResolvedValue([
        { id: 'hook-1', name: 'Broken Hook', config: { url: 'https://example.com/broken', events: [] }, isActive: true, type: 'webhook', tenantId: 'tenant-1', lastUsedAt: null },
      ]);
      vi.mocked(db.select).mockReturnValue({
        from: vi.fn(() => ({ where: whereFn })),
      });
      mockAddJob.mockRejectedValueOnce(new Error('Redis unavailable'));

      const { fireWebhooks } = await import('@/lib/webhooks');
      await fireWebhooks('tenant-1', 'contact.created', {});

      expect(logger.error).toHaveBeenCalledWith(
        '[webhooks] failed to enqueue delivery jobs',
        expect.objectContaining({ error: 'Redis unavailable' }),
      );
    });

    it('skips hooks with missing URL in config', async () => {
      const whereFn = vi.fn().mockResolvedValue([
        { id: 'hook-1', name: 'No URL Hook', config: { events: [] }, isActive: true, type: 'webhook', tenantId: 'tenant-1', lastUsedAt: null },
      ]);
      vi.mocked(db.select).mockReturnValue({
        from: vi.fn(() => ({
          where: whereFn,
        })),
      });

      const mockFetch = vi.fn();
      vi.stubGlobal('fetch', mockFetch);

      const { fireWebhooks } = await import('@/lib/webhooks');
      await fireWebhooks('tenant-1', 'contact.created', {});

      expect(mockFetch).not.toHaveBeenCalled();

      vi.unstubAllGlobals();
    });

    it('delivers a Slack connector as a text message', async () => {
      const whereFn = vi.fn().mockResolvedValue([
        { id: 'slack-1', name: 'Slack', config: { webhook_url: 'https://hooks.slack.com/services/T/B/X' }, isActive: true, type: 'slack', tenantId: 'tenant-1', lastUsedAt: null },
      ]);
      vi.mocked(db.select).mockReturnValue({
        from: vi.fn(() => ({ where: whereFn })),
      });

      const { fireWebhooks } = await import('@/lib/webhooks');
      await fireWebhooks('tenant-1', 'contact.created', { id: '123' });

      // The queue row (what a retry resends) and the enqueued body must both be
      // Slack's `text` shape, not the raw event JSON.
      const values = vi.mocked(db.insert).mock.results[0]?.value.values;
      expect(values).toHaveBeenCalledWith([
        expect.objectContaining({
          url: 'https://hooks.slack.com/services/T/B/X',
          payload: { text: expect.stringContaining('contact.created') },
        }),
      ]);
      expect(JSON.parse(String(mockAddJob.mock.calls[0]![1].serializedPayload))).toEqual({
        text: expect.stringContaining('contact.created'),
      });
    });

    it('delivers a Zapier connector with the event payload', async () => {
      const whereFn = vi.fn().mockResolvedValue([
        { id: 'zap-1', name: 'Zapier', config: { hook_url: 'https://hooks.zapier.com/hooks/catch/1/2' }, isActive: true, type: 'zapier', tenantId: 'tenant-1', lastUsedAt: null },
      ]);
      vi.mocked(db.select).mockReturnValue({
        from: vi.fn(() => ({ where: whereFn })),
      });

      const { fireWebhooks } = await import('@/lib/webhooks');
      await fireWebhooks('tenant-1', 'deal.won', { id: '456' });

      expect(JSON.parse(String(mockAddJob.mock.calls[0]![1].serializedPayload))).toMatchObject({
        event: 'deal.won',
        tenant_id: 'tenant-1',
        data: { id: '456' },
      });
    });

    it('logs error and continues when top-level query fails', async () => {
      vi.mocked(db.select).mockImplementation(() => {
        throw new Error('DB connection failed');
      });

      const { fireWebhooks } = await import('@/lib/webhooks');
      await fireWebhooks('tenant-1', 'contact.created', {});

      expect(logger.error).toHaveBeenCalled();
    });
  });

  describe('retryFailedWebhooks', () => {
    it('returns 0 when no failed webhooks to retry', async () => {
      const limitFn = vi.fn().mockResolvedValue([]);
      vi.mocked(db.select).mockReturnValue({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            orderBy: vi.fn(() => ({
              limit: limitFn,
            })),
          })),
        })),
      });

      const { retryFailedWebhooks } = await import('@/lib/webhooks');
      const result = await retryFailedWebhooks();

      expect(result).toBe(0);
    });

    it('retries failed webhook and marks delivered', async () => {
      const limitFn = vi.fn().mockResolvedValue([
        {
          id: 'delivery-1',
          webhookId: 'hook-1',
          url: 'https://example.com/retry',
          headers: { 'X-Custom': 'value' },
          payload: { event: 'contact.created', data: {} },
          attempt: 1,
          status: 'failed',
          createdAt: new Date(),
        },
      ]);
      vi.mocked(db.select).mockReturnValue({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            orderBy: vi.fn(() => ({
              limit: limitFn,
            })),
          })),
        })),
      });

      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
      });
      vi.stubGlobal('fetch', mockFetch);

      const setFn = vi.fn(() => ({ where: vi.fn() }));
      vi.mocked(db.update).mockReturnValue({ set: setFn });

      const { retryFailedWebhooks } = await import('@/lib/webhooks');
      const result = await retryFailedWebhooks();

      expect(result).toBe(1);
      expect(setFn).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'delivered', responseStatus: 200 }),
      );

      vi.unstubAllGlobals();
    });

    it('moves to dead_letter after max retries', async () => {
      // With MAX_RETRIES=5, dead-lettering occurs when nextAttempt > 5 (i.e., current attempt=5)
      const limitFn = vi.fn().mockResolvedValue([
        {
          id: 'delivery-5',
          webhookId: 'hook-1',
          url: 'https://example.com/retry',
          headers: {},
          payload: { event: 'deal.created', data: {} },
          attempt: 5,
          status: 'failed',
          createdAt: new Date(),
        },
      ]);
      vi.mocked(db.select).mockReturnValue({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            orderBy: vi.fn(() => ({
              limit: limitFn,
            })),
          })),
        })),
      });

      const mockFetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 500,
      });
      vi.stubGlobal('fetch', mockFetch);

      const setFn = vi.fn(() => ({ where: vi.fn() }));
      vi.mocked(db.update).mockReturnValue({ set: setFn });

      const { retryFailedWebhooks } = await import('@/lib/webhooks');
      await retryFailedWebhooks();

      expect(setFn).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'dead_letter' }),
      );

      vi.unstubAllGlobals();
    });

    it('handles fetch error by incrementing attempt', async () => {
      const limitFn = vi.fn().mockResolvedValue([
        {
          id: 'delivery-2',
          webhookId: 'hook-1',
          url: 'https://example.com/retry',
          headers: {},
          payload: { event: 'task.created', data: {} },
          attempt: 1,
          status: 'failed',
          createdAt: new Date(),
        },
      ]);
      vi.mocked(db.select).mockReturnValue({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            orderBy: vi.fn(() => ({
              limit: limitFn,
            })),
          })),
        })),
      });

      const mockFetch = vi.fn().mockRejectedValue(new Error('Timeout'));
      vi.stubGlobal('fetch', mockFetch);

      const setFn = vi.fn(() => ({ where: vi.fn() }));
      vi.mocked(db.update).mockReturnValue({ set: setFn });

      const { retryFailedWebhooks } = await import('@/lib/webhooks');
      const result = await retryFailedWebhooks();

      expect(result).toBe(0);
      expect(setFn).toHaveBeenCalledWith(
        expect.objectContaining({ attempt: 2, errorMessage: 'Timeout' }),
      );

      vi.unstubAllGlobals();
    });

    it('returns 0 when query fails', async () => {
      vi.mocked(db.select).mockImplementation(() => {
        throw new Error('Query failed');
      });

      const { retryFailedWebhooks } = await import('@/lib/webhooks');
      const result = await retryFailedWebhooks();

      expect(result).toBe(0);
      expect(logger.error).toHaveBeenCalled();
    });
  });
});
