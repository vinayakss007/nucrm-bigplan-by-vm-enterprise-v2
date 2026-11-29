import { describe, it, expect } from 'vitest';
import { NextRequest } from 'next/server';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { POST } from '@/app/api/tenant/portal/logout/route';
import { PORTAL_SESSION_COOKIE } from '@/lib/portal-session';

const read = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf8');

describe('#4116: portal sign-out expires the server session', () => {
  it('POST clears the httpOnly session cookie with maxAge 0', async () => {
    const res = await POST(new NextRequest('http://localhost/api/tenant/portal/logout', { method: 'POST' }));
    const cookie = res.cookies.get(PORTAL_SESSION_COOKIE);
    expect(res.status).toBe(200);
    expect(cookie).toBeTruthy();
    expect(cookie?.value).toBe('');
    expect(cookie?.maxAge).toBe(0);
    expect(cookie?.httpOnly).toBe(true);
  });

  it('both sign-out controls call the endpoint before clearing local state', () => {
    const header = read('components/portal/portal-header.tsx');
    const account = read('app/portal/(protected)/account/page.tsx');
    for (const src of [header, account]) {
      expect(src).toMatch(/await fetchJsonSafe\('\/api\/tenant\/portal\/logout', \{ method: 'POST' \}\)/);
      expect(src.indexOf('/api/tenant/portal/logout')).toBeLessThan(src.indexOf("localStorage.removeItem('portal_session')"));
    }
  });

  it('the route is reachable without a CRM session and exempt from CSRF', () => {
    const proxy = read('proxy.ts');
    expect(proxy).toMatch(/\/api\/tenant\/portal\/login', '\/api\/tenant\/portal\/logout'/);
    const csrf = read('lib/auth/csrf.ts');
    expect(csrf).toMatch(/path === '\/api\/tenant\/portal\/logout'/);
  });
});
