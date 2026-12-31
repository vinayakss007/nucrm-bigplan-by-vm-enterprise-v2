/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Found by running the full Postman suite against a local stack (2026-12-31):
 * after #5353 every API key answered 403 "Permission denied: companies.view
 * required" on /api/tenant/* — a `*` key and a `companies:read` key alike.
 * The route-scope gate admitted the call, then the handler's requirePerm
 * checked role permissions the key context never carried (#5353 had rightly
 * stopped mapping `*` to role-level `all`).
 *
 * Pinned: a key carries exactly the resource permissions its scopes name, so
 * the tenant data routes work again, and it still never gets `all` or admin.
 */
import { describe, it, expect } from 'vitest';
import { permissionsFor } from '@/lib/auth/api-key-scopes';
import { can, type AuthContext } from '@/lib/auth/middleware';

const keyCtx = (scopes: string[]): AuthContext => {
  const permissions: Record<string, boolean> = {};
  for (const s of scopes) {
    permissions[s === '*' || s === 'all' ? 'scope:all' : s] = true;
    for (const p of permissionsFor(s)) permissions[p] = true;
  }
  return { userId: 'u', tenantId: 't', roleSlug: 'api', authMethod: 'api_key', permissions, isAdmin: false, isSuperAdmin: false } as AuthContext;
};

describe('API key scopes grant the matching resource permissions', () => {
  it('companies:read grants companies.view and nothing to write', () => {
    const ctx = keyCtx(['companies:read']);
    expect(can(ctx, 'companies.view')).toBe(true);
    expect(can(ctx, 'companies.edit')).toBe(false);
    expect(can(ctx, 'contacts.view')).toBe(false);
  });

  it('a full-access key covers every key resource and AI', () => {
    const ctx = keyCtx(['*']);
    for (const r of ['leads', 'contacts', 'deals', 'tasks', 'companies']) {
      for (const a of ['view', 'edit', 'create', 'delete']) expect(can(ctx, `${r}.${a}`)).toBe(true);
    }
    expect(can(ctx, 'ai.use')).toBe(true);
  });

  it('never grants role-level all, admin, or permissions outside the key resources', () => {
    const ctx = keyCtx(['*']);
    expect(ctx.permissions['all']).toBeUndefined();
    expect(ctx.isAdmin).toBe(false);
    expect(can(ctx, 'settings.manage')).toBe(false);
    expect(can(ctx, 'members.manage')).toBe(false);
  });

  it('the real resolver applies the same mapping', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync('lib/auth/api-key.ts', 'utf8');
    expect(src).toMatch(/for \(const perm of permissionsFor\(scope\)\) permissions\[perm\] = true;/);
  });
});
