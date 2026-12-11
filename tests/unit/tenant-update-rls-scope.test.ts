/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const MIGRATION = readFileSync(
  new URL('../../drizzle/migrations/0152_tenant_update_scope.sql', import.meta.url),
  'utf8',
);
const DOWN = readFileSync(
  new URL('../../drizzle/migrations/0152_tenant_update_scope.down.sql', import.meta.url),
  'utf8',
);

describe('0152 tenant update scope', () => {
  it('checks both old and new workspace ids against the active tenant', () => {
    expect(MIGRATION).toContain('BEFORE UPDATE ON tenants');
    expect(MIGRATION).toContain('OLD.id::text IS DISTINCT FROM active_tenant');
    expect(MIGRATION).toContain('NEW.id::text IS DISTINCT FROM active_tenant');
    expect(MIGRATION).toContain("lower(NULLIF(current_setting('app.current_tenant', true), ''))");
    // A never-set GUC reads NULL, not '' — the no-actor gate must cover both
    // spellings, or bare (non-app-pool) connections raise on every UPDATE.
    expect(MIGRATION).toContain("NULLIF(current_setting('app.current_user', true), '') IS NULL");
    expect(MIGRATION).toContain("ERRCODE = '42501'");
  });

  it('preserves existing RLS and the superadmin escape', () => {
    expect(MIGRATION).toContain("current_setting('app.is_super_admin', true)");
    expect(MIGRATION).toContain("NULLIF(current_setting('app.is_super_admin', true), '')::boolean");
    expect(MIGRATION).not.toContain('DROP POLICY');
    expect(MIGRATION).not.toContain('CREATE POLICY');
    expect(MIGRATION).toContain('IF super_admin THEN');
  });

  it('has a rollback removing only the added trigger and function', () => {
    expect(DOWN).toContain('DROP TRIGGER IF EXISTS tenants_update_scope ON tenants');
    expect(DOWN).toContain('DROP FUNCTION IF EXISTS enforce_tenant_update_scope()');
    expect(DOWN).not.toContain('CREATE POLICY');
    expect(DOWN).not.toContain('DROP POLICY');
  });
});
