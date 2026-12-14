/**
 * Unit tests for the off-pin dispatch primitive (#4055, second slice).
 *
 * Detached fireWebhooks/evaluateAutomations calls used to run inside the
 * request's pinned ALS scope: their queries serialized on the request
 * connection and scope exit drained (waited for) all of it. The fix wraps
 * both bodies in withFreshTenantPin — a FORCED fresh pinned client carrying
 * the dispatch tenant's GUCs — so the work runs on its own checkout.
 * Proven here:
 *   - `force: true` acquires a second client inside an existing pin, shadows
 *     the store for that scope only, and restores the outer pin after;
 *   - withFreshTenantPin applies the tenant GUCs (params, no interpolation)
 *     on the fresh client before fn runs, with NO_USER_SENTINEL when the
 *     caller has no actor, and refuses an empty tenant;
 *   - both dispatch entry points actually route through the fresh pin
 *     (source pins, the convention this repo's guard tests keep).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';

type MockClient = {
  query: ReturnType<typeof vi.fn>;
  release: ReturnType<typeof vi.fn>;
};

let clients: MockClient[];

const mockPool = {
  connect: vi.fn(async () => {
    const c: MockClient = {
      query: vi.fn(async () => ({ rows: [] })),
      release: vi.fn(),
    };
    clients.push(c);
    return c;
  }),
};

vi.mock('@/lib/db/pool', () => ({
  getPool: vi.fn(() => mockPool),
}));

describe('db/off-pin dispatch (#4055)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clients = [];
  });

  it('force:true acquires a fresh client inside an existing pin and restores it after', async () => {
    const { withPinnedConnection, getPinnedClient } = await import('@/lib/db/request-connection');

    await withPinnedConnection(async () => {
      const outer = getPinnedClient();
      let innerSeen: unknown;
      await withPinnedConnection(async () => {
        innerSeen = getPinnedClient();
      }, { force: true });
      expect(innerSeen).toBeDefined();
      expect(innerSeen).not.toBe(outer);
      expect(getPinnedClient()).toBe(outer);
    });

    expect(mockPool.connect).toHaveBeenCalledTimes(2);
    // Both the forced inner client and the outer pin were released.
    expect(clients.every((c) => c.release.mock.calls.length === 1)).toBe(true);
  });

  it('withFreshTenantPin sets the tenant GUCs on the fresh client before fn runs', async () => {
    const { withPinnedConnection, getPinnedClient } = await import('@/lib/db/request-connection');
    const { withFreshTenantPin } = await import('@/lib/db/rls');

    await withPinnedConnection(async () => {
      const outer = getPinnedClient();
      let seenInside: unknown;
      await withFreshTenantPin('tenant-7', 'user-7', async () => {
        seenInside = getPinnedClient();
        return 'done';
      });
      expect(seenInside).not.toBe(outer);
      expect(getPinnedClient()).toBe(outer);
    });

    const fresh = clients[1]!;
    const [sql, params] = fresh.query.mock.calls[0] as [string, unknown[]];
    expect(String(sql)).toContain("set_config('app.current_tenant', $1, false)");
    expect(String(sql)).toContain("set_config('app.current_user', $2, false)");
    expect(params).toEqual(['tenant-7', 'user-7']);
    expect(fresh.release).toHaveBeenCalledTimes(1);
  });

  it('withFreshTenantPin falls back to NO_USER_SENTINEL and refuses an empty tenant', async () => {
    const { withFreshTenantPin, NO_USER_SENTINEL } = await import('@/lib/db/rls');

    await withFreshTenantPin('tenant-8', undefined, async () => undefined);
    const params = clients[0]!.query.mock.calls[0][1] as unknown[];
    expect(params).toEqual(['tenant-8', NO_USER_SENTINEL]);

    await expect(withFreshTenantPin('', 'user-1', async () => undefined))
      .rejects.toThrow('empty tenantId');
  });

  it('propagates fn errors and still releases the fresh client', async () => {
    const { withFreshTenantPin } = await import('@/lib/db/rls');

    await expect(
      withFreshTenantPin('tenant-9', 'user-9', async () => { throw new Error('dispatch boom'); }),
    ).rejects.toThrow('dispatch boom');
    expect(clients[0]!.release).toHaveBeenCalledTimes(1);
  });

  it('fireWebhooks and evaluateAutomations route their bodies through the fresh pin', () => {
    const webhooks = readFileSync('lib/webhooks.ts', 'utf8');
    expect(webhooks).toContain('return withFreshTenantPin(tenantId, getTenantCarrier()?.userId');
    expect(webhooks).toContain('fireWebhooksInner(tenantId, event, data)');

    const engine = readFileSync('lib/automation/engine.ts', 'utf8');
    expect(engine).toContain('await withFreshTenantPin(');
    expect(engine).toContain('evaluateAutomationsInner(payload)');
  });
});
