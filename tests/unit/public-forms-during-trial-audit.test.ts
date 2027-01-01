/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * Finder report finding 8: the public form GET answered 403 TENANT_NOT_ACTIVE
 * for every `trialing` workspace, and every new workspace is trialing, so
 * hosted and embedded web-to-lead forms were broken for the whole trial. The
 * rule now matches the page lock (lib/tenant/context.ts): a live trial is
 * served; suspended, cancelled, deleted and expired-trial workspaces are not.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { isTenantServingPublicForms } from '@/lib/forms/public-tenant-status';

const NOW = Date.parse('2026-12-30T12:00:00Z');
const FUTURE = new Date(NOW + 86_400_000);
const PAST = new Date(NOW - 86_400_000);

describe('isTenantServingPublicForms', () => {
  const ok = (status: string | null, trialEndsAt: Date | null = null, deletedAt: Date | null = null) =>
    isTenantServingPublicForms({ status, trialEndsAt, deletedAt }, NOW);

  it('serves active, past_due and live trials', () => {
    expect(ok('active')).toBe(true);
    expect(ok('past_due')).toBe(true);
    expect(ok('trialing', FUTURE)).toBe(true);
    expect(ok('trialing', null)).toBe(true);
  });

  it('refuses lapsed trials, trial_expired, suspended, cancelled, deleted and unknown states', () => {
    expect(ok('trialing', PAST)).toBe(false);
    expect(ok('trial_expired')).toBe(false);
    expect(ok('suspended')).toBe(false);
    expect(ok('cancelled')).toBe(false);
    expect(ok('active', null, PAST)).toBe(false);
    expect(ok('trialing', FUTURE, PAST)).toBe(false);
    expect(ok('something_new')).toBe(false);
    expect(ok(null)).toBe(false);
  });
});

const row: Record<string, unknown> = {};

vi.mock('@/drizzle/db', () => ({
  db: {
    select: () => {
      const b: Record<string, unknown> = {};
      for (const m of ['from', 'innerJoin', 'where']) b[m] = () => b;
      b['limit'] = () => Promise.resolve([{ ...row }]);
      return b;
    },
  },
}));

const { GET } = await import('@/app/api/tenant/forms/public/[id]/route');
const ID = '0f9d0000-0000-4000-8000-000000000001';
const call = () =>
  GET(new NextRequest(`http://localhost/api/tenant/forms/public/${ID}`), { params: Promise.resolve({ id: ID }) });

describe('GET /api/tenant/forms/public/[id] during a trial (finding 8)', () => {
  beforeEach(() => {
    Object.assign(row, {
      id: ID, name: 'F', fields: [], description: null, settings: {}, isActive: true,
      tenantStatus: 'trialing', trialEndsAt: new Date(Date.now() + 86_400_000), tenantDeletedAt: null,
    });
  });

  it('serves the form of a workspace that is still in its trial', async () => {
    expect((await call()).status).toBe(200);
  });

  it('refuses an expired trial with TENANT_NOT_ACTIVE', async () => {
    row['trialEndsAt'] = new Date(Date.now() - 1000);
    const res = await call();
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: 'TENANT_NOT_ACTIVE' });
  });

  it('refuses a soft-deleted workspace even if its status still reads active', async () => {
    row['tenantStatus'] = 'active';
    row['tenantDeletedAt'] = new Date();
    expect((await call()).status).toBe(403);
  });
});
