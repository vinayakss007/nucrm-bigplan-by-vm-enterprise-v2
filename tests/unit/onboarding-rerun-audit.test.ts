/**
 * finder4 #4 — POST /api/tenant/onboarding could be re-run at any time. It
 * moves every deal on the default pipeline's stages to the first new stage,
 * deletes the old stages and merges extra default pipelines, so a replay on a
 * live workspace collapsed every open, won and lost deal into "Lead".
 *
 * Every signup path already writes `onboarding_complete`, so the guard is
 * "the default pipelines hold no deals": a first run (no deals) is unchanged,
 * a re-run on a workspace in use answers 409 before anything is written.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextResponse, type NextRequest } from 'next/server';
import { drizzle } from 'drizzle-orm/node-postgres';

const h = vi.hoisted(() => ({
  hasDeals: [] as boolean[],
  ops: [] as string[],
  selectQueue: [] as unknown[][],
  installs: 0,
}));

vi.mock('@/lib/onboarding/provision-guard', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/onboarding/provision-guard')>();
  return {
    ...real,
    defaultPipelineHasDeals: async () => h.hasDeals.shift() ?? false,
    lockOnboardingProvision: async () => { h.ops.push('lock'); },
  };
});
vi.mock('@/drizzle/db', async () => {
  const schema = await import('@/drizzle/schema');
  const name = (t: unknown) =>
    t === schema.pipelines ? 'pipelines'
      : t === schema.dealStages ? 'deal_stages'
        : t === schema.deals ? 'deals'
          : t === schema.onboardingProgress ? 'onboarding_progress' : 'other';
  const chain = () => {
    const c: Record<string, unknown> = {
      from: (t: unknown) => { h.ops.push(`select ${name(t)}`); return c; },
      where: () => c,
      limit: () => c,
      then: (res?: (v: unknown) => unknown, rej?: (r: unknown) => unknown) =>
        Promise.resolve(h.selectQueue.shift() ?? []).then(res, rej),
    };
    return c;
  };
  const tx = {
    select: () => chain(),
    update: (t: unknown) => {
      h.ops.push(`update ${name(t)}`);
      const c: Record<string, unknown> = { set: () => c, where: () => Promise.resolve() };
      return c;
    },
    insert: (t: unknown) => {
      h.ops.push(`insert ${name(t)}`);
      const c: Record<string, unknown> = {
        values: () => c,
        returning: async () => [{ id: 'stage-new-1' }],
        onConflictDoUpdate: () => Promise.resolve(),
        then: (res?: (v: unknown) => unknown) => Promise.resolve(undefined).then(res),
      };
      return c;
    },
    delete: (t: unknown) => {
      h.ops.push(`delete ${name(t)}`);
      return { where: () => Promise.resolve() };
    },
  };
  return { db: { transaction: async (cb: (t: unknown) => unknown) => cb(tx) } };
});
vi.mock('@/lib/modules/auto-install', () => ({
  installTemplateModules: async () => { h.installs++; return { installed: 2, failed: [], skipped: [] }; },
}));
vi.mock('@/lib/templates/resolve', () => ({ resolveTemplate: async () => null }));
vi.mock('@/lib/templates/apply-template', () => ({ applyTemplate: async () => { h.ops.push('applyTemplate'); } }));
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: async () => null }));
vi.mock('@/lib/api/validate', () => ({
  readJsonBody: async (req: Request) => JSON.parse(await req.text()),
  validateBody: (_s: unknown, body: unknown) => ({ data: body as object }),
}));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: <T>(fn: T) => fn }));
vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: async () => ({ userId: 'u-1', tenantId: 't-1', isAdmin: true, isSuperAdmin: false, permissions: {} }),
  requirePerm: () => null,
}));
vi.mock('@/lib/errors-server', () => ({ logError: async () => {} }));
vi.mock('@/lib/api-error', () => ({
  apiError: (err: unknown) => NextResponse.json({ error: String(err) }, { status: 500 }),
}));

function post() {
  return new Request('http://localhost/api/tenant/onboarding', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ templateId: 'general', modules: ['core-crm'], pipelineName: 'Sales' }),
  }) as unknown as NextRequest;
}

beforeEach(() => {
  h.hasDeals = [];
  h.ops = [];
  h.selectQueue = [];
  h.installs = 0;
});

describe('onboarding POST re-run (finder4 #4)', () => {
  it('refuses with 409 when the default pipeline holds deals, before installing anything', async () => {
    h.hasDeals = [true];
    const { POST } = await import('@/app/api/tenant/onboarding/route');
    const res = await POST(post());
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: { code: 'ONBOARDING_PIPELINE_IN_USE' } });
    expect(h.installs).toBe(0);
    expect(h.ops).toEqual([]);
  });

  it('refuses with 409 when a deal appears before the lock is taken, and writes nothing', async () => {
    h.hasDeals = [false, true];
    const { POST } = await import('@/app/api/tenant/onboarding/route');
    const res = await POST(post());
    expect(res.status).toBe(409);
    expect(h.ops).toEqual(['lock']);
  });

  it('first run on a provisioned workspace (default pipeline, no deals) is unchanged', async () => {
    h.hasDeals = [false, false];
    h.selectQueue = [
      [{ id: 'pipe-1' }],                       // existing default pipelines
      [{ id: 'stage-old-1' }, { id: 'stage-old-2' }], // its stages
    ];
    const { POST } = await import('@/app/api/tenant/onboarding/route');
    const res = await POST(post());
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ ok: true, pipelineId: 'pipe-1', modulesInstalled: 2 });
    expect(h.installs).toBe(1);
    expect(h.ops).toEqual([
      'lock',
      'select pipelines',
      'update pipelines',
      'select deal_stages',
      'insert deal_stages',
      'update deals',
      'delete deal_stages',
      'applyTemplate',
      'insert onboarding_progress',
    ]);
  });
});

describe('defaultPipelineHasDeals query (finder4 #4)', () => {
  function fakeDb(rows: unknown[][]) {
    const seen: string[] = [];
    const params: unknown[][] = [];
    const db = drizzle({
      client: {
        query: async (cfg: { text: string }, values: unknown[]) => {
          seen.push(cfg.text); params.push(values);
          return { rows, rowCount: rows.length, fields: [] };
        },
      } as never,
    });
    return { db, seen, params };
  }

  it('looks for any deal (soft-deleted included) on a default pipeline or its stages', async () => {
    const { defaultPipelineHasDeals } = await vi.importActual<typeof import('@/lib/onboarding/provision-guard')>(
      '@/lib/onboarding/provision-guard');
    const hit = fakeDb([['deal-1']]);
    expect(await defaultPipelineHasDeals(hit.db as never, 't-1')).toBe(true);
    const sql = hit.seen[0]!;
    expect(sql).toMatch(/from "deals"/);
    expect(sql).toMatch(/"deals"\."stage_id" in \(select "id" from "deal_stages"/);
    expect(sql).toMatch(/"deals"\."pipeline_id" in \(select "id" from "pipelines"/);
    expect(sql).toMatch(/"pipelines"\."is_default" = \$/);
    expect(sql).not.toMatch(/"deals"\."deleted_at"/);
    expect(hit.params[0]).toContain('t-1');

    const miss = fakeDb([]);
    expect(await defaultPipelineHasDeals(miss.db as never, 't-1')).toBe(false);
  });
});
