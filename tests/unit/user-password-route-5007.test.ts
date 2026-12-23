/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
/**
 * #5007 — PATCH /api/user/password is the Profile → Change Password route.
 * It re-validates the body, verifies the current password, rehashes, then
 * deletes EVERY session and inserts one fresh one so the caller stays signed
 * in. A regression in either the current-password check or session
 * invalidation would otherwise ship silently: only the schema and the page's
 * error states were tested.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextRequest } from 'next/server';

const USER_ID = '20000000-0000-4000-8000-000000000001';
const TENANT_ID = '10000000-0000-4000-8000-000000000001';
const STRONG = 'ValidPass123!';

const { harness } = vi.hoisted(() => ({
  harness: {
    userRow: { passwordHash: 'stored-hash' } as { passwordHash: string | null } | undefined,
    updated: undefined as Record<string, unknown> | undefined,
    inserted: undefined as Record<string, unknown> | undefined,
    deleted: 0,
  },
}));

vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: <T,>(handler: T) => handler }));

vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: vi.fn(async () => ({
    tenantId: TENANT_ID,
    userId: USER_ID,
    isAdmin: true,
    isSuperAdmin: false,
  })),
}));

vi.mock('@/drizzle/db', () => ({
  db: {
    query: { users: { findFirst: async () => harness.userRow } },
  },
}));

vi.mock('@/lib/db/rls', () => ({
  withUserContext: async (_userId: string, fn: (tx: unknown) => Promise<unknown>) =>
    fn({
      update: () => ({
        set: (values: Record<string, unknown>) => {
          harness.updated = values;
          return { where: async () => undefined };
        },
      }),
      delete: () => ({ where: async () => { harness.deleted += 1; } }),
      insert: () => ({
        values: async (values: Record<string, unknown>) => { harness.inserted = values; },
      }),
    }),
}));

vi.mock('@/lib/api/concurrency', () => ({ concurrencyGuardById: vi.fn(async () => null) }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined) }));

vi.mock('@/lib/auth/session', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/auth/session')>();
  return {
    ...actual,
    verifyPassword: vi.fn(),
    hashPassword: vi.fn(async () => 'new-hash'),
    createToken: vi.fn(async () => 'new-token'),
    hashToken: vi.fn(async () => 'new-token-hash'),
    setSessionCookie: vi.fn(async () => undefined),
  };
});

import { PATCH } from '@/app/api/user/password/route';
import { setSessionCookie, verifyPassword } from '@/lib/auth/session';

function patch(body: unknown): NextRequest {
  return new Request('http://localhost/api/user/password', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }) as unknown as NextRequest;
}

beforeEach(() => {
  harness.userRow = { passwordHash: 'stored-hash' };
  harness.updated = undefined;
  harness.inserted = undefined;
  harness.deleted = 0;
  vi.clearAllMocks();
});

describe('PATCH /api/user/password (#5007)', () => {
  it('a wrong current password is 401 WRONG_PASSWORD and writes nothing', async () => {
    vi.mocked(verifyPassword).mockResolvedValueOnce(false);

    const res = await PATCH(patch({ current_password: 'wrong', new_password: STRONG }));

    expect(res.status).toBe(401);
    expect((await res.json()).error.code).toBe('WRONG_PASSWORD');
    expect(harness.updated).toBeUndefined();
    expect(harness.inserted).toBeUndefined();
    expect(harness.deleted).toBe(0);
    expect(setSessionCookie).not.toHaveBeenCalled();
  });

  it('a weak new password is refused before any session work', async () => {
    const res = await PATCH(patch({ current_password: 'right', new_password: 'short' }));

    expect(res.status).toBe(400);
    expect(harness.updated).toBeUndefined();
    expect(harness.deleted).toBe(0);
  });

  it('success rehashes, kills every session, issues one fresh session and sets its cookie', async () => {
    vi.mocked(verifyPassword).mockResolvedValueOnce(true);

    const res = await PATCH(patch({ current_password: 'right', new_password: STRONG }));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(harness.updated).toMatchObject({ passwordHash: 'new-hash' });
    expect(harness.deleted).toBe(1);
    expect(harness.inserted).toMatchObject({ userId: USER_ID, tokenHash: 'new-token-hash' });
    expect(setSessionCookie).toHaveBeenCalledWith('new-token');
  });
});
