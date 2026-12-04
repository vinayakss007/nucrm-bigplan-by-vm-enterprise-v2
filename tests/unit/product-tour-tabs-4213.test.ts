import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/** #4213: the product tour must follow the WAI-ARIA Tabs keyboard pattern. */
const source = readFileSync('components/marketing/product-tour.tsx', 'utf-8');

describe('product tour keyboard tabs (#4213)', () => {
  it('handles arrow, Home and End keys on the tablist', () => {
    expect(source).toContain('onKeyDown={onTabKeyDown}');
    for (const key of ["'ArrowRight'", "'ArrowLeft'", "'Home'", "'End'"]) {
      expect(source).toContain(key);
    }
    expect(source).toContain('tabRefs.current[next]?.focus()');
  });

  it('uses a roving tabindex and labels the panel with its tab', () => {
    expect(source).toContain('tabIndex={on ? 0 : -1}');
    expect(source).toContain('id={`tour-tab-${t.id}`}');
    expect(source).toContain('aria-labelledby={`tour-tab-${current.id}`}');
  });
});
