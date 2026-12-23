/**
 * #3773 — the client/server payload-contract ratchet. These tests pin the
 * detector's shape (not the live ledger): a new read that no route declares is
 * a finding, a shrink is progress, and a stale ledger entry fails.
 */
import { describe, it, expect } from 'vitest';
import {
  responseKeys,
  routeForUrl,
  collectQueryVars,
  apiUrls,
  readKeys,
  checkContractShape,
  stripComments,
} from '../../scripts/check-contract-shape.mjs';

const ROUTES = ['app/api/tenant/contacts/route.ts', 'app/api/tenant/tickets/[id]/route.ts'];

describe('contract-shape detection (#3773)', () => {
  it('extracts top-level response keys, ignoring nested shapes', () => {
    const src = `NextResponse.json({ data: rows, total: 1, meta: { nested: 'x' } })`;
    const keys = responseKeys(src);
    expect([...keys].sort()).toEqual(['data', 'meta', 'total']);
  });

  it('counts shorthand properties as declared keys, but not bare values (#4513)', () => {
    const src = `NextResponse.json({ data: backups, backups }); NextResponse.json({ schedules });`;
    const keys = responseKeys(src);
    // `backups` is declared by shorthand AND is the value of data; the value
    // position alone would not count, but the shorthand does. `data` is a key.
    expect([...keys].sort()).toEqual(['backups', 'data', 'schedules']);
    expect(responseKeys('NextResponse.json({ data: someVar })').has('someVar')).toBe(false);
  });

  it('resolves API URLs to route files, including dynamic segments', () => {
    expect(routeForUrl('/api/tenant/contacts?limit=20', ROUTES)).toBe('app/api/tenant/contacts/route.ts');
    expect(routeForUrl('/api/tenant/tickets/tkt-1', ROUTES)).toBe('app/api/tenant/tickets/[id]/route.ts');
    expect(routeForUrl('/api/tenant/unknown', ROUTES)).toBeNull();
  });

  it('prefers an exact route over a dynamic sibling (#4513)', () => {
    const routes = ['app/api/x/[id]/route.ts', 'app/api/x/stats/route.ts'];
    expect(routeForUrl('/api/x/stats', routes)).toBe('app/api/x/stats/route.ts');
    expect(routeForUrl('/api/x/42', routes)).toBe('app/api/x/[id]/route.ts');
  });

  it('finds useApiQuery data variables and the URLs they read', () => {
    const src = `
      const { data: contactsData, error } = useApiQuery<{ data: unknown[] }>(KEY, '/api/tenant/contacts');
      const result = useApiQuery(KEY2, '/api/tenant/tickets');
    `;
    expect([...collectQueryVars(src)].sort()).toEqual(['contactsData', 'result.data']);
    expect([...apiUrls(src)].sort()).toEqual(['/api/tenant/contacts', '/api/tenant/tickets']);
  });

  it('finds the URL behind a nested generic (#4513)', () => {
    const src = `
      const a = useApiQuery<{ localization?: Partial<Loc> }>(
        ['tenant', 'admin', 'localization'],
        '/api/tenant/admin/localization',
      );
    `;
    expect([...apiUrls(src)]).toEqual(['/api/tenant/admin/localization']);
  });

  it('resolves the URL of the canonical client helpers, not only useApiQuery (#4513)', () => {
    const src = `
      const data = await fetchJsonOrThrow<{ invoiceId: string }>(\`/api/tenant/quotes/\${id}/convert-to-invoice\`, { method: 'POST' });
      const rows = await apiFetcher<Row[]>('/api/tenant/contacts');
    `;
    expect([...apiUrls(src)].sort()).toEqual([
      '/api/tenant/contacts',
      '/api/tenant/quotes/${id}/convert-to-invoice',
    ]);
  });

  it('finds the URL when the first arg is an array key containing a comma (#4191)', () => {
    const src = `
      const { data } = useApiQuery<{ is_admin?: boolean }>(['tenant', 'me'], '/api/tenant/me', { retry: false });
      const other = useApiQuery(['a', 'b', 'c'], '/api/tenant/tickets');
    `;
    expect([...apiUrls(src)].sort()).toEqual(['/api/tenant/me', '/api/tenant/tickets']);
  });

  it('does not match a query variable inside another expression (#4513)', () => {
    // `data` is a query var, but `submissionsData?.data?.submissions` is a
    // property access on another value, not a read of that response root.
    expect([...readKeys('submissionsData?.data?.submissions', new Set(['data']))]).toEqual([]);
    expect([...readKeys('data?.submissions', new Set(['data']))]).toEqual(['submissions']);
  });

  it('declares a route key even when a comment quotes a word (#4513)', () => {
    const src = `return NextResponse.json({
      queries: rows,
      // the "Slow Queries" card counts these
      slow: 1,
    });`;
    expect([...responseKeys(src)].sort()).toEqual(['queries', 'slow']);
  });

  it('does not read prose in comments as a property access (#4513)', () => {
    // "form. No field, no submit button" in a comment is a sentence, not form.No
    const src = 'const x = form?.name;\n// form. No field, no submit button\nconst y = 1;';
    const stripped = stripComments(src);
    expect(stripped).not.toContain('form. No');
    expect([...readKeys(stripped, new Set(['form']))]).toEqual(['name']);
  });

  it('does not read a property across a line break (#4513)', () => {
    // `data.` at end of line followed by `const` is two statements, not data.const
    expect([...readKeys('data\n  const tenant = 1;', new Set(['data']))]).toEqual([]);
    expect([...readKeys('data?.contacts', new Set(['data']))]).toEqual(['contacts']);
  });

  it('reads only property accesses on the query result variables', () => {
    expect([...readKeys('contactsData?.contacts; contactsData.total; other.blah', new Set(['contactsData']))])
      .toEqual(['contacts', 'total']);
  });
});

describe('checkContractShape ledger (#3773)', () => {
  const files = ['app/tenant/invoices/page.tsx'];
  const src = 'const { data: contactsData } = useApiQuery(K, "/api/tenant/contacts"); contactsData?.contacts;';
  const readFile = (_path: string) => src;

  it('passes when the finding matches the pinned ledger', () => {
    expect(checkContractShape(files, readFile, { 'app/tenant/invoices/page.tsx': ['contacts'] }, ROUTES)).toEqual([]);
  });

  it('fails on a new finding not in the ledger', () => {
    const problems = checkContractShape(files, readFile, {}, ROUTES);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/reads contacts with no matching response key/);
  });

  it('fails on a changed finding — the surface may only shrink', () => {
    const problems = checkContractShape(files, readFile, { 'app/tenant/invoices/page.tsx': ['oldKey'] }, ROUTES);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/contract reads changed/);
  });

  it('fails on a stale entry after a mismatch is fixed', () => {
    const emptySrc = 'const { data: contactsData } = useApiQuery(K, "/api/tenant/contacts"); contactsData?.data;';
    const problems = checkContractShape(files, () => emptySrc, { 'app/tenant/invoices/page.tsx': ['contacts'] }, ROUTES);
    expect(problems[0]).toMatch(/no longer has contract findings/);
  });
});
