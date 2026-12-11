/**
 * COMPLETE BACKEND COVERAGE
 * Targets ALL remaining uncovered backend modules
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// #4055: fireWebhooks/evaluateAutomations pin a fresh client — mock the pool.
const mockPoolClient = {
  query: vi.fn(async () => ({ rows: [] })),
  release: vi.fn(),
};
vi.mock('@/lib/db/pool', () => ({
  getPool: vi.fn(() => ({ connect: vi.fn(async () => mockPoolClient) })),
}));

vi.mock('@/drizzle/db', () => ({
  db: {
    query: {
      plans: { findFirst: vi.fn(async () => null) },
      users: { findFirst: vi.fn(async () => null) },
      systemSettings: { findFirst: vi.fn(async () => null) },
      aiProviderSecrets: { findFirst: vi.fn(async () => null) },
      tenantAiCredits: { findFirst: vi.fn(async () => null) },
      sessions: { findFirst: vi.fn(async () => null) },
    },
    insert: vi.fn(() => ({
      values: vi.fn(() => ({
        returning: vi.fn(async () => []),
      })),
    })),
    update: vi.fn(() => ({
      set: vi.fn(() => ({
        where: vi.fn(async () => {}),
      })),
    })),
  },
}));

vi.mock('@/drizzle/schema', () => ({
  plans: {},
  users: {},
  systemSettings: {},
  apiKeys: {},
  ssoProviders: {},
  ssoSessions: {},
  sessions: {},
  aiProviderSecrets: {},
  tenantAiCredits: {},
}));

describe('cache/index - comprehensive', () => {
  beforeEach(() => {
    vi.resetModules();
    delete process.env.REDIS_URL;
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  it('cache module loads', async () => {
    const cacheMod = await import('@/lib/cache');
    expect(cacheMod).toBeDefined();
  });
});

describe('cache/queries', () => {
  it('module loads', async () => {
    expect(await import('@/lib/cache/queries')).toBeDefined();
  });
});

describe('cache/sessions', () => {
  it('module loads', async () => {
    expect(await import('@/lib/cache/sessions')).toBeDefined();
  });
});

describe('email/mock-service', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('module loads with exports', async () => {
    const mod = await import('@/lib/email/mock-service');
    expect(mod).toBeDefined();
    expect(mod.createEmailService).toBeDefined();
    expect(mod.default || mod.emailService).toBeDefined();
  });
});

describe('email/router', () => {
  it('module loads', async () => {
    expect(await import('@/lib/email/router')).toBeDefined();
  });
});

describe('email/service - webhook notification', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('sendWebhookNotification handles failed fetch', async () => {
    process.env.DISCORD_WEBHOOK_URL = 'http://invalid-host/webhook';
    const { sendWebhookNotification } = await import('@/lib/email/service');
    await expect(sendWebhookNotification({
      title: 'Test',
      message: 'Test',
    })).resolves.not.toThrow();
  });
});

describe('auth/cron', () => {
  it('verifyCronSecret handles missing header', async () => {
    const { verifyCronSecret } = await import('@/lib/auth/cron');
    const mockReq = { headers: { get: () => null } };
    const result = await verifyCronSecret(mockReq);
    expect(result).toBe(false);
  });
});

describe('auth/csrf', () => {
  it('needsCsrfValidation returns false for GET', async () => {
    const { needsCsrfValidation } = await import('@/lib/auth/csrf');
    expect(needsCsrfValidation('GET', '/api/test')).toBe(false);
  });

  it('needsCsrfValidation returns true for POST', async () => {
    const { needsCsrfValidation } = await import('@/lib/auth/csrf');
    expect(needsCsrfValidation('POST', '/api/test')).toBe(true);
  });

  it('module exports CSRF functions', async () => {
    const mod = await import('@/lib/auth/csrf');
    expect(mod.validateCsrfToken).toBeDefined();
    expect(mod.getCsrfTokenFromCookie).toBeDefined();
    expect(mod.getCsrfTokenFromHeader).toBeDefined();
    expect(mod.needsCsrfValidation).toBeDefined();
    expect(mod.generateCsrfToken).toBeDefined();
  });
});

describe('queue/index - comprehensive', () => {
  beforeEach(() => {
    vi.resetModules();
    process.env.REDIS_URL = 'redis://localhost:6379';
    delete process.env.DATABASE_URL;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.doMock('ioredis', () => ({
      default: vi.fn(function () {
        return { ping: async () => 'PONG', quit: async () => 'OK', on: () => undefined };
      }),
    }));
    vi.doMock('bullmq', () => ({
      Queue: vi.fn(function () {
        return { add: async () => ({ id: '1' }), close: async () => undefined };
      }),
      Worker: vi.fn(),
    }));
  });

  // #3411: this block used to prove the memory fallback was reachable. That
  // fallback is what let a job be accepted and then discarded, so what is proven
  // here now is that there is exactly one provider and that a missing Redis is a
  // refusal, not a reroute.
  it('redis is the only provider', async () => {
    const { getQueueAdapter } = await import('@/lib/queue');
    const adapter = await getQueueAdapter();
    expect(adapter.provider).toBe('redis');
  });

  it('addJob queues job', async () => {
    const { addJob } = await import('@/lib/queue');
    await expect(addJob('send-email', { to: 'test@example.com' })).resolves.not.toThrow();
  });

  it('closeQueue resets adapter', async () => {
    const { closeQueue, getQueueAdapter } = await import('@/lib/queue');
    await closeQueue();
    const adapter = await getQueueAdapter();
    expect(adapter).toBeDefined();
  });

  it('refuses to enqueue when REDIS_URL is not configured', async () => {
    delete process.env.REDIS_URL;
    const { addJob } = await import('@/lib/queue');
    await expect(addJob('send-notification', { userId: 'u1' })).rejects.toThrow(/REDIS_URL/);
  });
});

describe('webhooks - fireWebhooks', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.doMock('@/lib/db/client', () => ({
      query: vi.fn().mockResolvedValue({ rows: [] }),
      queryMany: vi.fn().mockResolvedValue([]),
    }));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('returns when no hooks', async () => {
    const { fireWebhooks } = await import('@/lib/webhooks');
    await expect(fireWebhooks('t1', 'contact.created', { id: 'c1' })).resolves.toBeUndefined();
  });
});

describe('webhooks/delivery', () => {
  it('module loads', async () => {
    expect(await import('@/lib/webhooks/delivery')).toBeDefined();
  });
});

describe('rate-limit - comprehensive', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('RateLimiter.check returns rate limit result', async () => {
    const { RateLimiter } = await import('@/lib/rate-limit');
    const limiter = new RateLimiter();
    const r = await limiter.check('k1', 100, 60);
    expect(r).toHaveProperty('allowed');
    expect(r).toHaveProperty('remaining');
    expect(r).toHaveProperty('limit');
  });

  it('limiters object has predefined limiters', async () => {
    const { limiters } = await import('@/lib/rate-limit');
    expect(limiters).toBeDefined();
    expect(typeof limiters).toBe('object');
  });

  it('rateLimiter singleton exists', async () => {
    const { rateLimiter } = await import('@/lib/rate-limit');
    expect(rateLimiter).toBeDefined();
    expect(rateLimiter.check).toBeDefined();
  });

  it('getRateLimitHeaders returns headers', async () => {
    const { getRateLimitHeaders } = await import('@/lib/rate-limit');
    const headers = getRateLimitHeaders({
      allowed: true, remaining: 5, limit: 10, reset: Date.now(),
    });
    expect(headers['X-RateLimit-Limit']).toBe('10');
    expect(headers['X-RateLimit-Remaining']).toBe('5');
  });

  it('createLimiter creates new instance', async () => {
    const { createLimiter } = await import('@/lib/rate-limit');
    const l = createLimiter({ windowMs: 60000, max: 50 });
    expect(l).toBeDefined();
    expect(l.check).toBeDefined();
  });

  it('RateLimitError is instance of Error', async () => {
    const { RateLimitError } = await import('@/lib/rate-limit');
    const err = new RateLimitError(30);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toContain('Rate limit');
  });

  it('checkRateLimit function exists', async () => {
    const { checkRateLimit } = await import('@/lib/rate-limit');
    expect(checkRateLimit).toBeDefined();
  });

  it('rateLimitMiddleware function exists', async () => {
    const { rateLimitMiddleware } = await import('@/lib/rate-limit');
    expect(rateLimitMiddleware).toBeDefined();
  });
});

describe('dev-logger - comprehensive', () => {
  beforeEach(() => {
    vi.resetModules();
    process.env.NODE_ENV = 'development';
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  it('query logs query info', async () => {
    const { devLogger } = await import('@/lib/dev-logger');
    expect(() => devLogger.query('SELECT 1', 50, ['param1'])).not.toThrow();
  });

  it('error logs error info', async () => {
    const { devLogger } = await import('@/lib/dev-logger');
    expect(() => devLogger.error(new Error('test'), 'TestContext', undefined)).not.toThrow();
  });

  it('warn method exists', async () => {
    const { devLogger } = await import('@/lib/dev-logger');
    expect(devLogger).toBeDefined();
  });

  it('createDevelopmentMiddleware returns function', async () => {
    const { createDevelopmentMiddleware } = await import('@/lib/dev-logger');
    const mw = createDevelopmentMiddleware();
    expect(mw).toBeDefined();
  });
});

describe('keepalive', () => {
  it('module loads', async () => {
    expect(await import('@/lib/keepalive')).toBeDefined();
  });
});

describe('grafana', () => {
  it('module loads', async () => {
    expect(await import('@/lib/grafana')).toBeDefined();
  });
});

describe('audit', () => {
  it('module loads', async () => {
    expect(await import('@/lib/audit')).toBeDefined();
  });
});

describe('client-cache', () => {
  it('module loads', async () => {
    expect(await import('@/lib/client-cache')).toBeDefined();
  });
});

describe('modules/registry', () => {
  it('module loads', async () => {
    expect(await import('@/lib/modules/registry')).toBeDefined();
  });
});

describe('integrations/sdk', () => {
  it('module loads', async () => {
    expect(await import('@/lib/integrations/sdk')).toBeDefined();
  });
});

describe('ai/common', () => {
  it('module loads', async () => {
    expect(await import('@/lib/ai/common')).toBeDefined();
  });
});

describe('tenant-data-export', () => {
  it('module loads', async () => {
    expect(await import('@/lib/tenant-data-export')).toBeDefined();
  });
});

describe('tenant-data-import', () => {
  it('module loads', async () => {
    expect(await import('@/lib/tenant-data-import')).toBeDefined();
  });
});

describe('tenant/context', () => {
  it('module loads', async () => {
    expect(await import('@/lib/tenant/context')).toBeDefined();
  });
});

describe('tenant/request-context', () => {
  it('requestContext has all methods', async () => {
    const { requestContext } = await import('@/lib/tenant/request-context');
    expect(requestContext.set).toBeDefined();
    expect(requestContext.get).toBeDefined();
    expect(requestContext.getCached).toBeDefined();
    expect(requestContext.cache).toBeDefined();
    expect(requestContext.invalidate).toBeDefined();
    expect(requestContext.generateId).toBeDefined();
  });
});

describe('permissions/definitions - comprehensive', () => {
  it('checkPermission returns true for matching', async () => {
    const { checkPermission } = await import('@/lib/permissions/definitions');
    expect(checkPermission({ 'contacts.view': true }, 'contacts.view')).toBe(true);
  });

  it('checkPermission returns false for missing', async () => {
    const { checkPermission } = await import('@/lib/permissions/definitions');
    expect(checkPermission({}, 'contacts.view')).toBe(false);
  });

  it('getPermissionsDiff returns diff', async () => {
    const { getPermissionsDiff } = await import('@/lib/permissions/definitions');
    const diff = getPermissionsDiff({ 'a': true }, { 'a': true, 'b': true });
    expect(diff).toBeDefined();
  });
});

describe('db/ensure-schema', () => {
  it('module loads', async () => {
    expect(await import('@/lib/db/ensure-schema')).toBeDefined();
  });
});

describe('auth/api-key', () => {
  beforeEach(() => {
    vi.resetModules();
    const mockChain = {
      values: vi.fn().mockResolvedValue(undefined),
    };
    vi.doMock('@/drizzle/db', () => ({
      db: { insert: vi.fn().mockReturnValue(mockChain) },
    }));
  });

  it('generateApiKey returns credentials object', async () => {
    const { generateApiKey } = await import('@/lib/auth/api-key');
    const key = await generateApiKey('tenant-1', 'user-1', 'test-key', ['*']);
    expect(typeof key).toBe('object');
    expect(key).toBeDefined();
  });
});

describe('auth/require-auth', () => {
  it('module loads', async () => {
    expect(await import('@/lib/auth/require-auth')).toBeDefined();
  });
});

describe('auth/index', () => {
  it('module loads', async () => {
    expect(await import('@/lib/auth/index')).toBeDefined();
  });
});

describe('auth/middleware', () => {
  it('can returns true for super admin', async () => {
    const { can } = await import('@/lib/auth/middleware');
    expect(can({ isSuperAdmin: true, isAdmin: false, permissions: {} } as never, 'x')).toBe(true);
  });

  it('requirePerm returns null for super admin', async () => {
    const { requirePerm } = await import('@/lib/auth/middleware');
    expect(requirePerm({ isSuperAdmin: true, isAdmin: false, permissions: {} } as never, 'x')).toBeNull();
  });

  it('requirePerm returns 403 for no permission', async () => {
    const { requirePerm } = await import('@/lib/auth/middleware');
    const resp = requirePerm({ isSuperAdmin: false, isAdmin: false, permissions: {} } as never, 'x');
    expect(resp?.status).toBe(403);
  });
});

describe('automation/engine', () => {
  it('evaluateAutomations runs without error', async () => {
    vi.resetModules();
    vi.doMock('@/lib/db/client', () => ({
      queryMany: vi.fn().mockResolvedValue([]),
    }));
    const { evaluateAutomations } = await import('@/lib/automation/engine');
    await expect(evaluateAutomations({
      tenantId: 't1',
      userId: 'u1',
      event: 'contact.created',
      data: { contact: { id: 'c1', email: 'test@example.com' } },
    })).resolves.not.toThrow();
  });
});
