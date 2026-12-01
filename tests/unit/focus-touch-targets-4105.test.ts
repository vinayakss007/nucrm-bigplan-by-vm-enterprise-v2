import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

describe('focus visibility and touch targets (#4105)', () => {
  it('keeps keyboard focus rings on form controls', () => {
    const css = read('app/globals.css');
    expect(css).toContain(':focus-visible { outline: 2px solid');
    expect(css).toContain('input:focus:not(:focus-visible)');
    expect(css).not.toContain('input:focus, textarea:focus, select:focus { outline: none; }');
  });

  it('raises compact controls to 44px touch targets', () => {
    expect(read('components/ui/bulk-action-bar.tsx')).toContain('min-h-[44px]');
    const table = read('components/ui/data-table.tsx');
    expect(table).toContain('h-11 w-11 p-0');
    expect(table).not.toContain('h-8 w-8 p-0');
    expect(read('components/ui/data-table-sortable-header.tsx')).toContain('min-h-[44px] min-w-[44px]');
    expect(read('components/ui/language-switcher.tsx')).toContain('min-h-[44px] min-w-[44px]');
  });

  it('keeps aria-sort on the sortable header while it is rendered in a columnheader cell', () => {
    const src = read('components/ui/data-table-sortable-header.tsx');
    expect(src).toContain('aria-sort={');
  });
});
