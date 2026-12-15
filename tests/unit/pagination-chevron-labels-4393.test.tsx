// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4393 — the pagination prev/next chevron buttons in offers, data-explorer,
 * AI activity and the tenant audit log were icon-only with no accessible
 * name. Each pair now carries "Previous page" / "Next page" (the adjacent
 * "Page X of Y" text already conveys position; `disabled` conveys bounds).
 * Behaviour is unchanged. (The tickets-row ChevronRight is a row-action
 * button, not pagination — a separate slice.)
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

import AuditLogClient from '@/components/tenant/settings/audit-client';

const read = (f: string) => readFileSync(join(process.cwd(), f), 'utf8');
const FILES = [
  'app/tenant/offers/page.tsx',
  'app/tenant/data-explorer/page.tsx',
  'app/tenant/ai/activity/page.tsx',
  'components/tenant/settings/audit-client.tsx',
];

/** Quote/brace-aware scan (mirrors tenant-close-labels-4393) for buttons
 * whose only child is a ChevronLeft/ChevronRight icon. */
function unlabelledChevronButtons(source: string): number[] {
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
    if (/^\s*<Chevron(Left|Right)\b[^>]*\/>\s*$/.test(inner) && !openTag.includes('aria-label')) {
      lines.push(source.slice(0, start).split('\n').length);
    }
    i = close + '</button>'.length;
  }
  return lines;
}

describe('#4393: pagination chevrons are named in all four list surfaces', () => {
  it('each file labels both directions', () => {
    for (const f of FILES) {
      expect(read(f), f).toContain('aria-label="Previous page"');
      expect(read(f), f).toContain('aria-label="Next page"');
    }
  });

  it('ratchet: no unlabelled chevron-only button remains in those files', () => {
    const offenders: string[] = [];
    for (const f of FILES) {
      for (const line of unlabelledChevronButtons(read(f))) offenders.push(`${f}:${line}`);
    }
    expect(offenders).toEqual([]);
  });
});

const resp = (body: unknown, ok = true, status = 200) => ({ ok, status, json: async () => body }) as Response;
const entry = {
  id: 'L1', action: 'create', resource_type: 'contact', resource_id: 'C1',
  created_at: '2026-12-01T10:00:00Z', ip_address: null, old_data: null, new_data: null,
  full_name: 'Ada Lovelace', email: 'ada@x.io', user_id: 'U1', field_changes: [],
};

beforeEach(() => { vi.clearAllMocks(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('#4393: audit log pagination chevrons work by accessible name', () => {
  it('Previous/Next page are named, bounds disable correctly, and stepping refetches', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => resp({ logs: [entry], total: 120, limit: 50, offset: 0 })));
    render(<AuditLogClient />);

    const prev = await screen.findByRole('button', { name: 'Previous page' });
    const next = screen.getByRole('button', { name: 'Next page' });
    expect(screen.getByText(/Page 1 of 3/)).toBeTruthy();
    expect((prev as HTMLButtonElement).disabled).toBe(true);
    expect((next as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(next);
    await waitFor(() =>
      expect(vi.mocked(fetch).mock.calls.some(([u]) => String(u).includes('offset=50'))).toBe(true));

    // Previous is enabled again after stepping (local page state).
    await waitFor(() => expect((screen.getByRole('button', { name: 'Previous page' }) as HTMLButtonElement).disabled).toBe(false));
  });
});
