/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Super-Admin: Recent platform activity (cross-tenant)
 *   GET /api/superadmin/recent-activity?limit=...
 *
 * Returns:
 *   - bulk_ops: latest bulk_* audit entries across every tenant
 *   - settings_changes: latest update_* / reset_* settings actions
 *   - critical: security-relevant events (login_policy changes, tenant_restore)
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { sql } from 'drizzle-orm';
import { apiError } from '@/lib/api-error';
import { withApiRoute } from '@/lib/api/with-api-route';
import { logError } from '@/lib/errors-server';
import { apiFail } from '@/lib/api/api-envelope';

export const GET = withApiRoute(async (req: NextRequest) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isSuperAdmin) return NextResponse.json(apiFail('SUPER_ADMIN_REQUIRED', 'Super admin required'), { status: 403 });

    const { searchParams } = new URL(req.url);
    const limit = Math.min(Math.max(Number(searchParams.get('limit')) || 25, 1), 100);

    // Single round-trip per category — cross-tenant joins for tenant + user names
    const bulkOps = await db.execute(sql`
      SELECT a.id, a.action, a.entity_type, a.created_at, a.new_data,
             a.tenant_id, t.name AS tenant_name,
             a.user_id, u.full_name AS user_name, u.email AS user_email
      FROM audit_logs a
      LEFT JOIN tenants t ON t.id = a.tenant_id
      LEFT JOIN users   u ON u.id = a.user_id
      WHERE a.action LIKE 'bulk_%'
      ORDER BY a.created_at DESC
      LIMIT ${limit}
    `);

    const settingsChanges = await db.execute(sql`
      SELECT a.id, a.action, a.entity_type, a.created_at, a.new_data,
             a.tenant_id, t.name AS tenant_name,
             a.user_id, u.full_name AS user_name, u.email AS user_email
      FROM audit_logs a
      LEFT JOIN tenants t ON t.id = a.tenant_id
      LEFT JOIN users   u ON u.id = a.user_id
      WHERE a.action IN (
        'update_localization', 'update_login_policy', 'update_picklists',
        'update_user_defaults', 'reset_user_defaults',
        'tag_rename', 'tag_merge', 'tag_delete'
      )
      ORDER BY a.created_at DESC
      LIMIT ${limit}
    `);

    const critical = await db.execute(sql`
      SELECT a.id, a.action, a.entity_type, a.created_at, a.new_data,
             a.tenant_id, t.name AS tenant_name,
             a.user_id, u.full_name AS user_name, u.email AS user_email
      FROM audit_logs a
      LEFT JOIN tenants t ON t.id = a.tenant_id
      LEFT JOIN users   u ON u.id = a.user_id
      WHERE a.action IN (
        'update_login_policy', 'tenant_restore', 'tenant_suspend',
        'role_change', 'remove_member', 'ooo_auto_reassign', 'bulk_transfer'
      )
      ORDER BY a.created_at DESC
      LIMIT ${limit}
    `);

    // #1093: add the standard `data` key additively; keep legacy top-level keys.
    const payload = {
      bulk_ops:          bulkOps.rows         ?? [],
      settings_changes:  settingsChanges.rows ?? [],
      critical:          critical.rows        ?? [],
    };
    return NextResponse.json({ data: payload, ...payload });
 
 
  } catch (err) {
    await logError({ error: err, context: 'superadmin/recent-activity GET', requestMethod: 'GET' });
    return apiError(err);
  }
});
