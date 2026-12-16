/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { logError } from '@/lib/errors-server';
import { errorText, truncateForStore } from '@/lib/error-redaction';
import { instrumentCronRun, refuseIfCronLockHeld } from '@/lib/cron/cron-lock';
import { db } from '@/drizzle/db';
import { sql } from 'drizzle-orm';
import { setSuperAdminContext, setTenantContext } from '@/lib/db/rls';
import { withApiRoute } from '@/lib/api/with-api-route';
import { verifyCronSecret } from '@/lib/auth/cron';
import { TenantDataExporter } from '@/lib/tenant-data-export';
import { sendAlertEmail } from '@/lib/email/alerts';
import {
  dueSchedulesSql,
  globalScheduleExistsSql,
  liveTenantIdsSql,
  tenantBackupRowSql,
  tenantIsLive,
  type TenantBackupRow,
} from '@/lib/cron/auto-backup-sql';
import { apiFail } from '@/lib/api/api-envelope';


/**
 * Automated Backup Scheduler
 * 
 * Called by cron every hour — checks if any backups are due and runs them.
 * Supports: daily, weekly, monthly schedules with 90-day retention.
 * 
 * Usage: curl -H "x-cron-secret: $CRON_SECRET" http://localhost:3000/api/cron/auto-backup
 */

const BACKUP_RETENTION_DAYS = 90;
const CRITICAL_TABLES = [
  'tenants', 'contacts', 'leads', 'deals', 'companies',
  'tasks', 'tenant_members', 'roles', 'invitations',
  'subscriptions', 'audit_logs', 'activities',
];

const cronRouteHandler = withApiRoute(async (req: NextRequest) => {
  // Verify cron secret
  const verified = await verifyCronSecret(req, { job: 'auto-backup' });
  if (!verified) {
    return NextResponse.json(apiFail('UNAUTHORIZED', 'Unauthorized'), { status: 401 });
  }

  // Distributed dedup guard (#1422): skip when another scheduler
  // instance already fired this job within its interval.
  const refusal = await refuseIfCronLockHeld('cron:auto-backup', 3600);
  if (refusal) return refusal;

  // Platform maintenance runs cross-tenant (all schedules, all tenants), so
  // it cannot use a tenant context. The super-admin GUC is set on the pinned
  // client that withApiRoute holds for this request, so EVERY query below —
  // including TenantDataExporter's global-db reads — carries it. The
  // fail-closed RLS policies admit the super-admin context, and the pin
  // teardown resets the GUCs so nothing leaks to the next checkout.
  await setSuperAdminContext();

  // 1. Run scheduled backups
  const scheduledResult = await runScheduledBackups();

  // 2. Clean up expired backups
  const cleanupResult = await cleanupExpiredBackups();

  // 3. Purge critical data older than 90 days
  const purgeResult = await purgeExpiredCriticalBackups();

  // Per-tenant failures are counted, not thrown (one bad tenant must not
  // abort the run) — without an ok flag the ledger and schedulers read this
  // 200 as success even when scheduled.errors > 0. Cleanup/purge failures
  // throw to the catch below and answer 500, as before.
  const scheduledErrors = (scheduledResult as { errors?: number }).errors ?? 0;
  return NextResponse.json({
    ok: scheduledErrors === 0,
    message: 'Auto-backup complete',
    scheduled: scheduledResult,
    cleaned: cleanupResult,
    purged: purgeResult,
  });
});

// #3410: every attempt — run, failure, or lock-refusal — lands in cron_runs.
// Declared before the GET alias so `export const GET = POST` binds a defined
// binding (the footer form tripped the TDZ — this route serves GET too).
export const POST = instrumentCronRun('auto-backup', cronRouteHandler);

export const GET = POST;

// ── Run Due Backups ──────────────────────────────────────────────────────────

type BackupScheduleRow = {
  id: string;
  tenant_id: string | null;
  schedule_type: string;
  backup_type: string;
  retention_days: number;
};
type BackupResult = { skipped?: boolean; tenantId?: string; reason?: string };
// #2393: 'tenant-deleted' is a skip that must never page the super admin.

async function runScheduledBackups() {
  const _now = new Date();
  let backupsRun = 0;
  let errors = 0;
  let skipped = 0;
  // #2127: a run that reports success while silently excluding tenants is
  // worse than a failure — track who was skipped so we can alert loudly.
  const skippedTenants: string[] = [];
  // #71: same honesty for tenants whose own backup failed mid-run.
  const failedTenants: string[] = [];

  // Get all enabled schedules that are due — for tenants that still exist.
  // #2393: `enabled` is not a liveness signal; the predicate lives in
  // lib/cron/auto-backup-sql.ts so the integration suite can run it here.
  const schedules = await db.execute(dueSchedulesSql());
  const rows = schedules.rows as BackupScheduleRow[];

  if (rows.length === 0) {
    // No schedule is currently DUE. That does not mean no schedule exists —
    // an existing global schedule whose next_run_at is in the future also
    // yields zero rows here. backup_schedules has no unique constraint, so the
    // previous `ON CONFLICT DO NOTHING` never fired and a duplicate default
    // was inserted on every run. Guard on the actual existence of a global
    // schedule (tenant_id IS NULL) and only create the default when none exist.
    const globalExists = await db.execute(globalScheduleExistsSql());
    if (globalExists.rows.length === 0) {
      await db.execute(sql`
        INSERT INTO backup_schedules (schedule_type, backup_type, retention_days, enabled, next_run_at)
        VALUES ('monthly', 'full', ${BACKUP_RETENTION_DAYS}, true, NOW() + INTERVAL '1 hour')
        ON CONFLICT DO NOTHING`
      );
      return { message: 'Created default monthly backup schedule', backupsRun: 0 };
    }
    return { message: 'No backups due', backupsRun: 0 };
  }

  for (const schedule of rows) {
    try {
      if (schedule.tenant_id) {
        // Per-tenant backup. A failure here must still let the schedule
        // bookkeeping below advance, or next_run_at stays in the past and the
        // same doomed backup re-runs on every cron tick.
        try {
          const res = await backupSingleTenant(schedule.tenant_id, schedule) as BackupResult | undefined;
          if (res?.skipped) {
            skipped++;
            // A deleted tenant is not an incomplete backup. Alerting about it
            // is precisely the noise #2393 removes.
            if (res.tenantId && res.reason !== 'tenant-deleted') skippedTenants.push(String(res.tenantId));
          }
        } catch (err) {
          errors++;
          failedTenants.push(String(schedule.tenant_id));
          void logError({ error: err, context: 'cron/auto-backup tenant schedule', level: 'warning', metadata: { scheduleId: schedule.id, tenantId: schedule.tenant_id } });
        }
      } else {
        // Global — backup ALL live tenants. #2393: the deletion signal is
        // `deleted_at`, not `status` alone — a status-only check silently
        // admits any future status that means "gone".
        const tenants = await db.execute(liveTenantIdsSql());
        for (const tenant of tenants.rows as { id: string }[]) {
          // #71: one tenant must not end the run. backupSingleTenant rethrows
          // after marking its row 'failed', and that escape used to skip every
          // remaining tenant as well as the bookkeeping below. Measured on
          // preprod: one tenant whose payload breached the inline size CHECK
          // aborted the 02:00 run at tenant 29 of 61, and the other 32 were
          // never even attempted — invisible, because they are neither
          // completed nor in skippedTenants. The 'failed' row and its alert
          // email are already written by the callee, so swallowing here costs
          // nothing but the collateral damage.
          try {
            const res = await backupSingleTenant(tenant.id, schedule) as BackupResult | undefined;
            if (res?.skipped) {
              skipped++;
              if (res.tenantId && res.reason !== 'tenant-deleted') skippedTenants.push(String(res.tenantId));
            }
          } catch (err) {
            errors++;
            failedTenants.push(String(tenant.id));
            void logError({ error: err, context: 'cron/auto-backup global tenant', level: 'warning', metadata: { scheduleId: schedule.id, tenantId: tenant.id } });
          }
        }
      }

      // Update schedule next run time
      const nextRun = calculateNextRun(schedule.schedule_type);
      await db.execute(sql`
        UPDATE backup_schedules SET last_run_at = NOW(), next_run_at = ${nextRun}, updated_at = NOW() WHERE id = ${schedule.id}`
      );

      backupsRun++;


    } catch (err) {
      void logError({ error: err, context: 'cron/auto-backup schedule', metadata: { scheduleId: schedule.id } });
      errors++;
    }
  }

  // #2127: skipped tenants mean the "green" nightly run did NOT back up their
  // data. Surface the list in the response and page the super admin by email
  // (backup failures already alert per-tenant; skips were silent).
  if (skippedTenants.length > 0) {
    const detail = `Tenants skipped by auto-backup (no owner and no active members — their data is NOT in this run's backups):\n${skippedTenants.map(t => `- ${t}`).join('\n')}`;
    void logError({ error: new Error('auto-backup skipped tenants'), context: 'cron/auto-backup', level: 'warning', metadata: { skippedTenants } });
    try {
      const alerted = await sendAlertEmail(`Auto-backup incomplete: ${skippedTenants.length} tenant(s) skipped`, detail);
      // #3408: the send resolves {success:false} instead of throwing, so the
      // catch below cannot see a rejected alert — the result has to be read.
      if (!alerted.success) {
        void logError({
          error: new Error(`Skip-alert email not delivered: ${alerted.error ?? 'provider failure'}`),
          context: 'cron/auto-backup skip-alert email',
          level: 'warning',
        });
      }
    } catch (err) {
      void logError({ error: err, context: 'cron/auto-backup skip-alert email', level: 'warning' });
    }
  }

  return { backupsRun, errors, skipped, skippedTenants, failedTenants };
}

// ── Backup Single Tenant ─────────────────────────────────────────────────────

async function backupSingleTenant(
  tenantId: string,
  schedule: BackupScheduleRow
) {
  const backupType = schedule.backup_type || 'full';
  const includeTables = backupType === 'critical_only' ? CRITICAL_TABLES : undefined;
  const retentionDays = schedule.retention_days || BACKUP_RETENTION_DAYS;

  // Per-tenant work must run under THAT tenant's context, not the platform
  // super-admin one (NUCRM-P): tenant_backup_records has no super-admin
  // bypass, and — worse — the exporter's tenant-table reads would silently
  // return zero rows under a tenant-less context, producing EMPTY backups.
  // The tenants table itself carries a bypass, so the owner lookup below
  // works from the platform context. try/finally restores the platform
  // context so the schedule bookkeeping after this call is unaffected, and
  // a throw here can never leak one tenant's GUCs into the next tenant.
  const ownerRow = await db.execute(tenantBackupRowSql(tenantId));
  const tenantRow = ownerRow.rows[0] as TenantBackupRow | undefined;
  // #2393: check liveness before anything else. Without it the answer depended
  // on membership state rather than on the tenant being deleted — two deleted
  // tenants behaved differently, and the one that still had members got a full
  // export and a new tenant_backup_records row.
  if (!tenantIsLive(tenantRow)) {
    return { skipped: true, reason: 'tenant-deleted', tenantId };
  }
  let contextUserId = tenantRow.owner_id ?? undefined;
  if (!contextUserId) {
    // Older/provisioned tenants may have no owner_id. Any active member's
    // identity suffices here: the backup only needs a same-tenant
    // current_user so the fail-closed policies admit the reads/writes.
    // Prefer an admin, fall back to the earliest active member.
    const memberRow = await db.execute(sql`
      SELECT user_id FROM tenant_members
      WHERE tenant_id = ${tenantId} AND status = 'active'
      ORDER BY (role_slug = 'admin') DESC, joined_at ASC NULLS LAST
      LIMIT 1`
    );
    contextUserId = (memberRow.rows[0] as { user_id: string | null } | undefined)?.user_id ?? undefined;
  }
  if (!contextUserId) {
    // Orphan tenant: no owner and no active members means no data can exist
    // under it either (all writes require membership). Skip quietly instead
    // of failing the whole run.
    return { skipped: true, reason: 'no-members', tenantId };
  }
  await setTenantContext(tenantId, contextUserId);

  try {
  // Create backup record
  const record = await db.execute(sql`
    INSERT INTO tenant_backup_records (tenant_id, status, backup_type, initiated_auto, retention_days, include_tables, created_at)
    VALUES (${tenantId}, 'running', ${backupType}, true, ${retentionDays}, ${includeTables ? JSON.stringify(includeTables) : null}, NOW())
    RETURNING *`
  );

  const backupRecord = record.rows[0] as { id: string };

  try {
    const exporter = new TenantDataExporter(tenantId);
    const result = await exporter.exportAll(includeTables);

    await db.execute(sql`
      UPDATE tenant_backup_records
      SET status = 'completed',
          data_size = ${result.dataSize},
          table_count = ${result.tableCount},
          record_count = ${result.totalRecords},
          backup_data = ${JSON.stringify(result.tables)},
          duration_ms = EXTRACT(EPOCH FROM (NOW() - created_at)) * 1000,
          completed_at = NOW()
      WHERE id = ${backupRecord.id}`
    );


  } catch (err) {
    // #62: `err.message` is drizzle's query echo for a DB failure, and the
    // export step binds whole tenant tables into one statement — the stored
    // value here reached 82,645 characters of live business data, then went out
    // in the alert email too. errorText() keeps the SQL and drops the values.
    const errorMessage = truncateForStore(errorText(err), 2_000);
    await db.execute(sql`
      UPDATE tenant_backup_records SET status = 'failed', error_message = ${errorMessage}, completed_at = NOW() WHERE id = ${backupRecord.id}`
    );

    // Alert super admin
    try {
      const tenantInfo = await db.execute(sql`SELECT name FROM tenants WHERE id = ${tenantId}`);
      const tenantName = (tenantInfo.rows[0] as { name: string | null } | undefined)?.name || tenantId;
      const alerted = await sendAlertEmail(
        `Backup Failed: ${tenantName}`,
        `Backup failed for tenant ${tenantName}: ${errorMessage}`,
      );
      if (!alerted.success) {
        void logError({
          error: new Error(`Backup-failure email not delivered for ${tenantName}: ${alerted.error ?? 'provider failure'}`),
          context: 'cron/auto-backup email alert',
          level: 'warning',
        });
      }
    } catch (err) {
      void logError({ error: err, context: 'cron/auto-backup email alert', level: 'warning' });
    }

    throw err;
  }
  } finally {
    await setSuperAdminContext();
  }
}

// ── Clean Up Expired Backups ─────────────────────────────────────────────────

async function cleanupExpiredBackups() {
  // Delete backups past their retention period
  const result = await db.execute(sql`
    DELETE FROM tenant_backup_records
    WHERE status = 'completed'
      AND expires_at < NOW()
    RETURNING id, tenant_id`
  );

  return { cleaned: result.rows.length };
}

// ── Purge Critical Data Backups Past 90 Days ─────────────────────────────────

async function purgeExpiredCriticalBackups() {
  const result = await db.execute(sql`
    DELETE FROM critical_data_backups
    WHERE retained_until < NOW()
    RETURNING id, tenant_id, table_name, record_id`
  );

  return { purged: result.rows.length };
}

// ── Calculate Next Run Time ──────────────────────────────────────────────────

export function calculateNextRun(scheduleType: string, base: Date = new Date()): Date {
  const year = base.getUTCFullYear();
  const month = base.getUTCMonth();
  const day = base.getUTCDate();
  switch (scheduleType) {
    case 'daily':
      return new Date(Date.UTC(year, month, day + 1, 2, 0, 0, 0));
    case 'weekly':
      return new Date(Date.UTC(year, month, day + 7, 3, 0, 0, 0));
    case 'monthly':
    default: {
      const nextMonth = month + 1;
      return new Date(Date.UTC(
        year + Math.floor(nextMonth / 12),
        nextMonth % 12,
        1,
        4,
        0,
        0,
        0,
      ));
    }
  }
}
