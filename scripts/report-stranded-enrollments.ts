/**
 * #2816 — who is stranded, counted before anyone decides what to do about it.
 *
 * #2793 fixed the six writers that left `sequence_enrollments.next_step_at`
 * NULL, but rows already stranded stay stranded: the due sweep requires
 * `next_step_at <= NOW()` and `NULL <= NOW()` is NULL, so those drips never
 * send while still reading as "active" in every UI and count.
 *
 * This script is the report half of the suggested shape in #2816: it writes
 * nothing (one read-only transaction, rolled back), groups the stranded rows
 * by tenant and sequence, and prints counts plus the enrolled-at range per
 * group. Backfilling (`next_step_at = now()`) or cancelling them is a mail
 * blast and stays an explicit owner decision — this tool only makes that
 * decision an informed one.
 *
 * The super-admin GUC is not optional: under FORCE RLS the bare app role
 * counts zero rows on a full database (#3280), which would report "nothing
 * stranded" over a populated one — the db:state lesson, applied here.
 *
 * Usage: npx tsx scripts/report-stranded-enrollments.ts [--json]
 *        (reads DATABASE_URL via .env.local / environment, like db:state)
 * Exit codes: 0 reported, 2 usage/no DATABASE_URL, 1 query failure.
 */
import { config } from 'dotenv';
config({ path: '.env.local' });

import { pathToFileURL } from 'node:url';
import { Pool } from 'pg';
import { pgSslConfig } from '../lib/db/ssl-config';
import { describeTarget, formatTarget } from './seed/destructive';

export interface StrandedGroup {
  tenantId: string;
  sequenceId: string;
  sequenceName: string | null;
  sequenceStatus: string | null;
  stranded: number;
  oldestEnrolledAt: string | null;
  newestEnrolledAt: string | null;
}

export const STRANDED_SQL = `
  SELECT e.tenant_id AS "tenantId",
         e.sequence_id AS "sequenceId",
         s.name AS "sequenceName",
         s.status AS "sequenceStatus",
         count(*)::int AS stranded,
         min(e.enrolled_at) AS "oldestEnrolledAt",
         max(e.enrolled_at) AS "newestEnrolledAt"
    FROM sequence_enrollments e
    LEFT JOIN sequences s ON s.id = e.sequence_id
   WHERE e.status = 'active'
     AND e.next_step_at IS NULL
     AND e.deleted_at IS NULL
   GROUP BY e.tenant_id, e.sequence_id, s.name, s.status
   ORDER BY stranded DESC, e.tenant_id, e.sequence_id`;

export interface StrandedTotals {
  stranded: number;
  tenants: number;
  sequences: number;
}

/** Roll the per-group rows up into the headline numbers an owner decides on. */
export function summarizeGroups(groups: readonly StrandedGroup[]): StrandedTotals {
  return {
    stranded: groups.reduce((sum, g) => sum + g.stranded, 0),
    tenants: new Set(groups.map((g) => g.tenantId)).size,
    sequences: new Set(groups.map((g) => g.sequenceId)).size,
  };
}

export function formatReport(target: string, groups: readonly StrandedGroup[]): string {
  const totals = summarizeGroups(groups);
  const lines = [
    `[stranded-enrollments] target ${target}`,
    `[stranded-enrollments] ${totals.stranded} active enrollment(s) with next_step_at NULL`
      + ` across ${totals.tenants} tenant(s) / ${totals.sequences} sequence(s) — report only, nothing written (#2816)`,
  ];
  if (totals.stranded === 0) {
    lines.push('[stranded-enrollments] none stranded: every active enrollment has a next step scheduled.');
    return lines.join('\n');
  }
  for (const g of groups) {
    const name = g.sequenceName ?? '(sequence gone)';
    const status = g.sequenceStatus ?? 'unknown';
    const range = g.oldestEnrolledAt && g.newestEnrolledAt && g.oldestEnrolledAt !== g.newestEnrolledAt
      ? `, enrolled ${g.oldestEnrolledAt} .. ${g.newestEnrolledAt}`
      : g.oldestEnrolledAt ? `, enrolled ${g.oldestEnrolledAt}` : '';
    lines.push(`  tenant ${g.tenantId}  sequence ${g.sequenceId} "${name}" (${status}): ${g.stranded} stranded${range}`);
  }
  lines.push('[stranded-enrollments] next step is an owner call: backfill next_step_at, or cancel — see #2816.');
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

function toIso(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

async function main(): Promise<void> {
  let args: ReturnType<typeof parseReportArgs>;
  try {
    args = parseReportArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`[stranded-enrollments] ${e instanceof Error ? e.message : String(e)}`);
    process.exit(2);
  }
  if (args.help) {
    console.log('usage: npx tsx scripts/report-stranded-enrollments.ts [--json]  # report only, writes nothing (#2816)');
    return;
  }

  const target = describeTarget(process.env.DATABASE_URL);
  if (!target) {
    console.error('[stranded-enrollments] DATABASE_URL is unset or is not a PostgreSQL URL — refusing to guess which database to look at.');
    process.exit(2);
  }

  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1, ssl: pgSslConfig() });
  try {
    const client = await pool.connect();
    let groups: StrandedGroup[] = [];
    try {
      await client.query('BEGIN');
      await client.query('SET TRANSACTION READ ONLY');
      await client.query(`SELECT set_config('app.is_super_admin', 'true', true)`);
      const { rows } = await client.query(STRANDED_SQL);
      groups = rows.map((r) => ({
        tenantId: String(r.tenantId),
        sequenceId: String(r.sequenceId),
        sequenceName: r.sequenceName === null || r.sequenceName === undefined ? null : String(r.sequenceName),
        sequenceStatus: r.sequenceStatus === null || r.sequenceStatus === undefined ? null : String(r.sequenceStatus),
        stranded: Number(r.stranded),
        oldestEnrolledAt: toIso(r.oldestEnrolledAt),
        newestEnrolledAt: toIso(r.newestEnrolledAt),
      }));
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
    if (args.json) {
      console.log(JSON.stringify({
        generatedAt: new Date().toISOString(),
        target: formatTarget(target),
        totals: summarizeGroups(groups),
        groups,
      }, null, 2));
    } else {
      console.log(formatReport(formatTarget(target), groups));
    }
  } catch (e) {
    console.error(`[stranded-enrollments] query failed: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  } finally {
    await pool.end().catch(() => undefined);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main();
}
