/**
 * M4 (API audit): PATCH /api/tenant/products/[id] wrote the audit row and fired
 * product.updated before checking whether the update matched a row, and the
 * PATCH/DELETE handlers spent the `contacts` rate-limit bucket. These tests
 * drive the handler and assert side effects happen only for a real update.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const PRODUCT = '33333333-3333-4333-8333-333333333333';
const STAMP = new Date('2026-12-01T00:00:00.000Z');

const H = vi.hoisted(() => ({
  existing: null as { id: string; updatedAt: Date } | null,
  updated: [] as Record<string, unknown>[],
}));
const logAudit = vi.hoisted(() => vi.fn(async () => undefined));
const fireWebhooks = vi.hoisted(() => vi.fn(async () => undefined));
const rateLimitMutating = vi.hoisted(() => vi.fn(async () => null));

vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: vi.fn(async () => ({ userId: 'u1', tenantId: 't1', isAdmin: true })),
  requirePerm: vi.fn(() => null),
}));
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating }));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: (fn: unknown) => fn }));
vi.mock('@/lib/audit', () => ({ logAudit }));
vi.mock('@/lib/webhooks', () => ({ fireWebhooks }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined) }));
vi.mock('@/lib/db/soft-delete', () => ({ withSoftDelete: vi.fn(async () => [{ id: PRODUCT }]) }));
vi.mock('@/drizzle/db', () => ({
  db: {
    query: { products: { findFirst: vi.fn(async () => H.existing) } },
    update: () => ({
      set: () => ({ where: () => ({ returning: async () => H.updated }) }),
    }),
  },
}));

const patch = async (body: unknown) => {
  const { PATCH } = await import('@/app/api/tenant/products/[id]/route');
  return PATCH(
    new NextRequest(`http://localhost/api/tenant/products/${PRODUCT}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: PRODUCT }) },
  );
};

beforeEach(() => {
  vi.clearAllMocks();
  H.existing = { id: PRODUCT, updatedAt: STAMP };
  H.updated = [{ id: PRODUCT, name: 'New', basePrice: '10', createdAt: STAMP, updatedAt: new Date() }];
});

describe('PATCH /api/tenant/products/[id] side effects (M4)', () => {
  it('answers 404 for a missing product with no audit row and no webhook', async () => {
    H.existing = null;
    const res = await patch({ name: 'New' });
    expect(res.status).toBe(404);
    expect(logAudit).not.toHaveBeenCalled();
    expect(fireWebhooks).not.toHaveBeenCalled();
  });

  it('emits nothing when the update matches no row (product changed or deleted meanwhile)', async () => {
    H.updated = [];
    const res = await patch({ name: 'New' });
    expect(res.status).toBe(409);
    expect(logAudit).not.toHaveBeenCalled();
    expect(fireWebhooks).not.toHaveBeenCalled();
  });

  it('audits and fires product.updated after a real update', async () => {
    const res = await patch({ name: 'New' });
    expect(res.status).toBe(200);
    expect(logAudit).toHaveBeenCalledTimes(1);
    expect(fireWebhooks).toHaveBeenCalledWith('t1', 'product.updated', { id: PRODUCT });
  });

  it('checks the side effects after the not-found branch in source order', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync('app/api/tenant/products/[id]/route.ts', 'utf8');
    const patchBlock = src.slice(src.indexOf('export const PATCH'), src.indexOf('export const DELETE'));
    expect(patchBlock.indexOf('if (!updated)')).toBeGreaterThan(-1);
    expect(patchBlock.indexOf('if (!updated)')).toBeLessThan(patchBlock.indexOf('logAudit('));
    expect(patchBlock.indexOf('if (!updated)')).toBeLessThan(patchBlock.indexOf('fireWebhooks('));
  });
});

describe('products/[id] rate-limit bucket (M4)', () => {
  it('PATCH and DELETE spend the products bucket, not contacts', async () => {
    await patch({ name: 'New' });
    expect(rateLimitMutating).toHaveBeenCalledWith(expect.anything(), 'products', 'patch');
    const { DELETE } = await import('@/app/api/tenant/products/[id]/route');
    await DELETE(new NextRequest(`http://localhost/api/tenant/products/${PRODUCT}`, { method: 'DELETE' }), {
      params: Promise.resolve({ id: PRODUCT }),
    });
    expect(rateLimitMutating).toHaveBeenCalledWith(expect.anything(), 'products', 'delete');
  });
});
