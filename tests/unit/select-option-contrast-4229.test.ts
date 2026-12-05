import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const css = readFileSync(join(process.cwd(), 'app', 'globals.css'), 'utf8');

describe('#4229 native select option contrast', () => {
  it('resets inherited transparent text fill on <option>', () => {
    expect(css).toMatch(/option\s*\{[^}]*-webkit-text-fill-color:\s*currentColor/);
  });

  it('uses popover tokens for option foreground and background', () => {
    expect(css).toMatch(/option\s*\{[^}]*color:\s*hsl\(var\(--popover-foreground\)\)/);
    expect(css).toMatch(/option\s*\{[^}]*background-color:\s*hsl\(var\(--popover\)\)/);
  });
});
