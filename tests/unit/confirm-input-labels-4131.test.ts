import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

describe('typed confirmation inputs have accessible names (#4131)', () => {
  it('associates the label and input in ConfirmWithInput', () => {
    const src = read('components/ui/confirm-dialog.tsx');
    expect(src).toContain('const inputId = useId()');
    expect(src).toContain('htmlFor={inputId}');
    expect(src).toContain('id={inputId}');
    expect(src).toContain('aria-describedby={hintId}');
  });

  it('gives the prompt dialog input an accessible name', () => {
    const src = read('components/ui/prompt-dialog.tsx');
    expect(src).toContain("aria-label={title || placeholder || 'Value'}");
    expect(src).toContain('aria-describedby={message ? messageId : undefined}');
  });

  it('associates the bulk-delete label with its input', () => {
    const src = read('components/ui/delete-confirm.tsx');
    expect(src).toContain('const inputId = useId()');
    expect(src).toContain('htmlFor={inputId}');
    expect(src).toContain('id={inputId}');
  });
});
