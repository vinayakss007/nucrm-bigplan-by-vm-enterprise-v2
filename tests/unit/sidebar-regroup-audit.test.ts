/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Sidebar regroup (UX audit §1, plan item 6).
 *
 * The 59-item, 8-group sidebar became about 30 rows in job-based groups.
 * Merged pages keep their registry entry with `via`. Pinned here:
 *   1. no destination was lost and every gate is unchanged (snapshot of main)
 *   2. the rows, the groups and the distinct icons
 *   3. the old → new mapping applied to saved sidebar preferences
 */
import { describe, it, expect } from 'vitest';
import { NAV_SECTIONS } from '@/components/tenant/layout/sidebar-nav';
import { GROUPS } from '@/components/tenant/settings/settings-config';
import {
  SETTINGS_HUB, sidebarRows, doorLinks, doorOf, legacyHrefMap,
  migrateOpenSections, migratePinned, migrateHidden, LEGACY_SECTION_IDS,
} from '@/lib/navigation/nav-doors';

const ITEMS = NAV_SECTIONS.flatMap((s) => s.items);
const gatesOf = (i: { perm?: string; adminOnly?: boolean; module?: string }) => ({
  ...(i.perm ? { perm: i.perm } : {}),
  ...(i.adminOnly ? { adminOnly: true } : {}),
  ...(i.module ? { module: i.module } : {}),
});

/** Every sidebar entry on main before the regroup, with its gates. */
// Gates as of the regroup, plus the view permission each finance/catalog page's list route
// requires (a rep without it used to open a page that could only say 'Failed to load').
const BEFORE: Record<string, { perm?: string; adminOnly?: boolean; module?: string }> = {
  '/tenant/dashboard': {},
  '/tenant/next': {},
  '/tenant/leads': {},
  '/tenant/contacts': {},
  '/tenant/companies': {},
  '/tenant/deals': {},
  '/tenant/pipelines': {},
  '/tenant/tasks': {},
  '/tenant/projects': { module:'project-management' },
  '/tenant/calendar': {},
  '/tenant/meetings': {},
  '/tenant/follow-ups': {},
  '/tenant/activities': {},
  '/tenant/calls': {},
  '/tenant/inbox': { module:'email-sync' },
  '/tenant/emails': {},
  '/tenant/segments': {},
  '/tenant/ai': { module:'ai-assistant' },
  '/tenant/quotes': { perm:'quotes.view', module:'sales-quotes' },
  '/tenant/offers': { perm:'quotes.view', module:'sales-quotes' },
  '/tenant/approvals': { adminOnly:true },
  '/tenant/orders': { perm:'orders.view' },
  '/tenant/contracts': { perm:'contracts.view' },
  '/tenant/invoices': { perm:'invoices.view' },
  '/tenant/subscriptions': { perm:'subscriptions.view' },
  '/tenant/products': { perm:'products.view' },
  '/tenant/documents': { perm:'documents.view' },
  '/tenant/esignature': { perm:'contracts.view' },
  '/tenant/services': { perm:'services.view' },
  '/tenant/tickets': { module:'service-helpdesk' },
  '/tenant/kb': { module:'service-helpdesk' },
  '/tenant/chat': { module:'service-helpdesk' },
  '/tenant/whatsapp': {},
  '/tenant/sms': { module:'service-helpdesk' },
  '/tenant/sequences': { module:'automation-pro' },
  '/tenant/automation': { perm:'automations.view', module:'automation-pro' },
  '/tenant/automation/runs': { perm:'automations.view' },
  '/tenant/forms': { module:'forms-builder' },
  '/tenant/email-templates': { module:'email-sync' },
  '/tenant/reports': { perm:'reports.view' },
  '/tenant/analytics': { perm:'reports.view', module:'analytics-pro' },
  '/tenant/visitors': {},
  '/tenant/leaderboards': {},
  '/tenant/data-explorer': {},
  '/tenant/custom-entities': {},
  '/tenant/settings/import-export': { adminOnly:true },
  '/tenant/settings/bulk-transfer': { adminOnly:true },
  '/tenant/settings/tags-manager': { adminOnly:true },
  '/tenant/trash': {},
  '/tenant/modules': {},
  '/tenant/integrations': { adminOnly:true },
  '/tenant/mcp': { module:'mcp-server' },
  '/tenant/plugins': {},
  '/tenant/settings/webhooks': { adminOnly:true },
  '/tenant/settings/webhooks/logs': { adminOnly:true },
  '/tenant/settings/webhooks/dlq': { adminOnly:true },
  '/tenant/settings/api-keys': { adminOnly:true },
  '/tenant/settings/oauth-clients': { adminOnly:true },
  '/docs': {},
};

describe('sidebar regroup: nothing lost, gates unchanged', () => {
  it('keeps every destination from before, and adds none', () => {
    expect(ITEMS.map((i) => i.href).sort()).toEqual(Object.keys(BEFORE).sort());
    expect(new Set(ITEMS.map((i) => i.href)).size).toBe(ITEMS.length);
  });

  it('keeps every permission, admin and module gate identical', () => {
    const after = Object.fromEntries(ITEMS.map((i) => [i.href, gatesOf(i)]));
    expect(after).toEqual(BEFORE);
  });

  it('gives every entry its own icon', () => {
    const byIcon = new Map<unknown, string[]>();
    for (const i of ITEMS) byIcon.set(i.icon, [...(byIcon.get(i.icon) ?? []), i.label]);
    expect([...byIcon.values()].filter((labels) => labels.length > 1)).toEqual([]);
  });
});

describe('sidebar regroup: rows and groups', () => {
  const all = () => true;
  const rows = sidebarRows(ITEMS, all);

  it('groups by job, with Home and Sales open by default', () => {
    expect(NAV_SECTIONS.map((s) => s.label)).toEqual(
      ['Home', 'Sales', 'Marketing', 'Service', 'Finance', 'Automation', 'Insights', 'Settings']);
    expect(NAV_SECTIONS.filter((s) => s.defaultOpen).map((s) => s.id)).toEqual(['home', 'sell']);
  });

  it('shows about 30 rows instead of 59', () => {
    expect(rows.length).toBeGreaterThanOrEqual(28);
    expect(rows.length).toBeLessThanOrEqual(32);
    const section = (id: string) => NAV_SECTIONS.find((s) => s.id === id)!.items
      .filter((i) => rows.includes(i)).map((i) => i.label);
    expect(section('home')).toEqual(['Dashboard', 'Inbox', 'Tasks', 'Calendar']);
    expect(section('sell')).toEqual(['Leads', 'Contacts', 'Companies', 'Deals', 'Quotes', 'Products']);
    expect(section('admin')).toEqual([]);
  });

  it('merges the duplicate doors', () => {
    const links = (door: string) => doorLinks(ITEMS, door).map((i) => i.href);
    expect(links('/tenant/calendar')).toEqual(['/tenant/meetings']);
    expect(links('/tenant/inbox')).toEqual(['/tenant/emails', '/tenant/whatsapp', '/tenant/sms']);
    expect(links('/tenant/modules')).toEqual(['/tenant/integrations', '/tenant/plugins', '/tenant/mcp']);
    expect(links('/tenant/tasks')).toEqual(['/tenant/next', '/tenant/follow-ups', '/tenant/activities', '/tenant/calls']);
    expect(links('/tenant/automation')).toEqual(['/tenant/automation/runs']);
    expect(links('/tenant/settings/webhooks')).toEqual(['/tenant/settings/webhooks/logs', '/tenant/settings/webhooks/dlq']);
  });

  it('every merged page opens from a real row, or from the Settings hub', () => {
    const settingsHub = new Set(GROUPS.flatMap((g) => g.items.map((i) => i.href)));
    const rowHrefs = new Set(rows.map((i) => i.href));
    for (const i of ITEMS.filter((x) => x.via)) {
      if (i.via === SETTINGS_HUB) {
        expect(settingsHub.has(i.href), `${i.href} is not in the Settings hub`).toBe(true);
        continue;
      }
      const door = ITEMS.find((d) => d.href === i.via);
      expect(door, `${i.href} opens from ${i.via}, which is not in the registry`).toBeTruthy();
      expect(rowHrefs.has(door!.href) || door!.via === SETTINGS_HUB, `${i.via} is not a row`).toBe(true);
    }
  });

  it('admin and developer plumbing lives in Settings, not in the rows', () => {
    for (const href of ['/tenant/settings/api-keys', '/tenant/settings/oauth-clients', '/tenant/settings/webhooks',
      '/tenant/settings/webhooks/logs', '/tenant/settings/webhooks/dlq', '/tenant/settings/import-export',
      '/tenant/settings/bulk-transfer', '/tenant/settings/tags-manager']) {
      expect(rows.some((r) => r.href === href), href).toBe(false);
    }
  });

  it('a merged page becomes a row when its door is unusable', () => {
    // email-sync off locks Inbox; Emails, WhatsApp (ungated) must not vanish.
    const inboxLocked = sidebarRows(ITEMS, (i) => i.module !== 'email-sync');
    expect(inboxLocked.map((i) => i.href)).toEqual(expect.arrayContaining(['/tenant/emails', '/tenant/whatsapp']));
    // automation-pro off: Run History stays reachable.
    expect(sidebarRows(ITEMS, (i) => i.module !== 'automation-pro').map((i) => i.href)).toContain('/tenant/automation/runs');
    // Settings-hub pages never come back as rows.
    expect(sidebarRows(ITEMS, () => false).some((i) => i.via === SETTINGS_HUB)).toBe(false);
  });
});

describe('sidebar regroup: saved preference mapping', () => {
  it('maps each merged page to its door, and nothing else', () => {
    expect(legacyHrefMap(ITEMS)).toEqual({
      '/tenant/emails': '/tenant/inbox',
      '/tenant/whatsapp': '/tenant/inbox',
      '/tenant/sms': '/tenant/inbox',
      '/tenant/next': '/tenant/tasks',
      '/tenant/follow-ups': '/tenant/tasks',
      '/tenant/activities': '/tenant/tasks',
      '/tenant/calls': '/tenant/tasks',
      '/tenant/meetings': '/tenant/calendar',
      '/tenant/pipelines': '/tenant/deals',
      '/tenant/offers': '/tenant/quotes',
      '/tenant/services': '/tenant/products',
      '/tenant/esignature': '/tenant/documents',
      '/tenant/automation/runs': '/tenant/automation',
      '/tenant/integrations': '/tenant/modules',
      '/tenant/plugins': '/tenant/modules',
      '/tenant/mcp': '/tenant/modules',
      '/tenant/leaderboards': '/tenant/reports',
      '/tenant/custom-entities': '/tenant/data-explorer',
      '/tenant/trash': '/tenant/data-explorer',
      '/tenant/settings/webhooks/logs': '/tenant/settings/webhooks',
      '/tenant/settings/webhooks/dlq': '/tenant/settings/webhooks',
    });
    expect(doorOf(ITEMS, '/tenant/settings/api-keys')).toBe('/tenant/settings/api-keys');
    expect(doorOf(ITEMS, '/tenant/leads')).toBe('/tenant/leads');
  });

  it('moves pins on merged pages to their door, keeping order and dropping duplicates', () => {
    expect(migratePinned(['/tenant/meetings', '/tenant/leads', '/tenant/calendar', '/tenant/emails', '/tenant/settings/api-keys'], ITEMS))
      .toEqual(['/tenant/calendar', '/tenant/leads', '/tenant/inbox', '/tenant/settings/api-keys']);
  });

  it('keeps the original pin when the user hid the door', () => {
    expect(migratePinned(['/tenant/emails'], ITEMS, ['/tenant/inbox'])).toEqual(['/tenant/emails']);
  });

  it('is idempotent and tolerates junk', () => {
    const once = migratePinned(['/tenant/plugins', '/tenant/mcp'], ITEMS);
    expect(migratePinned(once, ITEMS)).toEqual(once);
    expect(migratePinned(null, ITEMS)).toEqual([]);
    expect(migratePinned(['/tenant/x', 3], ITEMS)).toEqual(['/tenant/x']);
  });

  it('never un-hides or newly hides an entry', () => {
    expect(migrateHidden(['/tenant/inbox', '/tenant/meetings', '/tenant/inbox', 7])).toEqual(['/tenant/inbox', '/tenant/meetings']);
    expect(migrateHidden(undefined)).toEqual([]);
  });

  it('carries open/collapsed groups from the old ids to the new ones', () => {
    expect(migrateOpenSections({ work: false, sales: true, developer: false, automate: true, analyze: true })).toEqual({
      home: false, sell: false, finance: true, automation: true, marketing: true, insights: true,
    });
    // A value already saved under a new id wins over the legacy one.
    expect(migrateOpenSections({ work: true, home: false })).toEqual({ home: false, sell: true });
    expect(migrateOpenSections(null)).toEqual({});
  });

  it('maps every old group id to groups that exist', () => {
    const ids = new Set(NAV_SECTIONS.map((s) => s.id));
    expect(Object.keys(LEGACY_SECTION_IDS).sort()).toEqual(
      ['analyze', 'automate', 'data', 'developer', 'intelligence', 'sales', 'support', 'work']);
    for (const targets of Object.values(LEGACY_SECTION_IDS)) for (const t of targets) expect(ids.has(t)).toBe(true);
  });
});
