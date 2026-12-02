import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (...parts: string[]) => readFileSync(join(process.cwd(), ...parts), 'utf8');

describe('#4103: add-relationship hand-rolled modal gets dialog semantics, Escape, focus trap and restore', () => {
  const src = read('app', 'tenant', 'settings', 'hierarchy', 'page.tsx');

  it('exposes dialog semantics with a labelled heading', () => {
    expect(src).toMatch(/role="dialog"/);
    expect(src).toMatch(/aria-modal="true"/);
    expect(src).toMatch(/aria-labelledby=\{titleId\}/);
    expect(src).toMatch(/<h3 id=\{titleId\}/);
  });

  it('wires Escape, focus trap and focus restore from lib/a11y', () => {
    expect(src).toMatch(/useEscapeKey\(close\)/);
    expect(src).toMatch(/useFocusTrap\(dialogRef\)/);
    expect(src).toMatch(/useFocusRestore\(dialogRef\)/);
    expect(src).toMatch(/const close = useCallback\(\(\) => \{ onClose\(\); restoreFocus\(\); \}/);
    expect(src).toMatch(/useEscapeKey, useFocusRestore, useFocusTrap/);
  });

  it('names the close button and routes cancel + close through the same handler', () => {
    expect(src).toMatch(/aria-label="Close add relationship dialog"/);
    expect(src).toMatch(/onClick=\{close\}/);
    expect(src).toMatch(/type="button" onClick=\{close\}/);
  });
});
