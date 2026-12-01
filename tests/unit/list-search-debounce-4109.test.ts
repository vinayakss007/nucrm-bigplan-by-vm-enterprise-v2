import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

const SEARCH_SURFACES = [
  'app/superadmin/users/page.tsx',
  'app/superadmin/tenants/page.tsx',
  'app/tenant/tickets/page.tsx',
  'components/tenant/settings/audit-client.tsx',
  'components/superadmin/audit-log-client.tsx',
];

describe('list search debouncing (#4109)', () => {
  it.each(SEARCH_SURFACES)('%s debounces the search before issuing a read', (file) => {
    const src = read(file);
    expect(src, file).toContain("useDebounce(search, 250)");
    expect(src, file).not.toMatch(/params\.set\('(q|search)', search\)/);
  });

  it('debounces projects search and guards stale responses', () => {
    const src = read('components/tenant/projects-data-table.tsx');
    expect(src).toContain('useDebounce(globalFilter, 250)');
    expect(src).toContain('requestId !== requestIdRef.current');
  });
});
