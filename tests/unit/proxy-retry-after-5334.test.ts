import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

describe('#5334 the proxy does not stamp Retry-After: 0 on allowed responses', () => {
  it('applyRateLimitHeaders skips Retry-After when the edge result is allowed', () => {
    const src = readFileSync('proxy.ts', 'utf8');
    const fn = src.slice(src.indexOf('function applyRateLimitHeaders'), src.indexOf('// #2219'));
    expect(fn).toContain("k === 'Retry-After' && result.allowed");
  });
});
