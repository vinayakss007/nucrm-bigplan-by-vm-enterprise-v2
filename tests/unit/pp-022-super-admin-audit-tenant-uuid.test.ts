/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * PP-022 — `super_admin_audit_logs.tenant_id` was `text`, the one tenant-scoped
 * table the standard `tenant_isolation` template could not cover. The schema had
 * declared `uuid` all along; `0094_sa_audit_tenant_id_uuid` (#2058) makes the
 * database agree (valid values kept, blank/garbage → NULL, `tenant_name`
 * preserved) and re-creates the uuid policy with the tenant and super-admin arms.
 *
 * This pins the three pieces that make the register entry stay closed: the schema
 * type, the migration's presence in the journal, and the policy shape. The
 * verifier's two counts agreeing is a live-database check (`db:verify-isolation`),
 * not something a unit test can prove.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const ROOT = join(import.meta.dirname!, '..', '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

describe('PP-022: super_admin_audit_logs.tenant_id is uuid', () => {
  it('the schema declares uuid, never text', () => {
    const src = read('drizzle/schema/super-admin-audit.ts');
    expect(src).toMatch(/\btenantId:\s*uuid\('tenant_id'\)/);
    expect(src).not.toMatch(/\btenantId:\s*text\('tenant_id'\)/);
  });

  it('0094 is in the migration journal', () => {
    const journal = JSON.parse(read('drizzle/migrations/meta/_journal.json'));
    const tags = journal.entries.map((e: { tag: string }) => e.tag);
    expect(tags).toContain('0094_sa_audit_tenant_id_uuid');
  });

  it('0094 converts only uuid-shaped values, NULLs garbage, and restores the standard policy', () => {
    const sql = read('drizzle/migrations/0094_sa_audit_tenant_id_uuid.sql');

    expect(sql).toMatch(/ALTER COLUMN "tenant_id" TYPE uuid USING/);
    expect(sql).toMatch(/\^\[0-9a-fA-F\]\{8\}-/); // keeps uuid-shaped strings
    expect(sql).toMatch(/ELSE NULL/); // blank/garbage never fails the cast

    expect(sql).toMatch(/DROP POLICY IF EXISTS "tenant_isolation" ON "super_admin_audit_logs"/);
    expect(sql).toMatch(/current_setting\('app\.current_tenant', true\)/);
    expect(sql).toMatch(/current_setting\('app\.is_super_admin', true\)/);
    // NULL-tenant rows are platform actions: no "tenant_id IS NULL" admit in the policy
    // (the CASE above legitimately tests IS NULL while converting the column).
    const policy = sql.slice(sql.indexOf('CREATE POLICY "tenant_isolation"'));
    expect(policy).not.toMatch(/"tenant_id"\s+IS NULL/);
  });
});
