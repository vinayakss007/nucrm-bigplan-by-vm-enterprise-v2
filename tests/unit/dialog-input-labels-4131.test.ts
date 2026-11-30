import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/** #4131 — typed-confirmation and prompt inputs need accessible names. */
describe('dialog input labelling', () => {
  it('gives the typed-confirmation input a label and description', () => {
    const source = readFileSync('components/ui/confirm-dialog.tsx', 'utf8');
    expect(source).toContain('const inputId = useId()');
    expect(source).toContain('htmlFor={inputId}');
    expect(source).toContain('aria-describedby={descId}');
  });

  it('names the prompt input from the dialog title', () => {
    const source = readFileSync('components/ui/prompt-dialog.tsx', 'utf8');
    expect(source).toMatch(/<input[\s\S]*?id=\{inputId\}[\s\S]*?aria-label=\{title\}/);
  });

  it('labels the bulk-delete confirmation input', () => {
    const source = readFileSync('components/ui/delete-confirm.tsx', 'utf8');
    expect(source).toContain('htmlFor={inputId}');
    expect(source).toContain('aria-describedby={descId}');
  });
});
