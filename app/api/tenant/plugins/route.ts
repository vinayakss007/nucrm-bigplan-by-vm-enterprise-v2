/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { NextRequest, NextResponse } from 'next/server';
import { apiError, badRequest } from '@/lib/api-error';
import { requireAuth } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { customPlugins } from '@/drizzle/schema';
import { eq, and, isNull, desc } from 'drizzle-orm';
import type { PluginAction, PluginAuthConfig } from '@/lib/plugins/types';
import { encryptAuthConfig } from '@/lib/plugins/crypto';
import { validateAuthorizationCodeConfig } from '@/lib/plugins/oauth';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { createPluginSchema } from '@/lib/api/schemas/api-c-1';
import { withApiRoute } from '@/lib/api/with-api-route';

export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const plugins = await db.select()
      .from(customPlugins)
      .where(and(eq(customPlugins.tenantId, ctx.tenantId), isNull(customPlugins.deletedAt)))
      .orderBy(desc(customPlugins.createdAt));

    const data = plugins.map((p) => ({
      id: p.id,
      userId: p.userId,
      name: p.name,
      description: p.description,
      icon: p.icon,
      baseUrl: p.baseUrl,
      authType: p.authType,
      actions: p.actions as PluginAction[],
      status: p.status,
      lastUsedAt: p.lastUsedAt?.toISOString() ?? null,
      lastError: p.lastError,
      createdAt: p.createdAt.toISOString(),
    }));

    return NextResponse.json({ data });
  } catch (err: unknown) {
    return apiError(err);
  }
});

export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const rateLimited = await rateLimitMutating(request, 'plugins', 'post');
    if (rateLimited) return rateLimited;
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    // #2999: registering a plugin stores attacker-chosen baseUrl + encrypted
    // credentials that later runs execute — admin-only, like the webhooks twin.
    if (!ctx.isAdmin) return NextResponse.json({ error: 'Admin required' }, { status: 403 });

    const validated = validateBody(createPluginSchema, await readJsonBody(request));
    if (validated instanceof NextResponse) return validated;
    const body = validated.data;
    const { name, baseUrl, authType } = body;

    const actions: PluginAction[] = body.actions ?? [];
    const authConfig: PluginAuthConfig = body.authConfig ?? { type: 'none' };
    if (authConfig.type === 'oauth2_authorization_code') {
      const problem = validateAuthorizationCodeConfig(authConfig);
      if (problem) return badRequest(problem);
    }
    const customHeaders: Record<string, string> = body.customHeaders ?? {};

    // Encrypt authConfig before persisting
    const encryptedAuthConfig = encryptAuthConfig(authConfig);

    const [row] = await db.insert(customPlugins).values({
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      name,
      description: body.description ?? null,
      icon: body.icon ?? null,
      baseUrl,
      authType: authType ?? 'none',
      authConfig: encryptedAuthConfig,
      customHeaders,
      actions,
      webhookSecret: body.webhookSecret ?? null,
      status: 'active',
    }).returning();

    if (!row) {
      return NextResponse.json({ error: 'Failed to create plugin' }, { status: 500 });
    }

    return NextResponse.json({
      data: {
        id: row.id,
        name: row.name,
        baseUrl: row.baseUrl,
        authType: row.authType,
        status: row.status,
        createdAt: row.createdAt.toISOString(),
      },
    }, { status: 201 });
  } catch (err: unknown) {
    return apiError(err);
  }
});
