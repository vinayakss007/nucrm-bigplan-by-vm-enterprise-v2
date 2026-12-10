/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 *
 * #2816 — the stranded-enrollment report is read-only by construction.
 *
 * The rows it counts (active, next_step_at NULL) are invisible to the due
 * sweep, so the count grouped by tenant/sequence is the evidence the owner
 * needs before choosing backfill vs cancel. These tests pin the pure parts:
 * the SQL selects exactly the stranded shape and writes nothing, the totals
 * roll up per tenant/sequence, and the text report names the owner decision.
 */
import { describe, expect, it } from 'vitest';
import {
  STRANDED_SQL,
  formatReport,
  parseReportArgs,
  summarizeGroups,
  type StrandedGroup,
} from '../../scripts/report-stranded-enrollments';

const GROUPS: StrandedGroup[] = [
  {
    tenantId: 'tenant-a',
    sequenceId: 'seq-1',
    sequenceName: 'Spring nurture',
    sequenceStatus: 'active',
    stranded: 12,
    oldestEnrolledAt: '2026-09-01T00:00:00.000Z',
    newestEnrolledAt: '2026-10-03T00:00:00.000Z',
  },
  {
    tenantId: 'tenant-a',
    sequenceId: 'seq-2',
    sequenceName: 'Reactivation',
    sequenceStatus: 'paused',
    stranded: 3,
    oldestEnrolledAt: '2026-08-15T00:00:00.000Z',
    newestEnrolledAt: '2026-08-15T00:00:00.000Z',
  },
  {
    tenantId: 'tenant-b',
    sequenceId: 'seq-1',
    sequenceName: 'Spring nurture',
    sequenceStatus: 'active',
    stranded: 5,
    oldestEnrolledAt: null,
    newestEnrolledAt: null,
  },
];

describe('#2816 stranded-enrollment report', () => {
  it('selects exactly the invisible shape: active, next_step_at NULL, not tombstoned', () => {
    expect(STRANDED_SQL).toContain("e.status = 'active'");
    expect(STRANDED_SQL).toContain('e.next_step_at IS NULL');
    expect(STRANDED_SQL).toContain('e.deleted_at IS NULL');
    expect(STRANDED_SQL).toContain('GROUP BY e.tenant_id, e.sequence_id');
  });

  it('writes nothing: no INSERT/UPDATE/DELETE in the statement it runs', () => {
    expect(STRANDED_SQL).not.toMatch(/\b(insert|update|delete)\b/i);
  });

  it('rolls groups up into fleet totals by tenant and by sequence', () => {
    expect(summarizeGroups(GROUPS)).toEqual({ stranded: 20, tenants: 2, sequences: 2 });
    expect(summarizeGroups([])).toEqual({ stranded: 0, tenants: 0, sequences: 0 });
  });

  it('the text report shows each workspace its count and defers to the owner call', () => {
    const report = formatReport('127.0.0.1:5432/nucrm', GROUPS);
    expect(report).toContain('20 active enrollment(s) with next_step_at NULL across 2 tenant(s) / 2 sequence(s)');
    expect(report).toContain('tenant tenant-a');
    expect(report).toContain('"Spring nurture" (active): 12 stranded');
    expect(report).toContain('enrolled 2026-09-01T00:00:00.000Z .. 2026-10-03T00:00:00.000Z');
    expect(report).toContain('owner call');
    expect(report).toContain('#2816');
  });

  it('an empty fleet says so plainly instead of printing a bare zero', () => {
    const report = formatReport('127.0.0.1:5432/nucrm', []);
    expect(report).toContain('none stranded');
  });

  it('parses --json/--help and rejects unknown flags with a usage error', () => {
    expect(parseReportArgs([])).toEqual({ json: false, help: false });
    expect(parseReportArgs(['--json'])).toEqual({ json: true, help: false });
    expect(parseReportArgs(['-h']).help).toBe(true);
    expect(() => parseReportArgs(['--apply'])).toThrow('unknown argument: --apply');
  });
});
