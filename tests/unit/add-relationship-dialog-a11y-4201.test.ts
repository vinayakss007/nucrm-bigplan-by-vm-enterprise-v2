import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

// #4201 — the Add Relationship modal had no dialog semantics, Escape, focus
// trap or restore, an unnamed close button, and cancel/close were not routed
// through one handler. Mirrors the #4103 dialog-a11y pattern via lib/a11y.
describe('add-relationship modal a11y (#4201)', () => {
  const src = read('app/tenant/settings/hierarchy/page.tsx');

  it('renders a named modal dialog', () => {
    expect(src).toContain('role="dialog"');
    expect(src).toContain('aria-modal="true"');
    expect(src).toContain('aria-labelledby={titleId}');
    expect(src).toContain('id={titleId}');
  });

  it('wires Escape, focus trap and focus restore via lib/a11y', () => {
    expect(src).toContain('useEscapeKey(close)');
    expect(src).toContain('useFocusTrap(dialogRef)');
    expect(src).toContain('useFocusRestore(dialogRef)');
  });

  it('names the close button and routes cancel/close through one handler', () => {
    expect(src).toContain('aria-label="Close dialog"');
    expect(src.split('onClick={close}').length - 1).toBeGreaterThanOrEqual(2);
    expect(src).toContain('restoreFocus();');
  });
});
