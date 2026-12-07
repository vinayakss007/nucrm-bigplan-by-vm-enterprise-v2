/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { apiError } from '@/lib/api-error';
import { apiFail } from '@/lib/api/api-envelope';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { eq, and, desc, inArray, sql } from 'drizzle-orm';
import { withSecurityContext } from '@/lib/db/rls';
import { errorLogs, platformSettings } from '@/drizzle/schema';
import { requireAuth } from '@/lib/auth/middleware';
import { withApiRoute } from '@/lib/api/with-api-route';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { uuidIdSchema } from '@/lib/validation/uuid';
import { logSuperAdminAction } from '@/lib/audit/super-admin';
import { logError } from '@/lib/errors-server';
import {
  buildGitHubNewIssueUrl,
  errorFingerprint,
  fileErrorIssue,
  isValidGitHubRepo,
} from '@/lib/errors/github-issue';
import {
  getEffectiveGitHubIssueConfig,
  invalidateGitHubIssueConfigCache,
  recordGitHubIssueOnErrorLog,
  rowToRouteErrorInput,
} from '@/lib/errors/github-config';

const singleReportSchema = z.object({
  action: z.literal('report').optional().default('report'),
  id: uuidIdSchema,
});

const batchReportSchema = z.object({
  action: z.literal('report_batch'),
  ids: z.array(uuidIdSchema).max(20).optional(),
  level: z.enum(['fatal', 'error', 'warning', 'info']).optional(),
  limit: z.coerce.number().int().min(1).max(15).optional().default(10),
});

const configureSchema = z.object({
  action: z.literal('configure'),
  repo: z
    .string()
    .trim()
    .refine(isValidGitHubRepo, 'Repository must be in "owner/repo" format'),
  minLevel: z.enum(['warning', 'error', 'fatal']),
  autoReport: z.boolean(),
});

const postSchema = z.union([configureSchema, batchReportSchema, singleReportSchema]);

const MAX_BATCH_ERRORS = 15;

export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isSuperAdmin) return NextResponse.json(apiFail('FORBIDDEN', 'Forbidden'), { status: 403 });

    const cfg = await getEffectiveGitHubIssueConfig();
    return NextResponse.json({
      configured: cfg.configured,
      tokenConfigured: cfg.tokenConfigured,
      repo: cfg.repo,
      repoValid: cfg.repoValid,
      minLevel: cfg.minLevel,
      autoReport: cfg.autoReport,
    });
  } catch (err) {
    await logError({ error: err, context: 'superadmin/errors/github GET', requestMethod: 'GET' });
    return apiError(err);
  }
});

export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isSuperAdmin) return NextResponse.json(apiFail('FORBIDDEN', 'Forbidden'), { status: 403 });

    const body = await readJsonBody(request);
    const validated = validateBody(postSchema, body);
    if (validated instanceof NextResponse) return validated;
    const payload = validated.data;

    if (payload.action === 'configure') {
      const entries = [
        { key: 'github_issues_repo', value: payload.repo, tenantId: null },
        { key: 'github_issues_min_level', value: payload.minLevel, tenantId: null },
        { key: 'github_issues_auto_report', value: String(payload.autoReport), tenantId: null },
      ];
      await withSecurityContext(async (tx) => {
        await tx
          .insert(platformSettings)
          .values(entries)
          .onConflictDoUpdate({
            target: [platformSettings.key],
            targetWhere: sql`${platformSettings.tenantId} is null`,
            set: { value: sql`EXCLUDED.value`, updatedAt: new Date() },
          });
      });
      invalidateGitHubIssueConfigCache();
      await logSuperAdminAction({
        adminId: ctx.userId,
        adminEmail: ctx.user?.email || '',
        action: 'settings.changed',
        metadata: { keys: entries.map((e) => e.key), repo: payload.repo, minLevel: payload.minLevel, autoReport: payload.autoReport },
      });
      const updated = await getEffectiveGitHubIssueConfig();
      return NextResponse.json({
        ok: true,
        configured: updated.configured,
        tokenConfigured: updated.tokenConfigured,
        repo: updated.repo,
        repoValid: updated.repoValid,
        minLevel: updated.minLevel,
        autoReport: updated.autoReport,
      });
    }

    const cfg = await getEffectiveGitHubIssueConfig();

    if (payload.action === 'report') {
      const [row] = await withSecurityContext(async (tx) =>
        tx
          .select()
          .from(errorLogs)
          .where(eq(errorLogs.id, payload.id))
          .limit(1),
      );

      if (!row) {
        return NextResponse.json(apiFail('NOT_FOUND', 'Error log not found'), { status: 404 });
      }

      const input = rowToRouteErrorInput(row);
      const fingerprint = errorFingerprint({ message: input.message, context: input.context });
      const fallbackUrl = cfg.repoValid ? buildGitHubNewIssueUrl(input, cfg.repo) : null;

      if (!cfg.configured || !cfg.token) {
        return NextResponse.json({
          ok: true,
          outcome: 'manual-fallback',
          configured: false,
          repo: cfg.repo,
          fallbackUrl,
          fingerprint,
        });
      }

      const result = await fileErrorIssue(input, {
        config: { token: cfg.token, repo: cfg.repo, minLevel: cfg.minLevel },
        skipCooldown: true,
        skipLevelFilter: true,
      });

      if (result.outcome === 'failed') {
        return NextResponse.json(
          apiFail('GITHUB_API_ERROR', result.error || 'Failed to file GitHub issue', {
            fallbackUrl,
            fingerprint,
          }),
          { status: 502 },
        );
      }

      if (result.url) {
        await recordGitHubIssueOnErrorLog(row.id, {
          url: result.url,
          fingerprint: result.fingerprint ?? fingerprint,
          reportedBy: ctx.user?.email ?? ctx.userId,
          existingContext: row.context,
        });
        await logSuperAdminAction({
          adminId: ctx.userId,
          adminEmail: ctx.user?.email || '',
          action: 'error.reported_to_github',
          metadata: { errorId: row.id, outcome: result.outcome, url: result.url, repo: cfg.repo },
        });
      }

      return NextResponse.json({
        ok: true,
        configured: true,
        outcome: result.outcome,
        url: result.url,
        fingerprint: result.fingerprint ?? fingerprint,
      });
    }

    // Batch report unresolved (or selected) errors
    if (!cfg.configured || !cfg.token) {
      return NextResponse.json({
        ok: true,
        outcome: 'manual-fallback',
        configured: false,
        repo: cfg.repo,
        created: 0,
        existing: 0,
        failed: 0,
      });
    }

    const filters = [eq(errorLogs.resolved, false)];
    if (payload.ids && payload.ids.length > 0) {
      filters.push(inArray(errorLogs.id, payload.ids));
    }
    if (payload.level) {
      filters.push(eq(errorLogs.level, payload.level));
    }

    const rows = await withSecurityContext(async (tx) =>
      tx
        .select()
        .from(errorLogs)
        .where(and(...filters))
        .orderBy(desc(errorLogs.createdAt))
        .limit(Math.min(payload.limit, MAX_BATCH_ERRORS)),
    );

    let created = 0;
    let existing = 0;
    let failed = 0;
    const seenFingerprints = new Map<string, string>();
    const results: Array<{ id: string; outcome: string; url?: string; error?: string }> = [];

    for (const row of rows) {
      const ctxObj =
        row.context && typeof row.context === 'object' && !Array.isArray(row.context)
          ? (row.context as Record<string, unknown>)
          : null;
      if (typeof ctxObj?.['githubIssueUrl'] === 'string' && ctxObj['githubIssueUrl']) {
        existing += 1;
        results.push({ id: row.id, outcome: 'already-linked', url: ctxObj['githubIssueUrl'] });
        continue;
      }

      const input = rowToRouteErrorInput(row);
      const fp = errorFingerprint({ message: input.message, context: input.context });
      const cachedBatchUrl = seenFingerprints.get(fp);
      if (cachedBatchUrl) {
        await recordGitHubIssueOnErrorLog(row.id, {
          url: cachedBatchUrl,
          fingerprint: fp,
          reportedBy: ctx.user?.email ?? ctx.userId,
          existingContext: row.context,
        });
        existing += 1;
        results.push({ id: row.id, outcome: 'deduped-existing', url: cachedBatchUrl });
        continue;
      }

      const res = await fileErrorIssue(input, {
        config: { token: cfg.token, repo: cfg.repo, minLevel: cfg.minLevel },
        skipCooldown: true,
        skipLevelFilter: true,
      });

      if (res.outcome === 'created') created += 1;
      else if (res.outcome === 'deduped-existing' || res.outcome === 'deduped-in-flight') existing += 1;
      else if (res.outcome === 'failed') failed += 1;

      if (res.url) {
        seenFingerprints.set(fp, res.url);
        await recordGitHubIssueOnErrorLog(row.id, {
          url: res.url,
          fingerprint: res.fingerprint ?? fp,
          reportedBy: ctx.user?.email ?? ctx.userId,
          existingContext: row.context,
        });
      }
      results.push({ id: row.id, outcome: res.outcome, url: res.url, error: res.error });
    }

    await logSuperAdminAction({
      adminId: ctx.userId,
      adminEmail: ctx.user?.email || '',
      action: 'errors.batch_reported_to_github',
      metadata: { repo: cfg.repo, total: rows.length, created, existing, failed },
    });

    return NextResponse.json({
      ok: true,
      configured: true,
      outcome: 'completed',
      repo: cfg.repo,
      total: rows.length,
      created,
      existing,
      failed,
      results,
    });
  } catch (err) {
    await logError({ error: err, context: 'superadmin/errors/github POST', requestMethod: 'POST' });
    return apiError(err);
  }
});
