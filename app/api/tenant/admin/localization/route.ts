/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Workspace Localization
 *   GET   /api/tenant/admin/localization
 *   PATCH /api/tenant/admin/localization
 *
 * Storage: tenants.settings.localization  (jsonb_set merge — never clobbers other keys)
 * except `currency`, which is the workspace currency and is stored in
 * tenants.settings.default_currency (#5402), the one key invoices and quotes
 * read. GET reports it through workspaceCurrencyFromSettings, which still
 * reads an old localization.currency while default_currency is unset.
 * Shape:
 *   {
 *     timezone:        IANA tz id,
 *     currency:        ISO 4217,
 *     fiscal_year_start_month: 1..12,
 *     week_start:      'sunday' | 'monday' | 'saturday',
 *     weekend_days:    array of weekday lower-case names,
 *     business_hours:  { enabled, start_time, end_time, working_days[] },
 *     holidays:        [ { date: 'YYYY-MM-DD', name: string } ],
 *     number_format:   '1,234.56' | '1.234,56' | '1 234,56'
 *   }
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/middleware';
import { logError, tenantMeta } from '@/lib/errors-server';
import { db } from '@/drizzle/db';
import { tenants } from '@/drizzle/schema';
import { eq, sql } from 'drizzle-orm';
import { apiError } from '@/lib/api-error';
import { logAudit } from '@/lib/audit';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { localizationBodySchema } from '@/lib/api/schemas/rest-1';
import { concurrencyGuard } from '@/lib/api/concurrency';
import { withApiRoute } from '@/lib/api/with-api-route';
import { apiFail } from '@/lib/api/api-envelope';
import { normalizeCurrencyCode, workspaceCurrencyFromSettings } from '@/lib/currency';
import { invalidateCache } from '@/lib/db/cache';

const VALID = {
  week_start:    ['sunday', 'monday', 'saturday'],
  weekend_days:  ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'],
  number_format: ['1,234.56', '1.234,56', '1 234,56'],
};

const DEFAULTS = {
  timezone: 'UTC',
  currency: 'USD',
  fiscal_year_start_month: 1,
  week_start: 'sunday',
  weekend_days: ['saturday', 'sunday'],
  business_hours: {
    enabled: false,
    start_time: '09:00',
    end_time: '17:00',
    working_days: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'],
  },
  holidays: [] as Array<{ date: string; name: string }>,
  number_format: '1,234.56',
};

export const GET = withApiRoute(async (req: NextRequest) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const [t] = await db
      .select({ settings: tenants.settings })
      .from(tenants)
      .where(eq(tenants.id, ctx.tenantId))
      .limit(1);

    const stored = (((t?.settings as Record<string, unknown>) ?? {}).localization ?? {}) as Record<string, unknown>;
    return NextResponse.json({
      localization: { ...DEFAULTS, ...stored, currency: workspaceCurrencyFromSettings(t?.settings) },
    });
 
 
  } catch (err) {
    return apiError(err);
  }
});

export const PATCH = withApiRoute(async (req: NextRequest) => {
  let ctx: Awaited<ReturnType<typeof requireAuth>> | undefined;
  try {
  const limited = await rateLimitMutating(req, 'settings', 'patch');
  if (limited) return limited;
    ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isAdmin) return NextResponse.json(apiFail('FORBIDDEN', 'Admin required'), { status: 403 });

    let raw: unknown;
    try { raw = await readJsonBody(req); } catch { return NextResponse.json(apiFail('BAD_REQUEST', 'Invalid JSON'), { status: 400 }); }
    const parsed = validateBody(localizationBodySchema, raw);
    if (parsed instanceof NextResponse) return parsed;
    const body = parsed.data;
    const incoming = body.localization;

    // Validate
    if (incoming.fiscal_year_start_month !== undefined) {
      const m = Number(incoming.fiscal_year_start_month);
      if (!Number.isInteger(m) || m < 1 || m > 12)
        return NextResponse.json(apiFail('BAD_REQUEST', 'fiscal_year_start_month must be 1-12'), { status: 400 });
    }
    if (incoming.week_start && !VALID.week_start.includes(incoming.week_start))
      return NextResponse.json(apiFail('BAD_REQUEST', `week_start must be one of ${VALID.week_start.join(', ')}`), { status: 400 });
    if (incoming.weekend_days && (!Array.isArray(incoming.weekend_days) ||
      incoming.weekend_days.some((d: string) => !VALID.weekend_days.includes(d))))
      return NextResponse.json(apiFail('BAD_REQUEST', 'weekend_days must be a subset of weekday names'), { status: 400 });
    if (incoming.number_format && !VALID.number_format.includes(incoming.number_format))
      return NextResponse.json(apiFail('BAD_REQUEST', 'number_format invalid'), { status: 400 });
    if (incoming.timezone && typeof incoming.timezone !== 'string')
      return NextResponse.json(apiFail('BAD_REQUEST', 'timezone must be a string'), { status: 400 });
    if (incoming.currency && !/^[A-Z]{3}$/.test(incoming.currency))
      return NextResponse.json(apiFail('BAD_REQUEST', 'currency must be a 3-letter ISO code'), { status: 400 });
    if (incoming.currency && !normalizeCurrencyCode(incoming.currency))
      return NextResponse.json(apiFail('BAD_REQUEST', `Unsupported currency: ${incoming.currency}`), { status: 400 });

    const bh = incoming.business_hours;
    if (bh) {
      if (typeof bh !== 'object') return NextResponse.json(apiFail('BAD_REQUEST', 'business_hours must be an object'), { status: 400 });
      if (bh.start_time && !/^\d{2}:\d{2}$/.test(bh.start_time))
        return NextResponse.json(apiFail('BAD_REQUEST', 'business_hours.start_time must be HH:MM'), { status: 400 });
      if (bh.end_time && !/^\d{2}:\d{2}$/.test(bh.end_time))
        return NextResponse.json(apiFail('BAD_REQUEST', 'business_hours.end_time must be HH:MM'), { status: 400 });
      if (bh.working_days && (!Array.isArray(bh.working_days) ||
        bh.working_days.some((d: string) => !VALID.weekend_days.includes(d))))
        return NextResponse.json(apiFail('BAD_REQUEST', 'business_hours.working_days invalid'), { status: 400 });
    }

    const holidays = incoming.holidays;
    if (holidays !== undefined) {
      if (!Array.isArray(holidays))
        return NextResponse.json(apiFail('BAD_REQUEST', 'holidays must be an array'), { status: 400 });
      for (const h of holidays) {
        if (!h || typeof h !== 'object') return NextResponse.json(apiFail('BAD_REQUEST', 'each holiday must be an object'), { status: 400 });
        if (!h.date || !/^\d{4}-\d{2}-\d{2}$/.test(h.date))
          return NextResponse.json(apiFail('BAD_REQUEST', 'holiday.date must be YYYY-MM-DD'), { status: 400 });
        if (!h.name || typeof h.name !== 'string' || h.name.trim().length === 0)
          return NextResponse.json(apiFail('BAD_REQUEST', 'holiday.name required'), { status: 400 });
        if (h.name.length > 200)
          return NextResponse.json(apiFail('BAD_REQUEST', 'holiday.name too long'), { status: 400 });
      }
      if (holidays.length > 200)
        return NextResponse.json(apiFail('BAD_REQUEST', 'max 200 holidays'), { status: 400 });
    }

    const safe: Record<string, unknown> = {};
    if (incoming.timezone !== undefined) safe.timezone = String(incoming.timezone).slice(0, 100);
    // #5402: the currency goes to settings.default_currency, not into localization.
    const currency = incoming.currency ? normalizeCurrencyCode(incoming.currency) : null;
    if (incoming.fiscal_year_start_month !== undefined) safe.fiscal_year_start_month = Number(incoming.fiscal_year_start_month);
    if (incoming.week_start !== undefined) safe.week_start = incoming.week_start;
    if (incoming.weekend_days !== undefined) safe.weekend_days = incoming.weekend_days;
    if (incoming.number_format !== undefined) safe.number_format = incoming.number_format;
    if (bh !== undefined) {
      safe['business_hours'] = {
        enabled: bh.enabled === true,
        start_time: bh.start_time ?? DEFAULTS.business_hours.start_time,
        end_time: bh.end_time ?? DEFAULTS.business_hours.end_time,
        working_days: Array.isArray(bh.working_days) ? bh.working_days : DEFAULTS.business_hours.working_days,
      };
    }
    if (holidays !== undefined) {
      safe.holidays = (holidays as { date: string; name: string }[]).map(h => ({ date: h.date, name: String(h.name).trim().slice(0, 200) }));
    }

    const guardResult = await concurrencyGuard(db, tenants, ctx.tenantId, ctx.tenantId, body.expectedUpdatedAt);
    if (guardResult) return guardResult;

    // With a currency, the old localization.currency key is dropped so only
    // default_currency holds it; without one, it stays as the read fallback.
    const localization = currency
      ? sql`(COALESCE(${tenants.settings}->'localization', '{}'::jsonb) - 'currency') || ${JSON.stringify(safe)}::jsonb`
      : sql`COALESCE(${tenants.settings}->'localization', '{}'::jsonb) || ${JSON.stringify(safe)}::jsonb`;
    const withLocalization = sql`jsonb_set(COALESCE(${tenants.settings}, '{}'::jsonb), '{localization}', ${localization})`;
    const [updated] = await db
      .update(tenants)
      .set({
        settings: currency
          ? sql`jsonb_set(${withLocalization}, '{default_currency}', to_jsonb(${currency}::text))`
          : withLocalization,
      })
      .where(eq(tenants.id, ctx.tenantId))
      .returning({ id: tenants.id });

    if (!updated) return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });
    // GET /api/tenant/workspace caches settings; it reports the currency too.
    if (currency) invalidateCache(`workspace:${ctx.tenantId}`);

    await logAudit({
      tenantId: ctx.tenantId, userId: ctx.userId,
      action: 'update_localization', entityType: 'tenant',
      newData: currency ? { ...safe, default_currency: currency } : safe,
    });

    const response: Record<string, unknown> = { ...DEFAULTS, ...safe };
    if (currency) response.currency = currency;
    else delete response.currency;
    return NextResponse.json({ ok: true, localization: response });
 
 
  } catch (err) {
    void logError({ error: err, context: 'localization PATCH', ...tenantMeta(ctx) });
    return apiError(err);
  }
});
