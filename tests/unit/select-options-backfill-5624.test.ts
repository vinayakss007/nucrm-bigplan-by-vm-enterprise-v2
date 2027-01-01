/**
 * #5624 (follow-up to #5622): migration 0173 backfills the builtin template
 * select options that workspaces provisioned before #5622 never received.
 *
 * The options live in two places that must not drift:
 *   - the runtime source of truth: templateFieldOptions() / DEFAULT_SELECT_OPTIONS
 *     in lib/templates/select-options.ts, used by applyTemplate for NEW fields;
 *   - the SQL copy embedded in 0173, which repairs EXISTING rows.
 *
 * This test parses the JSON map out of the migration and compares it to what the
 * templates resolve today, and pins the safety properties of the backfill
 * (per-tenant RLS context, only-empty-is-filled, a down file and a journal entry).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { INDUSTRY_TEMPLATES } from '@/lib/modules/industry-templates';
import { templateFieldOptions } from '@/lib/templates/select-options';

const ROOT = join(import.meta.dirname!, '../..');
const MIGRATIONS_DIR = join(ROOT, 'drizzle/migrations');
const TAG = '0173_backfill_select_field_options';
const UP_PATH = join(MIGRATIONS_DIR, `${TAG}.sql`);
const DOWN_PATH = join(MIGRATIONS_DIR, `${TAG}.down.sql`);
const JOURNAL_PATH = join(MIGRATIONS_DIR, 'meta/_journal.json');

const sql = readFileSync(UP_PATH, 'utf8');

/** Pull the single jsonb object literal assigned to `option_map`. */
function parseEmbeddedMap(): Record<string, string[]> {
  const m = sql.match(/option_map\s+jsonb\s*:=\s*'([\s\S]*?)'::jsonb/);
  if (!m) throw new Error('0173 must declare option_map as a jsonb literal');
  return JSON.parse(m[1]!) as Record<string, string[]>;
}

/** Every select/multiselect field the builtin templates declare, keyed entity.key. */
function expectedMap(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const t of Object.values(INDUSTRY_TEMPLATES)) {
    for (const f of t.custom_fields ?? []) {
      if (f.type !== 'select' && f.type !== 'multiselect') continue;
      const opts = templateFieldOptions(f);
      if (!opts) continue;
      const key = `${f.entity}.${f.key}`;
      // No two templates may define the same entity.key with different options.
      if (out[key] && JSON.stringify(out[key]) !== JSON.stringify(opts)) {
        throw new Error(`conflicting options for ${key}`);
      }
      out[key] = opts;
    }
  }
  return out;
}

describe('0173 select-field options backfill (#5624)', () => {
  it('embeds exactly the options the templates resolve at runtime', () => {
    const embedded = parseEmbeddedMap();
    const expected = expectedMap();

    expect(Object.keys(expected).length).toBeGreaterThanOrEqual(12);
    expect(Object.keys(embedded).sort()).toEqual(Object.keys(expected).sort());

    for (const [key, opts] of Object.entries(expected)) {
      expect(embedded[key], key).toEqual(opts);
    }
  });

  it('gives every embedded option set at least three unique options', () => {
    for (const [key, opts] of Object.entries(parseEmbeddedMap())) {
      expect(opts.length, key).toBeGreaterThanOrEqual(3);
      expect(new Set(opts).size, key).toBe(opts.length);
    }
  });

  it('fills only empty option sets and never overwrites an existing array', () => {
    // The empty-array branch is explicit so a non-empty admin/blueprint array is
    // left untouched.
    expect(sql).toContain('jsonb_array_length(c.field_options) = 0');
    expect(sql).toMatch(/c\.field_options IS NULL/);
    expect(sql).toMatch(/jsonb_typeof\(c\.field_options\)\s*<>\s*'array'/);
    // The UPDATE must be constrained to the mapped template keys.
    expect(sql).toContain('jsonb_exists(option_map');
    expect(sql).toMatch(/field_type IN \('select',\s*'multiselect'\)/);
  });

  it('runs inside the per-tenant RLS context (the 0125/0171 pattern)', () => {
    expect(sql).toContain('FOR t IN SELECT id FROM public.tenants');
    expect(sql).toContain("set_config('app.current_tenant', t.id::text, true)");
    expect(sql).toContain("set_config('app.is_super_admin', 'true', true)");
    expect(sql).toMatch(/UPDATE\s+custom_field_defs\b/);
    // Explicit tenant + live-row predicates as well as the GUC.
    expect(sql).toContain('c.tenant_id = t.id');
    expect(sql).toContain('c.deleted_at IS NULL');
  });

  it('is idempotent: the empty-only predicate means a replay changes nothing', () => {
    // After the first run every targeted row has a non-empty array, so the CASE
    // returns false. Pin that the statement is a single UPDATE (no INSERT/DELETE).
    expect(sql).not.toMatch(/\bINSERT\s+INTO\b/);
    expect(sql).not.toMatch(/\bDELETE\s+FROM\b/);
    expect((sql.match(/\bUPDATE\s+custom_field_defs\b/g) ?? []).length).toBe(1);
  });

  it('ships a down migration and a matching journal entry', () => {
    expect(existsSync(DOWN_PATH)).toBe(true);
    const journal = JSON.parse(readFileSync(JOURNAL_PATH, 'utf8')) as {
      entries: Array<{ idx: number; tag: string; when: number }>;
    };
    const last = journal.entries.at(-1)!;
    expect(last.tag).toBe(TAG);
    expect(last.idx).toBe(journal.entries.length - 1);
    expect(journal.entries.filter((e) => e.tag === TAG)).toHaveLength(1);
  });
});
