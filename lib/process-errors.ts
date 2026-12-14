import { logger } from '@/lib/logger';
import { sendCriticalErrorAlert } from '@/lib/critical-error-alert';
import { logError } from '@/lib/errors-server';

let activeContext = 'process';

/**
 * Named module-level handlers (not inline arrows) so registration is
 * idempotent by listener-name inspection: a second call — Next.js dev/HMR
 * re-running instrumentation, a future entrypoint registering twice — must
 * not stack duplicate alert+exit paths. Name-based detection also survives
 * HMR module reloads, where a fresh module instance would defeat a
 * module-level boolean. Registration sites: instrumentation.ts (app),
 * worker.ts, scripts/cron-scheduler.ts — every long-lived process.
 */
/**
 * A client disconnecting mid-request surfaces in the Next.js server as an
 * uncaught `Error: aborted` from abortIncoming (node:_http_server) — routine
 * browser/Playwright socket churn, not a dying process. Shutting down on it
 * took the whole server down (E2E ERR_CONNECTION_REFUSED for every page
 * after the first aborted goto). Log it and stay alive; Next.js has already
 * torn the request down.
 */
function isBenignClientAbort(err: Error): boolean {
  return err.message === 'aborted'
    && typeof err.stack === 'string'
    && err.stack.includes('abortIncoming');
}

function nucrmUncaughtExceptionHandler(err: Error): void {
  if (isBenignClientAbort(err)) {
    logger.error(`[${activeContext}] client aborted request (benign, staying alive)`, {
      message: err.message,
      stack: err.stack,
    });
    return;
  }
  logger.error(`[${activeContext}] UNCAUGHT EXCEPTION — shutting down`, {
    message: err.message,
    stack: err.stack,
  });
  sendCriticalErrorAlert({ error: err, level: 'fatal', context: activeContext }).catch((alertErr) => void logError({ error: alertErr, context: 'process-errors:alert-fatal' }));
  // Give logger + alert a moment to flush, then exit
  setTimeout(() => process.exit(1), 500);
}

function nucrmUnhandledRejectionHandler(reason: unknown): void {
  const err = reason instanceof Error ? reason : new Error(String(reason));
  logger.error(`[${activeContext}] UNHANDLED REJECTION`, {
    message: err.message,
    stack: err.stack,
  });
  sendCriticalErrorAlert({ error: err, level: 'error', context: activeContext }).catch((alertErr) => void logError({ error: alertErr, context: 'process-errors:alert-error' }));
}

/**
 * Register process-level error handlers for uncaught exceptions and
 * unhandled promise rejections. Call once per Node.js process at startup
 * (worker.ts, scripts/cron-scheduler.ts, and instrumentation.ts for the
 * Next.js server). Idempotent: repeat calls are no-ops.
 *
 * After logging and alerting, an uncaught exception exits with code 1 so
 * the process manager (pm2 / Docker) can restart it cleanly. Unhandled
 * rejections log and alert without exiting — deliberately, since this
 * codebase has guarded fire-and-forget paths whose stray rejection must
 * not take the whole process down.
 */
export function registerProcessErrorHandlers(context: string): void {
  const alreadyRegistered = [...process.listeners('uncaughtException'), ...process.listeners('unhandledRejection')]
    .some((fn) => fn.name === 'nucrmUncaughtExceptionHandler' || fn.name === 'nucrmUnhandledRejectionHandler');
  if (alreadyRegistered) return;
  activeContext = context;
  process.on('uncaughtException', nucrmUncaughtExceptionHandler);
  process.on('unhandledRejection', nucrmUnhandledRejectionHandler);
}
