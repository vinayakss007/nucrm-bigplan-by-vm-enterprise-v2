/**
 * Flow review: an unlinked ticket (public form, unknown sender) could never be
 * linked to its customer. updateTicketSchema always accepted contact_id but the
 * PATCH dropped it, so a body with only contact_id got 400 "No valid fields".
 * PATCH now links a live contact of the same workspace and refuses any other id.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

const TICKET = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const CONTACT = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

const h = vi.hoisted(() => ({
  contactRows: [] as unknown[],
  setCalls: [] as Record<string, unknown>[],
}));

vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: vi.fn(async () => ({ userId: 'u1', tenantId: 't1', isAdmin: false, permissions: { 'tickets.edit': true } })),
  requirePerm: vi.fn(() => null),
}));
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: vi.fn(async () => null) }));
vi.mock('@/lib/api/concurrency', () => ({ concurrencyGuard: vi.fn(async () => null) }));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: (fn: unknown) => fn }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined) }));
vi.mock('@/lib/email/service', () => ({ sendEmail: vi.fn(async () => ({ success: true })) }));
vi.mock('@/lib/db/rls', () => ({ setIncludeDeleted: vi.fn() }));

vi.mock('@/drizzle/db', async () => {
  const { contacts } = await import('@/drizzle/schema');
  const sel = (t: unknown) => {
    const chain: Record<string, unknown> = {};
    for (const m of ['where', 'leftJoin', 'innerJoin', 'orderBy']) chain[m] = () => chain;
    chain['limit'] = async () => (t === contacts ? h.contactRows : [{ id: TICKET, status: 'open' }]);
    return chain;
  };
  const update = () => ({
    set: (v: Record<string, unknown>) => {
      h.setCalls.push(v);
      const r = { where: () => ({ returning: async () => [{ id: TICKET }] }) };
      return r;
    },
  });
  const tx = { select: () => ({ from: sel }), update, execute: async () => ({ rows: [] }) };
  return { db: { select: () => ({ from: sel }), update, transaction: async (cb: (t: unknown) => unknown) => cb(tx) } };
});

import { PATCH } from '@/app/api/tenant/tickets/[id]/route';

const patch = (body: unknown) => (PATCH as unknown as (r: NextRequest, c: unknown) => Promise<Response>)(
  new Request(`http://localhost/api/tenant/tickets/${TICKET}`, {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }) as unknown as NextRequest,
  { params: Promise.resolve({ id: TICKET }) },
);

beforeEach(() => { h.contactRows = []; h.setCalls = []; });

describe('PATCH /api/tenant/tickets/[id] links a contact', () => {
  it('a contact of this workspace is linked, with no other field needed', async () => {
    h.contactRows = [{ id: CONTACT }];
    const res = await patch({ contact_id: CONTACT });
    expect(res.status).toBe(200);
    expect(h.setCalls.some((v) => v['contactId'] === CONTACT)).toBe(true);
  });

  it('an id that is not a live contact of this workspace is refused and nothing is written', async () => {
    const res = await patch({ contact_id: CONTACT });
    expect(res.status).toBe(400);
    expect(h.setCalls).toEqual([]);
  });
});
