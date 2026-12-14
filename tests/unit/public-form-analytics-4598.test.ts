/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4598 — the embed widget POSTs view/submit tracking to
 * `/api/tenant/forms/public/<id>/analytics`, a route that did not exist, so
 * every call 404'd and views were never counted.
 *
 * Pins the created route's contract:
 *  - `view` increments `viewsCount` exactly once, tenant-scoped through
 *    `withTenantContext(form.tenantId, NO_USER_SENTINEL)`;
 *  - `submit` is acknowledged WITHOUT incrementing `submissionsCount` —
 *    `/api/forms/submit` already increments it inside the submission
 *    transaction, so a second increment here would double-count;
 *  - gone/unpublished form → 404, suspended tenant → 403, bad body → 400,
 *    rate-limit response passes through untouched;
 *  - the path is CSRF-exempt at the edge (anonymous widget POST).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';
import { getTableName } from 'drizzle-orm';

const TENANT = '10000000-0000-4000-8000-000000000001';
const FORM = '85000000-0000-0000-0000-000000000001';
const NO_USER = '00000000-0000-0000-0000-000000000000';

const H = vi.hoisted(() => ({
  formRow: null as Record<string, unknown> | null,
  lookupIds: [] as string[],
  tenantCalls: [] as { tenantId: string; userId: string }[],
  updates: [] as { table: unknown; set: Record<string, unknown> }[],
  limitedResponse: null as NextResponse | null,
}));

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => H.limitedResponse),
}));

vi.mock('@/lib/errors-server', () => ({
  logError: vi.fn(async () => undefined),
}));

vi.mock('@/lib/db/form-capture-context', () => ({
  withFormLookupContext: vi.fn(async (id: string, fn: (tx: unknown) => Promise<unknown>) => {
    H.lookupIds.push(id);
    const rows = H.formRow ? [H.formRow] : [];
    const chain: Record<string, unknown> = {};
    for (const m of ['from', 'innerJoin', 'where']) chain[m] = () => chain;
    chain['limit'] = () => rows;
    chain['then'] = (resolve: (v: unknown) => unknown) => resolve(rows);
    return fn({ select: () => chain });
  }),
}));

vi.mock('@/lib/db/rls', () => ({
  NO_USER_SENTINEL: NO_USER,
  withTenantContext: vi.fn(async (tenantId: string, userId: string, fn: (tx: unknown) => Promise<unknown>) => {
    H.tenantCalls.push({ tenantId, userId });
    const tx = {
      update: (table: unknown) => ({
        set: (value: Record<string, unknown>) => {
          H.updates.push({ table, set: value });
          return { where: async () => [] };
        },
      }),
    };
    return fn(tx);
  }),
}));

async function callPost(id: string, body?: unknown, rawBody?: string) {
  const { POST } = await import('@/app/api/tenant/forms/public/[id]/analytics/route');
  const req = new NextRequest(new URL(`http://localhost/api/tenant/forms/public/${id}/analytics`), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: rawBody ?? JSON.stringify(body ?? {}),
  });
  return POST(req, { params: Promise.resolve({ id }) });
}

beforeEach(() => {
  H.formRow = { id: FORM, tenantId: TENANT, isActive: true, tenantStatus: 'active' };
  H.lookupIds = [];
  H.tenantCalls = [];
  H.updates = [];
  H.limitedResponse = null;
});

describe('POST /api/tenant/forms/public/[id]/analytics (#4598)', () => {
  it("type:'view' increments viewsCount once, tenant-scoped", async () => {
    const res = await callPost(FORM, { type: 'view' });
    expect(res.status).toBe(200);
    await expect(res.clone().json()).resolves.toEqual({ ok: true, data: { ok: true, counted: true } });

    expect(H.lookupIds).toEqual([FORM]);
    expect(H.tenantCalls).toEqual([{ tenantId: TENANT, userId: NO_USER }]);
    expect(H.updates).toHaveLength(1);
    expect(getTableName(H.updates[0]!.table as never)).toBe('forms');
    expect(Object.keys(H.updates[0]!.set)).toEqual(['viewsCount']);
  });

  it("type:'submit' is acknowledged without a second submissionsCount increment", async () => {
    const res = await callPost(FORM, { type: 'submit' });
    expect(res.status).toBe(200);
    await expect(res.clone().json()).resolves.toEqual({ ok: true, data: { ok: true, counted: false } });
    // /api/forms/submit already bumped submissionsCount in its transaction;
    // this route must not write anything for a submit event.
    expect(H.updates).toEqual([]);
    expect(H.tenantCalls).toEqual([]);
  });

  it('unknown form answers 404 and writes nothing', async () => {
    H.formRow = null;
    const res = await callPost(FORM, { type: 'view' });
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.error.code).toBe('NOT_FOUND');
    expect(H.updates).toEqual([]);
  });

  it('unpublished form answers 404', async () => {
    H.formRow = { id: FORM, tenantId: TENANT, isActive: false, tenantStatus: 'active' };
    const res = await callPost(FORM, { type: 'view' });
    expect(res.status).toBe(404);
    expect(H.updates).toEqual([]);
  });

  it('suspended tenant answers 403 TENANT_NOT_ACTIVE and writes nothing', async () => {
    H.formRow = { id: FORM, tenantId: TENANT, isActive: true, tenantStatus: 'suspended' };
    const res = await callPost(FORM, { type: 'view' });
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error.code).toBe('TENANT_NOT_ACTIVE');
    expect(H.updates).toEqual([]);
  });

  it('a type other than view/submit is a 400 before any lookup', async () => {
    const res = await callPost(FORM, { type: 'click' });
    expect(res.status).toBe(400);
    expect(H.lookupIds).toEqual([]);
  });

  it('malformed JSON is a 400', async () => {
    const res = await callPost(FORM, undefined, '{not json');
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe('VALIDATION_INVALID_JSON');
  });

  it('a non-entity id is a 404 without touching the lookup context', async () => {
    const res = await callPost('abc', { type: 'view' });
    expect(res.status).toBe(404);
    expect(H.lookupIds).toEqual([]);
  });

  it('a rate-limit verdict is returned untouched', async () => {
    H.limitedResponse = NextResponse.json({ error: 'Too many requests' }, { status: 429 });
    const res = await callPost(FORM, { type: 'view' });
    expect(res.status).toBe(429);
    expect(H.lookupIds).toEqual([]);
  });

  it('OPTIONS answers the CORS preflight the cross-origin widget needs', async () => {
    const { OPTIONS } = await import('@/app/api/tenant/forms/public/[id]/analytics/route');
    const res = await OPTIONS();
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(res.headers.get('access-control-allow-methods')).toContain('POST');
  });

  it('the edge CSRF check exempts this anonymous path', async () => {
    const { needsCsrfValidation } = await import('@/lib/auth/csrf');
    expect(needsCsrfValidation('POST', `/api/tenant/forms/public/${FORM}/analytics`)).toBe(false);
    // …but the exemption stays scoped to the public prefix.
    expect(needsCsrfValidation('POST', '/api/tenant/forms')).toBe(true);
    expect(needsCsrfValidation('POST', `/api/tenant/forms/${FORM}/analytics`)).toBe(true);
  });
});
