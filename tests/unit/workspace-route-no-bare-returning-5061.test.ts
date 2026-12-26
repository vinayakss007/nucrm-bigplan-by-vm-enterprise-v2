import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

describe('workspace route returns explicit fields (Part of #5061)', () => {
  const src = readFileSync(join(process.cwd(), 'app/api/tenant/workspace/route.ts'), 'utf8');

  it('does not use bare .returning() that leaks internal tenant columns', () => {
    // Bare returning() returns the full row (including internal columns). Mutations
    // must project an explicit safe shape.
    expect(src).not.toMatch(/\.returning\(\s*\)/);
  });

  it('POST returns a minimal safe shape', () => {
    expect(src).toMatch(/const safe = tenant \?/);
    expect(src).toMatch(/id: tenant\.id/);
  });
});
