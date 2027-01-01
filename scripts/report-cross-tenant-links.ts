/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #5476 — existing rows whose link column points into another workspace.
 *
 * New writes linking a row to another workspace's contact, company, deal or
 * lead are refused by two mechanisms: #5481's migration 0169 adds composite
 * FKs (tenant_id, <link>) -> (tenant_id, id) for 11 links on deals, leads,
 * contacts, tasks and activities, and migration 0172 adds
 * enforce_same_tenant_links() triggers for the other 68. For those 11, #5491's
 * migration 0170 already set pre-0169 cross-workspace links to NULL and
 * VALIDATEd the FKs, so on a migrated database they report clean. The trigger
 * does not touch rows written before 0172 (production has some from the QA
 * test in #5476): it only fires when a link column is written. Until those are
 * cleaned up, a hard delete in the target's workspace still nulls or deletes
 * them through the FK action. The report still covers ALL 79 links, so it also
 * checks the 11 on a database that has not run 0170 yet.
 *
 * This script writes nothing (one READ ONLY transaction, rolled back). For
 * every guarded (table, column) pair it counts rows whose link resolves to a
 * record of another tenant, and rows whose link resolves to no record at all
 * (possible only where the FK is missing, e.g. visitors.identified_contact_id
 * on a migration-built database). Clearing or re-pointing them is an owner
 * decision; nothing here fixes data.
 *
 * The super-admin GUC is required: under FORCE RLS the bare app role sees no
 * rows at all, which would report "clean" over a populated database (#3280).
 *
 * Usage: npx tsx scripts/report-cross-tenant-links.ts [--json]
 *        (reads DATABASE_URL via .env.local / environment, like db:state)
 * Exit codes: 0 clean, 3 cross-tenant or dangling links found,
 *             2 usage/no DATABASE_URL, 1 query failure.
 */
import { config } from 'dotenv';
config({ path: '.env.local' });

import { pathToFileURL } from 'node:url';
import { Pool, type PoolClient } from 'pg';
import { pgSslConfig } from '../lib/db/ssl-config';
import { describeTarget, formatTarget } from './seed/destructive';

export type LinkTarget = 'contacts' | 'companies' | 'deals' | 'leads';

/**
 * Every link column: tables with a NOT NULL tenant_id and a single-column FK
 * (in drizzle/schema) to one of the four targets, whether 0169's composite FK
 * or 0172's trigger guards it. tests/unit/cross-tenant-link-guard-5476.test.ts
 * pins this list to the schema, and to 0172's CREATE TRIGGER statements plus
 * 0169's composite FKs.
 */
export const LINK_COLUMNS: ReadonlyArray<readonly [table: string, column: string, target: LinkTarget]> = [
  ['activities', 'company_id', 'companies'],
  ['activities', 'contact_id', 'contacts'],
  ['activities', 'deal_id', 'deals'],
  ['activities', 'lead_id', 'leads'],
  ['ai_email_drafts', 'contact_id', 'contacts'],
  ['ai_email_drafts', 'deal_id', 'deals'],
  ['bookings', 'contact_id', 'contacts'],
  ['call_logs', 'company_id', 'companies'],
  ['call_logs', 'contact_id', 'contacts'],
  ['call_logs', 'deal_id', 'deals'],
  ['call_notes', 'contact_id', 'contacts'],
  ['call_recordings', 'contact_id', 'contacts'],
  ['churn_predictions', 'contact_id', 'contacts'],
  ['comm_email_drafts', 'contact_id', 'contacts'],
  ['comm_email_drafts', 'deal_id', 'deals'],
  ['contact_emails', 'contact_id', 'contacts'],
  ['contact_lifecycle_history', 'contact_id', 'contacts'],
  ['contact_merge_history', 'merged_contact_id', 'contacts'],
  ['contact_merge_history', 'primary_contact_id', 'contacts'],
  ['contact_scores', 'contact_id', 'contacts'],
  ['contacts', 'company_id', 'companies'],
  ['contracts', 'company_id', 'companies'],
  ['contracts', 'contact_id', 'contacts'],
  ['conversation_metrics', 'contact_id', 'contacts'],
  ['csat_surveys', 'contact_id', 'contacts'],
  ['deal_forecasts', 'deal_id', 'deals'],
  ['deal_products', 'deal_id', 'deals'],
  ['deals', 'company_id', 'companies'],
  ['deals', 'contact_id', 'contacts'],
  ['email_clicks', 'contact_id', 'contacts'],
  ['email_log', 'contact_id', 'contacts'],
  ['email_opens', 'contact_id', 'contacts'],
  ['email_threads', 'contact_id', 'contacts'],
  ['email_tracking', 'contact_id', 'contacts'],
  ['follow_ups', 'contact_id', 'contacts'],
  ['follow_ups', 'deal_id', 'deals'],
  ['follow_ups', 'lead_id', 'leads'],
  ['form_submissions', 'contact_id', 'contacts'],
  ['invoices', 'company_id', 'companies'],
  ['invoices', 'contact_id', 'contacts'],
  ['invoices', 'deal_id', 'deals'],
  ['lead_activities', 'lead_id', 'leads'],
  ['lead_assignments', 'contact_id', 'contacts'],
  ['lead_assignments', 'lead_id', 'leads'],
  ['lead_offers', 'lead_id', 'leads'],
  ['lead_warming_messages', 'contact_id', 'contacts'],
  ['lead_warming_replies', 'contact_id', 'contacts'],
  ['lead_warming_schedule', 'contact_id', 'contacts'],
  ['leads', 'company_id', 'companies'],
  ['leads', 'contact_id', 'contacts'],
  ['leads', 'converted_contact_id', 'contacts'],
  ['meetings', 'contact_id', 'contacts'],
  ['meetings', 'deal_id', 'deals'],
  ['orders', 'company_id', 'companies'],
  ['orders', 'contact_id', 'contacts'],
  ['quotes', 'company_id', 'companies'],
  ['quotes', 'contact_id', 'contacts'],
  ['quotes', 'deal_id', 'deals'],
  ['sequence_enrollments', 'contact_id', 'contacts'],
  ['service_subscriptions', 'company_id', 'companies'],
  ['service_subscriptions', 'contact_id', 'contacts'],
  ['services', 'company_id', 'companies'],
  ['services', 'contact_id', 'contacts'],
  ['sms_messages', 'contact_id', 'contacts'],
  ['support_tickets', 'company_id', 'companies'],
  ['support_tickets', 'contact_id', 'contacts'],
  ['support_tickets', 'deal_id', 'deals'],
  ['support_tickets', 'lead_id', 'leads'],
  ['tasks', 'company_id', 'companies'],
  ['tasks', 'contact_id', 'contacts'],
  ['tasks', 'deal_id', 'deals'],
  ['tasks', 'lead_id', 'leads'],
  ['ticket_replies', 'contact_id', 'contacts'],
  ['visitors', 'identified_contact_id', 'contacts'],
  ['voice_calls', 'contact_id', 'contacts'],
  ['voice_calls', 'deal_id', 'deals'],
  ['whatsapp_conversations', 'contact_id', 'contacts'],
  ['workflow_executions', 'contact_id', 'contacts'],
  ['workflow_executions', 'lead_id', 'leads'],];

const IDENT = /^[a-z][a-z0-9_]*$/;

/** The per-pair count. Identifiers come only from LINK_COLUMNS and are checked. */
export function linkReportSql(table: string, column: string, target: LinkTarget): string {
  for (const id of [table, column, target]) {
    if (!IDENT.test(id)) throw new Error(`unsafe identifier: ${id}`);
  }
  return `
  SELECT r.tenant_id::text AS "rowTenant",
         t.tenant_id::text AS "targetTenant",
         count(*)::int AS rows
    FROM public."${table}" r
    LEFT JOIN public."${target}" t ON t.id = r."${column}"
   WHERE r."${column}" IS NOT NULL
     AND r.tenant_id IS NOT NULL
     AND t.tenant_id IS DISTINCT FROM r.tenant_id
   GROUP BY r.tenant_id, t.tenant_id
   ORDER BY rows DESC, 1, 2`;
}

export interface LinkFinding {
  table: string;
  column: string;
  target: LinkTarget;
  /** The tenant that owns the row. */
  rowTenant: string;
  /** The tenant that owns the linked record, or null when no record has that id. */
  targetTenant: string | null;
  rows: number;
}

export interface LinkTotals {
  crossTenant: number;
  dangling: number;
  columns: number;
}

export function summarizeFindings(findings: readonly LinkFinding[]): LinkTotals {
  return {
    crossTenant: findings.filter((f) => f.targetTenant !== null).reduce((s, f) => s + f.rows, 0),
    dangling: findings.filter((f) => f.targetTenant === null).reduce((s, f) => s + f.rows, 0),
    columns: new Set(findings.map((f) => `${f.table}.${f.column}`)).size,
  };
}

export function formatReport(target: string, findings: readonly LinkFinding[], skipped: readonly string[]): string {
  const totals = summarizeFindings(findings);
  const lines = [
    `[cross-tenant-links] target ${target}`,
    `[cross-tenant-links] ${totals.crossTenant} row(s) linked to another workspace's record, `
      + `${totals.dangling} linked to no record, in ${totals.columns} column(s) — report only, nothing written (#5476)`,
  ];
  if (skipped.length > 0) {
    lines.push(`[cross-tenant-links] skipped (table or column not in this database): ${skipped.join(', ')}`);
  }
  if (findings.length === 0) {
    lines.push('[cross-tenant-links] clean: every link points to a record of the same workspace.');
    return lines.join('\n');
  }
  for (const f of findings) {
    const where = f.targetTenant === null ? 'no record' : `tenant ${f.targetTenant}'s ${f.target}`;
    lines.push(`  ${f.table}.${f.column}: ${f.rows} row(s) of tenant ${f.rowTenant} -> ${where}`);
  }
  lines.push('[cross-tenant-links] next step is an owner call: null or re-point these links (no auto-fix).');
  return lines.join('\n');
}

export function parseReportArgs(argv: string[]): { json: boolean; help: boolean } {
  const args = { json: false, help: false };
  for (const a of argv) {
    if (a === '--json') args.json = true;
    else if (a === '--help' || a === '-h') args.help = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  return args;
}

async function existingColumns(client: PoolClient): Promise<Set<string>> {
  const { rows } = await client.query(
    `SELECT table_name || '.' || column_name AS key
       FROM information_schema.columns
      WHERE table_schema = 'public'`,
  );
  return new Set(rows.map((r) => String(r.key)));
}

/** Run every pair inside the caller's (read-only) transaction. */
export async function collectFindings(client: PoolClient): Promise<{ findings: LinkFinding[]; skipped: string[] }> {
  const present = await existingColumns(client);
  const findings: LinkFinding[] = [];
  const skipped: string[] = [];
  for (const [table, column, target] of LINK_COLUMNS) {
    if (!present.has(`${table}.${column}`) || !present.has(`${table}.tenant_id`) || !present.has(`${target}.tenant_id`)) {
      skipped.push(`${table}.${column}`);
      continue;
    }
    const { rows } = await client.query(linkReportSql(table, column, target));
    for (const r of rows) {
      findings.push({
        table,
        column,
        target,
        rowTenant: String(r.rowTenant),
        targetTenant: r.targetTenant === null || r.targetTenant === undefined ? null : String(r.targetTenant),
        rows: Number(r.rows),
      });
    }
  }
  return { findings, skipped };
}

async function main(): Promise<void> {
  let args: ReturnType<typeof parseReportArgs>;
  try {
    args = parseReportArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`[cross-tenant-links] ${e instanceof Error ? e.message : String(e)}`);
    process.exit(2);
  }
  if (args.help) {
    console.log('usage: npx tsx scripts/report-cross-tenant-links.ts [--json]  # report only, writes nothing (#5476)');
    return;
  }

  const target = describeTarget(process.env.DATABASE_URL);
  if (!target) {
    console.error('[cross-tenant-links] DATABASE_URL is unset or is not a PostgreSQL URL — refusing to guess which database to look at.');
    process.exit(2);
  }

  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1, ssl: pgSslConfig() });
  let exitCode = 0;
  try {
    const client = await pool.connect();
    let result: { findings: LinkFinding[]; skipped: string[] } = { findings: [], skipped: [] };
    try {
      await client.query('BEGIN');
      await client.query('SET TRANSACTION READ ONLY');
      await client.query(`SELECT set_config('app.is_super_admin', 'true', true)`);
      result = await collectFindings(client);
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
    if (args.json) {
      console.log(JSON.stringify({
        generatedAt: new Date().toISOString(),
        target: formatTarget(target),
        totals: summarizeFindings(result.findings),
        skipped: result.skipped,
        findings: result.findings,
      }, null, 2));
    } else {
      console.log(formatReport(formatTarget(target), result.findings, result.skipped));
    }
    if (result.findings.length > 0) exitCode = 3;
  } catch (e) {
    console.error(`[cross-tenant-links] query failed: ${e instanceof Error ? e.message : String(e)}`);
    exitCode = 1;
  } finally {
    await pool.end().catch(() => undefined);
  }
  process.exit(exitCode);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main();
}
