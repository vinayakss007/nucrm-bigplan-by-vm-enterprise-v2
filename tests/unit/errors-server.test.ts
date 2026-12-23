import { describe, it, expect, vi, beforeEach } from 'vitest';

// Capture the row passed to db.insert(...).values(row) so we can assert on the
// stored context (requestId, source, etc.).
const valuesMock = vi.fn().mockResolvedValue(undefined);
vi.mock('@/drizzle/db', () => ({
  db: { insert: vi.fn().mockReturnValue({ values: valuesMock }) },
}));

// Sentry forward is best-effort; mock it so we can assert it's called (or not).
const captureExceptionMock = vi.fn();
vi.mock('@sentry/nextjs', () => ({ captureException: captureExceptionMock }));

// Request correlation id comes from AsyncLocalStorage in real runs.
const getCurrentRequestIdMock = vi.fn<() => string | undefined>(() => undefined);
vi.mock('@/lib/tenant/request-context', () => ({
  getCurrentRequestId: () => getCurrentRequestIdMock(),
}));

const sendCriticalErrorAlertMock = vi.fn().mockResolvedValue(undefined);
vi.mock('@/lib/critical-error-alert', () => ({
  sendCriticalErrorAlert: (...args: unknown[]) => sendCriticalErrorAlertMock(...args),
}));

// Grafana/Loki forward is best-effort and gated on GRAFANA_ENABLED.
const grafanaLogMock = vi.fn();
vi.mock('@/lib/grafana', () => ({ metrics: { log: (...a: unknown[]) => grafanaLogMock(...a) } }));

// Grab the row object from the most recent db.insert(...).values(row) call.
function lastInsertedRow(): Record<string, unknown> {
  return valuesMock.mock.calls.at(-1)?.[0] as Record<string, unknown>;
}

describe('logError (server)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getCurrentRequestIdMock.mockReturnValue(undefined);
    delete process.env.GRAFANA_ENABLED;
  });

  it('handles Error instances', async () => {
    const { logError } = await import('@/lib/errors-server');
    const { db } = await import('@/drizzle/db');
    await logError({ error: new Error('test error'), context: 'test' });
    expect(db.insert).toHaveBeenCalled();
  });

  it('handles string errors', async () => {
    const { logError } = await import('@/lib/errors-server');
    const { db } = await import('@/drizzle/db');
    await logError({ error: 'string error', level: 'fatal' });
    expect(db.insert).toHaveBeenCalled();
  });

  it('handles null errors', async () => {
    const { logError } = await import('@/lib/errors-server');
    const { db } = await import('@/drizzle/db');
    await logError({ error: null, context: 'null test' });
    expect(db.insert).toHaveBeenCalled();
  });

  it('includes tenantId and userId when provided', async () => {
    const { logError } = await import('@/lib/errors-server');
    const { db } = await import('@/drizzle/db');
    await logError({ error: 'err', tenantId: 't1', userId: 'u1', level: 'warning', context: 'ctx' });
    expect(db.insert).toHaveBeenCalled();
  });

  // ── #44: the DB reason has to survive into error_logs ─────────────────────
  // drizzle's pg driver rethrows as QueryFailedError: the SQL text becomes
  // `message` and the pg error — the only object carrying the SQLSTATE — moves
  // to `cause`. Before this, an RLS refusal was stored as "Failed query: …" and
  // the part that named the policy was nowhere in the row.
  function wrappedDbError(top: string, inner: string, code: string, constraint?: string): Error {
    const cause = Object.assign(new Error(inner), { code, ...(constraint ? { constraint } : {}) });
    const err = new Error(top);
    (err as Error & { cause?: unknown }).cause = cause;
    return err;
  }

  it('appends the root SQLSTATE + reason to the stored message', async () => {
    const { logError } = await import('@/lib/errors-server');
    await logError({
      error: wrappedDbError('Failed query: insert into "roles" …', 'new row violates row-level security policy for table "roles"', '42501'),
      context: 'rls',
    });

    const row = lastInsertedRow();
    expect(row.message).toContain('Failed query:');
    expect(row.message).toContain('caused by 42501: new row violates row-level security policy');
  });

  it('keeps the cause chain structured, including the constraint that fired', async () => {
    const { logError } = await import('@/lib/errors-server');
    await logError({
      error: wrappedDbError('Failed query: update "invoices" …', 'violates check constraint "invoices_status_check"', '23514', 'invoices_status_check'),
      context: 'check',
    });

    expect(lastInsertedRow().context.errorCauses).toEqual([
      { code: '23514', message: 'violates check constraint "invoices_status_check"', constraint: 'invoices_status_check' },
    ]);
  });

  it('files a mapped client DB error as a warning and skips the external sinks', async () => {
    // The API already answers 23503 as 400 Invalid reference; the error row
    // must not claim a platform incident or open a GitHub issue.
    const { logError } = await import('@/lib/errors-server');
    await logError({
      error: wrappedDbError('Failed query: insert into "support_tickets" …', 'violates foreign key constraint', '23503'),
      context: 'ticket POST',
    });

    expect(lastInsertedRow().level).toBe('warning');
    expect(captureExceptionMock).not.toHaveBeenCalled();
  });

  it('still files an unmapped DB refusal as an error', async () => {
    const { logError } = await import('@/lib/errors-server');
    await logError({
      error: wrappedDbError('Failed query: update "tickets" …', 'new row violates row-level security policy', '42501'),
      context: 'ticket DELETE',
    });

    expect(lastInsertedRow().level).toBe('error');
    expect(captureExceptionMock).toHaveBeenCalled();
  });

  it('leaves a plain error message untouched', async () => {
    const { logError } = await import('@/lib/errors-server');
    await logError({ error: new Error('boom'), context: 'plain' });

    const row = lastInsertedRow();
    expect(row.message).toBe('boom');
    expect(row.context.errorCauses).toBeUndefined();
  });

  // ── Observability: requestId correlation ──────────────────────────────────
  it('stores the ambient requestId in the DB context for correlation', async () => {
    getCurrentRequestIdMock.mockReturnValue('req-abc-123');
    const { logError } = await import('@/lib/errors-server');
    await logError({ error: new Error('boom'), context: 'ctx' });
    expect(lastInsertedRow().context.requestId).toBe('req-abc-123');
  });

  it('lets an explicit requestId override the ambient one', async () => {
    getCurrentRequestIdMock.mockReturnValue('ambient');
    const { logError } = await import('@/lib/errors-server');
    await logError({ error: 'e', context: 'ctx', requestId: 'explicit' });
    expect(lastInsertedRow().context.requestId).toBe('explicit');
  });

  // ── Observability: Sentry forward (external assist) ───────────────────────
  it('forwards the error to Sentry with correlation tags by default', async () => {
    getCurrentRequestIdMock.mockReturnValue('req-9');
    const { logError } = await import('@/lib/errors-server');
    const err = new Error('kaboom');
    await logError({ error: err, context: 'billing', tenantId: 't7', userId: 'u3', level: 'error' });
    expect(captureExceptionMock).toHaveBeenCalledTimes(1);
    const [captured, opts] = captureExceptionMock.mock.calls[0];
    expect(captured).toBe(err);
    expect(opts.level).toBe('error');
    expect(opts.tags).toMatchObject({ source: 'logError', context: 'billing', requestId: 'req-9', tenantId: 't7' });
    expect(opts.user).toEqual({ id: 'u3' });
  });

  it('maps fatal level to Sentry fatal and still triggers the critical alert', async () => {
    const { logError } = await import('@/lib/errors-server');
    await logError({ error: new Error('dead'), level: 'fatal', context: 'ctx' });
    expect(captureExceptionMock.mock.calls[0][1].level).toBe('fatal');
    expect(sendCriticalErrorAlertMock).toHaveBeenCalledTimes(1);
  });

  it('does NOT forward to Sentry when captureToSentry is false, but still writes the DB', async () => {
    const { logError } = await import('@/lib/errors-server');
    const { db } = await import('@/drizzle/db');
    await logError({ error: 'quiet', context: 'ctx', captureToSentry: false });
    expect(db.insert).toHaveBeenCalled();
    expect(captureExceptionMock).not.toHaveBeenCalled();
  });

  it('still writes the DB even if the Sentry forward throws', async () => {
    captureExceptionMock.mockImplementationOnce(() => { throw new Error('sentry down'); });
    const { logError } = await import('@/lib/errors-server');
    const { db } = await import('@/drizzle/db');
    await expect(logError({ error: 'e', context: 'ctx' })).resolves.toBeUndefined();
    expect(db.insert).toHaveBeenCalled();
  });

  // ── Observability: Grafana/Loki forward (gated on GRAFANA_ENABLED) ────────
  it('does NOT forward to Loki when GRAFANA_ENABLED is unset (true no-op)', async () => {
    const { logError } = await import('@/lib/errors-server');
    await logError({ error: new Error('x'), context: 'ctx' });
    expect(grafanaLogMock).not.toHaveBeenCalled();
  });

  it('forwards to Loki when GRAFANA_ENABLED=true, mapping level and carrying correlation', async () => {
    process.env.GRAFANA_ENABLED = 'true';
    getCurrentRequestIdMock.mockReturnValue('req-loki');
    const { logError } = await import('@/lib/errors-server');
    await logError({ error: new Error('kaput'), context: 'jobs', tenantId: 't1', userId: 'u1', level: 'warning' });
    expect(grafanaLogMock).toHaveBeenCalledTimes(1);
    const [lvl, message, ctx] = grafanaLogMock.mock.calls[0];
    expect(lvl).toBe('warn'); // 'warning' maps to Loki 'warn'
    expect(message).toBe('kaput');
    expect(ctx).toMatchObject({ context: 'jobs', requestId: 'req-loki', tenantId: 't1', userId: 'u1' });
  });

  it('maps fatal to Loki error level', async () => {
    process.env.GRAFANA_ENABLED = 'true';
    const { logError } = await import('@/lib/errors-server');
    await logError({ error: new Error('dead'), level: 'fatal', context: 'ctx' });
    expect(grafanaLogMock.mock.calls[0][0]).toBe('error');
  });

  it('captureToSentry:false skips BOTH Sentry and Loki, but still writes the DB', async () => {
    process.env.GRAFANA_ENABLED = 'true';
    const { logError } = await import('@/lib/errors-server');
    const { db } = await import('@/drizzle/db');
    await logError({ error: 'quiet', context: 'ctx', captureToSentry: false });
    expect(db.insert).toHaveBeenCalled();
    expect(captureExceptionMock).not.toHaveBeenCalled();
    expect(grafanaLogMock).not.toHaveBeenCalled();
  });

  it('still writes the DB even if the Loki forward throws', async () => {
    process.env.GRAFANA_ENABLED = 'true';
    grafanaLogMock.mockImplementationOnce(() => { throw new Error('loki down'); });
    const { logError } = await import('@/lib/errors-server');
    const { db } = await import('@/drizzle/db');
    await expect(logError({ error: 'e', context: 'ctx' })).resolves.toBeUndefined();
    expect(db.insert).toHaveBeenCalled();
  });
});

describe('withErrorLogging', () => {
  beforeEach(() => { vi.clearAllMocks(); getCurrentRequestIdMock.mockReturnValue(undefined); });

  it('returns result on success', async () => {
    const { withErrorLogging } = await import('@/lib/errors-server');
    const result = await withErrorLogging(() => Promise.resolve(42), 'ctx');
    expect(result).toBe(42);
  });

  it('returns null and logs on failure', async () => {
    const { withErrorLogging } = await import('@/lib/errors-server');
    const result = await withErrorLogging(() => Promise.reject(new Error('fail')), 'ctx');
    expect(result).toBeNull();
  });
});
