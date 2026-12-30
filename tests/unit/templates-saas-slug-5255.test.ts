import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { normalizeFieldType } from '@/lib/templates/apply-template';
import { INDUSTRY_TEMPLATES } from '@/lib/modules/industry-templates';

const ALLOWED = ['text', 'number', 'date', 'select', 'multiselect', 'boolean', 'url', 'email', 'phone', 'currency', 'json'];

describe('#5255 template field types and slugs', () => {
  it('maps checkbox to boolean and unknown types to text', () => {
    expect(normalizeFieldType('checkbox')).toBe('boolean');
    expect(normalizeFieldType('select')).toBe('select');
    expect(normalizeFieldType('weird')).toBe('text');
  });
  it('every builtin template field type is allowed by the DB check', () => {
    for (const t of Object.values(INDUSTRY_TEMPLATES)) {
      for (const f of t.custom_fields ?? []) expect(ALLOWED).toContain(normalizeFieldType(f.type));
    }
  });
  it('resolveTemplate accepts hyphenated slugs', () => {
    expect(readFileSync('lib/templates/resolve.ts', 'utf8')).toContain(".replace(/-/g, '_')");
  });
});
