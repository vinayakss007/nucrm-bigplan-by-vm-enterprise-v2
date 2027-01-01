import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * #5476: link columns (contact_id, company_id, deal_id) only had bare-id FKs, so a
 * workspace could link its rows to another workspace's contact/company/deal ids.
 * Migration 0169 adds a composite (tenant_id, <link>) FK per link. Behaviour was
 * verified against a copy of production data (cross-tenant insert/update -> 23503,
 * same-tenant links unchanged, hard delete nulls only the link column); this test
 * pins the shape so the rule can't be dropped or weakened silently.
 */

const ROOT = join(import.meta.dirname!, '..', '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const UP = 'drizzle/migrations/0169_tenant_scoped_links.sql';
const DOWN = 'drizzle/migrations/0169_tenant_scoped_links.down.sql';
const code = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--.*$/gm, '');

const LINKS: Array<[table: string, col: string, target: string, onDelete: 'SET NULL' | 'CASCADE']> = [
  ['deals', 'contact_id', 'contacts', 'SET NULL'],
  ['deals', 'company_id', 'companies', 'SET NULL'],
  ['leads', 'contact_id', 'contacts', 'SET NULL'],
  ['leads', 'company_id', 'companies', 'SET NULL'],
  ['contacts', 'company_id', 'companies', 'SET NULL'],
  ['tasks', 'contact_id', 'contacts', 'SET NULL'],
  ['tasks', 'deal_id', 'deals', 'SET NULL'],
  ['tasks', 'company_id', 'companies', 'SET NULL'],
  ['activities', 'contact_id', 'contacts', 'CASCADE'],
  ['activities', 'deal_id', 'deals', 'CASCADE'],
  ['activities', 'company_id', 'companies', 'CASCADE'],
];

describe('migration 0169 tenant-scoped links (#5476)', () => {
  const up = code(read(UP));
  const down = code(read(DOWN));

  it('is the next journal entry', () => {
    const journal = JSON.parse(read('drizzle/migrations/meta/_journal.json')) as { entries: { idx: number; tag: string }[] };
    const at = journal.entries.findIndex((e) => e.tag === '0169_tenant_scoped_links');
    expect(at).toBeGreaterThan(0);
    expect(journal.entries[at]!.idx).toBe(journal.entries[at - 1]!.idx + 1);
  });

  it('gives every target a (tenant_id, id) unique key, built concurrently and covering tombstones', () => {
    for (const t of ['contacts', 'companies', 'deals']) {
      const re = new RegExp(`CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "${t}_tenant_id_id_key" ON "${t}" \\("tenant_id", "id"\\);`);
      expect(up).toMatch(re);
    }
    // a WHERE clause would make the key unusable as an FK referent
    expect(up).not.toMatch(/_tenant_id_id_key"[^;]*WHERE/);
  });

  it.each(LINKS)('%s.%s must reference %s in the same tenant', (table, col, target, onDelete) => {
    const name = `${table}_tenant_${col}_fk`;
    const action = onDelete === 'SET NULL' ? `ON DELETE SET NULL \\("${col}"\\)` : 'ON DELETE CASCADE';
    const re = new RegExp(
      `ALTER TABLE "${table}" ADD CONSTRAINT "${name}"\\s+FOREIGN KEY \\("tenant_id", "${col}"\\) REFERENCES "public"\\."${target}"\\("tenant_id", "id"\\) ${action} NOT VALID;`,
    );
    expect(up).toMatch(re);
    expect(up).toContain(`ALTER TABLE "${table}" DROP CONSTRAINT IF EXISTS "${name}";`);
    expect(down).toContain(`"${name}"`);
  });

  it('never lets SET NULL clear tenant_id', () => {
    expect(up).not.toMatch(/ON DELETE SET NULL(?!\s*\(")/);
  });

  it('declares the referent keys in the schema so drizzle-kit keeps them', () => {
    const crm = read('drizzle/schema/crm.ts');
    for (const t of ['contacts', 'companies', 'deals']) {
      expect(crm).toContain(`uniqueIndex('${t}_tenant_id_id_key').on(table.tenantId, table.id)`);
    }
    const absolute = JSON.parse(read('scripts/partial-unique-absolute.json')) as Record<string, string>;
    for (const t of ['contacts', 'companies', 'deals']) expect(absolute[`${t}_tenant_id_id_key`]).toMatch(/#5476/);
  });
});

describe('migration 0170 validates the 0169 link FKs (#5476)', () => {
  const up = code(read('drizzle/migrations/0170_validate_tenant_scoped_links.sql'));

  it('follows 0169 in the journal', () => {
    const journal = JSON.parse(read('drizzle/migrations/meta/_journal.json')) as { entries: { idx: number; tag: string }[] };
    const at = journal.entries.findIndex((e) => e.tag === '0170_validate_tenant_scoped_links');
    expect(journal.entries[at - 1]?.tag).toBe('0169_tenant_scoped_links');
    expect(journal.entries[at]!.idx).toBe(journal.entries[at - 1]!.idx + 1);
  });

  it.each(LINKS)('clears then validates %s.%s -> %s', (table, col, target) => {
    const sweep = up.indexOf(`UPDATE "${table}" x SET "${col}" = NULL`);
    const validate = up.indexOf(`ALTER TABLE "${table}" VALIDATE CONSTRAINT "${table}_tenant_${col}_fk";`);
    expect(sweep).toBeGreaterThan(-1);
    expect(validate).toBeGreaterThan(sweep);
    // the sweep clears only links whose target is not in the row's own tenant
    expect(up).toMatch(new RegExp(
      `UPDATE "${table}" x SET "${col}" = NULL\\s+WHERE x\\."${col}" IS NOT NULL\\s+AND NOT EXISTS \\(SELECT 1 FROM "${target}" g WHERE g\\."id" = x\\."${col}" AND g\\."tenant_id" = x\\."tenant_id"\\);`,
    ));
  });

  it('keeps rows: it never deletes, and sees every tenant via the super-admin policy arm', () => {
    expect(up).not.toMatch(/\bDELETE\b/i);
    expect(up).toContain("set_config('app.is_super_admin', 'true', true)");
  });
});
