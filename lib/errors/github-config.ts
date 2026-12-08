/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

import {
  DEFAULT_GITHUB_REPO,
  isValidGitHubRepo,
  type IssueLevel,
  type RouteErrorIssueInput,
} from '@/lib/errors/github-issue';

export const GITHUB_SETTINGS_KEYS = [
  'github_issues_repo',
  'github_issues_min_level',
  'github_issues_auto_report',
] as const;

export interface EffectiveGitHubIssueConfig {
  tokenConfigured: boolean;
  token: string | null;
  repo: string;
  repoValid: boolean;
  minLevel: IssueLevel;
  autoReport: boolean;
  configured: boolean;
}

export interface ErrorLogRowLike {
  id?: string;
  level: string;
  code?: string | null;
  message: string;
  stack?: string | null;
  context?: unknown;
  tenantId?: string | null;
  tenant_id?: string | null;
  userId?: string | null;
  user_id?: string | null;
  createdAt?: Date | string | null;
  created_at?: Date | string | null;
}

const CONFIG_TTL_MS = 30_000;

let cachedDbSettings: {
  expiresAt: number;
  values: Record<string, string>;
} | null = null;

/** Clear the cached platform_settings read after a Super Admin update. */
export function invalidateGitHubIssueConfigCache(): void {
  cachedDbSettings = null;
}

function normalizeLevel(raw: string | undefined): IssueLevel {
  const v = (raw ?? 'error').trim().toLowerCase();
  if (v === 'warning' || v === 'fatal') return v;
  return 'error';
}

async function readDbGitHubSettings(): Promise<Record<string, string>> {
  if (process.env.VITEST === 'true' || process.env.NODE_ENV === 'test') {
    return {};
  }
  const now = Date.now();
  if (cachedDbSettings && now < cachedDbSettings.expiresAt) {
    return cachedDbSettings.values;
  }
  try {
    const { withSecurityContext } = await import('@/lib/db/rls');
    const { platformSettings } = await import('@/drizzle/schema/platform');
    const { and, inArray, isNull } = await import('drizzle-orm');
    const rows = await withSecurityContext(async (tx) =>
      tx
        .select({ key: platformSettings.key, value: platformSettings.value })
        .from(platformSettings)
        .where(and(isNull(platformSettings.tenantId), inArray(platformSettings.key, [...GITHUB_SETTINGS_KEYS]))),
    );

    const values: Record<string, string> = {};
    for (const row of rows) {
      values[row.key] = typeof row.value === 'string' ? row.value : JSON.stringify(row.value);
    }
    cachedDbSettings = { expiresAt: now + CONFIG_TTL_MS, values };
    return values;
  } catch {
    return {};
  }
}

/**
 * Resolve the effective GitHub error-reporting configuration:
 * - `token` always comes from `process.env.GITHUB_ISSUES_TOKEN` (never stored in DB).
 * - `repo`, `minLevel`, and `autoReport` read from `platform_settings` when set,
 *   falling back to env vars (`GITHUB_ISSUES_REPO`, `GITHUB_ISSUES_MIN_LEVEL`) and safe defaults.
 */
export async function getEffectiveGitHubIssueConfig(
  env: Record<string, string | undefined> = process.env,
): Promise<EffectiveGitHubIssueConfig> {
  const dbSettings = await readDbGitHubSettings();
  const token = env['GITHUB_ISSUES_TOKEN']?.trim() || null;
  const repo =
    dbSettings['github_issues_repo']?.trim() ||
    env['GITHUB_ISSUES_REPO']?.trim() ||
    DEFAULT_GITHUB_REPO;
  const minLevel = normalizeLevel(
    dbSettings['github_issues_min_level'] || env['GITHUB_ISSUES_MIN_LEVEL'],
  );
  const autoRaw = dbSettings['github_issues_auto_report'];
  const autoReport = autoRaw !== undefined ? autoRaw !== 'false' : true;

  const tokenConfigured = Boolean(token);
  const repoValid = isValidGitHubRepo(repo);

  return {
    tokenConfigured,
    token,
    repo,
    repoValid,
    minLevel,
    autoReport,
    configured: tokenConfigured && repoValid,
  };
}

/** Convert an `error_logs` DB row into the shape `fileErrorIssue` / `buildGitHubNewIssueUrl` expects. */
export function rowToRouteErrorInput(row: ErrorLogRowLike): RouteErrorIssueInput {
  const ctx =
    row.context && typeof row.context === 'object' && !Array.isArray(row.context)
      ? (row.context as Record<string, unknown>)
      : {};

  const rawLevel = row.level.toLowerCase();
  const level: IssueLevel =
    rawLevel === 'fatal' ? 'fatal' : rawLevel === 'warning' || rawLevel === 'info' ? 'warning' : 'error';

  const contextStr =
    typeof ctx['context'] === 'string' && ctx['context'].trim()
      ? ctx['context']
      : typeof ctx['source'] === 'string' && ctx['source'].trim()
        ? ctx['source']
        : row.code || undefined;

  return {
    message: row.message || '(empty error message)',
    level,
    context: contextStr,
    requestId: typeof ctx['requestId'] === 'string' ? ctx['requestId'] : undefined,
    requestUrl: typeof ctx['requestUrl'] === 'string' ? ctx['requestUrl'] : undefined,
    requestMethod: typeof ctx['requestMethod'] === 'string' ? ctx['requestMethod'] : undefined,
    stack: row.stack ?? undefined,
    tenantId: (row.tenantId ?? row.tenant_id) ?? undefined,
    userId: (row.userId ?? row.user_id) ?? undefined,
    id: row.id ?? undefined,
    createdAt: row.createdAt
      ? new Date(row.createdAt).toISOString()
      : row.created_at
        ? new Date(row.created_at).toISOString()
        : undefined,
  };
}

/** Persist GitHub issue link metadata into `error_logs.context` without schema migration. */
export async function recordGitHubIssueOnErrorLog(
  id: string,
  meta: {
    url: string;
    fingerprint: string;
    reportedBy?: string;
    existingContext?: unknown;
  },
): Promise<void> {
  const { withSecurityContext } = await import('@/lib/db/rls');
  const { errorLogs } = await import('@/drizzle/schema/support');
  const { eq } = await import('drizzle-orm');

  const baseCtx =
    meta.existingContext && typeof meta.existingContext === 'object' && !Array.isArray(meta.existingContext)
      ? (meta.existingContext as Record<string, unknown>)
      : {};

  const merged = {
    ...baseCtx,
    githubIssueUrl: meta.url,
    githubFingerprint: meta.fingerprint,
    githubReportedAt: new Date().toISOString(),
    ...(meta.reportedBy ? { githubReportedBy: meta.reportedBy } : {}),
  };

  await withSecurityContext(async (tx) => {
    await tx.update(errorLogs).set({ context: merged }).where(eq(errorLogs.id, id));
  });
}
