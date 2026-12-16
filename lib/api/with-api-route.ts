/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Route + Server-Component pinning wrappers for RLS tenant isolation (#1615).
 *
 * WHY THIS EXISTS
 * ---------------
 * The connection-pinning primitive (lib/db/request-connection.ts) makes RLS
 * functional only for the queries that run INSIDE a withPinnedConnection scope.
 * AsyncLocalStorage scopes are strictly lexical, so wrapping only requireAuth()
 * / requireTenantCtx() (whose scopes CLOSE when they return) leaves the route
 * handler's own db queries — the queries #1615 is actually about — running on
 * unpinned pool connections with an empty tenant GUC.
 *
 * withApiRoute() closes that gap: it encloses the ENTIRE handler body (auth +
 * every subsequent db query) in a single withPinnedConnection scope. So
 * requireAuth()'s setTenantContext() AND the handler's later db.select/db.execute
 * calls all share the one pinned connection, and the SESSION-scoped tenant GUC
 * is visible to every query in the request. RLS then blocks a cross-tenant read
 * even when a handler forgets its app-level tenant_id filter — the exact
 * defense-in-depth #1615 requires.
 *
 * NO-OP nowhere: pinning applies behind PgBouncer too (pre-prod uses session
 * pooling, where per-query checkouts would otherwise lose the SESSION-scoped
 * tenant GUC — see lib/db/request-connection.ts).
 *
 * MIGRATION PATH (route handlers)
 * -------------------------------
 * Convert a route from the bare-export form:
 *
 *     export async function GET(request: NextRequest) {
 *       const ctx = await requireAuth(request);
 *       ...db queries...
 *     }
 *
 * to the wrapped form (behavior identical, plus the pin now covers the queries):
 *
 *     export const GET = withApiRoute(async (request) => {
 *       const ctx = await requireAuth(request);
 *       ...db queries...
 *     });
 *
 * Dynamic routes receive Next.js's second context argument (route params); it is
 * passed through unchanged:
 *
 *     export const GET = withApiRoute(async (request, { params }) => { ... });
 *
 * The wrapper preserves the handler's Response/NextResponse return value and
 * propagates thrown errors unchanged.
 */

import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { withPinnedConnection } from '@/lib/db/request-connection';
import { runWithTenantCarrier } from '@/lib/db/tenant-carrier';
import { trackRequestStart, trackRequestEnd } from '@/lib/db/graceful-shutdown';
import { clientErrorFromDbCode, runWithHttpMethod } from '@/lib/api/db-client-error';
import { apiFail } from '@/lib/api/api-envelope';
import { ConcurrencyError, InvalidExpectedUpdatedAtError } from '@/lib/concurrency';
import { metrics } from '@/lib/metrics';

/**
 * Collapse variable path segments (numeric ids, UUIDs) to `[id]` so the
 * Prometheus series count stays bounded by route shape, not by entity count.
 */
function normalizeMetricPath(pathname: string): string {
  return pathname
    .replace(/\/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}(?=\/|$)/g, '/[id]')
    .replace(/\/\d+(?=\/|$)/g, '/[id]');
}

/**
 * True when `err` is pg-pool failing to hand out a connection in time
 * (`DATABASE_CONNECTION_TIMEOUT_MS`). A saturated pool is a capacity event,
 * not an application error: routes that catch their own errors should rethrow
 * this instead of answering 500, so withApiRoute can return 503 + Retry-After
 * (and the error is not filed as a code bug by logError).
 */
export function isPoolSaturationError(err: unknown): boolean {
  return err instanceof Error && /timeout exceeded when trying to connect/i.test(err.message);
}

/**
 * A Next.js App Router route handler: receives the request and an optional
 * context argument (route params for dynamic routes) and returns a Response (or
 * a promise of one). The context type is generic so each wrapped handler keeps
 * its own precise `{ params: ... }` shape (static routes simply omit it).
 */
export type RouteHandler<C = unknown> = (
  request: NextRequest,
  context: C
) => Promise<Response | undefined | void> | Response | undefined | void;

/**
 * Wrap a Next.js route handler so its ENTIRE body runs inside a single
 * per-request pinned connection scope (#1615). This is the sound path for RLS
 * tenant isolation on the default (non-PgBouncer) deploy: the auth check's
 * setTenantContext() and all of the handler's own db queries share one pinned
 * connection, so the tenant GUC is visible to every query and RLS blocks
 * cross-tenant reads even if an app-level filter is missing.
 *
 * - Pins on every deploy path, including behind PgBouncer (session pooling).
 * - Preserves the handler's Response/NextResponse return value.
 * - Passes the request and the optional route-context (params) through
 *   unchanged, so dynamic routes work without modification. The generic `C`
 *   preserves each handler's own params type.
 * - Propagates thrown errors (the pinned client is still released + GUC-reset
 *   in withPinnedConnection's finally block).
 */
export function withApiRoute<C = unknown>(
  handler: RouteHandler<C>
): (request: NextRequest, context: C) => Promise<Response | undefined | void> {
  return async (request: NextRequest, context: C) => {
    // #H3: register this request as in-flight for the duration of the handler
    // so graceful shutdown actually waits for it to finish before draining the
    // pool. Previously trackRequestStart/End were never called in production,
    // making the drain loop a no-op (inFlightCount stayed 0). The counter is
    // decremented in finally so it can never leak on error/early-return.
    trackRequestStart();
    // Record into the in-memory collector so /api/metrics exposes
    // http_requests_total/http_request_duration_ms in production. Before
    // this only the dev middleware called trackRequest(), which made the
    // Grafana 5xx-rate alert permanently dead: nothing in prod emitted the
    // series. Errors count as 500 (the thrown handler becomes a 500 too).
    // Observability must never break the request path, so path/method
    // extraction is fail-safe (route fakes in tests, malformed urls).
    const startedAt = Date.now();
    let metricPath = 'unknown';
    try {
      metricPath = normalizeMetricPath(new URL(String(request.url)).pathname);
    } catch { /* non-URL request (test double) */ }
    const metricMethod = request?.method ?? 'unknown';
    let metricStatus = 500;
    try {
      // PP-027: tenant-carrier scope wraps the pinned connection so the identity
      // requireAuth() proves stays visible to bare db.transaction() calls whatever
      // mode the pooler runs in (no-op cost without PgBouncer; #3404 pins session).
      // #3538: lazy connection pinning defers pool checkout until the first query executes,
      // so unauthenticated requests (401 from requireAuth) never burn a pool connection.
      const response = await runWithHttpMethod(metricMethod, () =>
        runWithTenantCarrier(() =>
          withPinnedConnection(async () => handler(request, context), { lazy: true })
        )
      );
      metricStatus = response instanceof Response ? response.status : 500;
      return response;
    } catch (err) {
      if (err instanceof ConcurrencyError) {
        metricStatus = err.statusCode;
        return NextResponse.json(
          apiFail('CONCURRENCY_CONFLICT', err.message),
          { status: err.statusCode },
        );
      }
      if (err instanceof InvalidExpectedUpdatedAtError) {
        metricStatus = err.statusCode;
        return NextResponse.json(
          apiFail('INVALID_EXPECTED_UPDATED_AT', err.message),
          { status: err.statusCode },
        );
      }

      // #2122: pg-pool checkout timeout means the DB pool is saturated —
      // the request was going to die anyway after burning its queue wait.
      // Answer 503 + Retry-After immediately so clients back off while the
      // pool drains instead of piling on doomed requests.
      if (isPoolSaturationError(err)) {
        metricStatus = 503;
        // #3408 PR-5B: errors the WRAPPER synthesizes use the one canonical
        // envelope. The widget reads body.error.message and the shared clients
        // read { error: { message } }, so this shape is already understood.
        return NextResponse.json(
          apiFail('POOL_SATURATED', 'Service temporarily overloaded, please retry'),
          { status: 503, headers: { 'Retry-After': '2' } }
        );
      }
      const mapped = clientErrorFromDbCode(err, metricMethod);
      if (mapped) {
        metricStatus = mapped.status;
        return NextResponse.json(
          apiFail('DB_CLIENT_ERROR', mapped.message),
          { status: mapped.status }
        );
      }
      throw err;
    } finally {
      metrics.increment('http_requests_total', 1, {
        method: metricMethod,
        path: metricPath,
        status: String(metricStatus),
      });
      metrics.timing('http_request_duration', Date.now() - startedAt, {
        method: metricMethod,
        path: metricPath,
      });
      trackRequestEnd();
    }
  };
}

/**
 * Run a Server Component / server action body inside a single per-request
 * pinned connection scope (#1615). Use this to wrap a page's data-fetch so that
 * requireTenantCtx()'s setTenantContext() and the page's later db queries share
 * one pinned connection.
 *
 * requireTenantCtx() already pins its own body, but the page's queries run after
 * it returns (outside that scope). Wrapping the whole page body with
 * withTenantScope() keeps them all on the pinned connection:
 *
 *     export default async function Page() {
 *       return withTenantScope(async () => {
 *         const ctx = await requireTenantCtx();
 *         ...db queries...
 *         return <View ... />;
 *       });
 *     }
 *
 * Pins on every deploy path, including behind PgBouncer. Preserves the
 * callback's return value and propagates errors (including Next.js
 * redirect()/notFound() control-flow throws).
 */
export async function withTenantScope<T>(fn: () => Promise<T>): Promise<T> {
  // PP-029: count the render as in-flight work. The shutdown drain only knew
  // about `withApiRoute` handlers, so a page that was still holding a DB
  // connection looked like an idle process and the pool closed underneath it.
  // try/finally because redirect() and notFound() throw on purpose.
  trackRequestStart();
  try {
    // PP-027: same carrier scope as withApiRoute, for Server Components that
    // run `db.transaction()` after requireTenantCtx() returns.
    return await runWithTenantCarrier(() => withPinnedConnection(fn));
  } finally {
    trackRequestEnd();
  }
}
