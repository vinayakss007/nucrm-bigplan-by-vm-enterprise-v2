import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/** #4135 — exports must match the API caps and never build one giant payload. */
describe('audit CSV export limits', () => {
  const tenant = readFileSync('components/tenant/settings/audit-client.tsx', 'utf8');
  const admin = readFileSync('components/superadmin/audit-log-client.tsx', 'utf8');

  it('clamps tenant exports to the documented 100-row cap and shows it', () => {
    expect(tenant).toContain('const EXPORT_LIMIT = 100;');
    expect(tenant).toContain("params.set('limit', String(EXPORT_LIMIT))");
    expect(tenant).not.toContain("params.set('limit', '10000')");
    expect(tenant).toContain('CSV export limited to {EXPORT_LIMIT}');
  });

  it('paginates superadmin exports instead of one 10000-row request', () => {
    expect(admin).toContain('const EXPORT_PAGE = 500;');
    expect(admin).toContain('const EXPORT_MAX = 10_000;');
    expect(admin).toContain('for (let offset = 0; offset < EXPORT_MAX; offset += EXPORT_PAGE)');
    expect(admin).not.toContain("params.set('limit', '10000')");
    expect(admin).toContain('toast(`Exported the first ${EXPORT_MAX} of ${total} entries.`)');
  });
});
