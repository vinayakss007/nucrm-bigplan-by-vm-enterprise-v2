/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * SOC 2 self-assessment report.
 *
 * This is a self-assessment, not a SOC 2 attestation: only an independent
 * auditor can issue a SOC 2 report. Each control below is grouped under one of
 * the five Trust Service Categories (CC, A, PI, C, P).
 *
 * Every status comes from a check that reads real data (the workspace's rows,
 * the Postgres catalogue or the deployment's configuration). A control the
 * application cannot observe — encryption at rest, uptime monitoring, input
 * validation coverage — is reported as `not_evaluated` with method `manual`,
 * never as `pass`. A check whose query fails is also `not_evaluated`, so a
 * read error can never turn into a passing control.
 */

import { db } from '@/drizzle/db';
import { sql, type SQL } from 'drizzle-orm';
import { runParallelReads } from '@/lib/db/request-connection';
import { SOC2_DISCLAIMER } from '@/lib/compliance/soc2-disclaimer';

export { SOC2_DISCLAIMER };

export type SOC2ControlStatus = 'pass' | 'warning' | 'fail' | 'not_evaluated';
export type SOC2RollupStatus = 'compliant' | 'partial' | 'non_compliant' | 'incomplete';

export interface SOC2ReportSection {
  category: string;
  categoryCode: string;
  controls: SOC2Control[];
  status: SOC2RollupStatus;
}

export interface SOC2Control {
  id: string;
  name: string;
  description: string;
  status: SOC2ControlStatus;
  /** `automated` controls were checked against data; `manual` ones were not checked. */
  method: 'automated' | 'manual';
  evidence: string;
  lastChecked: string;
}

export interface SOC2Report {
  tenantId: string;
  generatedAt: string;
  assessmentType: 'self_assessment';
  disclaimer: string;
  reportPeriod: { start: string; end: string };
  overallStatus: SOC2RollupStatus;
  sections: SOC2ReportSection[];
  summary: {
    totalControls: number;
    passing: number;
    warnings: number;
    failures: number;
    notEvaluated: number;
  };
}

/** A per-tenant backup older than this is not "recent" (the default schedule is monthly). */
export const BACKUP_MAX_AGE_DAYS = 35;
/** GDPR Art. 12(3): one month to answer a data subject request. */
export const DSR_MAX_OPEN_DAYS = 30;

type Row = Record<string, unknown>;

/** First row of a query, or null when the query fails (table missing, RLS, timeout). */
async function readRow(query: SQL): Promise<Row | null> {
  try {
    const res = await db.execute(query);
    return ((res.rows as Row[] | undefined)?.[0]) ?? {};
  } catch {
    return null;
  }
}

function num(row: Row | null, key: string): number {
  const v = Number(row?.[key] ?? 0);
  return Number.isFinite(v) ? v : 0;
}

function rollup(controls: SOC2Control[]): SOC2RollupStatus {
  if (controls.some(c => c.status === 'fail')) return 'non_compliant';
  if (controls.some(c => c.status === 'warning')) return 'partial';
  if (controls.some(c => c.status === 'not_evaluated')) return 'incomplete';
  return 'compliant';
}

function section(category: string, categoryCode: string, controls: SOC2Control[]): SOC2ReportSection {
  return { category, categoryCode, controls, status: rollup(controls) };
}

const UNREADABLE = 'Could not read the data needed for this check; review manually.';

function manual(id: string, name: string, description: string, evidence: string, now: string): SOC2Control {
  return { id, name, description, status: 'not_evaluated', method: 'manual', evidence, lastChecked: now };
}

/**
 * Generate a SOC 2 self-assessment report for a tenant.
 */
export async function generateSOC2Report(
  tenantId: string,
  periodDays: number = 90
): Promise<SOC2Report> {
  const now = new Date();
  const periodStart = new Date(now.getTime() - periodDays * 24 * 60 * 60 * 1000);

  // #4055: thunks on worker clients — under the pinned request connection a
  // bare Promise.all serialized the section reads on one client.
  const sections = await runParallelReads([
    () => evaluateSecurityControls(tenantId, periodStart, now),
    () => evaluateAvailabilityControls(tenantId, now),
    () => evaluateIntegrityControls(tenantId, periodStart, now),
    () => evaluateConfidentialityControls(now),
    () => evaluatePrivacyControls(tenantId, periodStart, now),
  ]);

  const allControls = sections.flatMap(s => s.controls);
  const count = (s: SOC2ControlStatus) => allControls.filter(c => c.status === s).length;

  return {
    tenantId,
    generatedAt: now.toISOString(),
    assessmentType: 'self_assessment',
    disclaimer: SOC2_DISCLAIMER,
    reportPeriod: { start: periodStart.toISOString(), end: now.toISOString() },
    overallStatus: rollup(allControls),
    sections,
    summary: {
      totalControls: allControls.length,
      passing: count('pass'),
      warnings: count('warning'),
      failures: count('fail'),
      notEvaluated: count('not_evaluated'),
    },
  };
}

async function evaluateSecurityControls(tenantId: string, periodStart: Date, periodEnd: Date): Promise<SOC2ReportSection> {
  const now = periodEnd.toISOString();
  const since = periodStart.toISOString();

  const [roles, sso, mfa, policy, logs, immutability] = await Promise.all([
    readRow(sql`SELECT COUNT(*)::int AS count FROM roles WHERE tenant_id = ${tenantId}`),
    readRow(sql`SELECT COUNT(*)::int AS count FROM sso_providers WHERE tenant_id = ${tenantId} AND is_active = true`),
    readRow(sql`SELECT COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE u.totp_enabled = true)::int AS enrolled
      FROM tenant_members tm JOIN users u ON u.id = tm.user_id
      WHERE tm.tenant_id = ${tenantId} AND tm.status = 'active' AND tm.deleted_at IS NULL`),
    readRow(sql`SELECT COALESCE(settings->'login_policy'->'two_factor'->>'enforcement', 'optional') AS enforcement
      FROM tenants WHERE id = ${tenantId}`),
    readRow(sql`SELECT COUNT(*)::int AS count FROM audit_logs
      WHERE tenant_id = ${tenantId} AND created_at >= ${since}::timestamptz`),
    // Migration 0042 installs BEFORE UPDATE and BEFORE DELETE triggers that
    // call audit_log_prevent_mutation(). tgtype bit 8 = DELETE, 16 = UPDATE.
    readRow(sql`SELECT
        COUNT(*) FILTER (WHERE (t.tgtype & 16) <> 0)::int AS blocks_update,
        COUNT(*) FILTER (WHERE (t.tgtype & 8) <> 0)::int AS blocks_delete
      FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_proc p ON p.oid = t.tgfoid
      WHERE n.nspname = 'public' AND c.relname = 'audit_logs'
        AND p.proname = 'audit_log_prevent_mutation'
        AND NOT t.tgisinternal AND t.tgenabled <> 'D'`),
  ]);

  const controls: SOC2Control[] = [];
  const auto = (c: Omit<SOC2Control, 'method' | 'lastChecked'>) => controls.push({ ...c, method: 'automated', lastChecked: now });

  auto(roles === null
    ? { id: 'CC6.1', name: 'Logical Access Controls', description: 'Role-based access control is configured for the workspace', status: 'not_evaluated', evidence: UNREADABLE }
    : { id: 'CC6.1', name: 'Logical Access Controls', description: 'Role-based access control is configured for the workspace',
        status: num(roles, 'count') > 0 ? 'pass' : 'warning',
        evidence: num(roles, 'count') > 0 ? `${num(roles, 'count')} roles defined in the workspace` : 'No roles found for the workspace' });

  auto(sso === null
    ? { id: 'CC6.2', name: 'Single Sign-On', description: 'An SSO identity provider is configured', status: 'not_evaluated', evidence: UNREADABLE }
    : { id: 'CC6.2', name: 'Single Sign-On', description: 'An SSO identity provider is configured',
        status: num(sso, 'count') > 0 ? 'pass' : 'warning',
        evidence: num(sso, 'count') > 0 ? `${num(sso, 'count')} active SSO provider(s)` : 'No active SSO provider configured' });

  const total = num(mfa, 'total');
  const enrolled = num(mfa, 'enrolled');
  const enforcement = String(policy?.['enforcement'] ?? 'unknown');
  auto(mfa === null || total === 0
    ? { id: 'CC6.3', name: 'Multi-Factor Authentication', description: 'Every active member has two-factor authentication enabled', status: 'not_evaluated', evidence: mfa === null ? UNREADABLE : 'No active members found' }
    : { id: 'CC6.3', name: 'Multi-Factor Authentication', description: 'Every active member has two-factor authentication enabled',
        status: enrolled === total ? 'pass' : 'warning',
        evidence: `${enrolled} of ${total} active members have two-factor authentication enabled; workspace policy setting: ${enforcement}` });

  auto(logs === null
    ? { id: 'CC7.1', name: 'System Monitoring', description: 'Audit logging is capturing workspace events', status: 'not_evaluated', evidence: UNREADABLE }
    : { id: 'CC7.1', name: 'System Monitoring', description: 'Audit logging is capturing workspace events',
        status: num(logs, 'count') > 0 ? 'pass' : 'warning',
        evidence: `${num(logs, 'count')} audit events recorded in the period` });

  const immutable = num(immutability, 'blocks_update') > 0 && num(immutability, 'blocks_delete') > 0;
  auto(immutability === null
    ? { id: 'CC7.2', name: 'Audit Log Integrity', description: 'Audit log rows cannot be updated or deleted', status: 'not_evaluated', evidence: UNREADABLE }
    : { id: 'CC7.2', name: 'Audit Log Integrity', description: 'Audit log rows cannot be updated or deleted',
        status: immutable ? 'pass' : 'fail',
        evidence: immutable
          ? 'Enabled database triggers block UPDATE and DELETE on audit_logs'
          : 'The UPDATE/DELETE blocking triggers on audit_logs are missing or disabled' });

  return section('Security', 'CC', controls);
}

async function evaluateAvailabilityControls(tenantId: string, periodEnd: Date): Promise<SOC2ReportSection> {
  const now = periodEnd.toISOString();
  const backup = await readRow(sql`SELECT
      MAX(completed_at) FILTER (WHERE status = 'completed') AS last_completed,
      COUNT(*) FILTER (WHERE status = 'failed' AND created_at >= NOW() - make_interval(days => ${BACKUP_MAX_AGE_DAYS}))::int AS recent_failures
    FROM tenant_backup_records WHERE tenant_id = ${tenantId}`);

  const controls: SOC2Control[] = [
    manual('A1.1', 'System Availability Monitoring', 'Uptime monitoring and alerting are in place',
      'Uptime monitoring runs outside the application and is not checked by this report', now),
  ];

  if (backup === null) {
    controls.push({ id: 'A1.2', name: 'Backup and Recovery', description: `A workspace backup completed in the last ${BACKUP_MAX_AGE_DAYS} days`,
      status: 'not_evaluated', method: 'automated', evidence: UNREADABLE, lastChecked: now });
  } else {
    const last = backup['last_completed'] ? new Date(String(backup['last_completed'])) : null;
    const ageDays = last ? Math.floor((periodEnd.getTime() - last.getTime()) / 86_400_000) : null;
    const failures = num(backup, 'recent_failures');
    const recent = ageDays !== null && ageDays <= BACKUP_MAX_AGE_DAYS;
    controls.push({
      id: 'A1.2', name: 'Backup and Recovery', description: `A workspace backup completed in the last ${BACKUP_MAX_AGE_DAYS} days`,
      status: recent ? (failures > 0 ? 'warning' : 'pass') : 'warning',
      method: 'automated',
      evidence: (last ? `Last completed backup ${last.toISOString()} (${ageDays} days ago)` : 'No completed workspace backup found')
        + (failures > 0 ? `; ${failures} failed backup(s) in the last ${BACKUP_MAX_AGE_DAYS} days` : '')
        + '. Restores are not tested by this report.',
      lastChecked: now,
    });
  }

  return section('Availability', 'A', controls);
}

async function evaluateIntegrityControls(tenantId: string, periodStart: Date, periodEnd: Date): Promise<SOC2ReportSection> {
  const now = periodEnd.toISOString();
  const changes = await readRow(sql`SELECT COUNT(*)::int AS count FROM audit_logs
    WHERE tenant_id = ${tenantId} AND action IN ('update', 'delete', 'create')
    AND created_at >= ${periodStart.toISOString()}::timestamptz`);

  const controls: SOC2Control[] = [
    manual('PI1.1', 'Input Validation', 'API inputs are validated against schemas',
      'Validation coverage of API routes is not checked by this report', now),
    changes === null
      ? { id: 'PI1.2', name: 'Change Management', description: 'Data changes are logged and traceable', status: 'not_evaluated', method: 'automated', evidence: UNREADABLE, lastChecked: now }
      : { id: 'PI1.2', name: 'Change Management', description: 'Data changes are logged and traceable',
          status: num(changes, 'count') > 0 ? 'pass' : 'warning', method: 'automated',
          evidence: num(changes, 'count') > 0
            ? `${num(changes, 'count')} create, update or delete events recorded in the audit log`
            : 'No create, update or delete events recorded in the period', lastChecked: now },
  ];

  return section('Processing Integrity', 'PI', controls);
}

async function evaluateConfidentialityControls(periodEnd: Date): Promise<SOC2ReportSection> {
  const now = periodEnd.toISOString();
  const rls = await readRow(sql`SELECT
      COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE NOT c.relrowsecurity)::int AS disabled,
      COUNT(*) FILTER (WHERE c.relrowsecurity AND NOT c.relforcerowsecurity)::int AS not_forced
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
      AND EXISTS (SELECT 1 FROM pg_attribute a
                  WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped)`);

  const controls: SOC2Control[] = [
    manual('C1.1', 'Data Encryption at Rest', 'Database storage is encrypted',
      'Storage encryption is an infrastructure setting the application cannot observe', now),
  ];
  const auto = (c: Omit<SOC2Control, 'method' | 'lastChecked'>) => controls.push({ ...c, method: 'automated', lastChecked: now });

  const appUrl = process.env['NEXT_PUBLIC_APP_URL'] ?? '';
  auto({ id: 'C1.2', name: 'Data Encryption in Transit', description: 'The application is served over HTTPS',
    status: !appUrl ? 'not_evaluated' : appUrl.startsWith('https://') ? 'pass' : 'fail',
    evidence: !appUrl ? 'NEXT_PUBLIC_APP_URL is not set'
      : appUrl.startsWith('https://') ? 'The configured application URL uses HTTPS; certificate and cipher settings are not checked'
      : 'The configured application URL does not use HTTPS' });

  const total = num(rls, 'total');
  const disabled = num(rls, 'disabled');
  const notForced = num(rls, 'not_forced');
  auto(rls === null || total === 0
    ? { id: 'C1.3', name: 'Tenant Data Isolation', description: 'Row-level security is enabled and forced on every table with a tenant_id column', status: 'not_evaluated', evidence: rls === null ? UNREADABLE : 'No tenant-scoped tables found' }
    : { id: 'C1.3', name: 'Tenant Data Isolation', description: 'Row-level security is enabled and forced on every table with a tenant_id column',
        status: disabled > 0 ? 'fail' : notForced > 0 ? 'warning' : 'pass',
        evidence: `${total - disabled} of ${total} tenant-scoped tables have row-level security enabled`
          + (notForced > 0 ? `; ${notForced} do not force it for the table owner` : '') });

  // Lengths only: key material is never read into the report.
  const secretKeyLength = (process.env['ENCRYPTION_KEY'] ?? '').length;
  auto({ id: 'C1.4', name: 'Secret Encryption Key', description: 'Stored credentials and keys are encrypted with a configured key of at least 32 characters',
    status: secretKeyLength >= 32 ? 'pass' : secretKeyLength > 0 ? 'warning' : 'fail',
    evidence: secretKeyLength >= 32 ? 'ENCRYPTION_KEY is configured'
      : secretKeyLength > 0 ? 'ENCRYPTION_KEY is shorter than 32 characters' : 'ENCRYPTION_KEY is not configured' });

  const backupKeySet = Boolean(process.env['BACKUP_ENCRYPTION_KEY']);
  auto({ id: 'C1.5', name: 'Backup Encryption', description: 'Backup files are encrypted before they are stored',
    status: backupKeySet ? 'pass' : 'warning',
    evidence: backupKeySet ? 'BACKUP_ENCRYPTION_KEY is configured' : 'BACKUP_ENCRYPTION_KEY is not set, so backups are stored unencrypted' });

  return section('Confidentiality', 'C', controls);
}

async function evaluatePrivacyControls(tenantId: string, periodStart: Date, periodEnd: Date): Promise<SOC2ReportSection> {
  const now = periodEnd.toISOString();
  const [retention, dsr] = await Promise.all([
    readRow(sql`SELECT COUNT(*)::int AS count FROM data_retention_policies
      WHERE tenant_id = ${tenantId} AND is_active = true`),
    readRow(sql`SELECT
        COUNT(*) FILTER (WHERE status IN ('pending', 'processing')
          AND created_at < NOW() - make_interval(days => ${DSR_MAX_OPEN_DAYS}))::int AS overdue,
        COUNT(*) FILTER (WHERE status = 'failed' AND created_at >= ${periodStart.toISOString()}::timestamptz)::int AS failed,
        COUNT(*) FILTER (WHERE status = 'completed' AND created_at >= ${periodStart.toISOString()}::timestamptz)::int AS completed
      FROM compliance_requests
      WHERE tenant_id = ${tenantId} AND type IN ('gdpr_export', 'gdpr_delete')`),
  ]);

  const controls: SOC2Control[] = [];
  const auto = (c: Omit<SOC2Control, 'method' | 'lastChecked'>) => controls.push({ ...c, method: 'automated', lastChecked: now });

  // Retention rows are metadata: no job deletes data under them yet (register
  // reg:2117), so a configured policy is still only a warning.
  auto(retention === null
    ? { id: 'P1.1', name: 'Data Retention Policies', description: 'Data retention policies are configured and applied', status: 'not_evaluated', evidence: UNREADABLE }
    : { id: 'P1.1', name: 'Data Retention Policies', description: 'Data retention policies are configured and applied',
        status: 'warning',
        evidence: (num(retention, 'count') > 0 ? `${num(retention, 'count')} active retention policies` : 'No retention policies configured')
          + '; policies are not yet applied automatically' });

  const overdue = num(dsr, 'overdue');
  const failed = num(dsr, 'failed');
  auto(dsr === null
    ? { id: 'P1.2', name: 'Data Subject Rights', description: `Data subject requests are answered within ${DSR_MAX_OPEN_DAYS} days`, status: 'not_evaluated', evidence: UNREADABLE }
    : { id: 'P1.2', name: 'Data Subject Rights', description: `Data subject requests are answered within ${DSR_MAX_OPEN_DAYS} days`,
        status: overdue > 0 ? 'fail' : failed > 0 ? 'warning' : 'pass',
        evidence: `${num(dsr, 'completed')} completed and ${failed} failed export/deletion requests in the period; ${overdue} open longer than ${DSR_MAX_OPEN_DAYS} days` });

  controls.push(manual('P1.3', 'Data Processing Records', 'Processing activities are documented',
    'Records of processing activities are maintained outside the application and are not checked by this report', now));

  return section('Privacy', 'P', controls);
}
