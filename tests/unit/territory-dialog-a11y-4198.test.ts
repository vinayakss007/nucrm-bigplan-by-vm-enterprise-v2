import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

// #4198 — the territory Create/Edit modal had no dialog semantics, Escape,
// focus trap or restore, an unnamed close button, and cancel/close were not
// routed through one handler. Mirrors the #4103 dialog-a11y pattern using the
// existing lib/a11y hooks.
describe('territory create/edit modal a11y (#4198)', () => {
  const src = read('app/tenant/settings/territories/page.tsx');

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
    // close (X) + Cancel + Escape all call the single `close`; no raw
    // setShowModal(false) close paths inside the modal anymore.
    const closeCalls = src.split('onClick={close}').length - 1;
    expect(closeCalls).toBeGreaterThanOrEqual(2);
    expect(src).toContain('restoreFocus();');
  });
});
