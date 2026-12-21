/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { apiError } from '@/lib/api-error';
import { instrumentCronRun, refuseIfCronLockHeld } from '@/lib/cron/cron-lock';
import { verifyCronSecret } from '@/lib/auth/cron';
import { NextRequest, NextResponse } from 'next/server';
import { alertSuperAdmin } from '@/lib/email/service';
import { db } from '@/drizzle/db';
import { withSecurityContext } from '@/lib/db/rls';
import { backupRecords, backupAlerts } from '@/drizzle/schema';
import { eq, and, desc, gt } from 'drizzle-orm';
import { apiFail } from '@/lib/api/api-envelope';

// backup_alerts is readable by anyone (backup_alerts_read_all) but its only write policy
// is FOR ALL USING is_super_admin — and Postgres reuses USING as WITH CHECK for an
// ALL-COMMANDS policy. On the bare pool handle (lib/db/pool.ts pins
// app.is_super_admin='false') these INSERTs raise 42501, so the job that exists to report
// a missing backup died on its own alert insert and returned a 500 instead.
const insertAlert = (alertType: string, message: string) =>
  withSecurityContext(async (tx) => {
    const [row] = await tx.insert(backupAlerts).values({ alertType, message }).returning({ id: backupAlerts.id });
    return row?.id ?? null;
  });

/**
 * An alert row whose notification could not be delivered must not suppress the
 * next attempt: the 6-hour "already alerted" check keys on unresolved rows, so
 * a failed send would otherwise silence the alert until the window passed.
 */
const dropUndeliveredAlert = (alertId: string | null) =>
  alertId
    ? withSecurityContext((tx) =>
        tx.update(backupAlerts).set({ resolved: true, resolvedAt: new Date() }).where(eq(backupAlerts.id, alertId)))
    : Promise.resolve();

// Runs every 6 hours — checks backup health and alerts if backup is overdue
async function cronRouteHandler(request: NextRequest) {
  if (!await verifyCronSecret(request, { job: 'backup-health' })) {
    return NextResponse.json(apiFail('UNAUTHORIZED', 'Unauthorized'), { status: 401 });
  }

  // Distributed dedup guard (#1422): skip when another scheduler
  // instance already fired this job within its interval.
  const refusal = await refuseIfCronLockHeld('cron:backup-health', 1800);
  if (refusal) return refusal;

  try {
    const lastBackup = await db.query.backupRecords.findFirst({
      // Four of `backup_records`' 23 columns (measured via getTableColumns): what
      // the response and both alert bodies read. The rest — checksum, error_message,
      // metadata, the audit columns — never leave the row.
      columns: { id: true, completedAt: true, storagePath: true, sizeBytes: true },
      where: eq(backupRecords.status, 'completed'),
      orderBy: [desc(backupRecords.completedAt)],
    });

    const now = Date.now();
    const alertThresholdHours = 25; // Alert if no backup in 25 hours

    if (!lastBackup || !lastBackup.completedAt) {
      // No backup ever — critical
      const alreadyAlerted = await db.query.backupAlerts.findFirst({
        columns: { id: true },
        where: and(
          eq(backupAlerts.alertType, 'no_backup'),
          eq(backupAlerts.resolved, false),
          gt(backupAlerts.createdAt, new Date(Date.now() - 6 * 3600000))
        )
      });
      if (!alreadyAlerted) {
        const alertId = await insertAlert('no_backup', 'No backup has ever been completed');
        const alerted = await alertSuperAdmin(
          'WARNING: No database backup has ever been run',
          'Please configure automated backups immediately.\n\nVisit: /superadmin/backups'
        );
        if (!alerted.success) await dropUndeliveredAlert(alertId);
        return NextResponse.json({
          ok: false,
          alert: 'no_backup_ever',
          alert_delivered: alerted.success,
          ...(alerted.success ? {} : { alert_error: alerted.error ?? 'provider failure' }),
        });
      }
      return NextResponse.json({ ok: false, alert: 'no_backup_ever' });
    }

    const hoursSinceBackup = (now - lastBackup.completedAt.getTime()) / 3600000;

    if (hoursSinceBackup > alertThresholdHours) {
      const alreadyAlerted = await db.query.backupAlerts.findFirst({
        columns: { id: true },
        where: and(
          eq(backupAlerts.alertType, 'no_backup'),
          eq(backupAlerts.resolved, false),
          gt(backupAlerts.createdAt, new Date(Date.now() - 6 * 3600000))
        )
      });
      if (!alreadyAlerted) {
        const alertId = await insertAlert(
          'no_backup',
          `No backup in ${Math.floor(hoursSinceBackup)} hours. Last backup: ${lastBackup.completedAt.toISOString()}`,
        );
        const alerted = await alertSuperAdmin(
          `WARNING: No backup in ${Math.floor(hoursSinceBackup)} hours`,
          `Last successful backup: ${lastBackup.completedAt.toISOString()}\nStorage: ${lastBackup.storagePath}\nSize: ${lastBackup.sizeBytes ? (lastBackup.sizeBytes/1024/1024).toFixed(1)+'MB' : 'unknown'}\n\nPlease check the backup cron job.`
        );
        if (!alerted.success) {
          await dropUndeliveredAlert(alertId);
          return NextResponse.json({
            ok: false,
            hours_since_backup: hoursSinceBackup,
            alert_delivered: false,
            alert_error: alerted.error ?? 'provider failure',
          });
        }
      }
      return NextResponse.json({ ok: false, hours_since_backup: hoursSinceBackup });
    }

    return NextResponse.json({
      ok: true,
      last_backup: lastBackup.completedAt,
      hours_since: Math.round(hoursSinceBackup * 10) / 10,
    });
 
 
  } catch (err) {
    return apiError(err);
  }
}

// #3410: every attempt — run, failure, or lock-refusal — lands in cron_runs.
export const POST = instrumentCronRun('backup-health', cronRouteHandler);
