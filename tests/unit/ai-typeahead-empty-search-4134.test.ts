import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const PAGES = [
  'app/tenant/ai/summarize/page.tsx',
  'app/tenant/ai/draft/page.tsx',
  'app/tenant/ai/email-drafts/page.tsx',
  'app/tenant/ai/insights/page.tsx',
];

/** #4134 — a typeahead must not send a search request before the user types. */
describe('AI typeahead disabled until search text exists', () => {
  for (const page of PAGES) {
    it(`${page} guards its search query with enabled`, () => {
      const source = readFileSync(page, 'utf8');
      expect(source).toMatch(/useApiQuery<SearchResp>\(/);
      expect(source).toMatch(/enabled: Boolean\(debounced(?:Search)?\.trim\(\)\)/);
    });
  }
});
