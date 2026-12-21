/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const sw = readFileSync(join(process.cwd(), 'public/sw.js'), 'utf8');

describe('service worker cache policy', () => {
  it('never caches API or RSC responses', () => {
    expect(sw).toContain("url.pathname.startsWith('/api/')");
    expect(sw).toContain("url.searchParams.has('_rsc')");
    expect(sw).toContain('text/x-component');
  });

  it('handles navigations network-first', () => {
    expect(sw).toMatch(/request\.mode === 'navigate'[\s\S]*event\.respondWith\(\s*fetch\(request\)/);
  });

  it('evicts the stale shell by bumping the cache name', () => {
    expect(sw).toContain("const CACHE_NAME = 'nucrm-v2'");
    expect(sw).toContain('caches.delete');
  });
});
