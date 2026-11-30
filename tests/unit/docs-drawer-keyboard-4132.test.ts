import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const src = readFileSync(join(process.cwd(), 'components/tenant/docs-client.tsx'), 'utf8');

describe('docs mobile drawer keyboard behaviour (#4132)', () => {
  it('names the toggle and exposes its expanded state', () => {
    expect(src).toContain("aria-label={sidebarOpen ? 'Close documentation menu' : 'Open documentation menu'}");
    expect(src).toContain('aria-expanded={sidebarOpen}');
    expect(src).toContain('aria-controls="docs-sidebar"');
  });

  it('gives the open drawer dialog semantics', () => {
    expect(src).toContain('id="docs-sidebar"');
    expect(src).toContain("role={isMobileView ? 'dialog' : undefined}");
    expect(src).toContain('aria-modal={isMobileView ? true : undefined}');
  });

  it('closes on Escape, traps Tab and restores focus', () => {
    expect(src).toContain("event.key === 'Escape'");
    expect(src).toContain('setSidebarOpen(false)');
    expect(src).toContain("event.key !== 'Tab'");
    expect(src).toContain('previouslyFocused?.focus()');
  });
});
