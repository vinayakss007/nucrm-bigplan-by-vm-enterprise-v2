import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// #4249 — probe:rls crashed: `pg_policies` has no `polname` column; that
// belongs to `pg_policy`. `pg_policies` exposes `policyname`.
describe('probe-rls pg_policies column (#4249)', () => {
  const src = readFileSync(join(process.cwd(), 'scripts/probe-rls.mts'), 'utf8');
  it('counts pg_policies.policyname, not polname', () => {
    expect(src).toContain('count(p.policyname)::int as policies');
    expect(src).toContain('left join pg_policies p');
    expect(src).not.toContain('p.polname');
  });
});
