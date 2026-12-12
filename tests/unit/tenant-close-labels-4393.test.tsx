// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4393 — eleven tenant/portal/superadmin dialog close (and one participant
 * remove / override clear) buttons rendered only a "✕" glyph with no
 * accessible name (axe button-name), while sibling dialogs (roles, kb,
 * tickets, and every SuperAdmin dialog after #4470) already label theirs.
 * Each now carries a specific aria-label following the #4470 convention
 * ("Close <dialog> dialog"), plus a ratchet scanning the whole app/ and
 * components/ trees for unlabelled ✕-only buttons. Two former sites
 * (companies-client, assignment-config) were deleted as dead code by
 * #4524 before this sweep, and the two security-settings modals were
 * migrated to Radix Dialog upstream (#4547) while this branch was in
 * flight — Radix supplies its own labelled close, so those two pins were
 * retired at merge time and the ratchet guards whatever remains.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const read = (f: string) => readFileSync(join(process.cwd(), f), 'utf8');

/**
 * Quote/brace-aware scan for `<button …>` elements whose only child is the
 * "✕" glyph. Mirrors superadmin-close-labels-4393: a naive `<button[^>]*>`
 * regex stops at the `>` of an inline `() =>` handler.
 */
function unlabelledGlyphButtons(source: string): number[] {
  const lines: number[] = [];
  let i = 0;
  while (true) {
    const start = source.indexOf('<button', i);
    if (start < 0) break;
    let k = start;
    let depth = 0;
    let quote: string | null = null;
    let escaped = false;
    while (k < source.length) {
      const c = source[k]!;
      if (quote) {
        if (escaped) escaped = false;
        else if (c === '\\') escaped = true;
        else if (c === quote) quote = null;
      } else if (c === '"' || c === "'" || c === '`') quote = c;
      else if (c === '{') depth += 1;
      else if (c === '}') depth -= 1;
      else if (c === '>' && depth === 0) break;
      k += 1;
    }
    const openTag = source.slice(start, k);
    const close = source.indexOf('</button>', k);
    if (close < 0) break;
    const inner = source.slice(k + 1, close);
    if (/^\s*✕\s*$/.test(inner) && !openTag.includes('aria-label')) {
      lines.push(source.slice(0, start).split('\n').length);
    }
    i = close + '</button>'.length;
  }
  return lines;
}

function tsxFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return tsxFiles(path);
    return entry.name.endsWith('.tsx') ? [path] : [];
  });
}

describe('tenant dialog close buttons have accessible names (#4393)', () => {
  it('names every unlabelled ✕ button the sweep found', () => {
    const cases: Array<[string, string]> = [
      ['app/tenant/settings/email/warmup/page.tsx', 'aria-label="Close email warmup setup dialog"'],
      ['app/tenant/settings/email/warmup/page.tsx', 'Remove participant ${p.email || i + 1}'],
      ['app/tenant/settings/integrations/page.tsx', 'Close connect ${type.label} dialog'],
      ['app/tenant/calendar/page.tsx', "Close edit meeting dialog"],
      ['app/tenant/calendar/page.tsx', "Close schedule meeting dialog"],
      ['app/tenant/integrations/page.tsx', 'Close connect ${provider.name} dialog'],
      ['app/portal/(protected)/tickets/page.tsx', 'aria-label="Close new ticket dialog"'],
      ['app/superadmin/tenants/page.tsx', 'aria-label="Remove feature override"'],
    ];
    for (const [file, attribute] of cases) expect(read(file), file).toContain(attribute);
  });

  it('has no remaining unlabelled ✕-only button anywhere in app/ or components/', () => {
    const offenders: string[] = [];
    for (const file of [...tsxFiles('app'), ...tsxFiles('components')]) {
      for (const line of unlabelledGlyphButtons(readFileSync(file, 'utf8'))) {
        offenders.push(`${file}:${line}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

// Render-level proof for one representative dialog (the calendar meeting
// form, whose close label is conditional on edit state).
const calState = vi.hoisted(() => ({ meetings: [] as Record<string, unknown>[] }));
vi.mock('@tanstack/react-query', () => ({
  useQueries: () => [
    { isLoading: false, isError: false, data: { data: calState.meetings } },
    { isLoading: false, isError: false, data: { data: [] } },
    { isLoading: false, isError: false, data: { data: [] } },
  ],
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useMutation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/hooks/use-open-create-param', () => ({ useOpenCreateParam: () => {} }));

import CalendarPage from '@/app/tenant/calendar/page';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('#4393: meeting form close button is named and closes the form', () => {
  it('edit-meeting close is named "Close edit meeting dialog" and dismisses', () => {
    const day = new Date().toISOString().split('T')[0];
    calState.meetings = [{ id: 'm1', title: 'Design review', start_time: `${day}T12:00:00.000Z`, contact_name: 'Ada' }];
    render(<CalendarPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit meeting: Design review' }));
    expect(screen.getByDisplayValue('Design review')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Close edit meeting dialog' }));
    expect(screen.queryByDisplayValue('Design review')).toBeNull();
  });
});
