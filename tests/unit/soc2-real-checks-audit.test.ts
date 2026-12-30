/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Marketing-claims audit: lib/compliance/soc2.ts used to hard-code `pass`
 * with canned evidence ("PostgreSQL with encrypted storage", "All queries
 * filtered by tenant_id"). Every status must now come from a real check, and
 * a control nobody checked is `not_evaluated`, never `pass`.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';

const execute = vi.fn();
vi.mock('@/drizzle/db', () => ({ db: { execute: (q: SQL) => execute(q) } }));
vi.mock('@/lib/db/request-connection', () => ({
  runParallelReads: (tasks: Array<() => Promise<unknown>>) => Promise.all(tasks.map((t) => t())),
}));

const dialect = new PgDialect();
type Rows = Record<string, unknown>;

/** Answer each query by a fragment of its SQL text. */
function answer(byFragment: Array<[RegExp, Rows]>) {
  execute.mockImplementation(async (q: SQL) => {
    const text = dialect.sqlToQuery(q).sql;
    const hit = byFragment.find(([re]) => re.test(text));
    if (!hit) throw new Error(`unexpected query: ${text}`);
    return { rows: [hit[1]] };
  });
}

const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();

function healthy(overrides: Partial<Record<string, Rows>> = {}): Array<[RegExp, Rows]> {
  const base: Record<string, [RegExp, Rows]> = {
    roles: [/FROM roles/, { count: 4 }],
    sso: [/FROM sso_providers/, { count: 1 }],
    mfa: [/totp_enabled/, { total: 3, enrolled: 3 }],
    policy: [/login_policy/, { enforcement: 'required' }],
    triggers: [/pg_trigger/, { blocks_update: 1, blocks_delete: 1 }],
    changes: [/action IN/, { count: 12 }],
    logs: [/FROM audit_logs/, { count: 40 }],
    backup: [/tenant_backup_records/, { last_completed: daysAgo(3), recent_failures: 0 }],
    rls: [/relrowsecurity/, { total: 120, disabled: 0, not_forced: 0 }],
    retention: [/data_retention_policies/, { count: 2 }],
    dsr: [/compliance_requests/, { overdue: 0, failed: 0, completed: 1 }],
  };
  return Object.entries(base).map(([k, [re, row]]) => [re, overrides[k] ?? row]);
}

async function report() {
  const { generateSOC2Report } = await import('@/lib/compliance/soc2');
  const r = await generateSOC2Report('tenant-1', 90);
  const byId = Object.fromEntries(r.sections.flatMap((s) => s.controls).map((c) => [c.id, c]));
  return { r, byId };
}

beforeEach(() => {
  execute.mockReset();
  vi.stubEnv('ENCRYPTION_KEY', 'a'.repeat(64));
  vi.stubEnv('BACKUP_ENCRYPTION_KEY', 'b'.repeat(64));
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://crm.example.com');
});
afterEach(() => vi.unstubAllEnvs());

describe('SOC 2 self-assessment uses real checks', () => {
  it('passes automated controls on healthy data but never calls the report compliant', async () => {
    answer(healthy());
    const { r, byId } = await report();
    for (const id of ['CC6.1', 'CC6.2', 'CC6.3', 'CC7.1', 'CC7.2', 'A1.2', 'PI1.2', 'C1.2', 'C1.3', 'C1.4', 'C1.5', 'P1.2']) {
      expect(byId[id]?.status, id).toBe('pass');
      expect(byId[id]?.method, id).toBe('automated');
    }
    // Retention policies are stored but nothing applies them yet.
    expect(byId['P1.1']?.status).toBe('warning');
    expect(byId['P1.1']?.evidence).toMatch(/not yet applied/);
    for (const id of ['A1.1', 'PI1.1', 'C1.1', 'P1.3']) {
      expect(byId[id]?.status, id).toBe('not_evaluated');
      expect(byId[id]?.method, id).toBe('manual');
    }
    expect(r.overallStatus).toBe('partial');
    expect(r.assessmentType).toBe('self_assessment');
    expect(r.disclaimer).toMatch(/not a SOC 2 attestation/);
    expect(JSON.stringify(r)).not.toMatch(/PostgreSQL with encrypted storage|All queries filtered by tenant_id/);
  });

  it('fails isolation, audit integrity, key and DSR controls when the data says so', async () => {
    vi.stubEnv('ENCRYPTION_KEY', '');
    answer(healthy({
      rls: { total: 120, disabled: 2, not_forced: 0 },
      triggers: { blocks_update: 0, blocks_delete: 0 },
      mfa: { total: 4, enrolled: 1 },
      backup: { last_completed: null, recent_failures: 1 },
      dsr: { overdue: 1, failed: 0, completed: 0 },
    }));
    const { r, byId } = await report();
    expect(byId['C1.3']?.status).toBe('fail');
    expect(byId['C1.3']?.evidence).toMatch(/118 of 120/);
    expect(byId['CC7.2']?.status).toBe('fail');
    expect(byId['C1.4']?.status).toBe('fail');
    expect(byId['P1.2']?.status).toBe('fail');
    expect(byId['CC6.3']?.status).toBe('warning');
    expect(byId['CC6.3']?.evidence).toMatch(/1 of 4/);
    expect(byId['A1.2']?.status).toBe('warning');
    expect(r.overallStatus).toBe('non_compliant');
  });

  it('flags a stale backup and RLS that is not forced', async () => {
    answer(healthy({
      backup: { last_completed: daysAgo(60), recent_failures: 0 },
      rls: { total: 10, disabled: 0, not_forced: 3 },
    }));
    const { byId } = await report();
    expect(byId['A1.2']?.status).toBe('warning');
    expect(byId['A1.2']?.evidence).toMatch(/60 days ago/);
    expect(byId['C1.3']?.status).toBe('warning');
  });

  it('turns a failed read into not_evaluated, never pass', async () => {
    execute.mockRejectedValue(new Error('permission denied'));
    const { byId } = await report();
    for (const id of ['CC6.1', 'CC6.2', 'CC6.3', 'CC7.1', 'CC7.2', 'A1.2', 'PI1.2', 'C1.3', 'P1.1', 'P1.2']) {
      expect(byId[id]?.status, id).toBe('not_evaluated');
    }
  });

  it('never copies key material into the report', async () => {
    vi.stubEnv('ENCRYPTION_KEY', 'super-secret-key-material-0123456789abcdef');
    answer(healthy());
    const { r } = await report();
    expect(JSON.stringify(r)).not.toContain('super-secret-key-material');
  });

  it('has no hard-coded pass left in the source, and the UI labels the report', () => {
    const src = readFileSync(join(process.cwd(), 'lib/compliance/soc2.ts'), 'utf8');
    expect(src).not.toMatch(/status:\s*'pass'/);
    const page = readFileSync(join(process.cwd(), 'app/tenant/settings/compliance/page.tsx'), 'utf8');
    expect(page).toContain('SOC2_DISCLAIMER');
    expect(page).toContain('not an attestation');
  });
});
