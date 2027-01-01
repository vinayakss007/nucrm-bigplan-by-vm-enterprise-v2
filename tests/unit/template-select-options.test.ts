/**
 * 2026-12-31 multi-user sim: every builtin template select field (12, across 10
 * templates) was seeded with no options, so the dropdowns were empty.
 */
import { describe, it, expect } from 'vitest';
import { INDUSTRY_TEMPLATES } from '@/lib/modules/industry-templates';
import { templateFieldOptions } from '@/lib/templates/select-options';

const selects = Object.entries(INDUSTRY_TEMPLATES).flatMap(([slug, t]) =>
  (t.custom_fields ?? []).filter((f) => f.type === 'select' || f.type === 'multiselect').map((f) => ({ slug, ...f })));

describe('template select fields have options', () => {
  it('covers the builtin templates', () => {
    expect(selects.length).toBeGreaterThanOrEqual(12);
  });

  it.each(selects.map((f) => [`${f.slug} ${f.entity}.${f.key}`, f] as const))('%s gets at least three options', (_n, f) => {
    const opts = templateFieldOptions(f);
    expect(opts?.length ?? 0).toBeGreaterThanOrEqual(3);
    expect(new Set(opts).size).toBe(opts!.length);
  });

  it("keeps a blueprint's own options and leaves non-select fields alone", () => {
    expect(templateFieldOptions({ entity: 'deal', key: 'property_type', type: 'select', options: ['Villa'] })).toEqual(['Villa']);
    expect(templateFieldOptions({ entity: 'deal', key: 'listing_url', type: 'text' })).toBeUndefined();
    expect(templateFieldOptions({ entity: 'deal', key: 'unknown', type: 'select' })).toBeUndefined();
  });
});
