/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError, notFound, badRequest } from '@/lib/api-error';
import { requireAuth } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { customPlugins } from '@/drizzle/schema';
import { eq, and, isNull } from 'drizzle-orm';
import type { PluginAuthType, PluginAction, PluginAuthConfig } from '@/lib/plugins/types';
import { encryptAuthConfig, decryptAuthConfig, redactAuthConfig } from '@/lib/plugins/crypto';
import { validateAuthorizationCodeConfig } from '@/lib/plugins/oauth';
import { concurrencyGuard } from '@/lib/api/concurrency';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { pluginUpdateBodySchema } from '@/lib/api/schemas/rest-3';
import { withApiRoute } from '@/lib/api/with-api-route';

const VALID_AUTH_TYPES: PluginAuthType[] = ['bearer', 'basic', 'api_key_header', 'api_key_query', 'oauth2_client_credentials', 'oauth2_authorization_code', 'none'];
const VALID_STATUSES = ['active', 'disabled'] as const;

interface RouteContext {
  params: Promise<{ id: string }>;
}

export const GET = withApiRoute(async (request: NextRequest, context: RouteContext) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const { id } = await context.params;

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

    // Decrypt authConfig and redact sensitive values for the response
    let safeAuthConfig: unknown;
    if (typeof plugin.authConfig === 'string') {
      try {
        const decrypted = decryptAuthConfig(plugin.authConfig);
        safeAuthConfig = redactAuthConfig(decrypted);
      } catch {
        safeAuthConfig = { type: 'none' };
      }
    } else {
      safeAuthConfig = redactAuthConfig(plugin.authConfig);
    }

    return NextResponse.json({
      data: {
        id: plugin.id,
        userId: plugin.userId,
        name: plugin.name,
        description: plugin.description,
        icon: plugin.icon,
        baseUrl: plugin.baseUrl,
        authType: plugin.authType,
        authConfig: safeAuthConfig,
        customHeaders: plugin.customHeaders,
        actions: plugin.actions as PluginAction[],
        webhookSecret: plugin.webhookSecret ? '****' : null,
        status: plugin.status,
        lastUsedAt: plugin.lastUsedAt?.toISOString() ?? null,
        lastError: plugin.lastError,
        createdAt: plugin.createdAt.toISOString(),
      },
    });
  } catch (err: unknown) {
    return apiError(err);
  }
});

export const PATCH = withApiRoute(async (request: NextRequest, context: RouteContext) => {
  try {
  const limited = await rateLimitMutating(request, 'plugins', 'patch');
  if (limited) return limited;
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    // #2999: PATCH can rewrite baseUrl/authConfig of a plugin that execute runs — admin-only.
    if (!ctx.isAdmin) return NextResponse.json({ error: 'Admin required' }, { status: 403 });

    const { id } = await context.params;
    const parsed = validateBody(pluginUpdateBodySchema, await readJsonBody(request));
    if (parsed instanceof NextResponse) return parsed;
    const body: Record<string, unknown> = parsed.data;

    // Build update object
    const updates: Record<string, unknown> = {};

    if (body['name'] !== undefined) updates['name'] = body['name'];
    if (body['description'] !== undefined) updates['description'] = body['description'];
    if (body['icon'] !== undefined) updates['icon'] = body['icon'];
    if (body['baseUrl'] !== undefined) {
      try {
        new URL(body['baseUrl'] as string);
      } catch {
        return badRequest('baseUrl must be a valid URL');
      }
      updates['baseUrl'] = body['baseUrl'];
    }
    if (body['authType'] !== undefined) {
      const authType = body['authType'] as string;
      if (!VALID_AUTH_TYPES.includes(authType as PluginAuthType)) {
        return badRequest(`Invalid authType. Must be one of: ${VALID_AUTH_TYPES.join(', ')}`);
      }
      updates['authType'] = authType as PluginAuthType;
    }
    if (body['authConfig'] !== undefined) {
      const incoming = body['authConfig'] as PluginAuthConfig;
      if (incoming.type === 'oauth2_authorization_code') {
        const problem = validateAuthorizationCodeConfig(incoming);
        if (problem) return badRequest(problem);
      }
      // Encrypt authConfig before storing
      updates['authConfig'] = encryptAuthConfig(incoming);
    }
    if (body['customHeaders'] !== undefined) updates['customHeaders'] = body['customHeaders'];
    if (body['actions'] !== undefined) updates['actions'] = body['actions'] as PluginAction[];
    if (body['webhookSecret'] !== undefined) updates['webhookSecret'] = body['webhookSecret'];
    if (body['status'] !== undefined) {
      const status = body['status'] as string;
      if (!(VALID_STATUSES as readonly string[]).includes(status)) {
        return badRequest(`Invalid status. Must be one of: ${VALID_STATUSES.join(', ')}`);
      }
      updates['status'] = status;
    }

    const expectedUpdatedAt = body['expectedUpdatedAt'] ? new Date(body['expectedUpdatedAt'] as string) : null;
    const guard = await concurrencyGuard(db, customPlugins, id, ctx.tenantId, expectedUpdatedAt);
    if (guard) return guard;

    updates['updatedAt'] = new Date();

    const [updated] = await db.update(customPlugins)
      .set(updates)
      .where(and(
        eq(customPlugins.id, id),
        eq(customPlugins.tenantId, ctx.tenantId),
        isNull(customPlugins.deletedAt)
      ))
      .returning();

    if (!updated) {
      return notFound('Plugin');
    }

    return NextResponse.json({ success: true, data: { id: updated.id, name: updated.name, status: updated.status } });
  } catch (err: unknown) {
    return apiError(err);
  }
});

export const DELETE = withApiRoute(async (request: NextRequest, context: RouteContext) => {
  try {
  const limited = await rateLimitMutating(request, 'plugins', 'delete');
  if (limited) return limited;
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    // #2999: deleting a tenant's integration is admin-only.
    if (!ctx.isAdmin) return NextResponse.json({ error: 'Admin required' }, { status: 403 });

    const { id } = await context.params;

    // Soft delete
    const [deleted] = await db.update(customPlugins)
      .set({ deletedAt: new Date() })
      .where(and(
        eq(customPlugins.id, id),
        eq(customPlugins.tenantId, ctx.tenantId),
        isNull(customPlugins.deletedAt)
      ))
      .returning();

    if (!deleted) {
      return notFound('Plugin');
    }

    return NextResponse.json({ success: true });
  } catch (err: unknown) {
    return apiError(err);
  }
});
