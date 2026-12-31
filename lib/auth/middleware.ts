/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { db } from '@/drizzle/db';
import { tenants, users, sessions, tenantMembers, roles } from '@/drizzle/schema';
import { eq, and, gt, or, sql, desc, asc } from 'drizzle-orm';
import { verifyToken, hashToken } from '@/lib/auth/session';
import { twoFactorEnrollmentGate } from '@/lib/auth/two-factor-enrollment';
import { setTenantContext, setSuperAdminContext, withUserContext, NO_TENANT_SENTINEL } from '@/lib/db/rls';
import { tryApiKeyAuth } from '@/lib/auth/api-key';
import { apiKeyRouteDenial } from '@/lib/auth/api-key-route-scope';
import { tenantAccessDenial } from '@/lib/auth/tenant-access';
import { isCachedContextStillAuthorized, readMembershipAccess, tenantAccessColumns, toTenantAccessState } from '@/lib/auth/session-authz';
import { checkApiKeyCallQuota } from '@/lib/usage/api-key-quota';
import { requestContext, withRequestId } from '@/lib/tenant/request-context';
import { shareInFlight } from '@/lib/in-flight';
import { withPinnedConnection } from '@/lib/db/request-connection';
import { ModuleRegistry } from '@/lib/modules/registry';
import {
  validateCsrfToken,
  getCsrfTokenFromCookie,
  getCsrfTokenFromHeader,
  needsCsrfValidation
} from '@/lib/auth/csrf';

export interface AuthContext {
  userId: string;
  tenantId: string;
  roleSlug: string;
  permissions: Record<string, boolean>;
  isAdmin: boolean;
  isSuperAdmin: boolean;
  // #1836: epoch-ms of the role's `updated_at` at the time this context was
  // built. Used to detect in-place permission edits (same roleSlug) so the
  // cached context is invalidated immediately instead of after the TTL.
  roleVersion?: number;
  noWorkspace?: boolean;
  user?: {
    id: string;
    email: string;
    full_name: string | null;
    is_super_admin: boolean;
  };
  authMethod?: 'jwt' | 'api_key';
}

async function extractToken(request: NextRequest): Promise<string | null> {
  const auth = request.headers.get('authorization');
  if (auth?.startsWith('Bearer ')) return auth.slice(7);
  try {
    const store = await cookies();
    const val = store.get('nucrm_session')?.value;
    if (val) return val;
  } catch { /* cookies() not available */ }
  return request.cookies.get('nucrm_session')?.value ?? null;
}

/**
 * Demo mode is ONLY allowed in development when explicitly enabled.
 * In production, demo mode is NEVER allowed unless ALLOW_DEMO_MODE is explicitly set.
 */
function isDemoModeAllowed(): boolean {
  return process.env['NODE_ENV'] !== 'production' && process.env['ALLOW_DEMO_MODE'] === 'true';
}

/**
 * Get demo tenant context for unauthenticated access (development only)
 */
async function getDemoContext(): Promise<AuthContext | null> {
  if (!isDemoModeAllowed()) return null;

  try {
    const demoTenant = await db.query.tenants.findFirst({
      where: or(eq(tenants.slug, 'demo'), eq(tenants.name, 'Demo Workspace'))
    });

    if (demoTenant) {
      const demoUser = await db.query.users.findFirst({
        where: eq(users.email, 'demo@nucrm.local')
      });

      return {
        userId: demoUser?.id || 'demo-user',
        tenantId: demoTenant.id,
        roleSlug: 'admin',
        permissions: { all: true },
        isAdmin: true,
        isSuperAdmin: false,
        user: demoUser ? {
          id: demoUser.id,
          email: demoUser.email,
          full_name: demoUser.fullName,
          is_super_admin: demoUser.isSuperAdmin ?? false,
        } : { id: 'demo-user', email: 'demo@nucrm.local', full_name: 'Demo User', is_super_admin: false },
        authMethod: 'jwt',
      };
    }
  } catch (err) {
    console.error('Failed to get demo context:', err);
  }
  return null;
}

/**
 * Require authentication middleware with caching
 *
 * Performs auth check using lightweight SELECT statements without
 * wrapping in a DB transaction. RLS context is set on the main DB
 * connection and applies to subsequent handler queries within the
 * same request.
 */
export async function requireAuth(request: NextRequest): Promise<AuthContext | NextResponse> {
  const requestId = request.headers.get('x-request-id') || requestContext.generateId();

  // #C2 / #2580: CSRF for /api/ mutations is enforced at the edge by proxy.ts.
  // There is deliberately no ambient-credential check here: an earlier revision
  // had one behind `CSRF_ENFORCE_CENTRAL`, which no deployment in this repo set,
  // so it was dead code that let `guard:csrf` claim coverage it did not provide.
  // Routes on paths the proxy passes through early (a `Bearer ak_*` request on
  // an API-key-allowed path, #2579) must call requireCsrf() themselves.
  // needsCsrfValidation() exempts api_key + the webhook/cron/forms/pre-auth
  // allowlist and safe methods (GET/HEAD/OPTIONS); the frontend's apiFetch()
  // (lib/utils.ts) attaches X-CSRF-Token to every same-origin mutation.

  // #1615: pin ONE PoolClient for this scope so setTenantContext() (session GUC)
  // and the subsequent auth/context queries all run on the SAME connection.
  // No-op under PgBouncer. See lib/db/request-connection.ts for the mechanism and
  // the documented scope boundary (the pin covers the auth + setTenantContext
  // path; route-handler data queries that run after requireAuth returns are
  // outside this ALS scope — see request-connection.ts header and DEPLOYMENT.md).
  return withPinnedConnection(() => withRequestId(requestId, async () => {
    const pathname = request.nextUrl?.pathname ?? new URL(request.url).pathname;

    // Try API key auth first
    const apiKeyCtx = await tryApiKeyAuth(request);
    if (apiKeyCtx) {
      // #2215: an `ak_` key resolves to exactly ONE tenant (api_keys.tenant_id,
      // keyHash is unique). A client that also sends X-Tenant-ID is trying to
      // widen the key past its own workspace — reject instead of silently
      // ignoring, so overrides fail loudly at the auth layer on every surface
      // (the v1/v2 gateway catch-alls forward all original headers).
      const claimedTenant = request.headers.get('x-tenant-id');
      if (claimedTenant && claimedTenant !== apiKeyCtx.tenantId) {
        return NextResponse.json(
          { error: 'X-Tenant-ID does not match the tenant bound to this API key' },
          { status: 403 }
        );
      }
      apiKeyCtx.authMethod = 'api_key';
      // Audit 2026-12-30 finding 2: on /api/tenant/* a key is checked against
      // its scopes here, because many tenant routes call only requireAuth.
      const scopeDenied = apiKeyRouteDenial(apiKeyCtx, pathname, request.method);
      if (scopeDenied) return scopeDenied;
      // Findings 3 and 9: a suspended, deleted or expired workspace, or an owner
      // past the 2FA deadline without TOTP, refuses the key.
      const keyAccess = await withUserContext(apiKeyCtx.userId, (tx) => readMembershipAccess(tx, apiKeyCtx.userId, apiKeyCtx.tenantId));
      if (!keyAccess) return NextResponse.json({ error: 'No active workspace' }, { status: 403 });
      const keyBlocked = tenantAccessDenial(toTenantAccessState(keyAccess), pathname, { authMethod: 'api_key', isSuperAdmin: false });
      if (keyBlocked) return keyBlocked;
      await setTenantContext(apiKeyCtx.tenantId, apiKeyCtx.userId);
      const overQuota = await checkApiKeyCallQuota(apiKeyCtx); // #2432: after setTenantContext (RLS); fails open
      if (overQuota) return overQuota;
      requestContext.set(requestId, { ...apiKeyCtx, cachedAt: Date.now() });
      return apiKeyCtx;
    }

    // Fall back to JWT auth
    const token = await extractToken(request);

    // SECURITY: No token = 401. Demo mode is NEVER a fallback for missing auth.
    if (!token) {
      if (isDemoModeAllowed()) {
        const demoCtx = await getDemoContext();
        if (demoCtx) {
          await setTenantContext(demoCtx.tenantId, demoCtx.userId);
          requestContext.set(requestId, { ...demoCtx, cachedAt: Date.now() });
          return demoCtx;
        }
      }
      return NextResponse.json(
        { error: 'Authentication required' },
        { status: 401 }
      );
    }

    const payload = await verifyToken(token);
    if (!payload) {
      return NextResponse.json({ error: 'Invalid or expired token' }, { status: 401 });
    }
    // A tenant requiring 2FA gave this user an enrollment-only session (POST_login).
    const enrollmentBlock = twoFactorEnrollmentGate(payload.scope, pathname);
    if (enrollmentBlock) return enrollmentBlock;

    const tokenHash = await hashToken(token);

    // Use cached context if available
    const cached = await requestContext.getCached(tokenHash);
    if (cached) {
      // #4594/#4593: the re-validation opens a BEGIN … COMMIT transaction on
      // the request's pinned connection. A dashboard mount arrives as ~13
      // overlapping requests carrying the same token, so each would hold its
      // own connection for the same transaction; sharing it collapses them to
      // one (the same context is already shared for minutes via the cache).
      const live = await shareInFlight(`authz:${tokenHash}`, () => isCachedContextStillAuthorized(tokenHash, cached as AuthContext));
      if (live) {
        const blocked = live.access && tenantAccessDenial(live.access, pathname, { authMethod: 'jwt', isSuperAdmin: false });
        if (blocked) return blocked;
        await setTenantContext((cached as AuthContext).tenantId, (cached as AuthContext).userId);
        // Cached sessions must carry the same RLS privilege as fresh ones, or
        // the platform console works on a cache miss and comes back empty on a
        // hit. See the note in the superadmin branch below.
        if ((cached as AuthContext).isSuperAdmin) await setSuperAdminContext();
        requestContext.set(requestId, cached);
        return cached as AuthContext;
      }

      await requestContext.invalidate(tokenHash);
    }

    // Cache miss - fetch from database. The JWT signature already verified
    // above, so payload.userId is a proven identity: scope every read below
    // to it. Without a context the fail-closed RLS policies match zero rows
    // and a perfectly valid session is reported as "Session expired".
    // #4594/#4593: share the load between overlapping requests for the same
    // token so a dashboard mount performs one session transaction, not 13.
    const loaded = await shareInFlight(`session:${tokenHash}`, () => withUserContext(payload.userId, async (tx) => {
      const session = await tx.query.sessions.findFirst({
        where: and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, new Date()))
      });

      if (!session) return null;

      // First check if user is a super admin
      const [userRecord] = await tx.select({
        id: users.id,
        email: users.email,
        fullName: users.fullName,
        isSuperAdmin: users.isSuperAdmin,
        lastTenantId: users.lastTenantId,
      })
      .from(users)
      .where(eq(users.id, payload.userId))
      .limit(1);

      if (!userRecord) return { userRecord: null as null, member: null as null };

      if (userRecord.isSuperAdmin) return { userRecord, member: 'superadmin' as const };

      // Fetch tenant membership for non-super-admin users
      const results = await tx.select({
        id: users.id,
        email: users.email,
        fullName: users.fullName,
        isSuperAdmin: users.isSuperAdmin,
        lastTenantId: users.lastTenantId,
        tenantId: tenantMembers.tenantId,
        roleSlug: tenantMembers.roleSlug,
        permissions: sql`COALESCE(${roles.permissions}, '{}'::jsonb)`,
        roleUpdatedAt: roles.updatedAt,
        ...tenantAccessColumns(),
      })
      .from(users)
      .innerJoin(tenantMembers, and(eq(tenantMembers.userId, users.id), eq(tenantMembers.status, 'active')))
      .innerJoin(tenants, eq(tenants.id, tenantMembers.tenantId))
      .leftJoin(roles, eq(roles.id, tenantMembers.roleId))
      .where(eq(users.id, payload.userId))
      .orderBy(
        desc(sql`(${tenantMembers.tenantId} = ${users.lastTenantId})::int`), 
        asc(tenantMembers.createdAt)
      )
      .limit(1);

      return { userRecord, member: results[0] ?? null };
    }));

    if (!loaded) {
      return NextResponse.json(
        { error: 'Session expired' },
        { status: 401 }
      );
    }

    if (!loaded.userRecord) {
      return NextResponse.json(
        { error: 'User not found' },
        { status: 401 }
      );
    }

    const userRecord = loaded.userRecord;

    // Super admin context — bypass tenant membership lookup
    if (loaded.member === 'superadmin') {
      const ctx: AuthContext = {
        userId: userRecord.id,
        tenantId: userRecord.lastTenantId || NO_TENANT_SENTINEL,
        roleSlug: 'superadmin',
        permissions: { all: true },
        isAdmin: true,
        isSuperAdmin: true,
        noWorkspace: !userRecord.lastTenantId,
      };
      await setTenantContext(ctx.tenantId, ctx.userId);
      // Platform console reads (all tenants, all users, global error log) match
      // zero rows under fail-closed RLS unless this connection carries
      // app.is_super_admin. requireAuth runs inside the connection that
      // withApiRoute pins for the whole request, so this SESSION GUC also
      // reaches the handler's own bare `db` queries; it is reset when that
      // outer scope drains and releases the client.
      await setSuperAdminContext();
      await requestContext.cache(tokenHash, { ...ctx, cachedAt: Date.now() });
      return ctx;
    }

    const userWithMember = loaded.member;

    if (!userWithMember) {
      return NextResponse.json(
        { error: 'No active workspace' },
        { status: 403 }
      );
    }

    const blocked = tenantAccessDenial(toTenantAccessState(userWithMember), pathname, { authMethod: 'jwt', isSuperAdmin: userWithMember.isSuperAdmin === true });
    if (blocked) return blocked;

    // Set RLS tenant context for database-enforced isolation
    await setTenantContext(userWithMember.tenantId, userWithMember.id);

    const perms = (userWithMember.permissions as Record<string, boolean>) ?? {};
    const ctx: AuthContext = {
      userId: userWithMember.id, tenantId: userWithMember.tenantId,
      roleSlug: userWithMember.roleSlug || '', permissions: perms,
      // #1836: stamp the role version so a later in-place permission edit
      // invalidates this cached context immediately.
      roleVersion: userWithMember.roleUpdatedAt ? new Date(userWithMember.roleUpdatedAt).getTime() : 0,
      isAdmin: userWithMember.roleSlug === 'admin' || userWithMember.isSuperAdmin === true,
      isSuperAdmin: userWithMember.isSuperAdmin || false,
      user: {
        id: userWithMember.id,
        email: userWithMember.email,
        full_name: userWithMember.fullName,
        is_super_admin: false,
      },
    };

    await requestContext.cache(tokenHash, { ...ctx, cachedAt: Date.now() });
    requestContext.set(requestId, { ...ctx, cachedAt: Date.now() });

    return ctx;
  }), { lazy: true });
}

export function can(ctx: AuthContext, perm: string): boolean {
  if (ctx.isSuperAdmin || ctx.isAdmin) return true;
  return ctx.permissions['all'] === true || ctx.permissions[perm] === true;
}

export function requirePerm(ctx: AuthContext, perm: string): NextResponse | null {
  if (can(ctx, perm)) {
    return null;
  }
  return NextResponse.json({ error: `Permission denied: ${perm} required` }, { status: 403 });
}

export async function requireModule(ctx: AuthContext, moduleId: string): Promise<NextResponse | null> {
  if (ctx.isSuperAdmin) return null;
  const active = await ModuleRegistry.hasModule(ctx.tenantId, moduleId);
  if (!active) {
    return NextResponse.json({ error: `Module not active: ${moduleId}` }, { status: 403 });
  }
  return null;
}

export async function requireFeature(ctx: AuthContext, moduleId: string, featureKey: string): Promise<NextResponse | null> {
  if (ctx.isSuperAdmin) return null;
  
  // First check if parent module is active
  const modRes = await requireModule(ctx, moduleId);
  if (modRes) return modRes;

  // Then check specific feature toggle
  const hasFeature = await ModuleRegistry.hasFeature(ctx.tenantId, moduleId, featureKey);
  if (!hasFeature) {
    return NextResponse.json({ 
      error: `Specific feature '${featureKey}' is not enabled in the ${moduleId} module.`,
      module: moduleId,
      feature: featureKey
    }, { status: 403 });
  }
  return null;
}

/**
 * CSRF Token Validation Middleware
 *
 * Validates CSRF token for state-changing requests (POST, PUT, PATCH, DELETE)
 * Uses Double Submit Cookie pattern
 */
export function requireCsrf(request: NextRequest): NextResponse | null {
  const method = request.method;
  const path = request.nextUrl.pathname;

  const authMethod = request.headers.get('x-auth-method');

  if (!needsCsrfValidation(method, path, authMethod ?? undefined)) {
    return null;
  }

  const cookieHeader = request.headers.get('cookie');
  const cookieToken = getCsrfTokenFromCookie(cookieHeader);
  const headerToken = getCsrfTokenFromHeader(request.headers);

  if (!validateCsrfToken(cookieToken, headerToken)) {
    return NextResponse.json(
      { error: 'CSRF token missing or invalid. Please refresh the page and try again.' },
      { status: 403 }
    );
  }

  return null;
}
