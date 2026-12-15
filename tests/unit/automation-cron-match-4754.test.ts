/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #4754 — schedule-triggered workflows had no executor. The runner sweeps every
 * five minutes, so it has to resolve "did this cron fire in the window, and
 * exactly when?" without a new dependency (cron-parser is only transitive).
 */
import { describe, it, expect } from 'vitest';
import { matchesCron, latestCronMatch, readScheduleCron } from '@/lib/automation/cron-match';

const at = (iso: string) => new Date(iso);

describe('#4754 cron matching', () => {
  it('matches simple and stepped expressions at the exact minute (UTC)', () => {
    expect(matchesCron('0 9 * * *', at('2026-12-15T09:00:00Z'))).toBe(true);
    expect(matchesCron('0 9 * * *', at('2026-12-15T09:01:00Z'))).toBe(false);
    expect(matchesCron('*/15 * * * *', at('2026-12-15T10:30:00Z'))).toBe(true);
    expect(matchesCron('*/15 * * * *', at('2026-12-15T10:31:00Z'))).toBe(false);
    // 2026-12-15 is a Tuesday; 2026-12-20 is a Sunday.
    expect(matchesCron('0 9 * * 1-5', at('2026-12-15T09:00:00Z'))).toBe(true);
    expect(matchesCron('0 9 * * 1-5', at('2026-12-20T09:00:00Z'))).toBe(false);
    expect(matchesCron('0 9 * * 7', at('2026-12-20T09:00:00Z'))).toBe(true);
  });

  it('supports lists, ranges with steps and the common aliases', () => {
    expect(matchesCron('0 9,17 * * *', at('2026-12-15T17:00:00Z'))).toBe(true);
    expect(matchesCron('0 8-18/2 * * *', at('2026-12-15T10:00:00Z'))).toBe(true);
    expect(matchesCron('0 8-18/2 * * *', at('2026-12-15T11:00:00Z'))).toBe(false);
    expect(matchesCron('@daily', at('2026-12-15T00:00:00Z'))).toBe(true);
    expect(matchesCron('@daily', at('2026-12-15T00:01:00Z'))).toBe(false);
  });

  it('rejects malformed expressions instead of matching everything', () => {
    for (const bad of ['', '* * * *', '60 * * * *', '* 24 * * *', 'nope * * * *', '*/0 * * * *']) {
      expect(matchesCron(bad, at('2026-12-15T09:00:00Z')), bad).toBe(false);
    }
  });

  it('finds the latest occurrence inside the sweep window', () => {
    const window = (nowIso: string) => {
      const now = at(nowIso);
      return { now, from: new Date(now.getTime() - 5 * 60_000) };
    };

    const late = window('2026-12-15T09:07:30Z');
    expect(latestCronMatch('*/5 * * * *', late.from, late.now)?.toISOString()).toBe('2026-12-15T09:05:00.000Z');
    expect(latestCronMatch('0 10 * * *', late.from, late.now)).toBeNull();

    const onTime = window('2026-12-15T09:04:30Z');
    expect(latestCronMatch('0 9 * * *', onTime.from, onTime.now)?.toISOString()).toBe('2026-12-15T09:00:00.000Z');
  });

  it('reads the expression from either stored key', () => {
    expect(readScheduleCron({ cron: '0 9 * * *' })).toBe('0 9 * * *');
    expect(readScheduleCron({ schedule: '*/5 * * * *' })).toBe('*/5 * * * *');
    expect(readScheduleCron({ cron: '   ' })).toBeNull();
    expect(readScheduleCron({})).toBeNull();
    expect(readScheduleCron(null)).toBeNull();
    expect(readScheduleCron('0 9 * * *')).toBeNull();
  });
});
