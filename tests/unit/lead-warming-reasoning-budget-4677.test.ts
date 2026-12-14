/**
 * #4677 — the warming message generation must not spend its whole budget on
 * reasoning. Measured against the live API with the exact warming prompt:
 * max_tokens 256 → content null, finish_reason 'length', 256 reasoning tokens;
 * max_tokens 1024 → valid JSON (856 reasoning + the answer). The engine then
 * silently substituted the template, so the fallback was invisible.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname!, '../..');
const engine = readFileSync(join(ROOT, 'lib/lead-warming/engine.ts'), 'utf8');

describe('lead-warming AI generation budget (#4677)', () => {
  it('leaves room for the answer after reasoning', () => {
    const call = engine.slice(engine.indexOf('async function generateAIMessage'));
    const budget = /max_tokens:\s*(\d+)/.exec(call);
    expect(budget, 'generateAIMessage must set max_tokens').not.toBeNull();
    expect(Number(budget![1])).toBeGreaterThanOrEqual(1024);
  });
});
