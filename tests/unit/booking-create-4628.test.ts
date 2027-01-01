/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4628 — booking creation: happy path, collision, unique-violation race,
 * invalid slot, and that the tenant always comes from the resolved link.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const H = vi.hoisted(() => {
  const state: {
    link: unknown;
    tenantCtxArgs: unknown[] | null;
    selectRows: Record<string, unknown[]>;
    insertRows: Record<string, unknown[]>;
    inserted: { table: string; vals: Record<string, unknown> }[];
    updated: { table: string; vals: Record<string, unknown> }[];
    throwOnInsert: string | null;
    tx: unknown;
  } = {
    link: null,
    tenantCtxArgs: null,
    selectRows: {},
    insertRows: {},
    inserted: [],
    updated: [],
    throwOnInsert: null,
    tx: null,
  };

  state.tx = {
    // lockTenantRow (tenant row FOR UPDATE before any write; lib/db/tenant-lock.ts)
    execute: async () => ({ rows: [] }),
    select: () => ({
      from: (t: { __table: string }) => ({
        where: () => ({
          limit: async () => state.selectRows[t.__table] ?? [],
        }),
        // finder4 #6: the contact-limit read joins tenants to plans.
        innerJoin: () => ({
          where: () => ({
            limit: async () => state.selectRows['tenantPlan'] ?? [],
          }),
        }),
      }),
    }),
    insert: (t: { __table: string }) => ({
      values: (vals: Record<string, unknown>) => {
        state.inserted.push({ table: t.__table, vals });
        if (state.throwOnInsert === t.__table) {
          return {
            returning: async () => {
              throw Object.assign(new Error('duplicate key value violates unique constraint'), { code: '23505' });
            },
          };
        }
        const rows = state.insertRows[t.__table] ?? [{}];
        const p = Promise.resolve(rows);
        return {
          returning: async () => rows,
          then: p.then.bind(p),
          catch: p.catch.bind(p),
        };
      },
    }),
    update: (t: { __table: string }) => ({
      set: (vals: Record<string, unknown>) => ({
        where: async () => {
          state.updated.push({ table: t.__table, vals });
          return [];
        },
      }),
    }),
  };
  return state;
});

vi.mock('@/lib/booking/service', () => ({
  findBookingLinkBySlug: async () => H.link,
}));

vi.mock('@/lib/db/rls', () => ({
  NO_USER_SENTINEL: '00000000-0000-0000-0000-000000000000',
  withTenantContext: async (tenantId: string, userId: string, fn: (tx: unknown) => Promise<unknown>) => {
    H.tenantCtxArgs = [tenantId, userId];
    return fn(H.tx);
  },
}));

vi.mock('@/lib/calendar-sync/service', () => ({ syncMeetingToCalendar: vi.fn(async () => true) }));
vi.mock('@/lib/email/service', () => ({ sendEmail: vi.fn(async () => ({ success: true })) }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined) }));
vi.mock('@/lib/sanitize', () => ({ sanitizeHTMLServer: (s: string) => s }));

vi.mock('@/drizzle/schema', () => ({
  bookingLinks: { __table: 'bookingLinks' },
  bookings: { __table: 'bookings' },
  meetings: { __table: 'meetings' },
  contacts: { __table: 'contacts' },
  activities: { __table: 'activities' },
  tasks: { __table: 'tasks' },
  tenants: { __table: 'tenants' },
  plans: { __table: 'plans' },
}));

vi.mock('drizzle-orm', () => ({
  and: (...args: unknown[]) => ({ op: 'and', args }),
  eq: (a: unknown, b: unknown) => ({ op: 'eq', a, b }),
  isNull: (a: unknown) => ({ op: 'isNull', a }),
  lt: (a: unknown, b: unknown) => ({ op: 'lt', a, b }),
  gt: (a: unknown, b: unknown) => ({ op: 'gt', a, b }),
  sql: (strings: TemplateStringsArray, ...values: unknown[]) => ({ op: 'sql', strings: [...strings], values }),
}));

import { createBooking, isSlotWithinAvailability } from '@/lib/booking/create';
import { syncMeetingToCalendar } from '@/lib/calendar-sync/service';
import { sendEmail } from '@/lib/email/service';

const LINK = {
  id: 'link-1',
  tenantId: 'tenant-A',
  hostUserId: 'host-1',
  hostName: 'Ada',
  slug: 'intro-call',
  title: 'Intro call',
  description: null,
  durationMinutes: 30,
  bufferMinutes: 0,
  timezone: 'UTC',
  availability: { timezone: 'UTC', days: { mon: [{ start: '09:00', end: '17:00' }] } },
  isActive: true,
};

const START = new Date('2026-01-05T10:00:00Z'); // Monday 10:00 UTC
const NOW = new Date('2026-01-01T00:00:00Z');

const INPUT = {
  guestName: 'Grace Hopper',
  guestEmail: 'Grace@Example.com',
  guestTimezone: 'America/New_York',
  startTime: START,
};

beforeEach(() => {
  H.link = LINK;
  H.tenantCtxArgs = null;
  H.inserted = [];
  H.updated = [];
  H.throwOnInsert = null;
  H.selectRows = {
    bookingLinks: [
      { id: 'link-1', title: 'Intro call', durationMinutes: 30, bufferMinutes: 0, hostUserId: 'host-1', hostName: 'Ada', isActive: true },
    ],
    tenants: [{ name: 'Acme' }],
  };
  H.insertRows = {
    contacts: [{ id: 'contact-1' }],
    meetings: [{ id: 'meeting-1' }],
    bookings: [{ id: 'booking-1' }],
  };
  vi.clearAllMocks();
});

describe('isSlotWithinAvailability', () => {
  it('accepts an aligned slot inside the window', () => {
    expect(isSlotWithinAvailability(LINK, START, NOW)).toBe(true);
  });

  it('rejects misaligned, past and out-of-window starts', () => {
    expect(isSlotWithinAvailability(LINK, new Date('2026-01-05T10:10:00Z'), NOW)).toBe(false);
    expect(isSlotWithinAvailability(LINK, new Date('2025-12-01T10:00:00Z'), NOW)).toBe(false);
    expect(isSlotWithinAvailability(LINK, new Date('2026-01-05T16:50:00Z'), NOW)).toBe(false);
    expect(isSlotWithinAvailability(LINK, new Date('2026-01-06T10:00:00Z'), NOW)).toBe(false); // Tuesday
  });
});

describe('createBooking', () => {
  it('books a free slot, matching the contact and creating the meeting', async () => {
    const result = await createBooking('intro-call', INPUT, NOW);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.bookingId).toBe('booking-1');
    expect(result.meetingId).toBe('meeting-1');
    expect(H.tenantCtxArgs).toEqual(['tenant-A', '00000000-0000-0000-0000-000000000000']);

    const contactInsert = H.inserted.find((i) => i.table === 'contacts');
    expect(contactInsert?.vals).toMatchObject({ tenantId: 'tenant-A', email: 'grace@example.com', leadSource: 'booking' });
    // #3409: the counter is bumped in the same transaction as the insert.
    expect(H.updated.find((u) => u.table === 'tenants')?.vals.currentContacts).toBeDefined();
    const meetingInsert = H.inserted.find((i) => i.table === 'meetings');
    expect(meetingInsert?.vals).toMatchObject({ tenantId: 'tenant-A', contactId: 'contact-1', userId: 'host-1' });
    const bookingInsert = H.inserted.find((i) => i.table === 'bookings');
    expect(bookingInsert?.vals).toMatchObject({ tenantId: 'tenant-A', status: 'confirmed', guestEmail: 'grace@example.com' });
    expect(H.inserted.some((i) => i.table === 'activities')).toBe(true);
    expect(H.inserted.some((i) => i.table === 'tasks')).toBe(true);

    expect(syncMeetingToCalendar).toHaveBeenCalledWith('tenant-A', 'meeting-1');
    expect(sendEmail).toHaveBeenCalledWith(expect.objectContaining({ to: 'grace@example.com' }));
  });

  it('reuses an existing contact instead of creating a second one', async () => {
    H.selectRows.contacts = [{ id: 'existing-contact' }];
    const result = await createBooking('intro-call', INPUT, NOW);
    expect(result.ok).toBe(true);
    expect(H.inserted.some((i) => i.table === 'contacts')).toBe(false);
    expect(H.updated.some((u) => u.table === 'tenants')).toBe(false);
    expect(H.inserted.find((i) => i.table === 'bookings')?.vals.contactId).toBe('existing-contact');
  });

  it('refuses a slot already occupied by a confirmed booking', async () => {
    H.selectRows.bookings = [{ id: 'other-booking' }];
    const result = await createBooking('intro-call', INPUT, NOW);
    expect(result).toEqual({ ok: false, reason: 'slot_taken' });
  });

  it('refuses a slot already occupied by a meeting', async () => {
    H.selectRows.meetings = [{ id: 'other-meeting' }];
    const result = await createBooking('intro-call', INPUT, NOW);
    expect(result).toEqual({ ok: false, reason: 'slot_taken' });
  });

  it('turns the unique-index race into a clean slot_taken', async () => {
    H.throwOnInsert = 'bookings';
    const result = await createBooking('intro-call', INPUT, NOW);
    expect(result).toEqual({ ok: false, reason: 'slot_taken' });
  });

  it('never books a slot outside the link window', async () => {
    const result = await createBooking('intro-call', { ...INPUT, startTime: new Date('2026-01-05T03:00:00Z') }, NOW);
    expect(result).toEqual({ ok: false, reason: 'invalid_slot' });
    expect(H.tenantCtxArgs).toBeNull();
  });

  it('answers not_found for an unknown slug', async () => {
    H.link = null;
    expect(await createBooking('nope', INPUT, NOW)).toEqual({ ok: false, reason: 'not_found' });
  });

  it('takes the tenant from the resolved link, never from the caller', async () => {
    const smuggled = { ...INPUT, tenantId: 'tenant-B', hostUserId: 'host-B' } as typeof INPUT;
    await createBooking('intro-call', smuggled, NOW);
    expect(H.tenantCtxArgs?.[0]).toBe('tenant-A');
    for (const insert of H.inserted) {
      expect(insert.vals.tenantId).not.toBe('tenant-B');
    }
  });
});

describe('the plan contact limit applies to a new guest (finder4 #6)', () => {
  const prev = process.env['USAGE_LIMITS'];
  beforeEach(() => { process.env['USAGE_LIMITS'] = 'on'; });
  afterEach(() => { if (prev === undefined) delete process.env['USAGE_LIMITS']; else process.env['USAGE_LIMITS'] = prev; });

  it('refuses a new guest when the workspace is at its contact limit, and writes nothing', async () => {
    H.selectRows['tenantPlan'] = [{ current: 100, max: 100 }];
    const result = await createBooking('intro-call', INPUT, NOW);
    expect(result).toEqual({ ok: false, reason: 'contact_limit' });
    expect(H.inserted).toEqual([]);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('books when there is room', async () => {
    H.selectRows['tenantPlan'] = [{ current: 99, max: 100 }];
    expect((await createBooking('intro-call', INPUT, NOW)).ok).toBe(true);
  });

  it('an unlimited plan (null max) books', async () => {
    H.selectRows['tenantPlan'] = [{ current: 5000, max: null }];
    expect((await createBooking('intro-call', INPUT, NOW)).ok).toBe(true);
  });

  it('an existing contact needs no new seat in the limit', async () => {
    H.selectRows.contacts = [{ id: 'existing-contact' }];
    H.selectRows['tenantPlan'] = [{ current: 100, max: 100 }];
    expect((await createBooking('intro-call', INPUT, NOW)).ok).toBe(true);
  });
});
