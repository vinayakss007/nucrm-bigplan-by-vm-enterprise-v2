// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #5364 — intermittent React #418 (hydration mismatch) on /tenant/settings/*.
 *
 * The settings shell (nav, mobile picker) decides which links to show from
 * SettingsIdentityProvider, which reads the shared ['tenant','me'] query. The
 * server always renders it with an empty cache, so as a non-admin. In the
 * browser the same QueryClient is shared by the whole tenant app; when /me has
 * already landed in it by the time this subtree hydrates (streamed segments
 * hydrate after the shell has started its fetches), the first client render
 * is an admin's nav, not the server's HTML. That is #418, and it only happens
 * when the fetch wins the race, which is why it was intermittent.
 *
 * Reproduced deterministically here: server-render with an empty cache,
 * hydrate with /me already cached.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderToString } from 'react-dom/server';
import { hydrateRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

vi.mock('react-hot-toast', () => ({ default: { error: vi.fn(), success: vi.fn() } }));
vi.mock('next/navigation', () => ({
  usePathname: () => '/tenant/settings/team',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

import SettingsNav from '@/components/tenant/settings/settings-nav';
import SettingsMobilePicker from '@/components/tenant/settings/settings-mobile-picker';
import { SettingsIdentityProvider, useSettingsIdentity } from '@/components/tenant/settings/settings-identity';
import IndustryTemplatesPage from '@/app/tenant/settings/industry-templates/page';
import TaxPage from '@/app/tenant/settings/tax/page';
import ApiKeysPage from '@/app/tenant/settings/api-keys/page';
import CompliancePage from '@/app/tenant/settings/compliance/page';
import BackupPage from '@/app/tenant/settings/backup/page';
import EmailSettingsPage from '@/app/tenant/settings/email/page';
import { createRoot } from 'react-dom/client';

const ADMIN_ME = { is_admin: true, is_super_admin: false, permissions: { all: true } };

function Probe() {
  const { isAdmin, ready } = useSettingsIdentity();
  return <span data-testid="probe">{ready ? (isAdmin ? 'admin' : 'member') : 'pending'}</span>;
}

const tree = (client: QueryClient, ui: ReactNode) => (
  <QueryClientProvider client={client}>
    <SettingsIdentityProvider>{ui}</SettingsIdentityProvider>
  </QueryClientProvider>
);

let root: Root | null = null;
let container: HTMLElement;

beforeEach(() => {
  // A /me refetch must not resolve mid-test; the cached value is the case under test.
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => undefined)));
  container = document.createElement('div');
  document.body.appendChild(container);
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  container.remove();
  vi.unstubAllGlobals();
});

/** Server-render with an empty cache, then hydrate with /me already cached. */
async function hydrateWithCachedMe(ui: ReactNode) {
  container.innerHTML = renderToString(tree(new QueryClient(), ui));
  const browser = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  browser.setQueryData(['tenant', 'me'], ADMIN_ME);
  const errors: unknown[] = [];
  await act(async () => {
    root = hydrateRoot(container, tree(browser, ui), { onRecoverableError: (e) => errors.push(e) });
  });
  return errors;
}

describe('#5364 the settings shell hydrates without a mismatch', () => {
  it('the side nav does not mismatch when /me is already cached', async () => {
    expect(await hydrateWithCachedMe(<SettingsNav />)).toEqual([]);
  });

  it('the mobile picker does not mismatch when /me is already cached', async () => {
    expect(await hydrateWithCachedMe(<SettingsMobilePicker />)).toEqual([]);
  });

  it('the industry templates page (named in the issue) does not mismatch either', async () => {
    expect(await hydrateWithCachedMe(<IndustryTemplatesPage />)).toEqual([]);
  });

  // The same race on pages that read ['tenant','me'] themselves (35 under
  // app/tenant/settings): the server renders their "Loading…" guard, the
  // browser with a cached /me rendered the page. Fixed once, in useApiQuery.
  it.each([
    ['tax', TaxPage],
    ['api-keys', ApiKeysPage],
    ['compliance', CompliancePage],
    ['backup', BackupPage],
    ['email', EmailSettingsPage],
  ])('the %s page, which reads /me itself, does not mismatch', async (_name, Page) => {
    expect(await hydrateWithCachedMe(<Page />)).toEqual([]);
  });

  it('a client-side mount after hydration uses the cache at once (no "Loading…" flash)', async () => {
    // Navigating within the app mounts a fresh subtree with no hydration; it
    // must render from the cached /me on its first render, not wait a frame.
    const browser = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
    browser.setQueryData(['tenant', 'me'], ADMIN_ME);
    const seen: string[] = [];
    function Recorder() {
      const { isAdmin, ready } = useSettingsIdentity();
      seen.push(ready ? (isAdmin ? 'admin' : 'member') : 'pending');
      return null;
    }
    await act(async () => {
      root = createRoot(container);
      root.render(tree(browser, <Recorder />));
    });
    expect(seen[0]).toBe('admin');
  });

  it('the identity still reaches the admin once hydrated', async () => {
    const errors = await hydrateWithCachedMe(<Probe />);
    expect(errors).toEqual([]);
    expect(container.querySelector('[data-testid="probe"]')?.textContent).toBe('admin');
  });
});
