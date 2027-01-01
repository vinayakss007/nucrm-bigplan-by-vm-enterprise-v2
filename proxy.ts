/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Next.js 16 Proxy (formerly middleware.ts).
 *
 * Renamed per the Next.js 16 deprecation: the file convention `middleware.ts`
 * has been renamed to `proxy.ts` and the exported function from `middleware`
 * to `proxy`. Behavior is unchanged.
 *
 * https://nextjs.org/docs/messages/middleware-to-proxy
 */
import { NextRequest, NextResponse } from 'next/server';
import { jwtVerify } from 'jose';
import { getCsrfTokenFromCookie, getCsrfTokenFromHeader, needsCsrfValidation, validateCsrfToken } from '@/lib/auth/csrf';
import { edgeLimiter, getRateLimitHeaders, shouldBypassRateLimit } from '@/lib/rate-limit-edge';
import { getClientIp as gatedClientIp } from '@/lib/client-ip';
import { TWO_FACTOR_SETUP_PATH, twoFactorEnrollmentGate } from '@/lib/auth/two-factor-enrollment';

const JWT_SECRET_ENV = process.env['JWT_SECRET'];
const JWT_SECRET = JWT_SECRET_ENV ? new TextEncoder().encode(JWT_SECRET_ENV) : null;
/**
 * Advertised on every /api/ response so clients can detect the API generation
 * they are talking to (#52). Bump this when the API contract changes shape.
 */
const API_VERSION = '2.0';

const RATE_LIMIT_UNAUTH = 30;
const RATE_LIMIT_AUTH = 120;
// #2117: dashboard polling and UI mutations shared the single 120/min/user
// budget, so an authenticated user's own polling could 429 their writes
// (self-DoS under load). Splits cookie-session traffic into route-class
// buckets: reads get a larger budget, writes keep the original ceiling.
const RATE_LIMIT_READS = 300;
const RATE_LIMIT_API_KEY = 300;
const RATE_LIMIT_WINDOW_MS = 60_000;

function generateRequestId(): string {
  return globalThis.crypto.randomUUID();
}

/**
 * #1992: short-lived verified-JWT cache. HS256 jwtVerify costs ~5-15ms CPU and
 * the proxy runs it on every request (incl. RSC prefetches and every asset-ish
 * path the matcher lets through). Entries live 10s, so a revoked session is
 * rejected at the route layer (requireAuth verifies independently) and at worst
 * passes the proxy gate for 10 extra seconds. Bounded LRU-ish by insertion
 * order so a spoofed-token flood can't grow it unboundedly.
 */
const JWT_CACHE_TTL_MS = 10_000;
const JWT_CACHE_MAX = 1_000;
interface JwtCacheEntry { sub: string; scope?: string; exp: number; cachedAt: number }
const jwtCache = new Map<string, JwtCacheEntry>();

function jwtCacheGet(token: string): JwtCacheEntry | null {
  const hit = jwtCache.get(token);
  if (!hit) return null;
  const now = Date.now();
  if (now - hit.cachedAt > JWT_CACHE_TTL_MS || hit.exp * 1000 <= now) {
    jwtCache.delete(token);
    return null;
  }
  return hit;
}

function jwtCacheSet(token: string, entry: JwtCacheEntry): void {
  if (jwtCache.size >= JWT_CACHE_MAX) {
    const oldest = jwtCache.keys().next().value;
    if (oldest !== undefined) jwtCache.delete(oldest);
  }
  jwtCache.set(token, entry);
}

/**
 * Per-request CSP nonce (#1070). The value must match Next 16's nonce regex
 * /^'nonce-([A-Za-z0-9+/_-]+={0,2})'$/ — 16 random bytes as base64 satisfies
 * it. Next's app-render (get-script-nonce-from-header) reads the INCOMING
 * request `content-security-policy` header, extracts the first script-src
 * nonce, and applies it to all framework/hydration/injected scripts and
 * Next-injected styles. So we must both (a) set the CSP on the FORWARDED
 * request headers and (b) set the same CSP + an x-nonce header on the
 * RESPONSE for the browser.
 *
 * #1992: generated with WebCrypto + btoa instead of Buffer.from(...). The
 * proxy runs in the edge runtime; pulling Node's Buffer into that bundle
 * cost cold-start weight and ran on every page/preflight request.
 */
function generateCspNonce(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

/**
 * Single source of truth for the Content-Security-Policy (#1070). All
 * directives are byte-for-byte equivalent to the prior hardened policy EXCEPT
 * script-src, which now uses a per-request nonce instead of 'unsafe-inline'.
 *
 * style-src is now nonce-based (#1070): inline <style> ELEMENTS must carry the
 * per-request nonce. next/font's injected styles and our first-party branding
 * <style> blocks (components/branding/*, components/shared/branded-header.tsx)
 * already receive it. Per the CSP spec, once style-src carries a nonce the
 * browser IGNORES 'unsafe-inline' for <style> elements — so an injected
 * (un-nonced) <style> XSS payload is blocked, which was the whole point of the
 * directive that previously used a blanket 'unsafe-inline'.
 *
 * style-src-attr RETAINS 'unsafe-inline' by necessity: inline style="..."
 * ATTRIBUTES cannot be nonced/hashed in practice and are unavoidable here
 * (react-hot-toast and React's style={{...}} props emit them). Scoping the
 * exception to style-src-attr keeps those working while <style>/<link>
 * elements stay locked to the nonce. style-src-elem is set explicitly so
 * browsers that split the directives treat elements the same as style-src.
 *
 * In dev, 'unsafe-eval' is added to script-src for React Fast Refresh.
 */
function buildCsp(nonce: string): string {
  const isProd = process.env['NODE_ENV'] === 'production';
  const scriptSrc = isProd
    ? `script-src 'self' 'nonce-${nonce}'`
    : `script-src 'self' 'nonce-${nonce}' 'unsafe-eval'`;
  // React/Turbopack dev injects <style> elements without a nonce. Per CSP3,
  // 'unsafe-inline' is ignored when a nonce is also present, so dev drops the
  // nonce for style elements entirely. Production stays nonce-only and blocks
  // un-nonced style injection. Tests (NODE_ENV=test) keep the prod-shape policy.
  const isDev = process.env['NODE_ENV'] === 'development';
  const styleSrc = isDev
    ? `'self' 'unsafe-inline'`
    : `'self' 'nonce-${nonce}'`;
  // #2331: the client Sentry bundle posts envelopes to the DSN's ingest host.
  // Without it in connect-src every report is silently blocked — we pay for
  // Sentry and receive nothing. Derive the exact origin from the DSN so no
  // wildcard is needed.
  let sentryOrigin = '';
  try {
    const dsn = process.env['NEXT_PUBLIC_SENTRY_DSN'];
    const at = dsn ? dsn.indexOf('@') : -1;
    if (dsn && at !== -1) sentryOrigin = ' ' + new URL(`https://${dsn.slice(at + 1)}`).origin;
  } catch { /* malformed DSN: omit, same as no Sentry */ }
  return [
    "default-src 'self'",
    scriptSrc,
    `style-src ${styleSrc}`,
    `style-src-elem ${styleSrc}`,
    "style-src-attr 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src 'self'${sentryOrigin}`,
    "frame-ancestors 'none'",
    "frame-src 'self'",
    "form-action 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "worker-src 'self' blob:",
  ].join('; ');
}

/**
 * Pass-through that PROPAGATES the request id onto the FORWARDED request headers
 * (observability). The proxy owns the canonical x-request-id (read from the
 * incoming header or freshly generated). requireAuth() reads x-request-id off
 * the request to seed its AsyncLocalStorage scope, and logError() records that
 * same id (error_logs.context.requestId + the Sentry tag). Without forwarding it
 * onto the request here, requireAuth would mint a DIFFERENT id and the proxy's
 * id (emitted only on the response) could never be correlated with the DB error
 * row or the Sentry event. Setting it on the request closes that loop so one id
 * flows: request header → requireAuth ALS → response header → DB/Sentry.
 */
function nextWithRequestId(request: NextRequest, requestId: string): NextResponse {
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-request-id', requestId);
  // The tenant layout uses the pathname to exempt /tenant/trial-expired and
  // /tenant/settings from the trial guard; Next no longer exposes the old
  // x-invoke-path/next-url headers, so forward it explicitly.
  requestHeaders.set('x-pathname', request.nextUrl.pathname);
  return NextResponse.next({ request: { headers: requestHeaders } });
}

/**
 * Layers the per-request nonce CSP onto a page (HTML navigation) request.
 * Sets the CSP on the forwarded REQUEST headers so Next 16 app-render can pick
 * up the nonce, and returns a NextResponse whose response headers carry the
 * same CSP plus x-nonce for browser enforcement. Never called for /api/ paths.
 * Also forwards x-request-id on the request (see nextWithRequestId).
 */
function nextWithCsp(request: NextRequest, requestId: string): NextResponse {
  const nonce = generateCspNonce();
  const csp = buildCsp(nonce);

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('content-security-policy', csp);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('x-request-id', requestId);
  requestHeaders.set('x-pathname', request.nextUrl.pathname);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set('content-security-policy', csp);
  response.headers.set('x-nonce', nonce);
  return response;
}

// Public marketing site — the route group at app/(marketing). These must be
// listed here or anonymous visitors get redirected to /auth/login and the
// website is invisible to everyone who is not already a customer.
// isPublic() matches a path exactly or as a prefix, so '/features' also covers
// '/features/ai', '/solutions' covers every industry page, and so on.
const MARKETING_PATHS = [
  '/features', '/solutions', '/compare', '/pricing', '/modules',
  '/integrations', '/security', '/abetworks', '/contact', '/legal',
];

const PUBLIC_PATHS = [
  ...MARKETING_PATHS,
  '/auth/login', '/auth/signup', '/auth/forgot-password', '/auth/reset-password',
  '/auth/verify-email', '/auth/invite', '/health', '/docs',
  '/api/system/ready',
  '/', '/setup', '/lead-capture', '/test-js', '/auth/login-simple',
  '/portal', '/portal/tickets', '/portal/invoices', '/portal/kb',
  '/api/auth/login', '/api/auth/signup', '/api/auth/logout',
  '/api/auth/forgot-password', '/api/auth/reset-password', '/api/auth/verify-email',
  // #3076: /api/auth/password-reset/{request,confirm} were the #2415 class the
  // sweep missed — a logged-out caller got the edge 401 before the handler ran.
  '/api/auth/password-reset',
  '/api/auth/resend-verification', '/api/auth/accept-invite', '/api/auth/invite-details',
  '/api/auth/2fa/setup', '/api/auth/2fa/verify', '/api/auth/2fa/disable',
  '/api/auth/csrf-token', '/api/auth/sso',
  '/api/forms/submit', '/api/leads/public',
  '/api/webhooks/stripe', '/api/webhooks/resend', '/api/webhooks/whatsapp', '/api/webhooks/inbound',
  // Same #2415 class, found by sweeping every handler that authenticates something
  // other than a user session: these six verify a client secret, a provider HMAC
  // or a per-plugin webhook secret, so demanding a JWT first meant no caller could
  // ever reach them (measured: 401 {"error":"Authentication required"} from the
  // middleware, handler never run). razorpay/payu/telegram/plugins each verify
  // before touching money or rows and fail closed with no secret configured; the
  // two OAuth routes compare client_secret with timingSafeEqual and self-limit.
  // /api/tenant/visitors/track was the seventh hit and stays closed: it has no
  // credential and no limiter, so publishing it would be an unbounded anonymous
  // write. Pinned by tests/unit/proxy.test.ts.
  '/api/webhooks/razorpay', '/api/webhooks/payu', '/api/webhooks/telegram/bot', '/api/webhooks/twilio',
  '/api/tenant/plugins/webhook', '/api/tenant/chat/widget',
  '/api/auth/oauth/token', '/api/auth/oauth/revoke', '/api/scim', // #4497: SCIM bearer (<tenant>:<expiry>:<hmac>, lib/scim) is not a JWT/ak_ key and the route self-verifies it timing-safe, so the edge must not 401 it first
  '/api/health', '/api/track/click', '/api/track/open', '/api/track/event', '/api/unsubscribe',
  '/api/keepalive', '/api/test-email', '/api/cron', '/api/metrics', '/api/embed', '/api/emergency',
  '/api/flags', '/api/openapi',
  '/api/setup/check', '/api/setup/create-admin', '/api/setup/status',
  '/api/public/tickets', '/api/public/invoices', '/api/public/kb', '/api/public/offers',
  '/api/public/quotes', '/api/public/templates',
  // Uploaded logo/favicon images are referenced by public portal/form/sign pages.
  '/api/public/branding',
  // Public booking pages (#4628): the slug is the only credential, same class
  // as offers/sign. The page and its two APIs must be reachable with no session.
  '/api/public/booking', '/book',
  // E-signature and CSAT links are opened from an email by someone with no
  // session at all: the 192-bit URL token is the only credential, so the edge
  // must not demand a JWT they cannot have (#2415 — absent from this list,
  // every anonymous GET/POST to them was 401'd before reaching the handler).
  '/api/public/sign', '/api/public/csat',
  // Customer-portal login mints the httpOnly session cookie — it must be
  // reachable without an existing session (#1982 portal-auth hardening).
  '/api/tenant/portal/login', '/api/tenant/portal/logout',
  '/sw.js', '/manifest.json', '/robots.txt', '/sitemap.xml',
];

const PUBLIC_PREFIXES = ['/_next', '/favicon', '/images', '/static', '/icons', '/api/v2', '/fonts', '/sounds', '/videos', '/api/tenant/forms/public', '/forms/public', '/p/offers', '/p/sign'];

/**
 * #2313: single source of truth for the post-login landing path. Matches what
 * the login form navigates to (app/auth/login/login-form.tsx) and what the
 * removed-onboarding shortcut below already used. Used by the authenticated
 * `/login` alias redirect so the two sites cannot drift.
 */
const AUTHENTICATED_HOME_PATH = '/tenant/dashboard';

/**
 * #2215: surfaces that legitimately consume `ak_` API keys. The gateway
 * catch-alls (/api/v1/*, /api/v2/*) and the internal tenant API they proxy to
 * (/api/tenant/*) are the only code paths that call tryApiKeyAuth()/
 * resolveGatewayTenant(). Everywhere else a Bearer `ak_*` is a failed
 * credential, not a pass-through ticket.
 */
const API_KEY_ALLOWED_PREFIXES = ['/api/v1/', '/api/v2/', '/api/tenant/'];
/**
 * #2215: login-adjacent routes are NEVER API-key surfaces, even under the
 * allowed prefixes. An `ak_` Bearer here used to skip JWT verification, CSRF
 * and edge rate limiting outright, which made the deprecated v1 login
 * anonymously brute-forceable with a junk `Bearer ak_x` header.
 */
const API_KEY_DENIED_PREFIXES = ['/api/v1/auth', '/api/v2/auth', '/api/tenant/portal/login'];

function isApiKeyAllowedPath(pathname: string): boolean {
  if (API_KEY_DENIED_PREFIXES.some(p => pathname === p || pathname.startsWith(p + '/'))) return false;
  return API_KEY_ALLOWED_PREFIXES.some(p => pathname.startsWith(p));
}

// #1992: exact matches hit a Set first so the common public routes
// (/api/health, /auth/login, ...) skip the ~70-entry linear scan.
const PUBLIC_PATH_SET = new Set(PUBLIC_PATHS);

const ALLOWED_ORIGINS = (process.env['ALLOWED_ORIGINS'] || 'http://localhost:3000').split(',').map(s => s.trim());
if (ALLOWED_ORIGINS.includes('*') && process.env['NODE_ENV'] === 'production') {
  throw new Error('FATAL: ALLOWED_ORIGINS=* in production. CORS is wide-open. Set specific origins.');
}

// #1992: O(1) exact-match fast path; prefix fallback keeps original semantics.
function isPublic(pathname: string): boolean {
  if (PUBLIC_PATH_SET.has(pathname)) return true;
  if (PUBLIC_PATHS.some(p => pathname.startsWith(p + '/'))) return true;
  return PUBLIC_PREFIXES.some(p => pathname === p || pathname.startsWith(p + '/'));
}

/**
 * Headers attached to API responses that are built by hand (429/401/403/500),
 * which bypass setCORS. `x-request-id` is generated by the proxy when the
 * caller does not supply one.
 */
function apiErrorHeaders(requestId: string, extra: Record<string, string> = {}): Record<string, string> {
  return { 'x-request-id': requestId, 'X-API-Version': API_VERSION, ...extra };
}

function setCORS(response: NextResponse, origin: string | null, pathname: string): void {
  if (!pathname.startsWith('/api/')) return;

  // Every /api/ response passes through here, which makes this the one place
  // the version header has to be set for the pass-through paths.
  response.headers.set('X-API-Version', API_VERSION);
  const allowed = origin && ALLOWED_ORIGINS.some(ao => {
    if (ao === '*' && process.env['NODE_ENV'] !== 'production') return true;
    if (ao.startsWith('*.')) return origin.endsWith(ao.slice(1));
    return ao === origin;
  });
  if (allowed && origin) {
    response.headers.set('Access-Control-Allow-Origin', origin);
    response.headers.set('Access-Control-Allow-Credentials', 'true');
  }
  response.headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS, PATCH');
  response.headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-CSRF-Token, X-Requested-With, x-cron-secret, x-auth-method');
  response.headers.set('Vary', 'Origin');
}

function applyRateLimitHeaders(response: NextResponse, result: { allowed: boolean; remaining: number; reset: number; limit: number }): void {
  const headers = getRateLimitHeaders(result);
  for (const [k, v] of Object.entries(headers)) {
    if (!(k === 'Retry-After' && result.allowed)) response.headers.set(k, v); // #5334: a route's own 429 Retry-After must survive
  }
}

// #2219: the old local version trusted the raw first `x-forwarded-for` entry.
// nginx APPENDS to XFF (`$proxy_add_x_forwarded_for`), so that entry is
// attacker-controlled and rotating it nullified the rl:pub/rl:csrf limits.
// Delegate to the central TRUST_PROXY-gated helper (#1249).
function getClientIp(request: NextRequest): string {
  return gatedClientIp(request);
}

function buildRateLimitResponse(requestId: string, result: { allowed: boolean; remaining: number; reset: number; limit: number }, origin: string | null): NextResponse {
  const headers: Record<string, string> = apiErrorHeaders(requestId, getRateLimitHeaders(result));
  if (origin) {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  return NextResponse.json(
    { error: 'Too many requests. Please try again later.' },
    { status: 429, headers }
  );
}

function isApiRequest(pathname: string): boolean {
  return pathname.startsWith('/api/');
}

/**
 * Next's client-router prefetches (soft navigations, <Link> hover) ask for the
 * RSC *flight payload*, not HTML — no <script>/<style> tags ship in that
 * response, so building the per-request CSP + nonce for them is pure waste
 * (#1992: the proxy ran the full CSP pipeline on every prefetch). Let those
 * requests take the cheap pass-through; the real document navigation that
 * follows still gets the full CSP treatment from nextWithCsp.
 */
function isRscPrefetch(request: NextRequest): boolean {
  return request.headers.get('rsc') === 'true' || request.nextUrl.searchParams.has('_rsc');
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const origin = request.headers.get('origin');

  let requestId = request.headers.get('x-request-id');
  if (!requestId) requestId = generateRequestId();

  // CORS preflight
  if (request.method === 'OPTIONS') {
    const response = new NextResponse(null, { status: 204 });
    response.headers.set('x-request-id', requestId);
    setCORS(response, origin, pathname);
    if (origin && ALLOWED_ORIGINS.some(ao => ao === '*' || ao === origin)) {
      response.headers.set('Access-Control-Max-Age', '86400');
    }
    return response;
  }

  // Post-signup onboarding wizard removed: signup already provisions the
  // workspace, pipeline and default modules, so any visit to
  // /tenant/onboarding goes straight to the dashboard. Enforced here (not
  // just in the page component) so it holds even while streaming.
  if (pathname === '/tenant/onboarding' || pathname.startsWith('/tenant/onboarding/')) {
    const url = request.nextUrl.clone();
    url.pathname = AUTHENTICATED_HOME_PATH;
    const redirect = NextResponse.redirect(url);
    redirect.headers.set('x-request-id', requestId);
    return redirect;
  }

  // Returning to the console while impersonating hands the browser its own
  // parked session back. Closing the tab cannot run the stop endpoint; the next
  // console visit can, and the impersonated tenant session must not outlive it
  // (otherwise the superadmin comes back to a CRM that is not theirs). The
  // parked cookie is cleared in the same response, so this cannot loop.
  if (pathname.startsWith('/superadmin') && request.method === 'GET') {
    const parked = request.cookies.get('nucrm_impersonation')?.value;
    if (parked) {
      const restore = NextResponse.redirect(new URL(request.url));
      restore.headers.set('x-request-id', requestId);
      restore.cookies.set('nucrm_session', parked, {
        httpOnly: true,
        sameSite: 'strict',
        path: '/',
        secure: (request.headers.get('x-forwarded-proto') ?? new URL(request.url).protocol.replace(':', '')) === 'https',
        maxAge: 24 * 60 * 60,
      });
      restore.cookies.delete('nucrm_impersonation');
      return restore;
    }
  }

  // Public API routes: apply rate limiting or pass through
  if (isApiRequest(pathname) && isPublic(pathname)) {
    if (shouldBypassRateLimit(pathname)) {
      // Bypass rate limiting (webhooks, health, metrics)
      const response = nextWithRequestId(request, requestId);
      response.headers.set('x-request-id', requestId);
      setCORS(response, origin, pathname);
      return response;
    }
    // Tighter rate limit for CSRF token endpoint (5 req/min)
    if (pathname === '/api/auth/csrf-token') {
      const ip = getClientIp(request);
      const result = edgeLimiter.check(`rl:csrf:${ip}`, 5, RATE_LIMIT_WINDOW_MS);
      if (!result.allowed) {
        return buildRateLimitResponse(requestId, result, origin);
      }
      const response = nextWithRequestId(request, requestId);
      response.headers.set('x-request-id', requestId);
      setCORS(response, origin, pathname);
      applyRateLimitHeaders(response, result);
      return response;
    }
    // IP-based rate limiting for public API routes
    const ip = getClientIp(request);
    const result = edgeLimiter.check(`rl:pub:${ip}`, RATE_LIMIT_UNAUTH, RATE_LIMIT_WINDOW_MS);
    if (!result.allowed) {
      return buildRateLimitResponse(requestId, result, origin);
    }
    const response = nextWithRequestId(request, requestId);
    response.headers.set('x-request-id', requestId);
    setCORS(response, origin, pathname);
    applyRateLimitHeaders(response, result);
    return response;
  }

  // Non-API public paths pass through with CORS.
  // Layer the per-request nonce CSP onto HTML page navigations (#1070); API
  // paths never reach here so the page CSP never lands on /api/ responses.
  if (!isApiRequest(pathname) && isPublic(pathname)) {
    const response = isRscPrefetch(request) ? nextWithRequestId(request, requestId) : nextWithCsp(request, requestId);
    response.headers.set('x-request-id', requestId);
    setCORS(response, origin, pathname);
    return response;
  }

  // Non-API protected pages require auth redirect (handled below)
  // API protected routes need auth + rate limiting (handled below)

  // Auth check for protected paths
  if (!JWT_SECRET) {
    console.error('[PROXY] JWT_SECRET not configured — rejecting all requests');
    return new NextResponse(JSON.stringify({ error: 'Server configuration error' }), {
      status: 500,
      headers: apiErrorHeaders(requestId, { 'content-type': 'application/json' }),
    });
  }

  const cookieTokenRaw = request.cookies.get('nucrm_session')?.value;
  const authHeader = request.headers.get('authorization');
  const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null;

  // #2215: `ak_` values are API-key bearer credentials only — they were never
  // valid session cookies, and must not enter the JWT path from either source.
  const cookieToken = cookieTokenRaw && !cookieTokenRaw.startsWith('ak_') ? cookieTokenRaw : null;

  // #2215: the ak_* pass-through is NO LONGER unconditional. It used to skip
  // JWT verification, CSRF and edge rate limiting on EVERY path, which turned
  // every protected route — including the deprecated, auth-adjacent
  // POST /api/v1/auth/login — into an anonymously brute-forceable endpoint for
  // anyone shipping a junk `Bearer ak_x` header ("API keys are not JWTs" was
  // true, but it was also the only pre-handler auth check the bypass had).
  // Keys are now only passed through on the data-API surfaces that actually
  // consume them (never /api/v1/auth*, /api/v2/auth*, portal login), and even
  // there they get an IP-keyed edge budget so an unvalidated junk key cannot
  // flood the origin. Key validity itself is still checked by tryApiKeyAuth()
  // in the route layer — the edge cannot do DB lookups.
  //
  // #2579: and the pass-through does not apply when the request also carries a
  // session cookie. `requireAuth()` tries the key first and, on a key that is not
  // in `api_keys`, falls through to `extractToken()` — which prefers
  // `nucrm_session` (`lib/auth/middleware.ts:225` then `:262`). So a junk bearer
  // alongside a live cookie was not an API-key request at all: it was a
  // cookie-authenticated mutation that left this file having never met the CSRF
  // check below. Anything running on the site's own origin (stored XSS, a pasted
  // bookmarklet) or on an origin in `ALLOWED_ORIGINS` — the only origins whose
  // cross-site `Authorization` header survives preflight — could then write to any
  // `/api/tenant/*` route as the logged-in admin. A genuine API-key client sends a
  // bearer and no cookie, so it keeps the early pass-through and its `api_key`
  // rate-limit bucket unchanged. The invariant to preserve here: **the edge may
  // skip CSRF only for a credential the edge can see is not ambient.**
  if (bearerToken?.startsWith('ak_') && isApiRequest(pathname) && !cookieToken) {
    if (!isApiKeyAllowedPath(pathname)) {
      return NextResponse.json(
        { error: 'API keys are only accepted on /api/v1, /api/v2 and /api/tenant data routes' },
        { status: 401, headers: apiErrorHeaders(requestId) }
      );
    }
    if (!shouldBypassRateLimit(pathname)) {
      const ip = getClientIp(request);
      const result = edgeLimiter.check(`rl:apikey-edge:${ip}`, RATE_LIMIT_API_KEY, RATE_LIMIT_WINDOW_MS);
      if (!result.allowed) {
        return buildRateLimitResponse(requestId, result, origin);
      }
      const response = nextWithRequestId(request, requestId);
      response.headers.set('x-request-id', requestId);
      setCORS(response, origin, pathname);
      applyRateLimitHeaders(response, result);
      return response;
    }
    const response = nextWithRequestId(request, requestId);
    response.headers.set('x-request-id', requestId);
    setCORS(response, origin, pathname);
    return response;
  }

  const token = cookieToken || (isApiRequest(pathname) ? bearerToken : null);

  if (!token) {
    if (isApiRequest(pathname)) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401, headers: apiErrorHeaders(requestId) });
    }
    const url = new URL('/auth/login', request.url);
    url.searchParams.set('callbackUrl', pathname);
    const redirect = NextResponse.redirect(url);
    redirect.headers.set('x-request-id', requestId);
    return redirect;
  }

  // #2215: the old second `token.startsWith('ak_')` pass-through lived here.
  // After the gated branch above, `token` can no longer be an API key (cookie
  // ak_ values are sanitized away and bearer ak_ values are handled or
  // rejected), so it has been removed — an `ak_` value reaching jwtVerify here
  // correctly fails with 401 instead of buying an unthrottled edge bypass.

  try {
    let sub: string;
    let scope: string | undefined;
    const cachedJwt = jwtCacheGet(token);
    if (cachedJwt) {
      sub = cachedJwt.sub;
      scope = cachedJwt.scope;
    } else {
      const { payload } = await jwtVerify(token, JWT_SECRET);
      if (!payload.sub) throw new Error('Invalid token');
      sub = payload.sub;
      scope = payload['scope'] === undefined ? undefined : String(payload['scope']);
      jwtCacheSet(token, {
        sub,
        scope,
        exp: typeof payload.exp === 'number' ? payload.exp : Math.floor(Date.now() / 1000) + 60,
        cachedAt: Date.now(),
      });
    }

    // Tenant "2FA required" policy: POST_login gave a user without TOTP a
    // session scoped to enrollment. It reaches only the setup page and the
    // enrollment APIs; pages redirect to setup, APIs answer 403. requireAuth
    // repeats the API check for routes this proxy treats as public.
    const enrollmentBlock = twoFactorEnrollmentGate(scope, pathname);
    if (enrollmentBlock) {
      if (isApiRequest(pathname)) {
        for (const [k, v] of Object.entries(apiErrorHeaders(requestId))) enrollmentBlock.headers.set(k, v);
        return enrollmentBlock;
      }
      const redirect = NextResponse.redirect(new URL(TWO_FACTOR_SETUP_PATH, request.url));
      redirect.headers.set('x-request-id', requestId);
      return redirect;
    }

    // CSRF protection for state-changing API requests
    if (isApiRequest(pathname)) {
      // #2579: `x-auth-method` is set by the caller, and its only consequence
      // here is that CSRF is skipped. That is unsound the moment the request
      // carries the ambient cookie it would then be allowed to mutate with, so the
      // header is only consulted when there is no session cookie to protect — a
      // caller cannot volunteer its way out of the check that exists for it.
      // Nothing first-party sends this header (`app/`, `lib/`, `postman/` and
      // `scripts/` contain no writer of it; only this file and `requireCsrf()`
      // read it), so honouring it for cookie requests was pure attack surface.
      const authMethod = cookieToken ? undefined : (request.headers.get('x-auth-method') || undefined);
      if (needsCsrfValidation(request.method, pathname, authMethod)) {
        const cookieCsrf = getCsrfTokenFromCookie(request.headers.get('cookie') || null);
        const headerCsrf = getCsrfTokenFromHeader(request.headers);
        if (!validateCsrfToken(cookieCsrf, headerCsrf)) {
          return NextResponse.json({ error: 'CSRF token missing or invalid. Please refresh the page and try again.' }, { status: 403, headers: apiErrorHeaders(requestId) });
        }
      }

      // Authenticated API rate limiting (by user)
      if (!shouldBypassRateLimit(pathname)) {
        const userId = sub;
        const isApiKey = authHeader?.startsWith('Bearer ') && token !== cookieToken && !cookieToken;
        const isRead = request.method === 'GET' || request.method === 'HEAD';
        const max = isApiKey ? RATE_LIMIT_API_KEY : isRead ? RATE_LIMIT_READS : RATE_LIMIT_AUTH;
        const key = isApiKey
          ? `rl:apikey:${userId}`
          : `rl:user:${userId}:${isRead ? 'read' : 'write'}`;
        const result = edgeLimiter.check(key, max, RATE_LIMIT_WINDOW_MS);
        if (!result.allowed) {
          return buildRateLimitResponse(requestId, result, origin);
        }
        const response = nextWithRequestId(request, requestId);
        response.headers.set('x-request-id', requestId);
        setCORS(response, origin, pathname);
        applyRateLimitHeaders(response, result);
        return response;
      }
    }

    // #2313: `/login` is a commonly bookmarked legacy alias with NO route
    // behind it (the real page is /auth/login). Anonymous visitors already
    // get the preserved 307 → /auth/login?callbackUrl=%2Flogin from the
    // no-token branch above; a valid session used to fall through to the
    // router and hard-404. Resolve the alias for BOTH states: signed-in
    // visitors go to the post-login landing instead of a dead route.
    if (pathname === '/login') {
      const redirect = NextResponse.redirect(new URL(AUTHENTICATED_HOME_PATH, request.url));
      redirect.headers.set('x-request-id', requestId);
      return redirect;
    }

    // Authenticated pass-through. For HTML page navigations, layer the
    // per-request nonce CSP (#1070); API responses and RSC flight-payload
    // prefetches (#1992) keep the plain pass-through so the page CSP never
    // lands on /api/ and nonce work is skipped for prefetch storms.
    const response = isApiRequest(pathname) || isRscPrefetch(request)
      ? nextWithRequestId(request, requestId)
      : nextWithCsp(request, requestId);
    response.headers.set('x-request-id', requestId);
    setCORS(response, origin, pathname);
    return response;
  } catch {
    if (isApiRequest(pathname)) {
      return NextResponse.json({ error: 'Invalid or expired token' }, { status: 401, headers: apiErrorHeaders(requestId) });
    }
    const redirect = NextResponse.redirect(new URL('/auth/login', request.url));
    redirect.headers.set('x-request-id', requestId);
    return redirect;
  }
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|sw\\.js|manifest\\.json|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|css|js|woff2?|ttf|eot)$).*)',
  ],
};
