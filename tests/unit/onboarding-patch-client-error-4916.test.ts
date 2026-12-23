/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #4916 — a mapped client error on onboarding PATCH is not a platform error.
 *
 * The route logged every catch into `error_logs` before `apiError()` had the
 * chance to classify it. A stale tenant id made the insert fail with 23503
 * (FK to tenants), which `apiError` answers as 400 "Invalid reference" — yet
 * the panel got an ERROR row and an auto-filed GitHub issue. The log now
 * happens only when the classifier does not own the error; a real 500 still
 * lands in `error_logs`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const TENANT = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';

const state = vi.hoisted(() => ({
  insertError: null as unknown,
  logError: vi.fn(async () => undefined),
}));

vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: vi.fn(async () => null) }));
vi.mock('@/lib/auth/middleware', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth/middleware')>('@/lib/auth/middleware');
  return { ...actual, requireAuth: vi.fn() };
});
vi.mock('@/lib/api/concurrency', () => ({ concurrencyGuard: vi.fn(async () => null) }));
vi.mock('@/lib/errors-server', () => ({ logError: state.logError }));
vi.mock('@sentry/nextjs', () => ({ captureException: vi.fn() }));
vi.mock('@/lib/critical-error-alert', () => ({ sendCriticalErrorAlert: vi.fn(async () => undefined) }));
vi.mock('@/drizzle/db', () => ({
  db: {
    insert: () => ({
      values: () => ({
        onConflictDoUpdate: async () => {
          if (state.insertError) throw state.insertError;
        },
      }),
    }),
  },
}));

const { requireAuth } = await import('@/lib/auth/middleware');
const { PATCH } = await import('@/app/api/tenant/onboarding/route');

function request() {
  (requireAuth as ReturnType<typeof vi.fn>).mockResolvedValue({
    tenantId: TENANT, userId: USER, isSuperAdmin: false, isAdmin: true,
    roleSlug: 'admin', permissions: {},
  });
  return new NextRequest('http://localhost/api/tenant/onboarding', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ step: 'profile' }),
  });
}

/** drizzle wraps the pg error: SQL text on top, SQLSTATE on the cause. */
function fkError() {
  return Object.assign(new Error('Failed query: insert into "onboarding_progress" …'), {
    cause: Object.assign(
      new Error('insert or update on table "onboarding_progress" violates foreign key constraint'),
      { code: '23503', constraint: 'onboarding_progress_tenant_id_tenants_id_fk' },
    ),
  });
}

beforeEach(() => {
  state.insertError = null;
  vi.clearAllMocks();
});

describe('PATCH /api/tenant/onboarding', () => {
  it('answers a foreign-key refusal as 400 without filing it in error_logs', async () => {
    state.insertError = fkError();

    const res = await (PATCH as (r: NextRequest) => Promise<Response>)(request());

    expect(res.status).toBe(400);
    expect(state.logError).not.toHaveBeenCalled();
  });

  it('still files a genuine server error', async () => {
    state.insertError = new Error('connection terminated');

    const res = await (PATCH as (r: NextRequest) => Promise<Response>)(request());

    expect(res.status).toBe(500);
    expect(state.logError).toHaveBeenCalledWith(expect.objectContaining({
      context: 'onboarding PATCH',
      requestMethod: 'PATCH',
    }));
  });
});
