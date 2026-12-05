import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/** #4285: a malformed JSON body is a 400, never a paged 500. */
describe('create routes map malformed bodies to 400 (#4285)', () => {
  for (const name of ['leads', 'invoices', 'quotes']) {
    it(`${name} handles InvalidJsonBodyError in its catch`, () => {
      const src = readFileSync(`app/api/tenant/${name}/route.ts`, 'utf-8');
      expect(src).toContain('InvalidJsonBodyError');
      expect(src).toContain("error instanceof InvalidJsonBodyError");
      expect(src).toContain("apiFail('INVALID_JSON_BODY', 'Invalid JSON body'), { status: 400 }");
    });
  }
});
