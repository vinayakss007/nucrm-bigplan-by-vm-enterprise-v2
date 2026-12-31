/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { platformSettings } from '@/drizzle/schema';
import { eq, and, sql } from 'drizzle-orm';
import { v4 as uuidv4 } from 'uuid';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { createCustomReportSchema, deleteCustomReportSchema } from '@/lib/api/schemas/api-c-1';
import { logError } from '@/lib/errors-server';
import { withApiRoute } from '@/lib/api/with-api-route';
import { decodeSettingValue } from '@/lib/api/setting-value';

const CUSTOM_REPORTS_KEY = 'custom_reports';

interface ReportConfig {
  id: string;
  name: string;
  description: string;
  type: 'contacts' | 'companies' | 'deals' | 'tasks' | 'leads' | 'pipeline' | 'revenue';
 
 
  filters: Record<string, unknown>;
  columns: string[];
  groupBy?: string;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
}

export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const [setting] = await db
      .select({ value: platformSettings.value })
      .from(platformSettings)
      .where(and(
        eq(platformSettings.tenantId, ctx.tenantId),
        eq(platformSettings.key, CUSTOM_REPORTS_KEY)
      ))
      .limit(1);

    const reports = decodeSettingValue<ReportConfig[]>(setting?.value, [], 'array');

    return NextResponse.json({ data: reports });
 
 
  } catch (err) {
    await logError({ error: err, context: 'custom reports GET', requestMethod: 'GET' });
    return apiError(err);
  }
});

export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'reports.create');
    if (deny) return deny;

    const validated = validateBody(createCustomReportSchema, await readJsonBody(request));
    if (validated instanceof NextResponse) return validated;
    const report = validated.data;

    const newReport: ReportConfig = {
      id: uuidv4(),
      name: report.name,
      description: report.description || '',
      type: report.type,
      filters: report.filters || {},
      columns: report.columns || [],
      groupBy: report.groupBy,
      sortBy: report.sortBy,
      sortOrder: report.sortOrder || 'desc',
    };

    const [setting] = await db
      .select({ value: platformSettings.value })
      .from(platformSettings)
      .where(and(
        eq(platformSettings.tenantId, ctx.tenantId),
        eq(platformSettings.key, CUSTOM_REPORTS_KEY)
      ))
      .limit(1);

    const reports = decodeSettingValue<ReportConfig[]>(setting?.value, [], 'array');
    reports.push(newReport);

    await db
      .insert(platformSettings)
      .values({
        tenantId: ctx.tenantId,
        key: CUSTOM_REPORTS_KEY,
        value: JSON.stringify(reports),
      })
      .onConflictDoUpdate({
        target: [platformSettings.tenantId, platformSettings.key],
        // partial index: the predicate must be restated for conflict inference
        targetWhere: sql`${platformSettings.tenantId} is not null`,
        set: { value: JSON.stringify(reports), updatedAt: new Date() },
      });

    return NextResponse.json({ ok: true, data: newReport });
 
 
  } catch (err) {
    await logError({ error: err, context: 'custom reports POST', requestMethod: 'POST' });
    return apiError(err);
  }
});

export const DELETE = withApiRoute(async (request: NextRequest) => {
  try {
  const limited = await rateLimitMutating(request, 'reports', 'delete');
  if (limited) return limited;
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const validated = validateBody(deleteCustomReportSchema, await readJsonBody(request));
    if (validated instanceof NextResponse) return validated;
    const { id } = validated.data;

    const [setting] = await db
      .select({ value: platformSettings.value })
      .from(platformSettings)
      .where(and(
        eq(platformSettings.tenantId, ctx.tenantId),
        eq(platformSettings.key, CUSTOM_REPORTS_KEY)
      ))
      .limit(1);

    const reports = decodeSettingValue<ReportConfig[]>(setting?.value, [], 'array');
    const filtered = reports.filter(r => r.id !== id);

    await db
      .update(platformSettings)
      .set({ value: JSON.stringify(filtered) })
      .where(and(
        eq(platformSettings.tenantId, ctx.tenantId),
        eq(platformSettings.key, CUSTOM_REPORTS_KEY)
      ));

    return NextResponse.json({ ok: true });
 
 
  } catch (err) {
    await logError({ error: err, context: 'custom reports DELETE', requestMethod: 'DELETE' });
    return apiError(err);
  }
});