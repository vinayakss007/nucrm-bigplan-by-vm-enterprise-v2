/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4594/#4593 — `shareInFlight` collapses overlapping identical work into one
 * run and clears the entry the moment it settles, so it is a herd-breaker and
 * not a cache.
 */
import { describe, it, expect, vi } from 'vitest';
import { shareInFlight } from '@/lib/in-flight';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('shareInFlight (#4594/#4593)', () => {
  it('runs the work once for concurrent callers with the same key', async () => {
    const gate = deferred<string>();
    const run = vi.fn(() => gate.promise);

    const first = shareInFlight('same-key', run);
    const second = shareInFlight('same-key', run);
    // Both callers must be waiting on the same promise, not a second run.
    expect(first).toBe(second);
    expect(run).toHaveBeenCalledTimes(1);

    gate.resolve('shared-result');
    await expect(Promise.all([first, second])).resolves.toEqual(['shared-result', 'shared-result']);
  });

  it('does not share between different keys', async () => {
    const run = vi.fn(async (value: string) => value);

    const [a, b] = await Promise.all([
      shareInFlight('key-a', () => run('a')),
      shareInFlight('key-b', () => run('b')),
    ]);

    expect(a).toBe('a');
    expect(b).toBe('b');
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('runs fresh work for a caller that arrives after the shared run settled', async () => {
    const run = vi.fn(async () => 'value');

    await shareInFlight('sequential-key', run);
    await shareInFlight('sequential-key', run);

    // No lingering cache: the second call had to run the work again.
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('shares a rejection, then clears the entry so the next caller retries', async () => {
    const failing = vi.fn(async () => {
      throw new Error('db temporarily unavailable');
    });
    const recovering = vi.fn(async () => 'recovered');

    const first = shareInFlight('retry-key', failing);
    const second = shareInFlight('retry-key', failing);
    await expect(first).rejects.toThrow('db temporarily unavailable');
    await expect(second).rejects.toThrow('db temporarily unavailable');
    expect(failing).toHaveBeenCalledTimes(1);

    // The failed run must not poison the key for later callers.
    await expect(shareInFlight('retry-key', recovering)).resolves.toBe('recovered');
    expect(recovering).toHaveBeenCalledTimes(1);
  });
});
