import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('Postman test labels', () => {
  const source = readFileSync('postman/full-test-suite.sh', 'utf8');

  it('names F02 as protected /api/forms rather than public /forms', () => {
    expect(source).toContain('test_result "F02" "GET /api/forms (auth required)"');
    expect(source).not.toContain('test_result "F02" "GET /forms (public)"');
  });

  it('names PUB03 as auth rejection rather than public access', () => {
    expect(source).toContain('test_result "PUB03" "GET /api/forms (auth required)"');
    expect(source).not.toContain('test_result "PUB03" "GET /api/forms (public)"');
  });

  it('names TX02 as invalid UUID rejection rather than missing taxRateIds', () => {
    expect(source).toContain('test_result "TX02" "POST /tenant/tax/calculate (rejects invalid UUIDs)"');
    expect(source).not.toContain('test_result "TX02" "POST /tenant/tax/calculate (needs taxRateIds)"');
  });
});
