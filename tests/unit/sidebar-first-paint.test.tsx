/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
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
});
