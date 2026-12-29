/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Client side of the backup job (#4993). Starts a backup or restore and waits
 * for the worker to finish it by polling `GET /api/superadmin/backups?job=<id>`.
 * Client-safe: no server imports.
 */
import { fetchJsonOrThrow } from '@/lib/fetch-json';

interface JobStatus {
  state: 'waiting' | 'active' | 'completed' | 'failed' | 'delayed' | 'unknown';
  result?: unknown;
  failedReason?: string;
}

const POLL_MS = 3_000;
/** A dump that has not finished in an hour is reported, not waited on forever. */
const GIVE_UP_MS = 60 * 60 * 1000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * POST the request, then poll until the job completes. Resolves with the job's
 * result; rejects with the worker's failure reason, or when polling gives up.
 */
export async function runBackupJob<T>(body: Record<string, unknown>, opts: { pollMs?: number; giveUpMs?: number } = {}): Promise<T> {
  const pollMs = opts.pollMs ?? POLL_MS;
  const giveUpMs = opts.giveUpMs ?? GIVE_UP_MS;
  const started = await fetchJsonOrThrow<{ data: { jobId: string } }>('/api/superadmin/backups', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const jobId = started.data.jobId;
  const deadline = Date.now() + giveUpMs;

  while (Date.now() < deadline) {
    await sleep(pollMs);
    const { data } = await fetchJsonOrThrow<{ data: JobStatus }>(`/api/superadmin/backups?job=${encodeURIComponent(jobId)}`);
    if (data.state === 'completed') return data.result as T;
    if (data.state === 'failed') throw new Error(data.failedReason || 'The backup job failed');
  }
  throw new Error('The backup is still running after an hour. Check the Recent backups list for its status.');
}
