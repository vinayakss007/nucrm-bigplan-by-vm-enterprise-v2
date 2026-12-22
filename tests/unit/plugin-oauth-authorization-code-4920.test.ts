/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { safeFetch } = vi.hoisted(() => ({ safeFetch: vi.fn() }));
vi.mock('@/lib/security/ssrf', () => ({ safeFetch }));

import {
  buildAuthorizeUrl,
  exchangeAuthorizationCode,
  isAccessTokenFresh,
  refreshAccessToken,
  signOAuthState,
  validateAuthorizationCodeConfig,
  verifyOAuthState,
  type AuthorizationCodeConfig,
} from '@/lib/plugins/oauth';

const CONFIG: AuthorizationCodeConfig = {
  type: 'oauth2_authorization_code',
  clientId: 'client-1',
  clientSecret: 'secret-1',
  authorizeUrl: 'https://provider.example/authorize',
  tokenUrl: 'https://provider.example/token',
  scope: 'read write',
};

beforeEach(() => {
  process.env.ENCRYPTION_KEY = 'a'.repeat(64);
  safeFetch.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

describe('signed OAuth state (#4920)', () => {
  const payload = { pluginId: 'p1', tenantId: 't1', userId: 'u1' };

  it('round-trips the identity it was signed with', () => {
    expect(verifyOAuthState(signOAuthState(payload))).toMatchObject(payload);
  });

  it('rejects a tampered payload', () => {
    const [, signature] = signOAuthState(payload).split('.');
    const forged = Buffer.from(
      JSON.stringify({ ...payload, pluginId: 'p2', exp: 9_999_999_999 })
    ).toString('base64url');
    expect(verifyOAuthState(`${forged}.${signature}`)).toBeNull();
  });

  it('rejects an expired state', () => {
    const state = signOAuthState(payload, Date.now() - 11 * 60 * 1000);
    expect(verifyOAuthState(state)).toBeNull();
  });

  it('rejects garbage', () => {
    expect(verifyOAuthState('nope')).toBeNull();
    expect(verifyOAuthState('a.b')).toBeNull();
  });
});

describe('authorize URL (#4920)', () => {
  it('carries every parameter the provider needs', () => {
    const url = new URL(buildAuthorizeUrl(CONFIG, { redirectUri: 'https://app.example/cb', state: 'st' }));
    expect(url.origin + url.pathname).toBe('https://provider.example/authorize');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('client_id')).toBe('client-1');
    expect(url.searchParams.get('redirect_uri')).toBe('https://app.example/cb');
    expect(url.searchParams.get('state')).toBe('st');
    expect(url.searchParams.get('scope')).toBe('read write');
  });

  it('refuses a non-https authorize URL', () => {
    expect(() =>
      buildAuthorizeUrl({ ...CONFIG, authorizeUrl: 'http://provider.example/a' }, { redirectUri: 'https://app/cb', state: 's' })
    ).toThrow(/https/);
  });
});

const tokenResponse = (body: Record<string, unknown>) =>
  ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) }) as unknown as Response;

describe('token exchange and refresh (#4920)', () => {
  it('exchanges the code with the stored client credentials', async () => {
    safeFetch.mockResolvedValueOnce(tokenResponse({ access_token: 'at', refresh_token: 'rt', expires_in: 3600 }));
    const tokens = await exchangeAuthorizationCode(CONFIG, { code: 'c0de', redirectUri: 'https://app.example/cb' });

    expect(tokens.accessToken).toBe('at');
    expect(tokens.refreshToken).toBe('rt');
    expect(tokens.expiresAt).toBeGreaterThan(Date.now());

    const [url, init] = safeFetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://provider.example/token');
    const body = new URLSearchParams(String(init.body));
    expect(body.get('grant_type')).toBe('authorization_code');
    expect(body.get('code')).toBe('c0de');
    expect(body.get('redirect_uri')).toBe('https://app.example/cb');
    expect(body.get('client_id')).toBe('client-1');
    expect(body.get('client_secret')).toBe('secret-1');
  });

  it('keeps the stored refresh token when the provider does not rotate it', async () => {
    safeFetch.mockResolvedValueOnce(tokenResponse({ access_token: 'at2', expires_in: '120' }));
    const tokens = await refreshAccessToken({ ...CONFIG, refreshToken: 'old-rt' });

    expect(tokens.accessToken).toBe('at2');
    expect(tokens.refreshToken).toBe('old-rt');
    const body = new URLSearchParams(String((safeFetch.mock.calls[0] as [string, RequestInit])[1].body));
    expect(body.get('grant_type')).toBe('refresh_token');
    expect(body.get('refresh_token')).toBe('old-rt');
  });

  it('refuses to refresh without a refresh token', async () => {
    await expect(refreshAccessToken(CONFIG)).rejects.toThrow(/refresh token/i);
  });

  it('surfaces a token-endpoint refusal with its status', async () => {
    safeFetch.mockResolvedValueOnce({ ok: false, status: 400, text: async () => 'invalid_grant' } as unknown as Response);
    await expect(refreshAccessToken({ ...CONFIG, refreshToken: 'rt' })).rejects.toThrow(/400.*invalid_grant/);
  });
});

describe('save-time validation (#4920)', () => {
  it('accepts a complete https config', () => {
    expect(validateAuthorizationCodeConfig(CONFIG)).toBeNull();
  });

  it('names the missing field', () => {
    expect(validateAuthorizationCodeConfig({ ...CONFIG, clientSecret: ' ' })).toMatch(/clientSecret/);
  });

  it('refuses non-https or unparseable endpoints', () => {
    expect(validateAuthorizationCodeConfig({ ...CONFIG, authorizeUrl: 'http://provider.example/a' })).toMatch(/https/);
    expect(validateAuthorizationCodeConfig({ ...CONFIG, tokenUrl: 'not a url' })).toMatch(/valid URL/);
  });
});

describe('token freshness (#4920)', () => {
  it('treats a missing token or one expiring within the skew as stale', () => {
    expect(isAccessTokenFresh(CONFIG)).toBe(false);
    expect(isAccessTokenFresh({ ...CONFIG, accessToken: 'at', expiresAt: Date.now() + 30_000 })).toBe(false);
    expect(isAccessTokenFresh({ ...CONFIG, accessToken: 'at', expiresAt: Date.now() + 10 * 60_000 })).toBe(true);
    // A provider that omits expires_in gets the benefit of the doubt.
    expect(isAccessTokenFresh({ ...CONFIG, accessToken: 'at' })).toBe(true);
  });
});
