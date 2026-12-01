import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (...parts: string[]) => readFileSync(join(process.cwd(), ...parts), 'utf8');

describe('#4103: hand-rolled modal gets dialog semantics, Escape, focus trap and restore', () => {
  const src = read('app', 'tenant', 'settings', 'roles', 'page.tsx');

  it('exposes dialog semantics with a labelled heading', () => {
    expect(src).toMatch(/role="dialog"/);
    expect(src).toMatch(/aria-modal="true"/);
    expect(src).toMatch(/aria-labelledby=\{titleId\}/);
    expect(src).toMatch(/<h2 id=\{titleId\}/);
  });

  it('wires Escape, focus trap and focus restore from lib/a11y', () => {
    expect(src).toMatch(/useEscapeKey\(close\)/);
    expect(src).toMatch(/useFocusTrap\(dialogRef\)/);
    expect(src).toMatch(/useFocusRestore\(dialogRef\)/);
    expect(src).toMatch(/const close = useCallback\(\(\) => \{ onClose\(\); restoreFocus\(\); \}/);
    expect(src).toMatch(/useFocusTrap, useFocusRestore, useEscapeKey/);
  });

  it('names the close button', () => {
    expect(src).toMatch(/aria-label="Close role editor"/);
  });
});
