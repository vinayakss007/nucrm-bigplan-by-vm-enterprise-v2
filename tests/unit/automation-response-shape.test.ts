/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { describe, expect, it, vi } from 'vitest';
import type { NextRequest } from 'next/server';

const h = vi.hoisted(() => ({ selectCalls: 0 }));

vi.mock('@/drizzle/db', () => ({
  db: {
    select: () => {
      h.selectCalls += 1;
      if (h.selectCalls === 1) {
        return { from: () => ({ groupBy: () => ({ as: () => ({}) }) }) };
      }
      const query = {
        from: () => query,
        leftJoin: () => query,
        where: () => query,
        orderBy: () => query,
        limit: () => query,
        offset: async () => [{
          id: 'a1',
          name: 'Lead follow-up',
          description: null,
          isActive: true,
          triggerType: 'lead.created',
          actions: [],
          lastRunAt: new Date('2026-01-01T00:00:00Z'),
          lastError: 'provider rejected',
          successCount: 2,
          failCount: 1,
          totalCount: 1,
        }],
      };
      return query;
    },
  },
}));
vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: vi.fn(async () => ({ tenantId: 't1', userId: 'u1' })),
  requireModule: vi.fn(async () => null),
  // The list route now enforces automations.view. Synchronous, like the real one.
  requirePerm: vi.fn(() => null),
}));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: <H>(handler: H): H => handler }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined) }));

import { GET } from '@/app/api/tenant/automations/route';

describe('automation list response shape', () => {
  it('returns both camelCase data and legacy snake_case aliases', async () => {
    h.selectCalls = 0;
    const response = await GET({
      nextUrl: { searchParams: new URLSearchParams() },
    } as NextRequest);
    const body = await response.json() as { data: Record<string, unknown>[] };

    expect(body.data[0]).toMatchObject({
      triggerType: 'lead.created',
      trigger_type: 'lead.created',
      isActive: true,
      is_active: true,
      successCount: 2,
      success_count: 2,
      failCount: 1,
      fail_count: 1,
      lastError: 'provider rejected',
      last_error: 'provider rejected',
    });
    expect(body.data[0]!.last_run_at).toBe(body.data[0]!.lastRunAt);
  });
});
