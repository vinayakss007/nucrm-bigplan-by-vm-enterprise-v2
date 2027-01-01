/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { NextRequest, NextResponse } from 'next/server';
import { apiError, notFound, badRequest } from '@/lib/api-error';
import { requireAuth } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { customPlugins } from '@/drizzle/schema';
import { eq, and, isNull } from 'drizzle-orm';
import { executePluginAction } from '@/lib/plugins/engine';
import type { PluginDefinition, PluginAction, PluginAuthConfig } from '@/lib/plugins/types';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { pluginExecuteBodySchema } from '@/lib/api/schemas/rest-3';
import { withApiRoute } from '@/lib/api/with-api-route';

interface RouteContext {
  params: Promise<{ id: string }>;
}

export const POST = withApiRoute(async (request: NextRequest, context: RouteContext) => {
  try {
    const rateLimited = await rateLimitMutating(request, 'plugins', 'post');
    if (rateLimited) return rateLimited;
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    // #2999: execute runs arbitrary configured actions against external systems
    // with the plugin's stored credentials — admin-only.
    if (!ctx.isAdmin) return NextResponse.json({ error: 'Admin required' }, { status: 403 });

    const { id } = await context.params;
    const parsed = validateBody(pluginExecuteBodySchema, await readJsonBody(request));
    if (parsed instanceof NextResponse) return parsed;
    const actionName = parsed.data.action;
    const params = parsed.data.params ?? {};

    const [plugin] = await db.select()
      .from(customPlugins)
      .where(and(
        eq(customPlugins.id, id),
        eq(customPlugins.tenantId, ctx.tenantId),
        isNull(customPlugins.deletedAt)
      ))
      .limit(1);

    if (!plugin) {
      return notFound('Plugin');
    }

    if (plugin.status === 'disabled') {
      return badRequest('Plugin is disabled');
    }

    const pluginDef: PluginDefinition = {
      id: plugin.id,
      tenantId: plugin.tenantId,
      userId: plugin.userId,
      name: plugin.name,
      description: plugin.description,
      icon: plugin.icon,
      baseUrl: plugin.baseUrl,
      authType: plugin.authType as PluginDefinition['authType'],
      authConfig: plugin.authConfig as PluginAuthConfig,
      customHeaders: (plugin.customHeaders ?? {}) as Record<string, string>,
      actions: (plugin.actions ?? []) as PluginAction[],
      webhookSecret: plugin.webhookSecret,
      status: plugin.status as PluginDefinition['status'],
      lastUsedAt: plugin.lastUsedAt?.toISOString() ?? null,
      lastError: plugin.lastError,
      createdAt: plugin.createdAt.toISOString(),
    };

    const result = await executePluginAction(pluginDef, actionName, params);

    return NextResponse.json(result);
  } catch (err: unknown) {
    return apiError(err);
  }
});
