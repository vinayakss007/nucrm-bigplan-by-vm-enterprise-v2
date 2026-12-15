/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { describe, it, expect } from 'vitest';
import { mergeRuns, type RunEntry } from '@/lib/automation/runs';

function run(overrides: Partial<RunEntry> & Pick<RunEntry, 'id' | 'startedAt'>): RunEntry {
  return {
    source: 'automation', name: 'Rule', status: 'success', trigger: null,
    finishedAt: null, error: null, ...overrides,
  };
}

describe('mergeRuns (#4737)', () => {
  it('merges both engines newest-first', () => {
    const page = mergeRuns([
      run({ id: 'a1', source: 'automation', startedAt: '2026-01-01T00:00:00Z' }),
      run({ id: 'w1', source: 'workflow', startedAt: '2026-01-03T00:00:00Z' }),
      run({ id: 'a2', source: 'automation', startedAt: '2026-01-02T00:00:00Z' }),
    ], { limit: 50, offset: 0 });

    expect(page.data.map((r) => r.id)).toEqual(['w1', 'a2', 'a1']);
    expect(page.total).toBe(3);
    expect(page.hasMore).toBe(false);
  });

  it('drops runs without a parseable start instead of rendering an invalid date', () => {
    const page = mergeRuns([
      run({ id: 'ok', startedAt: '2026-01-01T00:00:00Z' }),
      run({ id: 'bad', startedAt: '' }),
    ], { limit: 50, offset: 0 });
    expect(page.data.map((r) => r.id)).toEqual(['ok']);
  });

  it('is deterministic on equal timestamps and paginates them without overlap', () => {
    const same = '2026-01-01T00:00:00Z';
    const entries = [
      run({ id: 'b', source: 'workflow', startedAt: same }),
      run({ id: 'a', source: 'automation', startedAt: same }),
    ];
    const first = mergeRuns(entries, { limit: 1, offset: 0 });
    const second = mergeRuns(entries, { limit: 1, offset: 1 });
    expect(first.data.map((r) => r.id)).toEqual(['a']);
    expect(second.data.map((r) => r.id)).toEqual(['b']);
  });

  it('clamps the limit and a negative offset', () => {
    const page = mergeRuns([run({ id: 'a', startedAt: '2026-01-01T00:00:00Z' })], { limit: 10_000, offset: -2 });
    expect(page.limit).toBe(100);
    expect(page.offset).toBe(0);
  });

  it('answers an empty list as an empty page', () => {
    expect(mergeRuns([], { limit: 50, offset: 0 }))
      .toEqual({ data: [], total: 0, limit: 50, offset: 0, hasMore: false });
  });
});
