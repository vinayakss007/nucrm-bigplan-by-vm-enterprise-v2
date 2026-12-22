/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * OAuth2 authorization-code helpers for the plugin system.
 *
 * The connect flow is stateless on our side: the plugin id, tenant and user
 * ride in a short-lived HMAC-signed `state`, and the provider hands the code
 * back to a fixed callback. Nothing here stores a token by itself; the routes
 * persist the encrypted authConfig.
 */
import { createHmac, timingSafeEqual } from 'crypto';
import { safeFetch } from '@/lib/security/ssrf';
import type { PluginAuthConfig } from './types';

export type AuthorizationCodeConfig = Extract<PluginAuthConfig, { type: 'oauth2_authorization_code' }>;

export interface OAuthStatePayload {
  pluginId: string;
  tenantId: string;
  userId: string;
  /** Expiry, epoch seconds. */
  exp: number;
}

export interface OAuthTokenSet {
  accessToken?: string;
  refreshToken?: string;
  /** Epoch milliseconds. */
  expiresAt?: number;
}

const STATE_TTL_SECONDS = 10 * 60;
const STATE_PREFIX = 'nucrm-plugin-oauth-state:';

function stateSecret(): string {
  const secret = process.env['ENCRYPTION_KEY'];
  if (!secret) throw new Error('ENCRYPTION_KEY is not set');
  return secret;
}

function sign(body: string): string {
  return createHmac('sha256', stateSecret()).update(STATE_PREFIX + body).digest('base64url');
}

/** Sign a state value that expires after ten minutes. */
export function signOAuthState(
  payload: Omit<OAuthStatePayload, 'exp'>,
  now: number = Date.now()
): string {
  const body = Buffer.from(
    JSON.stringify({ ...payload, exp: Math.floor(now / 1000) + STATE_TTL_SECONDS })
  ).toString('base64url');
  return `${body}.${sign(body)}`;
}

/**
 * Verify signature and expiry. Returns null for anything malformed, forged,
 * expired or missing a required identity field.
 */
export function verifyOAuthState(
  state: string,
  now: number = Date.now()
): OAuthStatePayload | null {
  const [body, signature] = state.split('.');
  if (!body || !signature) return null;

  const expected = sign(body);
  const given = Buffer.from(signature);
  const want = Buffer.from(expected);
  if (given.length !== want.length || !timingSafeEqual(given, want)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as OAuthStatePayload;
    if (!parsed.pluginId || !parsed.tenantId || !parsed.userId) return null;
    if (!Number.isFinite(parsed.exp) || parsed.exp * 1000 < now) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Build the provider's authorization URL. `authorizeUrl` is tenant-supplied,
 * so it must be https; the redirect target is ours and fixed.
 */
export function buildAuthorizeUrl(
  config: AuthorizationCodeConfig,
  options: { redirectUri: string; state: string }
): string {
  const url = new URL(config.authorizeUrl);
  if (url.protocol !== 'https:') throw new Error('authorizeUrl must use https');
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', config.clientId);
  url.searchParams.set('redirect_uri', options.redirectUri);
  url.searchParams.set('state', options.state);
  if (config.scope) url.searchParams.set('scope', config.scope);
  return url.toString();
}

/**
 * Validate an authorization-code config before it is stored. Returns a
 * user-facing problem, or null when it is complete and https-only.
 */
export function validateAuthorizationCodeConfig(
  config: AuthorizationCodeConfig
): string | null {
  for (const key of ['clientId', 'clientSecret', 'authorizeUrl', 'tokenUrl'] as const) {
    if (!config[key]?.trim()) return `OAuth2 authorization code requires ${key}`;
  }
  for (const key of ['authorizeUrl', 'tokenUrl'] as const) {
    try {
      if (new URL(config[key]).protocol !== 'https:') return `${key} must use https`;
    } catch {
      return `${key} must be a valid URL`;
    }
  }
  return null;
}

async function tokenRequest(
  config: AuthorizationCodeConfig,
  body: URLSearchParams
): Promise<OAuthTokenSet> {
  const res = await safeFetch(config.tokenUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: body.toString(),
    signal: AbortSignal.timeout(10_000),
  });

  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(
      `Token endpoint returned HTTP ${res.status}${detail ? `: ${detail.slice(0, 300)}` : ''}`
    );
  }

  const data = (await res.json()) as Record<string, unknown>;
  const accessToken = typeof data['access_token'] === 'string' ? data['access_token'] : undefined;
  const refreshToken =
    typeof data['refresh_token'] === 'string' ? data['refresh_token'] : config.refreshToken;
  const expiresIn = Number(data['expires_in']);
  const expiresAt = Number.isFinite(expiresIn) && expiresIn > 0 ? Date.now() + expiresIn * 1000 : undefined;

  return { accessToken, refreshToken, expiresAt };
}

/** Exchange the authorization code for tokens. */
export async function exchangeAuthorizationCode(
  config: AuthorizationCodeConfig,
  options: { code: string; redirectUri: string }
): Promise<OAuthTokenSet> {
  return tokenRequest(
    config,
    new URLSearchParams({
      grant_type: 'authorization_code',
      code: options.code,
      redirect_uri: options.redirectUri,
      client_id: config.clientId,
      client_secret: config.clientSecret,
    })
  );
}

/** Refresh an expired access token. Throws when no refresh token is stored. */
export async function refreshAccessToken(config: AuthorizationCodeConfig): Promise<OAuthTokenSet> {
  if (!config.refreshToken) throw new Error('No refresh token stored');
  return tokenRequest(
    config,
    new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: config.refreshToken,
      client_id: config.clientId,
      client_secret: config.clientSecret,
    })
  );
}

/**
 * True when the stored access token can be used. A provider that omits
 * `expires_in` gets the benefit of the doubt: the token is used until the API
 * answers 401, and the next run refreshes it.
 */
export function isAccessTokenFresh(
  config: AuthorizationCodeConfig,
  skewMs: number = 60_000
): boolean {
  if (!config.accessToken) return false;
  if (!config.expiresAt) return true;
  return Date.now() + skewMs < config.expiresAt;
}
