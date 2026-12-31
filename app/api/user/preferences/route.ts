/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * User Preferences (top-CRM-grade granular settings)
 * GET   /api/user/preferences   — read all per-user UI prefs (with workspace fallback)
 * PATCH /api/user/preferences   — partial update
 *
 * Storage:
 *   • users.locale, users.theme               (typed columns)
 *   • users.metadata.prefs.{ ... }            (jsonb merge)
 *
 * Resolution order (per field):
 *   1. user.metadata.prefs.<field>
 *   2. tenants.settings.user_defaults.<field>   (workspace admin can set)
 *   3. hard-coded DEFAULTS below
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { concurrencyGuard } from '@/lib/api/concurrency';
import { logError } from '@/lib/errors-server';
import { users, tenants } from '@/drizzle/schema';
import { eq, sql } from 'drizzle-orm';
import { apiError } from '@/lib/api-error';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { preferencesPatchSchema } from '@/lib/api/schemas/user';
import { withApiRoute } from '@/lib/api/with-api-route';
import { apiFail } from '@/lib/api/api-envelope';

const DEFAULTS = {
  // Appearance
  locale: 'en',
  theme: 'system',
  font_size: 'normal',
  ui_density: 'cozy',
  // 'brand' = the product colour from tailwind.config.ts BRAND (no data-accent).
  accent_color: 'brand',
  sidebar_default: 'expanded',
  reduce_motion: false,
  high_contrast: false,
  show_avatars: true,

  // Date / time / numbers
  date_format: 'MM/DD/YYYY',
  time_format: '12h',
  week_start: 'sunday',

  // Productivity
  default_landing: '/tenant/dashboard',
  default_record_view: 'list',
  default_page_size: 25,
  confirm_destructive: 'always',
  default_calendar_view: 'week',
  links_open_new_tab: false,
  keyboard_shortcuts_enabled: true,
  sticky_filters: true,
  show_tips: true,
  autosave_drafts: true,
  show_keyboard_hints: true,

  // Communication
  email_signature: '',
  email_tracking_default: 'on',
  auto_cc_self: false,
  default_meeting_duration: 30,

  // Privacy
  online_status_visible: 'team',
  activity_visible_to: 'team',

  // Sidebar customization (array of nav-item hrefs to hide)
  hidden_nav_items: [] as string[],

  // Deals page: the pipeline the user last selected (#4771); '' = default.
  deals_pipeline_id: '',
};

export const GET = withApiRoute(async (req: NextRequest) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const [u] = await db
      .select({ locale: users.locale, theme: users.theme, metadata: users.metadata })
      .from(users).where(eq(users.id, ctx.userId)).limit(1);

    const userPrefs = ((u?.metadata as Record<string, unknown>)?.prefs ?? {}) as Record<string, unknown>;

    // Workspace defaults (admin-set overrides for fields the user hasn't customised)
    const [t] = await db
      .select({ settings: tenants.settings }).from(tenants).where(eq(tenants.id, ctx.tenantId)).limit(1);
    const workspaceDefaults = (((t?.settings as Record<string, unknown>) ?? {}).user_defaults ?? {}) as Record<string, unknown>;

    const resolved: Record<string, unknown> = { ...DEFAULTS, ...workspaceDefaults, ...userPrefs };
    if (u?.locale) resolved['locale'] = u.locale;
    if (u?.theme)  resolved['theme'] = u.theme;

    return NextResponse.json({
      preferences: resolved,
      workspace_defaults: workspaceDefaults,
      has_user_overrides: Object.keys(userPrefs).length > 0,
    });
 
 
  } catch (err) {
    return apiError(err);
  }
});

export const PATCH = withApiRoute(async (req: NextRequest) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    let raw;
    try { raw = await readJsonBody(req); } catch (err) { void logError({ error: err, context: 'user/preferences JSON parse', level: 'warning' }); return NextResponse.json(apiFail('INVALID_JSON', 'Invalid JSON'), { status: 400 }); }

    // #5308: preferencesPatchSchema holds the vocabulary (PREFERENCE_VALUES)
    // the route used to hand-check; numbers arrive coerced, unknown keys are dropped.
    const validated = validateBody(preferencesPatchSchema, raw);
    if (validated instanceof NextResponse) return validated;
    const {
      locale, email_signature, deals_pipeline_id, hidden_nav_items,
      expectedUpdatedAt: expected, _updated_at, ...prefs
    } = validated.data;

    const update: Record<string, unknown> = { updatedAt: new Date() };
    if (locale !== undefined) update.locale = locale;
    if (prefs.theme !== undefined) update.theme = prefs.theme;

    // Build the metadata.prefs patch (everything else, theme included).
    // Flags are stored as `=== true`, so a null flag means off.
    const patch: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(prefs)) {
      if (v === undefined) continue;
      patch[k] = typeof v === 'string' || typeof v === 'number' ? v : v === true;
    }
    if (typeof email_signature === 'string') patch['email_signature'] = email_signature;
    if (deals_pipeline_id !== undefined) patch['deals_pipeline_id'] = deals_pipeline_id;

    // Sidebar customization — array of nav hrefs the user has hidden
    if (Array.isArray(hidden_nav_items)) {
      patch['hidden_nav_items'] = hidden_nav_items
        .filter((s) => s.startsWith('/tenant/'))
        .map((s) => s.trim().slice(0, 200))
        .slice(0, 200);
    }

    if (Object.keys(patch).length > 0) {
      update['metadata'] = sql`
        jsonb_set(
          COALESCE(${users.metadata}, '{}'::jsonb),
          '{prefs}',
          COALESCE(${users.metadata}->'prefs', '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb
        )
      `;
    }

    if (Object.keys(update).length <= 1) {
      return NextResponse.json(apiFail('NO_FIELDS_TO_UPDATE', 'No fields to update'), { status: 400 });
    }

    // Optimistic concurrency: reject stale writes
    const expectedUpdatedAt = expected ?? _updated_at;
    if (expectedUpdatedAt) {
      const guard = await concurrencyGuard(db, users, ctx.userId, null, expectedUpdatedAt);
      if (guard) return guard;
    }

    await db.update(users).set(update).where(eq(users.id, ctx.userId));

    return NextResponse.json({ ok: true });
 
 
  } catch (err) {
    return apiError(err);
  }
});

/**
 * DELETE /api/user/preferences
 * Reset all per-user overrides — fall back to workspace defaults.
 */
export const DELETE = withApiRoute(async (req: NextRequest) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    await db.update(users).set({
      metadata: sql`COALESCE(${users.metadata}, '{}'::jsonb) - 'prefs'`,
      updatedAt: new Date(),
    }).where(eq(users.id, ctx.userId));

    return NextResponse.json({ ok: true });
 
 
  } catch (err) {
    return apiError(err);
  }
});
