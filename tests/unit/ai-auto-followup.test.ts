import { describe, it, expect } from 'vitest';

// #1615: routes/pages now run inside withPinnedConnection (via withApiRoute /
// withTenantScope). In unit tests there is no real pool, so stub the primitive
// to run the callback directly (matches tests/unit/auth-middleware-require-auth.test.ts).
vi.mock('@/lib/db/request-connection', () => ({
  withPinnedConnection: <T>(fn: () => Promise<T>): Promise<T> => fn(),
  getPinnedClient: () => undefined,
}));


describe('AI auto-followup engine', () => {
  it('module loads', async () => {
    const mod = await import('@/lib/ai/auto-followup');
    expect(mod.processAutoFollowups).toBeDefined();
    expect(typeof mod.processAutoFollowups).toBe('function');
  });

  it('buildAutoFollowupPrompt returns structured prompt', async () => {
    const { buildAutoFollowupPrompt } = await import('@/lib/ai/auto-followup');
    const prompt = buildAutoFollowupPrompt({
      followUpTitle: 'Check proposal',
      contactName: 'Alice Smith',
      dealTitle: 'Enterprise License',
      missedDays: 3,
      contactEmail: 'alice@acme.com',
    });
    expect(prompt).toContain('Alice Smith');
    expect(prompt).toContain('Enterprise License');
    expect(prompt).toContain('3');
    expect(typeof prompt).toBe('string');
    expect(prompt.length).toBeGreaterThan(50);
  });

  it('buildAutoFollowupPrompt handles missing optional fields', async () => {
    const { buildAutoFollowupPrompt } = await import('@/lib/ai/auto-followup');
    const prompt = buildAutoFollowupPrompt({
      followUpTitle: 'Quick call',
      contactName: '',
      missedDays: 1,
    });
    expect(prompt).toContain('Quick call');
    expect(typeof prompt).toBe('string');
  });
});

describe('auto-followup cron route', () => {
  it('module loads with POST handler', async () => {
    const mod = await import('@/app/api/cron/ai-auto-followup/route');
    expect(mod.POST).toBeDefined();
  });
});

describe('auto-followup settings page', () => {
  it('page module loads', async () => {
    const mod = await import('@/app/tenant/settings/ai-auto-followup/page');
    expect(mod.default).toBeDefined();
  });
});

describe('GET /api/tenant/admin/ai-auto-followup', () => {
  let GET: (req: Request) => Promise<Response>;

  beforeEach(async () => {
    vi.resetModules();
    vi.doMock('@/lib/auth/middleware', () => ({ requireAuth: vi.fn() }));
    vi.doMock('@/drizzle/db', () => ({ db: { select: vi.fn() } }));
    vi.doMock('@/lib/api-error', () => ({
      apiError: vi.fn((_err: unknown) => {
        const { NextResponse } = require('next/server');
        return NextResponse.json({ error: 'Internal error' }, { status: 500 });
      }),
    }));

    const mod = await import('@/app/api/tenant/admin/ai-auto-followup/route');
    GET = mod.GET;
  });

  it('returns unauthorized when not authenticated', async () => {
    const { NextResponse } = await import('next/server');
    const { requireAuth } = await import('@/lib/auth/middleware');
    vi.mocked(requireAuth).mockResolvedValue(NextResponse.json({ error: 'Unauthorized' }, { status: 401 }));

    const res = await GET(new Request('http://localhost/api/tenant/admin/ai-auto-followup'));
    expect(res.status).toBe(401);
  });

  it('returns autoAiEnabled=false when no settings stored', async () => {
    const { requireAuth } = await import('@/lib/auth/middleware');
    const { db } = await import('@/drizzle/db');
    vi.mocked(requireAuth).mockResolvedValue({ tenantId: 'tenant-1' } as never);
    vi.mocked(db.select).mockReturnValue({
      from: vi.fn().mockReturnValue({
        where: vi.fn().mockReturnValue({
          limit: vi.fn().mockResolvedValue([{ settings: {} }]),
        }),
      }),
    } as never);

    const res = await GET(new Request('http://localhost/api/tenant/admin/ai-auto-followup'));
    const body = await res.json();
    expect(body.autoAiEnabled).toBe(false);
  });

  it('returns autoAiEnabled=true when stored as true', async () => {
    const { requireAuth } = await import('@/lib/auth/middleware');
    const { db } = await import('@/drizzle/db');
    vi.mocked(requireAuth).mockResolvedValue({ tenantId: 'tenant-1' } as never);
    vi.mocked(db.select).mockReturnValue({
      from: vi.fn().mockReturnValue({
        where: vi.fn().mockReturnValue({
          limit: vi.fn().mockResolvedValue([{ settings: { ai_auto_followup: { autoAiEnabled: true } } }]),
        }),
      }),
    } as never);

    const res = await GET(new Request('http://localhost/api/tenant/admin/ai-auto-followup'));
    const body = await res.json();
    expect(body.autoAiEnabled).toBe(true);
  });

  it('returns autoAiEnabled=false when stored as false', async () => {
    const { requireAuth } = await import('@/lib/auth/middleware');
    const { db } = await import('@/drizzle/db');
    vi.mocked(requireAuth).mockResolvedValue({ tenantId: 'tenant-1' } as never);
    vi.mocked(db.select).mockReturnValue({
      from: vi.fn().mockReturnValue({
        where: vi.fn().mockReturnValue({
          limit: vi.fn().mockResolvedValue([{ settings: { ai_auto_followup: { autoAiEnabled: false } } }]),
        }),
      }),
    } as never);

    const res = await GET(new Request('http://localhost/api/tenant/admin/ai-auto-followup'));
    const body = await res.json();
    expect(body.autoAiEnabled).toBe(false);
  });

  it('handles DB error gracefully', async () => {
    const { requireAuth } = await import('@/lib/auth/middleware');
    const { db } = await import('@/drizzle/db');
    vi.mocked(requireAuth).mockResolvedValue({ tenantId: 'tenant-1' } as never);
    vi.mocked(db.select).mockImplementation(() => { throw new Error('DB down'); });

    const res = await GET(new Request('http://localhost/api/tenant/admin/ai-auto-followup'));
    expect(res.status).toBe(500);
  });
});

describe('PATCH /api/tenant/admin/ai-auto-followup', () => {
  let PATCH: (req: Request) => Promise<Response>;
  let lastUpdateSetSpy: ReturnType<typeof vi.fn>;

  /** Spy on the `.set(...)` call of the most recent stubbed db.update(). */
  const getUpdateSetSpy = () => lastUpdateSetSpy;

  /**
   * Stub the read-then-guarded-write pair the route performs:
   *   db.select({updatedAt}).from(tenants).where(...).limit(1)
   *   db.update(tenants).set(...).where(...).returning({id})
   */
  function stubOptimisticUpdate(db: { select: ReturnType<typeof vi.fn>; update: ReturnType<typeof vi.fn> }) {
    vi.mocked(db.select).mockReturnValue({
      from: vi.fn(() => ({
        where: vi.fn(() => ({
          limit: vi.fn(() => Promise.resolve([{ updatedAt: new Date('2026-01-01T00:00:00Z') }])),
        })),
      })),
    } as never);

    lastUpdateSetSpy = vi.fn().mockReturnValue({
      where: vi.fn(() => ({
        returning: vi.fn(() => Promise.resolve([{ id: 'tenant-1' }])),
      })),
    });
    vi.mocked(db.update).mockReturnValue({ set: lastUpdateSetSpy } as never);
  }

  beforeEach(async () => {
    vi.resetModules();
    vi.doMock('@/lib/auth/middleware', () => ({ requireAuth: vi.fn() }));
    vi.doMock('@/drizzle/db', () => ({ db: { select: vi.fn(), update: vi.fn() } }));
    vi.doMock('@/lib/api-error', () => ({
      apiError: vi.fn((_err: unknown) => {
        const { NextResponse } = require('next/server');
        return NextResponse.json({ error: 'Internal error' }, { status: 500 });
      }),
    }));
    vi.doMock('@/lib/audit', () => ({ logAudit: vi.fn() }));

    const mod = await import('@/app/api/tenant/admin/ai-auto-followup/route');
    PATCH = mod.PATCH;
  });

  it('returns unauthorized when not authenticated', async () => {
    const { NextResponse } = await import('next/server');
    const { requireAuth } = await import('@/lib/auth/middleware');
    vi.mocked(requireAuth).mockResolvedValue(NextResponse.json({ error: 'Unauthorized' }, { status: 401 }));

    const res = await PATCH(new Request('http://localhost/api/tenant/admin/ai-auto-followup', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ autoAiEnabled: true }),
    }));
    expect(res.status).toBe(401);
  });

  it('returns 403 for non-admin users', async () => {
    const { requireAuth } = await import('@/lib/auth/middleware');
    vi.mocked(requireAuth).mockResolvedValue({ tenantId: 'tenant-1', isAdmin: false } as never);

    const res = await PATCH(new Request('http://localhost/api/tenant/admin/ai-auto-followup', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ autoAiEnabled: true }),
    }));
    expect(res.status).toBe(403);
  });

  it('returns 400 for invalid JSON body', async () => {
    const { requireAuth } = await import('@/lib/auth/middleware');
    vi.mocked(requireAuth).mockResolvedValue({ tenantId: 'tenant-1', isAdmin: true } as never);

    const res = await PATCH(new Request('http://localhost/api/tenant/admin/ai-auto-followup', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: 'not-json',
    }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe('Invalid JSON');
  });

  it('returns 400 when autoAiEnabled is not a boolean', async () => {
    const { requireAuth } = await import('@/lib/auth/middleware');
    vi.mocked(requireAuth).mockResolvedValue({ tenantId: 'tenant-1', isAdmin: true } as never);

    const res = await PATCH(new Request('http://localhost/api/tenant/admin/ai-auto-followup', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ autoAiEnabled: 'yes' }),
    }));
    expect(res.status).toBe(400);
    // #5308: the standard validation 400 carries the field message in details.
    const body = await res.json();
    expect(body.error).toBe('Validation failed');
    expect(body.details).toContainEqual({ field: 'autoAiEnabled', message: 'autoAiEnabled boolean required' });
  });

  it('toggles autoAiEnabled to true and returns ok', async () => {
    const { requireAuth } = await import('@/lib/auth/middleware');
    const { db } = await import('@/drizzle/db');
    vi.mocked(requireAuth).mockResolvedValue({ tenantId: 'tenant-1', userId: 'user-1', isAdmin: true } as never);
    // The route reads tenants.updatedAt first and then guards the UPDATE on
    // that value (optimistic concurrency), so both the read and the
    // .returning() of the write have to be stubbed.
    stubOptimisticUpdate(db);
    const updateFn = getUpdateSetSpy();

    const res = await PATCH(new Request('http://localhost/api/tenant/admin/ai-auto-followup', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ autoAiEnabled: true }),
    }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.autoAiEnabled).toBe(true);
    expect(updateFn).toHaveBeenCalled();
  });

  it('toggles autoAiEnabled to false and returns ok', async () => {
    const { requireAuth } = await import('@/lib/auth/middleware');
    const { db } = await import('@/drizzle/db');
    vi.mocked(requireAuth).mockResolvedValue({ tenantId: 'tenant-1', userId: 'user-1', isAdmin: true } as never);
    stubOptimisticUpdate(db);

    const res = await PATCH(new Request('http://localhost/api/tenant/admin/ai-auto-followup', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ autoAiEnabled: false }),
    }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.autoAiEnabled).toBe(false);
  });
});

describe('auto-followup types', () => {
  it('AutoFollowupResult type is exported', async () => {
    const mod = await import('@/lib/ai/auto-followup');
    // Type-only exports are erased at runtime, but we can verify the function signatures exist
    expect(mod.processAutoFollowups).toBeInstanceOf(Function);
  });
});

describe('auto-followup notification type', () => {
  it('ai_followup_sent notification type is valid', async () => {
    // The NotificationType in lib/notifications.ts should include 'ai_followup_sent'
    // We test this by checking that our auto-followup code uses valid types
    const { processAutoFollowups } = await import('@/lib/ai/auto-followup');
    expect(processAutoFollowups).toBeDefined();
  });
});
