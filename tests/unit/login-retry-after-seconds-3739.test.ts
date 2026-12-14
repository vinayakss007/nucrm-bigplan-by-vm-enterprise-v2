/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #3739 — the login 429 body's retry_after is a duration in SECONDS, like the
 * Retry-After header and every other limiter in the repo. It used to be minutes.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const src = readFileSync(join(process.cwd(), 'lib/auth/api-handlers.ts'), 'utf8');

describe('#3739 login retry_after unit', () => {
  it('both brute-force 429 bodies compute retry_after in seconds', () => {
    expect(src.match(/retry_after: Math\.ceil\([\s\S]*?\/ 1000\),/g)).toHaveLength(2);
    expect(src).not.toMatch(/retry_after:[\s\S]{0,200}\/ 1000 \/ 60/);
  });

  it('matches the sibling shared-limiter seconds convention', () => {
    // #4506: rate-limit-simple now delegates to lib/rate-limit.ts, whose
    // getRateLimitHeaders computes Retry-After in seconds the same way.
    const sibling = readFileSync(join(process.cwd(), 'lib/rate-limit.ts'), 'utf8');
    expect(sibling).toContain('Math.ceil((result.reset - Date.now()) / 1000)');
  });
});
