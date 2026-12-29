/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { logError } from '@/lib/errors-server';

/** Subset of the Next.js `onRequestError` request argument that we store. */
export interface RequestErrorInfo {
  path: string;
  method: string;
}

/** Subset of the Next.js `onRequestError` context argument that we store. */
export interface RequestErrorContext {
  routerKind?: string;
  routePath?: string;
  routeType?: string;
  renderSource?: string;
  revalidateReason?: string | undefined;
}

/**
 * Write an uncaught server request error to `error_logs`.
 *
 * `instrumentation.ts` used to forward these to Sentry only. With Sentry
 * unconfigured (or down) an exception thrown while rendering a server
 * component or from a route handler without its own catch left no trace on the
 * superadmin Errors page. The row carries the Next.js `digest` so it can be
 * matched to the id shown on the client error boundary.
 *
 * `captureToSentry: false` because `Sentry.captureRequestError` already ran;
 * forwarding again would double-report. Never throws.
 */
export async function recordRequestError(
  err: unknown,
  request: RequestErrorInfo,
  context: RequestErrorContext,
): Promise<void> {
  try {
    const digest =
      err && typeof err === 'object' && 'digest' in err
        ? String((err as { digest?: unknown }).digest ?? '')
        : '';
    // Only the path: the query string can carry tokens and PII.
    const requestUrl = request.path.split('?')[0];
    await logError({
      error: err,
      context: `request-error:${context.routeType ?? 'unknown'}`,
      requestUrl,
      requestMethod: request.method,
      captureToSentry: false,
      metadata: {
        digest: digest || undefined,
        routerKind: context.routerKind,
        routePath: context.routePath,
        routeType: context.routeType,
        renderSource: context.renderSource,
      },
    });
  } catch {
    // Observability must not break request handling.
  }
}
