/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextResponse } from 'next/server';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cronBodyOkFlag } from '@/lib/cron/body-ok';

// #3410 PR-2C: instrumentCronRun is the single writer of the cron_runs
// ledger. The DB is mocked (the same stub shape the route suites use), and
// the assertions cover the three exits the wrapper exists to see: a run that
// answered 200, a 423 lock refusal, and a thrown body.

const inserts: Array<Record<string, unknown>> = [];

vi.mock('@/drizzle/db', () => ({
  db: {
    insert: () => ({
      values: (row: Record<string, unknown>) => {
        inserts.push(row);
        return Promise.resolve();
      },
    }),
  },
}));
vi.mock('@/drizzle/schema', () => ({ cronRuns: { name: 'cron_runs' } }));
vi.mock('@/lib/cache', () => ({ acquireLock: vi.fn(async () => ({ acquired: true })) }));

import { instrumentCronRun } from '@/lib/cron/cron-lock';
import { getCronHealth, resetCronHealth } from '@/lib/cron/health';

async function flush() {
  // persistCronRun is fire-and-forget; give the microtasks a turn.
  await new Promise((r) => setTimeout(r, 0));
}

beforeEach(() => {
  inserts.length = 0;
  resetCronHealth();
});

describe('instrumentCronRun (#3410)', () => {
  it('records a successful run with timing and ok:true', async () => {
    const wrapped = instrumentCronRun('demo-job', async () => NextResponse.json({ ok: true }));
    const res = await wrapped(new Request('http://x/api/cron/demo-job', { method: 'POST' }));
    expect(res.status).toBe(200);
    await flush();
    expect(inserts).toHaveLength(1);
    const row = inserts[0]!;
    expect(row.job).toBe('demo-job');
    expect(row.ok).toBe(true);
    expect(row.error).toBeNull();
    expect(row.startedAt).toBeInstanceOf(Date);
    expect(row.finishedAt).toBeInstanceOf(Date);
    expect(Number(row.durationMs)).toBeGreaterThanOrEqual(0);
  });

  it('records a 423 refusal as a failed attempt and names the skip reason', async () => {
    const wrapped = instrumentCronRun(
      'demo-job',
      async () => NextResponse.json({ ok: false, skipped: 'lock-held' }, { status: 423 }),
    );
    const res = await wrapped(new Request('http://x'));
    expect(res.status).toBe(423);
    await flush();
    expect(inserts[0]!.ok).toBe(false);
    expect(inserts[0]!.error).toBe('skipped: lock-held');
    // The caller can still read the body — the wrapper consumed a clone.
    expect(await res.json()).toMatchObject({ ok: false, skipped: 'lock-held' });
  });

  it('records a thrown body without swallowing the throw', async () => {
    const boom = new Error('body exploded');
    const wrapped = instrumentCronRun('demo-job', async () => {
      throw boom;
    });
    await expect(wrapped(new Request('http://x'))).rejects.toThrow('body exploded');
    await flush();
    expect(inserts[0]!.ok).toBe(false);
    expect(String(inserts[0]!.error)).toContain('threw: body exploded');
  });

  it('feeds the legacy in-memory registry too — same truth, one call', async () => {
    const wrapped = instrumentCronRun('demo-job', async () => NextResponse.json({ ok: true }));
    await wrapped(new Request('http://x'));
    await flush();
    const entry = getCronHealth().find((j) => j.jobName === 'demo-job');
    expect(entry?.status).toBe('ok');
  });

  it('records a 200 with body ok:false as a FAILED run, and the caller still reads the body', async () => {
    // Sweep routes answer 200 { ok:false, tenant_failures: n } — status-only
    // ledgering recorded those runs as successes.
    const wrapped = instrumentCronRun(
      'demo-job',
      async () => NextResponse.json({ ok: false, tenant_failures: 1, tenants_visited: 3 }),
    );
    const res = await wrapped(new Request('http://x'));
    expect(res.status).toBe(200);
    await flush();
    expect(inserts).toHaveLength(1);
    expect(inserts[0]!.ok).toBe(false);
    expect(String(inserts[0]!.error)).toContain('body ok:false (HTTP 200)');
    expect(await res.json()).toMatchObject({ ok: false, tenant_failures: 1 });
    const entry = getCronHealth().find((j) => j.jobName === 'demo-job');
    expect(entry?.status).toBe('error');
  });

  it('records a 200 without a boolean ok flag by status alone (legacy shapes unchanged)', async () => {
    const wrapped = instrumentCronRun('demo-job', async () => NextResponse.json({ done: 3 }));
    const res = await wrapped(new Request('http://x'));
    expect(res.status).toBe(200);
    await flush();
    expect(inserts[0]!.ok).toBe(true);
    expect(inserts[0]!.error).toBeNull();
  });

  it('a failing ledger write cannot change what the job answered', async () => {
    vi.doMock('@/drizzle/db', () => ({
      db: { insert: () => { throw new Error('db down'); } },
    }));
    const wrapped = instrumentCronRun('demo-job', async () => NextResponse.json({ ok: true }));
    const res = await wrapped(new Request('http://x'));
    expect(res.status).toBe(200);
    await flush();
    vi.doUnmock('@/drizzle/db');
  });
});

describe('cronBodyOkFlag', () => {
  it('reads the boolean ok flag', () => {
    expect(cronBodyOkFlag('{"ok":true,"x":1}')).toBe(true);
    expect(cronBodyOkFlag('{"ok":false,"tenant_failures":2}')).toBe(false);
  });

  it('returns null when status must govern (no boolean flag / non-JSON)', () => {
    expect(cronBodyOkFlag('{"done":3}')).toBeNull();
    expect(cronBodyOkFlag('{"ok":"yes"}')).toBeNull();
    expect(cronBodyOkFlag('<html>proxy error</html>')).toBeNull();
    expect(cronBodyOkFlag('')).toBeNull();
    expect(cronBodyOkFlag('[1,2]')).toBeNull();
  });
});

describe('scheduler-side body-ok consumers', () => {
  it('cron-scheduler.ts applies the same body flag as the ledger', () => {
    const src = readFileSync('scripts/cron-scheduler.ts', 'utf8');
    expect(src).toContain("import { cronBodyOkFlag } from '@/lib/cron/body-ok';");
    expect(src).toContain('cronBodyOkFlag(text) === false');
  });

  it('run-cron.sh exits non-zero on HTTP failure and on body ok:false, zero on ok:true', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nucrm-run-cron-'));
    const stub = join(dir, 'wget');
    writeFileSync(stub, [
      '#!/bin/sh',
      'out=""',
      'while [ $# -gt 0 ]; do case "$1" in -O) out="$2"; shift 2;; *) shift;; esac; done',
      'printf \'%s\' "$FAKE_BODY" > "$out"',
      'exit ${FAKE_WGET_EXIT:-0}',
      '',
    ].join('\n'));
    chmodSync(stub, 0o755);
    const run = (body: string, code: number) => {
      try {
        execFileSync('sh', ['deploy/cron/run-cron.sh', 'task-reminders'], {
          encoding: 'utf8',
          env: {
            ...process.env,
            PATH: `${dir}:${process.env.PATH}`,
            APP_URL: 'http://app.test',
            CRON_SECRET: 's',
            CRON_SIGNING_KEY: '',
            FAKE_BODY: body,
            FAKE_WGET_EXIT: String(code),
          },
        });
        return 0;
      } catch (e) {
        return (e as { status?: number }).status ?? 1;
      }
    };
    try {
      expect(run('{"ok":true,"notified":3}', 0)).toBe(0);
      expect(run('{"ok":false,"tenants_failed":1}', 0)).toBe(1);
      expect(run('{"error":"boom"}', 8)).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
