import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

describe('#5244 nginx leaves security headers to the app', () => {
  it('production nginx does not add_header the app-owned security headers', () => {
    const conf = readFileSync('deploy/nginx/nginx-production.conf', 'utf8');
    for (const h of ['X-Frame-Options', 'X-Content-Type-Options', 'X-XSS-Protection', 'Referrer-Policy', 'Strict-Transport-Security', 'Permissions-Policy']) {
      expect(conf).not.toMatch(new RegExp(`add_header\\s+${h}\\b`, 'i'));
    }
  });
});
