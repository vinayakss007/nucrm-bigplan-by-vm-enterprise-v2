/**
 * 2026-12-31 multi-user sim: custom-field values were readable and writable by
 * any member on any record (no permission or ownership check), and lived in
 * `metadata` while every record API and bulk editor used `custom_fields`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';

const h = vi.hoisted(() => ({
  row: null as Record<string, unknown> | null,
  executes: [] as unknown[],
  defs: [] as Record<string, unknown>[],
  grant: false,
}));

vi.mock('@/drizzle/db', () => ({
  db: {
    execute: vi.fn(async (node: unknown) => { h.executes.push(node); return { rows: h.executes.length === 1 && h.row ? [h.row] : [] }; }),
    query: { customFieldDefs: { findMany: vi.fn(async () => h.defs) } },
  },
}));
vi.mock('@/lib/auth/middleware', async () => {
  const { NextResponse } = await import('next/server');
  const has = (ctx: { isAdmin?: boolean; permissions?: Record<string, boolean> }, p: string) => !!(ctx.isAdmin || ctx.permissions?.[p]);
  return {
    can: has,
    requirePerm: (ctx: never, p: string) => (has(ctx, p) ? null : NextResponse.json({ error: `Permission denied: ${p} required` }, { status: 403 })),
  };
});
vi.mock('@/lib/db/rls', async () => ({ withTenantContext: async (_t: string, _u: string, fn: (tx: unknown) => unknown) => fn((await import('@/drizzle/db')).db) }));
// the real rule (own / view_all / grant) is record-access's; mirror it on the fixture row
vi.mock('@/lib/api/record-access', () => ({
  ownedRecordVisibility: async (actor: { userId: string; permissions?: Record<string, boolean> }, entity: string) => {
    if (!h.row) return 'missing';
    if (actor.permissions?.[`${entity}.view_all`]) return 'ok';
    if (h.row.assigned_to === actor.userId || h.row.created_by === actor.userId) return 'ok';
    return h.grant ? 'ok' : 'hidden';
  },
}));

import { readCustomFieldValues, writeCustomFieldValues } from '@/lib/custom-fields/values';

const ME = 'u-me', OTHER = 'u-other';
const ctx = (permissions: Record<string, boolean>) => ({ tenantId: 't1', userId: ME, isAdmin: false, isSuperAdmin: false, permissions }) as never;
const dialect = new PgDialect();
const sqlOf = (n: unknown) => dialect.sqlToQuery(n as never).sql;

beforeEach(() => {
  h.executes = []; h.grant = false; h.defs = [];
  h.row = { id: 'd1', custom_fields: { listing_url: 'https://x' }, metadata: { commission: 900, internal_flag: true }, assigned_to: ME, created_by: ME };
});

describe('custom-field values: who may read and write', () => {
  it('refuses a member without the entity view / edit permission', async () => {
    expect((await readCustomFieldValues(ctx({}), 'deal', 'd1')).status).toBe(403);
    expect((await writeCustomFieldValues(ctx({ 'deals.view': true }), 'deal', 'd1', { a: 1 })).status).toBe(403);
    expect(h.executes).toHaveLength(0);
  });

  it("hides a colleague's record from a rep without view_all or a grant, and never writes it", async () => {
    h.row = { ...h.row!, assigned_to: OTHER, created_by: OTHER };
    expect((await readCustomFieldValues(ctx({ 'deals.view': true }), 'deal', 'd1')).status).toBe(404);
    expect((await writeCustomFieldValues(ctx({ 'deals.edit': true }), 'deal', 'd1', { a: 1 })).status).toBe(404);
    expect(h.executes.every((n) => !/^UPDATE/i.test(sqlOf(n)))).toBe(true);
  });

  it('lets a rep with a write grant, or a manager with view_all, edit it', async () => {
    h.row = { ...h.row!, assigned_to: OTHER, created_by: OTHER };
    h.grant = true;
    expect((await writeCustomFieldValues(ctx({ 'deals.edit': true }), 'deal', 'd1', { a: 1 })).status).toBe(200);
    h.grant = false; h.executes = [];
    expect((await writeCustomFieldValues(ctx({ 'deals.edit': true, 'deals.view_all': true }), 'deal', 'd1', { a: 1 })).status).toBe(200);
  });
});

describe('custom-field values: one storage column', () => {
  it('reads user values from custom_fields and calculated ones from metadata, without leaking other metadata', async () => {
    h.defs = [
      { fieldKey: 'listing_url', fieldLabel: 'Listing URL', fieldType: 'text', fieldOptions: null, isCalculated: false },
      { fieldKey: 'commission', fieldLabel: 'Commission', fieldType: 'number', fieldOptions: null, isCalculated: true },
    ];
    const res = await readCustomFieldValues(ctx({ 'deals.view': true }), 'deal', 'd1');
    const body = await res.json();
    expect(body.fields.listing_url.value).toBe('https://x');
    expect(body.fields.commission).toMatchObject({ value: 900, calculated: true });
    expect(body.fields.internal_flag).toBeUndefined();
  });

  it('merges written values into custom_fields', async () => {
    const res = await writeCustomFieldValues(ctx({ 'deals.edit': true }), 'deal', 'd1', { 'Listing URL': 'https://y' });
    expect(res.status).toBe(200);
    expect((await res.json()).fields).toEqual({ listing_url: 'https://y' });
    expect(sqlOf(h.executes[1])).toMatch(/SET custom_fields = COALESCE\(custom_fields, '\{\}'::jsonb\) \|\| \$\d+::jsonb/);
  });
});
