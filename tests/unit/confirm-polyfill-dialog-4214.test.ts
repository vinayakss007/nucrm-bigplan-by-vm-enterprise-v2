import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

// #4214 — confirm-polyfill had no dialog semantics/focus trap/return focus.
describe('confirm-polyfill dialog a11y (#4214)', () => {
  const src = read('components/shared/confirm-polyfill.tsx');

  it('renders a named modal dialog', () => {
    expect(src).toContain('role="dialog"');
    expect(src).toContain('aria-modal="true"');
    expect(src).toContain('aria-labelledby={titleId}');
    expect(src).toContain('id={titleId}');
  });

  it('wires Escape, focus trap and focus restore via lib/a11y', () => {
    expect(src).toContain('useEscapeKey(cancel)');
    expect(src).toContain('useFocusTrap(dialogRef)');
    expect(src).toContain('useFocusRestore(dialogRef)');
  });

  it('uses type=button and keeps resolve/cancel semantics', () => {
    expect(src).toContain('type="button"');
    expect(src).toContain('onResolve(false)');
    expect(src).toContain('onResolve(true)');
    expect(src).not.toContain('window.confirm =');
  });
});
