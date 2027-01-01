/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * API Key Authentication Middleware
 * Validates API keys and sets auth context
 */

import { NextRequest, NextResponse } from 'next/server';
import { logError } from '@/lib/errors-server';
import { db } from '@/drizzle/db';
import { apiKeys, apiKeyUsage, users } from '@/drizzle/schema';
import { eq, and, sql, gt, isNull, desc, asc } from 'drizzle-orm';
import { AuthContext } from '@/lib/auth/middleware';
import { createHash } from 'crypto';
import { withAuthLookupContext, setTenantContext } from '@/lib/db/rls';
import { keyOwnerIsLive } from '@/lib/auth/api-key-membership';
import { permissionsFor } from '@/lib/auth/api-key-scopes';
import type { DbClient } from '@/drizzle/db';

/**
 * Try to authenticate via API key
 * Returns null if not an API key request
 */

/** Permission marker for a full-access (`all` / `*`) API key. hasScope() honours it; can() does not. */
export const FULL_ACCESS_MARKER = 'scope:all';

export async function tryApiKeyAuth(request: NextRequest): Promise<AuthContext | null> {
  const auth = request.headers.get('authorization');
  if (!auth?.startsWith('Bearer ak_')) {
    return null;
  }

  const rawKey = auth.slice(7);
  const keyHash = createHash('sha256').update(rawKey).digest('hex');

  // This read happens before any tenant is known — discovering the tenant IS the
  // point — so it has to run under the auth-lookup privilege (migration 0099).
  // On the bare `db` handle the only policy on api_keys is tenant_isolation,
  // which compares tenant_id to app.current_tenant; empty at this moment, so it
  // matched zero rows and every minted key answered 401.
  const results = await withAuthLookupContext((tx) =>
    tx.select({
      apiKey: apiKeys,
      isSuperAdmin: users.isSuperAdmin
    })
    .from(apiKeys)
    .innerJoin(users, eq(users.id, apiKeys.userId))
    .where(and(
      eq(apiKeys.keyHash, keyHash),
      eq(apiKeys.isActive, true),
      // #3291: the join already reaches `users`, so the delete flag costs nothing
      // here. A soft-deleted owner must not keep minting authenticated requests on
      // a key that survived the deletion.
      isNull(users.deletedAt)
    ))
  );

  const row = results[0];
  if (!row) {
    return null;
  }

  // Deny authentication if the key has an expiration date that has passed
  if (row.apiKey.expiresAt && new Date(row.apiKey.expiresAt) < new Date()) {
    return null;
  }

  const clientIp = request.headers.get('x-forwarded-for')?.split(',')[0] ?? null;

  // Adopt the key's workspace before writing the usage trail: api_key_usage and
  // api_keys.last_used_at are both tenant-isolated, and the caller in
  // requireAuth() only sets the tenant after this function returns, so these
  // writes were rejected by RLS and swallowed by the catch below.
  await setTenantContext(row.apiKey.tenantId, row.apiKey.userId!);

  // #3291: prove the owner is still an active member of THIS tenant before the key
  // counts — the same predicate gateway.ts:87-112 applies to the X-Tenant-ID branch
  // and middleware.ts:158-170 applies per cookie request. It runs here rather than
  // inside the auth-lookup read above because `tenant_members` is tenant-isolated:
  // with app.current_tenant still empty the read would match zero rows and 401
  // every key (see lib/auth/api-key-membership.ts). Without it,
  // PATCH /api/tenant/members {action:"remove"} killed the target's sessions and
  // left a standing /api/v1/** credential behind — and gateway.ts returns straight
  // from this branch, so nothing else on the request re-checked.
  if (!await keyOwnerIsLive(row.apiKey.tenantId, row.apiKey.userId)) {
    return null;
  }

  // Update last used + log usage atomically
  try {
    await db.transaction(async (tx) => {
      await tx.update(apiKeys)
        .set({ lastUsedAt: new Date() })
        .where(eq(apiKeys.keyHash, keyHash));

      await tx.insert(apiKeyUsage)
        .values({
          apiKeyId: row.apiKey.id,
          tenantId: row.apiKey.tenantId,
          endpoint: request.nextUrl.pathname,
          method: request.method,
          ipAddress: clientIp,
        });
    });
  } catch (err) {
    await logError({ error: err, context: 'api-key: logUsage' });
  }

  // Map scopes to permissions. A full-access key gets the `scope:all` marker,
  // which hasScope() honours for API scopes. It is deliberately NOT
  // `permissions.all`, because can() treats that as every role permission
  // (audit 2026-12-30, finding 1).
  const scopes = (row.apiKey.scopes as string[]) || [];
  const permissions: Record<string, boolean> = {};

  for (const scope of scopes) {
    if (scope === 'all' || scope === '*') {
      permissions[FULL_ACCESS_MARKER] = true;
    } else {
      permissions[scope] = true;
    }
    // Tenant routes check role permissions (requirePerm('companies.view')) after
    // the route-scope gate, so a key also carries the resource permissions its
    // scope names. Never `all`: admin-only routes stay out of reach.
    for (const perm of permissionsFor(scope)) permissions[perm] = true;
  }

  return {
    userId: row.apiKey.userId!,
    tenantId: row.apiKey.tenantId,
    roleSlug: 'api',
    authMethod: 'api_key' as const,
    permissions,
    // A key never authenticates as a workspace admin, whatever its scopes:
    // admin actions (members, roles, billing, keys) need a signed-in admin.
    isAdmin: false,
    // #1918: API keys NEVER inherit the owner's isSuperAdmin. A key is
    // tenant-scoped by construction (apiKeys.tenantId); letting a
    // super-admin-owned key authenticate as super-admin would bypass every
    // scope check (see hasScope) and expose cross-tenant admin routes on key
    // leak. Super-admin automation must use a session, not a key.
    isSuperAdmin: false,
  };
}

/**
 * Check if context has required scope
 */
export function hasScope(ctx: AuthContext, requiredScope: string): boolean {
  if (ctx.isSuperAdmin) return true;
  if (ctx.permissions[FULL_ACCESS_MARKER]) return true;
  // Session contexts with the role-level `all` grant keep their full access.
  if (ctx.authMethod !== 'api_key' && ctx.permissions['all']) return true;

  // Check exact scope
  if (ctx.permissions[requiredScope]) return true;
  
  // Check wildcard (e.g., contacts:all covers contacts:read)
  const [resource] = requiredScope.split(':');
  if (ctx.permissions[`${resource}:all`]) return true;
  
  return false;
}

/**
 * #2215: enforce an API key's scopes at the route layer.
 *
 * Before this, no v1 data route (nor the v1/v2 gateway catch-alls) ever
 * consulted the key's `scopes` — a valid `ak_` key, even one with an empty
 * scope list, had full read/write on everything the gateway exposed. This
 * helper denies a key that lacks the required scope while leaving JWT
 * consumers completely untouched (their authorization stays role-based via
 * can()/requirePerm()), so minting a narrow key now actually means something
 * and a leaked scopeless key is inert outside `all`/`*:all` grants.
 *
 * Returns null when the request may proceed, or a ready-to-return 403.
 */
export function requireApiKeyScope(ctx: AuthContext, requiredScope: string): NextResponse | null {
  if (ctx.authMethod !== 'api_key') return null;
  if (hasScope(ctx, requiredScope)) return null;
  return NextResponse.json(
    { error: `API key scope required: ${requiredScope}`, code: 'API_KEY_SCOPE_DENIED' },
    { status: 403 }
  );
}

/**
 * Generate a new API key
 */
export async function generateApiKey(
  tenantId: string,
  userId: string,
  name: string,
  scopes: string[],
  expiresAt?: string | null
): Promise<{ key: string; prefix: string }> {
  const { randomBytes } = await import('crypto');
  
  // Generate key (ak_<type>_<random>)
  const keyType = 'live'; 
  const randomPart = randomBytes(24).toString('hex');
  const fullKey = `ak_${keyType}_${randomPart}`;
  const prefix = `ak_${keyType}_${randomPart.slice(0, 6)}`;
  
  const keyHash = createHash('sha256').update(fullKey).digest('hex');
  
  // Store in database
  await db.insert(apiKeys)
    .values({
      tenantId,
      userId,
      name,
      keyHash,
      prefix,
      scopes,
      expiresAt: expiresAt ? new Date(expiresAt) : null
    });
  
  return { key: fullKey, prefix };
}

/**
 * Revoke an API key. Returns false when nothing was revoked, so the caller can
 * answer 404 instead of claiming success for a key that does not exist (or
 * belongs to another tenant).
 */
export async function revokeApiKey(keyId: string, tenantId: string): Promise<boolean> {
  // .returning() is how drizzle exposes the affected-row count; the previous
  // `return true` unconditional on the result meant DELETE always said "revoked".
  const revoked = await db.update(apiKeys)
    .set({ isActive: false })
    .where(and(
      eq(apiKeys.id, keyId),
      eq(apiKeys.tenantId, tenantId)
    ))
    .returning({ id: apiKeys.id });

  return revoked.length > 0;
}

/**
 * #3291 ask 2: revoke every live key a member holds in one tenant, as a
 * consequence of the membership write that removed or suspended them — not as a
 * separate manual step someone has to remember.
 *
 * Scoped by tenant AND user: an admin removing one member must not deactivate
 * another tenant's keys, or the same tenant's other members'. Returns the ids so
 * the caller can audit a real count; the `.returning()` is how drizzle exposes
 * affected rows, and an unconditional `true` is the pattern #2562/#3079 keep
 * finding (a success the database never granted).
 *
 * Takes the transaction: the caller's membership write and this UPDATE have to
 * commit together, or a rolled-back removal leaves the keys dead.
 */
export async function revokeUserApiKeys(
  tx: DbClient,
  tenantId: string,
  userId: string,
): Promise<string[]> {
  const revoked = await tx.update(apiKeys)
    .set({ isActive: false, updatedAt: new Date() })
    .where(and(
      eq(apiKeys.tenantId, tenantId),
      eq(apiKeys.userId, userId),
      eq(apiKeys.isActive, true),
    ))
    .returning({ id: apiKeys.id });

  return revoked.map((row) => row.id);
}

/**
 * Rotate an API key (revoke old, create new)
 */
export async function rotateApiKey(
  keyId: string,
  tenantId: string,
  userId: string,
  name: string,
  scopes: string[]
): Promise<{ key: string; prefix: string } | null> {
  const { randomBytes } = await import('crypto');
  const keyType = 'live';
  const randomPart = randomBytes(24).toString('hex');
  const fullKey = `ak_${keyType}_${randomPart}`;
  const prefix = `ak_${keyType}_${randomPart.slice(0, 6)}`;
  const keyHash = createHash('sha256').update(fullKey).digest('hex');

  const rotated = await db.transaction(async (tx) => {
    const revoked = await tx.update(apiKeys)
      .set({ isActive: false })
      .where(and(eq(apiKeys.id, keyId), eq(apiKeys.tenantId, tenantId)))
      .returning({ id: apiKeys.id });

    // Without this the caller got a brand-new live key back from a rotation of a
    // key that did not exist — an untracked credential and a 200 that lied.
    if (revoked.length === 0) return null;

    await tx.insert(apiKeys).values({
      tenantId,
      userId,
      name,
      keyHash,
      prefix,
      scopes,
    });

    return { key: fullKey, prefix };
  });

  return rotated;
}

/**
 * Get API key usage stats
 * Uses parameterized queries to prevent SQL injection
 */
export async function getApiKeyUsage(
  keyId: string,
  days: number = 7
): Promise<{ total: number; byEndpoint: { endpoint: string; count: number }[]; byStatus: { status: number; count: number }[] }> {
  // Validate days parameter to prevent injection
  const safeDays = Math.max(1, Math.min(365, Math.floor(days)));
  
  // Calculate the cutoff date in JavaScript instead of SQL
  const cutoffDate = new Date(Date.now() - safeDays * 24 * 60 * 60 * 1000);
  
  const totalResults = await db.select({
    count: sql<number>`count(*)::int`
  })
  .from(apiKeyUsage)
  .where(and(
    eq(apiKeyUsage.apiKeyId, keyId),
    gt(apiKeyUsage.createdAt, cutoffDate)
  ));

  const byEndpointResults = await db.select({
    endpoint: apiKeyUsage.endpoint,
    count: sql<number>`count(*)::int`
  })
  .from(apiKeyUsage)
  .where(and(
    eq(apiKeyUsage.apiKeyId, keyId),
    gt(apiKeyUsage.createdAt, cutoffDate)
  ))
  .groupBy(apiKeyUsage.endpoint)
  .orderBy(desc(sql`count`))
  .limit(10);

  const byStatusResults = await db.select({
    statusCode: apiKeyUsage.statusCode,
    count: sql<number>`count(*)::int`
  })
  .from(apiKeyUsage)
  .where(and(
    eq(apiKeyUsage.apiKeyId, keyId),
    gt(apiKeyUsage.createdAt, cutoffDate)
  ))
  .groupBy(apiKeyUsage.statusCode)
  .orderBy(asc(apiKeyUsage.statusCode));
  
  return {
    total: totalResults[0]?.count || 0,
    byEndpoint: byEndpointResults,
    byStatus: byStatusResults.map(r => ({ status: r.statusCode ?? 0, count: r.count })),
  };
}
