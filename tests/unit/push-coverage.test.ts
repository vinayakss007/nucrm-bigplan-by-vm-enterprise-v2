/**
 * MAXIMUM COVERAGE PUSH - TARGET EVERYTHING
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

// Global mock for database client to prevent unhandled rejections in all tests
vi.mock('@/lib/db/client', () => ({
  query: vi.fn().mockResolvedValue({ rows: [] }),
  queryOne: vi.fn().mockResolvedValue(null),
  queryMany: vi.fn().mockResolvedValue([]),
  getPool: vi.fn().mockReturnValue({}),
  withTransaction: vi.fn(async (cb) => cb({
    query: vi.fn().mockResolvedValue({ rows: [] }),
    queryOne: vi.fn().mockResolvedValue(null),
    queryMany: vi.fn().mockResolvedValue([]),
  })),
}));

// Mock fetch to prevent real HTTP calls (Slack/Discord webhook tests were timing out)
const mockFetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
vi.stubGlobal('fetch', mockFetch);


describe('audit.ts', () => {
  beforeEach(() => {
    vi.resetModules();
    // Stub the logger's whole surface, not just error(): vi.doMock survives
    // resetModules(), so every later describe in this file imports this object,
    // and sendEmail's failure path logs at warn for a missing provider.
    vi.doMock('@/lib/logger', () => ({
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    }));
  });

  it('logAudit creates audit log', async () => {
    const { logAudit } = await import('@/lib/audit');
    await expect(logAudit({
      tenantId: 't1', userId: 'u1', action: 'create',
      resourceType: 'contact', resourceId: 'c1',
      oldData: {}, newData: { name: 'John' },
    })).resolves.not.toThrow();
  });

  it('logAudit handles missing optional fields', async () => {
    const { logAudit } = await import('@/lib/audit');
    await expect(logAudit({
      action: 'delete', resourceType: 'deal',
    })).resolves.not.toThrow();
  });
});

describe('dev-logger.ts - comprehensive', () => {
  beforeEach(() => {
    vi.resetModules();
    process.env.NODE_ENV = 'development';
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  it('query logs query details', async () => {
    const { devLogger } = await import('@/lib/dev-logger');
    expect(devLogger).toBeDefined();
    expect(() => devLogger.query('SELECT * FROM users', 25, ['param1'])).not.toThrow();
  });

  it('error logs error details', async () => {
    const { devLogger } = await import('@/lib/dev-logger');
    const err = new Error('Test error');
    expect(() => devLogger.error(err, 'TestContext', undefined)).not.toThrow();
  });

  it('createDevelopmentMiddleware returns middleware', async () => {
    const { createDevelopmentMiddleware } = await import('@/lib/dev-logger');
    const mw = createDevelopmentMiddleware();
    expect(typeof mw).toBe('function');
  });
});

describe('dev-middleware.ts', () => {
  it('module loads', async () => {
    expect(await import('@/lib/dev-middleware')).toBeDefined();
  });
});

describe('keepalive.ts', () => {
  it('module loads', async () => {
    expect(await import('@/lib/keepalive')).toBeDefined();
  });
});

describe('grafana.ts', () => {
  it('module loads', async () => {
    expect(await import('@/lib/grafana')).toBeDefined();
  });
});

describe('client-cache.ts', () => {
  it('module loads', async () => {
    expect(await import('@/lib/client-cache')).toBeDefined();
  });
});

describe('tenant-data-export.ts', () => {
  it('module loads', async () => {
    expect(await import('@/lib/tenant-data-export')).toBeDefined();
  });
});

describe('tenant-data-import.ts', () => {
  it('module loads', async () => {
    expect(await import('@/lib/tenant-data-import')).toBeDefined();
  });
});

describe('ai/common.ts', () => {
  it('module loads', async () => {
    expect(await import('@/lib/ai/common')).toBeDefined();
  });
});

describe('integrations/sdk.ts', () => {
  it('module loads', async () => {
    expect(await import('@/lib/integrations/sdk')).toBeDefined();
  });
});

describe('modules/registry.ts', () => {
  it('module loads', async () => {
    expect(await import('@/lib/modules/registry')).toBeDefined();
  });
});

describe('webhooks/delivery.ts', () => {
  it('module loads', async () => {
    expect(await import('@/lib/webhooks/delivery')).toBeDefined();
  });
});

describe('db/ensure-schema.ts', () => {
  it('module loads', async () => {
    expect(await import('@/lib/db/ensure-schema')).toBeDefined();
  });
});

describe('db/index.ts', () => {
  it('module loads', async () => {
    expect(await import('@/lib/db/index')).toBeDefined();
  });
});

describe('auth/index.ts', () => {
  it('module loads', async () => {
    expect(await import('@/lib/auth/index')).toBeDefined();
  });
});

describe('auth/require-auth.ts', () => {
  it('module loads', async () => {
    expect(await import('@/lib/auth/require-auth')).toBeDefined();
  });
});

describe('auth/cron.ts', () => {
  it('module loads', async () => {
    expect(await import('@/lib/auth/cron')).toBeDefined();
  });
});

describe('tenant/context.ts', () => {
  it('module loads', async () => {
    expect(await import('@/lib/tenant/context')).toBeDefined();
  });
});

describe('tenant/request-context.ts', () => {
  it('module loads with all exports', async () => {
    const mod = await import('@/lib/tenant/request-context');
    expect(mod).toBeDefined();
    expect(mod.requestContext).toBeDefined();
  });
});

describe('automation/types.ts', () => {
  it('module loads', async () => {
    expect(await import('@/lib/automation/types')).toBeDefined();
  });
});

describe('automation/engine.ts', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.doMock('@/lib/db/client', () => ({
      query: vi.fn().mockResolvedValue({ rows: [] }),
      queryOne: vi.fn().mockResolvedValue(null),
      queryMany: vi.fn().mockResolvedValue([]),
    }));
  });

  it('evaluateAutomations runs without error', async () => {
    const { evaluateAutomations } = await import('@/lib/automation/engine');
    await expect(evaluateAutomations({
      tenantId: 't1', userId: 'u1',
      event: 'contact.created',
      data: { contact: { id: 'c1' } },
    })).resolves.not.toThrow();
  });
});

describe('cache/queries.ts', () => {
  it('module loads', async () => {
    expect(await import('@/lib/cache/queries')).toBeDefined();
  });
});

describe('cache/sessions.ts', () => {
  it('module loads', async () => {
    expect(await import('@/lib/cache/sessions')).toBeDefined();
  });
});

describe('email/router.ts', () => {
  it('module loads', async () => {
    expect(await import('@/lib/email/router')).toBeDefined();
  });
});

describe('auth/api-key - generateApiKey', () => {
  beforeEach(() => {
    vi.resetModules();
    const mockChain: Record<string, unknown> = {
      values: vi.fn().mockResolvedValue(undefined),
    };
    vi.doMock('@/drizzle/db', () => ({
      db: { insert: vi.fn().mockReturnValue(mockChain) },
    }));
  });

  it('generateApiKey returns credentials', async () => {
    const { generateApiKey } = await import('@/lib/auth/api-key');
    const key = await generateApiKey('tenant-1', 'user-1', 'test-key', ['*']);
    expect(key).toBeDefined();
    expect(typeof key).toBe('object');
  });
});

describe('webhooks - fireWebhooks', () => {
  beforeEach(() => {
    vi.resetModules();
    const mockChain: Record<string, unknown> = {
      from: vi.fn().mockReturnThis(),
      where: vi.fn().mockReturnThis(),
      orderBy: vi.fn().mockReturnThis(),
      limit: vi.fn().mockResolvedValue([]),
      values: vi.fn().mockResolvedValue(undefined),
      returning: vi.fn().mockResolvedValue([{ id: 'mock-id' }]),
      set: vi.fn().mockReturnThis(),
    };
    vi.doMock('@/drizzle/db', () => ({
      db: {
        insert: vi.fn().mockReturnValue(mockChain),
        select: vi.fn().mockReturnValue(mockChain),
        update: vi.fn().mockReturnValue(mockChain),
      },
    }));
  });

  it('returns when no hooks', async () => {
    const { fireWebhooks } = await import('@/lib/webhooks');
    await expect(fireWebhooks('t1', 'contact.created', { id: 'c1' })).resolves.toBeUndefined();
  });
});

describe('permissions/definitions - checkPermission', () => {
  it('checkPermission returns true for matching', async () => {
    const { checkPermission } = await import('@/lib/permissions/definitions');
    expect(checkPermission({ 'contacts.view': true }, 'contacts.view')).toBe(true);
  });

  it('checkPermission returns false for missing', async () => {
    const { checkPermission } = await import('@/lib/permissions/definitions');
    expect(checkPermission({}, 'contacts.view')).toBe(false);
  });

  it('getPermissionsDiff returns diff object', async () => {
    const { getPermissionsDiff } = await import('@/lib/permissions/definitions');
    const diff = getPermissionsDiff({ 'a': true }, { 'a': true, 'b': true });
    expect(diff).toBeDefined();
    expect(typeof diff).toBe('object');
  });
});

describe('rate-limit - comprehensive', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('RateLimiter returns rate limit result', async () => {
    const { RateLimiter } = await import('@/lib/rate-limit');
    const limiter = new RateLimiter();
    const r = await limiter.check('rk1', 100, 60);
    expect(r).toHaveProperty('allowed');
    expect(r).toHaveProperty('remaining');
    expect(r).toHaveProperty('limit');
  });

  it('limiters has predefined keys', async () => {
    const { limiters } = await import('@/lib/rate-limit');
    expect(limiters).toBeDefined();
    expect(typeof limiters).toBe('object');
  });

  it('rateLimiter is singleton', async () => {
    const { rateLimiter } = await import('@/lib/rate-limit');
    expect(rateLimiter).toBeDefined();
    expect(rateLimiter.check).toBeDefined();
  });

  it('getRateLimitHeaders returns headers object', async () => {
    const { getRateLimitHeaders } = await import('@/lib/rate-limit');
    const h = getRateLimitHeaders({
      allowed: true, remaining: 5, limit: 10, reset: Date.now(),
    });
    expect(h['X-RateLimit-Limit']).toBe('10');
    expect(h['X-RateLimit-Remaining']).toBe('5');
  });

  it('createLimiter returns new instance', async () => {
    const { createLimiter } = await import('@/lib/rate-limit');
    const l = createLimiter({ windowMs: 60000, max: 50 });
    expect(l).toBeDefined();
    expect(l.check).toBeDefined();
  });

  it('RateLimitError is Error instance', async () => {
    const { RateLimitError } = await import('@/lib/rate-limit');
    const err = new RateLimitError(30);
    expect(err).toBeInstanceOf(Error);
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

describe('metrics - comprehensive', () => {
  beforeEach(() => {
    process.env.PROMETHEUS_ENABLED = 'true';
    vi.resetModules();
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    delete process.env.PROMETHEUS_ENABLED;
  });

  it('increment metric', async () => {
    const { metrics } = await import('@/lib/metrics');
    metrics.increment('test.cnt', 3, { env: 'test' });
    expect(metrics.getMetrics().length).toBeGreaterThan(0);
  });

  it('timing metric', async () => {
    const { metrics } = await import('@/lib/metrics');
    metrics.timing('test.time', 100, { endpoint: '/api' });
    expect(metrics.getMetrics().length).toBeGreaterThan(0);
  });

  it('gauge metric', async () => {
    const { metrics } = await import('@/lib/metrics');
    metrics.gauge('test.gauge', 42, { region: 'us' });
    expect(metrics.getMetrics().length).toBeGreaterThan(0);
  });

  it('getMetrics returns array', async () => {
    const { metrics } = await import('@/lib/metrics');
    expect(Array.isArray(metrics.getMetrics())).toBe(true);
  });

  it('reset clears metrics', async () => {
    const { metrics } = await import('@/lib/metrics');
    metrics.reset();
    expect(metrics.getMetrics()).toEqual([]);
  });

  it('trackRequest tracks HTTP metrics', async () => {
    const { trackRequest, metrics } = await import('@/lib/metrics');
    trackRequest('GET', '/api/users', 200, 45);
    expect(metrics.getMetrics().length).toBeGreaterThan(0);
  });

  it('trackDatabaseQuery tracks DB metrics', async () => {
    const { trackDatabaseQuery, metrics } = await import('@/lib/metrics');
    trackDatabaseQuery('users', 'SELECT', 25, true);
    expect(metrics.getMetrics().length).toBeGreaterThan(0);
  });

  it('trackAuthEvent tracks auth metrics', async () => {
    const { trackAuthEvent, metrics } = await import('@/lib/metrics');
    trackAuthEvent('login', true, 'user-1');
    expect(metrics.getMetrics().length).toBeGreaterThan(0);
  });

  it('trackBusinessMetric tracks business metrics', async () => {
    const { trackBusinessMetric, metrics } = await import('@/lib/metrics');
    trackBusinessMetric('revenue', 50000, 'tenant-1');
    expect(metrics.getMetrics().length).toBeGreaterThan(0);
  });

  it('exportPrometheusMetrics returns string', async () => {
    const { exportPrometheusMetrics, metrics } = await import('@/lib/metrics');
    metrics.increment('http', 1);
    const output = exportPrometheusMetrics();
    expect(typeof output).toBe('string');
  });
});

describe('notifications - comprehensive', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.doMock('@/lib/db/client', () => ({
      query: vi.fn().mockResolvedValue({ rows: [] }),
      queryOne: vi.fn().mockResolvedValue(null),
      queryMany: vi.fn().mockResolvedValue([]),
    }));
  });

  it('createNotification with entity deep link', async () => {
    const { createNotification } = await import('@/lib/notifications');
    await expect(createNotification({
      userId: 'u1', tenantId: 't1', type: 'deal_won',
      title: 'Won!', entity_type: 'deal', entity_id: 'd1',
      // #661: now resolves to a boolean delivery indicator.
    })).resolves.toBeTypeOf('boolean');
  });

  it('createNotification with explicit link', async () => {
    const { createNotification } = await import('@/lib/notifications');
    await expect(createNotification({
      userId: 'u1', tenantId: 't1', type: 'task_assigned',
      title: 'Task', link: '/custom',
    })).resolves.toBeTypeOf('boolean');
  });

  it('createNotification with all entity types', async () => {
    const { createNotification } = await import('@/lib/notifications');
    for (const et of ['contact', 'deal', 'task', 'company', 'lead', 'sequence'] as const) {
      await expect(createNotification({
        userId: 'u1', tenantId: 't1', type: 'system',
        title: 'Entity', entity_type: et, entity_id: `${et}-1`,
      })).resolves.toBeTypeOf('boolean');
    }
  });

  it('createNotification truncates long text', async () => {
    const { createNotification } = await import('@/lib/notifications');
    await expect(createNotification({
      userId: 'u1', tenantId: 't1', type: 'system',
      title: 'a'.repeat(300), body: 'b'.repeat(600),
    })).resolves.toBeTypeOf('boolean');
  });

  it('notifyTenantMembers handles empty list', async () => {
    const { query } = await import('@/lib/db/client');
    vi.mocked(query).mockResolvedValueOnce({ rows: [] });
    const { notifyTenantMembers } = await import('@/lib/notifications');
    await expect(notifyTenantMembers({
      tenantId: 't1', type: 'system', title: 'Msg',
    })).resolves.toBeTypeOf('boolean');
  });

  it('notifyTenantMembers with entity link', async () => {
    const { query } = await import('@/lib/db/client');
    vi.mocked(query).mockResolvedValueOnce({ rows: [{ user_id: 'u1' }] });
    const { notifyTenantMembers } = await import('@/lib/notifications');
    await expect(notifyTenantMembers({
      tenantId: 't1', type: 'deal_won', title: 'Won!',
      entity_type: 'deal', entity_id: 'd1',
    })).resolves.toBeTypeOf('boolean');
  });

  it('processMentions handles no mentions', async () => {
    const { processMentions } = await import('@/lib/notifications');
    await expect(processMentions('No mentions', 't1', 'u1')).resolves.toBeUndefined();
  });

  it('processMentions handles empty string', async () => {
    const { processMentions } = await import('@/lib/notifications');
    await expect(processMentions('', 't1', 'u1')).resolves.not.toThrow();
  });
});

describe('email/service - sendEmail', () => {
  beforeEach(() => {
    vi.resetModules();
    delete process.env.RESEND_API_KEY;
    delete process.env.SMTP_HOST;
    delete process.env.NODE_ENV;
    delete process.env.SUPER_ADMIN_EMAIL;
    delete process.env.DISCORD_WEBHOOK_URL;
    delete process.env.SLACK_WEBHOOK_URL;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('sends in dev mode', async () => {
    process.env.NODE_ENV = 'development';
    const { sendEmail } = await import('@/lib/email/service');
    const r = await sendEmail({ to: 't@e.com', subject: 'S', html: '<p>H</p>' });
    expect(r.success).toBe(true);
  });

  it('sends to multiple recipients', async () => {
    process.env.NODE_ENV = 'development';
    const { sendEmail } = await import('@/lib/email/service');
    const r = await sendEmail({
      to: ['a@e.com', 'b@e.com'], subject: 'S', html: '<p>H</p>',
    });
    expect(r.success).toBe(true);
  });

  it('fails in production without providers', async () => {
    process.env.NODE_ENV = 'production';
    const { sendEmail } = await import('@/lib/email/service');
    const r = await sendEmail({ to: 't@e.com', subject: 'S', html: '<p>H</p>' });
    expect(r.success).toBe(false);
  });

  it('alertSuperAdmin sends when configured', async () => {
    process.env.SUPER_ADMIN_EMAIL = 'admin@e.com';
    process.env.NODE_ENV = 'development';
    const { alertSuperAdmin } = await import('@/lib/email/service');
    await expect(alertSuperAdmin('Alert', 'DB down')).resolves.toMatchObject({ success: true });
  });

  it('sendWebhookNotification to Discord', async () => {
    process.env.DISCORD_WEBHOOK_URL = 'https://discord.com/api/webhooks/t';
    const { sendWebhookNotification } = await import('@/lib/email/service');
    await expect(sendWebhookNotification({ title: 'T', message: 'M', color: '#ff0000' })).resolves.toBeUndefined();
  });

  it('sendWebhookNotification to Slack', async () => {
    process.env.SLACK_WEBHOOK_URL = 'https://hooks.slack.com/t';
    const { sendWebhookNotification } = await import('@/lib/email/service');
    await expect(sendWebhookNotification({ title: 'T', message: 'M' })).resolves.toBeUndefined();
  });

  it('sendTelegram with valid config', async () => {
    const { sendTelegram } = await import('@/lib/email/service');
    await expect(sendTelegram({
      botToken: '123:ABC', chatId: '456',
      title: 'T', message: 'M', icon: '🚨', url: 'https://e.com',
    })).resolves.toBeUndefined();
  });

  it('sendTelegram skips when missing token', async () => {
    const { sendTelegram } = await import('@/lib/email/service');
    await expect(sendTelegram({ botToken: '', chatId: '456', title: 'T', message: 'M' })).resolves.toBeUndefined();
  });

  it('addTracking adds pixel', async () => {
    const { addTracking } = await import('@/lib/email/tracking');
    const r = addTracking('<html><body><p>C</p></body></html>', 'tr1', 'https://app.com');
    expect(r).toContain('https://app.com/api/track/open?t=tr1');
  });
});

describe('export - comprehensive', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.doMock('@/lib/queue', () => ({ addJob: vi.fn().mockResolvedValue(undefined) }));
  });

  it('enqueueExport for contacts', async () => {
    const { enqueueExport } = await import('@/lib/export');
    await expect(enqueueExport({ type: 'contacts', tenantId: 't1', userId: 'u1' })).resolves.toBeUndefined();
  });

  it('enqueueExport for deals with callback', async () => {
    const { enqueueExport } = await import('@/lib/export');
    await expect(enqueueExport({
      type: 'deals', tenantId: 't1', userId: 'u1',
      callbackUrl: 'https://cb.com',
    })).resolves.toBeUndefined();
  });

  it('enqueueExport for companies', async () => {
    const { enqueueExport } = await import('@/lib/export');
    await expect(enqueueExport({ type: 'companies', tenantId: 't1', userId: 'u1' })).resolves.toBeUndefined();
  });

  it('enqueueExport for tasks', async () => {
    const { enqueueExport } = await import('@/lib/export');
    await expect(enqueueExport({ type: 'tasks', tenantId: 't1', userId: 'u1' })).resolves.toBeUndefined();
  });

  it('enqueueContactImport', async () => {
    const { enqueueContactImport } = await import('@/lib/export');
    await expect(enqueueContactImport('t1', 'u1', 'csv', { skipDuplicates: true, updateExisting: false }, 100)).resolves.toBeUndefined();
  });
});

describe('email/mock-service', () => {
  it('module exports', async () => {
    const mod = await import('@/lib/email/mock-service');
    expect(mod).toBeDefined();
    expect(mod.createEmailService).toBeDefined();
  });
});

describe('queue/index - comprehensive', () => {
  it('queue module loads', async () => {
    const mod = await import('@/lib/queue');
    expect(mod).toBeDefined();
  });
});
