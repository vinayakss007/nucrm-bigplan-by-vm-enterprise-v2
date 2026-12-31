/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Workspace User Defaults
 *   GET   /api/tenant/admin/user-defaults
 *   PATCH /api/tenant/admin/user-defaults
 *   DELETE /api/tenant/admin/user-defaults  — clear all workspace defaults
 *
 * Storage: tenants.settings.user_defaults (jsonb_set merge).
 * Resolution at user level: user prefs > workspace_defaults > hard defaults.
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/middleware';
import { logError, tenantMeta } from '@/lib/errors-server';
import { db } from '@/drizzle/db';
import { tenants } from '@/drizzle/schema';
import { and, eq, sql } from 'drizzle-orm';
import { apiError } from '@/lib/api-error';
import { logAudit } from '@/lib/audit';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { userDefaultsBodySchema } from '@/lib/api/schemas/rest-1';
import { concurrencyGuard, updatedAtMs } from '@/lib/api/concurrency';
import { withApiRoute } from '@/lib/api/with-api-route';
import { apiFail } from '@/lib/api/api-envelope';

const VALID = {
  theme:           ['light', 'dark', 'system'],
  font_size:       ['small', 'normal', 'large', 'xl'],
  ui_density:      ['compact', 'cozy', 'comfy'],
  accent_color:    ['brand', 'violet', 'indigo', 'blue', 'cyan', 'emerald', 'amber', 'rose', 'slate'],
  sidebar_default: ['expanded', 'collapsed'],
  date_format:     ['MM/DD/YYYY', 'DD/MM/YYYY', 'YYYY-MM-DD'],
  time_format:     ['12h', '24h'],
  week_start:      ['sunday', 'monday'],
  default_landing: [
    '/tenant/dashboard', '/tenant/leads', '/tenant/contacts',
    '/tenant/deals',     '/tenant/tasks', '/tenant/calendar',
    '/tenant/tickets',
  ],
  default_record_view: ['list', 'kanban', 'calendar', 'card'],
  default_page_size:   [10, 25, 50, 100],
  confirm_destructive: ['always', 'danger_only', 'never'],
  default_calendar_view: ['day', 'week', 'month', 'agenda'],
  email_tracking_default: ['on', 'off', 'ask'],
  default_meeting_duration: [15, 30, 45, 60, 90],
  online_status_visible: ['everyone', 'team', 'nobody'],
  activity_visible_to:   ['everyone', 'team', 'managers', 'nobody'],
};

const STRING_VALIDATED = [
  'theme','font_size','ui_density','accent_color','sidebar_default',
  'date_format','time_format','week_start',
  'default_landing','default_record_view','confirm_destructive','default_calendar_view',
  'email_tracking_default','online_status_visible','activity_visible_to',
] as const;
const NUMBER_VALIDATED = ['default_page_size','default_meeting_duration'] as const;
const BOOLEAN_KEYS = [
  'reduce_motion', 'high_contrast', 'show_avatars',
  'links_open_new_tab', 'keyboard_shortcuts_enabled', 'sticky_filters',
  'show_tips', 'autosave_drafts', 'show_keyboard_hints', 'auto_cc_self',
] as const;
const ALLOWED_KEYS: readonly string[] = [
  ...STRING_VALIDATED,
  ...NUMBER_VALIDATED,
  ...BOOLEAN_KEYS,
  'locale',
  'email_signature',
];

export const GET = withApiRoute(async (req: NextRequest) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const [t] = await db
      .select({ settings: tenants.settings }).from(tenants).where(eq(tenants.id, ctx.tenantId)).limit(1);

    const stored = (((t?.settings as Record<string, unknown>) ?? {}).user_defaults ?? {}) as Record<string, unknown>;
    return NextResponse.json({ user_defaults: stored });
 
 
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
    const parsed = validateBody(userDefaultsBodySchema, raw);
    if (parsed instanceof NextResponse) return parsed;
    const body = parsed.data;
    const incoming = body.user_defaults;

    const safe: Record<string, unknown> = {};

    for (const k of STRING_VALIDATED) {
      if (incoming[k] === undefined || incoming[k] === null) continue;
      const list = (VALID as Record<string, unknown>)[k] as readonly unknown[] | undefined;
      if (list && !list.includes(incoming[k]))
        return NextResponse.json(apiFail('BAD_REQUEST', `${k} must be one of ${list.join(', ')}`), { status: 400 });
      safe[k] = incoming[k];
    }
    for (const k of NUMBER_VALIDATED) {
      if (incoming[k] === undefined || incoming[k] === null) continue;
      const v = Number(incoming[k]);
      const list = (VALID as Record<string, unknown>)[k] as readonly unknown[] | undefined;
      if (list && !list.includes(v))
        return NextResponse.json(apiFail('BAD_REQUEST', `${k} must be one of ${list.join(', ')}`), { status: 400 });
      safe[k] = v;
    }
    for (const k of BOOLEAN_KEYS) {
      if (incoming[k] !== undefined && incoming[k] !== null)
        safe[k] = incoming[k] === true;
    }
    if (typeof incoming.locale === 'string') {
      if (!/^[a-z]{2}(-[A-Z]{2})?$/.test(incoming.locale))
        return NextResponse.json(apiFail('BAD_REQUEST', 'locale must be like "en" or "en-US"'), { status: 400 });
      safe['locale'] = incoming.locale;
    }
    if (typeof incoming.email_signature === 'string') {
      if (incoming.email_signature.length > 5000)
        return NextResponse.json(apiFail('BAD_REQUEST', 'email_signature too long (max 5000)'), { status: 400 });
      safe['email_signature'] = incoming.email_signature;
    }

    // Selecting "Unset" in the editor deletes the key from the map it sends. Without an explicit
    // clear list the jsonb merge below would keep the old value on disk while the client toasted
    // "Saved", so the default came back on reload. Only known keys can be cleared.
    const rawClear = body.clear_keys;
    if (rawClear !== undefined) {
      if (!Array.isArray(rawClear) || rawClear.some((k) => typeof k !== 'string' || !ALLOWED_KEYS.includes(k)))
        return NextResponse.json(apiFail('BAD_REQUEST', 'clear_keys contains an unknown field'), { status: 400 });
    }
    const clearKeys: string[] = Array.isArray(rawClear) ? [...new Set(rawClear)] : [];

    if (Object.keys(safe).length === 0 && clearKeys.length === 0) {
      return NextResponse.json(apiFail('BAD_REQUEST', 'No valid fields to update'), { status: 400 });
    }

    const guardResult = await concurrencyGuard(db, tenants, ctx.tenantId, ctx.tenantId, body.expectedUpdatedAt);
    if (guardResult) return guardResult;

    const [updated] = await db
      .update(tenants)
      .set({
        settings: sql`
          jsonb_set(
            COALESCE(${tenants.settings}, '{}'::jsonb),
            '{user_defaults}',
            (COALESCE(${tenants.settings}->'user_defaults', '{}'::jsonb) - ${JSON.stringify(clearKeys)}::text[]) || ${JSON.stringify(safe)}::jsonb
          )
        `,
      })
      .where(eq(tenants.id, ctx.tenantId))
      .returning({ id: tenants.id });

    if (!updated) return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });

    await logAudit({
      tenantId: ctx.tenantId, userId: ctx.userId,
      action: 'update_user_defaults', entityType: 'tenant',
      newData: { keys: Object.keys(safe), cleared_keys: clearKeys },
    });

    return NextResponse.json({ ok: true, user_defaults: safe });
 
 
  } catch (err) {
    void logError({ error: err, context: 'user-defaults PATCH', ...tenantMeta(ctx) });
    return apiError(err);
  }
});

export const DELETE = withApiRoute(async (req: NextRequest) => {
  try {
  const limited = await rateLimitMutating(req, 'settings', 'delete');
  if (limited) return limited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isAdmin) return NextResponse.json(apiFail('FORBIDDEN', 'Admin required'), { status: 403 });

    const [existing] = await db
      .select({ updatedAt: tenants.updatedAt })
      .from(tenants)
      .where(eq(tenants.id, ctx.tenantId))
      .limit(1);
    if (!existing) return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });

    const [updated] = await db
      .update(tenants)
      .set({
        settings: sql`COALESCE(${tenants.settings}, '{}'::jsonb) - 'user_defaults'`,
        updatedAt: new Date(),
      })
      .where(and(eq(tenants.id, ctx.tenantId), updatedAtMs(tenants, existing.updatedAt!)))
      .returning({ id: tenants.id });

    if (!updated) return NextResponse.json(apiFail('CONFLICT', 'Conflicts with another update'), { status: 409 });

    await logAudit({
      tenantId: ctx.tenantId, userId: ctx.userId,
      action: 'reset_user_defaults', entityType: 'tenant',
      newData: {},
    });

    return NextResponse.json({ ok: true });
 
 
  } catch (err) {
    return apiError(err);
  }
});
