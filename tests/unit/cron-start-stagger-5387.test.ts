/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #5384-#5390 — every frequent cron fired at minute 0, so up to ten tenant
 * sweeps started together and the database answered with statement and
 * connection timeouts in bursts on the hour. Pins the outcome: frequent jobs
 * no longer pile onto one minute, and each still fires at its declared cadence
 * under the in-process scheduler's own clock.
 */
import { describe, it, expect } from 'vitest';
import { CRON_JOBS, cronMatchesMinute } from '@/lib/cron/jobs';

const HOUR_MS = 60 * 60_000;
const BASE = Date.parse('2026-12-30T10:00:00Z'); // an ordinary hour: no daily job fires at 10:xx
const frequent = CRON_JOBS.filter((j) => j.sources.crontab && j.expectedEveryMs <= HOUR_MS);
const firesAt = (cron: string, minute: number) => cronMatchesMinute(cron, new Date(BASE + minute * 60_000));

describe('cron start minutes are staggered (#5387)', () => {
  it('no minute of an hour starts more than two frequent jobs', () => {
    for (let m = 0; m < 60; m++) {
      const starting = frequent.filter((j) => firesAt(j.cron, m)).map((j) => j.name);
      expect(starting.length, `minute ${m}: ${starting.join(', ')}`).toBeLessThanOrEqual(2);
    }
  });

  it('no frequent job fires at minute 0 any more', () => {
    expect(frequent.filter((j) => firesAt(j.cron, 0)).map((j) => j.name)).toEqual([]);
  });

  it('each frequent job fires at exactly its declared cadence', () => {
    for (const job of frequent) {
      const minutes = Array.from({ length: 60 }, (_, m) => m).filter((m) => firesAt(job.cron, m));
      expect(minutes.length, job.name).toBe(HOUR_MS / job.expectedEveryMs);
      const gaps = minutes.map((m, i) => ((minutes[(i + 1) % minutes.length]! - m + 60) % 60) || 60);
      expect(new Set(gaps), `${job.name} fires at ${minutes.join(',')}`).toEqual(new Set([job.expectedEveryMs / 60_000]));
    }
  });
});
