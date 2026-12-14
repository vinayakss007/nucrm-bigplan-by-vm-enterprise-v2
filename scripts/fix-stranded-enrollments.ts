/**
 * #2816 — the write half of the stranded-enrollment fix, gated so it cannot
 * fire on a fleet-wide impulse.
 *
 * `scripts/report-stranded-enrollments.ts` counts who is stranded (active
 * enrollments whose `next_step_at` is NULL — invisible to the due sweep,
 * which requires `next_step_at <= NOW()`). This script is the other half of
 * the shape #2816 suggested: report first, then write only for ONE tenant +
 * ONE sequence named on the command line, behind three explicit acts:
 *
 *   --tenant <uuid> --sequence <uuid>   the exact group from the report
 *   --yes                               the flag convention of migrate.ts
 *   NUCRM_ALLOW_STRANDED_FIX=1          the env opt-in (#3282 vocabulary)
 *
 * `--dry-run` with `--apply` prints the scoped count and writes nothing;
 * with none of the flags at all the script is a report. Backfill modes:
 * `backfill-now` resumes the drip on the next cron tick;
 * `backfill-delay` honours the wait of the step each row is actually on
 * (`step_number = current_step`, active steps only — the same lookup
 * `firstStepDueAt` in lib/cron/sequence-steps.ts performs, delay 0 when no
 * runnable step exists, so the sweep completes the row visibly instead of
 * it staying silent). `cancel` mirrors `cancelOpenEnrollments`: status
 * 'cancelled', completed_at set, pending step logs cancelled with it.
 *
 * Every write re-checks the stranded predicate inside the same statement
 * (`status='active' AND next_step_at IS NULL AND deleted_at IS NULL`), so a
 * row fixed, cancelled or tombstoned between the report and the write is
 * simply not touched. Runs under the super-admin GUC for the same FORCE RLS
 * reason as the report (#3280): an unprivileged count reads 0 on a full
 * database, and an unprivileged update would match nothing either.
 *
 * Usage:
 *   npx tsx scripts/fix-stranded-enrollments.ts                      # report
 *   npx tsx scripts/fix-stranded-enrollments.ts --apply backfill-delay \
 *       --tenant <uuid> --sequence <uuid> --yes                      # + env opt-in
 * Exit codes: 0 reported/applied/nothing-to-do, 2 usage or gate refusal,
 * 1 query failure.
 */
import { config } from 'dotenv';
config({ path: '.env.local' });

import { pathToFileURL } from 'node:url';
import { Pool } from 'pg';
import { pgSslConfig } from '../lib/db/ssl-config';
import { describeTarget, formatTarget } from './seed/destructive';
import {
  STRANDED_SQL,
  formatReport,
  summarizeGroups,
  type StrandedGroup,
} from './report-stranded-enrollments';

/** The env opt-in an apply run has to carry (#3282 vocabulary). */
export const STRANDED_FIX_OPT_IN_ENV = 'NUCRM_ALLOW_STRANDED_FIX';

export type FixMode = 'backfill-now' | 'backfill-delay' | 'cancel';
const FIX_MODES: readonly FixMode[] = ['backfill-now', 'backfill-delay', 'cancel'];

export interface FixArgs {
  json: boolean;
  help: boolean;
  dryRun: boolean;
  apply: FixMode | null;
  tenantId: string | null;
  sequenceId: string | null;
  yes: boolean;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseFixArgs(argv: readonly string[]): FixArgs {
  const args: FixArgs = {
    json: false, help: false, dryRun: false, apply: null, tenantId: null, sequenceId: null, yes: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const value = (): string => {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) throw new Error(`${a} needs a value`);
      i += 1;
      return v;
    };
    const uuidValue = (): string => {
      const v = value();
      if (!UUID_RE.test(v)) throw new Error(`${a} must be a uuid, got "${v}"`);
      return v;
    };
    switch (a) {
      case '--json': args.json = true; break;
      case '--help': case '-h': args.help = true; break;
      case '--dry-run': case '-n': args.dryRun = true; break;
      case '--yes': case '-y': case '--confirm': args.yes = true; break;
      case '--tenant': args.tenantId = uuidValue(); break;
      case '--sequence': args.sequenceId = uuidValue(); break;
      case '--apply': {
        const mode = value();
        if (!FIX_MODES.includes(mode as FixMode)) {
          throw new Error(`--apply must be one of ${FIX_MODES.join(', ')}, got "${mode}"`);
        }
        args.apply = mode as FixMode;
        break;
      }
      default: throw new Error(`unknown argument: ${a}`);
    }
  }
  return args;
}

/**
 * The apply gate. `null` means proceed; a string is the refusal to print.
 * Report and dry-run runs never reach it. Scope is checked first because a
 * fleet-wide write is the one outcome no combination of --yes and env
 * opt-in may buy.
 */
export function gateApply(args: FixArgs, envValue: string | undefined): string | null {
  if (!args.apply || args.dryRun) return null;
  if (!args.tenantId || !args.sequenceId) {
    return 'refusing a fleet-wide fix: --tenant <uuid> and --sequence <uuid> are both required '
      + '(take them from the report above).';
  }
  if (!args.yes) return 'refusing to write without --yes.';
  if (envValue !== '1') return `${STRANDED_FIX_OPT_IN_ENV}=1 is not set — refusing to write.`;
  return null;
}

/** The stranded predicate every write re-checks in-statement. $1/$2 = tenant, sequence. */
const STRANDED_PREDICATE = `
     AND e.status = 'active'
     AND e.next_step_at IS NULL
     AND e.deleted_at IS NULL`;

export const BACKFILL_NOW_SQL = `
  UPDATE sequence_enrollments e
     SET next_step_at = NOW(),
         "updated_at" = NOW()
   WHERE e.tenant_id = $1::uuid
     AND e.sequence_id = $2::uuid${STRANDED_PREDICATE}
  RETURNING e.id`;

export const BACKFILL_DELAY_SQL = `
  WITH due AS (
    SELECT e.id,
           COALESCE(s.delay_days, 0) AS dd,
           COALESCE(s.delay_hours, 0) AS dh,
           COALESCE(s.delay_minutes, 0) AS dm
      FROM sequence_enrollments e
      LEFT JOIN sequence_steps s
        ON s.sequence_id = e.sequence_id
       AND s.tenant_id = e.tenant_id
       AND s.step_number = e.current_step
       AND s.is_active = true
       AND s.deleted_at IS NULL
     WHERE e.tenant_id = $1::uuid
       AND e.sequence_id = $2::uuid${STRANDED_PREDICATE}
  )
  UPDATE sequence_enrollments e
     SET next_step_at = NOW() + make_interval(days => d.dd, hours => d.dh, mins => d.dm),
         "updated_at" = NOW()
    FROM due d
   WHERE e.id = d.id
  RETURNING e.id`;

export const CANCEL_SQL = `
  WITH touched AS (
    UPDATE sequence_enrollments e
       SET status = 'cancelled',
           completed_at = NOW(),
           "updated_at" = NOW()
     WHERE e.tenant_id = $1::uuid
       AND e.sequence_id = $2::uuid${STRANDED_PREDICATE}
    RETURNING e.id
  ), logs AS (
    UPDATE sequence_step_logs l
       SET status = 'cancelled',
           "updated_at" = NOW()
      FROM touched t
     WHERE l.enrollment_id = t.id
       AND l.tenant_id = $1::uuid
       AND l.status = 'pending'
    RETURNING l.id
  )
  SELECT (SELECT count(*) FROM touched)::int AS enrollments,
         (SELECT count(*) FROM logs)::int AS step_logs`;

/** Map a mode to its statement. Exported so the shape stays test-pinned. */
export function applySqlFor(mode: FixMode): string {
  if (mode === 'backfill-now') return BACKFILL_NOW_SQL;
  if (mode === 'backfill-delay') return BACKFILL_DELAY_SQL;
  return CANCEL_SQL;
}

function toIso(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function mapGroups(rows: Record<string, unknown>[]): StrandedGroup[] {
  return rows.map((r) => ({
    tenantId: String(r.tenantId),
    sequenceId: String(r.sequenceId),
    sequenceName: r.sequenceName === null || r.sequenceName === undefined ? null : String(r.sequenceName),
    sequenceStatus: r.sequenceStatus === null || r.sequenceStatus === undefined ? null : String(r.sequenceStatus),
    stranded: Number(r.stranded),
    oldestEnrolledAt: toIso(r.oldestEnrolledAt),
    newestEnrolledAt: toIso(r.newestEnrolledAt),
  }));
}

const USAGE = 'usage: npx tsx scripts/fix-stranded-enrollments.ts [--json] [--dry-run] '
  + '[--apply backfill-now|backfill-delay|cancel --tenant <uuid> --sequence <uuid> --yes]  (env: '
  + `${STRANDED_FIX_OPT_IN_ENV}=1 to write) (#2816)`;

async function main(): Promise<void> {
  let args: FixArgs;
  try {
    args = parseFixArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`[stranded-fix] ${e instanceof Error ? e.message : String(e)}\n[stranded-fix] ${USAGE}`);
    process.exit(2);
  }
  if (args.help) {
    console.log(USAGE);
    return;
  }

  const refusal = gateApply(args, process.env[STRANDED_FIX_OPT_IN_ENV]);
  if (refusal) {
    console.error(`[stranded-fix] ${refusal}\n[stranded-fix] ${USAGE}`);
    process.exit(2);
  }

  const target = describeTarget(process.env.DATABASE_URL);
  if (!target) {
    console.error('[stranded-fix] DATABASE_URL is unset or is not a PostgreSQL URL — refusing to guess which database to look at.');
    process.exit(2);
  }
  const targetLabel = formatTarget(target);

  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1, ssl: pgSslConfig() });
  try {
    const client = await pool.connect();
    try {
      // Report first, always read-only — the apply below works from these numbers.
      await client.query('BEGIN');
      await client.query('SET TRANSACTION READ ONLY');
      await client.query(`SELECT set_config('app.is_super_admin', 'true', true)`);
      const { rows } = await client.query(STRANDED_SQL);
      await client.query('ROLLBACK');
      const groups = mapGroups(rows);

      if (!args.apply) {
        if (args.json) {
          console.log(JSON.stringify({
            generatedAt: new Date().toISOString(), target: targetLabel,
            totals: summarizeGroups(groups), groups, applied: null,
          }, null, 2));
        } else {
          console.log(formatReport(targetLabel, groups));
        }
        return;
      }

      const scoped = groups.find((g) => g.tenantId === args.tenantId && g.sequenceId === args.sequenceId);
      if (!scoped) {
        console.log(args.json
          ? JSON.stringify({ target: targetLabel, applied: args.apply, tenantId: args.tenantId, sequenceId: args.sequenceId, updated: 0, note: 'nothing stranded in scope' }, null, 2)
          : `[stranded-fix] nothing stranded for tenant ${args.tenantId} sequence ${args.sequenceId} — nothing to do.`);
        return;
      }

      if (args.dryRun) {
        console.log(`[stranded-fix] dry-run: would ${args.apply} ${scoped.stranded} enrollment(s) `
          + `for tenant ${args.tenantId} sequence ${args.sequenceId}. Nothing written.`);
        return;
      }

      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.is_super_admin', 'true', true)`);
      let updated = 0;
      let stepLogs = 0;
      if (args.apply === 'cancel') {
        const { rows: cancelled } = await client.query(CANCEL_SQL, [args.tenantId, args.sequenceId]);
        updated = Number(cancelled[0].enrollments);
        stepLogs = Number(cancelled[0].step_logs);
      } else {
        const { rows: touched } = await client.query(
          applySqlFor(args.apply), [args.tenantId, args.sequenceId],
        );
        updated = touched.length;
      }
      await client.query('COMMIT');

      if (args.json) {
        console.log(JSON.stringify({
          generatedAt: new Date().toISOString(), target: targetLabel,
          totals: summarizeGroups(groups), groups,
          applied: { mode: args.apply, tenantId: args.tenantId, sequenceId: args.sequenceId, updated, stepLogs },
        }, null, 2));
      } else {
        console.log(`[stranded-fix] ${args.apply}: ${updated} enrollment(s) updated`
          + (args.apply === 'cancel' ? `, ${stepLogs} pending step log(s) cancelled` : '')
          + ` for tenant ${args.tenantId} sequence ${args.sequenceId} (#2816).`);
      }
    } finally {
      client.release();
    }
  } catch (e) {
    console.error(`[stranded-fix] query failed: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  } finally {
    await pool.end().catch(() => undefined);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main();
}
