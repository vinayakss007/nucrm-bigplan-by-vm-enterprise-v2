import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const dbExecuteMock = vi.hoisted(() => vi.fn());
const logSuperAdminActionMock = vi.hoisted(() => vi.fn(async () => undefined));

vi.mock('@/lib/db/request-connection', () => ({
  withPinnedConnection: <T,>(fn: () => Promise<T>) => fn(),
  getPinnedClient: () => undefined,
}));

vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: vi.fn(async () => ({
    userId: 'admin-1',
    tenantId: 'tenant-1',
    isSuperAdmin: true,
    user: { email: 'admin@example.com' },
  })),
}));

vi.mock('@/lib/api/validate', () => ({
  validateBody: vi.fn((_schema: unknown, data: unknown) => ({ data })),
  readJsonBody: vi.fn((request: Request) => request.json()),
}));

vi.mock('@/lib/api-error', () => ({
  apiError: vi.fn(() => new Response(JSON.stringify({ error: 'Internal error' }), { status: 500 })),
}));

vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined) }));
vi.mock('@/lib/audit/super-admin', () => ({ logSuperAdminAction: logSuperAdminActionMock }));
vi.mock('@/lib/cache', () => ({ getOrSet: vi.fn(async (_key: string, fn: () => unknown) => fn()) }));
vi.mock('@/drizzle/db', () => ({ db: { execute: dbExecuteMock } }));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: <T,>(handler: T) => handler }));

const { PUT } = await import('@/app/api/superadmin/data-explorer/route');

function put(field: string) {
  return PUT(new NextRequest('http://localhost/api/superadmin/data-explorer', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ table: 'contacts', id: '1', field, value: 'attacker@example.com' }),
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('superadmin data-explorer dynamic SQL identifier allowlist (#4391)', () => {
  it.each([
    'email; DROP TABLE contacts; --',
    'email"; DROP TABLE contacts; --',
    'email,is_super_admin',
    'email.updated_at',
  ])('rejects malicious field %j before SQL rendering', async (field) => {
    const response = await put(field);

    expect(response.status).toBe(400);
    expect(dbExecuteMock).not.toHaveBeenCalled();
    expect(logSuperAdminActionMock).not.toHaveBeenCalled();
  });

  it('rejects a real column outside the per-table allowlist', async () => {
    const response = await put('password_hash');

    expect(response.status).toBe(400);
    expect(dbExecuteMock).not.toHaveBeenCalled();
  });

  it('accepts only an exact allowlisted original field name', async () => {
    dbExecuteMock.mockResolvedValueOnce({ rows: [{ id: '1', email: 'safe@example.com' }] });

    const response = await put('email');

    expect(response.status).toBe(200);
    expect(dbExecuteMock).toHaveBeenCalledOnce();
  });
});
