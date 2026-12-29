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
import { isUuid } from '@/lib/id';
import { decryptAuthConfig } from '@/lib/plugins/crypto';
import type { PluginAuthConfig } from '@/lib/plugins/types';
import { buildAuthorizeUrl, signOAuthState } from '@/lib/plugins/oauth';
import { apiError } from '@/lib/api-error';
import { apiFail } from '@/lib/api/api-envelope';
import { withApiRoute } from '@/lib/api/with-api-route';
import { runtimeAppUrlEnv } from '@/lib/app-url';

/**
 * Start the OAuth2 authorization-code connect flow for a saved plugin.
 * The plugin must already carry client id/secret, authorize URL and token URL.
 */
export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isAdmin) return NextResponse.json(apiFail('FORBIDDEN', 'Admin required'), { status: 403 });

    const pluginId = new URL(request.url).searchParams.get('pluginId');
    if (!pluginId || !isUuid(pluginId)) {
      return NextResponse.json(apiFail('BAD_REQUEST', 'pluginId must be a uuid'), { status: 400 });
    }

    const [plugin] = await db.select()
      .from(customPlugins)
      .where(and(
        eq(customPlugins.id, pluginId),
        eq(customPlugins.tenantId, ctx.tenantId),
        isNull(customPlugins.deletedAt),
      ))
      .limit(1);
    if (!plugin || typeof plugin.authConfig !== 'string') {
      return NextResponse.json(apiFail('NOT_FOUND', 'Plugin not found'), { status: 404 });
    }

    const config = decryptAuthConfig<PluginAuthConfig>(plugin.authConfig);
    if (config.type !== 'oauth2_authorization_code') {
      return NextResponse.json(apiFail('BAD_REQUEST', 'Plugin is not configured for OAuth2 authorization code'), { status: 400 });
    }

    const appUrl = runtimeAppUrlEnv();
    if (!appUrl) {
      return NextResponse.json(apiFail('CONFIG_ERROR', 'NEXT_PUBLIC_APP_URL is not configured'), { status: 500 });
    }

    const redirectUri = `${appUrl.replace(/\/$/, '')}/api/tenant/plugin-engine/oauth/callback`;
    const state = signOAuthState({ pluginId, tenantId: ctx.tenantId, userId: ctx.userId });
    return NextResponse.redirect(buildAuthorizeUrl(config, { redirectUri, state }));
  } catch (err) {
    return apiError(err);
  }
});
