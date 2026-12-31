import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

describe('#5361 record detail pages 404 on a non-UUID id', () => {
  it.each(['leads', 'contacts', 'deals', 'companies', 'projects', 'tasks'])('%s/[id] guards the id before querying', (dir) => {
    const src = readFileSync(`app/tenant/${dir}/[id]/page.tsx`, 'utf8');
    expect(src).toContain("import { isUuid } from '@/lib/id';");
    const params = src.search(/const \{ id(?:: \w+)? \} = await params;/);
    const guard = src.search(/if \(!isUuid\(\w+\)\) notFound\(\);/);
    expect(params).toBeGreaterThan(-1);
    expect(guard).toBeGreaterThan(params);
    // the guard must come before the first database read
    expect(src.slice(params, guard)).not.toMatch(/\bdb\.|\.select\(|\.from\(/);
  });
});
