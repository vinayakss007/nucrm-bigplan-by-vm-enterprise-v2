/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 *
 * #2816 — the write half exists so the owner call is executable, not so it
 * is made by a script. These tests pin the pure parts of the gate: an apply
 * needs an explicit tenant + sequence scope, --yes, and the
 * NUCRM_ALLOW_STRANDED_FIX=1 opt-in; each refusal fires before any database
 * work; and every write statement re-checks the stranded predicate in-site,
 * so a row settled between report and apply is untouched. The delay join
 * mirrors lib/cron/sequence-steps.ts `firstStepDueAt` (active step at the
 * row's current_step, delay 0 when none) and cancel mirrors
 * `cancelOpenEnrollments` (status/completed_at + pending logs).
 */
import { describe, expect, it } from 'vitest';
import {
  BACKFILL_DELAY_SQL,
  BACKFILL_NOW_SQL,
  CANCEL_SQL,
  STRANDED_FIX_OPT_IN_ENV,
  applySqlFor,
  gateApply,
  parseFixArgs,
  type FixArgs,
} from '../../scripts/fix-stranded-enrollments';

const TENANT = '11111111-1111-4111-8111-111111111111';
const SEQUENCE = '22222222-2222-4222-8222-222222222222';

const base = (over: Partial<FixArgs> = {}): FixArgs => ({
  json: false, help: false, dryRun: false, apply: 'cancel',
  tenantId: TENANT, sequenceId: SEQUENCE, yes: true, ...over,
});

describe('#2816 stranded-enrollment fix gate', () => {
  it('defaults to report-only: no --apply, nothing scoped, nothing confirmed', () => {
    expect(parseFixArgs([])).toEqual({
      json: false, help: false, dryRun: false, apply: null,
      tenantId: null, sequenceId: null, yes: false,
    });
    expect(gateApply(parseFixArgs([]), undefined)).toBeNull();
  });

  it('parses an apply with its scope and confirmation spellings', () => {
    const parsed = parseFixArgs([
      '--apply', 'backfill-delay', '--tenant', TENANT, '--sequence', SEQUENCE, '-y', '--json',
    ]);
    expect(parsed).toMatchObject({
      apply: 'backfill-delay', tenantId: TENANT, sequenceId: SEQUENCE, yes: true, json: true,
    });
    expect(parseFixArgs(['--confirm']).yes).toBe(true);
  });

  it('rejects unknown flags, bogus modes, non-uuid scopes and missing values', () => {
    expect(() => parseFixArgs(['--force'])).toThrow('unknown argument: --force');
    expect(() => parseFixArgs(['--apply', 'resume-all'])).toThrow(/--apply must be one of/);
    expect(() => parseFixArgs(['--tenant', 'tenant-a'])).toThrow(/must be a uuid/);
    expect(() => parseFixArgs(['--apply'])).toThrow('--apply needs a value');
    expect(() => parseFixArgs(['--tenant', '--yes'])).toThrow('--tenant needs a value');
  });

  it('an apply with every precondition present passes the gate', () => {
    expect(STRANDED_FIX_OPT_IN_ENV).toBe('NUCRM_ALLOW_STRANDED_FIX');
    expect(gateApply(base(), '1')).toBeNull();
  });

  it('a fleet-wide apply is refused even with --yes and the env opt-in', () => {
    expect(gateApply(base({ tenantId: null }), '1')).toMatch(/fleet-wide/);
    expect(gateApply(base({ sequenceId: null }), '1')).toMatch(/fleet-wide/);
    expect(gateApply(base({ tenantId: null, sequenceId: null }), '1')).toMatch(/--tenant <uuid> and --sequence <uuid>/);
  });

  it('scope alone is not consent: --yes and the env opt-in are each required', () => {
    expect(gateApply(base({ yes: false }), '1')).toMatch(/--yes/);
    expect(gateApply(base(), undefined)).toMatch(/NUCRM_ALLOW_STRANDED_FIX=1 is not set/);
    expect(gateApply(base(), '0')).toMatch(/NUCRM_ALLOW_STRANDED_FIX=1 is not set/);
    expect(gateApply(base(), 'yes')).toMatch(/NUCRM_ALLOW_STRANDED_FIX=1 is not set/);
  });

  it('dry-run never writes, so it needs no consent — but still reports the scope', () => {
    expect(gateApply(base({ dryRun: true, yes: false }), undefined)).toBeNull();
  });
});

describe('#2816 stranded-enrollment fix statements', () => {
  const WRITES = [BACKFILL_NOW_SQL, BACKFILL_DELAY_SQL, CANCEL_SQL];

  it('every write is scoped to one tenant + one sequence and re-checks the stranded shape', () => {
    for (const sql of WRITES) {
      expect(sql).toContain('e.tenant_id = $1::uuid');
      expect(sql).toContain('e.sequence_id = $2::uuid');
      expect(sql).toContain("e.status = 'active'");
      expect(sql).toContain('e.next_step_at IS NULL');
      expect(sql).toContain('e.deleted_at IS NULL');
      expect(sql).toMatch(/\bUPDATE sequence_enrollments\b/);
    }
  });

  it('backfill-now resumes on the next tick and stamps updated_at', () => {
    expect(BACKFILL_NOW_SQL).toContain('next_step_at = NOW()');
    expect(BACKFILL_NOW_SQL).toContain('"updated_at" = NOW()');
    expect(BACKFILL_NOW_SQL).not.toContain('make_interval');
  });

  it('backfill-delay honours the wait of the step the row is on, 0 when none runs', () => {
    expect(BACKFILL_DELAY_SQL).toContain('make_interval(days => d.dd, hours => d.dh, mins => d.dm)');
    expect(BACKFILL_DELAY_SQL).toContain('LEFT JOIN sequence_steps s');
    expect(BACKFILL_DELAY_SQL).toContain('s.step_number = e.current_step');
    expect(BACKFILL_DELAY_SQL).toContain('s.is_active = true');
    expect(BACKFILL_DELAY_SQL).toContain('s.deleted_at IS NULL');
    expect(BACKFILL_DELAY_SQL).toContain('COALESCE(s.delay_days, 0)');
    expect(BACKFILL_DELAY_SQL).toContain('COALESCE(s.delay_hours, 0)');
    expect(BACKFILL_DELAY_SQL).toContain('COALESCE(s.delay_minutes, 0)');
  });

  it('cancel mirrors cancelOpenEnrollments: terminal enrollment, pending logs cancelled', () => {
    expect(CANCEL_SQL).toContain("status = 'cancelled'");
    expect(CANCEL_SQL).toContain('completed_at = NOW()');
    expect(CANCEL_SQL).toMatch(/\bUPDATE sequence_step_logs\b/);
    expect(CANCEL_SQL).toContain("l.status = 'pending'");
    expect(CANCEL_SQL).toContain('l.enrollment_id = t.id');
  });

  it('no statement can widen its own scope: no DELETE, no unscoped UPDATE', () => {
    for (const sql of WRITES) {
      expect(sql).not.toMatch(/\bDELETE\b/);
      expect(sql).not.toMatch(/\bDROP\b|\bTRUNCATE\b/);
    }
    expect(applySqlFor('backfill-now')).toBe(BACKFILL_NOW_SQL);
    expect(applySqlFor('backfill-delay')).toBe(BACKFILL_DELAY_SQL);
    expect(applySqlFor('cancel')).toBe(CANCEL_SQL);
  });
});
