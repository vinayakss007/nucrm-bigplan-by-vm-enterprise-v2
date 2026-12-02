import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

// #4206 — logout confirmation said "Delete" + destructive. Logging out is not
// deleting; use a non-destructive 'Log out' action, type=button, busy state.
describe('logout confirmation (#4206)', () => {
  const page = read('app/auth/no-workspace/page.tsx');
  const dialog = read('components/ui/confirm-dialog.tsx');

  it('uses non-destructive Log out, not confirmThen default Delete', () => {
    expect(page).toContain('confirmLabel="Log out"');
    expect(page).toContain('variant="default"');
    expect(page).toContain('<ConfirmDialog');
    expect(page).not.toContain('confirmThen');
    expect(page).not.toContain('confirmLabel="Delete"');
  });

  it('uses type=button on trigger and confirm/cancel; has a busy state', () => {
    expect(page).toContain('<button type="button" onClick={logout}');
    expect(dialog).toContain('type="button" variant="outline"');
    expect(dialog).toContain('disabled={loading}');
    expect(dialog).toContain("loading ? 'Processing...'");
  });
});
