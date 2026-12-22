/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { tenants, planLimits, plans } from '@/drizzle/schema';
import { eq } from 'drizzle-orm';
import { logSuperAdminAction } from '@/lib/audit/super-admin';
import { readJsonBody } from '@/lib/api/validate';
import { concurrencyGuard } from '@/lib/api/concurrency';
import { withApiRoute } from '@/lib/api/with-api-route';
import { logError } from '@/lib/errors-server';
import { isEntityId } from '@/lib/id';
import { apiFail } from '@/lib/api/api-envelope';

const LIMIT_FIELDS = [
  'maxUsers', 'maxContacts', 'maxDeals', 'maxStorageBytes',
  'maxApiCallsPerDay', 'maxAiTokensPerDay', 'maxEmailsPerDay',
  'maxActiveAutomations', 'maxTickets', 'maxForms',
  'maxCustomFieldsPerEntity', 'maxFileUploadBytes',
] as const;

export const GET = withApiRoute(async (request: NextRequest,
  { params }: { params: Promise<{ id: string }> }) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isSuperAdmin) return NextResponse.json(apiFail('FORBIDDEN', 'Forbidden'), { status: 403 });

    const { id } = await params;
    // #2781 — the handler's own catch would turn this segment's uuid cast into a 500.
    if (!isEntityId(id)) return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });

    const tenant = await db.query.tenants.findFirst({
      where: eq(tenants.id, id),
      columns: { planId: true, settings: true },
    });

    if (!tenant) return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });

    const planRow = await db.query.planLimits.findFirst({
      where: eq(planLimits.planId, tenant.planId),
    });

    // plan_limits ships empty, so without this fallback the panel reports no
    // limit for anything and an admin cannot tell free from enterprise. The
    // per-plan columns on `plans` are the values the pricing tiers actually
    // carry, so they are the default wherever plan_limits has no row.
    const plan = await db.query.plans.findFirst({
      where: eq(plans.id, tenant.planId),
    });
    const storageGb = plan?.maxStorageGb !== undefined && plan?.maxStorageGb !== null
      ? Number(plan.maxStorageGb)
      : NaN;

    const planFallback: Partial<Record<(typeof LIMIT_FIELDS)[number], number | null>> = {
      maxUsers: plan?.maxUsers ?? null,
      maxContacts: plan?.maxContacts ?? null,
      maxDeals: plan?.maxDeals ?? null,
      maxStorageBytes: Number.isFinite(storageGb) ? Math.round(storageGb * 1024 ** 3) : null,
      maxApiCallsPerDay: plan?.maxApiCallsDay ?? null,
      maxActiveAutomations: plan?.maxAutomations ?? null,
      maxForms: plan?.maxForms ?? null,
    };

    const overrides = ((tenant.settings as Record<string, unknown>)?.limitOverrides as Record<string, number | null>) ?? {};

    const limits: Record<string, { planDefault: number | null; override: number | null; effective: number | null }> = {};
    for (const field of LIMIT_FIELDS) {
      const planVal = planRow ? (planRow[field as keyof typeof planRow] as number | null) : null;
      const planDefault = planVal ?? planFallback[field] ?? null;
      const override = field in overrides ? overrides[field] : null;
      limits[field] = {
        planDefault,
        override: override ?? null,
        effective: override ?? planDefault,
      };
    }

    return NextResponse.json({ data: limits, planId: tenant.planId });
  } catch (error) {
    await logError({ error, context: 'superadmin/tenants/[id]/limits GET', requestMethod: 'GET' });
    return NextResponse.json(apiFail('INTERNAL_ERROR', 'Failed'), { status: 500 });
  }
});

export const PATCH = withApiRoute(async (request: NextRequest,
  { params }: { params: Promise<{ id: string }> }) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isSuperAdmin) return NextResponse.json(apiFail('FORBIDDEN', 'Forbidden'), { status: 403 });

    const { id } = await params;
    // #2781 — the handler's own catch would turn this segment's uuid cast into a 500.
    if (!isEntityId(id)) return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });
    const body = await readJsonBody(request);

    const tenant = await db.query.tenants.findFirst({
      where: eq(tenants.id, id),
      columns: { settings: true },
    });

    if (!tenant) return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });

    // A typo'd field name used to be dropped on the floor while the route still
    // answered {ok:true}, so an admin could believe a limit was set when
    // nothing changed. Reject anything that is not a known limit instead.
    const unknownKeys = Object.keys(body ?? {}).filter(
      k => k !== 'expectedUpdatedAt' && k !== '_updated_at'
        && !(LIMIT_FIELDS as readonly string[]).includes(k)
    );
    if (unknownKeys.length) {
      return NextResponse.json(
        { error: `Unknown limit field(s): ${unknownKeys.join(', ')}` },
        { status: 400 },
      );
    }

    const guardResult = await concurrencyGuard(db, tenants, id, id, body.expectedUpdatedAt);
    if (guardResult) return guardResult;

    const currentSettings = (tenant.settings as Record<string, unknown>) ?? {};
    const currentOverrides = (currentSettings.limitOverrides as Record<string, number | null>) ?? {};

    const newOverrides: Record<string, number | null> = { ...currentOverrides };

    for (const field of LIMIT_FIELDS) {
      if (field in body) {
        const val = body[field];
        if (val === null || val === 'null' || val === '' || val === undefined) {
          delete newOverrides[field];
        } else {
          const num = Number(val);
          if (Number.isNaN(num) || num < 0) {
            return NextResponse.json(apiFail('BAD_REQUEST', `${field} must be a non-negative number`), { status: 400 });
          }
          newOverrides[field] = num;
        }
      }
    }

    const newSettings = { ...currentSettings, limitOverrides: newOverrides };

    const [updated] = await db
      .update(tenants)
      .set({ settings: newSettings })
      .where(eq(tenants.id, id))
      .returning();

    if (!updated) return NextResponse.json(apiFail('NOT_FOUND', 'Tenant not found'), { status: 404 });

    await logSuperAdminAction({
      adminId: ctx.userId,
      adminEmail: ctx.user?.email || "",
      action: 'tenant.settings_changed',
      targetType: 'tenant',
      targetId: id,
      metadata: { limitOverrides: Object.keys(newOverrides) },
    });

    return NextResponse.json({ ok: true, limitOverrides: newOverrides });
  } catch (error) {
    await logError({ error, context: 'superadmin/tenants/[id]/limits PATCH', requestMethod: 'PATCH' });
    return NextResponse.json(apiFail('INTERNAL_ERROR', 'Failed'), { status: 500 });
  }
});
