/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #5007 — the route behind Profile → Change Password.
 *
 * Only the schema and the page's error states were tested. This pins the three
 * outcomes the route owns: a wrong current password writes nothing, a weak new
 * password is refused before any session work, and success rotates the hash,
 * kills every session, creates exactly one new one and sets its cookie.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const USER = '22222222-2222-4222-8222-222222222222';
const TENANT = '11111111-1111-4111-8111-111111111111';

const H = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  findFirst: vi.fn(),
  concurrency: vi.fn(),
  validatePassword: vi.fn(),
  verifyPassword: vi.fn(),
  hashPassword: vi.fn(),
  createToken: vi.fn(),
  hashToken: vi.fn(),
  setSessionCookie: vi.fn(),
  txUpdate: vi.fn(),
  txDelete: vi.fn(),
  txInsert: vi.fn(),
  txUpdateSet: vi.fn(),
  txDeleteWhere: vi.fn(),
  txInsertValues: vi.fn(),
}));

vi.mock('@/lib/api/with-api-route', () => ({
  withApiRoute: <T>(handler: T): T => handler,
}));
vi.mock('@/lib/auth/middleware', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth/middleware')>('@/lib/auth/middleware');
  return { ...actual, requireAuth: H.requireAuth };
});
vi.mock('@/lib/api/concurrency', () => ({ concurrencyGuardById: H.concurrency }));
vi.mock('@/lib/auth/session', () => ({
  validatePassword: H.validatePassword,
  verifyPassword: H.verifyPassword,
  hashPassword: H.hashPassword,
  createToken: H.createToken,
  hashToken: H.hashToken,
  setSessionCookie: H.setSessionCookie,
}));
vi.mock('@/lib/db/rls', () => ({
  withUserContext: async (_userId: string, fn: (tx: unknown) => unknown) =>
    fn({ update: H.txUpdate, delete: H.txDelete, insert: H.txInsert }),
}));
vi.mock('@/drizzle/db', () => ({
  db: { query: { users: { findFirst: H.findFirst } } },
}));

const { PATCH } = await import('@/app/api/user/password/route');

const request = (body: unknown) => new NextRequest('http://localhost/api/user/password', {
  method: 'PATCH',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

const validBody = { current_password: 'old-password', new_password: 'NewPassw0rd!123' };

beforeEach(() => {
  vi.clearAllMocks();
  H.requireAuth.mockResolvedValue({
    userId: USER, tenantId: TENANT, isSuperAdmin: false, isAdmin: false,
    roleSlug: 'member', permissions: {},
  });
  H.findFirst.mockResolvedValue({ passwordHash: 'stored-hash' });
  H.concurrency.mockResolvedValue(null);
  H.validatePassword.mockReturnValue(null);
  H.verifyPassword.mockResolvedValue(true);
  H.hashPassword.mockResolvedValue('new-hash');
  H.createToken.mockResolvedValue('new-token');
  H.hashToken.mockResolvedValue('new-token-hash');
  H.setSessionCookie.mockResolvedValue(undefined);

  H.txUpdate.mockImplementation(() => ({
    set: (values: unknown) => { H.txUpdateSet(values); return { where: async () => undefined }; },
  }));
  H.txDelete.mockImplementation(() => ({
    where: (predicate: unknown) => { H.txDeleteWhere(predicate); return Promise.resolve(undefined); },
  }));
  H.txInsert.mockImplementation(() => ({
    values: (values: unknown) => { H.txInsertValues(values); return Promise.resolve(undefined); },
  }));
});

describe('PATCH /api/user/password (#5007)', () => {
  it('answers a wrong current password with 401 and writes nothing', async () => {
    H.verifyPassword.mockResolvedValueOnce(false);

    const res = await PATCH(request(validBody));
    const body = await res.json();

    expect(res.status).toBe(401);
    expect(body).toMatchObject({ ok: false, error: { code: 'WRONG_PASSWORD' } });
    expect(H.txUpdate).not.toHaveBeenCalled();
    expect(H.txDelete).not.toHaveBeenCalled();
    expect(H.txInsert).not.toHaveBeenCalled();
    expect(H.setSessionCookie).not.toHaveBeenCalled();
  });

  it('refuses a weak new password before touching the user or the sessions', async () => {
    // First call is the schema's own check (so the body parses); the second is
    // the route's check, which is the one under test.
    H.validatePassword.mockReturnValueOnce(null).mockReturnValueOnce('Password is too weak');

    const res = await PATCH(request(validBody));
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body).toMatchObject({ ok: false, error: { code: 'INVALID_PASSWORD' } });
    expect(H.findFirst).not.toHaveBeenCalled();
    expect(H.txDelete).not.toHaveBeenCalled();
  });

  it('rotates the hash, kills every session, creates one and sets its cookie', async () => {
    const res = await PATCH(request(validBody));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(H.txUpdateSet).toHaveBeenCalledWith(expect.objectContaining({ passwordHash: 'new-hash' }));
    expect(H.txDeleteWhere).toHaveBeenCalledTimes(1);
    expect(H.txInsertValues).toHaveBeenCalledTimes(1);
    expect(H.txInsertValues).toHaveBeenCalledWith(expect.objectContaining({
      userId: USER,
      tokenHash: 'new-token-hash',
    }));
    expect(H.setSessionCookie).toHaveBeenCalledWith('new-token');
  });
});
