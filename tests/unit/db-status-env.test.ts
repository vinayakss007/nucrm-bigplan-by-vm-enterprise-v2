/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {
  scripts: Record<string, string>;
};
const status = readFileSync(new URL('../../scripts/migration-status.ts', import.meta.url), 'utf8');

describe('db:status local configuration and permission failures', () => {
  it('loads canonical .env.local without replacing explicit PROBE_DATABASE_URL', () => {
    expect(pkg.scripts['db:status']).toContain('npx tsx --import ./scripts/load-env.mjs scripts/migration-status.ts');
    expect(status).toContain('const raw = process.env.PROBE_DATABASE_URL ?? process.env.DATABASE_URL;');
  });

  it('prints a targeted migration-admin hint on PostgreSQL 42501', () => {
    expect(status).toContain("(error as { code?: unknown }).code === '42501'");
    expect(status).toContain('PROBE_DATABASE_URL or DATABASE_URL with migration-admin credentials');
    expect(status).toContain('nucrm_app');
    expect(status).toContain('DATABASE_SSL');
  });
});
