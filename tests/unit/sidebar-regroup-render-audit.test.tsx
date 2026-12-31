/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/** Sidebar regroup: what the rendered sidebar shows (rows, door links, fallbacks). */
import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import TenantSidebar from '@/components/tenant/layout/sidebar';

const nav = vi.hoisted(() => ({ path: '/tenant/dashboard' }));
vi.mock('next/navigation', () => ({ usePathname: () => nav.path }));
vi.mock('@/lib/i18n/provider', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/lib/modules/client-gate', () => ({ useModules: () => ({ hasModule: () => false }) }));
vi.mock('@/lib/fetch-json', () => ({ fetchJsonSafe: vi.fn(), fetchJsonOrThrow: vi.fn() }));
vi.mock('@/lib/client-logger', () => ({ clientLogError: vi.fn() }));

const render = (path: string, hidden: string[] = []) => {
  nav.path = path;
  return renderToString(
    <TenantSidebar tenant={{ name: 'Acme' }}
      profile={{ full_name: 'Ada', email: 'ada@example.com', metadata: { prefs: { hidden_nav_items: hidden } } }}
      roleSlug="admin" permissions={{ all: true }} isAdmin isSuperAdmin={false} />,
  );
};

describe('sidebar regroup render', () => {
  it('shows the door rows, not the merged pages, in the open groups', () => {
    const html = render('/tenant/dashboard');
    for (const href of ['/tenant/dashboard', '/tenant/tasks', '/tenant/calendar', '/tenant/leads', '/tenant/products']) {
      expect(html).toContain(`href="${href}"`);
    }
    expect(html).not.toContain('href="/tenant/meetings"');
    expect(html).not.toContain('href="/tenant/next"');
  });

  it('lists the merged pages under their door while it is the current page', () => {
    const html = render('/tenant/calendar');
    expect(html).toContain('href="/tenant/meetings"');
    const tasks = render('/tenant/follow-ups');
    for (const href of ['/tenant/next', '/tenant/follow-ups', '/tenant/activities', '/tenant/calls']) {
      expect(tasks).toContain(`href="${href}"`);
    }
  });

  it('shows Emails and WhatsApp as rows when Inbox is locked by its module', () => {
    const html = render('/tenant/dashboard');
    expect(html).toContain('href="/tenant/emails"');
    expect(html).toContain('href="/tenant/whatsapp"');
  });

  it('shows a merged page as a row when the user hid its door', () => {
    expect(render('/tenant/dashboard', ['/tenant/calendar'])).toContain('href="/tenant/meetings"');
  });
});
