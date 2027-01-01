/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * API key scope vocabulary and the creation rules (audit 2026-12-30, finding 1).
 *
 * Before this, `scopes` accepted any string, and `all`, `*` or any `<x>:all`
 * made the key `isAdmin`, so a non-admin holding `settings.manage` could mint
 * a key that acted as a workspace admin and promote its own membership.
 *
 * Now:
 *  - scopes come from a fixed list (`<resource>:read|write|all`, `ai:use`, and
 *    the full-access `all` / `*`);
 *  - a key never authenticates as admin (see lib/auth/api-key.ts);
 *  - `all` / `*` may only be granted by a signed-in workspace admin, and each
 *    narrower scope only by someone whose role holds the matching permission.
 */
import type { AuthContext } from '@/lib/auth/middleware';

export const API_KEY_RESOURCES = ['leads', 'contacts', 'deals', 'tasks', 'companies'] as const;
export const FULL_ACCESS_SCOPES = ['all', '*'] as const;

export const API_KEY_SCOPES: readonly string[] = [
  ...FULL_ACCESS_SCOPES,
  'ai:use',
  ...API_KEY_RESOURCES.flatMap((r) => [`${r}:read`, `${r}:write`, `${r}:all`]),
];

/** The role permissions a creator must hold to grant a scope. */
export function permissionsFor(scope: string): string[] {
  // A full-access key covers every resource above plus AI, never role-level `all`.
  if ((FULL_ACCESS_SCOPES as readonly string[]).includes(scope)) {
    return ['ai.use', ...API_KEY_RESOURCES.flatMap((r) => permissionsFor(`${r}:all`))];
  }
  if (scope === 'ai:use') return ['ai.use'];
  const [resource, level] = scope.split(':');
  if (!resource || !(API_KEY_RESOURCES as readonly string[]).includes(resource)) return [];
  if (level === 'read') return [`${resource}.view`];
  if (level === 'write') return [`${resource}.view`, `${resource}.edit`];
  if (level === 'all') return [`${resource}.view`, `${resource}.edit`, `${resource}.create`, `${resource}.delete`];
  return [];
}

/**
 * Returns the scopes the creator may not grant (empty when all are allowed).
 * `can` is passed in so this module stays free of the middleware import graph.
 */
export function scopesCreatorCannotGrant(
  ctx: Pick<AuthContext, 'isAdmin' | 'isSuperAdmin' | 'authMethod'>,
  scopes: readonly string[],
  can: (perm: string) => boolean,
): string[] {
  return scopes.filter((scope) => {
    if ((FULL_ACCESS_SCOPES as readonly string[]).includes(scope)) {
      return !(ctx.isAdmin || ctx.isSuperAdmin) || ctx.authMethod === 'api_key';
    }
    const perms = permissionsFor(scope);
    return perms.length === 0 || !perms.every((p) => can(p));
  });
}
