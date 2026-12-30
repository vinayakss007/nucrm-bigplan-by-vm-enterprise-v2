/**
 * #5306: PATCH /api/tenant/workspace and PUT /api/tenant/branding checked
 * "host taken" with a read and then wrote, so two concurrent saves of one
 * subdomain or custom domain both passed. Migration 0164 adds partial unique
 * indexes on lower(subdomain) and lower(custom_domain) among live workspaces;
 * the routes map the resulting 23505 to the same 409 the read check returns.
 *
 * These tests drive both handlers with a write that loses the race (the read
 * says free, the UPDATE raises 23505 wrapped the way drizzle wraps it), and pin
 * the migration and schema shape. The race itself was reproduced against the
 * scratch Postgres: a second session writing 'R4DB-Race' while the first held
 * 'r4db-race' blocked, then failed with 23505 on uq_tenants_subdomain_lower_live.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NextRequest, NextResponse } from 'next/server';
import { tenantHostConflict } from '@/lib/security/workspace-domains';

const TENANT = '11111111-1111-4111-8111-111111111111';

const H = vi.hoisted(() => ({
  current: {} as Record<string, unknown>,
  selects: 0,
  updateError: null as unknown,
}));

vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: vi.fn(async () => ({ userId: 'u1', tenantId: '11111111-1111-4111-8111-111111111111', isAdmin: true })),
  can: vi.fn(() => true),
}));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: vi.fn(async () => null) }));
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: vi.fn(async () => null) }));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: (fn: unknown) => fn }));
vi.mock('@/lib/api/concurrency', () => ({ concurrencyGuard: vi.fn(() => undefined) }));
vi.mock('@/lib/db/cache', () => ({ dbCache: vi.fn(), invalidateCache: vi.fn() }));
vi.mock('@/lib/db/rls', () => ({ setTenantContext: vi.fn() }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined) }));
vi.mock('@/lib/branding', () => ({ getBrandingForTenant: vi.fn(async () => ({ ok: true })) }));
vi.mock('@/drizzle/db', () => {
  const select = (fields: Record<string, unknown> = {}) => {
    const n = H.selects++;
    const keys = Object.keys(fields).join(',');
    const b: Record<string, unknown> = {};
    for (const m of ['from', 'where']) b[m] = () => b;
    // First select: the tenant's current row. `id` only: the "taken" lookup,
    // which always says free here (the racing writer has not committed yet).
    b['limit'] = async () => (n === 0 ? [H.current] : keys === 'id' ? [] : [{ updatedAt: new Date(), settings: {} }]);
    return b;
  };
  const update = () => ({
    set: (values: Record<string, unknown>) => ({
      where: () => ({
        returning: async () => {
          if (H.updateError) throw H.updateError;
          return [{ id: TENANT, ...values }];
        },
      }),
    }),
  });
  const db = { select, update, transaction: async (fn: (tx: unknown) => unknown) => fn({ select, update }) };
  return { db };
});

/** The shape drizzle's node-postgres driver throws: SQL in message, pg error in cause. */
const uniqueViolation = (constraint: string) =>
  Object.assign(new Error('Failed query: update "tenants" set ...'), {
    cause: Object.assign(new Error('duplicate key value violates unique constraint'), { code: '23505', constraint }),
  });

const request = (url: string, method: string, body: unknown) =>
  new NextRequest(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

const patchWorkspace = async (body: unknown) => {
  const { PATCH } = await import('@/app/api/tenant/workspace/route');
  return PATCH(request('http://localhost/api/tenant/workspace', 'PATCH', body)) as Promise<NextResponse>;
};
const putBranding = async (body: unknown) => {
  const { PUT } = await import('@/app/api/tenant/branding/route');
  return PUT(request('http://localhost/api/tenant/branding', 'PUT', body)) as Promise<NextResponse>;
};

beforeEach(() => {
  H.current = { settings: {}, subdomain: null, customDomain: null, logoUrl: null, faviconUrl: null };
  H.selects = 0;
  H.updateError = null;
});

describe('#5306 tenantHostConflict', () => {
  it('names the field for the host indexes, through the drizzle cause chain', () => {
    expect(tenantHostConflict(uniqueViolation('uq_tenants_subdomain_lower_live'))).toBe('subdomain');
    expect(tenantHostConflict(uniqueViolation('uq_tenants_custom_domain_lower_live'))).toBe('custom_domain');
    expect(tenantHostConflict(uniqueViolation('tenants_custom_domain_unique_live'))).toBe('custom_domain');
  });

  it('ignores other unique violations and other errors', () => {
    expect(tenantHostConflict(uniqueViolation('tenants_slug_unique_live'))).toBeNull();
    expect(tenantHostConflict(Object.assign(new Error('x'), { code: '23503', constraint: 'uq_tenants_subdomain_lower_live' }))).toBeNull();
    expect(tenantHostConflict(new Error('boom'))).toBeNull();
    expect(tenantHostConflict(null)).toBeNull();
  });
});

describe('#5306 a write that loses the race answers the existing 409', () => {
  it('PATCH /api/tenant/workspace subdomain', async () => {
    H.updateError = uniqueViolation('uq_tenants_subdomain_lower_live');
    const res = await patchWorkspace({ subdomain: 'acme-sales' });
    expect(res.status).toBe(409);
    expect(JSON.stringify(await res.json())).toContain('Subdomain is already taken');
  });

  it('PATCH /api/tenant/workspace custom domain', async () => {
    H.updateError = uniqueViolation('uq_tenants_custom_domain_lower_live');
    const res = await patchWorkspace({ custom_domain: 'crm.acme-example.com' });
    expect(res.status).toBe(409);
    expect(JSON.stringify(await res.json())).toContain('Domain is already used by another workspace');
  });

  it('PUT /api/tenant/branding custom domain', async () => {
    H.updateError = uniqueViolation('uq_tenants_custom_domain_lower_live');
    const res = await putBranding({ customDomain: 'crm.acme-example.com' });
    expect(res.status).toBe(409);
    expect(JSON.stringify(await res.json())).toContain('Domain is already used by another workspace');
  });

  it('a different unique violation still goes through the generic error path', async () => {
    H.updateError = uniqueViolation('tenants_slug_unique_live');
    const res = await patchWorkspace({ subdomain: 'acme-sales' });
    expect(JSON.stringify(await res.json())).not.toContain('Subdomain is already taken');
  });
});

describe('#5306 migration 0164 and schema', () => {
  const ROOT = process.cwd();
  const up = readFileSync(join(ROOT, 'drizzle/migrations/0164_unique_tenant_domains.sql'), 'utf8');
  const down = readFileSync(join(ROOT, 'drizzle/migrations/0164_unique_tenant_domains.down.sql'), 'utf8');
  const schema = readFileSync(join(ROOT, 'drizzle/schema/core.ts'), 'utf8');
  const journal = JSON.parse(readFileSync(join(ROOT, 'drizzle/migrations/meta/_journal.json'), 'utf8')) as {
    entries: { tag: string }[];
  };

  it('builds both indexes CONCURRENTLY on lower() among live rows', () => {
    expect(up).toMatch(
      /CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "uq_tenants_subdomain_lower_live" ON "tenants" \(lower\("subdomain"\)\) WHERE "subdomain" IS NOT NULL AND "deleted_at" IS NULL;/,
    );
    expect(up).toMatch(
      /CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "uq_tenants_custom_domain_lower_live" ON "tenants" \(lower\("custom_domain"\)\) WHERE "custom_domain" IS NOT NULL AND "deleted_at" IS NULL;/,
    );
  });

  it('fails on existing duplicates, listing them, before building anything, and never rewrites tenants', () => {
    const check = up.indexOf('RAISE EXCEPTION');
    expect(check).toBeGreaterThan(-1);
    expect(check).toBeLessThan(up.indexOf('CREATE UNIQUE INDEX'));
    expect(up).toMatch(/HAVING count\(\*\) > 1/);
    // The list goes in the message: the runner prints only the message's first line.
    expect(up).toMatch(/RAISE EXCEPTION '[^']*subdomain: % \| custom_domain: %'/);
    expect(up).not.toMatch(/\bUPDATE\s+"?tenants"?/i);
    expect(up).not.toMatch(/\bDELETE\s+FROM\s+"?tenants"?/i);
  });

  it('has a down file, a journal entry, and a schema declaration', () => {
    expect(down).toContain('DROP INDEX CONCURRENTLY IF EXISTS "uq_tenants_subdomain_lower_live"');
    expect(down).toContain('DROP INDEX CONCURRENTLY IF EXISTS "uq_tenants_custom_domain_lower_live"');
    expect(journal.entries.map((e) => e.tag)).toContain('0164_unique_tenant_domains');
    expect(schema).toContain("uniqueIndex('uq_tenants_subdomain_lower_live')");
    expect(schema).toContain("uniqueIndex('uq_tenants_custom_domain_lower_live')");
  });
});
