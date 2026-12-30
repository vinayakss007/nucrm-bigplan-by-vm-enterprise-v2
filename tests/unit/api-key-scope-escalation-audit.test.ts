/**
 * API key privilege escalation (audit 2026-12-30, finding 1, Critical).
 *
 * A non-admin holding `settings.manage` could create a key with scope `all`,
 * `*` or `<x>:all`. That key authenticated as `isAdmin`, so it passed every
 * can() check and could promote its owner through PATCH /api/tenant/members.
 *
 * Proprietary & confidential. NuCRM Enterprise — Property of abetworks.in.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { API_KEY_SCOPES, scopesCreatorCannotGrant } from '@/lib/auth/api-key-scopes';
import { createApiKeySchema } from '@/lib/api/schemas';
import { hasScope, FULL_ACCESS_MARKER } from '@/lib/auth/api-key';
import { can, type AuthContext } from '@/lib/auth/middleware';

const ROOT = join(import.meta.dirname!, '../..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

const session = (over: Partial<AuthContext> = {}): AuthContext =>
  ({ userId: 'u', tenantId: 't', roleSlug: 'manager', permissions: {}, isAdmin: false, isSuperAdmin: false, authMethod: 'jwt', ...over }) as AuthContext;
const key = (perms: Record<string, boolean>): AuthContext =>
  ({ userId: 'u', tenantId: 't', roleSlug: 'api', permissions: perms, isAdmin: false, isSuperAdmin: false, authMethod: 'api_key' }) as AuthContext;

describe('scope vocabulary', () => {
  it('accepts only known scopes', () => {
    expect(createApiKeySchema.safeParse({ name: 'k', scopes: ['contacts:read'] }).success).toBe(true);
    for (const bad of ['settings:all', 'admin', 'members:write', 'contacts:delete', '', 'all ']) {
      expect(createApiKeySchema.safeParse({ name: 'k', scopes: [bad] }).success, bad).toBe(false);
    }
  });

  it('every scope the v1 routes require is grantable', () => {
    for (const s of ['contacts:read', 'contacts:write', 'deals:read', 'deals:write', 'leads:read', 'leads:write', 'tasks:read', 'tasks:write', 'ai:use']) {
      expect(API_KEY_SCOPES).toContain(s);
    }
  });
});

describe('who may grant what', () => {
  const canWith = (perms: string[]) => (p: string) => perms.includes(p);

  it('a settings.manage non-admin cannot grant full access', () => {
    const ctx = session({ permissions: { 'settings.manage': true } });
    expect(scopesCreatorCannotGrant(ctx, ['all'], canWith(['settings.manage']))).toEqual(['all']);
    expect(scopesCreatorCannotGrant(ctx, ['*'], canWith(['settings.manage']))).toEqual(['*']);
  });

  it('nor a scope their role does not hold', () => {
    const ctx = session();
    expect(scopesCreatorCannotGrant(ctx, ['contacts:all'], canWith(['contacts.view', 'contacts.edit']))).toEqual(['contacts:all']);
    expect(scopesCreatorCannotGrant(ctx, ['deals:write'], canWith(['deals.view']))).toEqual(['deals:write']);
    expect(scopesCreatorCannotGrant(ctx, ['deals:read'], canWith(['deals.view']))).toEqual([]);
  });

  it('a signed-in admin can grant full access; an API key never can', () => {
    expect(scopesCreatorCannotGrant(session({ isAdmin: true }), ['all'], () => true)).toEqual([]);
    expect(scopesCreatorCannotGrant({ ...session({ isAdmin: true }), authMethod: 'api_key' }, ['all'], () => true)).toEqual(['all']);
  });
});

describe('what a key can do', () => {
  it('a full-access key passes API scope checks but no role permission', () => {
    const ctx = key({ [FULL_ACCESS_MARKER]: true });
    expect(hasScope(ctx, 'contacts:write')).toBe(true);
    expect(can(ctx, 'team.manage_roles')).toBe(false);
    expect(can(ctx, 'settings.manage')).toBe(false);
  });

  it('a :all key is not admin', () => {
    const ctx = key({ 'contacts:all': true });
    expect(ctx.isAdmin).toBe(false);
    expect(can(ctx, 'team.manage_roles')).toBe(false);
  });

  it('a key with a stored role-level "all" grant gets no API scope from it', () => {
    expect(hasScope(key({ all: true }), 'contacts:read')).toBe(false);
  });

  it('tryApiKeyAuth never derives isAdmin from scopes', () => {
    const src = read('lib/auth/api-key.ts');
    expect(src).toMatch(/isAdmin: false,/);
    expect(src).not.toMatch(/isAdmin: scopes\./);
    expect(src).not.toMatch(/permissions\['all'\] = true/);
  });
});

describe('routes', () => {
  it('API keys cannot create API keys, and the creator check runs before the key is made', () => {
    const src = read('app/api/tenant/api-keys/route.ts');
    const guard = src.indexOf("ctx.authMethod === 'api_key'");
    const check = src.indexOf('scopesCreatorCannotGrant(');
    const make = src.indexOf('await generateApiKey(');
    expect(guard).toBeGreaterThan(-1);
    expect(check).toBeGreaterThan(guard);
    expect(make).toBeGreaterThan(check);
  });

  it('member changes refuse API-key auth', () => {
    const src = read('app/api/tenant/members/route.ts');
    const patch = src.slice(src.indexOf('export const PATCH'));
    expect(patch.indexOf("ctx.authMethod === 'api_key'")).toBeGreaterThan(-1);
    expect(patch.indexOf("ctx.authMethod === 'api_key'")).toBeLessThan(patch.indexOf('readJsonBody(request)'));
  });
});
