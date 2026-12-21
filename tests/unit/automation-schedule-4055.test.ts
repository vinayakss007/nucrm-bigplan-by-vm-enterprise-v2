/**
 * Unit tests for scheduleAutomations (#4055, BullMQ dispatch slice).
 *
 * Route handlers used to launch evaluateAutomations() detached in-process.
 * scheduleAutomations enqueues the existing `run-automation` BullMQ job and
 * falls back to the inline off-pin evaluation only when the enqueue itself
 * fails (no Redis in dev) — a trigger must never be dropped for want of a
 * queue. Proven here against the REAL engine with a mocked db/queue:
 *   - enqueue success: addJob('run-automation', {...}) with the full payload
 *     (incl. userId), and the engine does NOT run in-process;
 *   - enqueue failure: the error is logged and evaluation still runs inline;
 *   - all six former detached call sites now schedule, the engine does not
 *     import the scheduler (no cycle), and the worker passes userId through.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';

const mockAddJob = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => undefined));
const mockFindMany = vi.hoisted(() => vi.fn(async () => [] as unknown[]));
const mockLogError = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => undefined));

vi.mock('@/lib/queue', () => ({ addJob: mockAddJob }));
vi.mock('@/lib/errors-server', () => ({ logError: mockLogError }));
vi.mock('@/lib/capture-error', () => ({ captureError: vi.fn() }));
vi.mock('@/lib/email/service', () => ({ sendEmail: vi.fn(async () => ({ success: true })) }));
vi.mock('@/lib/notifications', () => ({ createNotification: vi.fn(async () => undefined) }));
vi.mock('@/lib/security/ssrf', () => ({ safeFetch: vi.fn(async () => ({ ok: true })) }));

// #4055: evaluateAutomations pins a fresh client — mock the pool.
const mockPoolClient = {
  query: vi.fn(async () => ({ rows: [] })),
  release: vi.fn(),
};
vi.mock('@/lib/db/pool', () => ({
  getPool: vi.fn(() => ({ connect: vi.fn(async () => mockPoolClient) })),
}));

const mockSelect = vi.hoisted(() => vi.fn(() => ({
  from: vi.fn(() => ({ where: vi.fn(async () => []) })),
})));

vi.mock('@/drizzle/db', () => ({
  db: {
    query: { automations: { findMany: mockFindMany } },
    select: mockSelect,
    transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb({})),
    insert: vi.fn(() => ({ values: vi.fn(async () => []) })),
  },
}));

// Real id shapes: the dispatcher refuses a tenant id that is not a UUID before
// it pins a tenant context (#4913), and these ids reach uuid columns.
const TENANT = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const CONTACT = '33333333-3333-4333-8333-333333333333';
const DEAL = '44444444-4444-4444-8444-444444444444';
const PAYLOAD = {
  tenantId: TENANT,
  userId: USER,
  event: 'deal.stage_changed' as const,
  data: { id: DEAL, stage_name: 'Won' },
  contactId: CONTACT,
  dealId: DEAL,
};

describe('automation/scheduleAutomations (#4055)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAddJob.mockResolvedValue(undefined);
    mockFindMany.mockResolvedValue([]);
  });

  it('enqueues run-automation with the full payload and does not evaluate inline', async () => {
    const { scheduleAutomations } = await import('@/lib/automation/schedule');

    await scheduleAutomations(PAYLOAD);

    expect(mockAddJob).toHaveBeenCalledTimes(1);
    expect(mockAddJob).toHaveBeenCalledWith('run-automation', {
      tenantId: TENANT,
      userId: USER,
      eventType: 'deal.stage_changed',
      triggerData: { id: DEAL, stage_name: 'Won' },
      contactId: CONTACT,
      dealId: DEAL,
    });
    expect(mockFindMany).not.toHaveBeenCalled();
  });

  it('falls back to inline evaluation (and logs) when the enqueue fails', async () => {
    mockAddJob.mockRejectedValueOnce(new Error('REDIS_URL is not set'));
    const { scheduleAutomations } = await import('@/lib/automation/schedule');

    await expect(scheduleAutomations(PAYLOAD)).resolves.toBeUndefined();

    expect(mockLogError).toHaveBeenCalledWith(
      expect.objectContaining({ context: expect.stringContaining('enqueue failed') }),
    );
    // Inline fallback ran the real evaluator (findMany probe reached).
    expect(mockFindMany).toHaveBeenCalledTimes(1);
    // …and the event-workflow probe too: the fallback is the full
    // processTriggerEvent dispatch, not rules-only (workflows were silently
    // dropped on enqueue failure before this).
    expect(mockSelect).toHaveBeenCalled();
  });

  it('all six detached route sites schedule instead of evaluating inline', () => {
    const sites = [
      'app/api/tenant/contacts/route.ts',
      'app/api/tenant/deals/route.ts',
      'app/api/tenant/deals/[id]/route.ts',
      'app/api/tenant/tickets/route.ts',
      'app/api/webhooks/stripe/route.ts',
    ];
    for (const f of sites) {
      const src = readFileSync(f, 'utf8');
      expect(src, f).toContain("await import('@/lib/automation/schedule')");
      expect(src, f).toContain('scheduleAutomations({');
      expect(src, f).not.toContain("await import('@/lib/automation/engine')");
    }
    // No import cycle: the engine must not import its own scheduler.
    const engine = readFileSync('lib/automation/engine.ts', 'utf8');
    expect(engine).not.toContain("from './schedule'");
    // Worker passes the triggering actor through (was dropped).
    const worker = readFileSync('worker.ts', 'utf8');
    expect(worker).toContain('userId: userId || undefined');
  });
});
