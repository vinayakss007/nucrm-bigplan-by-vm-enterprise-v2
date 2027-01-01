/**
 * finder4 #6: public booking links kept working for suspended, cancelled,
 * soft-deleted and trial-expired workspaces (public forms were fixed in #5357 and
 * #5374). findBookingLinkBySlug now applies the same rule, so the page, the slots
 * read and createBooking all answer "not found" for such a workspace.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const H = vi.hoisted(() => ({
  link: [] as unknown[],
  tenant: [] as unknown[],
}));

const chain = (rows: () => unknown[]) => {
  const c: Record<string, unknown> = {};
  for (const m of ['select', 'from', 'where']) c[m] = () => c;
  c['limit'] = async () => rows();
  return c;
};

vi.mock('@/lib/db/booking-lookup-context', () => ({
  withBookingLookupContext: async (_slug: string, fn: (tx: unknown) => Promise<unknown>) => fn(chain(() => H.link)),
}));
vi.mock('@/lib/db/rls', () => ({
  NO_USER_SENTINEL: '00000000-0000-0000-0000-000000000000',
  withTenantContext: async (_t: string, _u: string, fn: (tx: unknown) => Promise<unknown>) => fn(chain(() => H.tenant)),
}));
vi.mock('@/lib/calendar-sync/service', () => ({ getProvider: vi.fn(), saveIntegrationConfig: vi.fn() }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined) }));

import { findBookingLinkBySlug } from '@/lib/booking/service';

const LINK = { id: 'link-1', tenantId: 'tenant-A', slug: 'intro-call', isActive: true };
const DAY = 24 * 60 * 60 * 1000;

beforeEach(() => {
  H.link = [LINK];
  H.tenant = [{ status: 'active', trialEndsAt: null, deletedAt: null }];
});

describe('a booking link answers only for a workspace that may serve public pages', () => {
  it('an active workspace resolves the link', async () => {
    expect(await findBookingLinkBySlug('intro-call')).toEqual(LINK);
  });

  it('a trial that has not ended resolves, and past_due keeps working', async () => {
    H.tenant = [{ status: 'trialing', trialEndsAt: new Date(Date.now() + DAY), deletedAt: null }];
    expect(await findBookingLinkBySlug('intro-call')).toEqual(LINK);
    H.tenant = [{ status: 'past_due', trialEndsAt: null, deletedAt: null }];
    expect(await findBookingLinkBySlug('intro-call')).toEqual(LINK);
  });

  it.each([
    ['suspended', { status: 'suspended', trialEndsAt: null, deletedAt: null }],
    ['cancelled', { status: 'cancelled', trialEndsAt: null, deletedAt: null }],
    ['trial expired by date', { status: 'trialing', trialEndsAt: new Date(Date.now() - DAY), deletedAt: null }],
    ['trial_expired status', { status: 'trial_expired', trialEndsAt: null, deletedAt: null }],
    ['soft-deleted', { status: 'active', trialEndsAt: null, deletedAt: new Date() }],
  ])('a %s workspace gets null', async (_name, tenant) => {
    H.tenant = [tenant];
    expect(await findBookingLinkBySlug('intro-call')).toBeNull();
  });

  it('a missing workspace row gets null', async () => {
    H.tenant = [];
    expect(await findBookingLinkBySlug('intro-call')).toBeNull();
  });
});
