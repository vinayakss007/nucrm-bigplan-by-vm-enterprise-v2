/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { sendCriticalErrorAlert } from '@/lib/critical-error-alert';
import { getCurrentRequestId } from '@/lib/tenant/request-context';
import { InvalidJsonBodyError } from '@/lib/errors-shared';
import { clientErrorFromDbCode, currentHttpMethod } from '@/lib/api/db-client-error';
import {
  MAX_STORED_MESSAGE,
  MAX_STORED_STACK,
  errorStackText,
  errorText,
  redactedErrorForSinks,
  redactQueryParams,
  truncateForStore,
} from '@/lib/error-redaction';

type ErrorLevel = 'warning' | 'error' | 'fatal';

// Map our error levels onto Sentry severity levels.
const SENTRY_LEVEL: Record<ErrorLevel, 'warning' | 'error' | 'fatal'> = {
  warning: 'warning',
  error: 'error',
  fatal: 'fatal',
};

/**
 * Best-effort forward to Sentry (#observability). logError is the single funnel
 * every structured server error flows through, but historically it only wrote
 * the DB — so the external "assist" view (Sentry) never saw these errors and
 * there was no way to correlate a DB row with a Sentry event or a request.
 *
 * This forwards the SAME error to Sentry with the requestId as a tag/context so
 * an operator can pivot: superadmin/errors row  ⇄  Sentry issue  ⇄  request id.
 * It is dynamically imported and fully guarded: if Sentry is not installed or
 * not initialized (no DSN), this is a no-op and the DB write is unaffected.
 */
async function forwardToSentry(opts: {
  error: unknown;
  level: ErrorLevel;
  context?: string;
  tenantId?: string;
  userId?: string;
  requestId?: string;
  metadata?: Record<string, unknown>;
  requestUrl?: string;
  requestMethod?: string;
}): Promise<void> {
  try {
    const Sentry = await import('@sentry/nextjs').catch(() => null);
    if (!Sentry?.captureException) return;
    Sentry.captureException(opts.error, {
      level: SENTRY_LEVEL[opts.level],
      tags: {
        source: 'logError',
        context: opts.context,
        requestId: opts.requestId,
        tenantId: opts.tenantId,
      },
      user: opts.userId ? { id: opts.userId } : undefined,
      extra: {
        requestUrl: opts.requestUrl,
        requestMethod: opts.requestMethod,
        ...opts.metadata,
      },
    });
  } catch {
    // Never let observability forwarding break the caller.
  }
}

// Map our error levels onto the Grafana/Loki client's log levels.
const LOKI_LEVEL: Record<ErrorLevel, 'warn' | 'error'> = {
  warning: 'warn',
  error: 'error',
  fatal: 'error',
};

/**
 * Best-effort forward to Grafana Cloud / Loki (#observability). Complements the
 * Sentry forward: Loki gives a queryable log view of the SAME structured errors,
 * with the requestId label so a Loki entry ⇄ error_logs row ⇄ Sentry issue all
 * line up.
 *
 * Gated on GRAFANA_ENABLED==='true' — checked HERE, before touching the client,
 * so when Grafana is off this is a genuine no-op (the client's disabled path
 * would otherwise console.log every error). Dynamically imported and fully
 * guarded so a push failure can never affect the DB write or the caller.
 */
async function forwardToLoki(opts: {
  error: unknown;
  level: ErrorLevel;
  message: string;
  context?: string;
  tenantId?: string;
  userId?: string;
  requestId?: string;
  metadata?: Record<string, unknown>;
  requestUrl?: string;
  requestMethod?: string;
  stack?: string;
}): Promise<void> {
  if (process.env['GRAFANA_ENABLED'] !== 'true') return;
  try {
    const mod = await import('@/lib/grafana').catch(() => null);
    if (!mod?.metrics?.log) return;
    mod.metrics.log(LOKI_LEVEL[opts.level], opts.message, {
      context: opts.context,
      requestId: opts.requestId,
      tenantId: opts.tenantId,
      userId: opts.userId,
      requestUrl: opts.requestUrl,
      requestMethod: opts.requestMethod,
      stack: opts.stack,
      ...opts.metadata,
    });
  } catch {
    // Never let observability forwarding break the caller.
  }
}

/**
 * Best-effort forward to the issue tracker (#3269). Complements Sentry and
 * Loki: those are views, an issue is a queue entry a human is expected to act
 * on. Gated on `GITHUB_ISSUES_TOKEN` + `GITHUB_ISSUES_REPO` inside the module,
 * deduplicated by a stable fingerprint + cooldown, and guarded end to end — a
 * filing failure is a warn line, never a throw and never a caller-visible delay
 * beyond its own 8s timeout.
 */
async function forwardToGitHubIssue(opts: {
  message: string;
  level: ErrorLevel;
  context?: string;
  tenantId?: string;
  userId?: string;
  requestId?: string;
  requestUrl?: string;
  requestMethod?: string;
  stack?: string;
  source?: string;
  code?: string;
  errorCauses?: { code?: string | null; message?: string; constraint?: string }[];
  metadata?: Record<string, unknown>;
  id?: string;
  createdAt?: string;
}): Promise<void> {
  try {
    // #4340 / #2128: a vitest run must NEVER file production GitHub issues.
    // `logError`'s testMode only diverts the DB row; external sinks are
    // separate. `fileErrorIssue`'s `#2128` test-mode return is bypassed when
    // `forwardToGitHubIssue` passes an explicit `config` (which it does when
    // `GITHUB_ISSUES_TOKEN` + repo are set in the test env), so guard HERE.
    // Opt-in tests for `fileErrorIssue` itself still work (they don't go
    // through `logError`). `captureToSentry:false` is the per-call opt-out;
    // this is the test-runtime guard.
    const testMode = process.env.VITEST === 'true' || process.env.NODE_ENV === 'test';
    if (testMode) return;

    const [mod, cfgMod] = await Promise.all([
      import('@/lib/errors/github-issue').catch(() => null),
      import('@/lib/errors/github-config').catch(() => null),
    ]);
    if (!mod?.fileErrorIssue) return;
    const cfg = cfgMod?.getEffectiveGitHubIssueConfig
      ? await cfgMod.getEffectiveGitHubIssueConfig()
      : null;
    if (cfg && (!cfg.configured || !cfg.autoReport)) return;

    const result = await mod.fileErrorIssue(
      {
        message: opts.message,
        level: opts.level,
        context: opts.context,
        tenantId: opts.tenantId,
        userId: opts.userId,
        requestId: opts.requestId,
        requestUrl: opts.requestUrl,
        requestMethod: opts.requestMethod,
        stack: opts.stack,
        source: opts.source,
        code: opts.code,
        errorCauses: opts.errorCauses,
        metadata: opts.metadata,
        id: opts.id,
        createdAt: opts.createdAt,
      },
      cfg?.token && cfg.repoValid
        ? { config: { token: cfg.token, repo: cfg.repo, minLevel: cfg.minLevel } }
        : undefined,
    );
    if (result.outcome === 'failed') {
      console.warn(`[errors-server] GitHub issue filing failed (${result.error ?? 'unknown'})`);
    }
  } catch {
    // Never let observability forwarding break the caller.
  }
}

function getSourceLocation(): { file: string; line: number; function: string } | null {
  const err = new Error();
  const stack = err.stack?.split('\n');
  if (!stack) return null;
  const caller = stack[3] || stack[2] || '';
  const match = caller.match(/at\s+(?:(.+?)\s+\()?(?:(.+?):(\d+):\d+)\)?/);
  if (!match) return null;
  return {
    function: match[1] || '<anonymous>',
    file: match[2] || '',
    line: parseInt(match[3] || '0', 10),
  };
}

/**
 * Walk a wrapped error's `cause` chain collecting what each level knows.
 *
 * Same walk `lib/api/db-client-error.ts` does for status mapping: the SQLSTATE
 * only ever lives on the inner pg error, never on drizzle's QueryFailedError.
 * Bounded so a pathological chain cannot spin, and self-cause guarded.
 */
function errorCauseChain(error: unknown): { code: string | null; message: string; constraint?: string }[] {
  const chain: { code: string | null; message: string; constraint?: string }[] = [];
  let current: unknown = error instanceof Error ? error.cause : undefined;
  for (let depth = 0; depth < 4 && current; depth += 1) {
    if (typeof current === 'string') {
      chain.push({ code: null, message: current });
      break;
    }
    const e = current as { code?: unknown; sqlstate?: unknown; message?: unknown; constraint?: unknown; cause?: unknown };
    const code = typeof e.code === 'string' ? e.code : typeof e.sqlstate === 'string' ? e.sqlstate : null;
    const text = typeof e.message === 'string' ? redactQueryParams(e.message) : '';
    if (code || text) {
      chain.push({ code, message: text, ...(typeof e.constraint === 'string' ? { constraint: e.constraint } : {}) });
    }
    if (e.cause === current) break;
    current = e.cause;
  }
  return chain;
}

export async function logError(opts: {
  error: unknown;
  context?: string;
  tenantId?: string;
  userId?: string;
  level?: ErrorLevel;
  metadata?: Record<string, unknown>;
  requestUrl?: string;
  requestMethod?: string;
  sourceFile?: string;
  /** Correlation id; defaults to the current request's id from AsyncLocalStorage. */
  requestId?: string;
  /** Set false to skip the external forwards (Sentry + Loki + the issue tracker) for a noisy expected error. Default true. The DB row is still written. */
  captureToSentry?: boolean;
}): Promise<void> {
  let insertedId: string | undefined;
  let insertedCreatedAt: Date | undefined;
  // A malformed JSON body is the caller's error and every renderer already
  // answers it with a 400. Skipping the error_logs row, the Sentry capture and
  // the critical-alert keeps clients from paging anyone.
  if (opts.error instanceof InvalidJsonBodyError) return;
  // A query refusal the HTTP layer already answers as 4xx (bad uuid,
  // duplicate, dangling reference, CHECK) is a caller mistake, not a platform
  // incident. Keep the row for the operator, but as a warning and without the
  // external sinks, unless the caller chose a level explicitly.
  const clientClassified = opts.level === undefined
    ? clientErrorFromDbCode(opts.error, currentHttpMethod() ?? 'POST')
    : null;
  const level: ErrorLevel = opts.level ?? (clientClassified ? 'warning' : 'error');
  const capture = opts.captureToSentry ?? !clientClassified;
  const msg = errorText(opts.error);
  // #44: drizzle's node-postgres driver rethrows as QueryFailedError — the SQL
  // text becomes `message` and the pg error, the only object holding the
  // SQLSTATE, moves to `cause`. Storing the top message alone made every RLS
  // refusal, FK violation and CHECK drift read as "Failed query: select …",
  // with the one line that explained it dropped. End the stored message with the
  // root cause and keep the whole chain structured alongside it.
  const causes = errorCauseChain(opts.error);
  const root = causes.length > 0 ? causes[causes.length - 1] : null;
  // #62: that same QueryFailedError appends `params: <every bound value>`, so
  // the stored row carried the tenant's data — 82,345 of the 82,645 characters
  // in the worst preprod row. Redaction happens here, at the one funnel every
  // structured server error flows through, rather than at each call site.
  const message = truncateForStore(
    root && root.message && !msg.includes(root.message)
      ? `${msg} | caused by ${root.code ? `${root.code}: ` : ''}${root.message}`
      : msg,
    MAX_STORED_MESSAGE,
  );
  const stack = truncateForStore(errorStackText(opts.error) ?? '', MAX_STORED_STACK) || undefined;
  const source = opts.sourceFile ? null : getSourceLocation();
  // Correlate the DB row, the Sentry event, and the request. The proxy/auth
  // middleware put the id in AsyncLocalStorage; callers may still override.
  const requestId = opts.requestId ?? getCurrentRequestId();

  try {
    const { db } = await import('@/drizzle/db');
    // #2128: vitest runs sometimes execute against the shared pre-prod DB — an
    // unmocked write from a test pollutes production error_logs and Sentry.
    // Skip the DB mirror in test mode unless the caller mocked `db.insert`
    // (those unit tests legitimately assert the write happened).
    const testMode = process.env.VITEST === 'true' || process.env.NODE_ENV === 'test';
    const mockedInsert = typeof (db as unknown as { insert?: { _isMockFunction?: unknown } }).insert?.['_isMockFunction'] === 'boolean';
    if (testMode && !mockedInsert) {
      console.log(JSON.stringify({
        source: 'logError.test-mode',
        outcome: 'db_write_skipped',
        level,
        message,
        context: opts.context ?? null,
        requestId: requestId ?? null,
      }));
    } else {
      // Loaded with the driver rather than at module scope: `logger` imports this
      // module, and `drizzle/schema/support` pulls in core/crm/comm/sla — which call
      // the real `sql`/`relations` — into the graph of every file that logs.
      const { errorLogs } = await import('@/drizzle/schema/support');
      insertedId = crypto.randomUUID();
      insertedCreatedAt = new Date();
      await db.insert(errorLogs).values({
      id: insertedId,
      createdAt: insertedCreatedAt,
      tenantId: opts.tenantId ?? null,
      userId: opts.userId ?? null,
      level,
      message,
      stack: stack ?? null,
      code: root?.code ?? null,
      context: {
        context: opts.context,
        source: opts.sourceFile || (source ? `${source.file}:${source.line} (${source.function})` : null),
        requestId,
        requestUrl: opts.requestUrl,
        requestMethod: opts.requestMethod,
        ...(causes.length > 0 ? { errorCauses: causes } : {}),
        ...opts.metadata,
      },
    });
    }
 
  } catch (err) {
    // #2129: during pool saturation the DB write fails on exactly the worst
    // errors. Never swallow the incident — emit a structured one-line JSON
    // record to stdout so promtail/Loki keep a queryable copy.
    console.error(JSON.stringify({
      source: 'logError.fallback',
      outcome: 'db_write_failed',
      level,
      message,
      context: opts.context ?? null,
      requestId: requestId ?? null,
      tenantId: opts.tenantId ?? null,
      userId: opts.userId ?? null,
      requestUrl: opts.requestUrl ?? null,
      requestMethod: opts.requestMethod ?? null,
      writeFailureCause: err instanceof Error ? err.message : String(err),
      stack: stack ?? null,
    }));
  }

  // External "assist" views — forward the same error out-of-band (best-effort).
  // `captureToSentry:false` quiets ALL external sinks (Sentry + Loki + the
  // issue tracker) for noisy expected errors; the DB row is always written above
  // regardless.
  if (capture) {
    await forwardToSentry({
      // The raw Error is not passed on: Sentry renders `event.message` from
      // error.message, which for a failed query is the parameter dump. The copy
      // keeps name, stack and the deepest cause (the SQLSTATE).
      error: redactedErrorForSinks(opts.error, message),
      level,
      context: opts.context,
      tenantId: opts.tenantId,
      userId: opts.userId,
      requestId,
      metadata: opts.metadata,
      requestUrl: opts.requestUrl,
      requestMethod: opts.requestMethod,
    });
    await forwardToLoki({
      error: opts.error,
      level,
      message,
      context: opts.context,
      tenantId: opts.tenantId,
      userId: opts.userId,
      requestId,
      metadata: opts.metadata,
      requestUrl: opts.requestUrl,
      requestMethod: opts.requestMethod,
      stack,
    });
    // #3269 — the redacted message, not the raw error: the issue body is a
    // published artifact, and `message` is what `truncateForStore` already ran
    // through the redaction funnel above.
    await forwardToGitHubIssue({
      message,
      level,
      context: opts.context,
      tenantId: opts.tenantId,
      userId: opts.userId,
      requestId,
      requestUrl: opts.requestUrl,
      requestMethod: opts.requestMethod,
      stack,
      source: opts.sourceFile || (source ? `${source.file}:${source.line} (${source.function})` : undefined),
      code: root?.code ?? undefined,
      errorCauses: causes.length > 0 ? causes : undefined,
      metadata: opts.metadata,
      id: insertedId,
      createdAt: insertedCreatedAt ? insertedCreatedAt.toISOString() : new Date().toISOString(),
    });
  }

  if (level === 'fatal') {
    sendCriticalErrorAlert({ error: opts.error, level, context: opts.context }).catch((e) => console.error('[errors-server] Failed to send critical alert:', e));
  }
}

export async function withErrorLogging<T>(
  fn: () => Promise<T>,
  context: string,
  meta?: { tenantId?: string; userId?: string }
): Promise<T | null> {
  try {
    return await fn();
  } catch (err) {
    await logError({ error: err, context, ...meta });
    return null;
  }
}

/**
 * Safely extract { tenantId, userId } from an auth context that may be a
 * resolved AuthContext, a NextResponse (auth failed), or undefined (requireAuth
 * threw before assignment). Used in catch blocks so #1063 structured logging
 * can attach tenant/user without extra null-checking noise at each call site.
 */
export function tenantMeta(
  ctx: unknown,
): { tenantId?: string; userId?: string } {
  if (ctx && typeof ctx === 'object' && 'tenantId' in ctx) {
    const c = ctx as { tenantId?: string; userId?: string };
    return { tenantId: c.tenantId, userId: c.userId };
  }
  return {};
}
