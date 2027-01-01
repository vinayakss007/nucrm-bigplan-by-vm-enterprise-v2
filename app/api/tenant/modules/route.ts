/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { requireAuth } from '@/lib/auth/middleware';
import { ModuleRegistry } from '@/lib/modules/registry';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { moduleInstallBodySchema, moduleActionBodySchema } from '@/lib/api/schemas/rest-2';
import { withApiRoute } from '@/lib/api/with-api-route';
import { apiFail } from '@/lib/api/api-envelope';
import { ADDON_NOT_PURCHASED } from '@/lib/modules/addon-entitlement';

/** A paid add-on the tenant has not bought is a 402 in the standard envelope; anything else stays 400. */
function installFailure(result: { error?: string; code?: string }) {
  if (result.code === ADDON_NOT_PURCHASED) {
    return NextResponse.json(apiFail(ADDON_NOT_PURCHASED, result.error ?? 'Add-on not purchased'), { status: 402 });
  }
  return NextResponse.json({ error: result.error }, { status: 400 });
}

export const GET = withApiRoute(async (req: NextRequest) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    const installed = await ModuleRegistry.getTenantModules(ctx.tenantId);
    const all = ModuleRegistry.getAll();
    // Merge: mark each module as installed/active/available
    const merged = all.map(m => {
 
 
      const inst = installed.find((i) => i.module_id === m.id);
      return { ...m, status: inst?.status ?? 'available', enabledFeatures: inst?.enabledFeatures ?? [], settings: inst?.settings ?? {}, installed_at: inst?.installed_at ?? null };
    });
    return NextResponse.json({ data: merged });
 
 
  } catch (err) { return apiError(err); }
});

export const POST = withApiRoute(async (req: NextRequest) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isAdmin) return NextResponse.json({ error: 'Admin required' }, { status: 403 });
    const parsed = validateBody(moduleInstallBodySchema, await readJsonBody(req));
    if (parsed instanceof NextResponse) return parsed;
    const { module_id, settings } = parsed.data;
    const result = await ModuleRegistry.install(ctx.tenantId, module_id, ctx.userId, settings);
    if (!result.ok) return installFailure(result);
    return NextResponse.json({ ok: true });
 
 
  } catch (err) { return apiError(err); }
});

export const PATCH = withApiRoute(async (req: NextRequest) => {
  try {
  const limited = await rateLimitMutating(req, 'modules', 'patch');
  if (limited) return limited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isAdmin) return NextResponse.json({ error: 'Admin required' }, { status: 403 });
    const parsed = validateBody(moduleActionBodySchema, await readJsonBody(req));
    if (parsed instanceof NextResponse) return parsed;
    const { module_id, action, settings } = parsed.data;
    if (action === 'disable') await ModuleRegistry.disable(ctx.tenantId, module_id);
    else if (action === 'update_settings' && settings) await ModuleRegistry.updateSettings(ctx.tenantId, module_id, settings);
    else if (action === 'enable') {
      // The result used to be dropped, so a refused enable still answered { ok: true }.
      const result = await ModuleRegistry.install(ctx.tenantId, module_id, ctx.userId, settings ?? {});
      if (!result.ok) return installFailure(result);
    }
    else return NextResponse.json({ error: 'Invalid action' }, { status: 400 });
    return NextResponse.json({ ok: true });
 
 
  } catch (err) { return apiError(err); }
});
