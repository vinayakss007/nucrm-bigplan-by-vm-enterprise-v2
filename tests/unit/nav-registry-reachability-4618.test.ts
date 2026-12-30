// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4618 — navigation has one registry.
 *
 * Three claims are pinned here:
 *   1. every destination the sidebar/settings registry names is a real page
 *   2. no top-level tenant page is unreachable (or it is a documented exception)
 *   3. the command palette is derived from the same registry, not a second list
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';
import { NAV_SECTIONS, SETTINGS_QUICK } from '@/components/tenant/layout/sidebar-nav';
import { GROUPS } from '@/components/tenant/settings/settings-config';
import { NAVIGATION_ITEMS } from '@/components/shared/command-palette';

const ROOT = process.cwd();

/** Every page.tsx under a directory, as repo-relative posix paths. */
function pagePaths(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(join(ROOT, dir))) {
    const rel = `${dir}/${name}`;
    if (statSync(join(ROOT, rel)).isDirectory()) out.push(...pagePaths(rel));
    else if (name === 'page.tsx') out.push(rel.split(sep).join('/'));
  }
  return out;
}

const TENANT_PAGES = pagePaths('app/tenant');
const TENANT_URLS = new Set(TENANT_PAGES.map((p) => '/' + p.slice('app/'.length).replace(/\/page\.tsx$/, '')));
const TOP_LEVEL = [...TENANT_URLS].filter((u) => u.split('/').length === 3);

/** Registry destinations that are top-level routes, not tenant pages. */
const REGISTRY_OUTSIDE_TENANT: Record<string, string> = {
  '/docs': 'the public documentation viewer (app/docs), opened from the tenant sidebar (#4707)',
};

/** Top-level pages reachable from a header/state surface instead of the sidebar. */
const REACHABLE_ELSEWHERE: Record<string, string> = {
  '/tenant/settings': 'settings rail root; SETTINGS_QUICK links into it',
  '/tenant/onboarding': 'post-signup onboarding flow',
  '/tenant/notifications': 'header bell',
  '/tenant/search': 'global search input',
  '/tenant/trial-expired': 'state page when the trial ends',
  '/tenant/workflows': 'redirects to /tenant/automation',
  '/tenant/industries': 'redirects to /tenant/settings/industry-templates',
  '/tenant/docs': 'redirects to the /docs viewer',
};

const REGISTRY_HREFS = [
  ...NAV_SECTIONS.flatMap((s) => s.items.map((i) => i.href)),
  ...SETTINGS_QUICK.map((i) => i.href),
];

describe('navigation registry reachability (#4618)', () => {
  it('every registry destination resolves to a page', () => {
    for (const href of REGISTRY_HREFS) {
      if (href in REGISTRY_OUTSIDE_TENANT) {
        // Still a real page, just outside app/tenant: assert it rather than
        // blanket-exempting the href.
        expect(statSync(join(ROOT, 'app', href.slice(1), 'page.tsx')).isFile()).toBe(true);
        continue;
      }
      expect(TENANT_URLS.has(href), `${href} is in the registry but has no page.tsx`).toBe(true);
    }
  });

  it('no top-level tenant page is unreachable', () => {
    const navSet = new Set(REGISTRY_HREFS);
    const unreachable = TOP_LEVEL.filter((u) => !navSet.has(u) && !(u in REACHABLE_ELSEWHERE));
    expect(unreachable).toEqual([]);
  });

  it('every documented exception still exists, so the allow-list cannot rot', () => {
    for (const url of Object.keys(REACHABLE_ELSEWHERE)) {
      expect(TENANT_URLS.has(url), `${url} no longer exists; remove it from REACHABLE_ELSEWHERE`).toBe(true);
    }
  });

  it('opens only Home and Sales by default so the sidebar stays short (#4709)', () => {
    const open = NAV_SECTIONS.filter((s) => s.defaultOpen).map((s) => s.id);
    expect(open).toEqual(['home', 'sell']);
    // Everything else is one click away under its counted section header.
    // Merged pages (`via`) are links under their door, not rows.
    expect(NAV_SECTIONS.reduce((n, s) => n + (s.defaultOpen ? s.items.filter((i) => !i.via).length : 0), 0)).toBeLessThanOrEqual(20);
  });

  // #4707: one home per concept. A label may not name two different
  // destinations across the sidebar and the settings rail.
  it('no label names two different destinations', () => {
    const entries = [
      ...NAV_SECTIONS.flatMap((s) => s.items.map((i) => ({ label: i.label, href: i.href }))),
      ...SETTINGS_QUICK.map((i) => ({ label: i.label, href: i.href })),
      ...GROUPS.flatMap((g) => g.items.map((i) => ({ label: i.label, href: i.href }))),
    ];
    const byLabel = new Map<string, Set<string>>();
    for (const { label, href } of entries) {
      const hrefs = byLabel.get(label) ?? new Set<string>();
      hrefs.add(href);
      byLabel.set(label, hrefs);
    }
    const collisions = [...byLabel]
      .filter(([, hrefs]) => hrefs.size > 1)
      .map(([label, hrefs]) => `${label}: ${[...hrefs].join(' | ')}`);
    expect(collisions).toEqual([]);
  });

  it('the command palette derives from the sidebar registry, plus only header extras', () => {
    const sidebar = new Set(NAV_SECTIONS.flatMap((s) => s.items.map((i) => i.href)));
    const paletteExtras = new Set([
      '/tenant/notifications',
      '/tenant/settings/general',
      '/superadmin/dashboard',
    ]);
    const palette = new Set(
      NAVIGATION_ITEMS.filter((i) => i.category === 'navigation' && i.href).map((i) => i.href as string),
    );

    for (const href of palette) {
      expect(sidebar.has(href) || paletteExtras.has(href), `${href} is in the palette but not the registry`).toBe(true);
    }
    for (const href of sidebar) {
      expect(palette.has(href), `${href} is in the sidebar but missing from the palette`).toBe(true);
    }
  });
});
