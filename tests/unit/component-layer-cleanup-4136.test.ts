import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import packageJson from '../../package.json';

/** #4136: one DataTable, a complete barrel, no inert Storybook setup. */
describe('component layer cleanup (#4136)', () => {
  it('has a single DataTable implementation', () => {
    expect(existsSync('components/ui/data-table.tsx')).toBe(true);
    expect(existsSync('components/ui/data-table-optimized.tsx')).toBe(false);
  });

  it('exports every shared component from the barrel', () => {
    const barrel = readFileSync('components/ui/index.ts', 'utf-8');
    for (const name of [
      'DataTable', 'Table', 'confirmThen', 'ErrorBoundary', 'BottomSheet',
      'InlineEdit', 'Swipeable', 'BulkActionBar', 'OptimizedImage', 'SkipLink',
    ]) {
      expect(barrel, `${name} missing from the barrel`).toContain(name);
    }
  });

  it('has no non-runnable Storybook scripts or config', () => {
    expect(packageJson.scripts).not.toHaveProperty('storybook');
    expect(packageJson.scripts).not.toHaveProperty('build-storybook');
    expect(existsSync('.storybook')).toBe(false);
    expect(existsSync('components/ui/button.stories.tsx')).toBe(false);
  });
});
