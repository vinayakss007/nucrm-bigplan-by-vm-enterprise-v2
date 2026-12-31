/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { verifyCronSecret } from '@/lib/auth/cron';
import { generateExportData } from '@/lib/export';
import { sendEmail } from '@/lib/email/service';
import { renderEmailLayout } from '@/lib/email/layout';
import type { EmailAttachment } from '@/lib/email/service';
import { renderReportPdf } from '@/lib/pdf/render';
import { logError } from '@/lib/errors-server';
import { db } from '@/drizzle/db';
import { scheduledReports } from '@/drizzle/schema';
import { eq, and, isNull, sql, gt } from 'drizzle-orm';
import { acquireLock, releaseLock } from '@/lib/cache';
import { instrumentCronRun, cronLockRefusalResponse } from '@/lib/cron/cron-lock';
import { sweepTenants } from '@/lib/cron/tenant-scope';
import { addMonthsClamped } from '@/lib/billing/recurrence-date';
import { apiFail } from '@/lib/api/api-envelope';
import { logAudit } from '@/lib/audit';
import {
  SCHEDULED_REPORT_EXPORT_PERMISSION,
  MAX_SCHEDULED_REPORT_RECIPIENTS,
  partitionRecipients,
} from '@/lib/reports/scheduled-report-recipients';
import {
  canExportReportType,
  exportAccessFor,
  loadMemberContext,
  activeMemberEmails,
} from '@/lib/reports/scheduled-report-access';

const REPORT_LOCK_KEY = 'cron:scheduled-report-delivery';
const REPORT_LOCK_TTL = 120; // 2 minutes

/**
 * Scheduled Report Delivery cron
 *
 * Picks due (next_run_at <= now) active scheduled reports, generates the CSV
 * via lib/export/index.ts and emails it to the configured recipients via
 * lib/email/service.ts. Advances nextRunAt per the report frequency.
 *
 * The generated report is delivered as a real file attachment (#1614): a .csv
 * by default, or a .pdf rendered via lib/pdf when the report's configured
 * format is 'pdf'. The email body is a short message; the data is no longer
 * inlined into an HTML block.
 */

type ExportEntityType = 'contacts' | 'deals' | 'tasks' | 'companies';

/**
 * Finder2 #1: why a report was not delivered and was paused instead. Stored in
 * config._disabledReason so the schedule list can show it.
 */
class CreatorAccessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CreatorAccessError';
  }
}

/**
 * Map a scheduled report's type to an entity supported by generateExportData.
 *
 * The `default` branch used to return 'contacts'. That was not a fallback, it
 * was a wrong answer: the create route validates `type` as free text
 * (app/api/tenant/reports/scheduled/route.ts:26 — z.string().trim().min(1)
 * .max(50)) and this function had explicit `case 'leads'` / `case 'summary'`
 * arms, so both were reachable. Either emailed a CONTACTS CSV on schedule, with
 * a filename and subject line that said otherwise. Nothing logged, because from
 * the job's perspective the delivery succeeded.
 *
 * An unmapped type now throws. The caller already catches per report, records it
 * via logError and advances nextRunAt with a failure counter, so the report
 * retries for MAX_CONSECUTIVE_FAILURES cycles and then lands in status='error'
 * where the UI shows it — visible, and fixable by mapping the type properly or
 * removing the option, not by shipping the wrong data.
 *
 * Migration 0103 widens chk_scheduled_reports_type to allow 'deals', 'tasks' and
 * 'companies' (the three real entities handled above); 'leads' and 'summary' are
 * deliberately left out so the constraint, not this function, decides they are
 * unsupported.
 */
function exportEntityFor(reportType: string): ExportEntityType {
  switch (reportType) {
    case 'contacts':
      return 'contacts';
    case 'deals':
      return 'deals';
    case 'tasks':
      return 'tasks';
    case 'companies':
      return 'companies';
    default:
      throw new Error(
        `scheduled-report type '${reportType}' has no export entity; refusing to send the wrong data. `
        + `Supported: ${(['contacts', 'deals', 'tasks', 'companies'] as const).join(', ')}.`,
      );
  }
}

/** Compute the next run based on frequency (mirrors scheduled/route.ts:47-53) */
function computeNextRunAt(frequency: string): Date {
  let next = new Date();
  switch (frequency) {
    case 'hourly': next.setHours(next.getHours() + 1); break;
    case 'weekly': next.setDate(next.getDate() + 7); break;
    // #2429 — `setMonth` rolled 2026-01-31 to 2026-03-03, so a monthly report
    // created on the 29th, 30th or 31st skipped February and then kept running
    // on the 3rd. Clamping keeps it in the next month; see recurrence-date.ts
    // for why a clamped value cannot restore a month-end anchor.
    case 'monthly': next = addMonthsClamped(next, 1); break;
    case 'daily':
    default:
      next.setDate(next.getDate() + 1); break;
  }
  return next;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** Strip characters that are unsafe in a filename, collapsing to a safe stem. */
function toSafeFilename(name: string): string {
  const cleaned = String(name || '')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^[._-]+|[._-]+$/g, '');
  return cleaned || 'report';
}

/**
 * Parse a CSV string produced by generateExportData into a header row plus data
 * rows for tabular PDF rendering. escapeCSV wraps fields containing commas,
 * quotes, or newlines in double quotes and doubles embedded quotes, so this
 * parser honours quoted fields (including quoted commas and newlines).
 */
function parseCsv(csv: string): { columns: string[]; rows: string[][] } {
  const records: string[][] = [];
  let field = '';
  let record: string[] = [];
  let inQuotes = false;
  const pushField = () => { record.push(field); field = ''; };
  const pushRecord = () => { pushField(); records.push(record); record = []; };

  for (let i = 0; i < csv.length; i++) {
    const ch = csv[i];
    if (inQuotes) {
      if (ch === '"') {
        if (csv[i + 1] === '"') { field += '"'; i++; }
        else { inQuotes = false; }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      pushField();
    } else if (ch === '\n') {
      pushRecord();
    } else if (ch === '\r') {
      // skip; handled by the following \n (or end of input)
    } else {
      field += ch;
    }
  }
  // Flush any trailing field/record that was not newline-terminated.
  if (field.length > 0 || record.length > 0) pushRecord();

  const columns = records.length > 0 ? (records[0] ?? []) : [];
  const rows = records.slice(1);
  return { columns, rows };
}

async function cronRouteHandler(req: NextRequest) {
  if (!await verifyCronSecret(req, { job: 'scheduled-report-delivery' }))
    return NextResponse.json(apiFail('UNAUTHORIZED', 'Unauthorized'), { status: 401 });

  const lock = await acquireLock(REPORT_LOCK_KEY, REPORT_LOCK_TTL);
  if (!lock.acquired) {
    return cronLockRefusalResponse(REPORT_LOCK_KEY);
  }

  let delivered = 0;
  let totalDue = 0;
  const capHitTenants: string[] = [];
  try {
    // scheduled_reports — and the entity tables generateExportData reads through
    // the shared db handle — enforce plain tenant_isolation with no super-admin
    // branch, so this job must run its body once per tenant. See
    // lib/cron/tenant-scope.ts.
    const sweep = await sweepTenants('cron/scheduled-report-delivery', async (tenantId) => {
      // #3047: bounded keyset scan in the sla-check shape (#2229). The old
      // single .limit(50) with no ORDER BY picked a nondeterministic 50 of
      // the due reports each run, so tenants with a backlog could starve the
      // same unlucky reports forever. The per-run cap bounds cron runtime,
      // and hitting it is reported instead of hidden.
      const PAGE_SIZE = 50;
      const MAX_REPORTS_PER_TENANT = 500;
      interface DueReportRow {
        id: string;
        tenantId: string;
        name: string;
        type: string;
        frequency: string;
        recipients: unknown;
        config: unknown;
        format: string | null;
        createdBy: string | null;
      }
      const dueRows: DueReportRow[] = [];
      let lastId: string | null = null;
      for (;;) {
        const dueConditions = [
          eq(scheduledReports.tenantId, tenantId),
          eq(scheduledReports.status, 'active'),
          isNull(scheduledReports.deletedAt),
          sql`${scheduledReports.nextRunAt} <= NOW()`,
        ];
        if (lastId !== null) {
          dueConditions.push(gt(scheduledReports.id, lastId));
        }
        const page: DueReportRow[] = await db
          .select({
            id: scheduledReports.id,
            tenantId: scheduledReports.tenantId,
            name: scheduledReports.name,
            type: scheduledReports.type,
            frequency: scheduledReports.frequency,
            recipients: scheduledReports.recipients,
            format: scheduledReports.format,
            config: scheduledReports.config,
            createdBy: scheduledReports.createdBy,
          })
          .from(scheduledReports)
          .where(and(...dueConditions))
          .orderBy(scheduledReports.id)
          .limit(PAGE_SIZE);
        dueRows.push(...page);
        if (page.length < PAGE_SIZE) break;
        lastId = page[page.length - 1]!.id;
        if (dueRows.length >= MAX_REPORTS_PER_TENANT) {
          capHitTenants.push(tenantId);
          break;
        }
      }

      totalDue += dueRows.length;

      // Bound concurrency: export + PDF + email are slow network/CPU steps, so
      // a serial loop can hold the cron lock past its TTL (#4063).
      for (let i = 0; i < dueRows.length; i += REPORT_CONCURRENCY) {
        await Promise.all(dueRows.slice(i, i + REPORT_CONCURRENCY).map(async (report) => {
        try {
          // Finder2 #1: the report runs as its creator. The old 'system:cron'
          // identity read the whole tenant with no field projection, so a role
          // without the export permission, view_all or read access to a field
          // got all of it by email, and kept getting it after leaving.
          const entityType = exportEntityFor(report.type);
          const creator = await loadMemberContext(report.tenantId, report.createdBy);
          if (!creator) {
            throw new CreatorAccessError('The report creator is no longer an active member of this workspace');
          }
          if (!canExportReportType(creator, entityType)) {
            throw new CreatorAccessError(`The report creator no longer has the ${SCHEDULED_REPORT_EXPORT_PERMISSION[entityType]} permission`);
          }

          // Only active members receive the file. Re-checked at every delivery,
          // so a recipient who left the workspace stops getting it.
          const configured = (Array.isArray(report.recipients) ? report.recipients : [])
            .map(r => String(r))
            .filter(r => r.includes('@'));
          const { allowed, rejected } = partitionRecipients(configured, await activeMemberEmails(report.tenantId));
          if (rejected.length > 0) {
            void logError({ error: new Error(`[scheduled-report] ${report.id}: dropped ${rejected.length} recipient(s) that are not active members`), context: 'cron/scheduled-report-delivery recipients', level: 'warning' });
          }
          const recipients = allowed.slice(0, MAX_SCHEDULED_REPORT_RECIPIENTS);

          const csv = recipients.length === 0 ? '' : await generateExportData({
            tenantId: report.tenantId,
            userId: creator.userId,
            entityType,
            ...exportAccessFor(creator, entityType),
          });

          if (recipients.length === 0) {
            void logError({ error: new Error(`[scheduled-report] ${report.id}: no recipients, skipping send`), context: 'cron/scheduled-report-delivery no recipients', level: 'warning' });
          } else {
            // #1614: deliver the report as a real file attachment instead of
            // inlining the CSV into the HTML body. CSV by default; render a PDF
            // via lib/pdf when the report's configured format is 'pdf'.
            const format = String(report.format || 'csv').toLowerCase();
            const safeName = toSafeFilename(report.name);
            let attachment: EmailAttachment;
            if (format === 'pdf') {
              const { columns, rows } = parseCsv(csv || '');
              const pdfBuffer = await renderReportPdf({
                title: report.name,
                columns,
                rows,
              });
              attachment = {
                filename: `${safeName}.pdf`,
                content: pdfBuffer,
                contentType: 'application/pdf',
              };
            } else {
              attachment = {
                filename: `${safeName}.csv`,
                content: Buffer.from(csv || '', 'utf8'),
                contentType: 'text/csv',
              };
            }

            const sendResult = await sendEmail({
              to: recipients, tenantId: report.tenantId,
              subject: `Scheduled report: ${report.name} (${report.format?.toUpperCase?.() ?? 'CSV'})`,
              text: `Your scheduled report ${report.name} (${report.type}) is attached.`,
              html: renderEmailLayout({ title: report.name, bodyHtml: `<p>Your scheduled report <strong>${escapeHtml(report.name)}</strong> (${escapeHtml(report.type)}) is attached.</p>` }),
              attachments: [attachment],
            });
            // #2998: sendEmail reports provider rejection as {success:false}
            // without throwing; the failure-counter logic below only runs from
            // the catch, so rejections must become throws to be counted.
            if (!sendResult.success) {
              throw new Error(sendResult.error ?? 'Report email rejected by provider');
            }
            void logAudit({
              tenantId: report.tenantId,
              userId: creator.userId,
              action: 'export',
              entityType,
              entityId: report.id,
              metadata: { source: 'scheduled_report', report_name: report.name, format, recipients },
            });
          }

          // Success: reset the failure counter and advance to the next run.
          const baseConfig = (report.config && typeof report.config === 'object')
            ? report.config as Record<string, unknown>
            : {};
          const { _failureCount: _fc, _lastError: _le, _disabledReason: _dr, ...cleanConfig } = baseConfig;
          void _fc; void _le; void _dr;
          await db.update(scheduledReports).set({
            lastRunAt: new Date(),
            nextRunAt: computeNextRunAt(report.frequency),
            status: 'active',
            config: cleanConfig,
            updatedAt: new Date(),
          }).where(and(eq(scheduledReports.id, report.id), eq(scheduledReports.status, 'active'))); // #3407

          delivered += 1;
        } catch (err) {
          // #1466: A single transient failure must NOT permanently disable the
          // report. Previously we set status='error' and left nextRunAt in the
          // past — but the due query only selects status='active', so the report
          // was never retried and silently died. Instead, keep it active and
          // advance nextRunAt so it retries next cycle, tracking consecutive
          // failures; only give up (status='error') after MAX_CONSECUTIVE_FAILURES.
          const baseConfig = (report.config && typeof report.config === 'object')
            ? report.config as Record<string, unknown>
            : {};
          // Finder2 #1: a creator who left or lost the export permission is not
          // a transient failure, so no retry: pause the schedule and record why.
          // An editor holding the permission can re-activate it; nextRunAt is
          // left as it was, so a re-activated schedule is due at once.
          const accessLost = err instanceof CreatorAccessError;
          if (accessLost) {
            await logError({ error: new Error(`[scheduled-report] ${report.id} paused: ${err.message}`), context: 'cron/scheduled-report-delivery creator access', level: 'warning' });
            void logAudit({
              tenantId: report.tenantId,
              userId: report.createdBy ?? undefined,
              action: 'scheduled_report_paused',
              entityType: 'scheduled_report',
              entityId: report.id,
              metadata: { reason: err.message },
            });
          } else {
            await logError({ error: err, context: 'scheduled-report-delivery' });
          }
          const MAX_CONSECUTIVE_FAILURES = 5;
          const failureCount = (Number(baseConfig['_failureCount']) || 0) + 1;
          const giveUp = failureCount >= MAX_CONSECUTIVE_FAILURES;
          await db.update(scheduledReports).set(accessLost ? {
            status: 'paused',
            config: { ...baseConfig, _disabledReason: (err as Error).message },
            updatedAt: new Date(),
          } : {
            status: giveUp ? 'error' : 'active',
            nextRunAt: giveUp ? null : computeNextRunAt(report.frequency),
            config: {
              ...baseConfig,
              _failureCount: failureCount,
              _lastError: err instanceof Error ? err.message.slice(0, 500) : String(err).slice(0, 500),
            },
            updatedAt: new Date(),
          }).where(and(eq(scheduledReports.id, report.id), eq(scheduledReports.status, 'active'))); // #3407
        }
        }));
      }
    });

    return NextResponse.json({
      ok: sweep.failed.length === 0,
      delivered,
      skipped: totalDue - delivered,
      // #3047: a tenant that hit the per-run cap still has due reports left
      // over — surface that instead of letting `ok:true` hide a backlog.
      capped_tenants: capHitTenants.length,
      tenants_checked: sweep.visited,
      tenants_skipped: sweep.skipped.length,
      tenants_failed: sweep.failed.length,
    });
  } catch (err) {
    await logError({ error: err, context: 'scheduled-report-delivery' });
    return NextResponse.json({ ok: false, error: 'Failed to deliver scheduled reports' }, { status: 500 });
  } finally {
    await releaseLock(REPORT_LOCK_KEY, lock.value);
  }
}

// #3410: every attempt — run, failure, or lock-refusal — lands in cron_runs.
export const POST = instrumentCronRun('scheduled-report-delivery', cronRouteHandler);

const REPORT_CONCURRENCY = 5;
