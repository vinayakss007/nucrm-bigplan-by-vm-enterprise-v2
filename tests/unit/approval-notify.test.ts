/**
 * Approval notifications: the approver hears about a staged change, and the
 * requester hears the outcome, including "approved but not applied (stale)".
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  members: [] as Array<{ userId: string }>,
  notify: vi.fn(async (_o: { userId: string; title: string; body?: string; link?: string; type: string }) => true),
  logError: vi.fn(async () => undefined),
}));

vi.mock('@/lib/db/rls', () => ({
  NO_USER_SENTINEL: 'none',
  withTenantContext: async (_t: string, _u: string, fn: (tx: unknown) => unknown) => fn({
    select: () => ({ from: () => ({ where: () => Promise.resolve(h.members) }) }),
  }),
}));
vi.mock('@/lib/notifications', () => ({ createNotification: (o: { userId: string; title: string; type: string }) => h.notify(o) }));
vi.mock('@/lib/errors-server', () => ({ logError: h.logError }));

import { notifyApprovers, notifyRequester } from '@/lib/rbac/approval-notify';

describe('notifyApprovers', () => {
  beforeEach(() => { h.notify.mockClear(); h.logError.mockClear(); });

  it('notifies each approver once with a link to the inbox', async () => {
    h.members = [{ userId: 'a1' }, { userId: 'a2' }, { userId: 'a1' }];
    const n = await notifyApprovers({ tenantId: 't', requestId: 'r', entityType: 'deals', role: 'admin', requestedBy: 'rep' });
    expect(n).toBe(2);
    expect(h.notify.mock.calls.map((c) => c[0].userId)).toEqual(['a1', 'a2']);
    expect(h.notify.mock.calls[0]![0]).toMatchObject({ type: 'info', link: '/tenant/approvals', title: 'Approval needed: deal change' });
  });

  it('never throws when the notification write fails', async () => {
    h.members = [{ userId: 'a1' }];
    h.notify.mockRejectedValueOnce(new Error('db down'));
    await expect(notifyApprovers({ tenantId: 't', requestId: 'r', entityType: 'deals', role: 'admin', requestedBy: null })).resolves.toBe(0);
    expect(h.logError).toHaveBeenCalledTimes(1);
  });
});

describe('notifyRequester', () => {
  beforeEach(() => h.notify.mockClear());

  it('says approved when the change was applied', async () => {
    await notifyRequester({ tenantId: 't', requestId: 'r', entityType: 'deals', requestedBy: 'rep', outcome: 'approved', applied: { applied: true } });
    expect(h.notify.mock.calls[0]![0]).toMatchObject({ userId: 'rep', title: 'Your deal change was approved' });
  });

  it('says approved-but-not-applied when the record changed meanwhile', async () => {
    await notifyRequester({ tenantId: 't', requestId: 'r', entityType: 'deals', requestedBy: 'rep', outcome: 'approved', applied: { applied: false, reason: 'stale' } });
    const o = h.notify.mock.calls[0]![0];
    expect(o.title).toBe('Your deal change was approved but not applied');
    expect(o.body).toMatch(/edited after you requested/);
  });

  it('gives the rejection reason', async () => {
    await notifyRequester({ tenantId: 't', requestId: 'r', entityType: 'contacts', requestedBy: 'rep', outcome: 'rejected', reason: 'Too high' });
    expect(h.notify.mock.calls[0]![0]).toMatchObject({ title: 'Your contact change was rejected', body: 'Reason: Too high' });
  });

  it('does nothing without a requester', async () => {
    expect(await notifyRequester({ tenantId: 't', requestId: 'r', entityType: 'deals', requestedBy: null, outcome: 'approved' })).toBe(false);
    expect(h.notify).not.toHaveBeenCalled();
  });
});
