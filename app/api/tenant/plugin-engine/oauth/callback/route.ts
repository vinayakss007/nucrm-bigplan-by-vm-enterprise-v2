/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { customPlugins } from '@/drizzle/schema';
import { and, eq, isNull } from 'drizzle-orm';
import { decryptAuthConfig, encryptAuthConfig } from '@/lib/plugins/crypto';
import type { PluginAuthConfig } from '@/lib/plugins/types';
import { exchangeAuthorizationCode, verifyOAuthState } from '@/lib/plugins/oauth';
import { logError } from '@/lib/errors-server';
import { withApiRoute } from '@/lib/api/with-api-route';
import { runtimeAppUrlEnv } from '@/lib/app-url';

/**
 * OAuth2 authorization-code callback. Verifies the signed state, exchanges the
 * code, stores the tokens in the plugin's encrypted authConfig and sends the
 * browser back to the plugins page with a visible outcome.
 */
export const GET = withApiRoute(async (request: NextRequest) => {
  const base = (runtimeAppUrlEnv() || request.nextUrl.origin).replace(/\/$/, '');
  const back = (query: Record<string, string>) => {
    const url = new URL('/tenant/plugins', base);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
    return NextResponse.redirect(url);
  };

  const params = request.nextUrl.searchParams;
  const providerError = params.get('error');
  if (providerError) return back({ oauth: 'error', reason: providerError.slice(0, 80) });

  const code = params.get('code');
  const state = params.get('state');
  if (!code || !state) return back({ oauth: 'error', reason: 'missing_code' });

  const payload = verifyOAuthState(state);
  if (!payload) return back({ oauth: 'error', reason: 'bad_state' });

  const ctx = await requireAuth(request);
  if (ctx instanceof NextResponse) {
    // Session expired mid-flow: log in, then start the connect again.
    const login = new URL('/auth/login', base);
    login.searchParams.set('next', '/tenant/plugins');
    return NextResponse.redirect(login);
  }
  if (!ctx.isAdmin) return back({ oauth: 'error', reason: 'not_admin' });
  if (ctx.userId !== payload.userId || ctx.tenantId !== payload.tenantId) {
    return back({ oauth: 'error', reason: 'state_mismatch' });
  }

  const [plugin] = await db.select()
    .from(customPlugins)
    .where(and(
      eq(customPlugins.id, payload.pluginId),
      eq(customPlugins.tenantId, ctx.tenantId),
      isNull(customPlugins.deletedAt),
    ))
    .limit(1);
  if (!plugin || typeof plugin.authConfig !== 'string') {
    return back({ oauth: 'error', reason: 'plugin_missing' });
  }

  let config: PluginAuthConfig;
  try {
    config = decryptAuthConfig<PluginAuthConfig>(plugin.authConfig);
  } catch {
    return back({ oauth: 'error', reason: 'config_unreadable' });
  }
  if (config.type !== 'oauth2_authorization_code') {
    return back({ oauth: 'error', reason: 'wrong_auth_type' });
  }

  const redirectUri = `${base}/api/tenant/plugin-engine/oauth/callback`;
  try {
    const tokens = await exchangeAuthorizationCode(config, { code, redirectUri });
    if (!tokens.accessToken) throw new Error('token response carried no access_token');

    const updated = {
      ...config,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresAt: tokens.expiresAt,
    };
    await db.update(customPlugins)
      .set({ authConfig: encryptAuthConfig(updated), status: 'active', lastError: null })
      .where(and(eq(customPlugins.id, plugin.id), eq(customPlugins.tenantId, ctx.tenantId)));

    return back({ oauth: 'connected' });
  } catch (err) {
    const message = `OAuth connect failed: ${err instanceof Error ? err.message : 'unknown error'}`;
    await db.update(customPlugins)
      .set({ lastError: message })
      .where(and(eq(customPlugins.id, plugin.id), eq(customPlugins.tenantId, ctx.tenantId)));
    await logError({ error: err, context: 'plugin OAuth callback token exchange failed' });
    return back({ oauth: 'error', reason: 'token_exchange_failed' });
  }
});
