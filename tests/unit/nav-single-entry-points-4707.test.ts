/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4707: one home per concept.
 *
 * Two claims keep the AI surface from growing duplicate doorways again:
 *   1. the sidebar names exactly one /tenant/ai destination (the hub)
 *   2. every /tenant/ai subpage is linked from the hub's capability config,
 *      so "removed from the sidebar" never silently means "unreachable"
 *
 * And one for meeting editing: the Meetings page and the Calendar mount the
 * same editor component instead of each carrying its own form.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { NAV_SECTIONS } from '@/components/tenant/layout/sidebar-nav';
import { AI_CAPABILITIES } from '@/components/tenant/ai/ai-config';

const AI_HUB = '/tenant/ai';

function aiSubpageHrefs(dir = 'app/tenant/ai'): string[] {
  return readdirSync(dir)
    .filter((name) => statSync(join(dir, name)).isDirectory())
    .map((name) => `${AI_HUB}/${name}`)
    .sort();
}

const read = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf8');

describe('one AI entry point (#4707)', () => {
  it('the sidebar names only the AI Hub under /tenant/ai', () => {
    const aiNav = NAV_SECTIONS
      .flatMap((section) => section.items)
      .map((item) => item.href)
      .filter((href) => href === AI_HUB || href.startsWith(`${AI_HUB}/`));
    expect(aiNav).toEqual([AI_HUB]);
  });

  it('the hub links every AI subpage, so no capability lost its doorway', () => {
    const linked = new Set(AI_CAPABILITIES.map((cap) => cap.href));
    expect(linked.has(AI_HUB)).toBe(true);
    for (const href of aiSubpageHrefs()) {
      expect(linked.has(href), `${href} is not linked from the AI Hub`).toBe(true);
    }
  });
});

describe('one meeting editor (#4707)', () => {
  const EDITOR = '@/components/tenant/meetings/meeting-form-dialog';

  it('both the Meetings page and the Calendar mount the shared editor', () => {
    for (const page of ['app/tenant/meetings/page.tsx', 'app/tenant/calendar/page.tsx']) {
      expect(read(page), `${page} does not import the shared meeting editor`).toContain(EDITOR);
    }
  });

  it('neither page defines its own meeting form any more', () => {
    for (const page of ['app/tenant/meetings/page.tsx', 'app/tenant/calendar/page.tsx']) {
      expect(read(page), `${page} still defines a local MeetingForm`).not.toMatch(/function\s+MeetingForm\b/);
    }
  });
});

describe('one docs entry (#4707)', () => {
  const docsHrefs = () => NAV_SECTIONS
    .flatMap((section) => section.items)
    .map((item) => item.href)
    .filter((href) => href === '/docs' || href === '/tenant/docs' || href === '/api-docs' || href.startsWith('/docs/'));

  it('the sidebar names exactly one documentation destination, the viewer', () => {
    expect(docsHrefs()).toEqual(['/docs']);
  });

  it('/tenant/docs redirects to the viewer instead of keeping a second list', () => {
    expect(read('app/tenant/docs/page.tsx')).toMatch(/redirect\(['"]\/docs['"]\)/);
  });
});

describe('nav labels name one destination (#4707)', () => {
  it('no label points at two different hrefs', () => {
    const byLabel = new Map<string, Set<string>>();
    for (const item of NAV_SECTIONS.flatMap((section) => section.items)) {
      const hrefs = byLabel.get(item.label) ?? new Set<string>();
      hrefs.add(item.href);
      byLabel.set(item.label, hrefs);
    }
    for (const [label, hrefs] of byLabel) {
      expect(hrefs.size, `${label} points at ${[...hrefs].join(', ')}`).toBe(1);
    }
  });
});
