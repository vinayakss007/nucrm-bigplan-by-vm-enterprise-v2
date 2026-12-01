import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const FILES = [
  'components/tenant/leads-client.tsx',
  'components/tenant/project-related-panel.tsx',
  'app/tenant/ai/lead-warming/page.tsx',
];

/** #4113 — no destructive icon button may DELETE without confirmation. */
describe('destructive action confirmations', () => {
  for (const file of FILES) {
    it(`${file} routes its delete through confirmThen`, () => {
      const source = readFileSync(file, 'utf8');
      expect(source).toContain("from '@/components/ui/confirm-dialog'");
      expect(source).toContain('confirmThen(');
    });
  }
});
