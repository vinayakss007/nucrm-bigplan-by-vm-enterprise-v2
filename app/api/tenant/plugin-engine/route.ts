/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { requireAuth, requireCsrf, requirePerm } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { integrations } from '@/drizzle/schema';
import { eq, and, isNull } from 'drizzle-orm';
import { getAllProviders, getProviderDef } from '@/lib/integrations/registry';
import { concurrencyGuard } from '@/lib/api/concurrency';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { pluginEngineCreateBodySchema, pluginEngineUpdateBodySchema } from '@/lib/api/schemas/rest-3';
import { withApiRoute } from '@/lib/api/with-api-route';
import { apiFail } from '@/lib/api/api-envelope';
import { splitConfigCredentials, mergeKeepingSecretKeys } from '@/lib/integrations/config-credentials';
import { integrationConfigResponse } from '@/lib/integrations/config-policy';
import { setIncludeDeleted } from '@/lib/db/rls';

export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    // #3402 — reading the tenant's integration list (and its credential-key
    // names) is an admin/settings surface, not a bare-authenticated one.
    const denied = requirePerm(ctx, 'settings.view');
    if (denied) return denied;
    const tid = ctx.tenantId;

    const { searchParams } = new URL(request.url);
    const type = searchParams.get('type'); // 'installed' | 'available' | 'providers'

    if (type === 'providers') {
      return NextResponse.json({ data: getAllProviders() });
    }

    const data = await db.select()
      .from(integrations)
      .where(and(eq(integrations.tenantId, tid), isNull(integrations.deletedAt)))
      .orderBy(integrations.createdAt);

    // Enrich with provider definition
    const enriched = data.map(inst => {
      // #2521: this query has no `type` filter, so it also returns the tenant's
      // `webhook` rows (`config.secret`) and its `google`/`outlook` rows
      // (`config.accessToken`/`refreshToken`) — see the writer citations in
      // lib/integrations/config-credentials.ts. `GET /api/tenant/webhooks` proves it
      // knows that bag holds a credential: it filters `type='webhook'`
      // (`app/api/tenant/webhooks/route.ts:32`) and projects only `config->>'url'` and
      // `config->'events'` out of it (`:53-55`). The same discipline has to apply here,
      // because `requireAuth` above is not an admin gate.
      const { publicConfig, credentialKeys } = splitConfigCredentials(inst.config);
      return {
        id: inst.id,
        providerId: inst.type,
        label: inst.name,
        config: publicConfig,
        credentialKeys,
        enabled: inst.isActive,
        lastUsedAt: inst.lastUsedAt?.toISOString(),
        createdAt: inst.createdAt.toISOString(),
        provider: getProviderDef(inst.type) || {
          id: inst.type,
          name: inst.type.charAt(0).toUpperCase() + inst.type.slice(1),
          description: 'Custom integration',
          category: 'custom' as const,
          icon: 'Plug',
          configFields: [],
          capabilities: [],
          builtIn: false,
        },
      };
    });

    return NextResponse.json({ data: enriched });
 
 
  } catch (err) {
    return apiError(err);
  }
});

export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    // #3402 — a plain member must not be able to install an integration with
    // tenant credentials. The sibling `/plugin-engine/actions` route already
    // gates its privileged calls with `settings.manage` (#3292); this writer
    // stores those same credentials and had no role gate at all.
    const denied = requirePerm(ctx, 'settings.manage');
    if (denied) return denied;
    // #2561: in-handler CSRF, the placement `app/api/tenant/integrations/route.ts:76`
    // (#1835) uses. The proxy does check this surface (`proxy.ts:530-532`), but a
    // `Bearer ak_*` request on an allowed path is passed through before that block
    // (`proxy.ts:466`) and `requireAuth` then falls back to the ambient session cookie
    // (`lib/auth/middleware.ts:246`) — on that path nothing has validated CSRF. The
    // exemption keys on the *verified* credential, not on the client-settable
    // `x-auth-method` header `requireCsrf` alone would trust, so an API-key client that
    // sends no CSRF cookie keeps working.
    if (ctx.authMethod !== 'api_key') {
      const csrf = requireCsrf(request);
      if (csrf) return csrf;
    }

    const parsed = validateBody(pluginEngineCreateBodySchema, await readJsonBody(request));
    if (parsed instanceof NextResponse) return parsed;
    const body = parsed.data;

    // Test the connection before saving
    const provider = getProviderDef(body.provider_id);
    const config = body.config || {};

    // #3292: the declared `configFields` are what the server enforces, so an
    // out-of-policy bag is refused before the insert. #3402 closes the other
    // half: the `settings.manage` gate above is what stops a plain member from
    // writing `integrations.config` here at all.
    const configRejected = integrationConfigResponse(provider, config);
    if (configRejected) return configRejected;

    if (body.test_only) {
      // Shape-only check: this branch validates the config against the
      // provider's declared fields; it does not make a network request. Say
      // that instead of "Connection validated", which claimed a probe we never
      // ran. The tenant UI currently posts test_only:false, but the API is
      // live surface for any caller.
      return NextResponse.json({ success: true, message: 'Configuration is valid (no connection was tested)', provider });
    }

    const [row] = await db.insert(integrations).values({
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      type: body.provider_id,
      name: body.name,
      config,
      isActive: body.enabled !== false,
    }).returning();

    if (!row) {
      return NextResponse.json({ error: 'Failed to create integration' }, { status: 500 });
    }

    // The caller just typed these credentials, so echoing them back is not a new
    // disclosure to *it* — but the response is logged, cached and kept by the browser
    // like any other, and `GET` above no longer answers them. One shape for both.
    const { publicConfig, credentialKeys } = splitConfigCredentials(row.config);
    return NextResponse.json({
      data: {
        id: row.id,
        providerId: row.type,
        label: row.name,
        config: publicConfig,
        credentialKeys,
        enabled: row.isActive,
        createdAt: row.createdAt.toISOString(),
      }
    }, { status: 201 });
 
 
  } catch (err) {
    return apiError(err);
  }
});

export const PATCH = withApiRoute(async (request: NextRequest) => {
  try {
  const limited = await rateLimitMutating(request, 'plugins', 'patch');
  if (limited) return limited;
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    // #3402 — see POST: both writers change the tenant's integration config.
    const denied = requirePerm(ctx, 'settings.manage');
    if (denied) return denied;
    if (ctx.authMethod !== 'api_key') {
      const csrf = requireCsrf(request); // #2561: see the POST handler for why
      if (csrf) return csrf;
    }

    const parsed = validateBody(pluginEngineUpdateBodySchema, await readJsonBody(request));
    if (parsed instanceof NextResponse) return parsed;
    const body = parsed.data;

 
 
    const updates: Partial<typeof integrations.$inferInsert> = {};
    if (body['name']) updates['name'] = body['name'];
    if (body['config']) {
      // #2562: `GET` above withholds every credential key (#2559) and reports only
      // their names, so the documented read→edit→write cycle cannot round-trip the
      // stored bag. Assigning the body wholesale deleted the webhook signing secret
      // (`app/api/tenant/webhooks/route.ts:108`) and the calendar refresh token
      // (`lib/calendar-sync/service.ts:50`) while answering `success: true`.
      // Merge over the stored row so a PATCH changes only keys the caller named.
      if (typeof body['config'] !== 'object' || Array.isArray(body['config'])) {
        return NextResponse.json({ error: 'config must be an object' }, { status: 400 });
      }
      const [existing] = await db
        .select({ config: integrations.config, type: integrations.type })
        .from(integrations)
        .where(and(eq(integrations.tenantId, ctx.tenantId), eq(integrations.id, body.id)))
        .limit(1);
      updates['config'] = mergeKeepingSecretKeys(existing?.config, body['config']);
      // #3292: validate the *merged* bag. Checking only the incoming keys would let
      // a PATCH that leaves `base_url` alone keep a stored metadata address, and
      // would let a caller who names one key smuggle the rest of the row through.
      const mergedRejected = integrationConfigResponse(
        existing ? getProviderDef(existing.type) : undefined,
        updates['config'],
      );
      if (mergedRejected) return mergedRejected;
    }
    // #2560: guarded on `enabled` but assigned `body['isActive']`, which no
    // caller sends — the toggle stored undefined and the UI 500ed. The wire
    // name is `enabled`; the column is `is_active`.
    if (body['enabled'] !== undefined) updates['isActive'] = body['enabled'];

    const expectedUpdatedAt = body.expectedUpdatedAt ? new Date(body.expectedUpdatedAt) : null;
    const guard = await concurrencyGuard(db, integrations, body.id, ctx.tenantId, expectedUpdatedAt);
    if (guard) return guard;

    const [updated] = await db.update(integrations)
      .set(updates)
      .where(and(eq(integrations.tenantId, ctx.tenantId), eq(integrations.id, body.id)))
      .returning({ id: integrations.id, updatedAt: integrations.updatedAt });

    return NextResponse.json({ success: true, data: { id: updated?.id, updatedAt: updated?.updatedAt } });
 
 
  } catch (err) {
    return apiError(err);
  }
});

export const DELETE = withApiRoute(async (request: NextRequest) => {
  try {
  const limited = await rateLimitMutating(request, 'plugins', 'delete');
  if (limited) return limited;
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    // #3402 — see POST: both writers change the tenant's integration config.
    const denied = requirePerm(ctx, 'settings.manage');
    if (denied) return denied;
    if (ctx.authMethod !== 'api_key') {
      const csrf = requireCsrf(request); // #2561: see the POST handler for why
      if (csrf) return csrf;
    }

    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');
    if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 });

    const result = await db.transaction(async (tx) => {
      // Soft delete: the RLS WITH CHECK needs app.include_deleted (0145).
      await setIncludeDeleted(tx);
      return tx.update(integrations)
        .set({ deletedAt: new Date(), updatedAt: new Date() })
        .where(and(eq(integrations.tenantId, ctx.tenantId), eq(integrations.id, id)));
    });

    if (result.rowCount === 0) return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });
    return NextResponse.json({ success: true });
 
 
  } catch (err) {
    return apiError(err);
  }
});
