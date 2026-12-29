import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * sql`... = ANY(${jsArray})` never works with drizzle: the JS array is expanded into separate parameters
 * (`ANY(($2))` -> "malformed array literal", `ANY(($2,$3))` -> "op ANY/ALL (array) requires array on right side").
 * This silently broke bulk template email, the pre-delete critical-data safety copy and audit archival.
 * Use inArray(col, arr) or ANY(${sql.param(arr)}::uuid[]). Interpolating a COLUMN (`${table.tags}`) is fine.
 */
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return n === 'node_modules' ? [] : files(p);
    return /\.tsx?$/.test(n) && !/\.test\.tsx?$/.test(n) ? [p] : [];
  });
}

describe('no JS array interpolated into ANY()', () => {
  it('app/ and lib/ use inArray() or sql.param(arr)::type[] instead', () => {
    const offenders = [...files('app'), ...files('lib')].flatMap((f) =>
      readFileSync(f, 'utf8').split('\n').map((line, i) => ({ f, i: i + 1, line }))
        .filter(({ line }) => /ANY\(\$\{\s*[A-Za-z_][A-Za-z0-9_]*\s*\}\)/.test(line) && !/^\s*\/\//.test(line))
        .map(({ f, i, line }) => `${f}:${i}: ${line.trim()}`),
    );
    expect(offenders).toEqual([]);
  });
});
