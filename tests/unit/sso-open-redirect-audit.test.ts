/**
 * finder2 #6: SSO post-login open redirect via tab/newline.
 *
 * `sanitizeRedirectTo('/\t/evil.com')` used to pass (starts with one `/`, no
 * backslash), and the callback's `new URL(dest, request.url)` strips the tab,
 * giving `https://evil.com/`. Both sanitizeRedirectTo and any other
 * user-supplied redirect go through lib/security/safe-relative-path.ts.
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

vi.mock('next/headers', () => ({ cookies: vi.fn() }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn() }));

import { safeRelativePath } from '@/lib/security/safe-relative-path';
import { sanitizeRedirectTo } from '@/lib/auth/sso/state';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const APP = 'https://crm.example.com';

const HOSTILE = [
  '/\t/evil.com',
  '/\n/evil.com',
  '/\r/evil.com',
  '/%09/evil.com',
  '/%0a/evil.com',
  '/%0D/evil.com',
  '/%2509/evil.com', // double-encoded tab
  '/%2f%2fevil.com',
  '/%2F/evil.com',
  '/%5cevil.com',
  '/%5C%5Cevil.com',
  '//evil.com',
  '//evil.com/path?token=stolen',
  '/\\evil.com',
  '\\evil.com',
  '/path\\evil.com',
  'https://evil.com',
  'http:evil.com',
  'javascript:alert(1)',
  'data:text/html,<script>',
  'evil.com',
  '/%E0%A4%A', // malformed escape
  '/\u0000/evil.com',
  '/\u007F/evil.com',
];

describe('safeRelativePath', () => {
  it.each(HOSTILE)('refuses %j', (raw) => {
    expect(safeRelativePath(raw, '/fallback', APP)).toBe('/fallback');
  });

  it('never resolves an accepted value to another origin', () => {
    for (const raw of HOSTILE) {
      const out = safeRelativePath(raw, '/fallback', APP);
      expect(new URL(out, APP).origin).toBe(APP);
    }
  });

  it('accepts same-origin paths with query and hash', () => {
    expect(safeRelativePath('/tenant', '/x', APP)).toBe('/tenant');
    expect(safeRelativePath('/tenant/deals?x=1', '/x', APP)).toBe('/tenant/deals?x=1');
    expect(safeRelativePath('/tenant/contacts?tab=a#notes', '/x', APP)).toBe('/tenant/contacts?tab=a#notes');
    expect(safeRelativePath('/tenant/contacts?q=john%20doe', '/x', APP)).toBe('/tenant/contacts?q=john%20doe');
    expect(safeRelativePath('/', '/x', APP)).toBe('/');
  });

  it('returns the normalised path, not the raw string', () => {
    expect(safeRelativePath('/tenant/../tenant/deals', '/x', APP)).toBe('/tenant/deals');
  });

  it('falls back for non-strings, empty and oversized values', () => {
    expect(safeRelativePath(undefined, '/x')).toBe('/x');
    expect(safeRelativePath(null, '/x')).toBe('/x');
    expect(safeRelativePath(42, '/x')).toBe('/x');
    expect(safeRelativePath('', '/x')).toBe('/x');
    expect(safeRelativePath('/' + 'a'.repeat(5000), '/x')).toBe('/x');
  });
});

describe('sanitizeRedirectTo uses the shared check (finder2 #6)', () => {
  it('refuses the tab/newline payloads from the report', () => {
    expect(sanitizeRedirectTo('/\t/evil.com')).toBe('/tenant');
    expect(sanitizeRedirectTo('/\n/evil.com')).toBe('/tenant');
    expect(sanitizeRedirectTo('/%09/evil.com')).toBe('/tenant');
    expect(sanitizeRedirectTo(decodeURIComponent('/%09/evil.com'))).toBe('/tenant');
    expect(sanitizeRedirectTo('//evil.com', '/dashboard')).toBe('/dashboard');
  });

  it('keeps valid paths', () => {
    expect(sanitizeRedirectTo('/tenant/deals?x=1')).toBe('/tenant/deals?x=1');
  });

  it('delegates to safeRelativePath', () => {
    const src = readFileSync(join(REPO, 'lib', 'auth', 'sso', 'state.ts'), 'utf8');
    expect(src).toContain("from '@/lib/security/safe-relative-path'");
    expect(src).toContain('return safeRelativePath(raw, fallback)');
  });

  it('the SSO start and callback routes both sanitise the redirect', () => {
    const start = readFileSync(join(REPO, 'app', 'api', 'auth', 'sso', 'start', 'route.ts'), 'utf8');
    const cb = readFileSync(join(REPO, 'app', 'api', 'auth', 'sso', 'callback', 'route.ts'), 'utf8');
    expect(start).toContain("sanitizeRedirectTo(url.searchParams.get('redirect')");
    expect(cb).toContain('sanitizeRedirectTo(stateCookie.redirectTo');
  });
});
