/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 *
 * #5476 — links to another workspace's records are refused by the database.
 *
 * Two migrations share the job. #5481's 0169_tenant_scoped_links adds composite
 * (tenant_id, <link>) -> (tenant_id, id) FKs for 11 links on deals, leads,
 * contacts, tasks and activities; 0172_same_tenant_links adds one BEFORE INSERT
 * OR UPDATE trigger per table for every other link to contacts, companies,
 * deals or leads. A table added later with a new link FK would silently be
 * unguarded, so this pins the lists to each other: the FKs declared in
 * drizzle/schema == 0172's trigger pairs + COMPOSITE_FK_LINKS (no overlap),
 * COMPOSITE_FK_LINKS == 0169's composite FKs, and LINK_COLUMNS in the
 * read-only report script == the schema (all 79, since neither migration
 * checks rows written before it). It also pins the function's privilege shape
 * and the 400 mapping that names the column for both error sources.
 * tests/integration/cross-tenant-link-guard-5476.test.ts runs it on Postgres.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { clientErrorFromDbCode, SAME_TENANT_LINK_CONSTRAINT, TENANT_SCOPED_LINK_FKS } from '@/lib/api/db-client-error';
import {
  LINK_COLUMNS,
  formatReport,
  linkReportSql,
  summarizeFindings,
  type LinkFinding,
} from '../../scripts/report-cross-tenant-links';

const ROOT = join(__dirname, '..', '..');
const UP = readFileSync(join(ROOT, 'drizzle/migrations/0172_same_tenant_links.sql'), 'utf8');
const DOWN = readFileSync(join(ROOT, 'drizzle/migrations/0172_same_tenant_links.down.sql'), 'utf8');
const COMPOSITE_UP = readFileSync(join(ROOT, 'drizzle/migrations/0169_tenant_scoped_links.sql'), 'utf8');
const TARGETS = ['contacts', 'companies', 'deals', 'leads'] as const;
/** Link tables without a tenant_id column: nothing to compare against. */
const NO_TENANT_ID = new Set(['contact_tags', 'lead_tags']);
/**
 * Allowlist: links 0172 deliberately leaves to #5481's composite FKs
 * (migration 0169_tenant_scoped_links), so no link is checked twice.
 */
const COMPOSITE_FK_LINKS = [
  'activities.company_id -> companies',
  'activities.contact_id -> contacts',
  'activities.deal_id -> deals',
  'contacts.company_id -> companies',
  'deals.company_id -> companies',
  'deals.contact_id -> contacts',
  'leads.company_id -> companies',
  'leads.contact_id -> contacts',
  'tasks.company_id -> companies',
  'tasks.contact_id -> contacts',
  'tasks.deal_id -> deals',
] as const;

function schemaFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return schemaFiles(p);
    return p.endsWith('.ts') ? [p] : [];
  });
}

/** `table.column -> target` for every uuid column with `.references(() => <target>.id`. */
function schemaLinks(): string[] {
  const out = new Set<string>();
  for (const file of schemaFiles(join(ROOT, 'drizzle/schema'))) {
    const src = readFileSync(file, 'utf8');
    const tables = [...src.matchAll(/pgTable\(\s*'([a-z0-9_]+)'/g)].map((m) => ({ at: m.index ?? 0, name: m[1] }));
    const re = /uuid\('([a-z_]+)'\)[^\n]*?references\(\(\) => (contacts|companies|deals|leads)\.id/g;
    for (const m of src.matchAll(re)) {
      const owner = tables.filter((t) => t.at < (m.index ?? 0)).at(-1);
      expect(owner, `${file}: reference outside a pgTable`).toBeDefined();
      out.add(`${owner!.name}.${m[1]} -> ${m[2]}`);
    }
  }
  return [...out].sort();
}

/** `table.column -> target` from the migration's CREATE TRIGGER statements. */
function migrationLinks(): { links: string[]; tables: Map<string, { ofColumns: string[]; argColumns: string[] }> } {
  const links: string[] = [];
  const tables = new Map<string, { ofColumns: string[]; argColumns: string[] }>();
  const re = /CREATE TRIGGER ([a-z_]+)\nBEFORE INSERT OR UPDATE OF ([a-z_, ]+) ON public\.([a-z_]+)\nFOR EACH ROW EXECUTE FUNCTION public\.enforce_same_tenant_links\(([^)]*)\);/g;
  for (const m of UP.matchAll(re)) {
    const [, trigger, of, table, args] = m;
    expect(trigger).toBe(`${table}_same_tenant_links`);
    const parts = [...args.matchAll(/'([a-z_]+)'/g)].map((a) => a[1]);
    expect(parts.length % 2).toBe(0);
    const argColumns: string[] = [];
    for (let i = 0; i < parts.length; i += 2) {
      links.push(`${table}.${parts[i]} -> ${parts[i + 1]}`);
      argColumns.push(parts[i]);
    }
    tables.set(table, { ofColumns: of.split(',').map((c) => c.trim()), argColumns });
  }
  return { links: links.sort(), tables };
}

/** `table.column -> target` (and constraint name) for each composite FK in #5481's 0169. */
function compositeFkLinks(): { link: string; constraint: string; column: string }[] {
  const re = /ALTER TABLE "([a-z_]+)" ADD CONSTRAINT "([a-z_]+)"\s+FOREIGN KEY \("tenant_id", "([a-z_]+)"\) REFERENCES "public"\."([a-z_]+)"\("tenant_id", "id"\)/g;
  return [...COMPOSITE_UP.matchAll(re)].map(([, table, constraint, column, target]) => ({
    link: `${table}.${column} -> ${target}`, constraint, column,
  }));
}

describe('#5476 0169 composite FKs + 0172 triggers guard every link FK in the schema', () => {
  const allLinks = schemaLinks().filter((l) => !NO_TENANT_ID.has(l.split('.')[0]));
  const expected = allLinks.filter((l) => !(COMPOSITE_FK_LINKS as readonly string[]).includes(l));
  const { links, tables } = migrationLinks();

  it('finds the link FKs the issue is about (sanity floor)', () => {
    expect(allLinks).toContain('deals.contact_id -> contacts');
    expect(allLinks).toContain('tasks.deal_id -> deals');
    expect(allLinks).toContain('contacts.company_id -> companies');
    expect(allLinks.length).toBe(79);
    expect(expected.length).toBe(68);
  });

  it('the allowlist is exactly the composite FKs #5481 added in 0169, all schema links', () => {
    expect(compositeFkLinks().map((f) => f.link).sort()).toEqual([...COMPOSITE_FK_LINKS]);
    for (const l of COMPOSITE_FK_LINKS) expect(allLinks).toContain(l);
  });

  it('has one trigger per remaining linking table, covering exactly the other schema FKs', () => {
    expect(links).toEqual(expected);
    for (const l of COMPOSITE_FK_LINKS) expect(links).not.toContain(l);
    expect(links.length).toBe(68);
    expect(tables.size).toBe(46);
    // deals and contacts have only composite-FK links left: no trigger at all.
    expect(tables.has('deals')).toBe(false);
    expect(tables.has('contacts')).toBe(false);
    expect((UP.match(/^CREATE TRIGGER /gm) ?? []).length).toBe(tables.size);
  });

  it('fires on INSERT and on UPDATE OF tenant_id plus exactly its link columns', () => {
    for (const [table, t] of tables) {
      expect(t.ofColumns, table).toEqual(['tenant_id', ...t.argColumns]);
    }
  });

  it('only targets the four record tables', () => {
    for (const l of links) expect(TARGETS).toContain(l.split(' -> ')[1]);
  });

  it('the report script checks every link, including the composite-FK ones', () => {
    // The trigger skips existing rows, and the 11 composite-FK links are only
    // clean once #5491's 0170 has run, so the report of existing bad data must
    // keep all 79.
    const report = LINK_COLUMNS.map(([t, c, target]) => `${t}.${c} -> ${target}`).sort();
    expect(report).toEqual(allLinks);
  });

  it('the down migration drops every trigger and the function', () => {
    for (const table of tables.keys()) {
      expect(DOWN).toContain(`DROP TRIGGER IF EXISTS ${table}_same_tenant_links ON public.${table};`);
    }
    expect(DOWN).toContain('DROP FUNCTION IF EXISTS public.enforce_same_tenant_links();');
  });
});

describe('#5476 enforce_same_tenant_links() shape', () => {
  const fn = UP.slice(UP.indexOf('CREATE OR REPLACE FUNCTION'), UP.indexOf('$$;') + 3);

  it('runs as definer with a pinned search_path and a function-scoped super-admin marker', () => {
    // FORCE RLS applies to the non-superuser owner in production, so the lookup
    // needs the tenant_isolation super-admin arm; a function-level SET is
    // restored on exit and never leaks into the caller's transaction.
    expect(fn).toMatch(/SECURITY DEFINER\nSET search_path = pg_catalog, public\nSET app\.is_super_admin = 'true'/);
    expect(UP).toContain('REVOKE ALL ON FUNCTION public.enforce_same_tenant_links() FROM PUBLIC;');
  });

  it('uses static lookups only, by primary key, reading tenant_id', () => {
    expect(fn).not.toMatch(/\bEXECUTE\b/);
    for (const t of TARGETS) {
      expect(fn).toContain(`SELECT t.tenant_id INTO owner_tenant FROM public.${t} t WHERE t.id = link::uuid;`);
    }
  });

  it('raises 23503 with the same_tenant_link constraint and the column', () => {
    expect(fn).toContain(`ERRCODE = '23503'`);
    expect(fn).toContain(`CONSTRAINT = '${SAME_TENANT_LINK_CONSTRAINT}'`);
    expect(fn).toContain('COLUMN = col');
    // Same text for "another workspace" and "no such record": no oracle.
    expect((fn.match(/RAISE EXCEPTION '% does not reference a record in this workspace'/g) ?? []).length).toBe(1);
  });

  it('skips NULL links and unchanged links on UPDATE', () => {
    expect(fn).toContain('CONTINUE WHEN link IS NULL;');
    expect(fn).toMatch(/CONTINUE WHEN TG_OP = 'UPDATE' AND NOT tenant_changed\s+AND link IS NOT DISTINCT FROM \(old_row ->> col\);/);
  });
});

describe('#5476 the refusal maps to a 400 naming the link field', () => {
  function linkError(column: unknown, constraint = SAME_TENANT_LINK_CONSTRAINT) {
    const pg = Object.assign(new Error(`${String(column)} does not reference a record in this workspace`), {
      code: '23503', constraint, column, name: 'DatabaseError',
    });
    // drizzle wraps the pg error; the walker must find it on `cause`.
    return Object.assign(new Error('Failed query: insert into "deals" ... params: ...'), { cause: pg });
  }

  it('names the column for the trigger refusal', () => {
    expect(clientErrorFromDbCode(linkError('contact_id'), 'POST')).toEqual({ status: 400, message: 'Invalid reference: contact_id' });
    expect(clientErrorFromDbCode(linkError('deal_id'), 'PATCH')).toEqual({ status: 400, message: 'Invalid reference: deal_id' });
  });

  it('names the column for a refusal by a 0169 composite FK (no COLUMN field)', () => {
    const fks = compositeFkLinks();
    expect(Object.keys(TENANT_SCOPED_LINK_FKS).sort()).toEqual(fks.map((f) => f.constraint).sort());
    for (const f of fks) {
      expect(TENANT_SCOPED_LINK_FKS[f.constraint]).toBe(f.column);
      expect(clientErrorFromDbCode(linkError(undefined, f.constraint), 'POST'))
        .toEqual({ status: 400, message: `Invalid reference: ${f.column}` });
    }
    expect(clientErrorFromDbCode(linkError(undefined, 'toString'), 'POST')).toEqual({ status: 400, message: 'Invalid reference' });
  });

  it('keeps the generic message for plain FK violations and odd column values', () => {
    expect(clientErrorFromDbCode(linkError('contact_id', 'deals_contact_id_contacts_id_fk'), 'POST'))
      .toEqual({ status: 400, message: 'Invalid reference' });
    expect(clientErrorFromDbCode(linkError('Robert"); drop'), 'POST')).toEqual({ status: 400, message: 'Invalid reference' });
    expect(clientErrorFromDbCode(linkError(undefined), 'POST')).toEqual({ status: 400, message: 'Invalid reference' });
  });
});

describe('#5476 report script (read-only)', () => {
  it('builds a SELECT only, and refuses unsafe identifiers', () => {
    const sql = linkReportSql('tasks', 'deal_id', 'deals');
    expect(sql).toMatch(/^\s*SELECT/);
    expect(sql).not.toMatch(/\b(UPDATE|DELETE|INSERT|ALTER|DROP)\b/i);
    expect(sql).toContain('LEFT JOIN public."deals" t ON t.id = r."deal_id"');
    expect(sql).toContain('t.tenant_id IS DISTINCT FROM r.tenant_id');
    expect(() => linkReportSql('tasks; drop', 'deal_id', 'deals')).toThrow(/unsafe identifier/);
  });

  it('separates cross-tenant from dangling links in totals and text', () => {
    const findings: LinkFinding[] = [
      { table: 'tasks', column: 'contact_id', target: 'contacts', rowTenant: 'b', targetTenant: 'a', rows: 2 },
      { table: 'deals', column: 'company_id', target: 'companies', rowTenant: 'b', targetTenant: 'a', rows: 1 },
      { table: 'visitors', column: 'identified_contact_id', target: 'contacts', rowTenant: 'b', targetTenant: null, rows: 1 },
    ];
    expect(summarizeFindings(findings)).toEqual({ crossTenant: 3, dangling: 1, columns: 3 });
    const text = formatReport('db', findings, []);
    expect(text).toContain("tasks.contact_id: 2 row(s) of tenant b -> tenant a's contacts");
    expect(text).toContain('visitors.identified_contact_id: 1 row(s) of tenant b -> no record');
    expect(text).toContain('nothing written');
    expect(formatReport('db', [], [])).toContain('clean');
  });
});
