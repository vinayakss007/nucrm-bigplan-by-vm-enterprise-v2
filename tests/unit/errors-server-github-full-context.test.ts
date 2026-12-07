import { beforeEach, describe, expect, it, vi } from 'vitest';

const fileErrorIssueMock = vi.fn(async () => ({ outcome: 'created' }));
const valuesMock = vi.fn(async () => undefined);
const insertMock = vi.fn(() => ({ values: valuesMock }));

vi.mock('@/drizzle/db', () => ({ db: { insert: insertMock } }));
vi.mock('@/drizzle/schema/support', () => ({ errorLogs: {} }));
vi.mock('@/lib/errors/github-issue', () => ({ fileErrorIssue: fileErrorIssueMock }));
vi.mock('@/lib/critical-error-alert', () => ({ sendCriticalErrorAlert: vi.fn(async () => undefined) }));
vi.mock('@/lib/tenant/request-context', () => ({ getCurrentRequestId: () => undefined }));
vi.mock('@sentry/nextjs', () => ({ captureException: vi.fn() }));
vi.mock('@/lib/grafana', () => ({ metrics: { log: vi.fn() } }));

describe('logError automated issue full context', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    insertMock.mockReturnValue({ values: valuesMock });
    valuesMock.mockResolvedValue(undefined);
  });

  it('forwards the same complete context recorded in Super Admin', async () => {
    const { logError } = await import('@/lib/errors-server');
    const cause = Object.assign(new Error('row-level security refused'), { code: '42501', constraint: 'tenant_isolation' });
    const error = new Error('Failed query: select * from deals', { cause });

    await logError({
      error,
      context: 'cron/scheduled-report-delivery',
      tenantId: 'tenant-1',
      userId: 'user-1',
      requestId: 'req-1',
      requestUrl: '/api/cron/scheduled-report-delivery',
      requestMethod: 'POST',
      sourceFile: 'app/api/cron/scheduled-report-delivery/route.ts:328 (report)',
      metadata: { reportId: 'report-1', frequency: 'daily', nested: { attempt: 2 } },
    });

    expect(valuesMock).toHaveBeenCalledTimes(1);
    const stored = valuesMock.mock.calls[0]?.[0] as unknown as { context: Record<string, unknown> };
    expect(fileErrorIssueMock).toHaveBeenCalledTimes(1);
    const issue = fileErrorIssueMock.mock.calls[0]?.[0] as unknown as { fullContext: Record<string, unknown> };
    expect(issue.fullContext).toEqual(stored.context);
    expect(issue.fullContext).toMatchObject({
      context: 'cron/scheduled-report-delivery',
      source: 'app/api/cron/scheduled-report-delivery/route.ts:328 (report)',
      requestId: 'req-1',
      requestUrl: '/api/cron/scheduled-report-delivery',
      requestMethod: 'POST',
      errorCauses: [{ code: '42501', message: 'row-level security refused', constraint: 'tenant_isolation' }],
      reportId: 'report-1',
      frequency: 'daily',
      nested: { attempt: 2 },
    });
  });
});
