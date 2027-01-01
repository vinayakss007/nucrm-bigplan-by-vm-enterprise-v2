import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('Postman SA24', () => {
  it('reports rejection rather than accidental access for a non-super-admin key', () => {
    const source = readFileSync('postman/full-test-suite.sh', 'utf8');
    const lines = source.split('\n').filter((candidate) => candidate.includes('test_result "SA24"'));
    expect(lines.length).toBeGreaterThan(0);

    // SA24 passes only when the key is refused. Since the API-key route scopes,
    // a refusal can arrive as 401 (rejected at auth) or 403 (rejected at the
    // permission check); both mean "no access", so both pass and nothing else does.
    const start = source.indexOf('# Non-super-admin access to super-admin endpoints');
    const block = source.slice(start, source.indexOf('\nfi\n', start) + 4);
    expect(start).toBeGreaterThan(-1);
    expect(block).toContain('[ "$SC" = "401" ] || [ "$SC" = "403" ]');

    for (const line of lines) expect(line).toContain('(non-SA key rejected)');
    // The failure branch expects a refusal code, so any other status is a failed test.
    expect(lines.some((line) => line.includes('"401/403"') && line.includes('(SECURITY: non-SA key rejected)'))).toBe(true);
    expect(source).not.toContain('(SECURITY: non-SA key can access)');
  });
});
