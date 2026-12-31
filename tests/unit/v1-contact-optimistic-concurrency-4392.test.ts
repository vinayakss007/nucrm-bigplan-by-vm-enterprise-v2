import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';

const whereMock = vi.hoisted(() => vi.fn());
const returningMock = vi.hoisted(() => vi.fn());
const setMock = vi.hoisted(() => vi.fn());
const updateMock = vi.hoisted(() => vi.fn());
const syncCalculatedFieldsMock = vi.hoisted(() => vi.fn(async () => undefined));

vi.mock('@/drizzle/db', () => ({ db: { update: updateMock } }));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: <T,>(handler: T) => handler }));
vi.mock('@/lib/auth/require-auth', () => ({
  // finder4 #1: the v1 PUT runs the tenant route's role check. view_all skips the
  // owner pre-read, so the only statement is still the UPDATE under test.
  requireAuth: vi.fn(async () => ({
    tenantId: 'tenant-1', userId: 'user-1', permissions: { 'contacts.edit': true, 'contacts.view_all': true },
  })),
}));
vi.mock('@/lib/auth/api-key', () => ({ requireApiKeyScope: vi.fn(() => null) }));
vi.mock('@/lib/formula/sync', () => ({ syncCalculatedFields: syncCalculatedFieldsMock }));
vi.mock('@/lib/cron/sequence-steps', () => ({ cancelOpenEnrollments: vi.fn(async () => 0) }));
vi.mock('@/lib/dev-logger', () => ({ devLogger: { request: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/errors', () => ({
  NotFoundError: class NotFoundError extends Error {},
  handleError: vi.fn(() => NextResponse.json({ error: 'failed' }, { status: 500 })),
}));

const { PUT } = await import('@/app/api/v1/contacts/[id]/route');

const dialect = new PgDialect();

function request(body: Record<string, unknown>) {
  return new NextRequest('http://localhost/api/v1/contacts/1', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  returningMock.mockResolvedValue([{ id: '1', firstName: 'Changed', tenantId: 'tenant-1' }]);
  whereMock.mockReturnValue({ returning: returningMock });
  setMock.mockReturnValue({ where: whereMock });
  updateMock.mockReturnValue({ set: setMock });
});

describe('PUT /api/v1/contacts/[id] optimistic concurrency (#4392)', () => {
  it('adds an atomic updated_at compare-and-swap when expectedUpdatedAt is supplied', async () => {
    const expectedUpdatedAt = '2026-12-01T12:00:00.000Z';
    const response = await PUT(request({ first_name: 'Changed', expectedUpdatedAt }), { params: Promise.resolve({ id: '1' }) });

    expect(response?.status).toBe(200);
    expect(whereMock).toHaveBeenCalledOnce();
    const query = dialect.sqlToQuery(whereMock.mock.calls[0]![0] as SQL);
    expect(query.sql).toContain("date_trunc('millisecond'");
    expect(query.sql).toContain('updated_at');
    expect(query.params).toContain('tenant-1');
    expect(query.params).toContain('1');
    expect(query.params.some((param) => param instanceof Date && param.toISOString() === expectedUpdatedAt)).toBe(true);
  });

  it('supports expected_updated_at and leaves unconditional legacy writes unchanged when omitted', async () => {
    await PUT(request({ first_name: 'Changed', expected_updated_at: '2026-12-01T12:00:00.000Z' }), { params: Promise.resolve({ id: '1' }) });
    let query = dialect.sqlToQuery(whereMock.mock.calls[0]![0] as SQL);
    expect(query.sql).toContain("date_trunc('millisecond'");

    vi.clearAllMocks();
    returningMock.mockResolvedValue([{ id: '1' }]);
    whereMock.mockReturnValue({ returning: returningMock });
    setMock.mockReturnValue({ where: whereMock });
    updateMock.mockReturnValue({ set: setMock });

    await PUT(request({ first_name: 'Changed' }), { params: Promise.resolve({ id: '1' }) });
    query = dialect.sqlToQuery(whereMock.mock.calls[0]![0] as SQL);
    expect(query.sql).not.toContain("date_trunc('millisecond'");
  });
});
