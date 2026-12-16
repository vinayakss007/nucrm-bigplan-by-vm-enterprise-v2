/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #4759 — sequences had no send windows: a step due at 3 AM was sent at 3 AM.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { isWithinSendWindow, nextSendWindowStart, readSendWindow } from '@/lib/cron/send-window';

const ROOT = new URL('../..', import.meta.url).pathname;
const read = (path: string) => readFileSync(`${ROOT}${path}`, 'utf8');

const weekday = { start_hour: 9, end_hour: 18, days: [1, 2, 3, 4, 5] };

describe('#4759 sequence send windows', () => {
  it('reads a valid window and rejects malformed ones', () => {
    expect(readSendWindow({ send_window: { start_hour: 9, end_hour: 18, days: [1, 2] } }))
      .toEqual({ start_hour: 9, end_hour: 18, days: [1, 2] });
    expect(readSendWindow({ send_window: { start_hour: 9, end_hour: 9 } })).toBeNull();
    expect(readSendWindow({ send_window: { start_hour: -1, end_hour: 18 } })).toBeNull();
    expect(readSendWindow({})).toBeNull();
    expect(readSendWindow(null)).toBeNull();
  });

  it('matches weekdays, days off and overnight windows', () => {
    // 2026-12-15 is a Tuesday; 2026-12-20 is a Sunday.
    expect(isWithinSendWindow(new Date('2026-12-15T10:00:00Z'), weekday)).toBe(true);
    expect(isWithinSendWindow(new Date('2026-12-15T08:59:00Z'), weekday)).toBe(false);
    expect(isWithinSendWindow(new Date('2026-12-15T18:00:00Z'), weekday)).toBe(false);
    expect(isWithinSendWindow(new Date('2026-12-20T10:00:00Z'), weekday)).toBe(false);

    const overnight = { start_hour: 22, end_hour: 6, days: [0, 1, 2, 3, 4, 5, 6] };
    expect(isWithinSendWindow(new Date('2026-12-15T23:00:00Z'), overnight)).toBe(true);
    expect(isWithinSendWindow(new Date('2026-12-15T05:00:00Z'), overnight)).toBe(true);
    expect(isWithinSendWindow(new Date('2026-12-15T12:00:00Z'), overnight)).toBe(false);
  });

  it('defers to the next opening', () => {
    expect(nextSendWindowStart(new Date('2026-12-15T07:30:00Z'), weekday).toISOString())
      .toBe('2026-12-15T09:00:00.000Z');
    expect(nextSendWindowStart(new Date('2026-12-15T19:30:00Z'), weekday).toISOString())
      .toBe('2026-12-16T09:00:00.000Z');
    // Friday after close → Monday 09:00.
    expect(nextSendWindowStart(new Date('2026-12-18T19:30:00Z'), weekday).toISOString())
      .toBe('2026-12-21T09:00:00.000Z');
  });

  it('the cron reads the window from the sequence and defers outside it', () => {
    expect(read('lib/cron/sequence-steps.ts')).toContain('s.metadata AS sequence_metadata');
    const cron = read('app/api/cron/process-sequences/route.ts');
    expect(cron).toContain('readSendWindow(r.sequence_metadata)');
    expect(cron).toContain('nextSendWindowStart(now, enrollment.sendWindow)');
  });

  it('the API and builder expose the window', () => {
    expect(read('lib/api/schemas/automation.ts')).toContain('send_window');
    expect(read('components/tenant/sequence-builder.tsx')).toContain('SequenceSendWindow');
  });
});
