/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { apiError } from '@/lib/api-error';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { requireAuth } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { errorLogs, tenants, users } from '@/drizzle/schema';
import { eq, and, sql, desc, inArray } from 'drizzle-orm';
import { withApiRoute } from '@/lib/api/with-api-route';
import { logError } from '@/lib/errors-server';
import { parseLimitOffset } from '@/lib/api/query-params';
import { errorFingerprint, getCachedIssueUrl } from '@/lib/errors/github-issue';
import { getEffectiveGitHubIssueConfig, rowToRouteErrorInput } from '@/lib/errors/github-config';

export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isSuperAdmin) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    const { searchParams } = new URL(request.url);
    const level = searchParams.get('level');
    const resolved = searchParams.get('resolved');
    const { limit } = parseLimitOffset(searchParams, { defaultLimit: 50, maxLimit: 200 });

    const filters = [];
    if (level) {
      filters.push(eq(errorLogs.level, level));
    }
    if (resolved !== null && resolved !== '') {
      filters.push(eq(errorLogs.resolved, resolved === 'true'));
    }

    const [errors, summary] = await Promise.all([
      db
        .select({
          id: errorLogs.id,
          level: errorLogs.level,
          code: errorLogs.code,
          message: errorLogs.message,
          tenant_id: errorLogs.tenantId,
          user_id: errorLogs.userId,
          stack: errorLogs.stack,
          context: errorLogs.context,
          resolved: errorLogs.resolved,
          resolved_at: errorLogs.resolvedAt,
          created_at: errorLogs.createdAt,
          tenant_name: tenants.name,
          user_email: users.email,
        })
        .from(errorLogs)
        .leftJoin(tenants, eq(tenants.id, errorLogs.tenantId))
        .leftJoin(users, eq(users.id, errorLogs.userId))
        .where(and(...filters))
        .orderBy(desc(errorLogs.createdAt))
        .limit(limit),

      db
        .select({
          // All-time backlog. Kept in the payload for existing consumers, but no
          // longer what the summary cards show: an unresolved row from months
          // ago says nothing about the incident in front of the operator.
          fatal_unresolved: sql<number>`count(*) FILTER (WHERE NOT ${errorLogs.resolved} AND ${errorLogs.level} = 'fatal')::int`,
          error_unresolved: sql<number>`count(*) FILTER (WHERE NOT ${errorLogs.resolved} AND ${errorLogs.level} = 'error')::int`,
          warn_unresolved: sql<number>`count(*) FILTER (WHERE NOT ${errorLogs.resolved} AND ${errorLogs.level} = 'warning')::int`,
          // What the cards count: unresolved, same 24-hour window as last_day.
          // Without the window a cron failing every minute for a week read as
          // thousands of "current" errors.
          fatal_recent: sql<number>`count(*) FILTER (WHERE NOT ${errorLogs.resolved} AND ${errorLogs.level} = 'fatal' AND ${errorLogs.createdAt} > now() - interval '24 hours')::int`,
          error_recent: sql<number>`count(*) FILTER (WHERE NOT ${errorLogs.resolved} AND ${errorLogs.level} = 'error' AND ${errorLogs.createdAt} > now() - interval '24 hours')::int`,
          warn_recent: sql<number>`count(*) FILTER (WHERE NOT ${errorLogs.resolved} AND ${errorLogs.level} = 'warning' AND ${errorLogs.createdAt} > now() - interval '24 hours')::int`,
          last_hour: sql<number>`count(*) FILTER (WHERE ${errorLogs.createdAt} > now() - interval '1 hour')::int`,
          last_day: sql<number>`count(*) FILTER (WHERE ${errorLogs.createdAt} > now() - interval '24 hours')::int`,
        })
        .from(errorLogs)
        .then(rows => rows[0])
        .catch((e) => {
          void logError({ error: e, context: 'superadmin/errors summary query' });
          // Not five zeros: a failed count read is unknown, and the page can
          // tell by the field being absent (the contract may only shrink, so
          // there is no extra flag to add).
          return null;
        }),
    ]);

    // #1093: standard { data, meta, ... } envelope; legacy errors/summary kept
    // for backwards compatibility with existing error-log consumers.
    const githubCfg = await getEffectiveGitHubIssueConfig().catch(() => null);
    const enrichedErrors = errors.map((row) => {
      const input = rowToRouteErrorInput(row);
      const fingerprint = errorFingerprint({ message: input.message, context: input.context });
      const ctxObj =
        row.context && typeof row.context === 'object' && !Array.isArray(row.context)
          ? (row.context as Record<string, unknown>)
          : null;
      const storedUrl = typeof ctxObj?.['githubIssueUrl'] === 'string' ? ctxObj['githubIssueUrl'] : null;
      return {
        ...row,
        fingerprint,
        github_issue_url: storedUrl || getCachedIssueUrl(fingerprint) || null,
      };
    });

    const github = githubCfg
      ? {
          configured: githubCfg.configured,
          tokenConfigured: githubCfg.tokenConfigured,
          repo: githubCfg.repo,
          repoValid: githubCfg.repoValid,
          minLevel: githubCfg.minLevel,
          autoReport: githubCfg.autoReport,
        }
      : {
          configured: false,
          tokenConfigured: false,
          repo: '',
          repoValid: false,
          minLevel: 'error' as const,
          autoReport: true,
        };

    return NextResponse.json({
      data: enrichedErrors,
      meta: summary ?? undefined,
      errors: enrichedErrors,
      // Absent (not zeros) when the count read failed, so the cards can render
      // “unread” instead of a firm 0.
      summary: summary ?? undefined,
      github,
    });
 
 
  } catch (err) {
    await logError({ error: err, context: 'superadmin/errors GET', requestMethod: 'GET' });
    return apiError(err);
  }
});

const createErrorSchema = z.object({
  level: z.string().optional().default('error'),
  code: z.string().optional().nullable(),
  message: z.string().optional().nullable(),
  tenant_id: z.string().optional().nullable(),
  stack: z.string().optional().nullable(),
  context: z.any().optional().nullable(),
});

const resolveErrorSchema = z.object({
  id: z.string().optional(),
  // A grouped row resolves every occurrence it shows in one request. Bounded
  // to the list's own maximum page size so one body cannot name the table.
  ids: z.array(z.string()).max(200).optional(),
  resolveAll: z.boolean().optional(),
  level: z.string().optional(),
});

export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isSuperAdmin) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    const body = await readJsonBody(request);
    const validated = validateBody(createErrorSchema, body);
    if (validated instanceof NextResponse) return validated;
    const { level = 'error', code, message, tenant_id, stack, context } = validated.data;
    await db.insert(errorLogs).values({
      level,
      code: code || null,
      message: message || '',
      tenantId: tenant_id || null,
      stack: stack || null,
      context: context || null,
    });
    return NextResponse.json({ ok: true }, { status: 201 });
  } catch (err) {
    await logError({ error: err, context: 'superadmin/errors POST', requestMethod: 'POST' });
    return NextResponse.json({
      error: 'Failed to log error',
      ...(process.env.NODE_ENV === 'development' ? { details: err instanceof Error ? err.message : String(err) } : {}),
    }, { status: 500 });
  }
});

export const PATCH = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isSuperAdmin) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    const body = await readJsonBody(request);
    const validated = validateBody(resolveErrorSchema, body);
    if (validated instanceof NextResponse) return validated;
    const { id, ids, resolveAll, level } = validated.data;
    
    if (resolveAll) {
      const filters = [eq(errorLogs.resolved, false)];
      if (level) filters.push(eq(errorLogs.level, level));

      await db
        .update(errorLogs)
        .set({ resolved: true, resolvedAt: new Date(), resolvedBy: ctx.userId })
        .where(and(...filters));
    } else if (ids?.length) {
      // Grouped row: resolve every occurrence the operator was shown.
      await db
        .update(errorLogs)
        .set({ resolved: true, resolvedAt: new Date(), resolvedBy: ctx.userId })
        .where(inArray(errorLogs.id, ids));
    } else if (id) {
      await db
        .update(errorLogs)
        .set({ resolved: true, resolvedAt: new Date(), resolvedBy: ctx.userId })
        .where(eq(errorLogs.id, id));
    }
    
    return NextResponse.json({ ok: true });
 
 
  } catch (err) {
    await logError({ error: err, context: 'superadmin/errors PATCH', requestMethod: 'PATCH' });
    return apiError(err);
  }
});

