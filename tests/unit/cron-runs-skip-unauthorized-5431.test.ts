import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextResponse } from 'next/server';

const inserts: Array<Record<string, unknown>> = [];
vi.mock('@/drizzle/db', () => ({
  db: { insert: () => ({ values: (row: Record<string, unknown>) => { inserts.push(row); return Promise.resolve(); } }) },
}));
vi.mock('@/drizzle/schema', () => ({ cronRuns: { name: 'cron_runs' } }));
vi.mock('@/lib/cache', () => ({ acquireLock: vi.fn(async () => ({ acquired: true })) }));

import { instrumentCronRun } from '@/lib/cron/cron-lock';
import { getCronHealth, resetCronHealth } from '@/lib/cron/health';

const flush = () => new Promise((r) => setTimeout(r, 20));

beforeEach(() => {
  inserts.length = 0;
  resetCronHealth();
});

describe('#5431 a refused cron caller is not ledgered as a run', () => {
  it.each([401, 403])('a %i from the secret check writes no cron_runs row and no registry entry', async (status) => {
    const wrapped = instrumentCronRun('demo-job', async () =>
      NextResponse.json({ ok: false, error: { code: 'UNAUTHORIZED', message: 'Unauthorized' } }, { status }));
    const res = await wrapped(new Request('http://x/api/cron/demo-job', { method: 'POST' }));
    expect(res.status).toBe(status);
    await flush();
    expect(inserts).toHaveLength(0);
    expect(getCronHealth().find((h) => h.jobName === 'demo-job')).toBeUndefined();
  });

  it('a real failure (500) is still ledgered', async () => {
    const wrapped = instrumentCronRun('demo-job', async () => NextResponse.json({ error: 'boom' }, { status: 500 }));
    await wrapped(new Request('http://x/api/cron/demo-job', { method: 'POST' }));
    await flush();
    expect(inserts).toHaveLength(1);
    expect(inserts[0]!.ok).toBe(false);
  });
});
