/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { readFileSync } from 'node:fs';
import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import TenantSidebar from '@/components/tenant/layout/sidebar';

vi.mock('next/navigation', () => ({ usePathname: () => '/tenant/dashboard' }));
vi.mock('@/lib/i18n/provider', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/lib/modules/client-gate', () => ({ useModules: () => ({ hasModule: () => false }) }));
vi.mock('@/lib/fetch-json', () => ({ fetchJsonSafe: vi.fn(), fetchJsonOrThrow: vi.fn() }));
vi.mock('@/lib/client-logger', () => ({ clientLogError: vi.fn() }));

describe('TenantSidebar first paint', () => {
  it('renders default-open navigation without waiting for preferences effects', () => {
    const html = renderToString(
      <TenantSidebar
        tenant={{ name: 'Acme' }}
        profile={{ full_name: 'Ada', email: 'ada@example.com' }}
        roleSlug="admin"
        permissions={{ all: true }}
        isAdmin
        isSuperAdmin={false}
      />
    );

    expect(html).toContain('href="/tenant/contacts"');
    expect(html).toContain('href="/tenant/dashboard"');
    expect(html).toContain('navigation.contacts');
  });

  it('hydrates pinned/sections from local storage before the preferences fetch', () => {
    const src = readFileSync('components/tenant/layout/sidebar.tsx', 'utf8');
    const localFirst = src.indexOf('const p = localStorage.getItem(PIN_KEY);');
    const fetchAt = src.indexOf("fetchJsonSafe<{");
    expect(localFirst).toBeGreaterThan(-1);
    expect(fetchAt).toBeGreaterThan(-1);
    // Local cache must be applied before awaiting the network, otherwise
    // pinned shortcuts and saved sections pop in after the round-trip.
    expect(localFirst).toBeLessThan(fetchAt);
  });
});
