import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/** #4209: the current breadcrumb entry must not be a link to '#'. */
describe('breadcrumb current page (#4209)', () => {
  it('marks the legal page breadcrumb as current instead of linking to #', () => {
    const legal = readFileSync('components/marketing/legal-shell.tsx', 'utf-8');
    expect(legal).not.toMatch(/href:\s*['"]#['"]/);
    expect(legal).toContain('current: true');
  });

  it('renders the current entry as text with aria-current="page"', () => {
    const ui = readFileSync('components/marketing/ui.tsx', 'utf-8');
    const start = ui.indexOf('breadcrumb.map(');
    const end = ui.indexOf('</nav>', start);
    const block = ui.slice(start, end);
    expect(block).toContain('aria-current="page"');
    expect(block).toContain('b.href && !b.current');
  });
});
