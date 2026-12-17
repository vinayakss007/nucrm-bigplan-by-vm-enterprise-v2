import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * #4663: one tenant's scoring batch must be bounded. A failing provider chain
 * used to cost one full gateway timeout per lead (30s x up to 20 leads) while
 * the cron sweep held a pinned DB connection.
 */

const chatMock = vi.hoisted(() => vi.fn());
const logErrorMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));

vi.mock('@/drizzle/db', () => ({
  db: {
    select: () => ({
      from: () => ({
        leftJoin: () => ({
          where: () => ({
            limit: async () => [{ id: 'lead-1' }, { id: 'lead-2' }, { id: 'lead-3' }],
          }),
        }),
        // #4738: the AI action policy read (tenants.settings) and the pending
        // proposal dedupe share db.select(); a row carrying both `settings`
        // (default policy) and `id` (an approval already waiting) keeps this
        // batch test on its own subject instead of filing approvals.
        where: () => ({ limit: async () => [{ settings: {}, id: 'pending-approval' }] }),
      }),
    }),
    query: {
      leadScoringRules: { findMany: async () => [] },
      contacts: { findFirst: async () => ({ id: 'lead-1', firstName: 'Ada', lastName: 'L' }) },
    },
    // #4787: a provider failure now persists the deterministic score, so the
    // batch test needs the persistence transaction to resolve.
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({
      execute: async () => { throw new Error('row does not exist'); },
      insert: () => ({ values: () => ({ onConflictDoUpdate: async () => undefined }) }),
      update: () => ({ set: () => ({ where: async () => undefined }) }),
    }),
  },
}));
vi.mock('@/drizzle/schema/ai', () => ({ leadScoringRules: {} }));
vi.mock('@/drizzle/schema/crm', () => ({ contacts: {}, contactScores: {} }));
vi.mock('@/drizzle/schema/activity', () => ({ activities: {} }));
vi.mock('drizzle-orm', () => ({
  eq: () => ({}),
  and: () => ({}),
  isNull: () => ({}),
  sql: Object.assign(() => ({}), { raw: () => ({}) }),
}));
vi.mock('@/lib/errors-server', () => ({ logError: logErrorMock }));
vi.mock('@/lib/ai/gateway', () => {
  class GatewayError extends Error {
    code: string;
    constructor(code: string, message: string) {
      super(message);
      this.code = code;
    }
  }
  return { chat: chatMock, GatewayError };
});

import { bulkScoreLeads } from '@/lib/ai/scoring';
import { GatewayError } from '@/lib/ai/gateway';

beforeEach(() => {
  chatMock.mockReset();
  logErrorMock.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('#4663 bounded lead-scoring batch', () => {
  it('stops after a provider configuration failure instead of retrying every lead', async () => {
    chatMock.mockRejectedValue(new GatewayError('no_key_for_provider', 'no API key stored'));

    await expect(bulkScoreLeads('tenant-1', 'user-1', 20)).rejects.toThrow(/lead scoring failed for all 3 leads/);

    expect(chatMock).toHaveBeenCalledTimes(1);
    // Config-state refusals are not logged per lead (the aggregate error carries it).
    expect(logErrorMock).not.toHaveBeenCalled();
  });

  it('stops when the batch time budget is spent, even for other failures', async () => {
    chatMock.mockRejectedValue(new Error('provider timed out'));
    // startedAt, first budget check, second budget check
    vi.spyOn(Date, 'now').mockReturnValueOnce(0).mockReturnValueOnce(0).mockReturnValueOnce(31_000).mockReturnValue(31_000);

    // #4787: a provider timeout is no longer fatal for the lead — it is scored
    // deterministically — but the #4663 budget still bounds the batch.
    const results = await bulkScoreLeads('tenant-1', 'user-1', 20);

    expect(results).toHaveLength(1);
    expect(chatMock).toHaveBeenCalledTimes(1);
    expect(logErrorMock).toHaveBeenCalledTimes(1);
  });

  it('still tries every lead when the batch is healthy and fast', async () => {
    chatMock.mockRejectedValue(new Error('lead-specific failure'));

    // #4787: every lead falls back to its deterministic score instead of
    // failing the batch.
    const results = await bulkScoreLeads('tenant-1', 'user-1', 20);

    expect(results).toHaveLength(3);
    expect(chatMock).toHaveBeenCalledTimes(3);
    expect(logErrorMock).toHaveBeenCalledTimes(3);
  });
});
