import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('Postman SA24', () => {
  it('reports rejection rather than accidental access for a non-super-admin key', () => {
    const source = readFileSync('postman/full-test-suite.sh', 'utf8');
    const line = source.split('\n').find((candidate) => candidate.includes('test_result "SA24"'));

    expect(line).toBeDefined();
    expect(line).toContain('"403"');
    expect(line).toContain('(non-SA key rejected)');
    expect(line).toContain('(SECURITY: non-SA key rejected)');
    expect(line).not.toContain('(SECURITY: non-SA key can access)');
  });
});
