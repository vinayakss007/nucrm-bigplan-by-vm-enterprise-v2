/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * The in-process scheduler's clock, cronMatchesMinute() in lib/cron/jobs.ts,
 * read a step as "value is a multiple of n": `1-59/5` fired at 5,10,15... and
 * `3/15` never fired. crond counts a step from the start of its range
 * (1,6,11... and 3,18,33,48), so the same manifest line meant different times
 * to crond and to the PM2/Docker scheduler. #5387 had to write explicit minute
 * lists to stay clear of it.
 *
 * The workflow scheduler's matcher (lib/automation/cron-match.ts) already
 * follows crond. This pins the job clock to it, and pins that no job in the
 * manifest moves.
 */
import { describe, it, expect } from 'vitest';
import { CRON_JOBS, cronMatchesMinute } from '@/lib/cron/jobs';
import { matchesCron } from '@/lib/automation/cron-match';

const DAY = Date.UTC(2026, 11, 30); // a Wednesday
const minutesOfDay = Array.from({ length: 24 * 60 }, (_, i) => new Date(DAY + i * 60_000));
const firing = (match: (d: Date) => boolean) => minutesOfDay.filter(match).map((d) => d.toISOString().slice(11, 16));

describe('cronMatchesMinute counts a step from the start of its range', () => {
  it.each([
    ['1-59/5 * * * *', ['00:01', '00:06', '00:11']],
    ['3/15 * * * *', ['00:03', '00:18', '00:33', '00:48']],
    ['10-20/5 * * * *', ['00:10', '00:15', '00:20']],
  ])('%s fires where crond fires it', (expr, firstHour) => {
    expect(firing((d) => cronMatchesMinute(expr, d)).slice(0, firstHour.length)).toEqual(firstHour);
  });

  it.each([
    '*/5 * * * *', '*/15 * * * *', '1-59/5 * * * *', '3/15 * * * *', '10-20/5 * * * *',
    '0 */6 * * *', '30 1-23/4 * * *', '5,35 9-17 * * *', '0 0 * * *', '15 3 * * *', '0 9,13,17 * * *',
  ])('agrees with the workflow matcher on %s across a whole day', (expr) => {
    expect(firing((d) => cronMatchesMinute(expr, d))).toEqual(firing((d) => matchesCron(expr, d)));
  });

  it('moves no job in the manifest: each fires at the same minutes as the workflow matcher says', () => {
    for (const job of CRON_JOBS) {
      expect(firing((d) => cronMatchesMinute(job.cron, d)), job.name).toEqual(firing((d) => matchesCron(job.cron, d)));
    }
  });
});
