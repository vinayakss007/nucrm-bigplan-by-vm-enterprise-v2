/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4738 — the AI action policy route: tenant-scoped JSONB merge in
 * tenants.settings, admin-only writes, validated modes, audited change.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';
import { PgDialect } from 'drizzle-orm/pg-core';

const TENANT = '11111111-1111-4111-8111-111111111111';
const ADMIN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const dialect = new PgDialect({} as never);
const render = (predicate: unknown) => {
  const q = dialect.sqlToQuery(predicate as never);
  return { sql: q.sql, params: q.params as unknown[] };
};

const mockRequireAuth = vi.fn();

vi.mock('@/lib/auth/middleware', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth/middleware')>('@/lib/auth/middleware');
  return { ...actual, requireAuth: (...args: unknown[]) => mockRequireAuth(...args) };
});

vi.mock('@/lib/api/with-api-route', () => ({
  withApiRoute: <C,>(fn: (request: NextRequest, context: C) => unknown) => fn,
}));

vi.mock('@/lib/api/mutating-rate-limit', () => ({
  rateLimitMutating: () => Promise.resolve(null),
}));

const h = vi.hoisted(() => ({ audits: [] as unknown[][] }));
vi.mock('@/lib/audit', () => ({
  logAudit: (...args: unknown[]) => {
    h.audits.push(args);
    return Promise.resolve();
  },
}));

const state = {
  selectRows: [] as unknown[],
  updateRows: [] as unknown[],
  updateSets: [] as Record<string, unknown>[],
  updateWhere: [] as ReturnType<typeof render>[],
};

vi.mock('@/drizzle/db', () => ({
  db: {
    select: () => {
      const b: Record<string, unknown> = {};
      b.from = () => b;
      b.where = () => b;
      b.limit = () => Promise.resolve(state.selectRows);
      return b;
    },
    update: () => {
      const b: Record<string, unknown> = {};
      b.set = (v: Record<string, unknown>) => { state.updateSets.push(v); return b; };
      b.where = (p: unknown) => { state.updateWhere.push(render(p)); return b; };
      b.returning = () => Promise.resolve(state.updateRows);
      return b;
    },
  },
}));

import { GET, PATCH } from '@/app/api/tenant/ai/action-policy/route';

const asAdmin = () => mockRequireAuth.mockResolvedValue({
  userId: ADMIN, tenantId: TENANT, isAdmin: true, isSuperAdmin: false, roleSlug: 'admin',
});
const asRep = () => mockRequireAuth.mockResolvedValue({
  userId: ADMIN, tenantId: TENANT, isAdmin: false, isSuperAdmin: false, roleSlug: 'rep',
});
const unauth = () => mockRequireAuth.mockResolvedValue(NextResponse.json({ error: 'Unauthorized' }, { status: 401 }));

const URL = 'http://localhost:3000/api/tenant/ai/action-policy';
const req = (body?: unknown) => new NextRequest(URL, {
  method: body === undefined ? 'GET' : 'PATCH',
  body: body === undefined ? undefined : JSON.stringify(body),
  headers: { 'content-type': 'application/json' },
});

beforeEach(() => {
  vi.clearAllMocks();
  h.audits = [];
  state.selectRows = [];
  state.updateRows = [];
  state.updateSets = [];
  state.updateWhere = [];
});

describe('#4738 GET /api/tenant/ai/action-policy', () => {
  it('answers 401 when unauthenticated', async () => {
    unauth();
    const res = (await GET(req(), {} as never)) as NextResponse;
    expect(res.status).toBe(401);
  });

  it('returns the stored policy: overrides kept, other kinds follow its default', async () => {
    asRep();
    state.selectRows = [{ settings: { ai_action_policy: { default: 'never', actions: { send_email: 'change' } } } }];
    const res = (await GET(req(), {} as never)) as NextResponse;
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.default).toBe('never');
    expect(body.data.actions.send_email).toBe('change');
    // A stored policy is taken as written: unset kinds follow its default.
    expect(body.data.actions).not.toHaveProperty('create_task');
  });

  it('returns the defaults when nothing is stored', async () => {
    asAdmin();
    state.selectRows = [{ settings: {} }];
    const res = (await GET(req(), {} as never)) as NextResponse;
    expect((await res.json()).data).toMatchObject({ default: 'recommend', actions: { merge_delete: 'never' } });
  });
});

describe('#4738 PATCH /api/tenant/ai/action-policy', () => {
  it('keeps a non-admin out', async () => {
    asRep();
    const res = (await PATCH(req({ default: 'never', actions: {} }), {} as never)) as NextResponse;
    expect(res.status).toBe(403);
    expect(state.updateSets).toHaveLength(0);
  });

  it('rejects an unknown mode with 400 before writing', async () => {
    asAdmin();
    const res = (await PATCH(req({ default: 'sometimes', actions: {} }), {} as never)) as NextResponse;
    expect(res.status).toBe(400);
    expect(state.updateSets).toHaveLength(0);
  });

  it('merges the policy into the tenant settings JSONB and audits it', async () => {
    asAdmin();
    state.updateRows = [{ settings: { ai_action_policy: { default: 'never', actions: { send_email: 'change' } } } }];
    const res = (await PATCH(req({
      default: 'never',
      actions: { send_email: 'change', not_a_kind: 'never' },
    }), {} as never)) as NextResponse;
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.default).toBe('never');

    expect(state.updateSets).toHaveLength(1);
    const rendered = dialect.sqlToQuery(state.updateSets[0]!.settings as never);
    expect(rendered.sql).toContain('jsonb_set');
    // The settings key is a bound path parameter, not SQL text.
    expect(rendered.params).toContain('{ai_action_policy}');
    // Unknown kinds are dropped, known ones stored.
    expect(rendered.params.join('')).toContain('"send_email":"change"');
    expect(rendered.params.join('')).not.toContain('not_a_kind');
    expect(h.audits).toHaveLength(1);
  });

  it('scopes the write to the caller tenant', async () => {
    asAdmin();
    state.updateRows = [{ settings: {} }];
    await PATCH(req({ default: 'recommend', actions: {} }), {} as never);
    const { sql, params } = state.updateWhere[0]!;
    // tenants.id IS the tenant scope for this table.
    expect(sql).toContain('"tenants"."id"');
    expect(params).toContain(TENANT);
  });
});
