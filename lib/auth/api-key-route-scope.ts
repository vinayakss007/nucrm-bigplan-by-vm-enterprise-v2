/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Which API-key scope an `/api/tenant/*` request needs (audit 2026-12-30, finding 2).
 *
 * proxy.ts admits `Bearer ak_*` on `/api/tenant/`, and requireAuth() used to hand
 * the key context to the route with no scope check. Routes that call only
 * requireAuth (2FA backup codes, 2FA setup, AI keys, WhatsApp, preferences, ...)
 * therefore accepted any key, so a leaked `leads:read` key could mint the
 * owner's backup codes.
 *
 * The rule, applied in requireAuth for every key on `/api/tenant/*`:
 *  - account-security families are always refused, whatever the scopes;
 *  - leads, contacts, deals, tasks, companies need `<family>:read` for safe
 *    methods and `<family>:write` otherwise;
 *  - `/api/tenant/ai/**` needs `ai:use`;
 *  - everything else is refused for keys (fail closed: a new route family is
 *    not reachable by keys until it is listed here).
 *
 * Session auth is not affected. Paths outside `/api/tenant/` (the /api/v1
 * routes and MCP) keep their own per-route requireApiKeyScope() checks.
 */
import { NextResponse } from 'next/server';
import { hasScope } from '@/lib/auth/api-key';
import { API_KEY_RESOURCES } from '@/lib/auth/api-key-scopes';
import type { AuthContext } from '@/lib/auth/middleware';

const TENANT_PREFIX = '/api/tenant/';
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** First path segments under /api/tenant that a key may never reach. */
export const API_KEY_ACCOUNT_SECURITY_FAMILIES: readonly string[] = [
  '2fa', 'api-keys', 'members', 'invite', 'roles', 'rbac', 'permissions',
  'billing', 'subscriptions', 'plans', 'modules', 'settings-status', 'security',
  'sso', 'oauth-clients', 'user', 'me', 'ai-keys', 'workspace', 'subdomain',
  'branding', 'compliance', 'backup', 'export', 'admin', 'webhooks', 'integrations',
];

export type ApiKeyRouteRule =
  | { kind: 'not_applicable' }
  | { kind: 'scope'; scope: string }
  | { kind: 'denied'; reason: 'account_security' | 'not_key_route' };

/** Pure mapping from (pathname, method) to the rule for an API-key request. */
export function apiKeyRouteRule(pathname: string, method: string): ApiKeyRouteRule {
  if (!pathname.startsWith(TENANT_PREFIX)) return { kind: 'not_applicable' };
  const family = pathname.slice(TENANT_PREFIX.length).split('/')[0] ?? '';
  if (API_KEY_ACCOUNT_SECURITY_FAMILIES.includes(family)) return { kind: 'denied', reason: 'account_security' };
  if ((API_KEY_RESOURCES as readonly string[]).includes(family)) {
    return { kind: 'scope', scope: `${family}:${SAFE_METHODS.has(method.toUpperCase()) ? 'read' : 'write'}` };
  }
  if (family === 'ai') return { kind: 'scope', scope: 'ai:use' };
  return { kind: 'denied', reason: 'not_key_route' };
}

/**
 * Returns a 403 when an API-key context may not call this route, otherwise null.
 * Session contexts always get null.
 */
export function apiKeyRouteDenial(ctx: AuthContext, pathname: string, method: string): NextResponse | null {
  if (ctx.authMethod !== 'api_key') return null;
  const rule = apiKeyRouteRule(pathname, method);
  if (rule.kind === 'not_applicable') return null;
  if (rule.kind === 'scope') {
    if (hasScope(ctx, rule.scope)) return null;
    return NextResponse.json(
      { error: `API key scope required: ${rule.scope}`, code: 'API_KEY_SCOPE_DENIED' },
      { status: 403 },
    );
  }
  return NextResponse.json(
    {
      error: rule.reason === 'account_security'
        ? 'API keys cannot call account-security routes; sign in instead'
        : 'This route is not available to API keys',
      code: 'API_KEY_SCOPE_DENIED',
    },
    { status: 403 },
  );
}
