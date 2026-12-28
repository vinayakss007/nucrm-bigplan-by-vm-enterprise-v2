import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * #5177: fireWebhooks runs on a FRESH pinned connection (withFreshTenantPin). A route handler that
 * awaits it holds its own pinned connection while waiting for a second one; with as many concurrent
 * requests as pool slots, every request holds one and waits for another and the pool starves
 * (500 "timeout exceeded when trying to connect", committed writes reported as failures).
 * Route handlers must dispatch it detached (`void fireWebhooks(...).catch(...)`).
 */
function routeFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...routeFiles(p));
    else if (name === 'route.ts') out.push(p);
  }
  return out;
}

describe('route handlers never await a fresh-pin dispatch (#5177)', () => {
  const files = routeFiles('app/api');

  it('scans the route tree', () => {
    expect(files.length).toBeGreaterThan(100);
  });

  it('no route awaits fireWebhooks()', () => {
    const offenders = files.filter((f) => /\bawait\s+fireWebhooks\s*\(/.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('no route awaits withFreshTenantPin() directly', () => {
    const offenders = files.filter((f) => /\bawait\s+withFreshTenantPin\s*\(/.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });
});
