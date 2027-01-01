import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

const mockSelectResult = vi.fn().mockResolvedValue([]);
// #3047: the due-scan became an ordered keyset loop — where() now chains
// through orderBy() before limit().
const mockSelectWhere = vi.fn().mockReturnValue({ orderBy: () => ({ limit: mockSelectResult }) });
const mockSelectFrom = vi.fn().mockReturnValue({ where: mockSelectWhere });
const mockUpdateWhere = vi.fn().mockResolvedValue([]);
const mockUpdateSet = vi.fn().mockReturnValue({ where: mockUpdateWhere });
const mockSendEmail = vi.fn().mockResolvedValue({ success: true });
const mockLock = { acquired: true, value: 'lock-1' };

type SweepResult = {
  visited: number;
  skipped: Array<{ tenantId: string; reason: string }>;
  failed: Array<{ tenantId: string; error: string }>;
};

const MOCK_TENANT_ID = 't1';

// Mirrors lib/cron/tenant-scope.ts: runs the sweep body once for a fixed
// tenant and records (rather than rethrows) a body that throws, so the route's
// per-tenant failure reporting can be asserted without a real database.
async function sweepOnce(
  _context: string,
  body: (tenantId: string) => Promise<void>,
): Promise<SweepResult> {
  const sweep: SweepResult = { visited: 0, skipped: [], failed: [] };
  try {
    await body(MOCK_TENANT_ID);
    sweep.visited = 1;
  } catch (err) {
    sweep.failed.push({
      tenantId: MOCK_TENANT_ID,
      error: err instanceof Error ? err.message : String(err),
    });
  }
  return sweep;
}

const mockSweepTenants = vi.fn(sweepOnce);

vi.mock('@/lib/cron/tenant-scope', () => ({
  sweepTenants: mockSweepTenants,
}));

vi.mock('@/drizzle/db', () => ({
  db: {
    select: vi.fn().mockReturnValue({ from: mockSelectFrom }),
    update: vi.fn().mockReturnValue({ set: mockUpdateSet }),
  },
}));

vi.mock('@/drizzle/schema', () => ({
  scheduledReports: {
    id: 'id',
    tenantId: 'tenant_id',
    name: 'name',
    type: 'type',
    frequency: 'frequency',
    recipients: 'recipients',
    format: 'format',
    status: 'status',
    deletedAt: 'deleted_at',
    nextRunAt: 'next_run_at',
    lastRunAt: 'last_run_at',
    updatedAt: 'updated_at',
  },
}));

vi.mock('drizzle-orm', () => ({
  eq: vi.fn(() => true),
  and: vi.fn(() => true),
  isNull: vi.fn(() => true),
  gt: vi.fn(() => true),
  sql: vi.fn((strings: TemplateStringsArray, ...values: unknown[]) => `SQL(${values.join(',')})`),
}));

vi.mock('@/lib/cache', () => ({
  acquireLock: vi.fn().mockResolvedValue(mockLock),
  releaseLock: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/lib/email/service', () => ({
  sendEmail: mockSendEmail,
}));

vi.mock('@/lib/errors-server', () => ({
  logError: vi.fn(),
}));

vi.mock('@/lib/audit', () => ({
  logAudit: vi.fn().mockResolvedValue(undefined),
}));

// Finder2 #1: the report runs as its creator. The DB half of the access rules
// is mocked; the pure recipient filter (scheduled-report-recipients) is real.
const CREATOR = {
  userId: 'u-creator', tenantId: 't1', roleSlug: 'manager',
  permissions: { 'contacts.export': true, 'deals.export': true } as Record<string, boolean>,
  isAdmin: false, isSuperAdmin: false,
};
const mockLoadMemberContext = vi.fn();
const mockActiveMemberEmails = vi.fn();
const mockProject = vi.fn(async (rows: Record<string, unknown>[]) => rows);
vi.mock('@/lib/reports/scheduled-report-access', () => ({
  loadMemberContext: mockLoadMemberContext,
  activeMemberEmails: mockActiveMemberEmails,
  canExportReportType: (ctx: { permissions: Record<string, boolean> }, type: string) =>
    ctx.permissions[`${type}.export`] === true,
  exportAccessFor: (ctx: { userId: string }, type: string) => ({
    scope: `SCOPE(${ctx.userId},${type})`,
    project: mockProject,
  }),
}));

vi.mock('@/lib/export', () => ({
  generateExportData: vi.fn().mockResolvedValue('name,email\nAcme,acme@example.com'),
}));

// Wrap the real renderReportPdf in a spy so tests can assert on real '%PDF-'
// bytes by default, yet still force a render failure to exercise the #1466
// retry-backoff path.
vi.mock('@/lib/pdf/render', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/pdf/render')>();
  return {
    ...actual,
    renderReportPdf: vi.fn(actual.renderReportPdf),
  };
});

function makeRequest(): NextRequest {
  return new Request('http://localhost/api/cron/scheduled-report-delivery', {
    method: 'POST',
    headers: { 'x-cron-secret': 'test-secret' },
  }) as unknown as NextRequest;
}

describe('scheduled report delivery cron', () => {
  beforeEach(async () => {
    process.env.CRON_SECRET = 'test-secret';
    vi.clearAllMocks();
    mockSelectResult.mockResolvedValue([]);
    mockUpdateWhere.mockResolvedValue([]);
    // clearAllMocks wipes implementations; restore the fixed-tenant sweep so
    // individual tests can still override it (e.g. reject the due query).
    mockSweepTenants.mockImplementation(sweepOnce);
    mockLoadMemberContext.mockResolvedValue(CREATOR);
    mockActiveMemberEmails.mockResolvedValue(new Set(['ops@acme.com', 'boss@acme.com', 'owner@example.com']));
    // clearAllMocks wipes the spy implementation; restore the real renderer so
    // PDF-format tests produce genuine '%PDF-' bytes unless a test overrides it.
    const actual = await vi.importActual<typeof import('@/lib/pdf/render')>('@/lib/pdf/render');
    const { renderReportPdf } = await import('@/lib/pdf/render');
    vi.mocked(renderReportPdf).mockImplementation(actual.renderReportPdf);
  });

  it('rejects requests without a valid cron secret', async () => {
    const { POST } = await import('@/app/api/cron/scheduled-report-delivery/route');
    const req = new Request('http://localhost/api/cron/scheduled-report-delivery', {
      method: 'POST',
    }) as unknown as NextRequest;

    const res = await POST(req);
    expect(res.status).toBe(401);
  });

  it('generates a CSV and emails recipients for due reports', async () => {
    mockSelectResult.mockResolvedValue([{
      id: 'r1',
      tenantId: 't1',
      name: 'Weekly Contacts',
      type: 'contacts',
      frequency: 'daily',
      recipients: ['ops@acme.com', 'boss@acme.com'],
      format: 'csv',
    }]);

    const { POST } = await import('@/app/api/cron/scheduled-report-delivery/route');
    const res = await POST(makeRequest());

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.delivered).toBe(1);
    // Per-tenant sweep reporting: one tenant visited, none skipped or failed.
    expect(body.ok).toBe(true);
    expect(body.tenants_checked).toBe(1);
    expect(body.tenants_skipped).toBe(0);
    expect(body.tenants_failed).toBe(0);
    // The sweep runs under this job's named context.
    expect(mockSweepTenants.mock.calls[0][0]).toBe('cron/scheduled-report-delivery');
    // The due-query WHERE carries an explicit tenant filter for the swept
    // tenant, so a NULL-tenant row can never be picked up by the wrong tenant.
    const { eq } = await import('drizzle-orm');
    expect(eq).toHaveBeenCalledWith('tenant_id', MOCK_TENANT_ID);

    expect(mockSendEmail).toHaveBeenCalledTimes(1);
    const payload = mockSendEmail.mock.calls[0][0] as {
      to: string[];
      subject: string;
      text: string;
      html: string;
      attachments?: Array<{ filename: string; content: Buffer | string; contentType?: string }>;
    };
    expect(payload.to).toEqual(['ops@acme.com', 'boss@acme.com']);
    expect(payload.subject).toContain('Weekly Contacts');

    // #1614: the CSV is delivered as a real .csv attachment whose bytes equal
    // the generated CSV — not inlined into an HTML <pre> block.
    expect(payload.attachments).toHaveLength(1);
    const csvAtt = payload.attachments![0];
    expect(csvAtt.filename).toBe('Weekly_Contacts.csv');
    expect(csvAtt.contentType).toBe('text/csv');
    expect(Buffer.isBuffer(csvAtt.content)).toBe(true);
    expect((csvAtt.content as Buffer).toString('utf8')).toBe('name,email\nAcme,acme@example.com');
    // No large CSV <pre> block remains in the HTML body.
    expect(payload.html).not.toContain('<pre');
    expect(payload.html).not.toContain('acme@example.com');

    // nextRunAt advanced + lastRunAt recorded
    expect(mockUpdateSet).toHaveBeenCalled();
    const setCall = mockUpdateSet.mock.calls[0][0] as Record<string, unknown>;
    expect(setCall).toHaveProperty('lastRunAt');
    expect(setCall).toHaveProperty('nextRunAt');
    expect(setCall.status).toBe('active');
  });

  it('attaches a real PDF file when the report format is pdf', async () => {
    mockSelectResult.mockResolvedValue([{
      id: 'r-pdf',
      tenantId: 't1',
      name: 'Monthly Deals',
      type: 'deals',
      frequency: 'monthly',
      recipients: ['ops@acme.com'],
      format: 'pdf',
    }]);

    const { POST } = await import('@/app/api/cron/scheduled-report-delivery/route');
    const res = await POST(makeRequest());

    expect(res.status).toBe(200);
    expect(mockSendEmail).toHaveBeenCalledTimes(1);
    const payload = mockSendEmail.mock.calls[0][0] as {
      attachments?: Array<{ filename: string; content: Buffer | string; contentType?: string }>;
    };
    expect(payload.attachments).toHaveLength(1);
    const pdfAtt = payload.attachments![0];
    expect(pdfAtt.filename).toBe('Monthly_Deals.pdf');
    expect(pdfAtt.contentType).toBe('application/pdf');
    expect(Buffer.isBuffer(pdfAtt.content)).toBe(true);
    // A valid PDF stream starts with the '%PDF-' magic bytes.
    expect((pdfAtt.content as Buffer).subarray(0, 5).toString('latin1')).toBe('%PDF-');
  });

  it('releases the distributed lock in finally', async () => {
    mockSelectResult.mockResolvedValue([{
      id: 'r-lock',
      tenantId: 't1',
      name: 'Lock Report',
      type: 'contacts',
      frequency: 'daily',
      recipients: ['ops@acme.com'],
      format: 'csv',
    }]);

    const { releaseLock } = await import('@/lib/cache');
    const { POST } = await import('@/app/api/cron/scheduled-report-delivery/route');
    const res = await POST(makeRequest());

    expect(res.status).toBe(200);
    expect(vi.mocked(releaseLock)).toHaveBeenCalledWith('cron:scheduled-report-delivery', 'lock-1');
  });

  it('routes a PDF-render failure through the retry-backoff failure path (#1466)', async () => {
    mockSelectResult.mockResolvedValue([{
      id: 'r-pdf-fail',
      tenantId: 't1',
      name: 'Bad PDF',
      type: 'contacts',
      frequency: 'daily',
      recipients: ['ops@acme.com'],
      format: 'pdf',
      config: {},
    }]);

    // Force renderReportPdf to throw so the per-report try/catch must catch it.
    const { renderReportPdf } = await import('@/lib/pdf/render');
    vi.mocked(renderReportPdf).mockRejectedValueOnce(new Error('render exploded'));

    const { releaseLock } = await import('@/lib/cache');
    const { POST } = await import('@/app/api/cron/scheduled-report-delivery/route');
    const res = await POST(makeRequest());

    // No unhandled rejection: the cron still returns 200 and the failure-path
    // db.update runs (retry-backoff preserved), and the lock is still released.
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.delivered).toBe(0);
    expect(mockUpdateSet).toHaveBeenCalledWith(expect.objectContaining({
      status: 'active',
      config: expect.objectContaining({ _failureCount: 1 }),
    }));
    expect(vi.mocked(releaseLock)).toHaveBeenCalledWith('cron:scheduled-report-delivery', 'lock-1');
  });

  it('does not send an email when recipients are missing', async () => {
    mockSelectResult.mockResolvedValue([{
      id: 'r2',
      tenantId: 't2',
      name: 'Empty Recipients',
      type: 'deals',
      frequency: 'weekly',
      recipients: [],
      format: 'csv',
    }]);

    const { POST } = await import('@/app/api/cron/scheduled-report-delivery/route');
    const res = await POST(makeRequest());

    expect(res.status).toBe(200);
    expect(mockSendEmail).not.toHaveBeenCalled();
  });

  it('keeps a report active and counts the failure on a transient error (#1466)', async () => {
    mockSelectResult.mockResolvedValue([{
      id: 'r3',
      tenantId: 't1',
      name: 'Broken',
      type: 'contacts',
      frequency: 'daily',
      recipients: ['ops@acme.com'],
      format: 'csv',
      config: {},
    }]);

    const { generateExportData } = await import('@/lib/export');
    vi.mocked(generateExportData).mockRejectedValueOnce(new Error('boom'));

    const { POST } = await import('@/app/api/cron/scheduled-report-delivery/route');
    const res = await POST(makeRequest());

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.delivered).toBe(0);
    // A single transient failure must NOT permanently disable the report:
    // it stays 'active', nextRunAt is advanced, and the failure is counted.
    expect(mockUpdateSet).toHaveBeenCalledWith(expect.objectContaining({
      status: 'active',
      config: expect.objectContaining({ _failureCount: 1 }),
    }));
  });

  it('disables a report only after repeated consecutive failures (#1466)', async () => {
    mockSelectResult.mockResolvedValue([{
      id: 'r3b',
      tenantId: 't1',
      name: 'Chronically Broken',
      type: 'contacts',
      frequency: 'daily',
      recipients: ['ops@acme.com'],
      format: 'csv',
      config: { _failureCount: 4 }, // 5th consecutive failure -> give up
    }]);

    const { generateExportData } = await import('@/lib/export');
    vi.mocked(generateExportData).mockRejectedValueOnce(new Error('boom'));

    const { POST } = await import('@/app/api/cron/scheduled-report-delivery/route');
    const res = await POST(makeRequest());

    expect(res.status).toBe(200);
    expect(mockUpdateSet).toHaveBeenCalledWith(expect.objectContaining({
      status: 'error',
      config: expect.objectContaining({ _failureCount: 5 }),
    }));
  });

  it('skips when another instance holds the lock', async () => {
    const { acquireLock } = await import('@/lib/cache');
    vi.mocked(acquireLock).mockResolvedValueOnce({ acquired: false, value: '' });

    const { POST } = await import('@/app/api/cron/scheduled-report-delivery/route');
    const res = await POST(makeRequest());

    expect(res.status).toBe(423);
    const body = await res.json();
    // #2539: a skipped run is not a run. `ok: true` was the mask; the 423 itself
    // is pinned for all 22 routes in tests/unit/cron-lock-refusal-2539.test.ts.
    expect(body.ok).toBe(false);
    expect(body.skipped).toBe('lock-held');
    expect(mockSelectResult).not.toHaveBeenCalled();
    expect(mockSweepTenants).not.toHaveBeenCalled();
  });

  it('reports a failed tenant instead of a green response when the sweep body throws', async () => {
    // The due-query itself throwing (inside the tenant body) is recorded by
    // sweepTenants, so the route must surface ok:false + tenants_failed rather
    // than silently claiming a clean run.
    mockSelectResult.mockRejectedValueOnce(new Error('rls exploded'));

    const { POST } = await import('@/app/api/cron/scheduled-report-delivery/route');
    const res = await POST(makeRequest());

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.tenants_checked).toBe(0);
    expect(body.tenants_failed).toBe(1);
    expect(body.delivered).toBe(0);
  });

  it('refuses to deliver a type it cannot map instead of emailing the contacts export', async () => {
    // exportEntityFor() used to `default: return 'contacts'`, so a report saved
    // as type='leads' emailed a contacts CSV with a leads filename and subject —
    // a successful-looking delivery of the wrong data, with nothing logged. It
    // must now throw before generateExportData runs, so no mail goes out.
    mockSelectResult.mockResolvedValue([{
      id: 'r-lead',
      tenantId: 't1',
      name: 'Lead Funnel',
      type: 'leads',
      frequency: 'daily',
      recipients: ['owner@example.com'],
      format: 'csv',
      status: 'active',
      deletedAt: null,
      nextRunAt: new Date(Date.now() - 60_000),
      lastRunAt: null,
      updatedAt: new Date(),
      config: {},
    }]);

    const { POST } = await import('@/app/api/cron/scheduled-report-delivery/route');
    const res = await POST(makeRequest());
    const body = await res.json();

    const { generateExportData } = await import('@/lib/export');
    const { logError } = await import('@/lib/errors-server');

    expect(mockSendEmail).not.toHaveBeenCalled();
    expect(generateExportData).not.toHaveBeenCalled();
    expect(body.delivered).toBe(0);
    expect(body.skipped).toBe(1);
    // Loud, not silent: the refusal has to reach error_logs or the report just
    // stops arriving and nobody knows why.
    expect(logError).toHaveBeenCalledWith(expect.objectContaining({
      context: 'scheduled-report-delivery',
    }));
  });

  // #3047: the due-scan is an ordered keyset loop (sla-check shape), not the
  // old single nondeterministic .limit(50).
  it('walks past a 50-report backlog with the keyset loop instead of starving the rest', async () => {
    const row = (i: number) => ({
      id: `r${i}`, tenantId: 't1', name: `Report ${i}`, type: 'contacts',
      frequency: 'daily', recipients: ['a@b.com'], format: 'csv',
    });
    mockSelectResult
      .mockResolvedValueOnce(Array.from({ length: 50 }, (_, i) => row(i)))
      .mockResolvedValueOnce([row(50)]);

    const { POST } = await import('@/app/api/cron/scheduled-report-delivery/route');
    const res = await POST(makeRequest());
    const body = await res.json();

    expect(body.delivered).toBe(51);
    expect(body.capped_tenants).toBe(0);
    // The second page must resume past the last id of the first page.
    const { gt } = await import('drizzle-orm');
    expect(gt).toHaveBeenCalledWith('id', 'r49');
  });

  it('bounds each tenant at the per-run cap and reports the cap instead of hiding it', async () => {
    const row = (i: number) => ({
      id: `r${i}`, tenantId: 't1', name: `Report ${i}`, type: 'contacts',
      frequency: 'daily', recipients: ['a@b.com'], format: 'csv',
    });
    // A permanently-full page: only the cap can end the loop.
    mockSelectResult.mockResolvedValue(Array.from({ length: 50 }, (_, i) => row(i)));

    const { POST } = await import('@/app/api/cron/scheduled-report-delivery/route');
    const res = await POST(makeRequest());
    const body = await res.json();

    expect(body.delivered).toBe(500); // 10 pages x 50
    expect(body.capped_tenants).toBe(1);
  });

  // ── Finder2 #1: run as the creator, members-only recipients ──────────────
  const dueContactsReport = (overrides: Record<string, unknown> = {}) => ({
    id: 'r-scope', tenantId: 't1', name: 'Scoped', type: 'contacts', frequency: 'daily',
    recipients: ['ops@acme.com'], format: 'csv', config: {}, createdBy: 'u-creator',
    ...overrides,
  });

  it('runs the export as the creator, with their owner scope and field projection', async () => {
    mockSelectResult.mockResolvedValue([dueContactsReport()]);
    const { POST } = await import('@/app/api/cron/scheduled-report-delivery/route');
    const res = await POST(makeRequest());
    expect((await res.json()).delivered).toBe(1);

    expect(mockLoadMemberContext).toHaveBeenCalledWith('t1', 'u-creator');
    const { generateExportData } = await import('@/lib/export');
    const opts = vi.mocked(generateExportData).mock.calls[0]![0];
    expect(opts.userId).toBe('u-creator');
    expect(opts.userId).not.toBe('system:cron');
    expect(opts.scope).toBe('SCOPE(u-creator,contacts)');
    expect(opts.project).toBe(mockProject);

    const { logAudit } = await import('@/lib/audit');
    expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({
      action: 'export', entityType: 'contacts', entityId: 'r-scope', userId: 'u-creator',
    }));
  });

  it('pauses and does not send when the creator is no longer an active member', async () => {
    mockLoadMemberContext.mockResolvedValue(null);
    mockSelectResult.mockResolvedValue([dueContactsReport({ config: { _failureCount: 0 } })]);
    const { POST } = await import('@/app/api/cron/scheduled-report-delivery/route');
    const res = await POST(makeRequest());
    expect((await res.json()).delivered).toBe(0);

    const { generateExportData } = await import('@/lib/export');
    expect(generateExportData).not.toHaveBeenCalled();
    expect(mockSendEmail).not.toHaveBeenCalled();
    expect(mockUpdateSet).toHaveBeenCalledWith(expect.objectContaining({
      status: 'paused',
      config: expect.objectContaining({ _disabledReason: expect.stringContaining('no longer an active member') }),
    }));
    const { logError } = await import('@/lib/errors-server');
    expect(logError).toHaveBeenCalledWith(expect.objectContaining({ context: 'cron/scheduled-report-delivery creator access' }));
  });

  it('pauses and does not send when the creator lost the export permission', async () => {
    mockLoadMemberContext.mockResolvedValue({ ...CREATOR, permissions: { 'reports.create': true } });
    mockSelectResult.mockResolvedValue([dueContactsReport()]);
    const { POST } = await import('@/app/api/cron/scheduled-report-delivery/route');
    await POST(makeRequest());

    const { generateExportData } = await import('@/lib/export');
    expect(generateExportData).not.toHaveBeenCalled();
    expect(mockSendEmail).not.toHaveBeenCalled();
    expect(mockUpdateSet).toHaveBeenCalledWith(expect.objectContaining({
      status: 'paused',
      config: expect.objectContaining({ _disabledReason: expect.stringContaining('contacts.export') }),
    }));
  });

  it('sends only to active members and drops outside addresses', async () => {
    mockSelectResult.mockResolvedValue([dueContactsReport({ recipients: ['OPS@acme.com', 'me@gmail.com'] })]);
    const { POST } = await import('@/app/api/cron/scheduled-report-delivery/route');
    await POST(makeRequest());
    expect(mockSendEmail).toHaveBeenCalledTimes(1);
    expect((mockSendEmail.mock.calls[0]![0] as { to: string[] }).to).toEqual(['ops@acme.com']);
  });

  it('sends nothing (and exports nothing) when no recipient is a member', async () => {
    mockSelectResult.mockResolvedValue([dueContactsReport({ recipients: ['me@gmail.com'] })]);
    const { POST } = await import('@/app/api/cron/scheduled-report-delivery/route');
    await POST(makeRequest());
    expect(mockSendEmail).not.toHaveBeenCalled();
    const { generateExportData } = await import('@/lib/export');
    expect(generateExportData).not.toHaveBeenCalled();
  });
});